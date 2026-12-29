// AgentHost — 앱 MCP 서버를 띄우고, 로그인된 CLI(claude/codex)로 세션을 열어 이벤트를 렌더러로 흘린다.
// 유료 요청(승인 카드)은 여기서 판정 → JobService(genengine) 가 생성한다. 모든 생성은 이 한 통로다.
import { app, nativeImage, type BrowserWindow } from 'electron'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { mkdir, readFile, appendFile, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { createContiMcp, type JobView as McpJobView, type SpendKind, type SpendRequest } from '@conti/mcp'
import { adapters, friendlyAgentError, pickAvailable, runStructured, type AgentEvent, type AgentKind, type AgentSession } from '@conti/agents'
import { ProjectStore, writeAtomic, exists, readText } from '@conti/core'
import { KO_PAIRS, VIDEO_SLOT_SECTIONS, assetJobCount, costParams, flowTextKo, innerCutsOf, type VideoPlan, type VideoSlotSection, koState, unitBeats, videoSlotsKey, videoUnits, withKoSync, type KoPairEn } from '@conti/domain'
import { EN_TO_KO_SCHEMA, KO_TO_EN_SCHEMA, MERGE_KO_EN_SCHEMA, enToKoPrompt, koToEnPrompt, mergeKoEnPrompt, promptInput, type EnToKoItem, type KoToEnItem, type MergeItem, JobService, ModelTable, RealCodexImage, RealHiggsfieldCli, analyzeConti, driftCheck, engineFor, expandNeighbors, planRequest, type JobEvent, type JobRecord, type RunAi } from '@conti/genengine'
import type { KoChange } from '../shared/ipc'
import type { AgentAvailability, AgentUiEvent, ChatMessage, JobView, SpendPreview, SpendRequestView, ThreadInfo } from '../shared/agent-ipc'
import { log } from './log'
import type { Notifier, CreditsService } from './notify'

interface LiveThread {
  info: ThreadInfo
  session: AgentSession | null
  currentAssistantId: string | null
}

/** 멀티샷 한 장(격자)을 같은 칸으로 — 칸 사이 흰 여백이 들어가지 않게 가장자리를 조금(1.5%) 깎는다 */
async function splitGridImage(abs: string, rows: number, cols: number): Promise<Buffer[]> {
  const img = nativeImage.createFromPath(abs)
  const { width, height } = img.getSize()
  if (!width || !height) throw new Error('멀티샷 이미지를 읽지 못했습니다')
  const cw = Math.floor(width / cols)
  const ch = Math.floor(height / rows)
  const ix = Math.round(cw * 0.015)
  const iy = Math.round(ch * 0.015)
  const out: Buffer[] = []
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) out.push(img.crop({ x: c * cw + ix, y: r * ch + iy, width: cw - 2 * ix, height: ch - 2 * iy }).toPNG())
  return out
}

const SPEND_LABEL: Record<string, string> = { conti_generate: '룩(콘티)', assets_generate: '에셋 시트', image_generate: '최종 이미지', image_edit: '이미지 수정', panel_restyle: '다시 그리기', video_generate: '영상' }
const spendTarget = (v: SpendRequestView, shotNo?: string) => ({
  nav: v.kind === 'assets_generate' ? 'Assets' : v.kind === 'video_generate' ? 'Video' : 'Conti',
  seq: v.seq,
  shotNo: shotNo ?? v.shots?.[0],
})
const targetLabel = (j: JobRecord) => (j.target.type === 'shot' ? `${j.target.seq} ${j.target.shotNo}` : j.target.type === 'background' ? `${j.target.seq} 배경` : `${j.target.tag} ${j.target.view}`)

export function jobView(j: JobRecord): JobView {
  return {
    id: j.id,
    requestId: j.requestId,
    status: j.status,
    kind: j.kind,
    target: targetLabel(j),
    seq: j.target.type === 'shot' ? j.target.seq : undefined,
    shotNo: j.target.type === 'shot' ? j.target.shotNo : undefined,
    model: j.model,
    outFile: j.outFile,
    error: j.error,
    lint: j.lint,
    createdAt: j.createdAt,
    updatedAt: j.updatedAt,
  }
}

export class AgentHost {
  private mcp: ReturnType<typeof createContiMcp> | null = null
  private mcpInfo: { url: string; token: string } | null = null
  private threads = new Map<string, LiveThread>()
  private spends = new Map<string, SpendRequestView>()
  private jobsvc: JobService | null = null
  private models: ModelTable | null = null

  constructor(
    private store: ProjectStore,
    private getWindow: () => BrowserWindow | null,
    /** 테스트·검증용으로 CLI 를 바꿔 끼운다 (기본 실제 higgsfield) */
    private makeCli: () => ConstructorParameters<typeof JobService>[0]['cli'] = () => new RealHiggsfieldCli({ bin: process.env.CONTI_HIGGSFIELD_BIN || undefined }),
    /** 앱 전체 서비스 — 알림 센터 · 계정 크레딧 (프로젝트가 바뀌어도 하나) */
    private services: { notify?: Notifier; credits?: CreditsService } = {},
  ) {}

  /** 작업 버튼으로 연 스레드 — 끝나면 알림 */
  private tasks = new Map<string, { task: 'setup' | 'breakdown' | 'review'; seq?: string; label?: string }>()

  /** 번들 위치: 개발 중엔 저장소의 agent-bundle, 패키징 후엔 resources/agent-bundle */
  bundleDir(): string {
    const packaged = join(process.resourcesPath ?? '', 'agent-bundle')
    const dev = join(app.getAppPath(), '..', '..', 'agent-bundle')
    return app.isPackaged ? packaged : dev
  }

  private emit(e: AgentUiEvent) {
    this.getWindow()?.webContents.send('agent:event', e)
  }

  private viewOf(req: SpendRequest): SpendRequestView {
    const prev = this.spends.get(req.requestId)
    const args = req.args as { seq?: string; shots?: unknown; units?: unknown }
    return {
      requestId: req.requestId,
      kind: req.kind,
      count: req.count,
      status: prev?.status ?? (req.status as SpendRequestView['status']),
      seq: args?.seq,
      shots: Array.isArray(args?.shots) ? (args.shots as string[]) : Array.isArray(args?.units) ? (args.units as string[]) : undefined,
      createdAt: req.createdAt,
      error: req.error,
      parentRequestId: req.parentRequestId,
      progress: prev?.progress,
      analysis: prev?.analysis,
      drift: prev?.drift,
    }
  }

  // ── GenConti2Img: 콘티 Vision 분석 · 드리프트 확인 ─────────────────────────
  /** AI 구조화 호출 (로그인된 Claude → Codex). 검증은 CONTI_FAKE_ANALYSIS=1 로 고정 응답 */
  private async aiRunner(): Promise<RunAi> {
    if (process.env.CONTI_FAKE_ANALYSIS) {
      return (async (req: { prompt: string; schema: Record<string, unknown> }) => {
        if (process.env.CONTI_FAKE_DELAY_MS) await new Promise((r) => setTimeout(r, Number(process.env.CONTI_FAKE_DELAY_MS))) // 실제 AI 처럼 늦게
        const props = (req.schema as { properties: Record<string, unknown> }).properties
        if ('fields' in props) {
          const inp = promptInput<Array<{ field: string; koEdited: string }>>(req.prompt) ?? []
          return { data: { fields: inp.map((x) => ({ field: x.field, en: `[fake] ${x.koEdited}`, changesKo: [`${x.field} 바뀜 (fake)`] })) } }
        }
        if ('items' in props && JSON.stringify(req.schema).includes('changesKo')) {
          const inp = promptInput<Array<{ id: string; field: string; ko: string; en: string }>>(req.prompt) ?? []
          return { data: { items: inp.map((x) => ({ id: x.id, field: x.field, en: `[merged] ${x.en} + ${x.ko}`, ko: `[번역] [merged] ${x.en} + ${x.ko}`, changesKo: ['한글 내용을 영문에 합침 (fake)'] })) } }
        }
        if ('items' in props) {
          const inp = promptInput<Array<{ id: string; field: string; en: string }>>(req.prompt) ?? []
          return { data: { items: inp.map((x) => ({ id: x.id, field: x.field, ko: `[번역] ${x.en}` })) } }
        }
        if ('promptKo' in props) return { data: { promptKo: `[번역] ${(/<<<PROMPT\n([\s\S]*?)\nPROMPT>>>/.exec(req.prompt) ?? [])[1] ?? ''}` } }
        if ('units' in props) return { data: { units: [...req.prompt.matchAll(/^### UNIT (\S+)$/gm)].map((m) => ({ id: m[1], sceneEn: `[fake] scene ${m[1]}`, blockingEn: '[fake] blocking', actionTimingEn: `[fake] ${(/<<<FLOW\n([\s\S]*?)\nFLOW>>>/.exec(req.prompt.slice(m.index)) ?? [])[1]?.split('\n').slice(-1)[0] ?? ''}`, physicsEn: '[fake] physics', lightingEn: '[fake] light', audioEn: '[fake] wind', sceneKo: '[번역] 장면', blockingKo: '[번역] 블로킹', actionTimingKo: '[번역] 시간대별 행동', physicsKo: '[번역] 물리', lightingKo: '[번역] 조명', audioKo: '[번역] 바람 소리' })) } }
        if ('sectionEn' in props) return { data: { sectionEn: `[fake en] ${(/<<<TEXT\n([\s\S]*?)\nTEXT>>>/.exec(req.prompt) ?? [])[1] ?? ''}` } }
        if ('sectionKo' in props) return { data: { sectionKo: `[번역] ${(/<<<TEXT\n([\s\S]*?)\nTEXT>>>/.exec(req.prompt) ?? [])[1] ?? ''}` } }
        if ('actions' in props) return { data: { actions: [...req.prompt.matchAll(/^- (\d{4}): (.*)$/gm)].map((m) => ({ no: m[1], actionEn: `[fake] ${m[2]}` })) } }
        if ('actionEn' in props) return { data: { actionEn: `[fake] ${(/<<<ACTION\n([\s\S]*?)\nACTION>>>/.exec(req.prompt) ?? [])[1] ?? ''}` } }
        if ('instructionEn' in props) return { data: { instructionEn: `[fake] ${(/<<<EDIT\n([\s\S]*?)\nEDIT>>>/.exec(req.prompt) ?? [])[1] ?? ''}` } }
        if ('styleEn' in props) return { data: { styleEn: `[fake] ${(/<<<STYLE\n([\s\S]*?)\nSTYLE>>>/.exec(req.prompt) ?? [])[1] ?? ''} style.` } }
        if ('checks' in props) return { data: { checks: [...req.prompt.matchAll(/- (\d{4}): generated image/g)].map((m) => ({ no: m[1], tag: '@?', ok: true })) } }
        const shots = [...req.prompt.matchAll(/- (\d{4}): storyboard = image \d+; listed size (\w+|\?); characters ([^;]*);/g)].map((m) => ({ no: m[1], shotSize: m[2] === '?' ? 'MS' : m[2], angleEn: 'eye-level', expressionEn: m[3] === 'none' ? '' : 'jaw set, a held blink', useConti: true, people: m[3] === 'none' ? 0 : m[3].split(',').length }))
        return { data: { shots, locationMapEn: /LOCATION MAP/.test(req.prompt) ? 'Camera at the road shoulder facing east; light from screen left.' : undefined } }
      }) as unknown as RunAi
    }
    const kind = await pickAvailable('claude')
    if (!kind) throw new Error('로그인된 AI(Claude 또는 Codex)가 없어 콘티를 분석할 수 없습니다 — 설정 › 계정')
    return (async (req: { prompt: string; images: string[]; schema: Record<string, unknown> }) => {
      try {
        const r = await runStructured({ kind, cwd: this.store.root, prompt: req.prompt, images: req.images, schema: req.schema, timeoutMs: 240_000 })
        return { data: r.data }
      } catch (e) {
        // 로그인 만료·한도는 할 일로 바꿔서 (화면·알림에 그대로 뜬다)
        const msg = (e as Error).message
        const nice = friendlyAgentError(kind, msg)
        if (nice === msg) throw e
        throw new Error(nice)
      }
    }) as unknown as RunAi
  }

  /** 샷 묘사(한국어) → 콘티·이미지 프롬프트의 Action 영문 한 문장 (텍스트만) */
  async actionToEn(ko: string): Promise<string> {
    const run = await this.aiRunner()
    const prompt = [
      'Rewrite this Korean storyboard shot description as ONE English sentence for an image prompt "Action:" line.',
      'Describe the visible STATE at this moment (who, where in frame, body and hands, what is happening), not a sequence of transitions. Present tense, concrete, no camera or lens words, no character appearance, no real names or brands. Keep sounds out unless visible.',
      '<<<ACTION',
      ko.trim(),
      'ACTION>>>',
    ].join('\n')
    const r = await run<{ actionEn: string }>({ prompt, images: [], schema: { type: 'object', properties: { actionEn: { type: 'string' } }, required: ['actionEn'] } })
    const en = (r.data.actionEn ?? '').trim()
    if (!en) throw new Error('묘사를 영문으로 옮기지 못했습니다')
    return en
  }

  /**
   * 생성 전에: 영문 Action 이 없는 컷의 한글 묘사를 한 번에 영문으로 (프롬프트에 한글이 섞이면 그림이 흔들린다).
   * 실패해도 생성은 막지 않는다 — 한글이 그대로 들어간다.
   */
  async fillActionEn(seq: string, nos: string[]): Promise<void> {
    const s = this.store.getSequence(seq)
    if (!s) return
    const todo = s.shots.filter((x) => !x.deleted && nos.includes(x.no) && !x.promptSlots?.actionStateEn && /[가-힣]/.test(x.actionKo ?? ''))
    if (!todo.length) return
    try {
      const run = await this.aiRunner()
      const prompt = [
        'Rewrite each Korean storyboard shot description as ONE English sentence for an image prompt "Action:" line.',
        'Describe the visible STATE at this moment (who, where in frame, body and hands, what is happening), not a sequence of transitions. Present tense, concrete, no camera or lens words, no character appearance, no real names or brands. Keep sounds out unless visible.',
        'Return one item per shot number.',
        ...todo.map((x) => `- ${x.no}: ${x.actionKo.replace(/\s+/g, ' ').trim()}`),
      ].join('\n')
      const r = await run<{ actions: Array<{ no: string; actionEn: string }> }>({
        prompt,
        images: [],
        schema: { type: 'object', properties: { actions: { type: 'array', items: { type: 'object', properties: { no: { type: 'string' }, actionEn: { type: 'string' } }, required: ['no', 'actionEn'] } } }, required: ['actions'] },
      })
      for (const a of r.data.actions ?? []) {
        const shot = todo.find((x) => x.no === a.no)
        const en = (a.actionEn ?? '').trim()
        if (shot && en) await this.store.updateShot(seq, shot.id, { promptSlots: { ...(shot.promptSlots ?? {}), actionStateEn: en } })
      }
      log('info', `묘사 영문 ${r.data.actions?.length ?? 0}컷 (${seq})`)
    } catch (e) {
      log('warn', `묘사 영문 실패 — 한글이 그대로 들어갑니다: ${(e as Error).message}`)
    }
  }

  /**
   * 영상 생성 전에: 단위마다 흐름·연출 글(한국어, 고쳐 쓴 것 우선)을 Cinedance 규격 영문 섹션으로 — 한 번 호출로 여러 단위.
   * 입력이 같으면(videoSlotsKey) 다시 부르지 않는다. 실패해도 생성은 막지 않는다 — 샷 영문 묘사로 대신하고 카드에 경고가 뜬다.
   * 나머지 섹션(레퍼런스 앵커·LOCATION MAP·화각·카메라·스타일·대사)은 코드가 채운다 (genengine/prompts/video.ts).
   */
  async fillVideoSlots(seq: string, anchors: string[]): Promise<string | undefined> {
    const s = this.store.getSequence(seq)
    if (!s) return
    const project = this.store.getProject()
    const units = videoUnits(s, project.defaults.aspect, project.defaults.videoModel).filter((u) => anchors.some((no) => u.shots.some((x) => x.no === no)))
    const todo = units.filter((u) => u.plan.slotsEn?.key !== videoSlotsKey(u))
    if (!todo.length) return
    const assets = (await this.store.listAssets(s.ep)).assets
    const nameOf = (tag: string) => assets.find((a) => a.tag === tag)?.nameKo ?? tag
    try {
      const run = await this.aiRunner()
      const blocks = todo.map((u) => {
        const beats = unitBeats(u)
        const inner = innerCutsOf(u)
        return [
          `### UNIT ${u.id}`,
          `format: ${inner ? `controlled multi-shot, ${inner} shots with hard cuts, made from ONE start image (shot A). Shots after A are new camera setups of the same scene and moment that you design from the flow notes — for each of them write in actionTimingEn its shot size, camera angle, diagonal field of view (one of 18°, 29°, 47°, 84°), one camera move, and the visible action` : u.format === 'single' ? 'single continuous take' : u.format === 'multishot' ? `controlled multi-shot, ${u.shots.length} shots with hard cuts` : `one continuous take through ${u.shots.length} beats`}; total ${u.durationSec}s; sound ${u.plan.sound ? 'on' : 'off'}`,
          ...beats.map((b, k) => {
            if (b.inner) return `- shot ${String.fromCharCode(65 + k)} ${b.from.toFixed(1)}–${b.to.toFixed(1)}s | new angle of the same scene — design it from the flow notes`
            const x = b.shot as (typeof s.shots)[number]
            const who = (x.characters ?? []).map((t) => `${t} (${nameOf(t)})`).join(', ') || 'none'
            return `- shot ${String.fromCharCode(65 + k)} ${x.no} ${b.from.toFixed(1)}–${b.to.toFixed(1)}s | size ${x.sizeCode ?? '?'} | angle ${x.angle ?? '?'} | camera ${x.cameraMove ?? 'static'} | characters ${who} | location ${x.location ?? '?'} | props ${(x.props ?? []).join(', ') || 'none'} | action (Korean): ${x.actionKo || '—'}${x.dialogue?.length ? ` | dialogue: ${x.dialogue.map((d) => `${d.speaker}: "${d.text}"`).join(' / ')}` : ''}`
          }),
          'flow and direction notes (Korean, written by the director — follow them):',
          '<<<FLOW',
          flowTextKo(u),
          'FLOW>>>',
        ].join('\n')
      })
      const prompt = [
        'You write the English sections of a video-generation prompt (Seedance / Kling) following the Cinedance rules. One item per UNIT id.',
        'Each unit starts exactly on its start image (the first shot as storyboarded). The code adds references, location map, lens, camera move, style and the dialogue lines itself — do not write those.',
        'Write in plain English, concrete and physical, present tense:',
        '- sceneEn: one or two sentences of what happens in this video only. No scene numbers, no recap of earlier shots.',
        '- blockingEn: where everyone is in frame one and during the video — screen position, distance in meters to landmarks or each other (within 1 meter, hand on the door), body facing and gaze direction written separately. Never use near / around / beside / nearby.',
        '- actionTimingEn: time blocks matching the given seconds ("0.0s to 2.5s: ..."), one line per block; for multi-shot label each block with its shot letter. States and physical actions under pressure, eye life (saccades, blinks) for faces, no emotion labels. Follow the Korean flow notes, including camera or acting instructions they contain.',
        '- physicsEn: weight, inertia, contact, cloth/hair/dust behaviour that matters here (one or two sentences).',
        '- lightingEn: primary light source and direction, which side of faces falls into shadow, consistent across cuts.',
        '- audioEn: ambient sound and effects only (no dialogue, no music unless the notes ask). Empty if sound is off.',
        'For each section also give its faithful, natural Korean translation (sceneKo, blockingKo, actionTimingKo, physicsKo, lightingKo, audioKo) so the Korean team can read exactly what is sent; keep @tags and numbers as they are.',
        'Use the @tags exactly as given for characters, location and props. No lens mm, f-stops or brands, no aspect ratio or duration words, no real names or brands, no on-screen text.',
        '',
        ...blocks,
      ].join('\n')
      const fields = VIDEO_SLOT_SECTIONS.flatMap(([k]) => [`${k}En`, `${k}Ko`])
      const item = { type: 'object', properties: Object.fromEntries([['id', { type: 'string' }], ...fields.map((f) => [f, { type: 'string' }])]), required: ['id', ...fields] }
      const r = await run<{ units: Array<{ id: string } & Record<string, string>> }>({ prompt, images: [], schema: { type: 'object', properties: { units: { type: 'array', items: item } }, required: ['units'] } })
      for (const x of r.data.units ?? []) {
        const u = todo.find((y) => y.id === x.id)
        if (!u || !(x.actionTimingEn ?? '').trim()) continue
        const cur = this.store.getSequence(seq)?.shots.find((y) => y.id === u.id)
        if (!cur) continue
        const slotsEn = { key: videoSlotsKey(u), ...Object.fromEntries(fields.map((f) => [f, (f.startsWith('audio') && !u.plan.sound ? '' : (x[f] ?? '')).trim()])) } as NonNullable<VideoPlan['slotsEn']>
        await this.store.updateShot(seq, u.id, { videoPlan: { ...u.plan, ...(cur.videoPlan ?? {}), slotsEn } })
      }
      log('info', `영상 흐름 영문 ${r.data.units?.length ?? 0}개 (${seq})`)
    } catch (e) {
      log('warn', `영상 흐름 영문 실패 — 샷 묘사로 대신합니다: ${(e as Error).message}`)
      return (e as Error).message
    }
  }

  /**
   * 영상 프롬프트 한 섹션 고치기 — 한글을 고치면 AI 가 그 섹션 영문을 다시 쓰고, 영문을 고치면 한국어를 다시 옮긴다 (텍스트 1회).
   * 흐름 키는 그대로 — 한글 흐름을 다시 고치기 전까지 이 섹션이 그대로 들어간다.
   */
  async videoSlotEdit(seq: string, anchorNo: string, section: VideoSlotSection, lang: 'ko' | 'en', text: string): Promise<void> {
    const s = this.store.getSequence(seq)
    if (!s) throw new Error('시퀀스가 없습니다')
    const project = this.store.getProject()
    const u = videoUnits(s, project.defaults.aspect, project.defaults.videoModel).find((x) => x.shots.some((y) => y.no === anchorNo))
    const slots = u?.plan.slotsEn
    if (!u || !slots) throw new Error('영문 섹션이 아직 없습니다 — 먼저 흐름을 옮기세요')
    const label = VIDEO_SLOT_SECTIONS.find(([k]) => k === section)?.[1] ?? section
    const run = await this.aiRunner()
    let en = slots[`${section}En`]
    let ko = slots[`${section}Ko`]
    if (lang === 'ko') {
      ko = text.trim()
      const r = await run<{ sectionEn: string }>({
        prompt: [
          `Rewrite this Korean "${label}" section of a video-generation prompt (Seedance / Kling, Cinedance rules) in English.`,
          'Keep every fact, time block, @tag and number; concrete physical present tense; measurable blocking (within 1 meter), body facing and gaze written separately; no lens mm or brands, no aspect ratio or duration words, no emotion labels.',
          '<<<TEXT',
          ko,
          'TEXT>>>',
        ].join('\n'),
        images: [],
        schema: { type: 'object', properties: { sectionEn: { type: 'string' } }, required: ['sectionEn'] },
      })
      en = (r.data.sectionEn ?? '').trim()
      if (!en) throw new Error('영문으로 옮기지 못했습니다')
    } else {
      en = text.trim()
      try {
        const r = await run<{ sectionKo: string }>({
          prompt: ['Translate this English video-prompt section into natural Korean for a Korean film team. Keep @tags and numbers. Do not add or drop anything.', '<<<TEXT', en, 'TEXT>>>'].join('\n'),
          images: [],
          schema: { type: 'object', properties: { sectionKo: { type: 'string' } }, required: ['sectionKo'] },
        })
        ko = (r.data.sectionKo ?? '').trim()
      } catch (e) {
        log('warn', `영상 섹션 한국어 실패: ${(e as Error).message}`)
        ko = ''
      }
    }
    const cur = this.store.getSequence(seq)?.shots.find((y) => y.id === u.id)
    const latest = cur?.videoPlan?.slotsEn ?? slots
    await this.store.updateShot(seq, u.id, { videoPlan: { ...u.plan, ...(cur?.videoPlan ?? {}), slotsEn: { ...latest, [`${section}En`]: en, [`${section}Ko`]: ko } } })
  }

  /** 영상 프롬프트 보기 — 지금 저장된 흐름 영문(slotsEn)으로 조립한 그대로 (AI 를 부르지 않는다) */
  async videoPromptPreview(seq: string, anchorNo: string): Promise<{ prompt: string; model: string; refs: string[]; lint: string[]; notes: string[] }> {
    const { models } = this.requireEngine()
    const r = await planRequest({ store: this.store, models }, 'video_generate', { seq, units: [anchorNo] }, 'approved')
    const p = r.plans[0]
    if (!p) throw new Error('만들 영상이 없습니다')
    return { prompt: p.prompt, model: p.model, refs: p.refs.map((x) => x.label), lint: p.lint, notes: r.notes }
  }

  private promptKoCache = new Map<string, string>()
  /** 프롬프트 보기 KR — 영문 프롬프트를 읽기 쉬운 한국어로 (보기용, 생성에는 영문이 들어간다). 같은 글은 한 번만 */
  async promptToKo(en: string): Promise<string> {
    const hit = this.promptKoCache.get(en)
    if (hit) return hit
    const run = await this.aiRunner()
    const prompt = [
      'Translate this English image-generation prompt into natural Korean so a Korean film team can read what will be sent.',
      'Keep the same lines and order. Keep @tags, numbers and "reference image N" (as "레퍼런스 이미지 N"). Do not add or drop anything.',
      '<<<PROMPT',
      en.trim(),
      'PROMPT>>>',
    ].join('\n')
    const r = await run<{ promptKo: string }>({ prompt, images: [], schema: { type: 'object', properties: { promptKo: { type: 'string' } }, required: ['promptKo'] } })
    const ko = (r.data.promptKo ?? '').trim()
    if (!ko) throw new Error('번역하지 못했습니다')
    this.promptKoCache.set(en, ko)
    return ko
  }

  /** 이 샷이 지금 설정으로 실제로 넘길 프롬프트 — 콘티·룩(Storyboard) / 최종 이미지(Images). 무료, 생성하지 않는다 */
  async promptPreview(seq: string, shotNo: string): Promise<{ conti?: { prompt: string; refs: string[]; style: string }; image?: { prompt: string; refs: string[]; direct: boolean; grid: boolean }; notes: string[] }> {
    const { models } = this.requireEngine()
    const project = this.store.getProject()
    const style = 'sketch' as const // 스토리보드 = 흑백 스케치 (룩 스타일은 이미지)
    const out: Awaited<ReturnType<AgentHost['promptPreview']>> = { notes: [] }
    const pick = (plans: Awaited<ReturnType<typeof planRequest>>['plans']) =>
      plans.find((p) => p.target.type === 'shot' && (p.target.shotNo === shotNo || p.target.grid?.shotNos.includes(shotNo)))
    try {
      const c = await planRequest({ store: this.store, models }, 'conti_generate', { seq, shots: [shotNo], style }, 'approved')
      const p = pick(c.plans)
      if (p) out.conti = { prompt: p.prompt, refs: p.refs.map((r) => r.label), style: '스토리보드' }
    } catch (e) {
      out.notes.push(`콘티: ${(e as Error).message}`)
    }
    try {
      const i = await planRequest({ store: this.store, models }, 'image_generate', { seq, shots: [shotNo] }, 'approved')
      const p = pick(i.plans)
      if (p) out.image = { prompt: p.prompt, refs: p.refs.map((r) => r.label), direct: !p.parentVersionId && p.target.type === 'shot' && !p.target.grid, grid: p.target.type === 'shot' && !!p.target.grid }
      out.notes.push(...i.notes)
    } catch (e) {
      out.notes.push(`최종 이미지: ${(e as Error).message}`)
    }
    return out
  }

  /** 이미지 수정 — 한국어로 쓴 "바꿀 것"을 이미지 편집 모델용 영문 지시 한 줄로 (텍스트만) */
  async editToEn(ko: string): Promise<string> {
    const run = await this.aiRunner()
    const prompt = [
      'Rewrite this Korean image-edit request as ONE short English instruction for an image edit model.',
      'Say only what changes, concretely and visibly (what, where, how). Positive phrasing, no style or camera words unless asked, no real names or brands.',
      '<<<EDIT',
      ko.trim(),
      'EDIT>>>',
    ].join('\n')
    const r = await run<{ instructionEn: string }>({ prompt, images: [], schema: { type: 'object', properties: { instructionEn: { type: 'string' } }, required: ['instructionEn'] } })
    const en = (r.data.instructionEn ?? '').trim()
    if (!en) throw new Error('수정 내용을 영문으로 옮기지 못했습니다')
    return en
  }

  /** 앞단 룩 "직접 입력" — 한국어로 쓴 그림 스타일을 생성용 영문 스타일 문장 하나로 (텍스트만) */
  async styleToEn(ko: string): Promise<string> {
    const run = await this.aiRunner()
    const prompt = [
      'Rewrite this Korean description of a film/storyboard visual style as ONE English style sentence for an image model.',
      'Describe the look itself (medium, line, color, light, texture). Positive phrasing, natural prose, no keyword stacks, no real artist, studio, film or brand names, no aspect ratio or resolution.',
      '<<<STYLE',
      ko.trim(),
      'STYLE>>>',
    ].join('\n')
    const r = await run<{ styleEn: string }>({ prompt, images: [], schema: { type: 'object', properties: { styleEn: { type: 'string' } }, required: ['styleEn'] } })
    return (r.data.styleEn ?? '').trim()
  }

  /** 에셋 카드 저장 전 — 고친 한글대로 영문을 다시 쓴다 (필드별 원문 규격). 텍스트만, 저장하지 않는다 */
  async koToEn(ep: string, id: string, items: KoToEnItem[]): Promise<Array<{ field: KoPairEn; en: string; changesKo: string[] }>> {
    const a = (await this.store.listAssets(ep)).assets.find((x) => x.id === id)
    if (!a) throw new Error(`에셋 없음: ${id}`)
    const todo = items.filter((it) => KO_PAIRS.some((p) => p.en === it.field) && it.ko.trim())
    if (!todo.length) return []
    const run = await this.aiRunner()
    const r = await run<{ fields: Array<{ field: string; en: string; changesKo?: string[] }> }>({ prompt: koToEnPrompt(a, todo), images: [], schema: KO_TO_EN_SCHEMA as unknown as Record<string, unknown> })
    const out = todo.map((it) => {
      const got = r.data.fields?.find((f) => f.field === it.field)
      const en = (got?.en ?? '').trim()
      if (!en) throw new Error(`AI 가 ${it.field} 영문을 비워 돌려줬습니다 — 다시 눌러 보세요`)
      return { field: it.field, en, changesKo: (got?.changesKo ?? []).filter((x) => typeof x === 'string' && x.trim()).slice(0, 12) }
    })
    log('info', `한글→영문 ${a.tag}: ${out.map((o) => o.field).join(', ')}`)
    return out
  }

  private reconciling = new Set<string>()
  /**
   * 에셋 한·영 자동 맞춤 — 한 칸의 내용은 한 곳에서만 쓰고 다른 언어는 여기서 만든다. 사람에게 묻지 않는다.
   * - enNewer(한글 없음·영문이 나중에 바뀜) → 영문을 한글로 (생성 영향 없음)
   * - koNewer(한글만 바뀜·영문 없음) → 한글대로 영문을 쓴다
   * - unknown(예전 에셋: 따로 써서 갈렸을 수 있음) → 합쳐서 하나로 (영문 = 두 쪽 사실, 모순은 한글 우선 / 한글 = 그 영문 번역)
   * force = 그 칸을 영문 기준으로 다시 옮긴다 (사람이 영문을 직접 고친 뒤). 영문이 바뀐 칸만 결과(changes)로 돌려준다.
   */
  async reconcileKo(ep: string, ids: string[], force?: KoPairEn[]): Promise<{ changes: KoChange[]; translated: number }> {
    const assets = (await this.store.listAssets(ep)).assets.filter((a) => ids.includes(a.id) && !this.reconciling.has(a.id))
    const tr: EnToKoItem[] = []
    const merge: MergeItem[] = []
    const koEn = new Map<string, KoToEnItem[]>()
    for (const a of assets)
      for (const p of KO_PAIRS) {
        const st = koState(a, p)
        const en = a[p.en] ?? ''
        const ko = a[p.ko] ?? ''
        if (force?.includes(p.en) && en.trim()) tr.push({ id: a.id, tag: a.tag, field: p.en, en })
        else if (st === 'enNewer') tr.push({ id: a.id, tag: a.tag, field: p.en, en })
        else if (st === 'koNewer') koEn.set(a.id, [...(koEn.get(a.id) ?? []), { field: p.en, ko, en }])
        else if (st === 'unknown') merge.push({ id: a.id, tag: a.tag, kind: a.kind, field: p.en, en, ko })
      }
    if (!tr.length && !merge.length && !koEn.size) return { changes: [], translated: 0 }
    const busy = [...new Set([...tr, ...merge].map((x) => x.id).concat([...koEn.keys()]))]
    busy.forEach((x) => this.reconciling.add(x))
    const changes: KoChange[] = []
    let translated = 0
    // 마스터 프로필이 길어 한 번에 너무 많이 보내지 않는다 (~9천 자씩)
    const chunk = <T extends { en: string; ko?: string }>(list: T[]): T[][] => {
      const out: T[][] = [[]]
      let size = 0
      for (const it of list) {
        const len = it.en.length + (it.ko?.length ?? 0)
        if (size + len > 9000 && out.at(-1)!.length) {
          out.push([])
          size = 0
        }
        out.at(-1)!.push(it)
        size += len
      }
      return out.filter((c) => c.length)
    }
    /** 한 칸 저장 — 그사이 사람이 바꿨으면 버린다. 영문이 바뀐 칸은 되돌리기 정보와 함께 changes 로 */
    const apply = async (id: string, field: KoPairEn, seen: { en: string; ko: string }, next: { en: string; ko: string }, changesKo: string[]) => {
      const cur = (await this.store.listAssets(ep)).assets.find((x) => x.id === id)
      const pair = KO_PAIRS.find((p) => p.en === field)
      if (!cur || !pair || (cur[pair.en] ?? '').trim() !== seen.en.trim() || (cur[pair.ko] ?? '').trim() !== seen.ko.trim()) return
      const undo = { ko: cur[pair.ko] ?? '', en: cur[pair.en] ?? '', entry: cur.koSync?.[field] ?? null }
      const r = await this.store.patchAsset(ep, id, { [pair.ko]: next.ko, [pair.en]: next.en, koSync: withKoSync(cur, field, next) }, { by: 'auto' })
      if (next.en.trim() !== seen.en.trim()) changes.push({ id, tag: cur.tag, field, changesKo, staleShots: r.staleShots, undo })
      else translated++
    }
    try {
      const run = await this.aiRunner()
      for (const c of chunk(tr)) {
        const r = await run<{ items?: Array<{ id: string; field: string; ko: string }> }>({ prompt: enToKoPrompt(c), images: [], schema: EN_TO_KO_SCHEMA as unknown as Record<string, unknown> })
        for (const it of c) {
          const ko = (r.data.items?.find((x) => x.id === it.id && x.field === it.field)?.ko ?? '').trim()
          const pair = KO_PAIRS.find((p) => p.en === it.field)!
          const cur = assets.find((a) => a.id === it.id)!
          if (ko) await apply(it.id, it.field, { en: it.en, ko: cur[pair.ko] ?? '' }, { en: it.en, ko }, [])
        }
      }
      for (const c of chunk(merge)) {
        const r = await run<{ items?: Array<{ id: string; field: string; en: string; ko: string; changesKo?: string[] }> }>({ prompt: mergeKoEnPrompt(c), images: [], schema: MERGE_KO_EN_SCHEMA as unknown as Record<string, unknown> })
        for (const it of c) {
          const got = r.data.items?.find((x) => x.id === it.id && x.field === it.field)
          const en = (got?.en ?? '').trim()
          const ko = (got?.ko ?? '').trim()
          if (en && ko) await apply(it.id, it.field, { en: it.en, ko: it.ko }, { en, ko }, (got?.changesKo ?? []).filter((x) => typeof x === 'string' && x.trim()).slice(0, 8))
        }
      }
      for (const [id, items] of koEn) {
        const a = assets.find((x) => x.id === id)!
        const r = await run<{ fields: Array<{ field: string; en: string; changesKo?: string[] }> }>({ prompt: koToEnPrompt(a, items), images: [], schema: KO_TO_EN_SCHEMA as unknown as Record<string, unknown> })
        for (const it of items) {
          const got = r.data.fields?.find((f) => f.field === it.field)
          const en = (got?.en ?? '').trim()
          if (en) await apply(id, it.field, { en: it.en, ko: it.ko }, { en, ko: it.ko }, (got?.changesKo ?? []).filter((x) => typeof x === 'string' && x.trim()).slice(0, 8))
        }
      }
      log('info', `한·영 맞춤: 번역 ${translated}칸 · 영문 맞춤 ${changes.length}칸 (${busy.length}개 에셋)`)
      return { changes, translated }
    } finally {
      busy.forEach((x) => this.reconciling.delete(x))
    }
  }

  /** AI 에 보낼 크기(긴 변 1024 JPEG)로 줄인 임시 파일 */
  private async shrink(absFile: string): Promise<string> {
    const dir = join(app.getPath('userData'), 'tmp', 'conti2img')
    await mkdir(dir, { recursive: true })
    const out = join(dir, `${createHash('sha1').update(absFile).digest('hex').slice(0, 16)}.jpg`)
    const img = nativeImage.createFromPath(absFile)
    if (img.isEmpty()) return absFile
    const { width, height } = img.getSize()
    const scale = Math.min(1, 1024 / Math.max(width, height))
    await writeFile(out, (scale < 1 ? img.resize({ width: Math.round(width * scale) }) : img).toJPEG(82))
    return out
  }

  private async runAnalysis(view: SpendRequestView) {
    if (view.kind !== 'image_generate' || !view.seq || !view.shots?.length) return
    view.analysis = { state: 'running' }
    this.emit({ t: 'spend', request: view })
    try {
      const r = await analyzeConti({ store: this.store, seq: view.seq, shotNos: view.shots, runAi: await this.aiRunner(), shrink: (f) => this.shrink(f) })
      view.analysis = { state: 'done', analyzed: r.analyzed.length, locationMap: r.locationMap }
    } catch (e) {
      const msg = (e as Error).message
      log('warn', `콘티 분석 실패 ${view.seq}: ${msg}`)
      view.analysis = { state: 'failed', error: msg.slice(0, 300) }
    }
    this.emit({ t: 'spend', request: view })
  }

  async reanalyze(requestId: string) {
    const view = this.spends.get(requestId)
    if (view) await this.runAnalysis(view)
  }

  private async runDrift(view: SpendRequestView) {
    if (!view.seq || !this.jobsvc) return
    const results = this.jobsvc
      .list(view.requestId)
      .filter((j) => j.status === 'done' && j.target.type === 'shot' && j.outFile)
      .map((j) => ({ shotNo: (j.target as { shotNo: string }).shotNo, file: j.outFile! }))
    if (!results.length) return
    try {
      const line = await driftCheck({ store: this.store, seq: view.seq, results, runAi: await this.aiRunner(), shrink: (f) => this.shrink(f) })
      if (line) {
        view.drift = line
        this.emit({ t: 'spend', request: view })
      }
    } catch (e) {
      log('warn', `드리프트 확인 실패: ${(e as Error).message}`)
    }
  }

  async start() {
    this.mcp = createContiMcp({
      store: this.store,
      bundleDir: this.bundleDir(),
      projectRoot: this.store.root,
      hooks: {
        onUiFocus: (seq, shotNo) => this.emit({ t: 'focus', seq, shotNo }),
        onSpendRequest: (req) => {
          const view = this.viewOf(req)
          this.spends.set(view.requestId, view)
          this.emit({ t: 'spend', request: view })
          // 콘티 → 최종 이미지: 승인 전에 콘티를 분석한다 (캐시 적중이면 바로 끝)
          if (view.kind === 'image_generate' && view.status === 'awaiting_approval') void this.runAnalysis(view)
          if (view.status === 'awaiting_approval') void this.runEstimate(view)
        },
        jobsForRequest: (requestId): McpJobView[] =>
          (this.jobsvc?.list(requestId) ?? []).map((j) => ({ id: j.id, status: j.status, target: targetLabel(j), model: j.model, outFile: j.outFile, error: j.error, lint: j.lint.length ? j.lint : undefined })),
      },
    })
    this.mcpInfo = await this.mcp.start()
    await this.writeAgentsMd()
    try {
      this.models = await ModelTable.load(this.bundleDir())
    } catch (e) {
      console.error('models.json 로드 실패', e)
    }
    // GPT 엔진: 로그인한 Codex 의 image_gen (검증은 CONTI_CODEX_BIN 가짜 바이너리 + CONTI_CODEX_HOME)
    // 검증(E2E) 실행에서는 진짜 Codex 를 절대 부르지 않는다 — 가짜(CONTI_CODEX_BIN)를 주지 않았으면 막힌 경로로 (그 작업은 실패로 끝난다)
    const e2e = Object.keys(process.env).some((k) => k.startsWith('CONTI_E2E_'))
    const codexBin = process.env.CONTI_CODEX_BIN || (e2e ? '/nonexistent/codex-blocked-in-e2e' : undefined)
    const codex = new RealCodexImage({ bin: codexBin, codexHome: process.env.CONTI_CODEX_HOME || undefined })
    this.jobsvc = new JobService({ store: this.store, cli: this.makeCli(), codex, onEvent: (e) => this.onJobEvent(e), splitGrid: splitGridImage })
    await this.jobsvc.init().catch((e) => console.error('JobService init 실패', e))
  }

  async stop() {
    for (const t of this.threads.values()) await t.session?.close()
    this.threads.clear()
    await this.jobsvc?.stop()
    await this.mcp?.stop()
    this.mcp = null
  }

  // ── Codex 용 AGENTS.md (번들 템플릿) ───────────────────────────────────
  private async writeAgentsMd() {
    const tpl = join(this.bundleDir(), 'agents-md.hbs')
    if (!(await exists(tpl))) return
    const p = this.store.getProject()
    let text = await readText(tpl)
    const seqs = this.store.listSequences().map((s) => `- ${s.seq} (${s.ep}) ${s.headingKo}`).join('\n')
    text = text
      .replace(/\{\{!--[^]*?--\}\}\s*/g, '') // 템플릿 주석은 출력에 남기지 않는다
      .replace(/\{\{project\.title\}\}/g, p.title)
      .replace(/\{\{project\.code\}\}/g, p.code)
      .replace(/\{\{project\.type\}\}/g, p.type)
      .replace(/\{\{generatedAt\}\}/g, new Date().toISOString())
      .replace(/\{\{bundleDir\}\}/g, this.bundleDir())
      .replace(/\{\{sequences\}\}/g, seqs)
      .replace(/\{\{#each[^]*?\{\{\/each\}\}/g, seqs) // 단순 템플릿: each 블록은 목록으로 치환
    await writeAtomic(join(this.store.root, 'AGENTS.md'), text)
    const cm = join(this.store.root, 'CLAUDE.md')
    if (!(await exists(cm))) await writeAtomic(cm, '@AGENTS.md\n')
  }

  // ── 가용성 ──────────────────────────────────────────────────────────────
  async availability(): Promise<AgentAvailability[]> {
    const out: AgentAvailability[] = []
    for (const kind of ['claude', 'codex'] as AgentKind[]) {
      const d = await adapters[kind].detect()
      out.push({ kind, installed: d.installed, auth: d.auth, version: d.version })
    }
    return out
  }

  // ── 스레드 ──────────────────────────────────────────────────────────────
  private threadsPath() {
    return join(this.store.root, '.conti', 'agent', 'threads.json')
  }
  private transcriptPath(id: string) {
    return join(this.store.root, '.conti', 'agent', 'threads', `${id}.ndjson`)
  }

  async listThreads(): Promise<ThreadInfo[]> {
    try {
      return JSON.parse(await readFile(this.threadsPath(), 'utf8'))
    } catch {
      return []
    }
  }

  private async saveThreads() {
    const persisted = await this.listThreads()
    const map = new Map(persisted.map((t) => [t.id, t]))
    for (const t of this.threads.values()) map.set(t.info.id, t.info)
    await writeAtomic(this.threadsPath(), JSON.stringify([...map.values()].sort((a, b) => b.lastActiveAt - a.lastActiveAt).slice(0, 50), null, 2))
  }

  async history(threadId: string): Promise<ChatMessage[]> {
    try {
      const raw = await readFile(this.transcriptPath(threadId), 'utf8')
      return raw.split('\n').filter(Boolean).map((l) => JSON.parse(l))
    } catch {
      return []
    }
  }

  private async record(threadId: string, m: ChatMessage) {
    await mkdir(join(this.store.root, '.conti', 'agent', 'threads'), { recursive: true })
    await appendFile(this.transcriptPath(threadId), JSON.stringify(m) + '\n')
  }

  async open(opts: { agent: AgentKind; seq?: string; threadId?: string; mode?: 'chat' | 'task' }): Promise<ThreadInfo> {
    if (!this.mcpInfo) throw new Error('MCP 서버가 아직 준비되지 않았습니다')
    const existing = opts.threadId ? this.threads.get(opts.threadId) : undefined
    if (existing?.session) return existing.info
    const persisted = opts.threadId ? (await this.listThreads()).find((t) => t.id === opts.threadId) : undefined
    const info: ThreadInfo = persisted ?? {
      id: randomUUID(),
      agent: opts.agent,
      title: opts.seq ? `${opts.seq} 대화` : '대화',
      seq: opts.seq,
      lastActiveAt: Date.now(),
    }
    const systemPromptFile = join(this.bundleDir(), 'system', 'studio.md')
    const session = await adapters[opts.agent].open({
      projectRoot: this.store.root,
      threadId: info.id,
      resume: info.nativeSessionId,
      mcp: this.mcpInfo,
      bundleDir: this.bundleDir(),
      systemPromptFile: (await exists(systemPromptFile)) ? systemPromptFile : undefined,
      mode: opts.mode ?? 'chat',
    })
    const live: LiveThread = { info, session, currentAssistantId: null }
    this.threads.set(info.id, live)
    void this.pump(live)
    await this.saveThreads()
    return info
  }

  private async pump(live: LiveThread) {
    const session = live.session!
    const threadId = live.info.id
    try {
      for await (const e of session.events) await this.handle(live, e)
    } catch (err) {
      log('error', `agent thread ${threadId} pump failed: ${(err as Error).message}`)
      this.emit({ t: 'error', threadId, kind: 'crash', message: (err as Error).message })
    }
  }

  private async handle(live: LiveThread, e: AgentEvent) {
    const threadId = live.info.id
    switch (e.t) {
      case 'session':
        live.info.nativeSessionId = e.nativeSessionId
        await this.saveThreads()
        break
      case 'turn_start':
        break
      case 'text_delta': {
        if (!live.currentAssistantId) {
          const m: ChatMessage = { id: randomUUID(), role: 'assistant', text: '', at: Date.now(), streaming: true }
          live.currentAssistantId = m.id
          this.emit({ t: 'message', threadId, message: m })
        }
        this.emit({ t: 'delta', threadId, messageId: live.currentAssistantId, text: e.text })
        break
      }
      case 'text': {
        // 델타 없이 완성 텍스트만 오는 어댑터(Codex)용. 델타를 받고 있었으면 기록만 한다.
        if (live.currentAssistantId) {
          await this.record(threadId, { id: live.currentAssistantId, role: 'assistant', text: e.text, at: Date.now() })
          live.currentAssistantId = null
        } else {
          const m: ChatMessage = { id: randomUUID(), role: 'assistant', text: e.text, at: Date.now() }
          this.emit({ t: 'message', threadId, message: m })
          await this.record(threadId, m)
        }
        break
      }
      case 'tool_start': {
        live.currentAssistantId = null
        const m: ChatMessage = { id: e.id, role: 'tool', text: '', at: Date.now(), tool: { name: e.name, pending: true } }
        this.emit({ t: 'message', threadId, message: m })
        break
      }
      case 'tool_end':
        this.emit({ t: 'tool', threadId, messageId: e.id, tool: { name: '', ok: e.ok, summary: e.summary, pending: false } })
        break
      case 'usage':
        this.emit({ t: 'usage', threadId, usage: { inTok: e.inTok, outTok: e.outTok, cacheRead: e.cacheRead, costUsd: e.costUsd, fiveHour: e.utilization?.fiveHour } })
        break
      case 'turn_end':
        live.currentAssistantId = null
        live.info.lastActiveAt = Date.now()
        await this.saveThreads()
        this.emit({ t: 'turn_end', threadId })
        this.taskDone(threadId)
        break
      case 'error':
        // 채팅이 조용히 끊기는 경우를 나중에 알 수 있게 로그에도 남긴다 (진단 내보내기에 포함)
        log('warn', `agent ${live.info.agent} thread ${threadId} error [${e.kind}]: ${e.message}`)
        {
          const msg = friendlyAgentError(live.info.agent, e.message, e.kind === 'other' || e.kind === 'crash' ? undefined : e.kind)
          this.emit({ t: 'error', threadId, kind: e.kind, message: msg })
          this.taskDone(threadId, msg)
        }
        break
      case 'exit':
        log('info', `agent ${live.info.agent} thread ${threadId} exited (code ${e.code ?? 'null'})`)
        live.session = null
        break
    }
  }

  async send(threadId: string, text: string, context?: { seq?: string; shotNo?: string }) {
    let live = this.threads.get(threadId)
    if (!live?.session) {
      const info = (await this.listThreads()).find((t) => t.id === threadId)
      if (!info) throw new Error('스레드가 없습니다')
      await this.open({ agent: info.agent, seq: info.seq, threadId })
      live = this.threads.get(threadId)!
    }
    const user: ChatMessage = { id: randomUUID(), role: 'user', text, at: Date.now() }
    this.emit({ t: 'message', threadId, message: user })
    await this.record(threadId, user)
    const ctx = context?.seq ? `\n\n[현재 화면: ${context.seq}${context.shotNo ? ` / 샷 ${context.shotNo}` : ''}]` : ''
    await live.session!.send({ text: text + ctx })
  }

  async interrupt(threadId: string) {
    await this.threads.get(threadId)?.session?.interrupt()
  }

  async close(threadId: string) {
    const live = this.threads.get(threadId)
    await live?.session?.close()
    this.threads.delete(threadId)
  }

  // ── 작업 버튼 (headless 1회) ────────────────────────────────────────────
  async runTask(task: 'setup' | 'breakdown', seq?: string): Promise<{ threadId: string }> {
    const kind = (await pickAvailable('claude')) ?? (await pickAvailable('codex'))
    if (!kind) throw new Error('로그인된 AI CLI 가 없습니다 (claude 또는 codex)')
    const info = await this.open({ agent: kind, seq, mode: 'task' })
    const prompt =
      task === 'setup'
        ? `conti:conti-setup 스킬을 따라 ${seq ? `${seq} 씬` : '전체'}의 세계관과 등장체·배경·소품을 추출해 assets_upsert 로 저장하고, 표로 정리해 보고해줘.`
        : `conti:conti-breakdown 스킬을 따라 ${seq} 씬을 샷으로 분해해 shots_propose_breakdown 으로 제출하고 결과를 보고해줘.`
    this.tasks.set(info.id, { task, seq })
    await this.send(info.id, prompt, { seq })
    return { threadId: info.id }
  }

  /** 확인 질문에 사용자가 직접 쓴 답 — AI 가 그대로 반영한다 (headless 1회, 끝나면 알림) */
  async answerReview(item: { question: string; current: string; answer?: string; tag?: string; seq?: string; ep?: string }): Promise<{ threadId: string }> {
    const kind = (await pickAvailable('claude')) ?? (await pickAvailable('codex'))
    if (!kind) throw new Error('로그인된 AI CLI 가 없습니다 (claude 또는 codex)')
    const info = await this.open({ agent: kind, seq: item.seq, mode: 'task' })
    this.tasks.set(info.id, { task: 'review', seq: item.seq, label: item.question.slice(0, 30) })
    const prompt = [
      '사용자가 확인 질문에 직접 답했습니다. 이 답대로 반영하고(에셋은 assets_upsert 로 영문 필드를, 프로젝트는 project_update 로), 무엇을 바꿨는지 두세 줄로 보고해 주세요.',
      `질문: ${item.question}${item.tag ? ` (${item.tag})` : ''}`,
      `지금 임시값: ${item.current}`,
      `사용자 답: ${item.answer ?? ''}`,
      item.ep ? `에피소드: ${item.ep}` : '',
    ]
      .filter(Boolean)
      .join('\n')
    await this.send(info.id, prompt, { seq: item.seq })
    return { threadId: info.id }
  }

  /** 작업 버튼 스레드가 끝나면(또는 실패하면) 알림 한 번 */
  private taskDone(threadId: string, error?: string) {
    const t = this.tasks.get(threadId)
    if (!t) return
    this.tasks.delete(threadId)
    const sfx = t.seq ? ` (${t.seq})` : ''
    const what = t.task === 'setup' ? `에셋 추출${sfx}` : t.task === 'breakdown' ? `샷 분해${sfx}` : `답 반영 — ${t.label ?? ''}`
    const nav = t.task === 'breakdown' ? 'Conti' : 'Assets'
    const done = t.task === 'setup' ? '확인할 것이 있으면 에셋 화면의 "확인 필요"에 있습니다' : t.task === 'breakdown' ? '샷 표에서 초안을 확인하세요' : '에셋 화면에서 바뀐 내용을 확인하세요'
    void this.services.notify?.push(
      error
        ? { level: 'fail', title: `${what} 실패`, lines: [error], target: { nav, seq: t.seq }, root: this.store.root }
        : { level: 'ok', title: `${what} 끝`, lines: [done], target: { nav, seq: t.seq }, root: this.store.root },
    )
  }

  /** 승인 카드의 예상 크레딧 — 모델·설정이 같은 작업은 한 번만 물어 장수만큼 곱한다 (generate cost 는 무료). GPT(Codex) 엔진은 Higgsfield 크레딧을 쓰지 않는다 */
  private async runEstimate(view: SpendRequestView) {
    const credits = this.services.credits
    if (!credits || !this.mcp || !this.models) return
    const req = this.mcp.getSpendRequest(view.requestId)
    if (!req) return
    view.estimate = { state: 'running' }
    this.emit({ t: 'spend', request: view })
    try {
      const plan = await planRequest({ store: this.store, models: this.models }, req.kind, req.args as Record<string, unknown>, 'approved', {})
      const groups = new Map<string, { model: string; params: Record<string, string>; prompt: string; count: number }>()
      let codex = 0
      for (const p of plan.plans) {
        if (p.engine === 'codex') {
          codex++
          continue
        }
        const key = `${p.model}|${JSON.stringify(p.params)}`
        const g = groups.get(key) ?? { model: p.model, params: p.params, prompt: p.prompt, count: 0 }
        g.count++
        groups.set(key, g)
      }
      const cli = credits.cli()
      const items: Array<{ model: string; count: number; each: number }> = []
      for (const g of groups.values()) items.push({ model: g.model, count: g.count, each: (await cli.cost(g.model, costParams(g.params), g.prompt)).credits })
      const total = Math.round(items.reduce((n, x) => n + x.each * x.count, 0) * 100) / 100
      const bal = (await credits.get()).credits
      view.estimate = { state: 'done', credits: total, balance: bal, items, note: codex ? `GPT(Codex) 엔진 ${codex}장은 Higgsfield 크레딧을 쓰지 않습니다` : undefined }
    } catch (e) {
      view.estimate = { state: 'failed', error: (e as Error).message.split('\n')[0] }
    }
    this.emit({ t: 'spend', request: view })
  }

  // ── 승인 · 생성 ─────────────────────────────────────────────────────────
  spendList(): SpendRequestView[] {
    return [...this.spends.values()]
  }

  private requireEngine() {
    if (!this.mcp || !this.jobsvc || !this.models) throw new Error('생성 엔진이 아직 준비되지 않았습니다 (models.json / JobService)')
    return { mcp: this.mcp, jobs: this.jobsvc, models: this.models }
  }

  /** UI 버튼에서 유료 요청을 만든다 — AI 가 만든 것과 똑같이 승인 카드로 간다. */
  async requestSpend(kind: SpendKind, args: Record<string, unknown>): Promise<SpendRequestView> {
    const { mcp } = this.requireEngine()
    const count = await this.countFor(kind, args)
    if (!count) throw new Error('생성할 대상이 없습니다')
    if ((kind === 'conti_generate' || kind === 'image_generate') && args.seq) await this.fillActionEn(String(args.seq), (args.shots as string[] | undefined) ?? [])
    if (kind === 'video_generate' && args.seq) await this.fillVideoSlots(String(args.seq), (args.units as string[] | undefined) ?? [])
    const req = mcp.createSpendRequest(kind, count, args)
    return this.spends.get(req.requestId)!
  }

  /** 카드에 보일 장수 — MCP 도구와 같은 규칙 (에셋은 종류별 뷰 수) */
  private async countFor(kind: SpendKind, args: Record<string, unknown>): Promise<number> {
    if (kind === 'conti_generate' || kind === 'image_generate') return args.pilot ? 1 : ((args.shots as string[] | undefined)?.length ?? 0)
    if (kind === 'panel_restyle') return (args.shotNos as string[] | undefined)?.length ?? 0
    if (kind === 'video_generate') return args.pilot ? 1 : ((args.units as string[] | undefined)?.length ?? 0)
    if (kind === 'image_edit') return 1
    const ea = await this.store.listAssets(String(args.ep))
    const views = args.views as string[] | undefined
    return ((args.ids as string[] | undefined) ?? []).reduce((n, id) => {
      const a = ea.assets.find((x) => x.id === id || x.tag === id)
      return n + (a ? assetJobCount(a.kind, views) : 0)
    }, 0)
  }

  /** 카드에서 엔진을 바꾸면 요청 인자에 남긴다 (미리보기·승인·파일럿 후속이 같은 엔진) */
  private argsWithEngine(req: { args: unknown }, engine?: 'higgsfield' | 'codex', model?: string): Record<string, unknown> {
    const args = req.args as Record<string, unknown>
    if (engine) args.engine = engine
    if (model) args.model = model
    return args
  }

  async spendPreview(requestId: string, includeNeighbors?: boolean, engine?: 'higgsfield' | 'codex', model?: string): Promise<SpendPreview> {
    const { mcp, models } = this.requireEngine()
    const req = mcp.getSpendRequest(requestId)
    if (!req) throw new Error('요청이 없습니다')
    const args = this.argsWithEngine(req, engine, model)
    if ((req.kind === 'conti_generate' || req.kind === 'image_generate') && args.seq) await this.fillActionEn(String(args.seq), (args.shots as string[] | undefined) ?? [])
    if (req.kind === 'video_generate' && args.seq) await this.fillVideoSlots(String(args.seq), (args.units as string[] | undefined) ?? [])
    const r = await planRequest({ store: this.store, models }, req.kind, args, 'approved', { includeNeighbors })
    return {
      engine: req.kind === 'video_generate' ? 'higgsfield' : engineFor({ store: this.store, models }, args),
      count: r.plans.length,
      notes: r.notes,
      items: r.plans.map((p) => ({ target: p.target.type === 'shot' ? `${p.target.seq} ${p.target.unitNos && p.target.unitNos.length > 1 ? `${p.target.unitNos[0]}–${p.target.unitNos[p.target.unitNos.length - 1]}` : p.target.shotNo}` : p.target.type === 'background' ? `${p.target.seq} 배경` : `${p.target.tag} ${p.target.view}`, model: p.model, prompt: p.prompt, refs: p.refs.map((x) => x.label), lint: p.lint })),
    }
  }

  async spendDecide(requestId: string, decision: 'approved' | 'rejected' | 'pilot', includeNeighbors?: boolean, engine?: 'higgsfield' | 'codex', model?: string) {
    const view = this.spends.get(requestId)
    if (!view) throw new Error('요청이 없습니다')
    if (view.status !== 'awaiting_approval') return
    const { mcp, jobs, models } = this.requireEngine()
    const req = mcp.getSpendRequest(requestId)
    if (!req) throw new Error('요청이 없습니다')
    if (decision === 'rejected') {
      mcp.resolveSpendRequest(requestId, 'rejected', { includeNeighbors })
      view.status = 'rejected'
      this.emit({ t: 'spend', request: view })
      return
    }
    try {
      // 이미지: [앞뒤 컷 포함] 으로 붙은 컷도 콘티 분석을 거친다 (이미 분석된 컷은 캐시로 바로 넘어간다)
      if (req.kind === 'image_generate' && includeNeighbors && view.seq && view.shots?.length) {
        const seqObj = this.store.getSequence(view.seq)
        if (seqObj) {
          const extra = expandNeighbors(seqObj, view.shots)
          if (extra.length > view.shots.length) {
            try {
              await analyzeConti({ store: this.store, seq: view.seq, shotNos: extra, runAi: await this.aiRunner(), shrink: (f) => this.shrink(f) })
            } catch (e) {
              log('warn', `앞뒤 컷 콘티 분석 실패: ${(e as Error).message}`)
            }
          }
        }
      }
      if (req.kind === 'video_generate') {
        const a = req.args as { seq: string; units: string[] }
        await this.fillVideoSlots(a.seq, a.units ?? [])
      }
      const plan = await planRequest({ store: this.store, models }, req.kind, this.argsWithEngine(req, engine, model), decision, { includeNeighbors })
      if (!plan.plans.length) throw new Error('생성할 것이 없습니다')
      await jobs.submit(requestId, plan.plans)
      mcp.resolveSpendRequest(requestId, decision, { includeNeighbors })
      view.status = decision
      view.count = plan.plans.length
      view.progress = { total: plan.plans.length, done: 0, failed: 0 }
      if (plan.rest) this.pendingRest.set(requestId, plan.rest)
    } catch (e) {
      const msg = (e as Error).message
      mcp.resolveSpendRequest(requestId, 'rejected', { includeNeighbors }, msg)
      view.status = 'failed'
      view.error = msg
      void this.services.notify?.push({ level: 'fail', title: `${SPEND_LABEL[view.kind] ?? '생성'} 시작 못 함`, lines: [msg], target: spendTarget(view), root: this.store.root })
    }
    this.emit({ t: 'spend', request: view })
  }

  /** 파일럿 뒤 남은 샷 — 파일럿이 끝나면 후속 승인 카드를 만든다 */
  private pendingRest = new Map<string, { args: Record<string, unknown>; count: number }>()

  private onJobEvent(e: JobEvent) {
    if (e.t === 'job') {
      this.emit({ t: 'job', job: jobView(e.job) })
      const view = this.spends.get(e.job.requestId)
      if (view && this.jobsvc) {
        const all = this.jobsvc.list(e.job.requestId)
        view.progress = { total: all.length, done: all.filter((j) => j.status === 'done').length, failed: all.filter((j) => j.status === 'failed' || j.status === 'unknown' || j.status === 'cancelled').length }
        this.emit({ t: 'spend', request: view })
      }
      return
    }
    const view = this.spends.get(e.requestId)
    if (view) {
      view.status = e.failed && !e.done ? 'failed' : 'done'
      this.emit({ t: 'spend', request: view })
      this.notifyRequestDone(view, e.done, e.failed, e.cancelled ?? 0)
      if (view.kind === 'image_generate' && e.done > 0) void this.runDrift(view)
    }
    const rest = this.pendingRest.get(e.requestId)
    if (rest && this.mcp) {
      this.pendingRest.delete(e.requestId)
      if (e.done > 0) {
        const req = this.mcp.getSpendRequest(e.requestId)
        this.mcp.createSpendRequest((req?.kind ?? 'conti_generate') as SpendKind, rest.count, rest.args, e.requestId)
      }
    }
  }

  /** 생성 묶음이 끝났다 — 몇 장 됐고 몇 장 안 됐는지, 안 된 컷과 이유. 잔액도 다시 읽는다 */
  private notified = new Map<string, string>()
  private notifyRequestDone(view: SpendRequestView, done: number, failed: number, cancelled = 0) {
    // 같은 결과로 두 번 알리지 않는다 (작업 여럿이 동시에 끝나면 request_done 이 여러 번 온다). 다시 돌려 결과가 바뀌면 새로 알린다
    const key = `${done}/${failed}/${cancelled}`
    if (this.notified.get(view.requestId) === key) return
    this.notified.set(view.requestId, key)
    const label = SPEND_LABEL[view.kind] ?? '생성'
    const jobs = this.jobsvc?.list(view.requestId) ?? []
    const bad = jobs.filter((j) => j.status !== 'done' && j.status !== 'cancelled')
    const u = view.kind === 'video_generate' ? '개' : '장'
    const parts = [done ? `${done}${u} 완료` : '', failed ? `${failed}${u} 실패` : '', cancelled ? `${cancelled}${u} 중단` : ''].filter(Boolean)
    const title = parts.length === 1 && !failed && !cancelled ? `${label} ${done}${u} 완료` : `${label}: ${parts.join(' · ')}`
    const lines = bad.slice(0, 5).map((j) => `${targetLabel(j)} — ${j.error ?? j.status}`)
    if (bad.length > 5) lines.push(`외 ${bad.length - 5}${u}`)
    const firstBad = bad.find((j) => j.target.type === 'shot')
    const target = spendTarget(view, firstBad?.target.type === 'shot' ? firstBad.target.shotNo : undefined)
    void this.services.notify?.push({ level: failed ? (done ? 'warn' : 'fail') : cancelled ? 'info' : 'ok', title, lines, target, root: this.store.root })
    void this.services.credits?.get(true)
  }

  /** 검증용 — 스토어 직접 수정 (AI 반영 단계 대신) */
  async updateShotForTest(seq: string, shotId: string, patch: Record<string, unknown>) {
    await this.store.updateShot(seq, shotId, patch as never)
  }

  jobs(requestId?: string): JobView[] {
    return (this.jobsvc?.list(requestId) ?? []).map(jobView)
  }

  async jobCancel(jobId: string): Promise<boolean> {
    const { jobs } = this.requireEngine()
    return jobs.cancel(jobId)
  }

  async spendCancel(requestId: string): Promise<number> {
    const { jobs } = this.requireEngine()
    this.pendingRest.delete(requestId) // 파일럿이었으면 후속 카드도 만들지 않는다
    return jobs.cancelRequest(requestId)
  }

  async jobResubmit(jobId: string): Promise<JobView> {
    const { jobs } = this.requireEngine()
    const j = await jobs.resubmit(jobId)
    const view = this.spends.get(j.requestId)
    if (view) {
      view.status = 'approved'
      this.emit({ t: 'spend', request: view })
    }
    return jobView(j)
  }
}
