import { z } from 'zod'
import { appendFile, cp, mkdir, readdir, readFile, rename } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  Project,
  Sequence,
  EpisodeAssets,
  Asset,
  KO_PAIRS,
  PROJECT_DIRS,
  diffAsset,
  assetSnapshot,
  shotUsesTag,
  withKoSync,
  ReviewItem,
  ReviewApply,
  ShotGroup,
  ConflictError,
  assetSeqs,
  isStageLocked,
  type AssetHistoryEntry,
  type AssetWriteMeta,
  type Shot,
} from '@conti/domain'
import { absPath, exists, readText, sha256, writeAtomic } from './fs'
import { parseConfigMd, renderConfigMd } from './md/config'
import { renderShotlistMd } from './md/shotlist'
import { upsertStyleAnchor } from './md/projectprompt'
import { renderCharacterMd } from './md/character'

/**
 * ProjectStore — 프로젝트 상태의 단일 writer.
 * 진실은 .conti/*.json. md 파일(config.md, shotlist, Projectprompt 앵커 절)은 여기서 생성하는 뷰다.
 */
/**
 * 바뀌면 그 에셋이 나오는 콘티를 다시 그려야 하는 필드 (생성 프롬프트·레퍼런스에 들어가는 것).
 * descriptionKo 는 영문 앵커가 비었을 때만 프롬프트에 들어가므로 그때만 센다 (patchAsset).
 */
export const VISUAL_ASSET_KEYS = ['anchorEn', 'cameraAnchorEn', 'descriptionKo', 'state', 'views'] as const

/** 샷의 이 칸들만 바뀌면 내용 수정이 아니다 (생성 결과·상태·분석) — shot.rev 를 올리지 않아 남의 편집과 충돌하지 않는다 */
const SYSTEM_SHOT_KEYS = new Set(['stages', 'panels', 'imageAnalysis', 'work', 'toVideo', 'review'])

/** updateShot 옵션 — expectedRev = 고치기 시작할 때 본 shot.rev (다르면 ConflictError), system = 생성·상태 기록 */
export interface ShotWriteOpts {
  expectedRev?: number
  system?: boolean
}

export class ProjectStore {
  private project!: Project
  private sequences = new Map<string, Sequence>()
  private listeners = new Set<(e: StoreEvent) => void>()

  private constructor(readonly root: string) {}

  /** 지금 쓰는 사람 (팀 서버) — 히스토리·작업 기록에 이름을 남긴다. 혼자 쓰는 설치형은 비워 둔다 */
  private actor: () => { userId?: string; userName?: string } = () => ({})
  setActor(fn: () => { userId?: string; userName?: string }) {
    this.actor = fn
  }

  // ── 열기 / 만들기 ───────────────────────────────────────────────────────

  /** 주어진 경로에서 위로 올라가며 config.md 가 있는 폴더를 찾는다. */
  static async findRoot(start: string): Promise<string | null> {
    let dir = resolve(start)
    for (;;) {
      if (await exists(join(dir, 'config.md'))) return dir
      const up = dirname(dir)
      if (up === dir) return null
      dir = up
    }
  }

  static async open(root: string): Promise<ProjectStore> {
    const store = new ProjectStore(root)
    const pj = join(root, PROJECT_DIRS.state, 'project.json')
    if (await exists(pj)) {
      const raw = JSON.parse(await readText(pj))
      if (raw.schemaVersion !== 2) store.legacy = true
      store.project = Project.parse(raw)
    } else {
      // 기존 스킬 프로젝트(config.md만 있음) → project.json 으로 승격
      if (!(await exists(join(root, 'config.md')))) throw new Error(`프로젝트 폴더가 없거나 config.md 가 없습니다: ${root}`)
      const cfg = parseConfigMd(await readText(join(root, 'config.md')))
      const now = Date.now()
      store.project = Project.parse({
        id: randomUUID(),
        code: cfg.code || 'PROJ',
        title: cfg.title || cfg.code || '프로젝트',
        type: cfg.type || 'drama',
        episodeMap: cfg.episodeMap,
        createdAt: now,
        updatedAt: now,
      })
      await store.saveProject()
    }
    await store.loadSequences()
    await store.migrate()
    return store
  }

  static async create(root: string, init: { code: string; title: string; type?: string }): Promise<ProjectStore> {
    if (await exists(join(root, 'config.md'))) throw new Error('이미 프로젝트가 있는 폴더입니다')
    await mkdir(join(root, PROJECT_DIRS.state), { recursive: true })
    await mkdir(join(root, PROJECT_DIRS.sources), { recursive: true })
    const store = new ProjectStore(root)
    const now = Date.now()
    store.project = Project.parse({
      id: randomUUID(),
      code: init.code,
      title: init.title,
      type: init.type ?? 'drama',
      createdAt: now,
      updatedAt: now,
    })
    await store.saveProject()
    await store.writeProjectViews()
    return store
  }

  // ── 조회 ────────────────────────────────────────────────────────────────

  getProject(): Project {
    return this.project
  }

  listSequences(): Sequence[] {
    return [...this.sequences.values()].sort((a, b) => a.seq.localeCompare(b.seq, undefined, { numeric: true }))
  }

  getSequence(seq: string): Sequence | undefined {
    return this.sequences.get(seq)
  }

  onChange(fn: (e: StoreEvent) => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  // ── 변경 ────────────────────────────────────────────────────────────────

  async updateProject(patch: Partial<Omit<Project, 'id' | 'createdAt'>>): Promise<Project> {
    return this.serial('project', async () => {
      this.project = Project.parse({ ...this.project, ...patch, rev: this.project.rev + 1, updatedAt: Date.now() })
      await this.saveProject()
      await this.writeProjectViews()
      this.emit({ type: 'project', project: this.project })
      return this.project
    })
  }

  /**
   * 시퀀스를 만들거나(없으면) 전체를 교체한다. 에피소드 매핑도 같이 갱신.
   * 통째 교체라 가져오기·샷 분해처럼 시퀀스 전체를 새로 쓸 때만 쓴다 — 부분 수정은 updateShot / mutateSequence (최신 값 위에 고친다).
   * opts.expectedRev 를 주면 그 사이 누가 바꿨을 때 ConflictError.
   */
  async upsertSequence(input: Partial<Sequence> & { seq: string; ep: string }, opts: { expectedRev?: number } = {}): Promise<Sequence> {
    return this.serial(`seq:${input.seq}`, () => this.writeSequence(input, opts))
  }

  /**
   * 지금 저장된 시퀀스를 읽어 fn 으로 고친 뒤 저장 — 읽기와 쓰기 사이에 다른 쓰기(다른 사람·AI·생성 결과)가 끼지 않는다.
   * fn 이 null 을 돌려주면 저장하지 않는다.
   */
  async mutateSequence(seq: string, fn: (cur: Sequence) => Sequence | null | Promise<Sequence | null>): Promise<Sequence> {
    return this.serial(`seq:${seq}`, async () => {
      const cur = this.requireSequence(seq)
      const next = await fn(cur)
      return next ? this.writeSequence(next, {}) : cur
    })
  }

  private async writeSequence(input: Partial<Sequence> & { seq: string; ep: string }, opts: { expectedRev?: number }): Promise<Sequence> {
    const prev = this.sequences.get(input.seq)
    if (opts.expectedRev != null && prev && prev.rev !== opts.expectedRev) throw new ConflictError(`${input.seq} 를 그 사이 누가 고쳤습니다 — 다시 불러온 뒤 하세요`, prev)
    const next = Sequence.parse({ ...(prev ?? {}), ...input, rev: (prev?.rev ?? 0) + 1 })
    this.sequences.set(next.seq, next)
    await this.saveSequence(next)
    if (this.project.episodeMap[next.seq] !== next.ep) {
      await this.updateProject({ episodeMap: { ...this.project.episodeMap, [next.seq]: next.ep } })
    }
    await this.ensureSequenceDirs(next)
    await this.writeSequenceViews(next)
    this.emit({ type: 'sequence', sequence: next })
    return next
  }

  /**
   * 샷 하나의 칸만 고친다 — 저장 직전의 최신 시퀀스 위에 (다른 샷을 동시에 고쳐도 서로 지우지 않는다).
   * 내용(글·태그·설정)을 고치면 shot.rev 가 오른다. opts.expectedRev 가 지금 rev 와 다르면 ConflictError (다른 사람이 먼저 고침).
   * 숫자를 주면 예전 방식(시퀀스 rev 검사).
   */
  async updateShot(seq: string, shotId: string, patch: Partial<Shot>, opts?: number | ShotWriteOpts): Promise<Sequence> {
    const o: ShotWriteOpts = typeof opts === 'number' ? {} : (opts ?? {})
    return this.mutateSequence(seq, (s) => {
      if (typeof opts === 'number' && s.rev !== opts) throw new ConflictError(`rev 불일치 (현재 ${s.rev})`, s)
      const sh = s.shots.find((x) => x.id === shotId)
      if (!sh) throw new Error(`샷 없음: ${seq} ${shotId}`)
      if (o.expectedRev != null && sh.rev !== o.expectedRev) throw new ConflictError(`${sh.no} 를 그 사이 누가 고쳤습니다 — 다시 불러온 뒤 하세요`, sh)
      const content = !o.system && Object.keys(patch).some((k) => !SYSTEM_SHOT_KEYS.has(k))
      const next = { ...sh, ...patch, id: sh.id, rev: content ? sh.rev + 1 : sh.rev }
      return { ...s, shots: s.shots.map((x) => (x.id === shotId ? next : x)) }
    })
  }

  /**
   * 샷 하나를 최신 값에서 고친다 — fn 은 잠금 안에서 지금 저장된 샷을 받는다 (생성 결과처럼 패널 버전을 덧붙일 때, 동시에 끝난 다른 작업의 버전을 지우지 않게).
   * fn 이 null 이면 저장하지 않는다.
   */
  async mutateShot(seq: string, shotId: string, fn: (cur: Shot) => Partial<Shot> | null, opts: ShotWriteOpts = { system: true }): Promise<Sequence> {
    return this.mutateSequence(seq, (s) => {
      const sh = s.shots.find((x) => x.id === shotId)
      if (!sh) throw new Error(`샷이 사라졌습니다: ${seq} ${shotId}`)
      if (opts.expectedRev != null && sh.rev !== opts.expectedRev) throw new ConflictError(`${sh.no} 를 그 사이 누가 고쳤습니다 — 다시 불러온 뒤 하세요`, sh)
      const patch = fn(sh)
      if (!patch) return null
      const content = !opts.system && Object.keys(patch).some((k) => !SYSTEM_SHOT_KEYS.has(k))
      return { ...s, shots: s.shots.map((x) => (x.id === shotId ? { ...sh, ...patch, id: sh.id, rev: content ? sh.rev + 1 : sh.rev } : x)) }
    })
  }

  /**
   * 승인 = 잠금 — 그 단계의 지금 그림을 확정한다. 잠긴 컷은 재생성·버전 바꾸기를 하지 않는다 (생성 계획에서 빠지고, 작업 등록도 거부).
   * approved=false 면 잠금을 푼다(검수 중으로). 그림이 없는 컷은 승인하지 않는다. 바뀐 컷 번호를 돌려준다.
   */
  async setStageApproval(seq: string, shotIds: string[], stage: 'conti' | 'image' | 'video', approved: boolean): Promise<string[]> {
    const done: string[] = []
    await this.mutateSequence(seq, (s) => {
      const ids = new Set(shotIds)
      const shots = s.shots.map((sh) => {
        if (!ids.has(sh.id) || sh.deleted) return sh
        const st = sh.stages[stage]
        if (approved ? st.status === 'approved' || !st.currentVersionId : st.status !== 'approved') return sh
        done.push(sh.no)
        return { ...sh, stages: { ...sh.stages, [stage]: { ...st, status: approved ? ('approved' as const) : ('review' as const), updatedAt: Date.now() } } }
      })
      return done.length ? { ...s, shots } : null
    })
    return done
  }

  /**
   * 멀티샷으로 묶기 — 이어지는(지운 컷 제외) 2~9컷. 이미 다른 묶음에 있던 컷은 거기서 빠진다(남은 게 1컷이면 그 묶음은 없어진다).
   */
  async groupShots(seq: string, shotIds: string[], opts: Partial<Pick<ShotGroup, 'image' | 'video'>> = {}): Promise<ShotGroup> {
    let g!: ShotGroup
    await this.mutateSequence(seq, (s) => {
      const live = s.shots.filter((x) => !x.deleted)
      const idx = shotIds.map((id) => live.findIndex((x) => x.id === id)).sort((a, b) => a - b)
      if (idx.length < 2 || idx.length > 9) throw new Error('멀티샷은 2~9컷까지 묶을 수 있습니다')
      if (idx.some((i) => i < 0)) throw new Error('없는 컷이 있습니다')
      if (idx.some((v, k) => k > 0 && v !== idx[k - 1] + 1)) throw new Error('이어지는 컷만 묶을 수 있습니다')
      const ids = idx.map((i) => live[i].id)
      const others = s.groups
        .map((x) => ({ ...x, shotIds: x.shotIds.filter((y) => !ids.includes(y)) }))
        .filter((x) => x.shotIds.length >= 2)
      g = ShotGroup.parse({ id: randomUUID(), shotIds: ids, ...opts })
      return { ...s, groups: [...others, g] }
    })
    return g
  }

  async updateGroup(seq: string, groupId: string, patch: Partial<Pick<ShotGroup, 'image' | 'video'>>): Promise<void> {
    await this.mutateSequence(seq, (s) => {
      if (!s.groups.some((g) => g.id === groupId)) throw new Error('묶음이 없습니다')
      return { ...s, groups: s.groups.map((g) => (g.id === groupId ? ShotGroup.parse({ ...g, ...patch }) : g)) }
    })
  }

  async ungroup(seq: string, groupId: string): Promise<void> {
    await this.mutateSequence(seq, (s) => ({ ...s, groups: s.groups.filter((g) => g.id !== groupId) }))
  }

  /**
   * 룩을 그대로 최종으로 — 컷의 지금 룩(콘티) 그림을 최종 이미지 단계의 새 버전으로 (같은 파일, 크레딧 0).
   * 이미 최종 이미지가 있는 컷은 force 일 때만. 바꾼 샷 번호를 돌려준다.
   */
  async promoteLookToImage(seq: string, shotNos: string[] | 'all', force = false): Promise<string[]> {
    const done: string[] = []
    await this.mutateSequence(seq, (s) => {
    const shots = s.shots.map((sh) => {
      if (sh.deleted || (shotNos !== 'all' && !shotNos.includes(sh.no))) return sh
      if (isStageLocked(sh, 'image')) return sh // 승인된 이미지는 덮지 않는다
      const contis = sh.panels.flatMap((p) => p.versions.conti)
      const cur = contis.find((v) => v.id === sh.stages.conti.currentVersionId) ?? [...contis].sort((a, b) => b.n - a.n)[0]
      if (!cur) return sh
      if (sh.stages.image.currentVersionId && !force) return sh
      const panels = sh.panels.map((p) => ({ ...p }))
      const imgs = panels[0].versions.image
      const v = { ...cur, id: randomUUID(), n: Math.max(0, ...imgs.map((x) => x.n)) + 1, stage: 'image' as const, source: 'look' as const, parentId: cur.id, createdAt: Date.now() }
      panels[0] = { ...panels[0], versions: { ...panels[0].versions, image: [...imgs, v] } }
      done.push(sh.no)
      return { ...sh, panels, stages: { ...sh.stages, image: { ...sh.stages.image, status: 'review' as const, currentVersionId: v.id, updatedAt: Date.now() } } }
    })
    return done.length ? { ...s, shots } : null
    })
    return done
  }

  /**
   * 에셋이 바뀌면 그 에셋이 나오는 컷 전부를 재생성 필요(stale)로 표시한다 (증분 재생성 규칙).
   * 콘티 버전이 있는 샷만 — 아직 안 그린 샷은 바뀔 게 없다. 표시한 샷 수를 돌려준다.
   */
  async markStaleByAsset(tag: string): Promise<number> {
    let n = 0
    for (const { seq } of this.listSequences()) {
      await this.mutateSequence(seq, (s) => {
        const uses = (sh: Shot) => sh.characters.includes(tag) || sh.location === tag || sh.props.includes(tag)
        // 승인(잠김)된 컷은 그대로 — 바뀐 에셋으로 다시 그릴지는 사람이 잠금을 풀고 정한다
        const hit = s.shots.filter((sh) => !sh.deleted && uses(sh) && sh.stages.conti.currentVersionId && sh.stages.conti.status !== 'stale' && !isStageLocked(sh, 'conti'))
        if (!hit.length) return null
        const ids = new Set(hit.map((sh) => sh.id))
        n += hit.length
        return { ...s, shots: s.shots.map((sh) => (ids.has(sh.id) ? { ...sh, stages: { ...sh.stages, conti: { ...sh.stages.conti, status: 'stale' as const } } } : sh)) }
      })
    }
    return n
  }

  /** 에셋을 고치면 생길 일 — 저장 전 미리보기용 (이 에셋이 나오는 씬·컷, 이미 그린 컷, 승인돼 그대로 둘 컷) */
  impactOfAsset(tag: string): { seqs: string[]; shots: number; drawn: number; locked: number } {
    const seqs: string[] = []
    let shots = 0
    let drawn = 0
    let locked = 0
    for (const s of this.listSequences()) {
      const hit = s.shots.filter((sh) => !sh.deleted && (sh.characters.includes(tag) || sh.location === tag || sh.props.includes(tag)))
      if (!hit.length) continue
      seqs.push(s.seq)
      shots += hit.length
      drawn += hit.filter((sh) => sh.stages.conti.currentVersionId && !isStageLocked(sh, 'conti')).length
      locked += hit.filter((sh) => isStageLocked(sh, 'conti')).length
    }
    return { seqs, shots, drawn, locked }
  }

  // ── 에셋 (프로젝트 전체 라이브러리, .conti/assets.json) ────────────────
  // 모든 에피소드·씬이 같은 원본을 참조한다. ep 인자는 예전 호출과의 호환 + 보기용(돌려주는 ep 칸)일 뿐 저장 위치를 가르지 않는다.

  async listAssets(ep: string): Promise<EpisodeAssets> {
    if (!this.library) {
      const p = this.libraryPath()
      this.library = (await exists(p)) ? EpisodeAssets.parse(JSON.parse(await readText(p))) : EpisodeAssets.parse({ ep: 'EP01' })
    }
    return { ...this.library, ep: /^EP\d{2,}$/.test(ep) ? ep : this.library.ep }
  }

  /**
   * id 가 같으면 교체, 없으면 추가. Character.md 뷰도 다시 쓴다.
   * 글·이미지가 실제로 바뀌었으면 수정 히스토리에 한 줄 남긴다 (meta.by = 누가: 사람·AI·자동 맞춤·생성·되돌리기).
   */
  async upsertAsset(ep: string, asset: Asset, meta: AssetWriteMeta = {}): Promise<EpisodeAssets> {
    return this.serial('assets', () => this.writeAsset(ep, asset, meta))
  }

  /**
   * 지금 값을 읽어 고친 뒤 저장 — 읽기·쓰기 사이에 다른 쓰기가 끼지 않는다 (같은 에셋의 뷰 생성 작업 여러 개가 동시에 끝나도 버전이 사라지지 않게).
   */
  async mutateAsset(ep: string, id: string, fn: (cur: Asset) => Asset, meta: AssetWriteMeta = {}): Promise<{ prev: Asset; asset: Asset; rev: number }> {
    return this.serial('assets', async () => {
      const prev = (await this.listAssets(ep)).assets.find((a) => a.id === id)
      if (!prev) throw new Error(`에셋 없음: ${id}`)
      const asset = Asset.parse({ ...fn(prev), id: prev.id })
      const next = await this.writeAsset(ep, asset, meta)
      return { prev, asset, rev: next.rev }
    })
  }

  /**
   * 기존 에셋에 준 필드만 덮어쓴다 (UI 카드 수정 · MCP assets_upsert 공용).
   * 외형 필드가 실제로 바뀌면 그 에셋이 나오는 콘티 컷을 재생성 필요(stale)로 표시한다.
   */
  async patchAsset(ep: string, id: string, patch: Partial<Omit<Asset, 'id'>>, meta: AssetWriteMeta = {}): Promise<{ asset: Asset; staleShots: number; rev: number }> {
    const given = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) as Partial<Asset>
    const { prev, asset, rev } = await this.mutateAsset(ep, id, (cur) => ({ ...cur, ...given }), meta)
    const changed = VISUAL_ASSET_KEYS.some(
      (k) => k in given && JSON.stringify(given[k]) !== JSON.stringify(prev[k]) && (k !== 'descriptionKo' || !asset.anchorEn.trim()),
    )
    const staleShots = changed ? await this.markStaleByAsset(asset.tag) : 0
    return { asset, staleShots, rev }
  }

  // ── 확인 질문 (.conti/review.json) ─────────────────────────────────────────

  async listReview(): Promise<ReviewItem[]> {
    const p = join(this.root, PROJECT_DIRS.state, 'review.json')
    if (!(await exists(p))) return []
    try {
      return z.array(ReviewItem).parse(JSON.parse(await readText(p)))
    } catch {
      return []
    }
  }

  private async saveReview(items: ReviewItem[]) {
    await writeAtomic(join(this.root, PROJECT_DIRS.state, 'review.json'), JSON.stringify(items, null, 2) + '\n')
    this.emit({ type: 'review' })
  }

  /** AI 가 질문을 남긴다. 같은 에셋·같은 질문이 아직 열려 있으면 새로 쓰지 않고 바꾼다 */
  async addReview(input: Array<Omit<ReviewItem, 'id' | 'createdAt' | 'status'>>): Promise<ReviewItem[]> {
    const items = await this.listReview()
    const out: ReviewItem[] = []
    for (const q of input) {
      const same = items.find((x) => x.status === 'open' && x.question === q.question && x.tag === q.tag && x.seq === q.seq)
      const item = ReviewItem.parse({ ...same, ...q, id: same?.id ?? randomUUID(), createdAt: same?.createdAt ?? Date.now(), status: 'open' })
      if (same) items[items.indexOf(same)] = item
      else items.push(item)
      out.push(item)
    }
    await this.saveReview(items)
    return out
  }

  /**
   * 답한다: ok = 지금 임시값으로 확정 / option = 그 선택지의 변경을 바로 적용 / text = 직접 쓴 답 (반영은 AI 가 — 호출자가 넘긴다).
   * 선택지의 에셋 변경은 사람이 고친 것으로 히스토리에 남고, 외형이 바뀌면 그 에셋이 나오는 콘티는 재생성 필요가 된다.
   */
  async resolveReview(id: string, choice: { ok: true } | { option: number } | { text: string }): Promise<{ item: ReviewItem; staleShots: number }> {
    const items = await this.listReview()
    const i = items.findIndex((x) => x.id === id)
    if (i === -1) throw new Error('확인 질문이 없습니다')
    const item = items[i]
    let staleShots = 0
    if ('option' in choice) {
      const opt = item.options[choice.option]
      if (!opt) throw new Error('선택지가 없습니다')
      staleShots = await this.applyReview(item, opt.apply)
      items[i] = { ...item, status: 'applied', answer: opt.label, resolvedAt: Date.now() }
    } else if ('text' in choice) {
      items[i] = { ...item, status: 'answered', answer: choice.text.trim(), resolvedAt: Date.now() }
    } else {
      items[i] = { ...item, status: 'ok', answer: item.current, resolvedAt: Date.now() }
    }
    await this.saveReview(items)
    return { item: items[i], staleShots }
  }

  private async applyReview(item: ReviewItem, apply?: ReviewApply): Promise<number> {
    if (!apply) return 0
    let stale = 0
    const ep = item.ep ?? (item.seq ? this.sequences.get(item.seq)?.ep : undefined) ?? 'EP01'
    for (const a of apply.assets ?? []) {
      const hit = (await this.listAssets(ep)).assets.find((x) => x.tag === a.tag)
      if (!hit) throw new Error(`에셋이 없습니다: ${a.tag}`)
      stale += (await this.patchAsset(ep, hit.id, a.patch as Partial<Asset>, { note: `확인 질문: ${item.question.slice(0, 40)}` })).staleShots
    }
    const p = apply.project
    if (p && (p.style || p.look || p.world)) {
      const cur = this.project
      await this.updateProject({
        style: p.style ? { ...cur.style, ...p.style } : cur.style,
        look: p.look ? { ...cur.look, ...p.look } : cur.look,
        world: p.world ? { ...cur.world, ...p.world } : cur.world,
      } as Partial<Project>)
    }
    return stale
  }

  // ── 에셋 수정 히스토리 · 씬 연결 · 복제 ──────────────────────────────────

  /** 한 에셋의 히스토리 (최신이 앞) */
  async assetHistory(ep: string, assetId: string): Promise<AssetHistoryEntry[]> {
    const p = this.historyPath(ep)
    if (!(await exists(p))) return []
    const out: AssetHistoryEntry[] = []
    for (const line of (await readText(p)).split('\n')) {
      if (!line.trim()) continue
      try {
        const e = JSON.parse(line) as AssetHistoryEntry
        if (e.assetId === assetId) out.push(e)
      } catch {
        /* 깨진 줄은 건너뛴다 */
      }
    }
    return out.reverse()
  }

  /**
   * 글을 그 히스토리 항목 시점으로 되돌린다 (그 항목의 snapshot 을 덮어씀). 씬 연결(usedIn)은 그대로 둔다.
   * 한·영 짝이 둘 다 있으면 서로 맞춰진 것으로 기록해 다시 번역하지 않는다.
   */
  async restoreAsset(ep: string, id: string, entryId: string): Promise<{ asset: Asset; staleShots: number }> {
    const entry = (await this.assetHistory(ep, id)).find((e) => e.id === entryId)
    if (!entry) throw new Error('히스토리 항목이 없습니다')
    const cur = await this.requireAsset(ep, id)
    const patch: Record<string, unknown> = {}
    for (const [f, v] of Object.entries(entry.snapshot)) {
      if (f === 'usedIn' || v === undefined) continue // 그 시점 기록에 없던 칸(예전 히스토리)은 그대로 둔다
      if (v == null) {
        if (f === 'status') continue
        if (f === 'subkind' || f === 'baseId' || f === 'ownerTag' || f === 'variantKo') patch[f] = undefined
        else if (cur[f as keyof Asset] != null) patch[f] = ''
      } else patch[f] = v
    }
    let koSync = cur.koSync
    for (const p of KO_PAIRS) {
      const en = (patch[p.en] ?? cur[p.en] ?? '') as string
      const ko = (patch[p.ko] ?? cur[p.ko] ?? '') as string
      if (en.trim() && ko.trim()) koSync = withKoSync({ koSync }, p.en, { en, ko })
    }
    const when = new Date(entry.at).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    const r = await this.patchAsset(ep, id, { ...patch, koSync } as Partial<Asset>, { by: 'restore', action: 'restore', note: `${when} 시점으로` })
    return { asset: r.asset, staleShots: r.staleShots }
  }

  /** 예전 이미지 버전을 다시 현재로 — 같은 파일을 새 번호로 추가한다 (최신 번호 = 현재, 크레딧 0) */
  async restoreAssetImage(ep: string, id: string, view: string, versionId: string): Promise<{ asset: Asset; staleShots: number }> {
    const cur = await this.requireAsset(ep, id)
    const vers = cur.views[view] ?? []
    const v = vers.find((x) => x.id === versionId)
    if (!v) throw new Error('이미지 버전이 없습니다')
    const n = Math.max(...vers.map((x) => x.n)) + 1
    const copy = { ...v, id: randomUUID(), n, parentId: v.id, createdAt: Date.now() }
    const r = await this.patchAsset(ep, id, { views: { ...cur.views, [view]: [...vers, copy] } }, { by: 'restore', action: 'restore', note: `${view} v${v.n} 을 다시 현재로` })
    return { asset: r.asset, staleShots: r.staleShots }
  }

  /** 다른 씬의 에셋을 이 씬에서도 그대로 쓴다 (같은 에셋 — 고치면 양쪽에 반영) */
  async linkAsset(ep: string, id: string, seq: string): Promise<Asset> {
    const cur = await this.requireAsset(ep, id)
    if (cur.usedIn.includes(seq)) return cur
    return (await this.patchAsset(ep, id, { usedIn: [...cur.usedIn, seq].sort() }, { action: 'link', note: `${seq} 에서도 쓰기` })).asset
  }

  /** 이 씬에서 뺀다. 이 씬 샷이 태그로 쓰고 있으면 거부 */
  async unlinkAsset(ep: string, id: string, seq: string): Promise<Asset> {
    const cur = await this.requireAsset(ep, id)
    const using = (this.sequences.get(seq)?.shots ?? []).filter((sh) => shotUsesTag(sh, cur.tag)).length
    if (using) throw new Error(`${seq} 샷 ${using}개가 ${cur.tag} 를 쓰고 있어 뺄 수 없습니다`)
    return (await this.patchAsset(ep, id, { usedIn: cur.usedIn.filter((s) => s !== seq) }, { action: 'unlink', note: `${seq} 에서 빼기` })).asset
  }

  /**
   * 복제해서 변형 — 글·이미지 버전을 그대로 가진 새 에셋(새 태그)을 이 씬용으로 만든다.
   * replaceInSeq 면 이 씬 샷의 원래 태그를 새 태그로 바꾸고 원래 에셋을 이 씬에서 뺀다 (이 씬의 경찰차는 B 로).
   */
  async copyAsset(ep: string, id: string, seq: string, init: { tag: string; nameKo: string; replaceInSeq?: boolean; variantKo?: string }): Promise<{ asset: Asset; retagged: number }> {
    const src = await this.requireAsset(ep, id)
    const tag = init.tag.trim().normalize('NFC')
    if (!/^@\S+$/.test(tag)) throw new Error('태그는 @로 시작하고 띄어쓰기가 없어야 합니다')
    if ((await this.listAssets(ep)).assets.some((a) => a.tag === tag)) throw new Error(`이미 있는 태그입니다: ${tag}`)
    // 변형은 원본과 관계를 남긴다 (baseId) — 원본을 고쳐도 변형은 그대로, 계보는 화면에서 보인다
    const asset = Asset.parse({ ...src, id: randomUUID(), tag, nameKo: init.nameKo.trim() || src.nameKo, usedIn: [seq], rev: 0, baseId: src.id, variantKo: init.variantKo?.trim() || undefined, work: undefined })
    await this.upsertAsset(ep, asset, { action: 'copy', note: `${src.tag} 에서 복제` })
    let retagged = 0
    if (init.replaceInSeq) {
      retagged = await this.retagShots(seq, src.tag, tag)
      if (src.usedIn.includes(seq)) await this.patchAsset(ep, src.id, { usedIn: src.usedIn.filter((s) => s !== seq) }, { action: 'unlink', note: `${seq} 은 ${tag} 로` })
    }
    return { asset, retagged }
  }

  /** 이 씬 샷의 태그를 바꾼다 (인물·장소·소품). 바꾼 샷 수 */
  async retagShots(seq: string, from: string, to: string): Promise<number> {
    if (!this.sequences.has(seq)) return 0
    let n = 0
    await this.mutateSequence(seq, (s) => {
      const shots = s.shots.map((sh) => {
        if (!shotUsesTag(sh, from)) return sh
        n++
        const swap = (xs: string[]) => xs.map((x) => (x === from ? to : x))
        return { ...sh, characters: swap(sh.characters), props: swap(sh.props), location: sh.location === from ? to : sh.location, rev: sh.rev + 1 }
      })
      return n ? { ...s, shots } : null
    })
    return n
  }

  // ── 내부 ────────────────────────────────────────────────────────────────

  private locks = new Map<string, Promise<unknown>>()

  /**
   * 같은 key(시퀀스 하나 · 에셋 라이브러리 · 프로젝트) 쓰기를 한 줄로 세운다 — 사람·AI(MCP)·생성 결과가 같은 프로세스의 이 store 로만 쓰므로
   * 여기서 줄 세우면 읽기-고치기-쓰기 사이에 끼어드는 쓰기가 없다.
   */
  private serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const run = (this.locks.get(key) ?? Promise.resolve()).then(fn, fn)
    this.locks.set(
      key,
      run.catch(() => undefined),
    )
    return run
  }

  private async writeAsset(ep: string, asset: Asset, meta: AssetWriteMeta): Promise<EpisodeAssets> {
    const prev = await this.listAssets(ep)
    const idx = prev.assets.findIndex((a) => a.id === asset.id)
    const before = idx === -1 ? undefined : prev.assets[idx]
    if (before && meta.expectedRev != null && before.rev !== meta.expectedRev) throw new ConflictError(`${before.tag} 를 그 사이 누가 고쳤습니다 — 다시 불러온 뒤 하세요`, before)
    // 사람·AI·되돌리기가 글을 바꾸면 rev 가 오른다 (이미지 생성·한영 자동 맞춤은 안 올림 — 남의 편집과 충돌하지 않게)
    const textChanged = !!before && diffAsset(before, asset).changes.length > 0
    const bump = textChanged && meta.by !== 'gen' && meta.by !== 'auto'
    const saved = before ? Asset.parse({ ...asset, rev: bump ? before.rev + 1 : before.rev }) : asset
    const assets = idx === -1 ? [...prev.assets, saved] : prev.assets.map((a, i) => (i === idx ? saved : a))
    const next = EpisodeAssets.parse({ ...prev, assets, rev: prev.rev + 1 })
    this.library = next
    await this.logAssetChange(before, saved, meta)
    await writeAtomic(this.libraryPath(), JSON.stringify({ ...next, ep: this.library.ep }, null, 2) + '\n')
    await this.writeCharacterViews(next)
    this.emit({ type: 'assets', ep, assets: { ...next, ep } })
    return { ...next, ep }
  }

  /** 에피소드마다 Character.md — 그 에피소드 씬에 나오는 에셋 + 어느 씬에도 안 걸린 에셋 (기존 Gen* 스킬이 읽는다) */
  private async writeCharacterViews(lib: EpisodeAssets) {
    const seqs = this.listSequences()
    const eps = [...new Set([...seqs.map((x) => x.ep), ...Object.values(this.project.episodeMap)])]
    if (!eps.length) eps.push('EP01')
    for (const ep of eps.sort()) {
      const inEp = new Set(seqs.filter((x) => x.ep === ep).map((x) => x.seq))
      const assets = lib.assets.filter((a) => {
        const used = assetSeqs(a, seqs)
        return !used.length || used.some((q) => inEp.has(q))
      })
      await this.writeView(`${PROJECT_DIRS.character(ep)}/Character.md`, renderCharacterMd({ ...lib, ep, assets }))
    }
  }

  private async requireAsset(ep: string, id: string): Promise<Asset> {
    const a = (await this.listAssets(ep)).assets.find((x) => x.id === id)
    if (!a) throw new Error(`에셋 없음: ${id}`)
    return a
  }

  private historyPath(_ep?: string): string {
    return join(this.root, PROJECT_DIRS.state, 'asset-history.ndjson')
  }

  private async logAssetChange(prev: Asset | undefined, next: Asset, meta: AssetWriteMeta) {
    const { changes, images } = diffAsset(prev, next)
    if (prev && !changes.length && !images.length) return
    const action = meta.action ?? (!prev ? 'create' : !changes.length ? 'image' : 'edit')
    const entry: AssetHistoryEntry = {
      id: randomUUID(),
      at: Date.now(),
      assetId: next.id,
      tag: next.tag,
      by: meta.by ?? 'user',
      ...(() => {
        const who = meta.userId ? { userId: meta.userId, userName: meta.userName } : this.actor()
        return { ...(who.userId ? { userId: who.userId } : {}), ...(who.userName ? { userName: who.userName } : {}) }
      })(),
      action,
      ...(meta.note ? { note: meta.note } : {}),
      changes,
      images,
      snapshot: assetSnapshot(next),
    }
    const p = this.historyPath()
    await mkdir(dirname(p), { recursive: true })
    await appendFile(p, JSON.stringify(entry) + '\n', 'utf8')
  }

  private library: EpisodeAssets | null = null

  private libraryPath(): string {
    return join(this.root, PROJECT_DIRS.state, 'assets.json')
  }

  // ── 마이그레이션 (데이터 유실 0) ───────────────────────────────────────
  /** 열 때 예전 형식이 보이면: .conti 전체를 backup/<시각>/ 에 복사 → 에피소드 에셋을 프로젝트 라이브러리로 합침 → 저장 형식 2 로 다시 씀 */
  private legacy = false
  migrationReport: { backup?: string; merged: number; split: Array<{ from: string; to: string; ep: string }> } | null = null

  private async migrate() {
    const state = join(this.root, PROJECT_DIRS.state)
    const epsDir = join(state, 'episodes')
    const epAssetFiles: Array<{ ep: string; path: string; history: string }> = []
    if (await exists(epsDir)) {
      for (const ep of (await readdir(epsDir)).sort()) {
        const path = join(epsDir, ep, 'assets.json')
        if (await exists(path)) epAssetFiles.push({ ep, path, history: join(epsDir, ep, 'asset-history.ndjson') })
      }
    }
    const needLib = !(await exists(this.libraryPath())) && epAssetFiles.length > 0
    if (!needLib && !this.legacy) return
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    const backup = join(state, 'backup', stamp)
    await mkdir(backup, { recursive: true })
    for (const name of await readdir(state)) {
      if (['backup', 'cache', 'agent', 'uploads'].includes(name)) continue
      await cp(join(state, name), join(backup, name), { recursive: true })
    }
    const report: NonNullable<ProjectStore['migrationReport']> = { backup: `${PROJECT_DIRS.state}/backup/${stamp}`, merged: 0, split: [] }
    if (needLib) {
      const out: Asset[] = []
      const reviews: Array<Omit<ReviewItem, 'id' | 'createdAt' | 'status'>> = []
      const same = (a: Asset, b: Asset) => a.kind === b.kind && a.state === b.state && a.nameKo === b.nameKo && a.anchorEn.trim() === b.anchorEn.trim() && a.descriptionKo.trim() === b.descriptionKo.trim()
      for (const f of epAssetFiles) {
        const ea = EpisodeAssets.parse(JSON.parse(await readText(f.path)))
        for (const a of ea.assets) {
          const hit = out.find((x) => x.tag === a.tag)
          if (!hit) {
            out.push(out.some((x) => x.id === a.id) ? { ...a, id: randomUUID() } : a)
            continue
          }
          if (same(hit, a)) {
            // 같은 에셋 — 씬 연결과 이미지 버전을 합친다 (자동으로 합치는 건 내용이 완전히 같을 때만)
            const views = { ...hit.views }
            for (const [v, vs] of Object.entries(a.views)) views[v] = [...(views[v] ?? []), ...vs.filter((x) => !(views[v] ?? []).some((y) => y.id === x.id))]
            out[out.indexOf(hit)] = { ...hit, usedIn: [...new Set([...hit.usedIn, ...a.usedIn])].sort(), views }
            report.merged++
            continue
          }
          // 같은 태그인데 내용이 다르다 — 합치지 않고 이 에피소드 쪽을 새 태그로 나누고 사람에게 묻는다
          const to = `${a.tag}_${f.ep}`
          out.push({ ...a, id: out.some((x) => x.id === a.id) ? randomUUID() : a.id, tag: to })
          for (const sq of this.listSequences().filter((x) => x.ep === f.ep)) await this.retagShots(sq.seq, a.tag, to)
          report.split.push({ from: a.tag, to, ep: f.ep })
          reviews.push({ area: 'assets', ep: f.ep, tag: to, question: `${a.tag} 가 에피소드마다 내용이 달라 ${f.ep} 쪽을 ${to} 로 나눴습니다 — 같은 것이면 하나로 합치고, 다르면 변형으로 두세요`, current: `${f.ep}: ${a.nameKo} — ${(a.descriptionKo || a.anchorEn).slice(0, 80)}`, options: [] } as never)
        }
      }
      this.library = EpisodeAssets.parse({ ep: epAssetFiles[0]?.ep ?? 'EP01', assets: out })
      await writeAtomic(this.libraryPath(), JSON.stringify(this.library, null, 2) + '\n')
      // 수정 히스토리도 하나로 (시간순)
      const lines: Array<{ at: number; line: string }> = []
      for (const f of epAssetFiles) {
        if (!(await exists(f.history))) continue
        for (const line of (await readText(f.history)).split('\n')) {
          if (!line.trim()) continue
          try {
            lines.push({ at: (JSON.parse(line) as AssetHistoryEntry).at ?? 0, line })
          } catch {
            /* 깨진 줄은 백업에만 남는다 */
          }
        }
      }
      if (lines.length) {
        const hp = this.historyPath()
        const existing = (await exists(hp)) ? await readText(hp) : ''
        await writeAtomic(hp, existing + lines.sort((a, b) => a.at - b.at).map((x) => x.line).join('\n') + '\n')
      }
      // 예전 파일은 지우지 않고 이름만 바꾼다 (백업에도 있다)
      for (const f of epAssetFiles) {
        await rename(f.path, `${f.path}.migrated`)
        if (await exists(f.history)) await rename(f.history, `${f.history}.migrated`)
      }
      if (reviews.length) await this.addReview(reviews)
      await this.writeCharacterViews(this.library)
    }
    // 저장 형식 2 로 다시 쓴다 (새 칸은 기본값)
    await this.saveProject()
    for (const sq of this.listSequences()) await this.saveSequence(sq)
    this.migrationReport = report
  }

  private requireSequence(seq: string): Sequence {
    const s = this.sequences.get(seq)
    if (!s) throw new Error(`시퀀스 없음: ${seq}`)
    return s
  }

  private emit(e: StoreEvent) {
    for (const l of this.listeners) l(e)
  }

  private seqPath(ep: string, seq: string): string {
    return join(this.root, PROJECT_DIRS.state, 'episodes', ep, 'sequences', `${seq}.json`)
  }

  private async saveProject() {
    await writeAtomic(join(this.root, PROJECT_DIRS.state, 'project.json'), JSON.stringify(this.project, null, 2) + '\n')
  }

  private async saveSequence(s: Sequence) {
    await writeAtomic(this.seqPath(s.ep, s.seq), JSON.stringify(s, null, 2) + '\n')
  }

  private async loadSequences() {
    const epsDir = join(this.root, PROJECT_DIRS.state, 'episodes')
    if (!(await exists(epsDir))) return
    for (const ep of await readdir(epsDir)) {
      const dir = join(epsDir, ep, 'sequences')
      if (!(await exists(dir))) continue
      for (const f of await readdir(dir)) {
        if (!f.endsWith('.json')) continue
        const raw = JSON.parse(await readText(join(dir, f)))
        if (raw.schemaVersion !== 2) this.legacy = true
        const s = Sequence.parse(raw)
        this.sequences.set(s.seq, s)
      }
    }
  }

  private async ensureSequenceDirs(s: Sequence) {
    for (const rel of [
      PROJECT_DIRS.conti(s.ep, s.seq),
      PROJECT_DIRS.image(s.ep, s.seq),
      PROJECT_DIRS.video(s.ep, s.seq),
      PROJECT_DIRS.assetSub(s.ep, 'char'),
      PROJECT_DIRS.assetSub(s.ep, 'loc'),
      PROJECT_DIRS.assetSub(s.ep, 'prop'),
    ]) {
      await mkdir(absPath(this.root, rel), { recursive: true })
    }
  }

  /** md 뷰는 생성할 때마다 해시를 views.json 에 적어 둔다 — 외부 수정 감지용. */
  private async writeView(rel: string, content: string) {
    await writeAtomic(absPath(this.root, rel), content)
    const vp = join(this.root, PROJECT_DIRS.state, 'views.json')
    const views: Record<string, string> = (await exists(vp)) ? JSON.parse(await readText(vp)) : {}
    views[rel] = sha256(content)
    await writeAtomic(vp, JSON.stringify(views, null, 2) + '\n')
  }

  private async writeProjectViews() {
    const p = this.project
    await this.writeView(
      'config.md',
      renderConfigMd({ code: p.code, title: p.title, type: p.type, episodeMap: p.episodeMap }),
    )
    const ppPath = join(this.root, 'Projectprompt.md')
    const existing = (await exists(ppPath)) ? await readText(ppPath) : ''
    const next = upsertStyleAnchor(existing, p)
    if (next !== existing) await writeAtomic(ppPath, next)
  }

  private async writeSequenceViews(s: Sequence) {
    await this.writeView(`${PROJECT_DIRS.conti(s.ep, s.seq)}/shotlist_${s.seq}.md`, renderShotlistMd(s))
    // Sceneprompt / Shotprompt 는 내용이 없을 때만 빈 파일을 만들어 둔다 (기존 스킬 호환)
    for (const name of ['Sceneprompt.md', 'Shotprompt.md']) {
      const p = absPath(this.root, `${PROJECT_DIRS.image(s.ep, s.seq)}/${name}`)
      if (!(await exists(p))) await writeAtomic(p, '')
    }
  }
}

export type StoreEvent =
  | { type: 'project'; project: Project }
  | { type: 'sequence'; sequence: Sequence }
  | { type: 'assets'; ep: string; assets: EpisodeAssets }
  | { type: 'review' }

export async function readJsonIfExists<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T
  } catch {
    return null
  }
}

export { EpisodeAssets }
