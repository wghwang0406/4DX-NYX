// 영상 프롬프트 조립 — CINEDANCE 섹션 순서 (원문: agent-bundle/skills/Cinedance "Final prompt architecture").
// AI 가 흐름(한국어)을 옮긴 영문 섹션(plan.slotsEn: 장면·블로킹·시간대별 행동·물리·조명·소리)에
// 코드가 아는 사실(레퍼런스 앵커 공식·LOCATION MAP·형식·대각 화각·카메라·스타일·대사 verbatim)을 붙인다.
// 영상 규칙(CLAUDE.md 중재표): 렌즈는 대각 화각만(mm·브랜드 금지), 정체성은 @태그 앵커 공식, rule of thirds 안 씀, 화면비·길이는 파라미터.
import { innerCutsOf, unitBeats, type Asset, type Project, type Sequence, type ShotSize, type VideoUnit } from '@conti/domain'
import { finalStyleLine } from './image'
import { lintPrompt } from './lint'

const clean = (s?: string) => (s ?? '').replace(/\s+/g, ' ').trim()
const sentence = (s: string) => (s ? (/[.!?"]$/.test(s) ? s : `${s}.`) : '')

const SIZE_EN: Record<ShotSize, string> = {
  EWS: 'extreme wide shot',
  WS: 'wide shot',
  MWS: 'medium wide shot',
  MS: 'medium shot',
  MCU: 'medium close-up',
  CU: 'close-up',
  ECU: 'extreme close-up',
  POV: 'point-of-view shot',
  INSERT: 'insert detail shot',
  OTS: 'over-the-shoulder shot',
}

/** Cinedance 화각 언어 뱅크 — 대각 화각 + 카메라 거리 + 보이는 결과 */
const FOV_BANK: Array<[number, string]> = [
  [8, '8° diagonal field of view, super-telephoto observation lens character, camera 20 to 25 meters from the subject; background flattened into a soft color wash, only the subject is sharp, blurred foreground shapes frame the subject.'],
  [18, '18° diagonal field of view, classic telephoto lens character, camera 6 to 8 meters from the subject; strong background compression, razor-thin focus on the eyes, foreground and background melt into soft bokeh.'],
  [29, '29° diagonal field of view, short telephoto portrait lens character, camera 4 to 6 meters from the subject; close framing through lens reach, background compresses behind the subject into soft bokeh.'],
  [47, '47° diagonal field of view, standard normal lens character, camera 3 to 5 meters from the subject, natural human-eye perspective; natural proportions, background readable but not exaggerated.'],
  [84, '84° diagonal field of view, classic wide-angle lens character, camera 1 to 1.5 meters from the subject; foreground presence feels larger and closer, environment visible to the frame edges, straight lines stay rectilinear.'],
  [107, '107° diagonal field of view, wide rectilinear lens character, camera 0.5 to 0.8 meters from the foreground subject; immediate foreground looms large, environment spreads to all frame edges, deep edge-to-edge focus, straight lines stay straight.'],
]

/** 샷의 화각 — 적힌 값에 가장 가까운 뱅크 항목, 없으면 샷 사이즈로 (와이드 = 84°, 클로즈업 = 29°, 나머지 47°) */
export function fovLine(fovDeg: number | undefined, size: string | undefined): string {
  const want = fovDeg ?? (size === 'EWS' || size === 'WS' ? 84 : size === 'CU' || size === 'ECU' || size === 'MCU' ? 29 : 47)
  return FOV_BANK.reduce((best, x) => (Math.abs(x[0] - want) < Math.abs(best[0] - want) ? x : best))[1]
}

/** 카메라 움직임 — 한 샷에 한 가지 (복합 무빙 금지). static 이면 고정 */
function cameraLine(move: string | undefined): string {
  const m = clean(move)
  if (!m || /^static$/i.test(m) || /^fix/i.test(m)) return 'Camera locked off on a fixed position, no camera movement.'
  return `Camera movement: one smooth ${m.toLowerCase()} move, physically motivated, no other camera move added.`
}

export interface VideoSlots {
  sceneEn?: string
  blockingEn?: string
  actionTimingEn?: string
  physicsEn?: string
  lightingEn?: string
  audioEn?: string
}

export interface VideoPromptInput {
  project: Project
  sequence: Sequence
  unit: VideoUnit
  assets: Asset[]
  /** AI 가 흐름을 옮긴 영문 섹션 — 없으면 샷의 영문 묘사(promptSlots.actionStateEn)로 대신 */
  slots?: VideoSlots
  /** 붙는 이미지 순서 설명 (시작·끝 프레임, 레퍼런스) */
  frames: { start: boolean; end: boolean; middle: number; refs: string[] }
}

export function buildVideoPrompt(i: VideoPromptInput): { text: string; warnings: string[] } {
  const { unit, sequence } = i
  const warnings: string[] = []
  const full = unit.shots.map((u) => sequence.shots.find((s) => s.id === u.id) ?? (u as unknown as Sequence['shots'][number]))
  const byTag = new Map(i.assets.map((a) => [a.tag, a]))
  const beats = unitBeats(unit)
  // 그림 한 장 멀티샷: 컷 하나(A = 그림 그대로) + 새 앵글 B, C… (흐름 글대로)
  const inner = innerCutsOf(unit)
  const multi = unit.shots.length > 1 || inner > 1
  const letter = (k: number) => String.fromCharCode(65 + k)
  const sections: Array<[string, string]> = []
  const slots = i.slots ?? {}
  if (!slots.actionTimingEn) warnings.push('흐름 영문화가 없어 샷 묘사로 대신합니다 — 흐름·연출 글이 그대로 반영되지 않을 수 있습니다')

  // SCENE CONTEXT — 이 영상에서 일어나는 일만
  const fallbackScene = full.map((s) => clean(s.promptSlots?.actionStateEn)).filter(Boolean).join(' ')
  sections.push(['SCENE CONTEXT', clean(slots.sceneEn) || fallbackScene])

  // ACTIVE REFERENCES — 이 영상에 나오는 @태그만, 앵커 공식 (영상은 시트를 못 붙이니 외형을 글로)
  const tags = [...new Set(full.flatMap((s) => [...(s.characters ?? []), ...(s.location ? [s.location] : []), ...(s.props ?? [])]))]
  const refLines: string[] = []
  for (const t of tags) {
    const a = byTag.get(t)
    if (!a) continue
    const anchor = clean(a.anchorEn) || clean(a.descriptionKo)
    if (!anchor) continue
    refLines.push(a.kind === 'char' ? `${t}: ${sentence(anchor.replace(/\s*100% matches the reference\.?\s*$/i, ''))} 100% matches the reference.` : `${t}: ${sentence(anchor)}`)
  }
  const imgs: string[] = []
  if (i.frames.start) imgs.push('the start image is the exact first frame')
  if (i.frames.middle) imgs.push(i.frames.middle > 1 ? `${i.frames.middle} keyframe images mark the middle shots in order` : 'one keyframe image marks the middle shot')
  if (i.frames.end) imgs.push('the end image is the exact last frame')
  if (i.frames.refs.length) imgs.push(`reference images give identity, location and props (${i.frames.refs.join(', ')}); they do not set framing`)
  if (imgs.length) refLines.push(sentence(imgs.join('; ').replace(/^./, (c) => c.toUpperCase())))
  sections.push(['ACTIVE REFERENCES', refLines.join('\n')])

  sections.push(['LOCATION MAP', clean(sequence.locationMapEn)])

  // FIRST FRAME — 첫 프레임에 필요한 인물이 이미 다 있다 (빈 establishing 금지)
  const first = full[0]
  const firstChars = first?.characters ?? []
  const firstLines = [
    i.frames.start ? 'The video opens exactly on the start image, same framing, same positions.' : '',
    firstChars.length ? `The first visible frame already contains ${firstChars.join(', ')} in ${firstChars.length > 1 ? 'their' : 'the'} correct position${firstChars.length > 1 ? 's' : ''}; the spatial relationship is readable immediately in frame one.` : 'The first visible frame already shows the location and the key subject; the spatial relationship is readable immediately in frame one.',
    clean(slots.blockingEn),
  ].filter(Boolean)
  sections.push(['FIRST FRAME AND SPATIAL BLOCKING', firstLines.join('\n')])

  // FORMAT MODE
  if (!multi) sections.push(['FORMAT MODE', 'SINGLE CONTINUOUS TAKE. Real-time motion.'])
  else if (unit.format === 'oneTake')
    sections.push(['FORMAT MODE', `SINGLE CONTINUOUS TAKE through ${unit.shots.length} beats: the camera travels between them without cutting. ${beats.map((b, k) => `Beat ${letter(k)} ${b.from.toFixed(1)}–${b.to.toFixed(1)}s`).join(', ')}. Real-time motion.`])
  else
    sections.push([
      'FORMAT MODE',
      `CONTROLLED MULTI-SHOT SEQUENCE, ${beats.length} shots: ${beats.map((b, k) => `Shot ${letter(k)} ${b.from.toFixed(1)}–${b.to.toFixed(1)}s`).join(', ')}. HARD CUTS only at ${beats
        .slice(1)
        .map((b) => `${b.from.toFixed(1)}s`)
        .join(', ')}; no fade, crossfade or dissolve. Every cut keeps the same characters, geography, screen direction, gaze lines, lighting direction and prop states.`,
    ])

  if (inner) {
    const fmt = sections[sections.length - 1]
    fmt[1] += ` Shot A is the start image itself; shots ${beats
      .slice(1)
      .map((_, k) => letter(k + 1))
      .join(', ')} are new camera setups of the same scene and moment, as written in ACTION TIMING.`
  }
  // OPTICS + CAMERA — 컷마다 (한 테이크는 첫 화각으로 고정). 그림 한 장 멀티샷은 A 만 샷 값, 나머지는 ACTION TIMING 에 컷마다
  if (inner) {
    sections.push(['OPTICS', `Shot A: ${fovLine(first?.fovDeg, first?.sizeCode)}\nLater shots: each uses the diagonal field of view written for it in ACTION TIMING; the lens changes only at a hard cut.`])
    sections.push(['CAMERA', `Shot A: ${first?.sizeCode ? `${SIZE_EN[first.sizeCode as ShotSize] ?? first.sizeCode}, ` : ''}${clean(first?.angle) || 'eye level'}. ${cameraLine(first?.cameraMove)}\nLater shots: size, angle and move as written for each in ACTION TIMING, one move per shot.`])
  } else if (!multi || unit.format === 'oneTake') {
    sections.push(['OPTICS', fovLine(first?.fovDeg, first?.sizeCode)])
    sections.push(['CAMERA', [first?.sizeCode ? `${SIZE_EN[first.sizeCode as ShotSize] ?? first.sizeCode}, ${clean(first.angle) || 'eye level'}.` : '', cameraLine(first?.cameraMove)].filter(Boolean).join(' ')])
  } else {
    // 같은 화각이면 한 줄 + 고정 (Cinedance multi-shot lens consistency), 다르면 컷마다
    const lenses = full.map((s) => fovLine(s.fovDeg, s.sizeCode))
    if (lenses.every((l) => l === lenses[0])) sections.push(['OPTICS', `${lenses[0]}\nLENS IS ${lenses[0].split('°')[0]}° ACROSS ALL SHOTS, no drift between cuts.`])
    else sections.push(['OPTICS', `${lenses.map((l, k) => `Shot ${letter(k)}: ${l}`).join('\n')}\nEach lens changes only at a hard cut, no smooth field-of-view transitions.`])
    sections.push(['CAMERA', full.map((s, k) => `Shot ${letter(k)}: ${s.sizeCode ? `${SIZE_EN[s.sizeCode as ShotSize] ?? s.sizeCode}, ` : ''}${clean(s.angle) || 'eye level'}. ${cameraLine(s.cameraMove)}`).join('\n')])
  }

  // ACTION TIMING — AI 가 쓴 시간대별 행동, 없으면 컷별 영문 묘사로
  const shotOf = (k: number) => (inner ? full[0] : full[k])
  const fallbackTiming = beats.map((b, k) => `${b.from.toFixed(1)}s to ${b.to.toFixed(1)}s${multi ? ` (Shot ${letter(k)})` : ''}: ${clean(shotOf(k)?.promptSlots?.actionStateEn) || clean(b.shot.actionKo)}`).join('\n')
  sections.push(['ACTION TIMING', clean(slots.actionTimingEn) ? (slots.actionTimingEn ?? '').trim() : fallbackTiming])
  sections.push(['PHYSICS', clean(slots.physicsEn) || 'Real weight, inertia and ground contact for every body and vehicle; cloth and hair follow motion with natural delay.'])
  sections.push(['LIGHTING', clean(slots.lightingEn)])
  sections.push(['STYLE', finalStyleLine(i.project)])

  // AUDIO — 대사는 원문 그대로 (번역하지 않는다), 화자 목소리는 에셋 Voice
  const audio: string[] = []
  if (!unit.plan.sound) audio.push('No dialogue.')
  else {
    beats.forEach((b, k) => {
      if (b.inner) return // 그림 한 장 멀티샷 — 대사는 한 번만 (A 컷 시각)
      for (const d of b.shot.dialogue ?? []) {
        if (!clean(d.text)) continue
        const who = clean(d.speaker)
        const tag = (who && (shotOf(k)?.characters ?? []).find((t) => (byTag.get(t)?.nameKo ?? '').includes(who) || t.includes(who))) || who || 'the speaker'
        const voice = clean(byTag.get(tag)?.voiceEn)
        audio.push(`${b.from.toFixed(1)}s, ${tag} speaks in Korean, exactly: "${clean(d.text)}"${voice ? ` — voice: ${sentence(voice)}` : ''}`)
      }
    })
    if (audio.length) audio.push('Only the quoted lines are spoken, lips are still when not speaking, no subtitles, no captions, no narration.')
    if (clean(slots.audioEn)) audio.push(clean(slots.audioEn))
  }
  sections.push(['AUDIO', audio.join('\n')])

  sections.push([
    'POSITIVE CONSTRAINTS',
    ['Faces, bodies, costumes and props stay 100% consistent with the references in every frame.', 'Real-time motion with cause and effect.', 'Clean frame with no on-screen text.'].join(' '),
  ])

  const text = sections
    .filter(([, body]) => clean(body))
    .map(([h, body]) => `${h}\n${body.trim()}`)
    .join('\n\n')
  // 영상: 대사 원문(한국어)은 따옴표 안이라 허용, 국소 negative 허용
  const lintable = text.replace(/"[^"]*"/g, '""')
  warnings.push(...lintPrompt(lintable, { edit: true }).filter((w) => !w.startsWith('길다')))
  if (unit.model === 'kling3_0' && text.length > 2500) warnings.push(`Kling 프롬프트가 깁니다 (${text.length}자 > 2500) — 흐름 글을 줄이세요`)
  else if (text.length > 6000) warnings.push(`프롬프트가 깁니다 (${text.length}자) — 흐름 글이나 LOCATION MAP 을 줄이면 지시가 더 잘 먹힙니다`)
  return { text, warnings }
}
