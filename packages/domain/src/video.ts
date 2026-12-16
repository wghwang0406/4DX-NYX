// 최종 영상 컨트롤 — 무엇을 한 영상으로 뽑는지(단위), 어떤 모델·길이·프레임으로 갈지.
// 단위 = 컷 하나, 또는 멀티샷 묶음(영상이 멀티샷·한 테이크일 때). 설정은 단위의 첫 컷 Shot.videoPlan 에 둔다.
// 모델 규칙(GenVideo): Kling 3.0 기본 / 키프레임 3장+ 이거나 레퍼런스가 있으면 Seedance 2.0 / Kling 은 21:9·레퍼런스 없음·이미지 2장까지.
import { z } from 'zod'
import type { Sequence, Shot, ShotGroup } from './schemas'

export const VideoModel = z.enum(['kling3_0', 'seedance_2_0', 'seedance_2_5', 'cinematic_studio_video_4_0', 'cinematic_studio_video_3_5', 'cinematic_studio_3_0'])
export type VideoModel = z.infer<typeof VideoModel>

export const VideoPlan = z.object({
  /** 비우면 자동 (규칙대로) */
  model: VideoModel.optional(),
  durationSec: z.number().min(2).max(15).optional(),
  sound: z.boolean().default(true),
  /** 시작·끝 프레임 — 비우면 첫 컷 / 끝 컷의 현재 그림 (최종 이미지 > 룩) */
  startFile: z.string().optional(),
  endFile: z.string().optional(),
  /** 순서 없는 레퍼런스 이미지 (Seedance 만) — 프로젝트 상대경로 */
  refs: z.array(z.string()).default([]),
  /** 연출 메모 (한국어) — 영상 프롬프트를 쓸 때 반영 */
  noteKo: z.string().default(''),
  /**
   * 그림 한 장으로 멀티샷 — 묶지 않은 컷 하나를 영상 안에서 N컷으로 나눈다 (첫 컷 = 이 그림, 다음 컷들은 흐름 글로).
   * 비우면 한 컷. 묶음(멀티샷 그룹)에는 쓰지 않는다.
   */
  innerCuts: z.number().int().min(2).max(6).optional(),
  /**
   * AI 가 흐름(한국어)을 Cinedance 규격 영문 섹션으로 옮긴 것 — 입력(흐름·컷·길이·형식)이 같으면 다시 부르지 않는다 (key 로 판정).
   * 프롬프트의 나머지(레퍼런스 앵커·LOCATION MAP·화각·스타일·대사)는 코드가 데이터에서 채운다.
   */
  slotsEn: z
    .object({
      key: z.string(),
      sceneEn: z.string().default(''),
      blockingEn: z.string().default(''),
      actionTimingEn: z.string().default(''),
      physicsEn: z.string().default(''),
      lightingEn: z.string().default(''),
      audioEn: z.string().default(''),
      /** 같은 섹션의 한국어 (화면에서 읽기용 — 생성에는 영문만) */
      sceneKo: z.string().default(''),
      blockingKo: z.string().default(''),
      actionTimingKo: z.string().default(''),
      physicsKo: z.string().default(''),
      lightingKo: z.string().default(''),
      audioKo: z.string().default(''),
    })
    .optional(),
})
export type VideoPlan = z.infer<typeof VideoPlan>

/**
 * Higgsfield 영상 모델 — agent-bundle/models.json caps 의 사본 (화면·규칙용). 고칠 땐 models.json 과 같이.
 * multiShots = 모델에 멀티샷 전용 설정(multi_shots)이 있다 — 멀티샷 영상 자체는 모든 모델이 프롬프트로 만든다 (화면에는 표시하지 않음)
 */
const WIDE = ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9']
export const VIDEO_MODELS: Record<VideoModel, { label: string; family: 'Kling' | 'Seedance' | 'Cinematic Studio'; aspects: string[]; maxImages: number; refs: boolean; maxRes: string; multiShots?: boolean; note?: string }> = {
  kling3_0: { label: 'Kling 3.0', family: 'Kling', aspects: ['16:9', '9:16', '1:1'], maxImages: 2, refs: false, maxRes: '1080p', note: '시작·끝 프레임만, 레퍼런스·21:9 없음' },
  seedance_2_0: { label: 'Seedance 2.0', family: 'Seedance', aspects: WIDE, maxImages: 9, refs: true, maxRes: '4k', note: '레퍼런스 9장까지, 4K' },
  seedance_2_5: { label: 'Seedance 2.5', family: 'Seedance', aspects: WIDE, maxImages: 30, refs: true, maxRes: '1080p', note: '레퍼런스 30장까지, 1080p 상한' },
  cinematic_studio_video_4_0: { label: 'Cinematic Studio Video 4.0', family: 'Cinematic Studio', aspects: WIDE, maxImages: 30, refs: true, maxRes: '1080p', note: 'Seedance 2.5 와 같은 엔진' },
  cinematic_studio_video_3_5: { label: 'Cinematic Studio Video 3.5', family: 'Cinematic Studio', aspects: WIDE, maxImages: 9, refs: true, maxRes: '1080p', multiShots: true, note: '1080p' },
  cinematic_studio_3_0: { label: 'Cinematic Studio 3.0', family: 'Cinematic Studio', aspects: WIDE, maxImages: 15, refs: true, maxRes: '4k', multiShots: true, note: '4K' },
}

type ShotLike = Pick<Shot, 'id' | 'no' | 'deleted' | 'durationSec' | 'tc' | 'actionKo' | 'dialogue'> & Partial<Pick<Shot, 'sizeCode' | 'angle' | 'cameraMove' | 'fovDeg' | 'characters' | 'location' | 'props'>> & {
  videoPlan?: VideoPlan
  panels: Shot['panels']
  stages: Pick<Shot['stages'], 'conti' | 'image' | 'video'>
}

export interface VideoUnit {
  /** 단위의 첫 컷 id — 설정이 여기에 산다 */
  id: string
  shots: ShotLike[]
  format: 'single' | 'multishot' | 'oneTake'
  groupId?: string
  plan: VideoPlan
  /** 시간 순서 키프레임 (시작, 가운데…, 끝) — 프로젝트 상대경로 */
  keyframes: string[]
  durationSec: number
  model: VideoModel
  /** 자동으로 정한 모델이면 그 이유 */
  autoReason?: string
  warnings: string[]
}

/** 컷의 지금 그림 — 최종 이미지가 있으면 그것, 없으면 룩(콘티) */
export function currentFrameFile(s: Pick<ShotLike, 'panels' | 'stages'>): string | undefined {
  for (const stage of ['image', 'conti'] as const) {
    const all = s.panels.flatMap((p) => p.versions[stage])
    const id = s.stages[stage].currentVersionId
    const v = (id && all.find((x) => x.id === id)) || [...all].sort((a, b) => b.n - a.n)[0]
    if (v) return v.file
  }
  return undefined
}

const shotSec = (s: ShotLike) => (s.tc ? (s.tc.outMs - s.tc.inMs) / 1000 : (s.durationSec ?? 2.5))

/** Image 에서 '영상' 으로 보낸 컷이 들어간 단위만 — Video 화면·예상 크레딧이 같은 규칙 */
export function sentUnits(seq: Pick<Sequence, 'shots'>, units: VideoUnit[]): VideoUnit[] {
  const sent = new Set(seq.shots.filter((s) => s.toVideo && !s.deleted).map((s) => s.id))
  return units.filter((u) => u.shots.some((s) => sent.has(s.id)))
}

/** 시퀀스 → 영상 단위들 (화면 순서). aspect = 프로젝트 화면비 */
export function videoUnits(seq: Pick<Sequence, 'shots'> & { groups: ShotGroup[] }, aspect: string, defaultModel?: VideoModel): VideoUnit[] {
  const live = (seq.shots as ShotLike[]).filter((s) => !s.deleted)
  const units: VideoUnit[] = []
  const used = new Set<string>()
  for (const s of live) {
    if (used.has(s.id)) continue
    const g = seq.groups.find((x) => x.shotIds.includes(s.id) && x.video !== 'cuts')
    const shots = g ? g.shotIds.map((id) => live.find((x) => x.id === id)).filter((x): x is ShotLike => !!x) : [s]
    shots.forEach((x) => used.add(x.id))
    const anchor = shots[0]
    const plan = VideoPlan.parse(anchor.videoPlan ?? {})
    const frames = shots.map(currentFrameFile)
    const start = plan.startFile ?? frames[0]
    const end = plan.endFile ?? (shots.length > 1 ? frames[frames.length - 1] : undefined)
    const middle = shots.length > 2 ? frames.slice(1, -1) : []
    const keyframes = [start, ...middle, end].filter((x): x is string => !!x)
    // 그림 한 장 멀티샷은 컷마다 2.5초쯤 (짧은 컷 하나를 셋으로 나누면 1초짜리 컷이 된다)
    const inner = !g && plan.innerCuts && plan.innerCuts > 1 ? plan.innerCuts : 0
    const natural = Math.round(Math.max(shots.reduce((n, x) => n + shotSec(x), 0), inner * 2.5))
    const durationSec = plan.durationSec ?? Math.min(15, Math.max(3, natural))
    const warnings: string[] = []
    let model: VideoModel
    let autoReason: string | undefined
    if (plan.model) model = plan.model
    else if (defaultModel) {
      model = defaultModel
      autoReason = '프로젝트 기본 모델'
    } else if (keyframes.length >= 3) {
      model = 'seedance_2_0'
      autoReason = `키프레임 ${keyframes.length}장 → Seedance (Kling 은 시작·끝 2장까지)`
    } else if (plan.refs.length) {
      model = 'seedance_2_0'
      autoReason = '레퍼런스 이미지 → Seedance (Kling 은 레퍼런스가 없음)'
    } else if (!VIDEO_MODELS.kling3_0.aspects.includes(aspect)) {
      model = 'seedance_2_0'
      autoReason = `${aspect} → Seedance (Kling 은 이 화면비가 없음)`
    } else {
      model = 'kling3_0'
      autoReason = '기본'
    }
    const caps = VIDEO_MODELS[model]
    if (!start) warnings.push('시작 프레임이 없습니다 — 룩이나 최종 이미지를 먼저 만드세요')
    if (!caps.aspects.includes(aspect)) warnings.push(`${caps.label} 는 ${aspect} 가 없습니다`)
    if (keyframes.length + (caps.refs ? plan.refs.length : 0) > caps.maxImages) warnings.push(`${caps.label} 는 이미지 ${caps.maxImages}장까지 — ${model === 'kling3_0' ? '첫·끝 2장만 씁니다' : '넘는 것은 뺍니다'}`)
    if (!caps.refs && plan.refs.length) warnings.push(`${caps.label} 는 레퍼런스를 못 씁니다 — 레퍼런스는 빠집니다`)
    const format = !g ? (plan.innerCuts ? 'multishot' : 'single') : g.video === 'oneTake' ? 'oneTake' : 'multishot'
    units.push({ id: anchor.id, shots, format, groupId: g?.id, plan, keyframes, durationSec, model, autoReason: plan.model ? undefined : autoReason, warnings })
  }
  return units
}

/**
 * 견적(generate cost) 용 파라미터 — omni_reference 는 서버가 "레퍼런스 미디어가 있어야" 라며 견적을 거절한다.
 * 값은 이미지 유무와 상관없이 같다 (실측 2026-12-16: seedance_2_5 14초 1080p = 224 둘 다) → 견적에서만 모드를 뺀다.
 */
export function costParams(params: Record<string, string>): Record<string, string> {
  if (params.mode !== 'omni_reference') return params
  const { mode: _omit, ...rest } = params
  return rest
}

/** 생성 때 넘길 파라미터 (견적·미리보기용 — 이미지는 빼고) */
export function videoParams(u: Pick<VideoUnit, 'model' | 'durationSec' | 'plan'>, aspect: string): Record<string, string> {
  const caps = VIDEO_MODELS[u.model]
  const ar = caps.aspects.includes(aspect) ? aspect : '16:9'
  if (u.model === 'kling3_0') return { aspect_ratio: ar, duration: String(u.durationSec), mode: 'std', sound: u.plan.sound ? 'on' : 'off' }
  if (u.model === 'seedance_2_0') return { aspect_ratio: ar, duration: String(u.durationSec), resolution: '1080p', generate_audio: String(u.plan.sound) }
  if (u.model === 'seedance_2_5' || u.model === 'cinematic_studio_video_4_0') return { aspect_ratio: ar, duration: String(u.durationSec), resolution: '1080p', mode: 'omni_reference' }
  // Cinematic Studio 3.x — 길이를 꼭 준다 (기본 15초면 요금이 세 배)
  return { aspect_ratio: ar, duration: String(u.durationSec), resolution: '1080p' }
}

/** 그림 한 장으로 나눈 멀티샷이면 컷 수 (묶음이 아닐 때만) */
export const innerCutsOf = (u: Pick<VideoUnit, 'shots' | 'plan' | 'groupId'>): number => (!u.groupId && u.shots.length === 1 && u.plan.innerCuts && u.plan.innerCuts > 1 ? u.plan.innerCuts : 0)

/**
 * 영상 안의 컷(비트)과 시간 (초) — 묶음은 컷 길이 비율로, 그림 한 장 멀티샷은 똑같이 나눈다. 흐름 글·프롬프트 ACTION TIMING 이 같은 값.
 * inner = 그림 한 장 멀티샷의 몇 번째 컷 (0 = 그림 그대로인 첫 컷)
 */
export function unitBeats(u: Pick<VideoUnit, 'shots' | 'durationSec' | 'plan' | 'groupId'>): Array<{ shot: VideoUnit['shots'][number]; from: number; to: number; inner?: number }> {
  const n = innerCutsOf(u)
  const r1 = (x: number) => Math.round(x * 10) / 10
  if (n) return Array.from({ length: n }, (_, k) => ({ shot: u.shots[0], from: r1((u.durationSec * k) / n), to: r1((u.durationSec * (k + 1)) / n), inner: k }))
  const total = u.shots.reduce((n, s) => n + (s.durationSec ?? 2.5), 0) || 1
  let t = 0
  return u.shots.map((s) => {
    const d = ((s.durationSec ?? 2.5) / total) * u.durationSec
    const b = { shot: s, from: r1(t), to: r1(t + d) }
    t += d
    return b
  })
}

/** 자동 흐름 (한국어) — 형식 + 컷별 시간·내용. 사람이 고쳐 쓰면 plan.noteKo 에 그 글 전체가 남는다 */
export function autoFlowKo(u: VideoUnit): string[] {
  const n = innerCutsOf(u)
  const lines = [
    `형식: ${n ? `멀티샷 ${n}컷 — 그림 한 장(${u.shots[0].no})에서 시작, 다음 컷은 이 글대로 새 앵글` : u.format === 'single' ? '한 컷' : u.format === 'multishot' ? `멀티샷 ${u.shots.length}컷 — 한 영상 안에서 컷이 바뀜` : `한 테이크 — ${u.shots.length}컷을 끊김 없이 카메라가 이어 감`}`,
  ]
  for (const b of unitBeats(u)) {
    const what = b.shot.dialogue[0]?.text ? `"${b.shot.dialogue[0].text}"` : b.shot.actionKo
    if (b.inner) lines.push(`${b.from.toFixed(1)}–${b.to.toFixed(1)}초  ${String.fromCharCode(65 + b.inner)}컷  (샷 사이즈·앵글·무엇을 보여 줄지 쓰세요)`)
    else lines.push(`${b.from.toFixed(1)}–${b.to.toFixed(1)}초  ${n ? `A컷 ${b.shot.no}` : b.shot.no}  ${what || '—'}`)
  }
  return lines
}

/** 영상 프롬프트의 바탕 글 — 고쳐 쓴 흐름이 있으면 그것, 없으면 자동 흐름 */
export const flowTextKo = (u: VideoUnit) => u.plan.noteKo.trim() || autoFlowKo(u).join('\n')

/** slotsEn 을 다시 써야 하는지 가르는 키 — 흐름·형식·길이·컷 내용이 바뀌면 달라진다 */
export function videoSlotsKey(u: VideoUnit): string {
  const src = JSON.stringify([flowTextKo(u), u.format, innerCutsOf(u), u.durationSec, u.plan.sound, u.shots.map((s) => [s.no, s.actionKo, s.dialogue, s.sizeCode, s.angle, s.cameraMove, s.fovDeg, s.characters, s.location, s.props])])
  let h = 0x811c9dc5
  for (let i = 0; i < src.length; i++) h = Math.imul(h ^ src.charCodeAt(i), 0x01000193)
  return (h >>> 0).toString(16) + ':' + src.length
}

/** 이 앱에서 바로 만들 수 있는 영상 모델 — Cinematic Studio 는 workflow 라 아직 막는다 (호출 형태 미검증, 크레딧 보호) */
export const VIDEO_GEN_READY: ReadonlySet<VideoModel> = new Set(['kling3_0', 'seedance_2_0', 'seedance_2_5'])

/** 영상 프롬프트에서 AI 가 쓰는 섹션 — 화면 이름 (영문 칸 = `${k}En`, 한국어 칸 = `${k}Ko`) */
export const VIDEO_SLOT_SECTIONS = [
  ['scene', '장면'],
  ['blocking', '첫 프레임·블로킹'],
  ['actionTiming', '시간대별 행동'],
  ['physics', '물리'],
  ['lighting', '조명'],
  ['audio', '소리'],
] as const
export type VideoSlotSection = (typeof VIDEO_SLOT_SECTIONS)[number][0]
