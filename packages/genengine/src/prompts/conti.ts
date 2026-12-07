// 콘티 프롬프트 조립 — AI 가 채운 슬롯(prompts_set) + 프로젝트 상수(style) + 코드가 아는 사실(인원수·레퍼런스 순서).
// 스타일 문장은 project.style 에서만 온다 (한 곳 고치면 전 컷 반영). 화면비·해상도는 본문에 넣지 않는다.
import type { Asset, Project, Sequence, Shot, ShotSize } from '@conti/domain'
import { lintPrompt } from './lint'

export const DEFAULT_SKETCH_STYLE = 'Rough storyboard sketch, black and white pencil line art, minimal shading, monochrome.'
export const DEFAULT_CINEMATIC_STYLE = 'Clean 3D CG animated film look, soft subsurface skin, rounded forms, cinematic still frame.'

/** 앞단에서 고른 룩 (project.look.style) → 스타일 문장. 브랜드·작품명 없이 묘사형으로 */
export const LOOK_STYLE_EN: Record<'live' | 'anime' | '3d', string> = {
  live: 'Photorealistic live-action film still, natural skin and fabric texture, motivated practical lighting, true-to-life color, shallow cinematic depth.',
  anime: 'Hand-drawn 2D anime frame, clean confident line art, cel-shaded flat color with soft gradient shadows, painted background, cinematic composition.',
  '3d': DEFAULT_CINEMATIC_STYLE,
}

/** 룩 스타일 문장 — 직접 입력이면 그 영문, 아니면 고른 스타일 */
export function lookStyleLine(project: Project): string {
  const look = project.look
  if (look?.style === 'custom') return clean(look.customEn) || LOOK_STYLE_EN.live
  return LOOK_STYLE_EN[look?.style ?? 'live']
}

const SIZE_EN: Record<ShotSize, string> = {
  EWS: 'extreme wide shot',
  WS: 'wide shot',
  MWS: 'medium wide shot',
  MS: 'medium shot',
  MCU: 'medium close-up',
  CU: 'close-up',
  ECU: 'extreme close-up',
  POV: 'point-of-view shot',
  INSERT: 'insert shot',
  OTS: 'over-the-shoulder shot',
}

export interface ContiRef {
  tag: string
  kind: Asset['kind']
  view: string
  file: string // 프로젝트 상대경로
}

export interface ContiPromptInput {
  project: Project
  sequence: Sequence
  shot: Shot
  assets: Asset[]
  style: 'sketch' | 'cinematic'
  /** 붙일 레퍼런스 순서대로 — 본문에서 "reference image N" 으로 가리킨다 */
  refs: ContiRef[]
  /** 앞에 다른 레퍼런스(예: 콘티 프레임)가 먼저 붙으면 그 수만큼 번호를 민다 */
  refOffset?: number
  /** 멀티샷 격자의 한 칸 — 스타일·마무리 줄 없이 이 컷의 내용만 */
  bodyOnly?: boolean
  /** 스타일 줄을 바꾼다 (이미지 단계 = 프로젝트 최종 룩) */
  styleLine?: string
  /** 맨 앞에 붙일 지시 (이미지 단계 = 콘티 프레임을 구도 가이드로) */
  leadLine?: string
}

export interface BuiltPrompt {
  text: string
  warnings: string[]
}

const clean = (s?: string) => (s ?? '').replace(/\s+/g, ' ').trim()
const sentence = (s: string) => (s ? (/[.!?]$/.test(s) ? s : `${s}.`) : '')

export function styleLineFor(project: Project, style: 'sketch' | 'cinematic'): string {
  if (style === 'sketch') return clean(project.style.contiSketchEn) || DEFAULT_SKETCH_STYLE
  // 앞단에서 룩을 정했으면 그게 기준 (한 곳에서 고르면 룩 컷·최종 이미지가 같이 바뀐다)
  if (project.look?.confirmed) return lookStyleLine(project)
  return clean(project.style.contiCinematicEn) || clean(project.style.anchorEn) || DEFAULT_CINEMATIC_STYLE
}

export function buildContiPrompt(i: ContiPromptInput): BuiltPrompt {
  const s = i.shot.promptSlots ?? {}
  const byTag = new Map(i.assets.map((a) => [a.tag, a]))
  const refIndex = new Map(i.refs.map((r, n) => [r.tag, n + 1 + (i.refOffset ?? 0)]))
  const lines: string[] = []

  if (i.leadLine) lines.push(sentence(i.leadLine))
  if (!i.bodyOnly) lines.push(sentence(clean(i.styleLine) || styleLineFor(i.project, i.style)))

  const size = clean(s.shotSizeEn) || (i.shot.sizeCode ? SIZE_EN[i.shot.sizeCode] : 'medium shot')
  const angle = clean(s.angleEn) || clean(i.shot.angle) || 'eye level'
  const cam = clean(i.shot.cameraMove)
  const fov = i.shot.fovDeg ? `, ${i.shot.fovDeg} degree diagonal angle of view` : ''
  lines.push(`Shot: ${size}, ${angle}${cam && !/static/i.test(cam) ? `, framed for a ${cam.toLowerCase()} move` : ''}${fov}.`)

  // 장소: 에셋 앵커(영문) > 씬 헤딩(한글 폴백)
  const loc = i.shot.location ? byTag.get(i.shot.location) : undefined
  const locRef = i.shot.location ? refIndex.get(i.shot.location) : undefined
  // 본문엔 한글 이름을 넣지 않는다 — 레퍼런스 번호나 영문 앵커로만 가리킨다 (이름이 없으면 한글 폴백 + 린트 경고)
  const locText = loc ? (locRef ? `the location from reference image ${locRef}, same geography, materials and light direction` : clean(loc.anchorEn) || loc.nameKo) : clean(i.sequence.headingKo)
  if (locText) lines.push(`Scene: ${sentence(locText)}`)

  // 등장체·소품: 레퍼런스가 있으면 태그 + 번호만, 없으면 앵커 프로즈로 폴백
  const subjectTags = parseTags(s.subjectsTags) ?? [...i.shot.characters, ...i.shot.props]
  const subjects = subjectTags
    .filter((t) => t !== i.shot.location)
    .map((t) => {
      const a = byTag.get(t)
      const n = refIndex.get(t)
      const noun = a?.kind === 'prop' ? 'the prop' : a?.kind === 'loc' ? 'the location' : 'the character'
      if (n) return `${noun} from reference image ${n} (100% matches the reference)`
      return clean(a?.anchorEn) || a?.nameKo || t.replace(/^@(prop_|loc_)?/, '')
    })
  if (subjects.length) lines.push(`Subjects: ${subjects.join('; ')}.`)

  const action = clean(s.actionStateEn) || clean(i.shot.actionKo)
  if (action) lines.push(`Action: ${sentence(action)}`)
  const expr = clean(s.expressionEn)
  if (expr) lines.push(`Expression: ${sentence(expr)}`)

  const comp = clean(s.compositionEn) || 'rule of thirds, clear silhouette separation between subject and background'
  lines.push(`Composition: ${sentence(comp)}`)

  // 인원수: 태그가 없으면 대사 화자 수로 (대사 컷이 '빈 프레임'이 되지 않게)
  const speakers = new Set(i.shot.dialogue.map((d) => d.speaker).filter(Boolean)).size
  const people = i.shot.characters.length || speakers
  const counts = clean(s.countsEn) || (people ? `exactly ${people === 1 ? 'one person' : `${people} people`} in frame` : 'empty frame with the space itself as the subject')
  lines.push(sentence(counts.charAt(0).toUpperCase() + counts.slice(1)))

  if (i.bodyOnly) {
    const text = lines.filter(Boolean).join(' ')
    return { text, warnings: lintPrompt(text) }
  }
  if (i.style === 'cinematic') {
    const light = clean(s.lightingEn) || 'cinematic lighting with a named key direction and soft falloff'
    lines.push(sentence(light.charAt(0).toUpperCase() + light.slice(1)))
    const pal = clean(i.project.style.paletteEn)
    if (pal) lines.push(sentence(pal))
    lines.push('Clean plate with unmarked surfaces and blank margins.')
  } else {
    lines.push('Animated film storyboard pre-visualization, clear composition, rough and fast sketch style. Clean drawing with unmarked surfaces and blank margins.')
  }

  const text = lines.filter(Boolean).join('\n')
  return { text, warnings: lintPrompt(text) }
}

/**
 * 멀티샷 한 장 — 같은 장면의 컷 N개를 R×C 격자 한 장에 (행=열 이라 칸 비율 = 화면비). 앱이 받아서 같은 칸으로 잘라 컷별 버전으로 만든다.
 * 레퍼런스 번호는 묶음 전체에서 한 번 매긴 refs 를 모든 칸이 같이 쓴다.
 */
export function buildGridContiPrompt(i: Omit<ContiPromptInput, 'shot' | 'bodyOnly'> & { shots: Shot[]; rows: number; cols: number }): BuiltPrompt {
  const cells = i.rows * i.cols
  const lines: string[] = [sentence(clean(i.styleLine) || styleLineFor(i.project, i.style))]
  lines.push(
    `One image laid out as a ${i.rows} by ${i.cols} grid of ${cells} equal panels separated by thin plain white gutters, read left to right, top to bottom. Each panel is a separate camera shot of the same scene with the same characters, wardrobe, props and location, and each panel has the same proportions as the whole image.`,
  )
  i.shots.forEach((shot, k) => {
    const body = buildContiPrompt({ ...i, shot, bodyOnly: true }).text
    lines.push(`Panel ${k + 1}: ${body}`)
  })
  for (let k = i.shots.length; k < cells; k++) lines.push(`Panel ${k + 1}: plain white empty panel.`)
  lines.push(i.style === 'cinematic' ? 'Clean plates with unmarked surfaces; no panel numbers or captions.' : 'Rough and fast storyboard sketches; no panel numbers or captions.')
  const text = lines.join('\n')
  return { text, warnings: lintPrompt(text) }
}

/** subjectsTags 슬롯은 JSON 배열 문자열 또는 쉼표/공백 구분 태그. */
export function parseTags(raw?: string): string[] | undefined {
  if (!raw) return undefined
  const t = raw.trim()
  if (t.startsWith('[')) {
    try {
      const arr = JSON.parse(t)
      if (Array.isArray(arr)) return arr.map(String).filter(Boolean)
    } catch {
      /* fallthrough */
    }
  }
  return t.split(/[,\s]+/).filter((x) => x.startsWith('@'))
}
