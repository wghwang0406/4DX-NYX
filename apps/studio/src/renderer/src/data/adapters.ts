import { estimateShotDuration, frameKind, stageOf, type Project, type Sequence } from '@conti/domain'
import type { Scene, Shot, DialogueLine, CameraBlock } from './sampleScene'

const DEFAULT_SHOT_SEC = 2.5

/** 프로젝트 상대경로 → 렌더러가 읽을 수 있는 URL (main 의 conti-file 프로토콜) */
export function fileUrl(rel: string): string {
  return `conti-file://project/${rel.split('/').map(encodeURIComponent).join('/')}`
}

type StageShot = {
  panels: Array<{ versions: { conti: Array<{ id: string; n: number; file: string }>; image?: Array<{ id: string; n: number; file: string }> } }>
  stages: { conti: { currentVersionId?: string }; image?: { currentVersionId?: string } }
}

/** 샷의 현재 콘티 이미지 상대경로 */
export function currentContiFile(s: StageShot): string | undefined {
  return currentStageFile(s, 'conti')
}

/** 샷의 현재 단계 그림 (콘티 / 콘티 기반 최종 이미지) */
export function currentStageFile(s: StageShot, stage: 'conti' | 'image'): string | undefined {
  const all = s.panels.flatMap((p) => (stage === 'image' ? (p.versions.image ?? []) : p.versions.conti))
  const id = stage === 'image' ? s.stages.image?.currentVersionId : s.stages.conti.currentVersionId
  const v = (id && all.find((x) => x.id === id)) || [...all].sort((a, b) => b.n - a.n)[0]
  return v?.file
}

const REVIEW_LABEL: Record<string, string> = {
  uncertain_cut: '컷 확인',
  asr_low: '대사 확인',
  motion_unreliable: '카메라 확인',
  tight_split: '분할 확인',
}

/** 도메인 Sequence → 타임라인 뷰 모델. 타임코드가 없으면(텍스트 입력) 길이를 추정해 이어 붙인다. */
/** stage 'video' = 영상 타임라인: 최종 이미지가 있으면 그것, 없으면 콘티·룩 */
/**
 * stage 'conti' = Storyboard 화면: 컷마다 고른 종류(스토리보드 → 콘티 단계 / 이미지 → 이미지 단계)를 보여 준다 (project 로 기본 종류).
 * 'video' = 최종 이미지 > 스토리보드.
 */
export function sequenceToScene(seq: Sequence, projectTitle: string, view: 'conti' | 'image' | 'video' = 'conti', project?: Pick<Project, 'look'> | null): Scene {
  let t = 0
  let estimated = false
  const shots: Shot[] = []
  const dialogue: DialogueLine[] = []
  const camera: CameraBlock[] = []

  // Video 타임라인 = 영상으로 보낸 컷 (멀티샷·한 테이크 묶음이면 묶음 전체)
  const sentIds = new Set(seq.shots.filter((x) => x.toVideo && !x.deleted).map((x) => x.id))
  for (const g of seq.groups) if (g.video !== 'cuts' && g.shotIds.some((id) => sentIds.has(id))) g.shotIds.forEach((id) => sentIds.add(id))
  for (const s of seq.shots.filter((x) => !x.deleted && (view !== 'video' || sentIds.has(x.id)))) {
    let tIn: number
    let tOut: number
    if (s.tc) {
      tIn = s.tc.inMs / 1000
      tOut = s.tc.outMs / 1000
    } else {
      estimated = true
      const dur = s.durationSec ?? estimateDuration(s.actionKo, s.dialogue.map((d) => d.text))
      tIn = t
      tOut = t + dur
    }
    t = tOut
    const caption = s.dialogue[0]?.text || s.actionKo || ''
    const stage = view === 'conti' ? stageOf(frameKind(s, project)) : view
    shots.push({
      id: s.id,
      no: s.no,
      size: s.sizeCode,
      tIn,
      tOut,
      caption,
      review: s.review[0] ? { flag: s.review[0], label: REVIEW_LABEL[s.review[0]] ?? '확인' } : undefined,
      stale: stage !== 'video' && s.stages[stage].status === 'stale',
      image: (() => {
        const f = stage === 'video' ? (currentStageFile(s, 'image') ?? currentStageFile(s, 'conti')) : currentStageFile(s, stage)
        return f ? fileUrl(f) : undefined
      })(),
      status: s.stages[stage].status,
      group: (() => {
        const gi = seq.groups.findIndex((g) => g.shotIds.includes(s.id))
        if (gi < 0) return undefined
        const g = seq.groups[gi]
        return { index: gi, pos: g.shotIds.indexOf(s.id), size: g.shotIds.length, image: g.image, video: g.video }
      })(),
    })
    s.dialogue.forEach((d, i) => {
      const span = tOut - tIn
      dialogue.push({
        id: `${s.no}-${i}`,
        shotNo: s.no,
        tIn: d.tIn ?? tIn + span * 0.08,
        tOut: d.tOut ?? tOut - span * 0.08,
        text: d.speaker ? `${d.speaker}: ${d.text}` : d.text,
      })
    })
    if (s.cameraMove) {
      const last = camera[camera.length - 1]
      if (last && last.move === s.cameraMove.toUpperCase() && Math.abs(last.tOut - tIn) < 0.01) last.tOut = tOut
      else camera.push({ tIn, tOut, move: s.cameraMove.toUpperCase() })
    }
  }

  return {
    seq: seq.seq,
    title: seq.headingKo || seq.seq,
    ep: seq.ep,
    project: projectTitle,
    duration: Math.max(t, 1),
    estimated,
    video: seq.source.kind === 'video' && seq.source.proxy ? fileUrl(seq.source.proxy) : undefined,
    shots,
    dialogue,
    camera,
  }
}

/** 길이 추정은 domain 의 estimateShotDuration 하나로 (레이아웃·애니매틱과 같은 값) */
export const estimateDuration = estimateShotDuration
