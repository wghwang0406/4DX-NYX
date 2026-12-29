import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { ProjectStore, sha256 } from '@conti/core'
import { createContiMcp, TOOL_NAMES, type ContiMcp, type SpendRequest } from './index'

const SCENE = `S#1. 카페 - 낮

해수가 문을 열고 들어온다.

해수: 여기서 멈춰.
민수: (잠시) 왜?

해수가 권총을 꺼낸다.
`
const TEXT_HASH = sha256(SCENE)
const PNG_1x1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

let root: string
let bundleDir: string
let mcp: ContiMcp
let url: string
let token: string
let client: Client
const spendRequests: SpendRequest[] = []
const focus: Array<[string, string | undefined]> = []
const calls: string[] = []

type ToolResult = { content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>; isError?: boolean }
async function call(name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
  return (await client.callTool({ name, arguments: args })) as ToolResult
}
const json = (r: ToolResult) => JSON.parse(r.content[0].text!)

async function connect(tok: string): Promise<Client> {
  const c = new Client({ name: 'test', version: '0.0.0' })
  const t = new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${tok}` } } })
  await c.connect(t)
  return c
}

let theStore: ProjectStore

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'conti-mcp-'))
  bundleDir = await mkdtemp(join(tmpdir(), 'conti-bundle-'))
  await mkdir(join(bundleDir, 'skills', 'Lira'), { recursive: true })
  await writeFile(
    join(bundleDir, 'skills', 'Lira', 'SKILL.md'),
    '# Lira\n\nintro line\n\n## Character sheet\n\nThree studio photographs of the same person.\n\n## Location\n\nWide establishing.\n',
  )
  const store = await ProjectStore.create(root, { code: 'TST', title: '테스트' })
  theStore = store
  await writeFile(join(root, 'sources', 'scene.txt'), SCENE)
  await mkdir(join(root, 'img'), { recursive: true })
  await writeFile(join(root, 'img', 'a.png'), Buffer.from(PNG_1x1, 'base64'))
  await store.upsertSequence({
    seq: 'S01',
    ep: 'EP01',
    headingKo: '카페 - 낮',
    source: { sourceId: 'sources/scene.txt', lineStart: 1, lineEnd: 8, textHash: TEXT_HASH, kind: 'screenplay' },
    shots: [
      { id: 'a', no: '0010', sizeCode: 'WS', actionKo: '해수 입장', characters: ['@해수'], props: [], dialogue: [], sourceLines: [3], review: [], panels: [] },
      { id: 'b', no: '0020', sizeCode: 'CU', actionKo: '', characters: ['@해수'], props: [], dialogue: [{ speaker: '해수', text: '여기서 멈춰.', lineN: 5 }], sourceLines: [5], review: [], panels: [] },
      { id: 'c', no: '0030', sizeCode: 'MS', actionKo: '', characters: ['@민수'], props: [], dialogue: [{ speaker: '민수', text: '왜?', lineN: 6 }], sourceLines: [6], review: [], panels: [] },
    ] as never,
  })
  mcp = createContiMcp({
    store,
    bundleDir,
    projectRoot: root,
    hooks: {
      onSpendRequest: (r) => spendRequests.push(r),
      onUiFocus: (s, n) => focus.push([s, n]),
      onToolCall: (name) => calls.push(name),
    },
  })
  const started = await mcp.start()
  url = started.url
  token = started.token
  expect(started.port).toBeGreaterThan(0)
  expect(token).toMatch(/^[0-9a-f]{64}$/)
  client = await connect(token)
})

afterAll(async () => {
  await client?.close()
  await mcp?.stop()
})

describe('transport', () => {
  it('lists every tool', async () => {
    const { tools } = await client.listTools()
    const names = tools.map((t) => t.name)
    for (const n of TOOL_NAMES) expect(names).toContain(n)
    expect(names.every((n) => !n.includes('.'))).toBe(true)
  })

  it('rejects a wrong bearer token', async () => {
    await expect(connect('deadbeef')).rejects.toThrow(/unauthorized/)
  })

  it('answers GET with an SSE stream and 404 off-path', async () => {
    const get = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'text/event-stream' } })
    expect(get.status).toBe(200)
    expect(get.headers.get('content-type')).toContain('text/event-stream')
    await get.body?.cancel()
    const off = await fetch(url.replace('/mcp', '/x'), { headers: { Authorization: `Bearer ${token}` } })
    expect(off.status).toBe(404)
  })
})

describe('project / sequence', () => {
  it('project_get + project_update merge', async () => {
    expect(json(await call('project_get', { fields: ['code', 'title'] }))).toEqual({ code: 'TST', title: '테스트' })
    await call('project_update', { patch: { style: { anchorEn: 'Kodak 500T' }, world: { eraKo: '1930' } } })
    const p = json(await call('project_get'))
    expect(p.style.anchorEn).toBe('Kodak 500T')
    expect(p.world).toEqual({ eraKo: '1930', settingKo: '', toneKo: '' })
  })

  it('sequence_list / get / update', async () => {
    expect(json(await call('sequence_list'))).toEqual([{ seq: 'S01', ep: 'EP01', headingKo: '카페 - 낮', shotCount: 3, breakdown: { status: 'none' } }])
    expect(json(await call('sequence_list', { ep: 'EP02' }))).toEqual([])
    const r = await call('sequence_update', { seq: 'S01', patch: { locationMapEn: 'Door at north wall' } })
    expect(r.isError).toBeFalsy()
    const s = json(await call('sequence_get', { seq: 'S01', fields: ['locationMapEn', 'rev'] }))
    expect(s.locationMapEn).toBe('Door at north wall')
    expect(json(await call('sequence_get', { seq: 'S01' })).shots).toBeUndefined()
    const bad = await call('sequence_get', { seq: 'S99' })
    expect(bad.isError).toBe(true)
    expect(bad.content[0].text).toContain('시퀀스 없음')
  })

  it('scene_get classifies the source lines', async () => {
    const r = json(await call('scene_get', { seq: 'S01' }))
    expect(r.textHash).toBe(TEXT_HASH)
    const dialogue = r.lines.filter((l: { kind: string }) => l.kind === 'dialogue')
    expect(dialogue).toMatchObject([
      { n: 5, kind: 'dialogue', speaker: '해수', text: '여기서 멈춰.' },
      { n: 6, kind: 'dialogue', speaker: '민수', text: '왜?', paren: '잠시' },
    ])
    expect(r.lines.some((l: { n: number }) => l.n === 2)).toBe(false) // blank 제외
  })

  it('source_context: whole-screenplay clues even when only one scene was imported', async () => {
    const full = ['1. 경성 거리 - 낮', '', '‘1926년 4월 25일’ 신문 게시판 앞 인파.', '수아(19세)가 물동이를 이고 간다.', '', '2. 군산 바닷가 - 낮', '', '수아가 바다 위에 떠 있다.', '파도 소리.'].join('\n')
    await writeFile(join(root, 'sources', 'full.txt'), full)
    await theStore.upsertSequence({ seq: 'S02', ep: 'EP01', headingKo: '군산 바닷가 - 낮', source: { sourceId: 'sources/full.txt', lineStart: 6, lineEnd: 9, textHash: 'x', kind: 'screenplay' } } as never)
    const r = json(await call('source_context', { seq: 'S02', names: ['수아'] }))
    expect(r.scenes.map((x: { number: string }) => x.number)).toEqual(['1', '2'])
    expect(r.clues.map((c: { n: number; why: string }) => `${c.n}:${c.why}`)).toEqual(['1:clue', '3:clue', '4:clue', '8:name'])
    expect(r.clues[1]).toMatchObject({ scene: '1', text: expect.stringContaining('1926년') })
  })
})

describe('shots', () => {
  it('shots_list projects fields and ranges', async () => {
    const all = json(await call('shots_list', { seq: 'S01', fields: ['no', 'sizeCode'] }))
    expect(all).toEqual([
      { no: '0010', sizeCode: 'WS' },
      { no: '0020', sizeCode: 'CU' },
      { no: '0030', sizeCode: 'MS' },
    ])
    const ranged = json(await call('shots_list', { seq: 'S01', range: '0020-0030' }))
    expect(ranged.map((s: { no: string }) => s.no)).toEqual(['0020', '0030'])
    expect(ranged[0].panels).toBeUndefined()
    expect(ranged[0].dialogue[0].text).toBe('여기서 멈춰.')
  })

  it('shots_insert yields 0015 between 0010 and 0020', async () => {
    const r = json(await call('shots_insert', { seq: 'S01', after: '0010', shot: { sizeCode: 'MCU', actionKo: '문이 닫힌다' } }))
    expect(r.shotNo).toBe('0015')
    const nos = json(await call('shots_list', { seq: 'S01', fields: ['no'] })).map((s: { no: string }) => s.no)
    expect(nos).toEqual(['0010', '0015', '0020', '0030'])
    // 0010 과 0015 사이는 더 들어간다(0012) — 0015 와 0020 사이도(0017)
    expect(json(await call('shots_insert', { seq: 'S01', after: '0010', shot: {} })).shotNo).toBe('0012')
  })

  it('shots_update and shots_delete', async () => {
    await call('shots_update', { seq: 'S01', shotNo: '0015', patch: { sizeCode: 'ECU', fovDeg: 29 } })
    const [s] = json(await call('shots_list', { seq: 'S01', range: '0015-0015' }))
    expect(s).toMatchObject({ sizeCode: 'ECU', fovDeg: 29, actionKo: '문이 닫힌다' })
    await call('shots_delete', { seq: 'S01', shotNos: ['0012', '0015'] })
    const nos = json(await call('shots_list', { seq: 'S01', fields: ['no'] })).map((x: { no: string }) => x.no)
    expect(nos).toEqual(['0010', '0020', '0030'])
    const bad = await call('shots_delete', { seq: 'S01', shotNos: ['0015'] })
    expect(bad.isError).toBe(true)
  })

  it('shots_propose_breakdown rejects a stale hash, a missing dialogue line, then accepts', async () => {
    const stale = await call('shots_propose_breakdown', { seq: 'S01', sourceTextHash: 'nope', shots: [] })
    expect(stale.isError).toBe(true)
    expect(stale.content[0].text).toContain('원문이 바뀜')

    const missing = await call('shots_propose_breakdown', {
      seq: 'S01',
      sourceTextHash: TEXT_HASH,
      shots: [
        { sizeCode: 'WS', characters: ['@해수'], actionKo: '해수 입장', dialogue: [], sourceLines: [3] },
        { sizeCode: 'CU', characters: ['@해수'], actionKo: '', dialogue: [{ speaker: '해수', text: '여기서 멈춰', lineN: 5 }], sourceLines: [5] },
      ],
    })
    expect(missing.isError).toBe(true)
    const report = JSON.parse(missing.content[0].text!.split('\n')[1])
    expect(report.missingLines).toEqual([{ n: 6, speaker: '민수', text: '왜?' }])
    expect(report.errors.some((e: string) => e.includes('1줄이 어떤 샷에도 없음'))).toBe(true)

    const twoLines = await call('shots_propose_breakdown', {
      seq: 'S01',
      sourceTextHash: TEXT_HASH,
      shots: [
        {
          sizeCode: 'XX',
          characters: [],
          actionKo: '',
          dialogue: [
            { text: '여기서 멈춰.', lineN: 5 },
            { text: '왜?', lineN: 6 },
          ],
          sourceLines: [5, 6],
        },
      ],
    })
    expect(twoLines.isError).toBe(true)
    const rep2 = JSON.parse(twoLines.content[0].text!.split('\n')[1])
    expect(rep2.errors.some((e: string) => e.includes('대사가 2줄'))).toBe(true)
    expect(rep2.errors.some((e: string) => e.includes("sizeCode 'XX'"))).toBe(true)

    const good = await call('shots_propose_breakdown', {
      seq: 'S01',
      sourceTextHash: TEXT_HASH,
      shots: [
        { sizeCode: 'WS', characters: ['@해수'], actionKo: '해수 입장', dialogue: [], sourceLines: [3] },
        { sizeCode: 'CU', characters: ['@해수'], actionKo: '', dialogue: [{ speaker: '해수', text: '여기서 멈춰.' }], sourceLines: [5], tag: '대사', fovDeg: 29, durationSec: 3.2 },
        { sizeCode: 'MS', characters: ['@민수'], actionKo: '', dialogue: [{ speaker: '민수', text: '왜?', lineN: 6 }], sourceLines: [6], tag: '대사' },
        { sizeCode: 'INSERT', characters: [], props: ['@prop_권총'], actionKo: '권총을 꺼낸다', dialogue: [], sourceLines: [8] },
      ],
    })
    expect(good.isError).toBeFalsy()
    const res = json(good)
    expect(res).toMatchObject({ ok: true, shotCount: 4 })
    expect(res.warnings).toContain('기존 샷 3개를 교체함')
    const shots = json(await call('shots_list', { seq: 'S01' }))
    expect(shots.map((s: { no: string }) => s.no)).toEqual(['0010', '0020', '0030', '0040'])
    expect(shots[1].dialogue[0].lineN).toBe(5) // 텍스트 매칭으로 채움
    expect(shots[1]).toMatchObject({ fovDeg: 29, durationSec: 3.2 }) // 스킬이 보내는 값이 버려지지 않는다
    expect(json(await call('sequence_get', { seq: 'S01', fields: ['breakdown'] })).breakdown.status).toBe('draft')
  })
})

describe('assets', () => {
  it('upserts, lists, gets and regenerates Character.md', async () => {
    const r = json(
      await call('assets_upsert', {
        ep: 'EP01',
        asset: { tag: '@해수', kind: 'char', subkind: 'human', nameKo: '해수', descriptionKo: '검은 단발', anchorEn: '28yo lean female detective. 100% matches the reference.', voiceEn: '"low and even"' },
      }),
    )
    expect(r.created).toBe(true)
    await call('assets_upsert', { ep: 'EP01', asset: { tag: '@loc_카페', kind: 'loc', state: 'day', nameKo: '카페', descriptionKo: '좁은 카페' } })
    // 같은 tag 로 다시 → 교체
    const again = json(await call('assets_upsert', { ep: 'EP01', asset: { tag: '@해수', kind: 'char', nameKo: '해수', descriptionKo: '검은 단발, 야상' } }))
    expect(again).toMatchObject({ created: false, id: r.id })
    const list = json(await call('assets_list', { ep: 'EP01' }))
    expect(list.map((a: { tag: string }) => a.tag)).toEqual(['@해수', '@loc_카페'])
    expect(list[0].voiceEn).toBeUndefined() // 기본 응답에서 뺀다
    expect(json(await call('assets_list', { ep: 'EP01', kind: 'loc' }))).toHaveLength(1)
    const got = json(await call('assets_get', { ep: 'EP01', idOrTag: '해수' }))
    expect(got).toMatchObject({ id: r.id, descriptionKo: '검은 단발, 야상', anchorEn: '28yo lean female detective. 100% matches the reference.' })
    const md = await readFile(join(root, 'EP01', 'character', 'Character.md'), 'utf8')
    expect(md).toContain('# 에셋 사전 — EP01')
    expect(md).toContain('### @해수\n- kind: human / state: base\n- 설명: 검은 단발, 야상\n- 앵커: 28yo')
    expect(md).toContain('## 배경\n\n### @loc_카페\n- state: day')
    expect(JSON.parse(await readFile(join(root, '.conti', 'episodes', 'EP01', 'assets.json'), 'utf8')).assets).toHaveLength(2)
  })

  it('one writer per field: English given → its Korean pair is dropped (the app translates); Korean only → kept (the app writes English)', async () => {
    const { koState, KO_PAIRS } = await import('@conti/domain')
    await call('assets_upsert', { ep: 'EP02', asset: { tag: '@민', kind: 'char', nameKo: '민', descriptionKo: '짧은 흑발', anchorEn: '30yo man, short black hair.', voiceEn: '"Low voice."', voiceKo: '"낮은 목소리."' } })
    let a = json(await call('assets_get', { ep: 'EP02', idOrTag: '@민' }))
    const st = (x: typeof a) => Object.fromEntries(KO_PAIRS.map((p) => [p.en, koState(x, p)]))
    expect(a.descriptionKo).toBe('') // 영문과 함께 준 한글은 버려짐
    expect(a.voiceKo).toBeUndefined()
    expect(st(a)).toMatchObject({ anchorEn: 'enNewer', voiceEn: 'enNewer', masterProfileEn: 'empty' })
    // 한글만 준 칸 → 그대로, 앱이 영문을 쓸 차례
    await call('assets_upsert', { ep: 'EP02', asset: { tag: '@민', kind: 'char', nameKo: '민', masterProfileKo: '민 역의 연기. 말수가 적다.' } })
    a = json(await call('assets_get', { ep: 'EP02', idOrTag: '@민' }))
    expect(st(a)).toMatchObject({ masterProfileEn: 'koNewer' })
  })

  it('review_ask leaves questions the app can resolve: OK / option applies at once / free text for the AI', async () => {
    await call('assets_upsert', { ep: 'EP04', asset: { tag: '@여인', kind: 'char', nameKo: '여인', anchorEn: '21yo woman, long black hair.', usedIn: ['S01'] } })
    const r = json(
      await call('review_ask', {
        ep: 'EP04',
        seq: 'S01',
        items: [
          { tag: '@여인', question: '여인은 누구인가요?', current: '이름 없는 21세 여인', options: [{ label: '해수', apply: { assets: [{ tag: '@여인', patch: { nameKo: '해수', anchorEn: '28yo lean Korean woman.' } }] } }] },
          { tag: '@의현', question: '의현의 붕대를 넣을까요?', current: '넣지 않음' },
          { question: '그림 스타일?', current: '미정', options: [{ label: '애니', apply: { project: { look: { mode: 'look', style: 'anime' } } } }] },
        ],
      }),
    )
    expect(r.ids).toHaveLength(3)
    // 같은 질문을 다시 남기면 바꿔 쓴다
    await call('review_ask', { ep: 'EP04', seq: 'S01', items: [{ tag: '@의현', question: '의현의 붕대를 넣을까요?', current: '오른팔에 붕대' }] })
    expect((await theStore.listReview()).filter((x) => x.ep === 'EP04')).toHaveLength(3)
    const [q1, q2, q3] = r.ids as string[]
    await theStore.resolveReview(q1, { option: 0 })
    const a = (await theStore.listAssets('EP04')).assets.find((x) => x.tag === '@여인')!
    expect(a).toMatchObject({ nameKo: '해수', anchorEn: '28yo lean Korean woman.' })
    expect((await theStore.assetHistory('EP04', a.id))[0].by).toBe('user')
    await theStore.resolveReview(q2, { ok: true })
    await theStore.resolveReview(q3, { option: 0 })
    expect(theStore.getProject().look).toMatchObject({ mode: 'look', style: 'anime' })
    const list = json(await call('review_list', { status: 'resolved' })) as Array<{ status: string; answer: string }>
    expect(list.filter((x) => ['해수', '오른팔에 붕대', '애니'].includes(x.answer)).map((x) => x.status).sort()).toEqual(['applied', 'applied', 'ok'])
  })

  it('usedIn merges: extracting S41 after S01 keeps the S01 mark', async () => {
    await call('assets_upsert', { ep: 'EP03', asset: { tag: '@해수', kind: 'char', nameKo: '해수', anchorEn: '28yo woman.', usedIn: ['S41'] } })
    await call('assets_upsert', { ep: 'EP03', asset: { tag: '@해수', kind: 'char', nameKo: '해수', usedIn: ['S01', 'S41'] } })
    await call('assets_upsert', { ep: 'EP03', asset: { tag: '@해수', kind: 'char', nameKo: '해수', usedIn: ['S42'] } })
    expect(json(await call('assets_get', { ep: 'EP03', idOrTag: '@해수' })).usedIn).toEqual(['S01', 'S41', 'S42'])
  })
})

describe('spec / image / ui', () => {
  it('loadSpec honours the {sha256, sections} shape that tools/build-spec-index.mts writes, and falls back when stale', async () => {
    const { loadSpec } = await import('./specs')
    const { sha256: hash } = await import('@conti/core')
    const skill = await readFile(join(bundleDir, 'skills', 'Lira', 'SKILL.md'), 'utf8')
    const idxPath = join(bundleDir, 'specs', 'index.json')
    await mkdir(join(bundleDir, 'specs'), { recursive: true })
    const custom = [{ id: 'from-index', title: 'From index', start: 1, end: 2, chars: 10 }]
    await writeFile(idxPath, JSON.stringify({ lira: { file: 'skills/Lira/SKILL.md', sha256: hash(skill), lines: 9, sections: custom } }))
    expect((await loadSpec(bundleDir, 'lira'))!.sections.map((s) => s.id)).toEqual(['from-index'])
    await writeFile(idxPath, JSON.stringify({ lira: { sha256: 'stale', sections: custom } }))
    expect((await loadSpec(bundleDir, 'lira'))!.sections.map((s) => s.id)).toEqual(['lira', 'character-sheet', 'location'])
    await writeFile(idxPath, JSON.stringify({ lira: custom })) // 배열 형태도 그대로 받는다
    expect((await loadSpec(bundleDir, 'lira'))!.sections.map((s) => s.id)).toEqual(['from-index'])
    await rm(idxPath)
  })

  it('spec_toc + spec_get read sections from a tiny SKILL.md', async () => {
    const toc = json(await call('spec_toc', { spec: 'lira' }))
    expect(toc.sections.map((s: { id: string }) => s.id)).toEqual(['lira', 'character-sheet', 'location'])
    const r = await call('spec_get', { spec: 'lira', sections: ['lira#character-sheet', 'nope'] })
    expect(r.isError).toBeFalsy()
    const meta = json(r)
    expect(meta.found).toEqual([{ id: 'character-sheet', title: 'Character sheet', chars: expect.any(Number) }])
    expect(meta.missing).toEqual(['nope'])
    expect(r.content[1].text).toBe('## Character sheet\n\nThree studio photographs of the same person.\n')
    expect(meta.totalChars).toBe(r.content[1].text!.length)
    const none = json(await call('spec_toc', { spec: 'acting' }))
    expect(none.sections).toEqual([])
    expect(none.note).toContain('원문')
  })

  it('image_view returns an image block and refuses escapes', async () => {
    const r = await call('image_view', { path: 'img/a.png', max: 256 })
    expect(r.isError).toBeFalsy()
    expect(r.content[0].text).toContain('1x1')
    expect(r.content[1]).toMatchObject({ type: 'image', mimeType: 'image/png' })
    expect(Buffer.from(r.content[1].data!, 'base64').subarray(1, 4).toString()).toBe('PNG')
    const esc = await call('image_view', { path: '../etc/passwd.png' })
    expect(esc.isError).toBe(true)
    expect(esc.content[0].text).toContain('프로젝트 밖')
  })

  it('ui_focus calls the hook', async () => {
    await call('ui_focus', { seq: 'S01', shotNo: '0020' })
    expect(focus).toContainEqual(['S01', '0020'])
  })
})

describe('paid stubs + jobs', () => {
  it('conti_generate creates an awaiting request and jobs_wait returns after resolveSpendRequest', async () => {
    const r = await call('conti_generate', { seq: 'S01', shots: 'all', style: 'sketch' })
    expect(r.isError).toBeFalsy()
    const { requestId, count, status } = json(r)
    expect(count).toBe(4)
    expect(status).toBe('awaiting_approval')
    expect(r.content[1].text).toContain('승인 대기')
    expect(spendRequests.at(-1)).toMatchObject({ requestId, kind: 'conti_generate', count: 4 })
    expect(json(await call('jobs_status', { requestId })).status).toBe('awaiting_approval')

    const t0 = Date.now()
    const waiting = call('jobs_wait', { requestId, timeoutSec: 10 })
    setTimeout(() => mcp.resolveSpendRequest(requestId, 'approved'), 700)
    const w = json(await waiting)
    expect(w).toMatchObject({ requestId, status: 'approved', timedOut: false })
    expect(Date.now() - t0).toBeGreaterThanOrEqual(650)
    expect(Date.now() - t0).toBeLessThan(5000)
  })

  it('jobs_wait times out without a decision', async () => {
    const { requestId } = json(await call('conti_generate', { seq: 'S01', shots: ['0010'], style: 'sketch' }))
    const w = json(await call('jobs_wait', { requestId, timeoutSec: 1 }))
    expect(w).toMatchObject({ status: 'awaiting_approval', timedOut: true })
    // 편집·다시 그리기는 현재 콘티 이미지가 있어야 한다
    const noImg = await call('image_edit', { seq: 'S01', shotNo: '0010', instructionEn: 'remove the lamp' })
    expect(noImg.isError).toBe(true)
    expect(noImg.content[0].text).toMatch(/아직 없습니다/)
    expect((await call('panel_restyle', { seq: 'S01', shotNos: ['0010', '0020'] })).isError).toBe(true)
    // 최종 이미지는 콘티가 없어도 요청할 수 있다 (샷 설계로 바로 그림) — 없는 샷만 거절
    expect(json(await call('image_generate', { seq: 'S01', shots: ['0010'] })).count).toBe(1)
    expect((await call('image_generate', { seq: 'S01', shots: ['9990'] })).isError).toBe(true)
    // 에셋 장수 = 종류별 뷰 수 (char 4 / loc 4 / prop 3), views 를 주면 그 수
    expect(json(await call('assets_generate', { ep: 'EP01', ids: ['@해수'], views: ['sheet', 'front', 'back', 'face'] })).count).toBe(4)
    expect(json(await call('assets_generate', { ep: 'EP01', ids: ['@해수'] })).count).toBe(4)
    expect(json(await call('assets_generate', { ep: 'EP01', ids: ['@해수'], views: ['face'] })).count).toBe(1)
    const bad = await call('conti_generate', { seq: 'S01', shots: ['0999'], style: 'sketch' })
    expect(bad.isError).toBe(true)
    expect((await call('jobs_status', { requestId: 'nope' })).isError).toBe(true)
  })

  it('panels_annotate appends / replaces / validates; panels_update removes and captions', async () => {
    const a = json(await call('panels_annotate', { seq: 'S01', shotNo: '0010', annotations: [{ type: 'pan', points: [[0.1, 0.8], [0.8, 0.8]], label: 'PAN →' }] }))
    expect(a).toMatchObject({ ok: true, count: 1 })
    const b = json(await call('panels_annotate', { seq: 'S01', shotNo: '0010', annotations: [{ type: 'frame', points: [[0.2, 0.2], [0.6, 0.7]] }] }))
    expect(b.count).toBe(2)
    expect((await call('panels_annotate', { seq: 'S01', shotNo: '0010', annotations: [{ type: 'zoom', points: [[0.2, 0.2]] }] })).isError).toBe(true)
    expect((await call('panels_annotate', { seq: 'S01', shotNo: '0010', annotations: [{ type: 'move', points: [[1.5, 0]] }] })).isError).toBe(true)
    expect((await call('panels_annotate', { seq: 'S01', shotNo: '0010', panelIndex: 3, annotations: [{ type: 'note', points: [[0.5, 0.5]] }] })).isError).toBe(true)
    const u = json(await call('panels_update', { seq: 'S01', shotNo: '0010', removeIds: [a.ids[0]], captionKo: '트럭 진입' }))
    expect(u).toMatchObject({ annotations: 1, captionKo: '트럭 진입' })
    const r = json(await call('panels_annotate', { seq: 'S01', shotNo: '0010', replace: true, annotations: [{ type: 'note', points: [[0.5, 0.5]], label: '안개' }] }))
    expect(r.count).toBe(1)
    const sh = json(await call('shots_list', { seq: 'S01', fields: ['no', 'panels', 'stages'] })).find((x: { no: string }) => x.no === '0010')
    expect(sh.panels[0].annotations.map((x: { label?: string }) => x.label)).toEqual(['안개'])
    expect(sh.panels[0].captionKo).toBe('트럭 진입')
    expect(sh.stages.conti.status).not.toBe('stale') // 주석은 재생성 대상이 아니다
  })

  it('reports every call to onToolCall', () => {
    expect(calls).toContain('shots_list')
    expect(calls).toContain('jobs_wait')
  })
})
