import { readFile } from 'node:fs/promises'
import type { Sequence } from '@conti/domain'
import { absPath, readText } from '@conti/core'
import { classifyLines, extractPdfLines, splitScenes, textToLines, type ClassifiedLine, type SourceLine } from '@conti/screenplay'
import { ToolError } from './util'

export interface SceneLine {
  n: number
  kind: ClassifiedLine['kind']
  speaker?: string
  text: string
  paren?: string
}

async function loadAllLines(projectRoot: string, sourceId: string): Promise<SourceLine[]> {
  const abs = absPath(projectRoot, sourceId)
  return sourceId.toLowerCase().endsWith('.pdf') ? extractPdfLines(new Uint8Array(await readFile(abs))) : textToLines(await readText(abs))
}

/** 시대·때·나이 단서 — 연도·날짜·나이·시대어 (한국어 대본 기준) */
const CLUE = /(1[5-9]\d\d|20\d\d)\s*년|\d{2,4}\s*년대|\d{1,3}\s*(세|살)|열\s*(아홉|여덟|일곱|여섯|다섯)|스무\s*살|조선|일제|경성|총독|순사|해방|광복|전쟁|임금|왕(?:이|은|의|께)|순종|고종|대한제국|현대|근미래|미래|과거|회상/

/**
 * 원작 전체 맥락 — 씬 하나만 가져왔어도 시대·나이·인물 정보를 원작 전체에서 찾게 한다.
 * scenes = 원작의 모든 씬 헤딩, clues = 단서 줄(연도·나이·시대어·찾는 이름) — 줄 번호·씬 번호와 함께, 최대 max 줄.
 */
export async function loadSourceContext(projectRoot: string, seq: Sequence, names: string[] = [], max = 80) {
  const src = seq.source
  if (!src.sourceId) throw new ToolError(`시퀀스 ${seq.seq} 에 원문(source)이 없습니다`)
  const lines = await loadAllLines(projectRoot, src.sourceId)
  const scenes = splitScenes(lines)
  const sceneOf = (n: number) => scenes.find((sc) => n >= sc.lineStart && n <= sc.lineEnd)
  const nameRe = names.filter(Boolean).length ? new RegExp(names.filter(Boolean).map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')) : null
  const clues: Array<{ n: number; scene: string | null; why: 'clue' | 'name'; text: string }> = []
  for (const l of lines) {
    const t = l.text.trim()
    if (!t) continue
    const clue = CLUE.test(t)
    const name = !clue && nameRe?.test(t)
    if (!clue && !name) continue
    clues.push({ n: l.n, scene: sceneOf(l.n)?.number ?? null, why: clue ? 'clue' : 'name', text: t.slice(0, 160) })
  }
  // 단서 줄을 먼저, 이름 줄은 남는 자리에
  const picked = [...clues.filter((c) => c.why === 'clue'), ...clues.filter((c) => c.why === 'name')].slice(0, max).sort((a, b) => a.n - b.n)
  return {
    source: src.sourceId,
    thisScene: { lineStart: src.lineStart, lineEnd: src.lineEnd },
    scenes: scenes.map((sc) => ({ number: sc.number, title: sc.title, timeOfDay: sc.timeOfDay, lineStart: sc.lineStart })),
    clues: picked,
    truncated: clues.length > picked.length,
  }
}

/** sequence.source 가 가리키는 원문 구간을 다시 추출해 줄 단위로 분류한다 (blank 제외). */
export async function loadSceneLines(projectRoot: string, seq: Sequence): Promise<SceneLine[]> {
  const src = seq.source
  if (!src.sourceId) throw new ToolError(`시퀀스 ${seq.seq} 에 원문(source)이 없습니다`)
  const abs = absPath(projectRoot, src.sourceId)
  const lines = src.sourceId.toLowerCase().endsWith('.pdf')
    ? await extractPdfLines(new Uint8Array(await readFile(abs)))
    : textToLines(await readText(abs))
  const start = src.lineStart ?? 1
  const end = src.lineEnd ?? Number.MAX_SAFE_INTEGER
  const slice = lines.filter((l) => l.n >= start && l.n <= end)
  return classifyLines(slice)
    .filter((l) => l.kind !== 'blank')
    .map((l) => ({ n: l.n, lineN: l.n, kind: l.kind, speaker: l.speaker, text: l.text.trim(), paren: l.paren }))
}

/** 대사 비교용 정규화: 공백·따옴표·문장부호 제거. */
export function normalizeDialogue(s: string): string {
  return s.replace(/[\s"“”'‘’.,!?…·~\-—–()（）]/g, '').toLowerCase()
}
