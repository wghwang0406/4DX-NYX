// JobService — 모든 유료 생성의 단일 통로.
// 디스크 기록(queued) → 업로드(캐시) → `generate create --json`(wait 없이) → 원격 id 즉시 기록 → 폴링 → 다운로드 → 버전 기록.
// 재시작하면 .conti/jobs/*.json 을 읽어 이어 간다 (유료 작업 유실 없음). 유료 작업은 자동 재시도하지 않는다.
import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { absPath, sha256, writeAtomic, type ProjectStore } from '@conti/core'
import { LockedError, PROJECT_DIRS, Version, assetFileName, isStageLocked, shotFileName, type Shot, type VersionSource } from '@conti/domain'
import { CliError, remoteState, type CliParams, type HiggsfieldCli } from './cli'
import { downloadTo, imageDims, type FetchLike } from './download'
import { refusalHint, type CodexImageRunner } from './codex-image'
import { UploadCache } from './uploads'
import { backgroundFile, type JobPlan, type JobTarget, type SpendKind } from './plan'

export const JobStatus = z.enum(['queued', 'uploading', 'submitting', 'submitted', 'running', 'downloading', 'done', 'failed', 'cancelled', 'unknown'])
export type JobStatus = z.infer<typeof JobStatus>
export const TERMINAL: ReadonlySet<JobStatus> = new Set(['done', 'failed', 'cancelled', 'unknown'])

export const JobRecord = z.object({
  id: z.string(),
  requestId: z.string(),
  /** 누가 요청·승인했나 (팀 서버의 사용자 id — 혼자 쓰는 설치형은 비어 있다) */
  requestedBy: z.string().optional(),
  approvedBy: z.string().optional(),
  kind: z.string(),
  target: z.any(),
  model: z.string(),
  params: z.record(z.string(), z.string()),
  prompt: z.string(),
  refs: z.array(z.object({ file: z.string(), label: z.string(), role: z.enum(['start', 'end']).optional(), sha256: z.string().optional(), uploadId: z.string().optional() })),
  dependsOn: z.string().optional(),
  source: z.string(),
  parentVersionId: z.string().optional(),
  style: z.string().optional(),
  lint: z.array(z.string()).default([]),
  /** 이미지 엔진 — 없으면 higgsfield (기존 기록 호환). codex = 로그인한 Codex 의 GPT 이미지 */
  engine: z.enum(['higgsfield', 'codex']).optional(),
  inputHash: z.string().optional(),
  status: JobStatus,
  remote: z.object({ jobId: z.string(), status: z.string().optional(), resultUrl: z.string().optional() }).optional(),
  error: z.string().optional(),
  outFile: z.string().optional(),
  versionId: z.string().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
})
export type JobRecord = z.infer<typeof JobRecord> & { target: JobTarget; kind: SpendKind; source: VersionSource }

export type JobEvent = { t: 'job'; job: JobRecord } | { t: 'request_done'; requestId: string; done: number; failed: number; cancelled?: number }

export interface JobServiceOptions {
  store: ProjectStore
  cli: HiggsfieldCli
  concurrency?: number
  pollMs?: number
  maxPollMs?: number
  fetchImpl?: FetchLike
  onEvent?: (e: JobEvent) => void
  /** 하루 장수 상한 (기본 project.defaults.dailyCap) */
  dailyCap?: number
  /** 멀티샷 한 장(격자) 을 같은 칸으로 자른다 — rows×cols 개, 왼쪽 위부터. 앱(Electron)이 넣는다 */
  splitGrid?: (absFile: string, rows: number, cols: number) => Promise<Buffer[]>
  /** GPT(Codex) 엔진 — 없으면 codex 작업은 실패로 끝난다 */
  codex?: CodexImageRunner
  /** codex 엔진 동시 실행 (구독 한도 보호, 기본 2) */
  codexConcurrency?: number
}

export class JobCapError extends Error {}

export class JobService {
  private jobs = new Map<string, JobRecord>()
  private running = new Set<string>()
  private stopped = false
  private uploads: UploadCache
  private loaded = false
  private ticking = false
  readonly root: string

  constructor(private o: JobServiceOptions) {
    this.root = o.store.root
    this.uploads = new UploadCache(this.root, o.cli)
  }

  private get dir() {
    return join(this.root, PROJECT_DIRS.state, 'jobs')
  }

  // ── 기록 ────────────────────────────────────────────────────────────────
  private async save(job: JobRecord) {
    job.updatedAt = Date.now()
    await writeAtomic(join(this.dir, `${job.id}.json`), JSON.stringify(job, null, 2) + '\n')
    this.o.onEvent?.({ t: 'job', job: { ...job } })
  }

  private async set(job: JobRecord, status: JobStatus, patch: Partial<JobRecord> = {}) {
    // 중단한 작업은 늦게 끝난 단계가 상태를 덮지 못한다
    if (this.cancelled.has(job.id) && status !== 'cancelled') return
    Object.assign(job, patch, { status })
    await this.save(job)
    const started = status === 'submitted' || (status === 'running' && job.engine === 'codex' && !patch.remote)
    if (job.target.type === 'shot' && (status === 'queued' || started || status === 'failed')) {
      await this.setShotStage(job, started ? 'running' : status === 'failed' ? 'failed' : 'queued')
    }
    if (TERMINAL.has(status)) this.checkRequestDone(job.requestId)
  }

  private checkRequestDone(requestId: string) {
    const all = this.list(requestId)
    if (all.length && all.every((j) => TERMINAL.has(j.status))) {
      const cancelled = all.filter((j) => j.status === 'cancelled').length
      this.o.onEvent?.({ t: 'request_done', requestId, done: all.filter((j) => j.status === 'done').length, failed: all.filter((j) => j.status !== 'done' && j.status !== 'cancelled').length, cancelled })
    }
  }

  async init() {
    if (this.loaded) return
    this.loaded = true
    await mkdir(this.dir, { recursive: true })
    for (const f of await readdir(this.dir)) {
      if (!f.endsWith('.json')) continue
      try {
        const j = JobRecord.parse(JSON.parse(await readFile(join(this.dir, f), 'utf8'))) as JobRecord
        this.jobs.set(j.id, j)
      } catch (e) {
        console.error('job record 손상', f, e)
      }
    }
    await this.recover()
    void this.tick()
  }

  /** 크래시 복구 — 원격 id 가 있으면 폴링 재개, 제출 중이던 것은 generate list 로 대조, 제출 전이면 다시 큐. */
  private async recover() {
    for (const j of this.jobs.values()) {
      if (TERMINAL.has(j.status)) continue
      if (j.engine === 'codex') {
        await this.recoverCodex(j)
        continue
      }
      if (j.status === 'submitting') {
        const found = await this.reconcile(j)
        if (found) await this.set(j, 'submitted', { remote: { jobId: found } })
        else await this.set(j, 'unknown', { error: '제출 중 종료됨 — 서버 작업 목록에서 찾지 못했습니다. 크레딧이 쓰였는지 Higgsfield 에서 확인한 뒤 다시 생성하세요.' })
        continue
      }
      if ((j.status === 'submitted' || j.status === 'running' || j.status === 'downloading') && !j.remote?.jobId) {
        await this.set(j, 'unknown', { error: '원격 작업 id 없이 진행 상태로 남아 있었습니다.' })
        continue
      }
      if (j.status === 'uploading') await this.set(j, 'queued')
      // submitted/running/downloading 은 tick 이 폴링을 이어 간다
    }
  }

  /** codex: thread 폴더에 결과가 있으면 회수, 실행 전이면 다시 큐, 실행 중 끊겼는데 결과가 없으면 unknown(이중 사용 방지). */
  private async recoverCodex(j: JobRecord) {
    const thread = j.remote?.jobId?.startsWith('codex:') ? j.remote.jobId.slice(6) : undefined
    if (thread && this.o.codex) {
      const file = await this.o.codex.recover(thread)
      if (file) {
        try {
          await this.finishFromFile(j, file)
        } catch (e) {
          await this.set(j, 'failed', { error: (e as Error).message })
        }
        return
      }
    }
    if (j.status === 'queued') return
    if (j.status === 'uploading' && !thread) return void (await this.set(j, 'queued'))
    await this.set(j, 'unknown', { error: '앱이 꺼진 동안 Codex 작업이 끝나지 않았거나 결과를 찾지 못했습니다. 필요하면 [다시] 를 누르세요.' })
  }

  /** 제출 직후 죽었을 때: params.prompt 가 원문 그대로 돌아오므로(REPORT §3) 프롬프트로 찾는다. */
  private async reconcile(j: JobRecord): Promise<string | undefined> {
    try {
      const list = await this.o.cli.list(30)
      const since = j.updatedAt - 5 * 60_000
      const hit = list.find((r) => r.params?.prompt === j.prompt && (!r.created_at || Date.parse(r.created_at) >= since))
      return hit?.id
    } catch {
      return undefined
    }
  }

  // ── 조회 ────────────────────────────────────────────────────────────────
  list(requestId?: string): JobRecord[] {
    const all = [...this.jobs.values()].sort((a, b) => a.createdAt - b.createdAt)
    return requestId ? all.filter((j) => j.requestId === requestId) : all
  }

  get(id: string): JobRecord | undefined {
    return this.jobs.get(id)
  }

  /** 오늘(로컬) 만든 작업 수 — 취소 제외. 장수 상한의 근거. */
  countToday(now = Date.now()): number {
    const d = new Date(now)
    const start = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
    return [...this.jobs.values()].filter((j) => j.createdAt >= start && j.status !== 'cancelled').length
  }

  private dailyCap(): number {
    return this.o.dailyCap ?? this.o.store.getProject().defaults.dailyCap
  }

  // ── 제출 ────────────────────────────────────────────────────────────────
  async submit(requestId: string, plans: JobPlan[]): Promise<JobRecord[]> {
    await this.init()
    const cap = this.dailyCap()
    if (cap > 0 && this.countToday() + plans.length > cap) {
      throw new JobCapError(`하루 생성 상한(${cap}장)을 넘습니다 — 오늘 ${this.countToday()}장 + 요청 ${plans.length}장. 프로젝트 설정에서 상한을 올리거나 내일 다시 하세요.`)
    }
    // 승인(잠김) 컷에는 작업을 걸지 않는다 — 계획에서 이미 빠지지만, 다른 길(MCP·재시도)로 들어와도 여기서 막는다
    for (const p of plans) {
      if (p.target.type !== 'shot') continue
      const t = p.target
      const seq = this.o.store.getSequence(t.seq)
      const ids = t.grid ? t.grid.shotIds : [t.shotId]
      const stage = t.stage ?? 'conti'
      const locked = ids.map((id) => seq?.shots.find((x) => x.id === id)).filter((x): x is Shot => !!x && isStageLocked(x, stage))
      if (locked.length) throw new LockedError(`승인(잠김)된 컷입니다: ${locked.map((x) => x.no).join(', ')} — 승인을 풀어야 다시 만들 수 있습니다`)
    }
    const ids = plans.map(() => randomUUID())
    const out: JobRecord[] = []
    for (let i = 0; i < plans.length; i++) {
      const p = plans[i]
      const job: JobRecord = {
        id: ids[i],
        requestId,
        kind: p.kind,
        target: p.target,
        model: p.model,
        params: p.params,
        prompt: p.prompt,
        refs: p.refs.map((r) => ({ ...r })),
        dependsOn: p.dependsOn != null ? ids[p.dependsOn] : undefined,
        source: p.source,
        parentVersionId: p.parentVersionId,
        style: p.style,
        lint: p.lint,
        engine: p.engine === 'codex' ? 'codex' : undefined,
        status: 'queued',
        createdAt: Date.now() + i, // 정렬 안정
        updatedAt: Date.now(),
      }
      this.jobs.set(job.id, job)
      await this.set(job, 'queued')
      out.push(job)
    }
    void this.tick()
    return out
  }

  /** 실패·불명 작업을 같은 내용으로 다시 큐에 넣는다 (새 id, 상한에 포함). */
  async resubmit(jobId: string): Promise<JobRecord> {
    const j = this.jobs.get(jobId)
    if (!j) throw new Error(`작업 없음: ${jobId}`)
    if (!TERMINAL.has(j.status)) throw new Error('진행 중인 작업은 다시 제출할 수 없습니다')
    const [n] = await this.submit(j.requestId, [{ kind: j.kind, target: j.target, model: j.model, params: j.params, prompt: j.prompt, refs: j.refs.map((r) => ({ file: r.file, label: r.label, role: r.role })), source: j.source, parentVersionId: j.parentVersionId, lint: j.lint, style: j.style as JobPlan['style'], engine: j.engine }])
    return n
  }

  private cancelled = new Set<string>()
  private aborts = new Map<string, AbortController>()

  /**
   * 중단 — 대기 중이면 바로, 진행 중이면 다음 단계에서 멈추고 결과를 버린다 (GPT 엔진은 프로세스를 끈다).
   * Higgsfield 에 이미 제출된 작업은 서버에서 계속 돌 수 있고 크레딧이 들 수 있다 — 결과만 받지 않는다.
   */
  async cancel(jobId: string): Promise<boolean> {
    const j = this.jobs.get(jobId)
    if (!j || TERMINAL.has(j.status)) return false
    const submitted = !!j.remote?.jobId
    this.cancelled.add(j.id)
    this.aborts.get(j.id)?.abort()
    await this.set(j, 'cancelled', { error: submitted && j.engine !== 'codex' ? '중단함 — 이미 서버에 제출돼 크레딧이 들었을 수 있습니다' : '중단함' })
    if (j.target.type === 'shot') await this.restoreShotStage(j)
    return true
  }

  /** 한 요청의 남은 작업을 모두 중단. 중단한 수 */
  async cancelRequest(requestId: string): Promise<number> {
    let n = 0
    for (const j of this.list(requestId)) if (await this.cancel(j.id)) n++
    return n
  }

  private isCancelled(j: JobRecord) {
    return this.cancelled.has(j.id)
  }

  async stop() {
    this.stopped = true
  }

  async waitRequest(requestId: string, timeoutMs: number): Promise<{ jobs: JobRecord[]; pending: boolean }> {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const jobs = this.list(requestId)
      const pending = jobs.some((j) => !TERMINAL.has(j.status))
      if (!pending || Date.now() >= deadline) return { jobs, pending }
      await sleep(Math.min(200, deadline - Date.now()))
    }
  }

  // ── 실행 ────────────────────────────────────────────────────────────────
  private async tick() {
    if (this.ticking || this.stopped) return
    this.ticking = true
    try {
      const limit = this.o.concurrency ?? 3
      const codexLimit = this.o.codexConcurrency ?? 2
      const codexRunning = () => [...this.running].filter((id) => this.jobs.get(id)?.engine === 'codex').length
      for (const j of this.list()) {
        if (this.running.size >= limit) break
        if (this.running.has(j.id)) continue
        if (j.engine === 'codex' && (j.status !== 'queued' || codexRunning() >= codexLimit)) continue
        if (j.status === 'queued') {
          const dep = j.dependsOn ? this.jobs.get(j.dependsOn) : undefined
          if (dep && !TERMINAL.has(dep.status)) continue
          if (dep && dep.status !== 'done') {
            // 같은 실패 이유를 장마다 되풀이하지 않는다 — 이유는 정본 작업에 한 번
            await this.set(j, 'failed', { error: `정본(${depLabel(dep)})이 실패해 건너뜀` })
            continue
          }
          this.launch(j)
        } else if ((j.status === 'submitted' || j.status === 'running' || j.status === 'downloading') && j.remote?.jobId) {
          this.launch(j)
        }
      }
    } finally {
      this.ticking = false
    }
  }

  private launch(j: JobRecord) {
    this.running.add(j.id)
    this.run(j)
      .catch(async (e) => {
        const raw = (e as Error).message
        const msg = e instanceof CliError ? `${e.message} [${e.kind}${e.code != null ? ` exit ${e.code}` : ''}]${refusalHint(raw)}` : raw.includes('안전 정책에 걸렸') ? raw : `${raw}${refusalHint(raw)}`
        await this.set(j, 'failed', { error: msg })
      })
      .finally(() => {
        this.running.delete(j.id)
        void this.tick()
      })
  }

  private async run(j: JobRecord) {
    if (j.engine === 'codex') return this.runCodex(j)
    if (j.status === 'queued') {
      await this.set(j, 'uploading')
      const media: string[] = []
      const roles: Partial<Record<'start' | 'end', string>> = {}
      const dep = j.dependsOn ? this.jobs.get(j.dependsOn) : undefined
      if (dep?.outFile) j.refs = [{ file: dep.outFile, label: '정본' }, ...j.refs.filter((r) => r.file !== dep.outFile)]
      for (const r of j.refs) {
        const up = await this.uploads.idFor(absPath(this.root, r.file), r.file)
        r.sha256 = up.sha256
        r.uploadId = up.id
        // 영상의 시작·끝 프레임은 전용 플래그, 나머지는 레퍼런스
        if (r.role) roles[r.role] = up.id
        else media.push(up.id)
      }
      j.inputHash = sha256(JSON.stringify({ model: j.model, params: j.params, prompt: j.prompt, refs: j.refs.map((r) => r.sha256) }))
      if (this.isCancelled(j)) return
      const params: CliParams = { ...j.params }
      if (media.length) params['image-references'] = media
      if (roles.start) params['start-image'] = roles.start
      if (roles.end) params['end-image'] = roles.end
      await this.set(j, 'submitting')
      let remote
      try {
        remote = await this.o.cli.create(j.model, params, j.prompt)
      } catch (e) {
        // exit 0 인데 id 를 못 읽음 = 서버엔 들어갔을 수 있다(크레딧 소비). 목록에서 프롬프트로 찾고, 없으면 unknown 으로 남긴다 — failed 로 두면 재제출로 이중 과금
        if (e instanceof CliError && e.kind === 'unknown' && e.code === 0) {
          const found = await this.reconcile(j)
          if (found) remote = { id: found, status: 'queued' }
          else {
            await this.set(j, 'unknown', { error: `${e.message} — 서버 작업 목록에서도 찾지 못했습니다. Higgsfield 에서 크레딧·결과를 확인한 뒤 필요하면 [다시]` })
            return
          }
        } else throw e
      }
      await this.set(j, 'submitted', { remote: { jobId: remote.id, status: remote.status } })
    }
    if (this.stopped) return
    // 폴링
    const started = Date.now()
    // 영상은 오래 걸린다 (Kling·Seedance 10분+)
    const maxPoll = this.o.maxPollMs ?? (isVideo(j) ? 45 : 15) * 60_000
    let resultUrl = j.remote?.resultUrl
    while (!resultUrl) {
      if (this.stopped || this.isCancelled(j)) return
      if (Date.now() - started > maxPoll) throw new Error(`결과 대기 시간 초과 (${Math.round(maxPoll / 60000)}분) — 작업은 서버에 남아 있습니다: ${j.remote!.jobId}`)
      const r = await this.o.cli.get(j.remote!.jobId)
      const st = remoteState(r.status)
      if (st === 'failed') throw new Error(`서버에서 실패: ${r.status}`)
      if (st === 'done') {
        if (!r.result_url) throw new Error('완료됐지만 result_url 이 없습니다')
        resultUrl = r.result_url
        await this.set(j, 'downloading', { remote: { ...j.remote!, status: r.status, resultUrl } })
        break
      }
      if (j.status !== 'running' || j.remote?.status !== r.status) await this.set(j, 'running', { remote: { ...j.remote!, status: r.status } })
      await sleep(this.o.pollMs ?? 3000)
    }
    // 다운로드 → 버전
    const { rel, n } = await this.targetFile(j, resultUrl)
    const dl = await downloadTo(resultUrl, absPath(this.root, rel), this.o.fetchImpl, isVideo(j) ? 'video' : 'image')
    await this.finalize(j, rel, n, dl)
  }

  private async finalize(j: JobRecord, rel: string, n: number, img: { sha256: string; w?: number; h?: number }) {
    if (this.isCancelled(j)) return // 중단한 작업 — 받은 파일은 두되 버전으로 올리지 않는다
    if (j.target.type === 'shot' && j.target.grid) return this.finalizeGrid(j, rel)
    const version = Version.parse({
      id: randomUUID(),
      n,
      stage: j.target.type === 'shot' ? stageOf(j.target) : 'image',
      file: rel,
      sha256: img.sha256,
      w: img.w,
      h: img.h,
      source: j.source,
      parentId: j.parentVersionId,
      jobId: j.id,
      createdAt: Date.now(),
    })
    await this.applyVersion(j, version)
    await this.set(j, 'done', { outFile: rel, versionId: version.id })
  }

  /** 멀티샷 한 장 → 같은 칸으로 잘라 묶음의 컷마다 새 버전 ({SEQ}_{SHOT}_v{N}.png). 원본 격자는 _grid/ 에 남는다 */
  private async finalizeGrid(j: JobRecord, gridRel: string) {
    const t = j.target as Extract<JobTarget, { type: 'shot' }>
    const g = t.grid!
    if (!this.o.splitGrid) throw new Error('멀티샷 한 장을 컷으로 자를 수 없습니다 (앱에서만 됩니다)')
    const cells = await this.o.splitGrid(absPath(this.root, gridRel), g.rows, g.cols)
    let first: string | undefined
    for (let k = 0; k < g.shotIds.length; k++) {
      const buf = cells[k]
      if (!buf) break
      const one = { ...j, target: { ...t, shotId: g.shotIds[k], shotNo: g.shotNos[k], grid: undefined } } as JobRecord
      const { rel, n } = await this.targetFile(one, 'cell.png')
      const abs = absPath(this.root, rel)
      await mkdir(dirname(abs), { recursive: true })
      await writeFile(`${abs}.part`, buf)
      await rename(`${abs}.part`, abs)
      const dims = imageDims(buf)
      const version = Version.parse({ id: randomUUID(), n, stage: t.stage === 'image' ? 'image' : 'conti', file: rel, sha256: sha256(buf), w: dims?.w, h: dims?.h, source: j.source, parentId: j.parentVersionId, jobId: j.id, createdAt: Date.now() })
      await this.applyVersion(one, version)
      first ??= version.id
    }
    await this.set(j, 'done', { outFile: gridRel, versionId: first })
  }

  // ── GPT(Codex) 엔진 ─────────────────────────────────────────────────────
  private async runCodex(j: JobRecord) {
    if (!this.o.codex) throw new Error('GPT(Codex) 엔진이 준비되지 않았습니다')
    const dep = j.dependsOn ? this.jobs.get(j.dependsOn) : undefined
    if (dep?.outFile) j.refs = [{ file: dep.outFile, label: '정본' }, ...j.refs.filter((r) => r.file !== dep.outFile)]
    const refs = j.refs.map((r) => absPath(this.root, r.file))
    const hashes = await Promise.all(refs.map(async (f) => sha256(await readFile(f))))
    j.refs = j.refs.map((r, i) => ({ ...r, sha256: hashes[i] }))
    j.inputHash = sha256(JSON.stringify({ model: j.model, params: j.params, prompt: j.prompt, refs: hashes }))
    await this.set(j, 'running')
    const ac = new AbortController()
    this.aborts.set(j.id, ac)
    let r: { file: string; threadId: string }
    try {
      r = await this.o.codex.generate({
        prompt: j.prompt,
        refs,
        aspect: j.params.aspect_ratio ?? '16:9',
        cwd: this.root,
        signal: ac.signal,
        onThread: (t) => void this.set(j, 'running', { remote: { jobId: `codex:${t}`, status: 'running' } }),
      })
    } finally {
      this.aborts.delete(j.id)
    }
    if (this.isCancelled(j)) return
    if (!j.remote?.jobId) j.remote = { jobId: `codex:${r.threadId}`, status: 'running' }
    await this.finishFromFile(j, r.file)
  }

  /** Codex 가 저장한 파일 → 검증 → 프로젝트 규칙 이름으로 원자적 복사 → 버전 */
  private async finishFromFile(j: JobRecord, absFile: string) {
    await this.set(j, 'downloading')
    const buf = await readFile(absFile)
    const dims = imageDims(buf)
    if (!dims) throw new Error(`이미지가 아닙니다: ${absFile}`)
    const { rel, n } = await this.targetFile(j, absFile)
    const target = absPath(this.root, rel)
    await mkdir(dirname(target), { recursive: true })
    const tmp = `${target}.part`
    await copyFile(absFile, tmp)
    await rename(tmp, target)
    await this.finalize(j, rel, n, { sha256: sha256(buf), w: dims.w, h: dims.h })
  }

  // ── 파일명·버전 ─────────────────────────────────────────────────────────
  private async targetFile(j: JobRecord, url: string): Promise<{ rel: string; n: number }> {
    const ext = isVideo(j) ? (/^(mp4|mov)$/.test(extOf(url)) ? extOf(url) : 'mp4') : extOf(url)
    if (j.target.type === 'shot' && j.target.grid) {
      const t = j.target
      const dir = `${t.stage === 'image' ? PROJECT_DIRS.image(t.ep, t.seq) : PROJECT_DIRS.conti(t.ep, t.seq)}/_grid`
      const name = (v: number) => `${t.seq}_${t.shotNo}-${t.grid!.shotNos[t.grid!.shotNos.length - 1]}_grid_v${v}.${ext}`
      const n = await nextFree(absPath(this.root, dir), 1, name)
      return { rel: `${dir}/${name(n)}`, n }
    }
    if (j.target.type === 'shot') {
      const t = j.target
      const stage = stageOf(t)
      const shot = this.o.store.getSequence(t.seq)?.shots.find((s) => s.id === t.shotId)
      const recorded = Math.max(0, ...(shot?.panels.flatMap((p) => (p.versions[stage] ?? []).map((v) => v.n)) ?? []))
      // 이미지 단계는 {EP}/Image/{SEQ}/ (기존 GenConti2Img 와 같은 자리), 콘티는 {EP}/Conti/{SEQ}/, 영상은 {EP}/Video/{SEQ}/ (단위 첫 컷 번호)
      const dir = stage === 'image' ? PROJECT_DIRS.image(t.ep, t.seq) : stage === 'video' ? PROJECT_DIRS.video(t.ep, t.seq) : PROJECT_DIRS.conti(t.ep, t.seq)
      const n = await nextFree(absPath(this.root, dir), recorded + 1, (v) => shotFileName({ seq: t.seq, shot: t.shotNo, v, ext }))
      return { rel: `${dir}/${shotFileName({ seq: t.seq, shot: t.shotNo, v: n, ext })}`, n }
    }
    if (j.target.type === 'background') return { rel: backgroundFile(j.target.ep, j.target.seq), n: 1 }
    const t = j.target
    const asset = (await this.o.store.listAssets(t.ep)).assets.find((a) => a.id === t.assetId)
    const recorded = Math.max(0, ...(asset?.views[t.view]?.map((v) => v.n) ?? []))
    const dir = PROJECT_DIRS.assetSub(t.ep, t.kind)
    const name = asset?.nameKo || t.tag.replace(/^@(loc_|prop_)?/, '')
    const n = await nextFree(absPath(this.root, dir), recorded + 1, (v) => assetFileName(t.kind, name, t.view, v, ext))
    return { rel: `${dir}/${assetFileName(t.kind, name, t.view, n, ext)}`, n }
  }

  /** 결과를 스토어에 기록 — 읽기와 쓰기 사이에 await 가 없어야 한다 (단일 writer 가 원자성을 보장). */
  private async applyVersion(j: JobRecord, version: Version) {
    if (j.target.type === 'shot') {
      const t = j.target
      if (!this.o.store.getSequence(t.seq)?.shots.some((s) => s.id === t.shotId)) throw new Error(`샷이 사라졌습니다: ${t.seq} ${t.shotNo} (파일은 ${version.file})`)
      const stage = stageOf(t)
      // 저장 직전의 최신 샷 위에 버전을 덧붙인다 — 같은 컷의 다른 작업이 동시에 끝나도 서로 지우지 않는다
      await this.o.store.mutateShot(t.seq, t.shotId, (shot) => {
        const panels = shot.panels.length ? shot.panels.map((p) => ({ ...p })) : [{ id: randomUUID(), index: 0, annotations: [], versions: { conti: [], image: [] } }]
        panels[0] = { ...panels[0], versions: { ...panels[0].versions, [stage]: [...(panels[0].versions[stage] ?? []), version] } }
        const stages: Shot['stages'] = { ...shot.stages, [stage]: { ...shot.stages[stage], status: 'review', currentVersionId: version.id, inputHash: j.inputHash, lastJobId: j.id, updatedAt: Date.now() } }
        // 콘티가 새로 바뀌었는데 그 콘티로 만든 이미지가 이미 있으면, 이미지는 재생성 필요 (승인된 이미지는 그대로)
        if (stage === 'conti' && shot.stages.image.currentVersionId && !isStageLocked(shot, 'image')) stages.image = { ...shot.stages.image, status: 'stale', updatedAt: Date.now() }
        return { panels, stages }
      })
      return
    }
    // 배경 폴백은 파일만 (기록은 작업 기록으로 충분 — 다음 계획이 파일 존재로 판단)
    if (j.target.type === 'background') return
    const t = j.target
    const ea = await this.o.store.listAssets(t.ep)
    if (!ea.assets.some((a) => a.id === t.assetId)) throw new Error(`에셋이 사라졌습니다: ${t.tag} (파일은 ${version.file})`)
    // 같은 에셋의 뷰 작업 여러 개가 동시에 끝나도 서로의 버전을 덮지 않게 — 저장 직전 값에 붙인다
    await this.o.store.mutateAsset(t.ep, t.assetId, (asset) => ({ ...asset, views: { ...asset.views, [t.view]: [...(asset.views[t.view] ?? []), version] } }), { by: 'gen' })
  }

  /** 중단 뒤 샷 단계 — 그림이 있으면 확인(review), 없으면 처음(none)으로 */
  private async restoreShotStage(j: JobRecord) {
    const t = j.target as Extract<JobTarget, { type: 'shot' }>
    const ids = t.grid ? t.grid.shotIds : [t.shotId]
    const stage = stageOf(t)
    for (const id of ids) {
      if (!this.o.store.getSequence(t.seq)?.shots.some((s) => s.id === id)) continue
      await this.o.store.mutateShot(t.seq, id, (shot) =>
        ['queued', 'running'].includes(shot.stages[stage].status) ? { stages: { ...shot.stages, [stage]: { ...shot.stages[stage], status: shot.stages[stage].currentVersionId ? 'review' : 'none', updatedAt: Date.now() } } } : null,
      )
    }
  }

  private async setShotStage(j: JobRecord, status: 'queued' | 'running' | 'failed') {
    const t = j.target as Extract<JobTarget, { type: 'shot' }>
    if (!this.o.store.getSequence(t.seq)?.shots.some((s) => s.id === t.shotId)) return
    const stage = stageOf(t)
    await this.o.store.mutateShot(t.seq, t.shotId, (shot) => (shot.stages[stage].status === status ? null : { stages: { ...shot.stages, [stage]: { ...shot.stages[stage], status, lastJobId: j.id, updatedAt: Date.now() } } }))
  }
}

const depLabel = (d: JobRecord) => (d.target.type === 'asset' ? `${d.target.tag} ${d.target.view}` : d.target.type === 'shot' ? `${d.target.seq} ${d.target.shotNo}` : `${d.target.seq} 배경`)
const stageOf = (t: { stage?: 'conti' | 'image' | 'video' }): 'conti' | 'image' | 'video' => t.stage ?? 'conti'
const isVideo = (j: JobRecord) => j.target.type === 'shot' && j.target.stage === 'video'

function extOf(url: string): string {
  try {
    const e = new URL(url).pathname.split('.').pop()?.toLowerCase() ?? 'png'
    return /^(png|jpe?g|webp|mp4|mov)$/.test(e) ? e : 'png'
  } catch {
    return 'png'
  }
}

/** 기록상 다음 번호부터 디스크에 없는 첫 파일명 (기존 스킬이 만든 `_v3` 와 안 겹치게). */
async function nextFree(absDir: string, from: number, name: (v: number) => string): Promise<number> {
  for (let v = from; ; v++) {
    try {
      await stat(join(absDir, name(v)))
    } catch {
      return v
    }
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
