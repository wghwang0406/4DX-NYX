import { describe, expect, it } from 'vitest'
import { safeName, shotFileName, parseShotFileName, assetFileName } from './naming'
import { insertShotNo, nextShotNo, childShotNos, renumber } from './shotno'
import { Sequence, Project, SeqId } from './schemas'

describe('naming', () => {
  it('normalizes NFC and strips illegal chars', () => {
    const nfd = '해수'.normalize('NFD')
    expect(safeName(nfd)).toBe('해수')
    expect(safeName('a<b>:c"d/e\\f|g?h*i')).toBe('abcdefghi')
    expect(safeName('trailing. ')).toBe('trailing')
    expect(safeName('CON')).toBe('_CON')
    expect(safeName('   ')).toBe('untitled')
  })
  it('round-trips shot file names', () => {
    expect(shotFileName({ seq: 'S41', shot: '0010', v: 1, ext: 'png' })).toBe('S41_0010_v1.png')
    expect(shotFileName({ seq: 'S41', shot: '0020', key: 2, v: 3, ext: 'png' })).toBe('S41_0020-2_v3.png')
    expect(parseShotFileName('S41_0020-2_v3.PNG')).toEqual({ seq: 'S41', shot: '0020', key: 2, v: 3, ext: 'png' })
    expect(parseShotFileName('0010_v1.png')).toBeNull()
    // 하위 씬 (대본 4.2 → S04_02, 41-1 → S41_1) 도 씬 ID·파일명이 된다
    expect(parseShotFileName('S04_02_0010_v1.png')).toEqual({ seq: 'S04_02', shot: '0010', key: undefined, v: 1, ext: 'png' })
    expect(parseShotFileName('S41_1_0020-2_v3.png')).toMatchObject({ seq: 'S41_1', shot: '0020', key: 2 })
    expect(['S03', 'S41', 'S04_02', 'S41_1'].map((x) => SeqId.safeParse(x).success)).toEqual([true, true, true, true])
    expect(['S3', 'S1.1', 'S04-02', 's03', ''].map((x) => SeqId.safeParse(x).success)).toEqual([false, false, false, false, false])
  })
  it('asset names', () => {
    expect(assetFileName('char', '해수', 'sheet', 1)).toBe('해수_Character_sheet_v1.png')
    expect(assetFileName('loc', '카페', 'wide', 2)).toBe('카페_Location_wide_v2.png')
  })
})

describe('shot numbers', () => {
  it('next / insert / children / renumber', () => {
    expect(nextShotNo(['0010', '0020'])).toBe('0030')
    expect(nextShotNo([])).toBe('0010')
    expect(insertShotNo(['0010', '0020', '0030'], '0020')).toBe('0025')
    expect(insertShotNo(['0010', '0020', '0030'], '0030')).toBe('0040')
    expect(insertShotNo(['0010', '0011'], '0010')).toBeNull()
    expect(insertShotNo(['0010', '0015', '0020'], '0010')).toBe('0012')
    expect(childShotNos('0010', 3)).toEqual(['0011', '0012', '0013'])
    expect(childShotNos('0010', 10)).toBeNull()
    expect(renumber(['0010', '0025', '0030'])).toEqual({ '0010': '0010', '0025': '0020', '0030': '0030' })
  })
})

describe('schemas', () => {
  it('fills defaults', () => {
    const s = Sequence.parse({ seq: 'S41', ep: 'EP01', shots: [{ id: 'a', no: '0010' }] })
    expect(s.shots[0].stages.conti.status).toBe('none')
    expect(s.breakdown.status).toBe('none')
    const p = Project.parse({ id: 'x', code: 'GRB', title: '고래별', createdAt: 1, updatedAt: 1 })
    expect(p.defaults.contiStyle).toBe('sketch')
    expect(() => Project.parse({ ...p, code: 'bad code' })).toThrow()
  })
})

describe('asset Korean/English pairs (koState)', () => {
  it('tells which side is newer', async () => {
    const { KO_PAIRS, koState, withKoSync } = await import('./assetKo')
    const anchor = KO_PAIRS[0]
    const voice = KO_PAIRS.find((p) => p.en === 'voiceEn')!
    const a = { anchorEn: 'neat hair', descriptionKo: '단정한 머리', voiceEn: '"Low voice."', koSync: undefined as undefined | Record<string, { en: string; ko: string }> }
    expect(koState(a, anchor)).toBe('unknown') // 예전 에셋: 둘 다 있는데 기록 없음
    expect(koState(a, voice)).toBe('enNewer') // 한글 없음 → 옮기면 된다
    expect(koState({ ...a, voiceEn: '' }, voice)).toBe('empty')
    expect(koState({ ...a, anchorEn: '' }, anchor)).toBe('koNewer') // 한글만 있음 → 영문을 쓴다
    a.koSync = withKoSync(a, 'anchorEn', { en: 'neat hair', ko: '단정한 머리' })
    expect(koState(a, anchor)).toBe('synced')
    expect(koState({ ...a, anchorEn: 'messy hair' }, anchor)).toBe('enNewer')
    expect(koState({ ...a, descriptionKo: '흐트러진 머리' }, anchor)).toBe('koNewer')
    expect(koState({ ...a, anchorEn: 'neat  hair ' }, anchor)).toBe('synced') // 공백 차이는 무시
    // 예전 비교 기록(diffKo)이 남아 있으면 unknown 으로 보고 다시 합쳐 맞춘다
    const d = { ...a, koSync: { anchorEn: { en: 'neat hair', ko: '단정한 머리', diffKo: ['영문엔 붕대가 없음'] } } }
    expect(koState(d, anchor)).toBe('unknown')
  })
})

describe('asset scenes (assetSeqs)', () => {
  it('joins usedIn with the tags shots reference', async () => {
    const { assetSeqs } = await import('./assetSeqs')
    const shot = (o: { characters?: string[]; location?: string; props?: string[] }) => ({ characters: [], props: [], ...o })
    const seqs = [
      { seq: 'S01', ep: 'EP01', shots: [] },
      { seq: 'S41', ep: 'EP01', shots: [shot({ characters: ['@해수'], location: '@loc_산길', props: ['@prop_권총'] })] },
      { seq: 'S42', ep: 'EP01', shots: [shot({ characters: ['@의현'] })] },
    ]
    expect(assetSeqs({ tag: '@여인', usedIn: ['S01'] }, seqs)).toEqual(['S01']) // 추출 기록만
    expect(assetSeqs({ tag: '@해수', usedIn: [] }, seqs)).toEqual(['S41']) // 샷 태그만
    expect(assetSeqs({ tag: '@loc_산길', usedIn: ['S01'] }, seqs)).toEqual(['S01', 'S41']) // 둘 다 → 겹치는 에셋
    expect(assetSeqs({ tag: '@prop_권총', usedIn: [] }, seqs)).toEqual(['S41'])
    expect(assetSeqs({ tag: '@없음', usedIn: [] }, seqs)).toEqual([]) // 씬 미지정
  })
})

describe('asset variants (nextVariant)', () => {
  it('picks the next free letter', async () => {
    const { nextVariant } = await import('./assetSeqs')
    expect(nextVariant('@prop_경찰차', '경찰차', ['@prop_경찰차'])).toEqual({ tag: '@prop_경찰차_B', nameKo: '경찰차 B' })
    expect(nextVariant('@prop_경찰차', '경찰차', ['@prop_경찰차', '@prop_경찰차_B'])).toEqual({ tag: '@prop_경찰차_C', nameKo: '경찰차 C' })
    expect(nextVariant('@prop_경찰차_B', '경찰차 B', ['@prop_경찰차', '@prop_경찰차_B'])).toEqual({ tag: '@prop_경찰차_C', nameKo: '경찰차 C' })
  })
})

describe('video units', () => {
  it('cuts and groups become units; model follows the GenVideo rules', async () => {
    const { videoUnits, videoParams } = await import('./video')
    const v = (file: string) => ({ id: file, n: 1, stage: 'conti' as const, file, source: 'generated' as const, createdAt: 1 })
    const shot = (id: string, extra: object = {}) => ({
      id,
      no: id,
      durationSec: 2,
      actionKo: '',
      dialogue: [],
      panels: [{ id: 'p' + id, index: 0, annotations: [], versions: { conti: [v(`${id}.png`)], image: [] } }],
      stages: { conti: { status: 'review' as const }, image: { status: 'none' as const }, video: { status: 'none' as const } },
      ...extra,
    })
    const seq = { shots: [shot('0010'), shot('0020'), shot('0030'), shot('0040'), shot('0050')], groups: [{ id: 'g', shotIds: ['0020', '0030', '0040'], image: 'each' as const, video: 'multishot' as const }] }
    const u = videoUnits(seq as never, '16:9')
    expect(u.map((x) => `${x.id}:${x.format}:${x.model}`)).toEqual(['0010:single:kling3_0', '0020:multishot:seedance_2_0', '0050:single:kling3_0'])
    expect(u[1].keyframes).toEqual(['0020.png', '0030.png', '0040.png'])
    expect(u[1].durationSec).toBe(6)
    expect(u[1].autoReason).toMatch(/키프레임 3장/)
    // 21:9 는 Kling 이 없다 → Seedance
    expect(videoUnits(seq as never, '21:9')[0].model).toBe('seedance_2_0')
    // 직접 고른 Kling + 레퍼런스 → 경고
    const k = videoUnits({ ...seq, shots: [shot('0010', { videoPlan: { model: 'kling3_0', refs: ['a.png'] } })], groups: [] } as never, '16:9')[0]
    expect(k.warnings.join()).toMatch(/레퍼런스/)
    expect(videoParams(k, '16:9')).toMatchObject({ duration: '3', mode: 'std' })
    // 묶음 영상이 "컷으로" 면 컷마다
    expect(videoUnits({ ...seq, groups: [{ ...seq.groups[0], video: 'cuts' }] } as never, '16:9')).toHaveLength(5)
    // 그림 한 장으로 멀티샷 — 묶지 않은 컷에서만, 길이를 똑같이 나눈다
    const { unitBeats, autoFlowKo, costParams } = await import('./video')
    const solo = videoUnits({ ...seq, shots: seq.shots.map((x) => (x.id === '0010' ? { ...x, videoPlan: { innerCuts: 3, durationSec: 6 } } : x)) } as never, '16:9')[0]
    expect(solo.format).toBe('multishot')
    expect(solo.keyframes).toEqual(['0010.png'])
    expect(unitBeats(solo).map((b) => [b.from, b.to, b.inner])).toEqual([[0, 2, 0], [2, 4, 1], [4, 6, 2]])
    expect(autoFlowKo(solo)[0]).toMatch(/그림 한 장\(0010\)/)
    expect(autoFlowKo(solo)[2]).toMatch(/B컷/)
    // 길이를 안 정했으면 컷마다 2.5초쯤
    const soloAuto = videoUnits({ ...seq, shots: seq.shots.map((x) => (x.id === '0010' ? { ...x, videoPlan: { innerCuts: 3 } } : x)) } as never, '16:9')[0]
    expect(soloAuto.durationSec).toBe(8)
    // 묶음 안의 컷엔 적용 안 됨
    const grouped = videoUnits({ ...seq, shots: seq.shots.map((x) => (x.id === '0020' ? { ...x, videoPlan: { innerCuts: 3 } } : x)) } as never, '16:9')[1]
    expect(unitBeats(grouped)).toHaveLength(3)
    expect(unitBeats(grouped).every((b) => b.inner === undefined)).toBe(true)
    // 견적은 omni_reference 를 뺀다
    expect(costParams({ mode: 'omni_reference', duration: '5' })).toEqual({ duration: '5' })
    expect(costParams({ mode: 'std' })).toEqual({ mode: 'std' })
    // 스토리보드에서 보낸 보드만 있는 컷 → 보드 그림이 시작 프레임
    const { sentUnits } = await import('./video')
    const sentSeq = { ...seq, shots: seq.shots.map((x) => (x.id === '0050' ? { ...x, toVideo: true } : x)) }
    expect(sentUnits(sentSeq as never, videoUnits(sentSeq as never, '16:9')).map((x) => x.keyframes)).toEqual([['0050.png']])
  })
})

