import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ProjectStore } from '@conti/core'
import { ASSET_VIEWS, assetJobCount, viewsForShotSize, type Asset } from '@conti/domain'
import { ModelTable } from './models'
import { RealHiggsfieldCli, classifyExit, paramsToArgv, parseCreateOutput, parseJsonOut, remoteState } from './cli'
import { imageDims } from './download'
import { lintPrompt } from './prompts/lint'
import { buildContiPrompt, parseTags } from './prompts/conti'
import { charSheetPrompt, locViewPrompt, propPrompt } from './prompts/assets'
import { surgicalEditPrompt, restylePrompt } from './prompts/edit'
import { pickShotRefs } from './refs'
import { CODEX_IMAGE_MODEL, engineFor, expandNeighbors, planRequest } from './plan'
import { RealCodexImage, codexImageInstruction, classifyCodexError, type CodexImageRunner } from './codex-image'
import { analyzeConti, driftCheck, type RunAi } from './conti2img'
import { JobCapError, JobService, type JobEvent } from './jobs'

const here = dirname(fileURLToPath(import.meta.url))
const BUNDLE = join(here, '..', '..', '..', 'agent-bundle')
const FAKE = join(here, '..', 'test', 'fake-higgsfield.mjs')
const FAKE_CODEX = join(here, '..', 'test', 'fake-codex.mjs')
// 1x1 PNG + 64 바이트 패딩(다운로더 최소 크기)
const PNG = Buffer.concat([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'), Buffer.alloc(64)])
// MP4 머리(ftyp 상자) + 패딩 — 다운로더는 형식만 본다
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom', 'ascii'), Buffer.alloc(80)])

let models: ModelTable
let http: Server
let httpUrl: string
let served = 0

beforeAll(async () => {
  models = await ModelTable.load(BUNDLE)
  await chmod(FAKE, 0o755)
  http = createServer((req, res) => {
    served++
    if (req.url?.startsWith('/result/') && req.url.endsWith('.mp4')) {
      res.writeHead(200, { 'content-type': 'video/mp4' })
      res.end(MP4)
    } else if (req.url?.startsWith('/result/')) {
      res.writeHead(200, { 'content-type': 'image/png' })
      res.end(PNG)
    } else {
      res.writeHead(404)
      res.end()
    }
  })
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r))
  httpUrl = `http://127.0.0.1:${(http.address() as AddressInfo).port}`
})
afterAll(async () => {
  await new Promise<void>((r) => http.close(() => r()))
})

function fakeCli(fakeDir: string, extra: Record<string, string> = {}) {
  return new RealHiggsfieldCli({ bin: process.execPath, env: { ...process.env, FAKE_HF_DIR: fakeDir, FAKE_HF_URL: httpUrl, ...extra }, timeoutMs: 20_000 }) as RealHiggsfieldCli & { bin: string }
}

// execPath 로 node 를 띄우고 스크립트를 첫 인자로 — RealHiggsfieldCli 는 bin 하나만 받으므로 래퍼 스크립트를 만든다
async function fakeBin(dir: string): Promise<string> {
  const sh = join(dir, 'higgsfield')
  await writeFile(sh, `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`)
  await chmod(sh, 0o755)
  return sh
}

async function makeProject(name: string) {
  const root = await mkdtemp(join(tmpdir(), `conti-gen-${name}-`))
  const store = await ProjectStore.create(root, { code: 'GEN', title: '생성 테스트' })
  await store.updateProject({ style: { anchorEn: 'clean 3D CG animated film look', contiSketchEn: '', contiCinematicEn: '', paletteEn: 'muted teal and amber, 60/30/10' } })
  await store.upsertSequence({
    seq: 'S41',
    ep: 'EP01',
    headingKo: '군산 외곽 도로 - 새벽',
    breakdown: { status: 'accepted' },
    shots: [
      { id: 'a', no: '0010', sizeCode: 'EWS', actionKo: '새벽 도로', characters: [], location: '@loc_도로_dawn', props: [], dialogue: [] },
      { id: 'b', no: '0020', sizeCode: 'WS', actionKo: '트럭이 멈춘다', characters: ['@해수'], location: '@loc_도로_dawn', props: ['@prop_권총'], dialogue: [] },
      { id: 'c', no: '0030', sizeCode: 'CU', actionKo: '', characters: ['@해수'], location: '@loc_도로_dawn', props: [], dialogue: [{ speaker: '해수', text: '여기서 멈춰.' }], promptSlots: { shotSizeEn: 'close-up', angleEn: 'eye level', actionStateEn: 'already turned toward the truck, mouth mid-sentence', expressionEn: 'jaw set, eyes narrowed with a slow blink', compositionEn: 'rule of thirds, subject on the right third facing screen left', countsEn: 'exactly one person in frame' } },
      { id: 'd', no: '0040', sizeCode: 'MS', actionKo: '주변을 살핀다', characters: ['@해수'], location: '@loc_도로_dawn', props: [], dialogue: [] },
    ] as never,
  })
  const ep = 'EP01'
  const mk = (a: Partial<Asset> & { id: string; tag: string; kind: Asset['kind']; nameKo: string }): Asset => ({ state: 'base', descriptionKo: '', anchorEn: '', views: {}, usedIn: [], ...a }) as Asset
  await store.upsertAsset(ep, mk({ id: 'c1', tag: '@해수', kind: 'char', subkind: 'human', nameKo: '해수', anchorEn: '28yo lean female detective, shoulder-length black hair tied back, worn navy field jacket. 100% matches the reference.' }))
  await store.upsertAsset(ep, mk({ id: 'l1', tag: '@loc_도로_dawn', kind: 'loc', state: 'dawn', nameKo: '도로', anchorEn: 'two-lane coastal road at dawn, wet asphalt, fog over the mudflats, cold blue light from screen left', cameraAnchorEn: 'wide establishing shot from the road shoulder at standing eye level' }))
  await store.upsertAsset(ep, mk({ id: 'p1', tag: '@prop_권총', kind: 'prop', nameKo: '권총', anchorEn: 'compact matte black service pistol, worn grip, plain unbranded slide' }))
  return { root, store }
}

async function addView(store: ProjectStore, ep: string, id: string, view: string, rel: string, n = 1) {
  const ea = await store.listAssets(ep)
  const a = ea.assets.find((x) => x.id === id)!
  await mkdir(dirname(join(store.root, rel)), { recursive: true })
  await writeFile(join(store.root, rel), PNG)
  await store.upsertAsset(ep, { ...a, views: { ...a.views, [view]: [...(a.views[view] ?? []), { id: `${id}-${view}-${n}`, n, stage: 'image', file: rel, source: 'generated', createdAt: 1 }] } })
}

describe('models.json', () => {
  it('resolves shorthand and canonical ids', () => {
    expect(models.resolve('gpt')).toBe('gpt_image_2_5')
    expect(models.resolve('nano')).toBe('nano_banana_2')
    expect(models.canonical('nano_banana_2')).toBe('nano_banana_pro')
    expect(models.resolve('unknown_x')).toBe('unknown_x')
  })
  it('builds per-model quality flags (models.py image_flags)', () => {
    expect(models.imageParams('gpt_image_2_5')).toEqual({ quality: 'high', resolution: '2k' })
    expect(models.imageParams('nano_banana_2')).toEqual({ resolution: '2k' })
    expect(models.imageParams('text2image_soul_v2', 'high')).toEqual({ quality: '2k' })
    expect(models.imageParams('seedream_v4_5', 'high')).toEqual({ quality: 'high' })
    expect(models.imageParams('gpt_image_2_5', 'xhigh', '4k')).toEqual({ quality: 'xhigh', resolution: '4k' })
  })
  it('clamps aspect and knows soul id / max refs', () => {
    expect(models.clampAspect('text2image_soul_v2', '21:9')).toBe('16:9')
    expect(models.clampAspect('soul_cinematic', '21:9')).toBe('21:9')
    expect(models.clampAspect('gpt_image_2', '21:9')).toBe('21:9') // M0 교정
    expect(models.acceptsSoulId('text2image_soul_v2')).toBe(true)
    expect(models.acceptsSoulId('gpt_image_2_5')).toBe(false)
    expect(models.maxImages('nano_banana_2')).toBe(14)
    expect(models.maxImages('kling3_0')).toBe(2)
  })
})

describe('cli helpers', () => {
  it('argv: arrays repeat the flag, undefined skipped', () => {
    expect(paramsToArgv({ aspect_ratio: '16:9', 'image-references': ['a', 'b'], quality: undefined })).toEqual(['--aspect_ratio', '16:9', '--image-references', 'a', '--image-references', 'b'])
  })
  it('parses JSON with progress noise before it', () => {
    expect(parseJsonOut('uploading...\n{"id":"x"}')).toEqual({ id: 'x' })
    expect(() => parseJsonOut('plain text')).toThrow()
  })
  it('finds the job id in unknown create output shapes', () => {
    const id = '940f26b7-5f27-4628-a2ad-5e51ea86db51'
    expect(parseCreateOutput(`{"id":"${id}","status":"queued"}`)).toMatchObject({ id, status: 'queued' })
    expect(parseCreateOutput(`[{"id":"${id}"}]`)).toMatchObject({ id })
    expect(parseCreateOutput(`{"data":{"job":{"job_id":"${id}","status":"pending"}}}`)).toMatchObject({ id, status: 'pending' })
    expect(parseCreateOutput(`{"jobs":[{"jobId":"${id}"}]}`)).toMatchObject({ id })
    expect(parseCreateOutput(`Created job ${id}\nwaiting`)).toMatchObject({ id, status: 'queued' })
    expect(parseCreateOutput('{"ok":true}')).toBeNull()
    expect(parseCreateOutput('')).toBeNull()
  })
  it('classifies exit codes without matching Korean messages', () => {
    expect(classifyExit(3, 'Error: 작업을 찾을 수 없어요')).toBe('client')
    expect(classifyExit(4, 'Error: Unknown params: bogus')).toBe('server')
    expect(classifyExit(1, 'dial tcp: no such host')).toBe('network')
    expect(remoteState('completed')).toBe('done')
    expect(remoteState('nsfw')).toBe('failed')
    expect(remoteState('whatever')).toBe('running')
  })
  it('runs the fake CLI: account / cost / create / get / exit codes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'fakehf-'))
    const cli = new RealHiggsfieldCli({ bin: await fakeBin(dir), env: { ...process.env, FAKE_HF_DIR: dir } })
    expect((await cli.accountStatus()).credits).toBe(100)
    expect(await cli.cost('gpt_image_2_5', { quality: 'high' }, '테스트 프롬프트\n둘째 줄')).toEqual({ credits: 0.25 })
    const job = await cli.create('gpt_image_2_5', { aspect_ratio: '16:9' }, 'p')
    expect(job.id).toMatch(/[0-9a-f-]{36}/)
    expect((await cli.get(job.id)).status).toBe('running')
    await expect(cli.get('nope')).rejects.toMatchObject({ kind: 'client', code: 3 })
    await expect(cli.cost('no_such_model', {}, 'p')).rejects.toMatchObject({ kind: 'server', code: 4 })
    const log = await readFile(join(dir, 'calls.log'), 'utf8')
    expect(log).toContain('generate create gpt_image_2_5 --aspect_ratio 16:9')
    expect(log).not.toContain('--prompt') // stdin
  })
})

describe('image dims', () => {
  it('reads PNG / JPEG / WebP headers', () => {
    expect(imageDims(PNG)).toEqual({ w: 1, h: 1 })
    const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0x00, 0x02, 0x00, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9])
    expect(imageDims(jpg)).toEqual({ w: 512, h: 256 })
    expect(imageDims(Buffer.from('nope'))).toBeUndefined()
  })
})

describe('prompt lint', () => {
  it('flags emotion words, brands, transitions, platform params, Korean', () => {
    const w = lintPrompt('Pixar style, she is angry and starts to run, 16:9, near the door 한글')
    expect(w.join('\n')).toMatch(/감정어/)
    expect(w.join('\n')).toMatch(/브랜드/)
    expect(w.join('\n')).toMatch(/전환/)
    expect(w.join('\n')).toMatch(/플랫폼/)
    expect(w.join('\n')).toMatch(/측정 가능/)
    expect(w.join('\n')).toMatch(/한글/)
  })
  it('sheet exemption and edit mode', () => {
    expect(lintPrompt('rule of thirds', { sheet: true }).join()).toMatch(/시트/)
    expect(lintPrompt('no hat, no scarf, no gloves', { edit: true }).join()).not.toMatch(/부정문/)
    expect(lintPrompt('no hat, no scarf, no gloves').join()).toMatch(/부정문/)
    expect(lintPrompt('clean dry skin, monochrome')).toEqual([])
  })
})

describe('prompt assembly', () => {
  it('conti: slots + project style + reference numbering, Korean fallback flagged', async () => {
    const { store } = await makeProject('prompt')
    const project = store.getProject()
    const seq = store.getSequence('S41')!
    const assets = (await store.listAssets('EP01')).assets
    const shot = seq.shots.find((s) => s.no === '0030')!
    const refs = [{ tag: '@해수', kind: 'char' as const, view: 'face', file: 'EP01/character/char/x.png' }]
    const built = buildContiPrompt({ project, sequence: seq, shot, assets, style: 'sketch', refs })
    expect(built.text.startsWith('Rough storyboard sketch')).toBe(true)
    expect(built.text).toContain('Shot: close-up, eye level.')
    expect(built.text).toContain('the character from reference image 1 (100% matches the reference)')
    expect(built.text).toContain('Action: already turned toward the truck, mouth mid-sentence.')
    expect(built.text).toContain('Exactly one person in frame.')
    expect(built.text).not.toMatch(/16:9|2k/)
    expect(built.warnings).toEqual([])
    // 슬롯 없는 샷은 한국어 원문으로 폴백 + 경고
    const b2 = buildContiPrompt({ project, sequence: seq, shot: seq.shots[1], assets, style: 'cinematic', refs: [] })
    expect(b2.text).toContain('clean 3D CG animated film look')
    expect(b2.text).toContain('28yo lean female detective')
    expect(b2.text).toContain('muted teal and amber')
    expect(b2.warnings.join()).toMatch(/한글/)
    // 태그 없는 대사 컷은 화자 수로 인원을 센다 (빈 프레임이 되지 않게)
    const b3 = buildContiPrompt({ project, sequence: seq, shot: { ...seq.shots[2], characters: [] }, assets, style: 'sketch', refs: [] })
    expect(b3.text).toContain('Exactly one person in frame.')
    // 앞단에서 룩을 확정하면 룩 컷·최종 이미지가 그 스타일을 쓴다 (스케치 콘티는 그대로)
    const anime = { ...project, look: { ...project.look, mode: 'look' as const, style: 'anime' as const, confirmed: true } }
    expect(buildContiPrompt({ project: anime, sequence: seq, shot: seq.shots[1], assets, style: 'cinematic', refs: [] }).text).toMatch(/^Hand-drawn 2D anime frame/)
    expect(buildContiPrompt({ project: anime, sequence: seq, shot: seq.shots[1], assets, style: 'sketch', refs: [] }).text).toMatch(/^Rough storyboard sketch/)
    const custom = { ...anime, look: { ...anime.look, style: 'custom' as const, customEn: 'Gritty charcoal noir illustration.' } }
    expect(buildContiPrompt({ project: custom, sequence: seq, shot: seq.shots[1], assets, style: 'cinematic', refs: [] }).text).toMatch(/^Gritty charcoal noir illustration\./)
    expect(parseTags('["@해수","@prop_권총"]')).toEqual(['@해수', '@prop_권총'])
    expect(parseTags('@a, @b')).toEqual(['@a', '@b'])
  })
  it('assets: sheet has no illustration triggers, loc view / prop / edit templates', async () => {
    const { store } = await makeProject('assets')
    const project = store.getProject()
    const assets = (await store.listAssets('EP01')).assets
    const sheet = charSheetPrompt(assets.find((a) => a.kind === 'char')!, project)
    expect(sheet.text).toContain('film character sheet')
    expect(sheet.text).toContain('the same real person in all three')
    expect(sheet.text).not.toMatch(/character reference sheet|painterly|rule of thirds/i)
    expect(sheet.warnings).toEqual([])
    const lv = locViewPrompt('top', assets.find((a) => a.kind === 'loc')!)
    expect(lv.text).toMatch(/^Edit the image/)
    expect(lv.text).toContain('PRESERVE EXACTLY')
    const pp = propPrompt('34', assets.find((a) => a.kind === 'prop')!, project)
    expect(pp.text).toContain('three-quarter overhead product shot')
    expect(surgicalEditPrompt('make the pistol holstered').text).toContain('ONLY CHANGE: make the pistol holstered. 100% identical otherwise.')
    expect(restylePrompt('black and white pencil line art').text).toContain('redraw this frame as black and white pencil line art')
  })
})

describe('refs & views', () => {
  it('view tables', () => {
    expect(ASSET_VIEWS.char).toEqual(['sheet', 'front', 'back', 'face'])
    expect(assetJobCount('loc')).toBe(4)
    expect(assetJobCount('prop', ['top'])).toBe(1)
    expect(viewsForShotSize('CU')).toEqual({ loc: 'detail', char: 'face', prop: 'detail' })
    expect(viewsForShotSize(undefined).loc).toBe('34')
  })
  it('picks latest view with fallback and never loc top', async () => {
    const { store } = await makeProject('refs')
    await addView(store, 'EP01', 'c1', 'sheet', 'EP01/character/char/해수_Character_sheet_v1.png')
    await addView(store, 'EP01', 'c1', 'sheet', 'EP01/character/char/해수_Character_sheet_v2.png', 2)
    await addView(store, 'EP01', 'l1', 'top', 'EP01/character/loc/도로_Location_top_v1.png')
    const assets = (await store.listAssets('EP01')).assets
    const shot = store.getSequence('S41')!.shots.find((s) => s.no === '0030')!
    const refs = pickShotRefs(shot, assets, 14)
    expect(refs).toEqual([{ tag: '@해수', kind: 'char', view: 'sheet', file: 'EP01/character/char/해수_Character_sheet_v2.png' }])
    expect(pickShotRefs(shot, assets, 0)).toEqual([])
  })
})

describe('planner', () => {
  it('conti: pilot splits rest, neighbors expand, refs attached, params from model table', async () => {
    const { store } = await makeProject('plan')
    await addView(store, 'EP01', 'c1', 'front', 'EP01/character/char/해수_Character_front_v1.png')
    const seq = store.getSequence('S41')!
    expect(expandNeighbors(seq, ['0030'])).toEqual(['0020', '0030', '0040'])
    expect(expandNeighbors(seq, ['0010', '0040'])).toEqual(['0010', '0020', '0030', '0040'])
    const r = await planRequest({ store, models }, 'conti_generate', { seq: 'S41', shots: ['0020', '0030'], style: 'sketch' }, 'pilot', { includeNeighbors: true })
    expect(r.plans).toHaveLength(1)
    expect(r.plans[0].target).toMatchObject({ type: 'shot', shotNo: '0010' })
    expect(r.rest).toEqual({ args: { seq: 'S41', shots: ['0020', '0030', '0040'], style: 'sketch', pilot: false, engine: 'higgsfield' }, count: 3 })
    const full = await planRequest({ store, models }, 'conti_generate', { seq: 'S41', shots: ['0020'], style: 'cinematic' }, 'approved')
    expect(full.plans[0]).toMatchObject({ model: 'gpt_image_2_5', params: { aspect_ratio: '16:9', quality: 'high', resolution: '2k' }, style: 'cinematic', source: 'generated' })
    expect(full.plans[0].refs).toEqual([{ file: 'EP01/character/char/해수_Character_front_v1.png', label: '@해수 front' }])
  })
  it('assets: char sheet + 3 plates chained, loc wide + 3 views, prop 3 independent; existing master reused', async () => {
    const { store } = await makeProject('plan-assets')
    const r = await planRequest({ store, models }, 'assets_generate', { ep: 'EP01', ids: ['@해수', 'l1', '@prop_권총'] }, 'approved')
    expect(r.plans).toHaveLength(4 + 4 + 3)
    const sheet = r.plans[0]
    expect(sheet).toMatchObject({ model: 'text2image_soul_v2', params: { aspect_ratio: '16:9', quality: '2k' }, target: { view: 'sheet' } })
    expect(r.plans[1]).toMatchObject({ model: 'nano_banana_2', dependsOn: 0, source: 'edit', target: { view: 'front' }, params: { aspect_ratio: '3:4', resolution: '2k' } })
    expect(r.plans[4]).toMatchObject({ model: 'soul_cinematic', target: { view: 'wide' } })
    expect(r.plans[5]).toMatchObject({ model: 'gpt_image_2_5', dependsOn: 4, target: { view: '34' } })
    expect(r.plans[8]).toMatchObject({ model: 'nano_banana_2', target: { view: 'top' }, params: { aspect_ratio: '1:1' } })
    expect(r.plans[8].dependsOn).toBeUndefined()
    // 정본이 이미 있으면 파생만 + 정본을 파일 레퍼런스로
    await addView(store, 'EP01', 'l1', 'wide', 'EP01/character/loc/도로_Location_wide_v1.png')
    const r2 = await planRequest({ store, models }, 'assets_generate', { ep: 'EP01', ids: ['l1'], views: ['detail'] }, 'approved')
    expect(r2.plans).toHaveLength(1)
    expect(r2.plans[0].refs[0].file).toBe('EP01/character/loc/도로_Location_wide_v1.png')
    expect(r2.plans[0].dependsOn).toBeUndefined()
    // 정본 없이 파생만 요청하면 정본을 끼워 넣는다
    const r3 = await planRequest({ store, models }, 'assets_generate', { ep: 'EP01', ids: ['@해수'], views: ['face'] }, 'approved')
    expect(r3.plans.map((p) => (p.target as { view: string }).view)).toEqual(['sheet', 'face'])
    expect(r3.notes[0]).toMatch(/정본/)
    // soul id 가 있으면 custom_reference_id
    const ea = await store.listAssets('EP01')
    await store.upsertAsset('EP01', { ...ea.assets.find((a) => a.id === 'c1')!, soul: { id: 'soul-1', model: 'text2image_soul_v2', status: 'ready' } })
    const r4 = await planRequest({ store, models }, 'assets_generate', { ep: 'EP01', ids: ['c1'], views: ['sheet'] }, 'approved')
    expect(r4.plans[0].params.custom_reference_id).toBe('soul-1')
  })
  it('edit / restyle need a current version', async () => {
    const { store } = await makeProject('plan-edit')
    await expect(planRequest({ store, models }, 'image_edit', { seq: 'S41', shotNo: '0020', instructionEn: 'holster the pistol' }, 'approved')).rejects.toThrow(/아직 없습니다/)
  })
})

describe('JobService (fake CLI, zero credits)', () => {
  async function setup(name: string, extraEnv: Record<string, string> = {}, opts: Partial<ConstructorParameters<typeof JobService>[0]> = {}) {
    const { root, store } = await makeProject(name)
    const fakeDir = await mkdtemp(join(tmpdir(), 'fakehf-'))
    const cli = new RealHiggsfieldCli({ bin: await fakeBin(fakeDir), env: { ...process.env, FAKE_HF_DIR: fakeDir, FAKE_HF_URL: httpUrl, ...extraEnv } })
    const events: JobEvent[] = []
    const svc = new JobService({ store, cli, pollMs: 30, concurrency: 3, onEvent: (e) => events.push(e), ...opts })
    await svc.init()
    return { root, store, cli, svc, events, fakeDir }
  }

  it('cancel: a queued or in-flight job stops, keeps no version, and the request counts it as cancelled', async () => {
    const { store, svc, events } = await setup('cancel', { FAKE_HF_POLLS: '50' })
    const r = await planRequest({ store, models }, 'conti_generate', { seq: 'S41', shots: ['0020', '0030'], style: 'sketch' }, 'approved')
    const jobs = await svc.submit('req-c', r.plans)
    for (let i = 0; i < 100 && svc.list('req-c').some((j) => j.status !== 'running' && j.status !== 'submitted'); i++) await new Promise((res) => setTimeout(res, 30))
    expect(await svc.cancelRequest('req-c')).toBe(2)
    await new Promise((res) => setTimeout(res, 300))
    expect(svc.list('req-c').map((j) => j.status)).toEqual(['cancelled', 'cancelled'])
    expect(svc.list('req-c')[0].error).toMatch(/중단함/)
    const shot = store.getSequence('S41')!.shots.find((s) => s.no === '0020')!
    expect(shot.panels.flatMap((p) => p.versions.conti)).toHaveLength(0)
    expect(shot.stages.conti.status).toBe('none')
    expect(events.some((e) => e.t === 'request_done' && e.requestId === 'req-c' && e.cancelled === 2 && e.failed === 0)).toBe(true)
    expect(await svc.cancel(jobs[0].id)).toBe(false) // 이미 끝난 작업
  })

  it('multi-shot grid: final images of a group come from one job split per shot (look stays per shot; pilot follow-up skips the group)', async () => {
    const cellsFor: number[] = []
    const { root, store, svc } = await setup('grid', {}, {
      splitGrid: async (abs, rows, cols) => {
        cellsFor.push(rows * cols)
        return Array.from({ length: rows * cols }, () => readFileSync(abs))
      },
    })
    const live = store.getSequence('S41')!.shots.filter((s) => !s.deleted)
    await store.groupShots('S41', [live[1].id, live[2].id], { image: 'grid' })
    await expect(store.groupShots('S41', [live[0].id, live[2].id])).rejects.toThrow('이어지는')
    // 룩(콘티)은 묶음이어도 컷마다
    const c = await planRequest({ store, models }, 'conti_generate', { seq: 'S41', shots: [live[1].no, live[2].no, live[3].no], style: 'sketch' }, 'approved')
    expect(c.plans).toHaveLength(3)
    await svc.submit('req-c', c.plans)
    await svc.waitRequest('req-c', 15_000)
    // 최종 이미지: 묶음은 한 장(2×2)
    const r = await planRequest({ store, models }, 'image_generate', { seq: 'S41', shots: [live[1].no, live[2].no, live[3].no] }, 'approved')
    const grid = r.plans.find((p) => p.target.type === 'shot' && p.target.grid)!
    expect(r.plans.filter((p) => p.target.type === 'shot' && p.target.stage === 'image')).toHaveLength(2) // 묶음 한 장 + 0040
    expect(grid.prompt).toMatch(/2 by 2 grid of 4 equal panels/)
    expect(grid.prompt).toMatch(/Panel 2: .*composed like the storyboard in reference image 2/)
    expect(grid.prompt).toMatch(/Panel 4: plain white empty panel/)
    expect(grid.refs.slice(0, 2).map((x) => x.label)).toEqual([`${live[1].no} 콘티 v1`, `${live[2].no} 콘티 v1`])
    expect(r.notes.join()).toMatch(/최종 이미지를 한 장/)
    await svc.submit('req-g', r.plans)
    const w = await svc.waitRequest('req-g', 15_000)
    expect(w.jobs.every((j) => j.status === 'done')).toBe(true)
    expect(cellsFor).toEqual([4])
    const after = store.getSequence('S41')!.shots
    for (const no of [live[1].no, live[2].no]) {
      const sh = after.find((s) => s.no === no)!
      expect(sh.panels[0].versions.image.slice(-1)[0]).toMatchObject({ stage: 'image', file: `EP01/Image/S41/S41_${no}_v1.png` })
      expect(sh.stages.image.status).toBe('review')
    }
    expect(readdirSync(join(root, 'EP01/Image/S41/_grid'))[0]).toMatch(new RegExp(`^S41_${live[1].no}-${live[2].no}_grid_v1\\.png$`))
    // 파일럿: 묶음 컷이 첫 장이면 후속에서 묶음 컷은 빠진다
    const p = await planRequest({ store, models }, 'image_generate', { seq: 'S41', shots: [live[1].no, live[2].no, live[3].no] }, 'pilot')
    expect(p.rest).toMatchObject({ count: 1, args: { shots: [live[3].no] } })
  })

  it('conti: approve → upload(cached) → create → poll → download → version + stage review + inputHash', async () => {
    const { root, store, svc, events, fakeDir } = await setup('jobs')
    await addView(store, 'EP01', 'c1', 'front', 'EP01/character/char/해수_Character_front_v1.png')
    const r = await planRequest({ store, models }, 'conti_generate', { seq: 'S41', shots: ['0020', '0030'], style: 'sketch' }, 'approved')
    const jobs = await svc.submit('req-1', r.plans)
    expect(jobs).toHaveLength(2)
    expect(store.getSequence('S41')!.shots[1].stages.conti.status).toBe('queued')
    const w = await svc.waitRequest('req-1', 15_000)
    expect(w.pending).toBe(false)
    expect(w.jobs.map((j) => j.status)).toEqual(['done', 'done'])
    const files = await readdir(join(root, 'EP01', 'Conti', 'S41'))
    expect(files).toContain('S41_0020_v1.png')
    expect(files).toContain('S41_0030_v1.png')
    const shot = store.getSequence('S41')!.shots.find((s) => s.no === '0020')!
    expect(shot.stages.conti).toMatchObject({ status: 'review', lastJobId: jobs[0].id })
    expect(shot.stages.conti.inputHash).toMatch(/^[0-9a-f]{64}$/)
    expect(shot.panels[0].versions.conti[0]).toMatchObject({ n: 1, file: 'EP01/Conti/S41/S41_0020_v1.png', source: 'generated', w: 1, h: 1, jobId: jobs[0].id })
    expect(shot.stages.conti.currentVersionId).toBe(shot.panels[0].versions.conti[0].id)
    // 같은 레퍼런스를 두 샷이 써도 업로드는 한 번
    const log = await readFile(join(fakeDir, 'calls.log'), 'utf8')
    expect(log.split('\n').filter((l) => l.startsWith('upload create'))).toHaveLength(1)
    expect(log).toMatch(/generate create gpt_image_2_5 --aspect_ratio 16:9 --quality high --resolution 2k --image-references [0-9a-f-]+/)
    expect(events.some((e) => e.t === 'request_done' && e.requestId === 'req-1' && e.done === 2)).toBe(true)
    // 두 번째 생성은 v2
    const r2 = await planRequest({ store, models }, 'conti_generate', { seq: 'S41', shots: ['0020'], style: 'sketch' }, 'approved')
    await svc.submit('req-2', r2.plans)
    await svc.waitRequest('req-2', 15_000)
    const s2 = store.getSequence('S41')!.shots.find((s) => s.no === '0020')!
    expect(s2.panels[0].versions.conti.map((v) => v.n)).toEqual([1, 2])
    expect(s2.stages.conti.currentVersionId).toBe(s2.panels[0].versions.conti[1].id)
    // shotlist md 에 상태가 반영됐다
    const md = await readFile(join(root, 'EP01', 'Conti', 'S41', 'shotlist_S41.md'), 'utf8')
    expect(md).toContain('0020')
  })

  it('assets: chained plates wait for the sheet and use its output as reference', async () => {
    const { root, store, svc, fakeDir } = await setup('jobs-assets')
    const r = await planRequest({ store, models }, 'assets_generate', { ep: 'EP01', ids: ['@해수'] }, 'approved')
    await svc.submit('req-a', r.plans)
    const w = await svc.waitRequest('req-a', 20_000)
    expect(w.jobs.map((j) => j.status)).toEqual(['done', 'done', 'done', 'done'])
    const files = await readdir(join(root, 'EP01', 'character', 'char'))
    expect(files.sort()).toEqual(['해수_Character_back_v1.png', '해수_Character_face_v1.png', '해수_Character_front_v1.png', '해수_Character_sheet_v1.png'])
    const a = (await store.listAssets('EP01')).assets.find((x) => x.id === 'c1')!
    expect(Object.keys(a.views).sort()).toEqual(['back', 'face', 'front', 'sheet'])
    expect(a.views.front[0].source).toBe('edit')
    const log = await readFile(join(fakeDir, 'calls.log'), 'utf8')
    // 파생 3장은 시트 파일을 업로드해 레퍼런스로 썼다 (업로드 1회, 캐시)
    expect(log.split('\n').filter((l) => l.startsWith('upload create'))).toHaveLength(1)
    expect(log.split('\n').filter((l) => l.startsWith('generate create nano_banana_2') && l.includes('--image-references'))).toHaveLength(3)
    // Character.md 뷰가 다시 쓰였다
    const cm = await readFile(join(root, 'EP01', 'character', 'Character.md'), 'utf8')
    expect(cm).toContain('해수')
  })

  it('failure paths: server rejects create (exit 4) → failed, no retry; remote failed status; dependent skipped', async () => {
    const a = await setup('jobs-fail', { FAKE_HF_FAIL: 'create' })
    const r = await planRequest({ store: a.store, models }, 'assets_generate', { ep: 'EP01', ids: ['@해수'], views: ['sheet', 'front'] }, 'approved')
    await a.svc.submit('req-f', r.plans)
    const w = await a.svc.waitRequest('req-f', 10_000)
    expect(w.jobs[0].status).toBe('failed')
    expect(w.jobs[0].error).toMatch(/server exit 4/)
    expect(w.jobs[1].status).toBe('failed')
    expect(w.jobs[1].error).toMatch(/정본\(@.+\)이 실패해 건너뜀/)
    const log = await readFile(join(a.fakeDir, 'calls.log'), 'utf8')
    expect(log.split('\n').filter((l) => l.startsWith('generate create'))).toHaveLength(1) // 재시도 없음
    const b = await setup('jobs-fail2', { FAKE_HF_FAIL: 'status' })
    const r2 = await planRequest({ store: b.store, models }, 'conti_generate', { seq: 'S41', shots: ['0010'], style: 'sketch' }, 'approved')
    await b.svc.submit('req-g', r2.plans)
    const w2 = await b.svc.waitRequest('req-g', 10_000)
    expect(w2.jobs[0]).toMatchObject({ status: 'failed', error: expect.stringMatching(/서버에서 실패/) })
    expect(b.store.getSequence('S41')!.shots[0].stages.conti.status).toBe('failed')
  })

  it('daily cap blocks before spending', async () => {
    const { store, svc } = await setup('jobs-cap', {}, { dailyCap: 1 })
    const r = await planRequest({ store, models }, 'conti_generate', { seq: 'S41', shots: ['0010', '0020'], style: 'sketch' }, 'approved')
    await expect(svc.submit('req-c', r.plans)).rejects.toThrow(JobCapError)
    expect(svc.list()).toHaveLength(0)
  })

  it('crash recovery: submitted job resumes polling; submitting job is reconciled by prompt; queued job re-runs', async () => {
    const { root, store, cli, svc, fakeDir } = await setup('jobs-recover')
    const r = await planRequest({ store, models }, 'conti_generate', { seq: 'S41', shots: ['0010', '0020', '0030'], style: 'sketch' }, 'approved')
    // 1) 첫 작업은 정상 제출 → 'submitted' 상태에서 앱이 죽었다고 가정 (서비스를 버리고 파일만 남긴다)
    const svcA = new JobService({ store, cli, pollMs: 100_000, concurrency: 3 }) // 느린 폴링 → submitted 에 머문다
    await svcA.init()
    const jobs = await svcA.submit('req-r', r.plans.slice(0, 1))
    // 고정 대기 대신 폴링 — 부하가 걸린 머신에서도 제출 기록이 디스크에 생길 때까지 (최대 10초)
    const recPath = join(root, '.conti', 'jobs', `${jobs[0].id}.json`)
    let rec = ''
    for (let i = 0; i < 100 && !/"status": "(submitted|running)"/.test(rec); i++) {
      await new Promise((res) => setTimeout(res, 100))
      rec = await readFile(recPath, 'utf8')
    }
    expect(rec).toMatch(/"status": "(submitted|running)"/)
    await svcA.stop()
    // 2) 'submitting' 기록을 손으로 만든다 — create 는 서버에 들어갔지만 id 를 못 적은 상황
    const remote = await cli.create('gpt_image_2_5', { aspect_ratio: '16:9' }, r.plans[1].prompt)
    const ghost = { ...jobs[0], id: 'ghost-1', target: r.plans[1].target, prompt: r.plans[1].prompt, status: 'submitting', remote: undefined, createdAt: Date.now(), updatedAt: Date.now() }
    await writeFile(join(root, '.conti', 'jobs', 'ghost-1.json'), JSON.stringify(ghost))
    // 3) 'queued' 기록 (제출 전) — 다시 돌아야 한다
    const queued = { ...jobs[0], id: 'queued-1', target: r.plans[2].target, prompt: r.plans[2].prompt, status: 'queued', remote: undefined, createdAt: Date.now() + 1, updatedAt: Date.now() }
    await writeFile(join(root, '.conti', 'jobs', 'queued-1.json'), JSON.stringify(queued))
    // 재시작
    const svcB = new JobService({ store, cli, pollMs: 30, concurrency: 3 })
    await svcB.init()
    const w = await svcB.waitRequest('req-r', 20_000)
    expect(w.pending).toBe(false)
    const byId = Object.fromEntries(w.jobs.map((j) => [j.id, j]))
    expect(byId[jobs[0].id].status).toBe('done')
    expect(byId['ghost-1']).toMatchObject({ status: 'done', remote: { jobId: remote.id } })
    expect(byId['queued-1'].status).toBe('done')
    const files = await readdir(join(root, 'EP01', 'Conti', 'S41'))
    expect(files.filter((f) => f.endsWith('.png')).sort()).toEqual(['S41_0010_v1.png', 'S41_0020_v1.png', 'S41_0030_v1.png'])
    // 서버에는 create 가 딱 2번 (원래 1 + ghost 용 1) — queued 재실행이 1번 더 = 3
    const log = await readFile(join(fakeDir, 'calls.log'), 'utf8')
    expect(log.split('\n').filter((l) => l.startsWith('generate create'))).toHaveLength(3)
    await svc.stop()
  })

  it('asset change marks conti shots stale; reconcile miss → unknown with guidance', async () => {
    const { root, store, cli, svc } = await setup('jobs-stale')
    const r = await planRequest({ store, models }, 'conti_generate', { seq: 'S41', shots: ['0020', '0030'], style: 'sketch' }, 'approved')
    await svc.submit('req-s', r.plans)
    await svc.waitRequest('req-s', 15_000)
    expect(await store.markStaleByAsset('@해수')).toBe(2) // 0020·0030 은 @해수, 0010 은 없음
    expect(store.getSequence('S41')!.shots.map((s) => s.stages.conti.status)).toEqual(['none', 'stale', 'stale', 'none'])
    expect(await store.markStaleByAsset('@해수')).toBe(0) // 이미 stale 이면 다시 세지 않는다
    // 제출 중 죽었는데 서버에 같은 프롬프트가 없으면 unknown + 안내
    const ghost = { ...svc.list('req-s')[0], id: 'ghost-miss', prompt: 'never submitted', status: 'submitting', remote: undefined, outFile: undefined, versionId: undefined }
    await writeFile(join(root, '.conti', 'jobs', 'ghost-miss.json'), JSON.stringify(ghost))
    const svc2 = new JobService({ store, cli, pollMs: 30 })
    await svc2.init()
    expect(svc2.get('ghost-miss')).toMatchObject({ status: 'unknown', error: expect.stringMatching(/크레딧이 쓰였는지/) })
    // 다시 제출하면 새 작업으로 돈다
    const again = await svc2.resubmit('ghost-miss')
    const w = await svc2.waitRequest('req-s', 15_000)
    expect(w.jobs.find((j) => j.id === again.id)?.status).toBe('done')
  })

  it('legacy files on disk are not clobbered: next version skips existing _v files', async () => {
    const { root, store, svc } = await setup('jobs-legacy')
    await mkdir(join(root, 'EP01', 'Conti', 'S41'), { recursive: true })
    await writeFile(join(root, 'EP01', 'Conti', 'S41', 'S41_0010_v1.png'), PNG)
    await writeFile(join(root, 'EP01', 'Conti', 'S41', 'S41_0010_v2.png'), PNG)
    const r = await planRequest({ store, models }, 'conti_generate', { seq: 'S41', shots: ['0010'], style: 'sketch' }, 'approved')
    await svc.submit('req-l', r.plans)
    const w = await svc.waitRequest('req-l', 10_000)
    expect(w.jobs[0].outFile).toBe('EP01/Conti/S41/S41_0010_v3.png')
    expect(store.getSequence('S41')!.shots[0].panels[0].versions.conti[0].n).toBe(3)
  })
})

describe('image stage (콘티 → 최종 이미지)', () => {
  async function addConti(store: ProjectStore, no: string, n = 1) {
    const seq = store.getSequence('S41')!
    const shot = seq.shots.find((x) => x.no === no)!
    const rel = `EP01/Conti/S41/S41_${no}_v${n}.png`
    await mkdir(join(store.root, 'EP01/Conti/S41'), { recursive: true })
    await writeFile(join(store.root, rel), PNG)
    const v = { id: `cv-${no}-${n}`, n, stage: 'conti' as const, file: rel, source: 'generated' as const, createdAt: 1 }
    const panels = [{ id: `p-${no}`, index: 0, annotations: [], versions: { conti: [...(shot.panels[0]?.versions.conti ?? []), v], image: [] } }]
    await store.updateShot('S41', shot.id, { panels, stages: { ...shot.stages, conti: { ...shot.stages.conti, status: 'review', currentVersionId: v.id } } } as never)
    return v
  }

  it('plans follow GenConti2Img: template lines, refs char→bg→prop→conti, no action/scene text, analysis drives size/angle/expression', async () => {
    const { store } = await makeProject('img-plan')
    await addView(store, 'EP01', 'c1', 'face', 'EP01/character/char/해수_Character_face_v1.png')
    await addView(store, 'EP01', 'c1', 'back', 'EP01/character/char/해수_Character_back_v1.png')
    await addView(store, 'EP01', 'l1', 'detail', 'EP01/character/loc/도로_Location_detail_v1.png')
    // 콘티 없음 → 샷 설계(행동·구도 포함)와 에셋 시트로 바로, 콘티 레퍼런스 없이
    const d = await planRequest({ store, models }, 'image_generate', { seq: 'S41', shots: ['0030'] }, 'approved')
    const dp = d.plans.find((p) => p.target.type === 'shot')!
    expect(d.notes.join()).toMatch(/콘티 없이 샷 정보·에셋 시트로 바로 그립니다: 0030/)
    expect(dp.target).toMatchObject({ stage: 'image', shotNo: '0030' })
    expect(dp.prompt).toMatch(/^Shot: |Shot: /m)
    expect(dp.prompt).toMatch(/Action: /)
    expect(dp.refs.some((r) => /콘티/.test(r.label))).toBe(false)
    expect(dp.parentVersionId).toBeUndefined()
    const cv = await addConti(store, '0030')
    // 분석 없음 → 샷 표 값 폴백 + 안내
    const r0 = await planRequest({ store, models }, 'image_generate', { seq: 'S41', shots: ['0030'] }, 'approved')
    expect(r0.notes.join('\n')).toMatch(/콘티 분석 없이 샷 표 값으로/)
    // 분석 있음
    const shot = store.getSequence('S41')!.shots.find((x) => x.no === '0030')!
    await store.updateShot('S41', shot.id, { imageAnalysis: { contiVersionId: cv.id, shotSize: 'CU', angleEn: 'low angle', expressionEn: 'jaw set, brow low and still', useConti: true, people: 1, at: 1 } } as never)
    const r = await planRequest({ store, models }, 'image_generate', { seq: 'S41', shots: ['0030'] }, 'approved')
    const p = r.plans[0]
    expect(p.model).toBe('gpt_image_2_5')
    expect(p.target).toMatchObject({ type: 'shot', shotNo: '0030', stage: 'image' })
    expect(p.refs.map((x) => x.label)).toEqual(['@해수 face', '@loc_도로_dawn detail', '0030 콘티 v1'])
    expect(p.parentVersionId).toBe(cv.id)
    const lines = p.prompt.split('\n')
    expect(lines[0]).toBe('clean 3D CG animated film look.')
    expect(lines[1]).toBe('close-up, low angle — the character from reference image 1, jaw set, brow low and still.')
    expect(lines).toContain('Follow each character reference image exactly for all character appearance, clothing, and style.')
    expect(lines).toContain('Follow the background reference image for the environment, materials and lighting direction only.')
    expect(lines).toContain('Use the storyboard image for shot size, camera angle, and composition only — do NOT copy character appearance or art style from it, and do NOT inherit its color.')
    expect(lines.at(-2)).toBe('Rule of thirds. Exactly one person in frame.')
    expect(lines.at(-1)).toBe('Clean plate with no lettering: unmarked surfaces, no subtitles, no watermarks, no storyboard annotations.')
    // 쓰지 않는 것: 외형·행동·씬 설명·대사·한글
    expect(p.prompt).not.toMatch(/여기서 멈춰|detective|navy|Action:|Scene:|[가-힣]/)
    expect(p.lint).toEqual([])
    // 콘티 제외(캐릭터가 시트와 다름) → 콘티 레퍼런스 빠지고 구도를 글로, 뒷모습이면 back 뷰
    await store.updateShot('S41', shot.id, { imageAnalysis: { contiVersionId: cv.id, shotSize: 'CU', angleEn: 'eye-level', expressionEn: '', charView: 'back', useConti: false, compositionEn: 'subject on the right third, back to camera', people: 1, at: 2 } } as never)
    const r2 = await planRequest({ store, models }, 'image_generate', { seq: 'S41', shots: ['0030'] }, 'approved')
    expect(r2.plans[0].refs.map((x) => x.label)).toEqual(['@해수 back', '@loc_도로_dawn detail'])
    expect(r2.plans[0].prompt).toContain('Composition: subject on the right third, back to camera.')
    expect(r2.plans[0].prompt).not.toContain('storyboard image')
    // 모델 단축명 · GPT 엔진 · 파일럿
    expect((await planRequest({ store, models }, 'image_generate', { seq: 'S41', shots: ['0030'], model: 'nano' }, 'approved')).plans[0].model).toBe('nano_banana_2')
    await addConti(store, '0040')
    const cx = await planRequest({ store, models }, 'image_generate', { seq: 'S41', shots: ['0030', '0040'], engine: 'codex' }, 'pilot')
    expect(cx.plans).toHaveLength(1)
    expect(cx.plans[0]).toMatchObject({ engine: 'codex', model: CODEX_IMAGE_MODEL })
    expect(cx.rest).toEqual({ args: { seq: 'S41', shots: ['0040'], pilot: false, engine: 'codex' }, count: 1 })
  })

  it('앞뒤 컷 포함: neighbours without conti are drawn directly from the shot design', async () => {
    const { store } = await makeProject('img-nb')
    await addConti(store, '0010')
    // 0020 은 콘티 없음 → 앞뒤 포함하면 0020 도 바로 그린다 (콘티 레퍼런스 없이)
    const r = await planRequest({ store, models }, 'image_generate', { seq: 'S41', shots: ['0010'] }, 'approved', { includeNeighbors: true })
    const shots = r.plans.filter((p) => p.target.type === 'shot')
    expect(shots.map((p) => (p.target as { shotNo: string }).shotNo)).toEqual(['0010', '0020'])
    expect(shots[0].refs.some((x) => /콘티/.test(x.label))).toBe(true)
    expect(shots[1].refs.some((x) => /콘티/.test(x.label))).toBe(false)
  })

  it('no location asset → one Soul Cinema background job first, shots depend on it; existing Background.png is reused', async () => {
    const { root, store } = await makeProject('img-bg')
    await addConti(store, '0010')
    await addConti(store, '0020')
    const r = await planRequest({ store, models }, 'image_generate', { seq: 'S41', shots: ['0010', '0020'] }, 'approved')
    expect(r.plans.map((p) => p.target.type)).toEqual(['background', 'shot', 'shot'])
    expect(r.plans[0]).toMatchObject({ model: 'soul_cinematic', target: { type: 'background', seq: 'S41' } })
    expect(r.plans[0].prompt).toMatch(/empty and still/)
    expect(r.plans[1].dependsOn).toBe(0)
    expect(r.plans[2].dependsOn).toBe(0)
    expect(r.notes.join('\n')).toMatch(/배경 한 장을 먼저/)
    await mkdir(join(root, 'EP01/Image/S41'), { recursive: true })
    await writeFile(join(root, 'EP01/Image/S41/S41_Background.png'), PNG)
    const r2 = await planRequest({ store, models }, 'image_generate', { seq: 'S41', shots: ['0010'] }, 'approved')
    expect(r2.plans.map((p) => p.target.type)).toEqual(['shot'])
    expect(r2.plans[0].refs.map((x) => x.label)).toContain('S41 배경')
  })

  it('approved (locked) shots are left out of plans and refused by JobService', async () => {
    const { store } = await makeProject('img-lock')
    await addConti(store, '0020')
    await addConti(store, '0030')
    await store.setStageApproval('S41', ['b'], 'conti', true)
    const r = await planRequest({ store, models }, 'conti_generate', { seq: 'S41', shots: ['0020', '0030'], style: 'sketch' }, 'approved')
    expect(r.plans.map((p) => (p.target as { shotNo: string }).shotNo)).toEqual(['0030'])
    expect(r.notes.join()).toMatch(/승인\(잠김\) 컷 제외: 0020/)
    await expect(planRequest({ store, models }, 'conti_generate', { seq: 'S41', shots: ['0020'], style: 'sketch' }, 'approved')).rejects.toThrow(/모두 승인/)
    await expect(planRequest({ store, models }, 'image_edit', { seq: 'S41', shotNo: '0020', instructionEn: 'x' }, 'approved')).rejects.toThrow(/승인\(잠김\)/)
    // 다른 길로 들어와도 작업 등록에서 막는다
    const fakeDir = await mkdtemp(join(tmpdir(), 'fakehf-'))
    const svc = new JobService({ store, cli: new RealHiggsfieldCli({ bin: await fakeBin(fakeDir), env: { ...process.env, FAKE_HF_DIR: fakeDir, FAKE_HF_URL: httpUrl } }), pollMs: 30 })
    await svc.init()
    const plan = { ...r.plans[0], target: { ...(r.plans[0].target as object), shotId: 'b', shotNo: '0020' } } as (typeof r.plans)[number]
    await expect(svc.submit('req-lock', [plan])).rejects.toThrow(/승인\(잠김\)된 컷입니다: 0020/)
    expect(svc.list('req-lock')).toHaveLength(0)
  })

  it('JobService writes EP/Image/SEQ and stages.image, keeps conti; new conti marks image stale', async () => {
    const { root, store } = await makeProject('img-jobs')
    await addConti(store, '0030')
    const fakeDir = await mkdtemp(join(tmpdir(), 'fakehf-'))
    const cli = new RealHiggsfieldCli({ bin: await fakeBin(fakeDir), env: { ...process.env, FAKE_HF_DIR: fakeDir, FAKE_HF_URL: httpUrl } })
    const svc = new JobService({ store, cli, pollMs: 30 })
    await svc.init()
    const r = await planRequest({ store, models }, 'image_generate', { seq: 'S41', shots: ['0030'] }, 'approved')
    await svc.submit('req-img', r.plans)
    const w = await svc.waitRequest('req-img', 15_000)
    // 장소 에셋이 없어 배경 폴백이 먼저 → 그 결과를 배경 레퍼런스로 샷 이미지
    expect(w.jobs.map((j) => [j.status, j.outFile])).toEqual([
      ['done', 'EP01/Image/S41/S41_Background.png'],
      ['done', 'EP01/Image/S41/S41_0030_v1.png'],
    ])
    expect(w.jobs[1].refs[0]).toMatchObject({ file: 'EP01/Image/S41/S41_Background.png', label: '정본' })
    expect((await readdir(join(root, 'EP01', 'Image', 'S41')))).toContain('S41_0030_v1.png')
    let shot = store.getSequence('S41')!.shots.find((x) => x.no === '0030')!
    expect(shot.panels[0].versions.image).toHaveLength(1)
    expect(shot.panels[0].versions.image[0]).toMatchObject({ stage: 'image', n: 1, parentId: 'cv-0030-1' })
    expect(shot.stages.image).toMatchObject({ status: 'review', currentVersionId: shot.panels[0].versions.image[0].id })
    expect(shot.panels[0].versions.conti).toHaveLength(1)
    expect(shot.stages.conti.currentVersionId).toBe('cv-0030-1')
    // 콘티를 다시 그리면 이미지는 재생성 필요
    const rc = await planRequest({ store, models }, 'conti_generate', { seq: 'S41', shots: ['0030'], style: 'sketch' }, 'approved')
    await svc.submit('req-c2', rc.plans)
    await svc.waitRequest('req-c2', 15_000)
    shot = store.getSequence('S41')!.shots.find((x) => x.no === '0030')!
    expect(shot.panels[0].versions.conti.map((v) => v.n)).toEqual([1, 2])
    expect(shot.stages.image.status).toBe('stale')
  })
})

describe('video stage (영상)', () => {
  async function withFrames(name: string) {
    const { root, store } = await makeProject(name)
    // 0020·0030·0040 에 최종 이미지 — 시작·가운데·끝 프레임
    for (const no of ['0020', '0030', '0040']) {
      const seq = store.getSequence('S41')!
      const shot = seq.shots.find((x) => x.no === no)!
      const rel = `EP01/Image/S41/S41_${no}_v1.png`
      await mkdir(join(root, 'EP01/Image/S41'), { recursive: true })
      await writeFile(join(root, rel), PNG)
      const v = { id: `iv-${no}`, n: 1, stage: 'image' as const, file: rel, source: 'generated' as const, createdAt: 1 }
      await store.updateShot('S41', shot.id, { toVideo: true, panels: [{ id: `p-${no}`, index: 0, annotations: [], versions: { conti: [], image: [v] } }], stages: { ...shot.stages, image: { status: 'review', currentVersionId: v.id } } } as never)
    }
    return { root, store }
  }

  it('plans one job per unit: Kling start frame only, Seedance multishot start/middle/end, Cinedance sections, dialogue verbatim', async () => {
    const { store } = await withFrames('vid-plan')
    await store.updateShot('S41', 'c', { fovDeg: 29, cameraMove: 'static' } as never)
    let r = await planRequest({ store, models }, 'video_generate', { seq: 'S41', units: ['0030'] }, 'approved')
    expect(r.plans).toHaveLength(1)
    const k = r.plans[0]
    expect(k).toMatchObject({ kind: 'video_generate', model: 'kling3_0', target: { stage: 'video', shotNo: '0030', unitNos: ['0030'] } })
    expect(k.refs).toEqual([{ file: 'EP01/Image/S41/S41_0030_v1.png', label: '0030 시작 프레임', role: 'start' }])
    expect(k.params).toMatchObject({ aspect_ratio: '16:9', mode: 'std', sound: 'on' })
    const heads = k.prompt.split('\n\n').map((b) => b.split('\n')[0])
    expect(heads).toEqual(['SCENE CONTEXT', 'ACTIVE REFERENCES', 'FIRST FRAME AND SPATIAL BLOCKING', 'FORMAT MODE', 'OPTICS', 'CAMERA', 'ACTION TIMING', 'PHYSICS', 'STYLE', 'AUDIO', 'POSITIVE CONSTRAINTS'])
    expect(k.prompt).toContain('@해수: 28yo lean female detective')
    expect(k.prompt).toContain('29° diagonal field of view')
    expect(k.prompt).not.toMatch(/\b\d{2,3}\s?mm\b/)
    expect(k.prompt).toContain('@해수 speaks in Korean, exactly: "여기서 멈춰."')
    expect(k.prompt).toContain('SINGLE CONTINUOUS TAKE')
    // 흐름 영문화가 없으면 경고
    expect(k.lint.join()).toMatch(/흐름 영문화/)
    // 0020–0040 멀티샷 → 키프레임 3장 → Seedance, 시작·끝 + 가운데는 레퍼런스
    await store.groupShots('S41', ['b', 'c', 'd'], { video: 'multishot', image: 'each' } as never)
    const seq = store.getSequence('S41')!
    const anchor = seq.shots.find((x) => x.id === 'b')!
    await store.updateShot('S41', 'b', { videoPlan: { ...(anchor.videoPlan ?? {}), refs: [], sound: true, noteKo: '', slotsEn: { key: 'x', sceneEn: 'A detective stops a truck at dawn.', blockingEn: '', actionTimingEn: '0.0s to 2.0s: truck brakes.', physicsEn: '', lightingEn: 'Cold dawn light from screen left.', audioEn: '' } } } as never)
    r = await planRequest({ store, models }, 'video_generate', { seq: 'S41', units: ['0020'] }, 'approved')
    const m = r.plans[0]
    expect(m.model).toBe('seedance_2_0')
    expect(m.target).toMatchObject({ shotNo: '0020', unitNos: ['0020', '0030', '0040'] })
    expect(m.refs.map((x) => [x.file.split('/').pop(), x.role])).toEqual([
      ['S41_0020_v1.png', 'start'],
      ['S41_0040_v1.png', 'end'],
      ['S41_0030_v1.png', undefined],
    ])
    if (process.env.SHOW_PROMPT) console.log(m.prompt)
    expect(m.prompt).toContain('CONTROLLED MULTI-SHOT SEQUENCE, 3 shots')
    expect(m.prompt).toContain('HARD CUTS only at')
    expect(m.prompt).toContain('A detective stops a truck at dawn.')
    expect(m.prompt).toContain('Cold dawn light from screen left.')
    // 파일럿 = 첫 영상만, 나머지는 후속
    r = await planRequest({ store, models }, 'video_generate', { seq: 'S41', units: ['0020', '0010'] }, 'pilot')
    expect(r.plans).toHaveLength(1)
    expect(r.rest).toMatchObject({ count: 1, args: { units: ['0010'] } })
    // 그림 한 장으로 멀티샷 (묶지 않은 0010 하나 → 3컷): 시작 프레임 1장, A = 그림, B·C 는 ACTION TIMING 대로
    const s10 = store.getSequence('S41')!.shots.find((x) => x.id === 'a')!
    const rel10 = 'EP01/Image/S41/S41_0010_v1.png'
    await writeFile(join(store.root, rel10), PNG)
    const v10 = { id: 'iv-0010', n: 1, stage: 'image' as const, file: rel10, source: 'generated' as const, createdAt: 1 }
    await store.updateShot('S41', 'a', { toVideo: true, videoPlan: { refs: [], sound: true, noteKo: '', innerCuts: 3, durationSec: 6 }, panels: [{ id: 'p-0010', index: 0, annotations: [], versions: { conti: [], image: [v10] } }], stages: { ...s10.stages, image: { status: 'review', currentVersionId: 'iv-0010' } } } as never)
    r = await planRequest({ store, models }, 'video_generate', { seq: 'S41', units: ['0010'] }, 'approved')
    const one = r.plans[0]
    expect(one.refs.map((x) => x.role)).toEqual(['start'])
    expect(one.prompt).toContain('CONTROLLED MULTI-SHOT SEQUENCE, 3 shots: Shot A 0.0–2.0s, Shot B 2.0–4.0s, Shot C 4.0–6.0s')
    expect(one.prompt).toContain('Shot A is the start image itself; shots B, C are new camera setups')
    expect(one.prompt).toContain('Later shots: each uses the diagonal field of view written for it in ACTION TIMING')
    // Cinematic Studio 는 아직 막는다
    await store.updateShot('S41', 'b', { videoPlan: { ...store.getSequence('S41')!.shots.find((x) => x.id === 'b')!.videoPlan!, model: 'cinematic_studio_3_0' } } as never)
    await expect(planRequest({ store, models }, 'video_generate', { seq: 'S41', units: ['0020'] }, 'approved')).rejects.toThrow(/아직 이 앱에서/)
  })

  it('JobService: --start-image/--end-image flags, mp4 saved to EP/Video/SEQ, versions.video + stages.video on the unit anchor', async () => {
    const { root, store } = await withFrames('vid-jobs')
    await store.groupShots('S41', ['b', 'c'], { video: 'multishot', image: 'each' } as never)
    const fakeDir = await mkdtemp(join(tmpdir(), 'fakehf-'))
    const cli = new RealHiggsfieldCli({ bin: await fakeBin(fakeDir), env: { ...process.env, FAKE_HF_DIR: fakeDir, FAKE_HF_URL: httpUrl } })
    const svc = new JobService({ store, cli, pollMs: 30 })
    await svc.init()
    const r = await planRequest({ store, models }, 'video_generate', { seq: 'S41', units: ['0020'] }, 'approved')
    expect(r.plans[0].model).toBe('kling3_0')
    await svc.submit('req-v', r.plans)
    const w = await svc.waitRequest('req-v', 15_000)
    expect(w.jobs.map((j) => [j.status, j.outFile])).toEqual([['done', 'EP01/Video/S41/S41_0020_v1.mp4']])
    expect(await readdir(join(root, 'EP01', 'Video', 'S41'))).toContain('S41_0020_v1.mp4')
    const log = await readFile(join(fakeDir, 'calls.log'), 'utf8')
    expect(log).toMatch(/generate create kling3_0 --aspect_ratio 16:9 --duration \d+ --mode std --sound on --start-image [0-9a-f-]+ --end-image [0-9a-f-]+/)
    const shot = store.getSequence('S41')!.shots.find((x) => x.no === '0020')!
    expect(shot.panels[0].versions.video?.[0]).toMatchObject({ stage: 'video', n: 1, file: 'EP01/Video/S41/S41_0020_v1.mp4' })
    expect(shot.stages.video).toMatchObject({ status: 'review', currentVersionId: shot.panels[0].versions.video?.[0].id })
    // 이미지는 그대로
    expect(shot.stages.image.status).toBe('review')
  })
})

describe('GenConti2Img vision analysis (fake AI)', () => {
  async function withConti(name: string) {
    const { root, store } = await makeProject(name)
    await addView(store, 'EP01', 'c1', 'sheet', 'EP01/character/char/해수_Character_sheet_v1.png')
    for (const no of ['0020', '0030']) {
      const seq = store.getSequence('S41')!
      const shot = seq.shots.find((x) => x.no === no)!
      const rel = `EP01/Conti/S41/S41_${no}_v1.png`
      await mkdir(join(root, 'EP01/Conti/S41'), { recursive: true })
      await writeFile(join(root, rel), PNG)
      const v = { id: `cv-${no}`, n: 1, stage: 'conti' as const, file: rel, source: 'generated' as const, createdAt: 1 }
      await store.updateShot('S41', shot.id, { panels: [{ id: `p-${no}`, index: 0, annotations: [], versions: { conti: [v], image: [] } }], stages: { ...shot.stages, conti: { ...shot.stages.conti, status: 'review', currentVersionId: v.id } } } as never)
    }
    return { root, store }
  }

  it('one call for unanalyzed shots, saves imageAnalysis + LOCATION MAP, cache hit on second run, re-analyzes after a new conti', async () => {
    const { store } = await withConti('ana')
    const calls: Array<{ prompt: string; images: string[] }> = []
    const runAi: RunAi = async (req) => {
      calls.push(req)
      return { data: { shots: [{ no: '0020', shotSize: 'WS', angleEn: 'high angle', expressionEn: '', useConti: true, people: 1 }, { no: '0030', shotSize: 'CU', angleEn: 'low angle', expressionEn: 'jaw set, a held blink', charView: 'back', useConti: false, compositionEn: 'right third, back to camera', people: 1 }], locationMapEn: 'Camera on the road shoulder facing east; truck midground; mudflats background; light from screen left.' } } as never
    }
    const shrink = async (f: string) => f
    const r = await analyzeConti({ store, seq: 'S41', shotNos: ['0010', '0020', '0030'], runAi, shrink })
    expect(r).toEqual({ analyzed: ['0020', '0030'], locationMap: true })
    expect(calls).toHaveLength(1)
    expect(calls[0].images).toHaveLength(3) // 콘티 2 + 해수 시트 1 (중복 없이)
    expect(calls[0].prompt).toContain('- 0030: storyboard = image 3')
    expect(calls[0].prompt).toContain('@해수 (character sheet: image 2)')
    expect(calls[0].prompt).toMatch(/never emotion words/)
    expect(calls[0].prompt).toMatch(/LOCATION MAP/)
    const s = store.getSequence('S41')!
    expect(s.shots.find((x) => x.no === '0030')!.imageAnalysis).toMatchObject({ contiVersionId: 'cv-0030', shotSize: 'CU', charView: 'back', useConti: false, compositionEn: 'right third, back to camera' })
    expect(s.locationMapEn).toMatch(/road shoulder/)
    // 캐시: 같은 콘티면 호출 0
    expect(await analyzeConti({ store, seq: 'S41', shotNos: ['0020', '0030'], runAi, shrink })).toEqual({ analyzed: [], locationMap: false })
    expect(calls).toHaveLength(1)
    // 콘티가 바뀌면 그 샷만 다시, LOCATION MAP 은 이미 있으니 안 묻는다
    const shot = s.shots.find((x) => x.no === '0020')!
    await store.updateShot('S41', shot.id, { stages: { ...shot.stages, conti: { ...shot.stages.conti, currentVersionId: 'cv-new' } }, panels: [{ ...shot.panels[0], versions: { conti: [...shot.panels[0].versions.conti, { id: 'cv-new', n: 2, stage: 'conti', file: shot.panels[0].versions.conti[0].file, source: 'generated', createdAt: 2 }], image: [] } }] } as never)
    await analyzeConti({ store, seq: 'S41', shotNos: ['0020', '0030'], runAi, shrink })
    expect(calls).toHaveLength(2)
    expect(calls[1].prompt).toContain('- 0020:')
    expect(calls[1].prompt).not.toContain('- 0030:')
    expect(calls[1].prompt).not.toMatch(/LOCATION MAP/)
  })

  it('drift check compares a result with the sheet and summarizes in one line', async () => {
    const { store } = await withConti('drift')
    const ok: RunAi = async () => ({ data: { checks: [{ no: '0030', tag: '@해수', ok: true }] } }) as never
    const bad: RunAi = async () => ({ data: { checks: [{ no: '0030', tag: '@해수', ok: false, issueKo: '헤어가 시트보다 짧다', anchorFixEn: 'shoulder-length black hair tied back' }] } }) as never
    const results = [{ shotNo: '0030', file: 'EP01/Conti/S41/S41_0030_v1.png' }]
    expect(await driftCheck({ store, seq: 'S41', results, runAi: ok, shrink: async (f) => f })).toMatch(/^✅ 드리프트 확인 \(기존 이미지 1장 대조, 생성 0장\)/)
    expect(await driftCheck({ store, seq: 'S41', results, runAi: bad, shrink: async (f) => f })).toMatch(/⚠️ 0030 @해수: 헤어가 시트보다 짧다 → 앵커 제안/)
    expect(await driftCheck({ store, seq: 'S41', results: [{ shotNo: '0010', file: 'x.png' }], runAi: ok, shrink: async (f) => f })).toBeNull()
  })
})

describe('GPT (Codex) engine', () => {
  async function codexBin(dir: string) {
    const sh = join(dir, 'codex')
    await writeFile(sh, `#!/bin/sh\nexec "${process.execPath}" "${FAKE_CODEX}" "$@"\n`)
    await chmod(sh, 0o755)
    return sh
  }
  async function setupCodex(name: string, env: Record<string, string> = {}) {
    const { root, store } = await makeProject(name)
    const dir = await mkdtemp(join(tmpdir(), 'fakecx-'))
    const home = join(dir, 'home')
    const log = join(dir, 'calls.log')
    const codex = new RealCodexImage({ bin: await codexBin(dir), codexHome: home, env: { ...process.env, CODEX_HOME: home, FAKE_CODEX_LOG: log, ...env }, timeoutMs: 20_000 })
    const fakeDir = await mkdtemp(join(tmpdir(), 'fakehf-'))
    const cli = new RealHiggsfieldCli({ bin: await fakeBin(fakeDir), env: { ...process.env, FAKE_HF_DIR: fakeDir, FAKE_HF_URL: httpUrl } })
    const svc = new JobService({ store, cli, codex, pollMs: 30 })
    await svc.init()
    return { root, store, svc, home, log, fakeDir }
  }

  it('plans: engine=codex keeps prompts, refs and chain, swaps model and params', async () => {
    const { store } = await makeProject('cx-plan')
    await store.upsertAsset('EP01', { ...(await store.listAssets('EP01')).assets.find((a) => a.id === 'c1')!, soul: { id: 'soul-123', model: 'text2image_soul_v2', status: 'ready' } } as Asset)
    const hf = await planRequest({ store, models }, 'assets_generate', { ep: 'EP01', ids: ['@해수'] }, 'approved')
    const cx = await planRequest({ store, models }, 'assets_generate', { ep: 'EP01', ids: ['@해수'], engine: 'codex' }, 'approved')
    expect(hf.plans[0].model).toBe('text2image_soul_v2')
    expect(cx.plans.map((p) => p.model)).toEqual(Array(4).fill(CODEX_IMAGE_MODEL))
    expect(cx.plans.every((p) => p.engine === 'codex' && Object.keys(p.params).join() === 'aspect_ratio')).toBe(true)
    expect(cx.plans.map((p) => p.prompt)).toEqual(hf.plans.map((p) => p.prompt))
    expect(cx.plans.map((p) => p.dependsOn)).toEqual(hf.plans.map((p) => p.dependsOn))
    expect(cx.notes.join('\n')).toMatch(/GPT\(Codex\)/)
    expect(cx.notes.join('\n')).toMatch(/Soul ID/)
    // 프로젝트 기본값 → 인자 없이도 codex, 인자가 이긴다
    await store.updateProject({ defaults: { ...store.getProject().defaults, imageEngine: 'codex' } })
    expect(engineFor({ store, models }, {})).toBe('codex')
    expect(engineFor({ store, models }, { engine: 'higgsfield' })).toBe('higgsfield')
    // 파일럿 후속도 같은 엔진
    const pilot = await planRequest({ store, models }, 'conti_generate', { seq: 'S41', shots: ['0010', '0020'], style: 'sketch' }, 'pilot')
    expect(pilot.plans[0].engine).toBe('codex')
    expect(pilot.rest?.args.engine).toBe('codex')
  })

  it('safety refusals get a fix-it hint, other errors do not', async () => {
    const { refusalHint } = await import('./codex-image')
    expect(refusalHint('이미지 생성 요청이 안전 시스템에서 거부되어 이미지를 출력하지 못했습니다.')).toMatch(/안전 정책에 걸렸습니다/)
    expect(refusalHint('Your request was rejected by the safety system')).toMatch(/외형 칸/)
    expect(refusalHint('Invalid values: quality=ultra (allowed: low,medium)')).toBe('')
    expect(refusalHint(undefined)).toBe('')
  })

  it('instruction carries aspect, refs and the verbatim prompt; errors classify', () => {
    const t = codexImageInstruction({ prompt: 'A pencil storyboard frame.', refs: ['/p/a.png'], aspect: '16:9' })
    expect(t).toMatch(/exactly ONE image, wide landscape 16:9/)
    expect(t).toContain('referenced_image_paths')
    expect(t).toContain('["/p/a.png"]')
    expect(t).toContain('<<<\nA pencil storyboard frame.\n>>>')
    expect(classifyCodexError('unexpected status 401 Unauthorized')).toBe('auth')
    expect(classifyCodexError("You've hit your usage limit")).toBe('usage_limit')
  })

  it('asset chain via fake codex: sheet → plates with the sheet as referenced path, versions, no Higgsfield calls', async () => {
    const { root, store, svc, log, fakeDir } = await setupCodex('cx-chain')
    const r = await planRequest({ store, models }, 'assets_generate', { ep: 'EP01', ids: ['@해수'], engine: 'codex' }, 'approved')
    await svc.submit('req-cx', r.plans)
    const w = await svc.waitRequest('req-cx', 20_000)
    expect(w.jobs.map((j) => j.status)).toEqual(['done', 'done', 'done', 'done'])
    expect(w.jobs.every((j) => j.engine === 'codex' && /^codex:[0-9a-f-]{36}$/.test(j.remote?.jobId ?? ''))).toBe(true)
    const files = (await readdir(join(root, 'EP01', 'character', 'char'))).sort()
    expect(files).toEqual(['해수_Character_back_v1.png', '해수_Character_face_v1.png', '해수_Character_front_v1.png', '해수_Character_sheet_v1.png'])
    const a = (await store.listAssets('EP01')).assets.find((x) => x.id === 'c1')!
    expect(a.views.sheet[0]).toMatchObject({ w: 336, h: 189, source: 'generated' })
    const calls = (await readFile(log, 'utf8')).trim().split('\n').map((l) => JSON.parse(l))
    expect(calls).toHaveLength(4)
    expect(calls[0].args).toEqual(expect.arrayContaining(['exec', '--json', '-s', 'read-only', '-c', 'features.image_generation=true']))
    expect(calls[0].stdin).not.toContain('referenced_image_paths')
    expect(calls[1].stdin).toContain(join(root, 'EP01/character/char/해수_Character_sheet_v1.png'))
    await expect(readFile(join(fakeDir, 'calls.log'), 'utf8')).rejects.toThrow()
  })

  it('login missing → job fails with a Korean hint; usage limit too', async () => {
    const a = await setupCodex('cx-auth', { FAKE_CODEX_FAIL: 'auth' })
    const r = await planRequest({ store: a.store, models }, 'conti_generate', { seq: 'S41', shots: ['0010'], style: 'sketch', engine: 'codex' }, 'approved')
    await a.svc.submit('req-auth', r.plans)
    const w = await a.svc.waitRequest('req-auth', 10_000)
    expect(w.jobs[0].status).toBe('failed')
    expect(w.jobs[0].error).toMatch(/Codex 로그인이 필요합니다/)
    expect(a.store.getSequence('S41')!.shots[0].stages.conti.status).toBe('failed')
    const b = await setupCodex('cx-usage', { FAKE_CODEX_FAIL: 'usage' })
    const r2 = await planRequest({ store: b.store, models }, 'conti_generate', { seq: 'S41', shots: ['0010'], style: 'sketch', engine: 'codex' }, 'approved')
    await b.svc.submit('req-u', r2.plans)
    expect((await b.svc.waitRequest('req-u', 10_000)).jobs[0].error).toMatch(/사용 한도/)
  })

  it('restart recovers a finished codex image from the thread folder; concurrency stays ≤ 2', async () => {
    const { store } = await makeProject('cx-recover')
    const home = await mkdtemp(join(tmpdir(), 'cxhome-'))
    const cli = {} as never
    let live = 0
    let peak = 0
    const hang: CodexImageRunner = {
      generate: (rq) => {
        live++
        peak = Math.max(peak, live)
        rq.onThread?.(`T-${live}-${Math.random().toString(36).slice(2, 8)}`)
        return new Promise(() => {})
      },
      recover: async () => null,
    }
    const svcA = new JobService({ store, cli, codex: hang })
    await svcA.init()
    const r = await planRequest({ store, models }, 'conti_generate', { seq: 'S41', shots: ['0010', '0020', '0030'], style: 'sketch', engine: 'codex' }, 'approved')
    await svcA.submit('req-rc', r.plans)
    await new Promise((res) => setTimeout(res, 300))
    expect(peak).toBe(2)
    const running = svcA.list('req-rc').filter((j) => j.remote?.jobId)
    expect(running).toHaveLength(2)
    expect(store.getSequence('S41')!.shots[0].stages.conti.status).toBe('running')
    await svcA.stop()
    // 앱 재시작: 첫 작업의 결과만 폴더에 있다
    const t1 = running[0].remote!.jobId.slice(6)
    await mkdir(join(home, 'generated_images', t1), { recursive: true })
    await writeFile(join(home, 'generated_images', t1, 'exec-x.png'), PNG)
    const real = new RealCodexImage({ codexHome: home })
    const svcB = new JobService({ store, cli, codex: { generate: hang.generate, recover: (t) => real.recover(t) } })
    await svcB.init()
    const after = svcB.list('req-rc')
    expect(after.find((j) => j.id === running[0].id)!.status).toBe('done')
    expect(after.find((j) => j.id === running[1].id)!.status).toBe('unknown')
    expect(store.getSequence('S41')!.shots[0].panels[0].versions.conti[0].file).toBe('EP01/Conti/S41/S41_0010_v1.png')
  })
})

afterAll(async () => {
  // 임시 폴더는 OS 가 정리한다 — 생성된 개수만 확인
  expect(served).toBeGreaterThan(0)
  await rm(join(tmpdir(), 'conti-gen-never'), { force: true, recursive: true })
})

describe('에셋 한·영 맞추기 프롬프트', () => {
  it('koToEn: Korean is the source, current English kept for comparison, each field keeps its own format', async () => {
    const { koToEnPrompt, promptInput, KO_TO_EN_SCHEMA } = await import('./prompts/align')
    const p = koToEnPrompt({ tag: '@의현', kind: 'char', subkind: 'human', state: 'base', nameKo: '의현' }, [
      { field: 'anchorEn', ko: '흑발이 흐트러져 있다. 오른팔에 붕대.', en: '24yo lean young Korean man, short neat black hair.' },
      { field: 'voiceEn', ko: '"낮고 건조한 목소리"', en: '"Low dry voice."' },
    ])
    expect(p).toContain('100% matches the reference.')
    expect(p).toContain('voiceEn: A voice line')
    expect(p).not.toContain('masterProfileEn:')
    expect(promptInput<Array<{ field: string; koEdited: string; enCurrent: string }>>(p)).toEqual([
      { field: 'anchorEn', koEdited: '흑발이 흐트러져 있다. 오른팔에 붕대.', enCurrent: '24yo lean young Korean man, short neat black hair.' },
      { field: 'voiceEn', koEdited: '"낮고 건조한 목소리"', enCurrent: '"Low dry voice."' },
    ])
    const loc = koToEnPrompt({ tag: '@loc_도로_night', kind: 'loc', state: 'night', nameKo: '도로' }, [{ field: 'cameraAnchorEn', ko: '높은 앵글', en: '' }])
    expect(loc).toContain('state "night"')
    expect(loc).toContain('No CCTV or fisheye')
    expect(KO_TO_EN_SCHEMA.required).toEqual(['fields'])
  })

  it('enToKo: batches several assets and fields with ids', async () => {
    const { enToKoPrompt, promptInput } = await import('./prompts/align')
    const p = enToKoPrompt([
      { id: 'a1', tag: '@의현', field: 'masterProfileEn', en: 'Character acting as 의현. ...' },
      { id: 'a2', tag: '@loc_도로', field: 'anchorEn', en: 'A night road.' },
    ])
    expect(p).toContain('(레퍼런스와 100% 동일)')
    expect(promptInput<Array<{ id: string }>>(p)!.map((x: { id: string }) => x.id)).toEqual(['a1', 'a2'])
  })

  it('mergeKoEn: old split pairs become one — English takes facts from both (Korean wins), Korean translates the final English', async () => {
    const { mergeKoEnPrompt, promptInput, MERGE_KO_EN_SCHEMA } = await import('./prompts/align')
    const p = mergeKoEnPrompt([
      { id: 'a1', tag: '@해수', kind: 'char', field: 'anchorEn', ko: '흐트러진 단발, 오른팔 붕대', en: '28yo lean Korean woman, black bob. 100% matches the reference.' },
      { id: 'a2', tag: '@loc_도로', kind: 'loc', field: 'cameraAnchorEn', ko: '높은 앵글', en: 'eye level wide' },
    ])
    expect(p).toContain('Where they contradict, the Korean wins')
    expect(p).toContain('anchorEn (char): ONE sentence in the CINEDANCE anchor formula')
    expect(p).toContain('cameraAnchorEn (loc): A camera anchor')
    expect(promptInput<Array<{ id: string; ko: string }>>(p)!.map((x) => x.id)).toEqual(['a1', 'a2'])
    expect(MERGE_KO_EN_SCHEMA.properties.items.items.required).toEqual(['id', 'field', 'en', 'ko', 'changesKo'])
  })
})
