import { app, BrowserWindow, net, protocol, session, shell } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { Readable } from 'node:stream'
import { absPath } from '@conti/core'
import { registerIpc } from './ipc'
import { installLogging } from './log'
import { existsSync as existsSyncFs } from 'node:fs'

// 프로젝트 안 이미지를 렌더러가 <img src="conti-file://project/EP01/Conti/S41/x.png"> 로 본다. 루트 밖은 거부.
protocol.registerSchemesAsPrivileged([{ scheme: 'conti-file', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: false } }])

// 앱 이름 NYX — 데이터 폴더는 ~/Library/Application Support/NYX.
// 예전 개발 폴더(@conti/studio)만 있으면 그 자리를 그대로 쓴다 (옮기지 않음 — 다른 창이 쓰고 있을 수 있고, uv·음성 모델 1.5GB 를 다시 받지 않게).
app.setName('NYX')
if (process.env.CONTI_USER_DATA) app.setPath('userData', process.env.CONTI_USER_DATA)
else {
  const appData = app.getPath('appData')
  const nyx = join(appData, 'NYX')
  const old = join(appData, '@conti', 'studio')
  // Chromium 이 시작하자마자 NYX 폴더(캐시 등)를 만들어 버리므로 "폴더가 있나"가 아니라 "앱 데이터가 있나"로 판단한다
  const hasData = (d: string) => ['recent.json', 'settings.json', 'py-env'].some((f) => existsSyncFs(join(d, f)))
  app.setPath('userData', !hasData(nyx) && hasData(old) ? old : nyx)
}
installLogging()

// 한 대에서 NYX 는 하나만 (같은 프로젝트를 두 창이 동시에 쓰면 단일 writer 가 깨진다). 검증 실행은 예외.
const testRun = Object.keys(process.env).some((k) => k.startsWith('CONTI_E2E') || k === 'CONTI_SCREENSHOT')
if (!testRun && !app.requestSingleInstanceLock()) app.exit(0)
app.on('second-instance', () => {
  const w = BrowserWindow.getAllWindows()[0]
  if (w) {
    if (w.isMinimized()) w.restore()
    w.focus()
  }
})

// CONTI_SCREENSHOT=<png 경로> 로 띄우면 화면이 그려진 뒤 캡처해 저장하고 종료한다 (검증용).
const screenshotPath = process.env.CONTI_SCREENSHOT

let mainWindow: BrowserWindow | null = null
let ipcHandle: ReturnType<typeof registerIpc> | null = null

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1536,
    height: 1024,
    minWidth: 1100,
    minHeight: 700,
    title: 'NYX',
    backgroundColor: '#0f1115',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 18 },
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  })
  mainWindow = win
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null
  })

  win.once('ready-to-show', () => win.show())

  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL + (testRun ? '?test=1' : ''))
  } else {
    // CONTI_NAV=<항목> 으로 시작 화면을 고를 수 있다 (캡처용)
    const query: Record<string, string> = testRun ? { test: '1' } : {}
    if (process.env.CONTI_ONBOARDING) query.onboarding = '1'
    if (process.env.CONTI_NAV) query.nav = process.env.CONTI_NAV
    if (process.env.CONTI_SHOT) query.shot = process.env.CONTI_SHOT
    if (process.env.CONTI_SEQ) query.seq = process.env.CONTI_SEQ
    if (process.env.CONTI_LAB) query.lab = '1'
    if (process.env.CONTI_EXPAND) query.expand = '1' // 캡처용: 에셋 카드 모두 펼침
    if (process.env.CONTI_VIEW) query.view = process.env.CONTI_VIEW // 캡처용: 에셋 이미지 크게 보기 (@태그:뷰)
    if (process.env.CONTI_E2E_ASSET_SEQS || process.env.CONTI_E2E_REVIEW) Object.assign(query, { nav: 'Assets' })
    if (process.env.CONTI_E2E_LOOK) Object.assign(query, { nav: 'Sources' })
    if (process.env.CONTI_E2E_MULTI) Object.assign(query, { nav: 'Conti' })
    if (process.env.CONTI_E2E_R6) Object.assign(query, { nav: 'Assets' })
    if (process.env.CONTI_E2E_SHOTEDIT || process.env.CONTI_E2E_MERGE || process.env.CONTI_E2E_WATCH) Object.assign(query, { nav: 'Conti' })
    if (process.env.CONTI_E2E_ASSETCLICK) Object.assign(query, { nav: 'Assets' })
    if (process.env.CONTI_E2E_ASSET_EDIT) Object.assign(query, { nav: 'Assets' }) // 에셋 화면 (카드는 접힌 채로 시작)
    if (process.env.CONTI_VIDEO_UI) query.video = '1'
    if (process.env.CONTI_SETTINGS) query.settings = process.env.CONTI_SETTINGS
    void win.loadFile(join(__dirname, '../renderer/index.html'), Object.keys(query).length ? { query } : undefined)
  }

  // CONTI_E2E_PROMPT: 화면이 뜬 뒤 AI 에 한 턴 보내고 결과를 CONTI_E2E_OUT 에 JSON 으로 저장, 캡처 후 종료
  const e2ePrompt = process.env.CONTI_E2E_PROMPT
  if (e2ePrompt) {
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          const r = await ipcHandle!.e2e(e2ePrompt, process.env.CONTI_E2E_SEQ)
          await writeFile(process.env.CONTI_E2E_OUT ?? '/tmp/conti-e2e.json', JSON.stringify(r, null, 2))
        } catch (e) {
          await writeFile(process.env.CONTI_E2E_OUT ?? '/tmp/conti-e2e.json', JSON.stringify({ error: String(e) }))
        }
        if (screenshotPath) {
          await new Promise((r) => setTimeout(r, 800))
          const img = await win.webContents.capturePage()
          await writeFile(screenshotPath, img.toPNG())
        }
        app.quit()
      }, 2500)
    })
  } else if (process.env.CONTI_E2E_IMPORT) {
    // 시나리오 가져오기 표: 전체 해제 → 0 체크 → 2 체크 → Shift+4 (2~4) → 1 을 앞 씬에 합치기 → 커밋
    // 기대: 시퀀스 4개(0,2,3,4), 0 에 1 이 합쳐져 lineEnd 가 늘고, 해제된 5 이후는 어디에도 안 붙는다. (CONTI_NAV=Sources 로 띄운다)
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const out = process.env.CONTI_E2E_OUT ?? '/tmp/conti-import.json'
        const js = (c: string) => win.webContents.executeJavaScript(c)
        const wait = (ms: number) => new Promise((res) => setTimeout(res, ms))
        const r: Record<string, unknown> = {}
        const count = () => js(`document.querySelector('[data-testid=import-count]')?.textContent ?? ''`)
        const commitText = () => js(`document.querySelector('[data-testid=import-commit]')?.textContent ?? ''`)
        const box = (i: number, shift = false) =>
          js(`(() => { const c = document.querySelector('tr[data-row="${i}"] input[type=checkbox]'); if (!c) return false; c.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: ${shift} })); return true })()`)
        try {
          await js(`(() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent.trim() === '시나리오 가져오기'); b?.click(); return !!b })()`)
          for (let i = 0; i < 40 && !(await js(`!!document.querySelector('[data-testid=import-all]')`)); i++) await wait(250)
          r.initial = { count: await count(), button: await commitText() }
          await js(`document.querySelector('[data-testid=import-none]').click()`)
          await wait(150)
          r.afterNone = { count: await count(), button: await commitText(), disabled: await js(`document.querySelector('[data-testid=import-commit]').disabled`) }
          await box(0)
          await box(2)
          await wait(100)
          await box(4, true)
          await wait(150)
          r.afterRange = { count: await count(), checked: await js(`[...document.querySelectorAll('tbody tr')].slice(0, 7).map(tr => tr.querySelector('input[type=checkbox]').checked)`) }
          // 5 는 해제 상태 → 6 의 합치기 버튼은 비활성이어야 한다
          r.mergeAfterExcludedDisabled = await js(`document.querySelector('[data-testid=merge-6]')?.disabled`)
          await js(`document.querySelector('[data-testid=merge-1]').click()`)
          await wait(150)
          r.afterMerge = { count: await count(), button: await commitText(), label: await js(`document.querySelector('tr[data-row="1"]')?.textContent.slice(0, 40)`) }
          const seqs: string[] = await js(`[0,2,3,4].map(i => document.querySelector('tr[data-row="' + i + '"] input:not([type])')?.value ?? document.querySelectorAll('tr[data-row="' + i + '"] input')[1].value)`)
          r.expectSeqs = seqs
          if (screenshotPath) await writeFile(screenshotPath, (await win.webContents.capturePage()).toPNG())
          await js(`document.querySelector('[data-testid=import-commit]').click()`)
          await wait(1500)
          const made = seqs.map((q) => ipcHandle!.storeSnapshot(q)).filter(Boolean)
          r.made = made.map((m) => ({ seq: m!.seq, lines: [m!.source?.lineStart, m!.source?.lineEnd] }))
          r.total = (await ipcHandle!.sequenceCount?.()) ?? null
          // 목록 유지: 표가 그대로 있고 만든 씬(합친 씬 포함)은 표시된다
          r.afterCommit = await js(`({
            table: !!document.querySelector('[data-testid=import-commit]'),
            banner: document.querySelector('[data-testid=made-banner]')?.textContent?.slice(0, 40) ?? null,
            madeRows: [...document.querySelectorAll('tr[data-made]')].map(tr => tr.dataset.row + ':' + tr.dataset.made),
            count: document.querySelector('[data-testid=import-count]')?.textContent,
          })`)
          if (process.env.CONTI_E2E_SHOTDIR) await writeFile(join(process.env.CONTI_E2E_SHOTDIR, 'import_after_commit.png'), (await win.webContents.capturePage()).toPNG())
          // 다른 화면에 갔다 오면 다시 열린다
          await js(`[...document.querySelectorAll('button')].find(x => x.textContent.trim() === 'Storyboard')?.click()`)
          await wait(500)
          await js(`[...document.querySelectorAll('button')].find(x => x.textContent.trim() === 'Sources')?.click()`)
          for (let i = 0; i < 40 && !(await js(`!!document.querySelector('tr[data-made]')`)); i++) await wait(250)
          r.reopened = await js(`({ madeRows: document.querySelectorAll('tr[data-made]').length, checked: [...document.querySelectorAll('tbody tr input[type=checkbox]')].filter(c => c.checked).length })`)
          // 두 번째: 남은 씬 중 6·7 번 행만 만든다
          await box(6)
          await box(7)
          await wait(150)
          r.second = { button: await commitText() }
          await js(`document.querySelector('[data-testid=import-commit]').click()`)
          for (let i = 0; i < 40 && (await js(`document.querySelectorAll('tr[data-made]').length`)) < 7; i++) await wait(250)
          r.totalAfterSecond = (await ipcHandle!.sequenceCount?.()) ?? null
          r.madeAfterSecond = await js(`document.querySelectorAll('tr[data-made]').length`)
          // 표를 닫으면 가져온 시나리오 목록
          await js(`document.querySelector('[data-testid=import-close]').click()`)
          await wait(400)
          r.sourceList = await js(`document.querySelector('[data-testid=source-list]')?.innerText.slice(0, 120) ?? null`)
        } catch (e) {
          r.error = String((e as Error).stack ?? e)
        }
        await writeFile(out, JSON.stringify(r, null, 2))
        app.quit()
      }, 2500)
    })
  } else if (process.env.CONTI_E2E_ASSET_EDIT) {
    // 에셋 카드 한글 우선: 펼치면 영문 → 한글 자동 번역 / [EN] 펼치기 / 어긋난 외형 → [한글대로 영문 맞추기] → 바뀐 점 → 저장
    // / [수정]에서 Voice 한글 고치기 → 저장(영문 반영) → 바뀐 점 → 이대로 저장. CONTI_FAKE_ANALYSIS 면 AI 는 고정 응답
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const out = process.env.CONTI_E2E_OUT ?? '/tmp/conti-asset-edit.json'
        const shots = process.env.CONTI_E2E_SHOTDIR
        const js = (c: string) => win.webContents.executeJavaScript(c)
        const wait = (ms: number) => new Promise((res) => setTimeout(res, ms))
        const until = async (cond: string, ms: number) => {
          for (let t = 0; t < ms; t += 250) {
            if (await js(cond)) return true
            await wait(250)
          }
          return false
        }
        const snap = async (name: string) => shots && writeFile(join(shots, `${name}.png`), (await win.webContents.capturePage()).toPNG())
        const type = (testid: string, v: string) =>
          js(`(() => { const el = document.querySelector('[data-testid=${testid}]'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, ${JSON.stringify(v)}); el.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
        const text = (sel: string) => js(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`)
        const click = (testid: string) => js(`(() => { const b = document.querySelector('[data-testid=${testid}]'); if (!b) return false; b.click(); return true })()`)
        const r: Record<string, unknown> = {}
        const state = (f: string) => js(`document.querySelector('[data-pair=${f}]')?.dataset.state ?? null`)
        const onDisk = async () => {
          const root = ipcHandle!.currentRoot()!
          const { readFile } = await import('node:fs/promises')
          return JSON.parse(await readFile(join(root, '.conti/assets.json'), 'utf8')).assets[0] as Record<string, unknown>
        }
        try {
          // 1) 화면만 열어도(카드 접힘) 자동 맞춤: 예전 외형은 합쳐서 하나로, 한글 없는 Voice·프로필은 번역
          for (let t = 0; t < 120000; t += 500) {
            const a = (await onDisk()) as { koSync?: Record<string, unknown> }
            if (a.koSync && ['anchorEn', 'voiceEn', 'masterProfileEn'].every((k) => a.koSync![k])) break
            await wait(500)
          }
          const a0 = await onDisk()
          r.reconciledCollapsed = { anchorEn: String(a0.anchorEn).slice(0, 70), descriptionKo: String(a0.descriptionKo).slice(0, 70), voiceKo: String(a0.voiceKo).slice(0, 50), synced: Object.keys((a0.koSync as object) ?? {}) }
          await js(`document.querySelector('[data-asset] button').click()`)
          await until(`!!document.querySelector('[data-testid=asset-detail]')`, 3000)
          await wait(300)
          r.view = {
            anchorNote: await text('[data-testid=note-anchorEn]'),
            warnings: await js(`document.querySelectorAll('[data-testid^=ko-off]').length`),
            states: await js(`[...document.querySelectorAll('[data-pair]')].map((d) => d.dataset.pair + '=' + d.dataset.state)`),
          }
          await snap('asset_ko_view')
          if (process.env.CONTI_E2E_ASSET_VIEWONLY) throw new Error('view-only')
          // 2) KR ↔ EN 토글
          await click('lang-voiceEn')
          await wait(150)
          r.toggleEn = { button: await text('[data-testid=lang-voiceEn]'), lang: await js(`document.querySelector('[data-testid=text-voiceEn]').dataset.lang`) }
          await click('lang-voiceEn')
          await wait(150)
          r.toggleKo = { button: await text('[data-testid=lang-voiceEn]'), lang: await js(`document.querySelector('[data-testid=text-voiceEn]').dataset.lang`) }
          // 3) 글자를 눌러 한글 고치기 → 영문 자동 → 바뀐 점
          await click('text-voiceEn')
          await until(`!!document.querySelector('[data-testid=inline-voiceKo]')`, 3000)
          await type('inline-voiceKo', process.env.CONTI_E2E_ASSET_VOICE_KO ?? '"20대 후반 여성. 낮고 건조한 목소리, 화가 나면 오히려 느려진다."')
          await js(`document.querySelector('[data-testid=inline-voiceKo]').blur()`)
          r.voiceSaved = await until(`!!document.querySelector('[data-testid=note-voiceEn]')`, 120000)
          r.voiceNote = await text('[data-testid=note-voiceEn]')
          r.voiceState = await state('voiceEn')
          await snap('asset_voice_edited')
          // 4) 자동 맞춤 되돌리기 → 예전 영문 + 그 영문에서 다시 옮긴 한글 (둘이 갈리지 않음)
          await click('undo-anchorEn')
          r.anchorUndone = await until(`!document.querySelector('[data-testid=note-anchorEn]') && document.querySelector('[data-pair=anchorEn]')?.dataset.state === 'synced'`, 60000)
          const a1 = await onDisk()
          r.afterUndo = { anchorEn: String(a1.anchorEn).slice(0, 70), descriptionKo: String(a1.descriptionKo).slice(0, 70) }
          // 5) 이름 바로 고치기
          await click('name-text')
          await until(`!!document.querySelector('[data-testid=inline-nameKo]')`, 3000)
          await type('inline-nameKo', '해수(형사)')
          await js(`document.querySelector('[data-testid=inline-nameKo]').blur()`)
          await until(`(document.querySelector('[data-testid=name-text]')?.textContent ?? '') === '해수(형사)'`, 4000)
          r.name = await text('[data-testid=name-text]')
          await snap('asset_saved')
        } catch (e) {
          r.error = String((e as Error).stack ?? e)
        }
        await writeFile(out, JSON.stringify(r, null, 2))
        app.quit()
      }, 2500)
    })
  } else if (process.env.CONTI_E2E_WATCH) {
    // 이미지 탭을 가만히 두고 표가 저절로 펼쳐졌다 접혔다 하는지 본다 (200ms 마다 표 높이·펼친 칸·스크롤)
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const out = process.env.CONTI_E2E_OUT ?? '/tmp/conti-watch.json'
        const js = (c: string) => win.webContents.executeJavaScript(c)
        const wait = (ms: number) => new Promise((res) => setTimeout(res, ms))
        const r: Record<string, unknown> = {}
        try {
          await js(`[...document.querySelectorAll('header button')].find(b => b.textContent.trim() === 'S41')?.click()`)
          await wait(1500)
          await js(`document.querySelector('[data-picture-tab=image]')?.click()`)
          const sample = () => js(`(() => { const t = document.querySelector('table'); const sec = t?.closest('section'); return [Math.round(sec?.getBoundingClientRect().height ?? 0), !!document.querySelector('[data-testid=shot-detail-row]'), document.querySelectorAll('[data-shot-row]').length, Math.round(document.querySelector('[data-testid=group-controls]')?.getBoundingClientRect().height ?? -1), Math.round(document.querySelector('[data-testid=shot-preview]')?.getBoundingClientRect().height ?? -1)].join('|') })()`)
          const seq: string[] = []
          for (let i = 0; i < 30; i++) {
            seq.push(await sample())
            await wait(200)
          }
          r.idle = seq
          await js(`document.querySelector('[data-shot-row="0030"]').click()`)
          const seq2: string[] = []
          for (let i = 0; i < 20; i++) {
            seq2.push(await sample())
            await wait(150)
          }
          r.afterClick = seq2
        } catch (e) {
          r.error = String((e as Error).stack ?? e)
        }
        await writeFile(out, JSON.stringify(r, null, 1))
        app.quit()
      }, 2500)
    })
  } else if (process.env.CONTI_E2E_WEB) {
    // 팀 서버: 켜기(관리자 처음 만들기) → 계정 → HTTP 권한·파일·업로드·SSE → 두 번째 창(브라우저처럼, preload 없음)으로 로그인해 같은 프로젝트 보기
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const out = process.env.CONTI_E2E_OUT ?? '/tmp/conti-web.json'
        const shots = process.env.CONTI_E2E_SHOTDIR
        const r: Record<string, unknown> = {}
        const wait = (ms: number) => new Promise((res) => setTimeout(res, ms))
        let web: BrowserWindow | null = null
        try {
          const { dispatch, OWNER } = await import('./rpc')
          const root = ipcHandle!.currentRoot()!
          const started = (await dispatch(OWNER, 'team:start', [{ port: 0, admin: { name: '관리자', password: 'admin1' } }])) as { port: number; urls: string[] }
          const base = `http://127.0.0.1:${started.port}`
          r.urls = started.urls.length
          await dispatch(OWNER, 'team:addUser', [{ name: '김작업', password: 'pw1234', role: 'worker' }])
          await dispatch(OWNER, 'team:addUser', [{ name: '이검수', password: 'pw1234', role: 'reviewer' }])
          const post = (path: string, body: unknown, cookie?: string, extra: Record<string, string> = { 'x-nyx': '1' }) =>
            fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...extra, ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) })
          const login = async (name: string) => {
            const res = await post('/api/login', { name, password: 'pw1234' })
            return (res.headers.get('set-cookie') ?? '').split(';')[0]
          }
          const rpc = async (cookie: string, ch: string, ...args: unknown[]) => {
            const res = await post(`/rpc/${ch}`, { args }, cookie)
            return { status: res.status, body: (await res.json()) as { value?: unknown; error?: string } }
          }
          r.noSession = [(await fetch(base + '/api/me')).status, (await post('/rpc/sequence:list', { args: [] })).status, (await post('/api/login', { name: 'x', password: 'y' }, undefined, {})).status]
          r.badLogin = (await post('/api/login', { name: '김작업', password: 'wrong' })).status
          const kim = await login('김작업')
          const lee = await login('이검수')
          r.recent = ((await rpc(kim, 'project:recent')).body.value as Array<{ title: string }>).map((x) => x.title)
          r.open = (await rpc(kim, 'project:openPath', root)).status
          r.seqs = ((await rpc(kim, 'sequence:list')).body.value as unknown[]).length
          r.localOnly = (await rpc(kim, 'video:pick', 'files')).status
          r.notShared = (await rpc(kim, 'project:openPath', '/tmp')).status
          // 파일: Range 206, 프로젝트 밖은 막힘
          const seq = ipcHandle!.storeSnapshot('S41')!
          const img = seq.shots.flatMap((x) => x.panels.flatMap((p) => p.versions.image))[0]?.file
          const ranged = await fetch(`${base}/files/${img.split('/').map(encodeURIComponent).join('/')}`, { headers: { cookie: kim, range: 'bytes=0-99' } })
          r.range = [ranged.status, (await ranged.arrayBuffer()).byteLength]
          r.escape = (await fetch(`${base}/files/..%2F..%2F..%2Fetc%2Fpasswd`, { headers: { cookie: kim } })).status
          // 검수자: 고치기 막힘, 승인은 됨
          await rpc(lee, 'project:openPath', root)
          const lib = (await rpc(kim, 'assets:list', 'EP01')).body.value as Array<{ id: string; nameKo: string }>
          r.reviewerEdit = (await rpc(lee, 'assets:update', 'EP01', lib[0].id, { nameKo: 'x' })).status
          r.reviewerApprove = (await rpc(lee, 'sequence:setApproval', 'S41', [seq.shots[0].id], 'image', true)).status
          // SSE: 검수자 브라우저가 작업자의 편집을 실시간으로 받는다
          const ac = new AbortController()
          const events: string[] = []
          void fetch(base + '/events', { headers: { cookie: lee }, signal: ac.signal })
            .then(async (res) => {
              const reader = res.body!.getReader()
              for (;;) {
                const { value, done } = await reader.read()
                if (done) break
                events.push(new TextDecoder().decode(value))
              }
            })
            .catch(() => {})
          await wait(300)
          r.workerEdit = (await rpc(kim, 'assets:update', 'EP01', lib[0].id, { nameKo: lib[0].nameKo + ' (팀)' })).status
          await wait(500)
          ac.abort()
          r.sse = events.join('').includes('"ch":"store:change"') && events.join('').includes('"type":"assets"')
          const hist = (await readFile(join(root, '.conti/asset-history.ndjson'), 'utf8')).trim().split('\n')
          r.historyBy = JSON.parse(hist[hist.length - 1]).userName
          await rpc(kim, 'assets:update', 'EP01', lib[0].id, { nameKo: lib[0].nameKo })
          // 업로드 → 시나리오 미리보기
          const up = await fetch(`${base}/upload?name=${encodeURIComponent('짧은 대본.txt')}`, { method: 'POST', headers: { cookie: kim, 'x-nyx': '1' }, body: '1. 바닷가 - 낮\n\n수아가 걷는다.\n\n2. 거리 - 밤\n\n의현이 달린다.\n' })
          const upj = (await up.json()) as { rel: string }
          const prev = await rpc(kim, 'screenplay:importUpload', upj.rel)
          r.upload = [up.status, prev.status, ((prev.body.value as { scenes?: unknown[] })?.scenes ?? []).length]
          r.static = (await (await fetch(base + '/')).text()).includes('/assets/web-')
          // 두 번째 창 — 브라우저처럼 (preload 없음) 로그인 → 공유 프로젝트 → 샷 표
          web = new BrowserWindow({ width: 1400, height: 900, show: false, webPreferences: { sandbox: true, contextIsolation: true } })
          await web.loadURL(base + '/')
          const wjs = (c: string) => web!.webContents.executeJavaScript(c)
          const until = async (cond: string, ms: number) => {
            for (let t = 0; t < ms; t += 200) {
              if (await wjs(cond).catch(() => false)) return true
              await wait(200)
            }
            return false
          }
          r.loginForm = await until(`!!document.querySelector('[data-testid=web-login]')`, 6000)
          await wjs(`(() => { const set = (sel, v) => { const el = document.querySelector(sel); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })) }; set('[data-testid=web-login-name]', '김작업'); set('[data-testid=web-login-password]', 'pw1234'); return true })()`)
          await wait(200)
          await wjs(`document.querySelector('[data-testid=web-login-submit]').click()`)
          // 위에서 이 세션 말고 다른 세션으로 프로젝트를 열었으니 새 세션은 시작 화면에서 고른다
          r.startList = await until(`[...document.querySelectorAll('button')].some(b => b.textContent.includes('고래별'))`, 8000)
          await wjs(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('고래별'))?.click()`)
          r.webUser = await until(`!!document.querySelector('[data-testid=web-user]')`, 8000)
          await wjs(`[...document.querySelectorAll('nav button')].find(b => b.title === 'Storyboard / Image')?.click()`)
          await wait(400)
          await wjs(`[...document.querySelectorAll('header button')].find(b => b.textContent.trim() === 'S41')?.click()`)
          r.webRows = await until(`document.querySelectorAll('[data-shot-row]').length > 10`, 8000)
          r.webImg = await wjs(`[...document.querySelectorAll('img')].map(i => i.getAttribute('src')).find(s => s && s.startsWith('/files/')) ?? null`)
          await wait(800)
          r.webImgLoaded = await wjs(`[...document.querySelectorAll('img')].some(i => (i.getAttribute('src') ?? '').startsWith('/files/') && i.naturalWidth > 0)`)
          if (shots) await writeFile(join(shots, 'web.png'), (await web.webContents.capturePage()).toPNG())
          r.status = await dispatch(OWNER, 'team:status', [])
        } catch (e) {
          r.error = String((e as Error).stack ?? e)
        }
        web?.destroy()
        await writeFile(out, JSON.stringify(r, null, 2))
        app.quit()
      }, 2500)
    })
  } else if (process.env.CONTI_E2E_MERGE) {
    // Storyboard / Image 한 화면: 종류를 바꾸면 그 컷 그림이 보드 ↔ 이미지로(기록은 남음), Image 의 '영상' 체크 → Video 에 그 컷만, 끝 컷 입력 묶기, 이미지 모델 기본값, Video 레퍼런스 직접 고르기
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const out = process.env.CONTI_E2E_OUT ?? '/tmp/conti-merge.json'
        const shots = process.env.CONTI_E2E_SHOTDIR
        const js = (c: string) => win.webContents.executeJavaScript(c)
        const wait = (ms: number) => new Promise((res) => setTimeout(res, ms))
        const until = async (cond: string, ms: number) => {
          for (let t = 0; t < ms; t += 200) {
            if (await js(cond)) return true
            await wait(200)
          }
          return false
        }
        const snap = async (name: string) => shots && writeFile(join(shots, `${name}.png`), (await win.webContents.capturePage()).toPNG())
        const pick = (sel: string, v: string) => js(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, ${JSON.stringify(v)}); el.dispatchEvent(new Event('change', { bubbles: true })); return true })()`)
        const type = (sel: string, v: string) => js(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(v)}); el.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
        const nav = (title: string) => js(`[...document.querySelectorAll('nav button')].find(b => b.title === ${JSON.stringify(title)})?.click()`)
        const rows = () => js(`[...document.querySelectorAll('[data-shot-row]')].map(e => e.dataset.shotRow)`)
        const { readFile } = await import('node:fs/promises')
        const seqJson = async () => JSON.parse(await readFile(join(ipcHandle!.currentRoot()!, '.conti/episodes/EP01/sequences/S41.json'), 'utf8'))
        const shot = async (no: string) => ((await seqJson()).shots as Array<Record<string, unknown> & { no: string }>).find((x) => x.no === no)!
        const r: Record<string, unknown> = {}
        try {
          await js(`[...document.querySelectorAll('header button')].find(b => b.textContent.trim() === 'S41')?.click()`)
          await until(`!!document.querySelector('[data-shot-row="0040"]')`, 6000)
          r.nav = await js(`[...document.querySelectorAll('nav button')].map(b => b.title).filter(Boolean)`)
          // 사이드바 접기 → 펼치기 버튼이 가려지지 않고(창 버튼·본문 아래) 눌린다, 제목은 창 버튼 오른쪽
          {
            await js(`document.querySelector('[data-testid=sidebar-toggle]').click()`)
            await wait(400)
            r.sidebarCollapsed = await js(`(() => { const b = document.querySelector('[data-testid=sidebar-toggle]'); const q = b.getBoundingClientRect(); const top = document.elementFromPoint(q.x + q.width / 2, q.y + q.height / 2); return { width: document.querySelector('aside').getBoundingClientRect().width, hit: b.contains(top), btnTop: Math.round(q.y), titleX: Math.round(document.querySelector('main header > div').getBoundingClientRect().x) } })()`)
            await snap('sidebar-collapsed')
            await js(`document.querySelector('[data-testid=sidebar-toggle]').click()`)
            await wait(400)
            r.sidebarReopened = await js(`document.querySelector('aside').getBoundingClientRect().width`)
          }
          // P2: 같은 처리기를 원격(웹) 사용자로 — 기록에 이름, PC 전용 기능은 막힘
          {
            const { dispatch } = await import('./rpc')
            const remote = { userId: 'u-kim', userName: '김작업', role: 'worker' as const, local: false, projectRoot: ipcHandle!.currentRoot() }
            const seqs = (await dispatch(remote, 'sequence:list', [])) as unknown[]
            const blocked = await dispatch(remote, 'project:openPath', ['/tmp']).then(() => 'allowed', (e: { status?: number }) => e.status)
            const missing = await dispatch(remote, 'no:such', []).then(() => 'ok', (e: { status?: number }) => e.status)
            const lib = JSON.parse(await readFile(join(ipcHandle!.currentRoot()!, '.conti/assets.json'), 'utf8')).assets as Array<{ id: string; nameKo: string }>
            await dispatch(remote, 'assets:update', ['EP01', lib[0].id, { nameKo: lib[0].nameKo + ' (원격)' }])
            const hist = (await readFile(join(ipcHandle!.currentRoot()!, '.conti/asset-history.ndjson'), 'utf8')).trim().split('\n')
            const last = JSON.parse(hist[hist.length - 1])
            r.rpc = { seqs: seqs.length, blocked, missing, by: [last.userId, last.userName] }
            await dispatch(remote, 'assets:update', ['EP01', lib[0].id, { nameKo: lib[0].nameKo }])
          }
          r.tabs = await js(`[...document.querySelectorAll('[data-picture-tab]')].map(b => b.textContent + (b.className.includes('bg-accent') ? '*' : ''))`)
          r.imageRows = (await rows()).length
          r.imageMake = await js(`document.querySelector('[data-testid=make-by-kind]')?.textContent`)
          r.kindColumn = await js(`!!document.querySelector('[data-testid=row-kind]')`)
          r.timelineOnImage = await js(`document.querySelectorAll('button[data-shot]').length`)
          // 0010 = 스케치 + 이미지 둘 다 있는 컷 → 이미지 탭에서 보드 기록이 보임
          await js(`document.querySelector('[data-shot-row="0010"]').click()`)
          await wait(600)
          r.boardHistoryOnImage = await js(`document.querySelectorAll('[data-testid=kind-history-conti] button').length`)
          await snap('tab-image')
          // 이미지 모델 기본값
          r.modelPicked = await pick('[data-testid=image-model-default]', 'nano')
          await wait(600)
          r.imageModel = JSON.parse(await readFile(join(ipcHandle!.currentRoot()!, '.conti/project.json'), 'utf8')).defaults.imageModel
          // 영상 전체 선택 → 전체 해제 → 0020, 0030 만
          await js(`document.querySelector('[data-testid=video-all-btn]').click()`)
          await wait(2500)
          r.allSent = ((await seqJson()).shots as Array<{ toVideo?: boolean; deleted?: boolean }>).filter((x) => !x.deleted && x.toVideo).length
          await js(`document.querySelector('[data-testid=video-all-btn]').click()`)
          await wait(2500)
          r.noneSent = ((await seqJson()).shots as Array<{ toVideo?: boolean; deleted?: boolean }>).filter((x) => !x.deleted && x.toVideo).length
          for (const no of ['0020', '0030']) await js(`document.querySelector('[data-shot-row="${no}"] [data-testid=row-video]').click()`)
          await wait(800)
          r.toVideo = [(await shot('0020')).toVideo, (await shot('0030')).toVideo, (await shot('0040')).toVideo ?? false]
          r.headerCheckbox = await js(`!!document.querySelector('thead input[type=checkbox]')`)
          r.lengthBadge = await js(`document.body.innerText.includes('길이 추정')`)
          // 스토리보드 탭: 같은 컷들, 스케치, 시트·타임라인
          await js(`document.querySelector('[data-picture-tab=board]').click()`)
          await wait(700)
          r.boardRows = (await rows()).length
          r.boardMake = await js(`document.querySelector('[data-testid=make-by-kind]')?.textContent`)
          r.boardView = await js(`!!document.querySelector('[data-testid=shot-detail]') && !!document.querySelector('[data-conti-tab=sheet]')`)
          r.timelineOnBoard = await js(`document.querySelectorAll('button[data-shot]').length`)
          r.videoColOnBoard = await js(`!!document.querySelector('[data-testid=row-video]')`)
          r.boardAllToImageGone = await js(`!document.querySelector('[data-testid=board-all-to-image]') && !!document.querySelector('[data-testid=video-all-btn]')`)
          // 스토리보드 탭에서 0060 하나만 영상으로 → 이미지 탭에도 같은 체크 → 다시 해제
          await js(`document.querySelector('[data-shot-row="0060"] [data-testid=row-video]').click()`)
          await wait(800)
          r.boardSent = [(await shot('0060')).toVideo ?? false, (await shot('0070')).toVideo ?? false]
          await js(`document.querySelector('[data-shot-row="0060"] [data-testid=row-video]').click()`)
          await wait(800)
          // 보드 → 이미지로 보내기 (0010: 이미지 v1·v2 가 있음 → v3 로 쌓임, 지워지지 않음)
          const imgCount = async () => ((await shot('0010')).panels as Array<{ versions: { image: unknown[] } }>)[0].versions.image.length
          r.imagesBefore = await imgCount()
          await js(`document.querySelector('[data-shot-row="0010"] [data-testid=row-to-image]').click()`)
          await wait(900)
          r.imagesAfter = await imgCount()
          r.toImageNote = await js(`document.querySelector('[data-testid=to-image-note]')?.textContent ?? null`)
          // 경계 끌기 — 실제 마우스로
          const H = (dir: string) => `[data-testid=split-pane][data-dir=${dir}] > [data-testid=split-handle]`
          const dragBy = async (sel: string, dx: number, dy: number) => {
            const b = await js(`(() => { const h = document.querySelector('${sel}').getBoundingClientRect(); return { x: Math.round(h.left + h.width / 2), y: Math.round(h.top + h.height / 2) } })()`)
            win.webContents.sendInputEvent({ type: 'mouseDown', x: b.x, y: b.y, button: 'left', clickCount: 1 })
            for (let k = 1; k <= 8; k++) {
              win.webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(b.x + (dx * k) / 8), y: Math.round(b.y + (dy * k) / 8), button: 'left' })
              await wait(30)
            }
            win.webContents.sendInputEvent({ type: 'mouseUp', x: b.x + dx, y: b.y + dy, button: 'left', clickCount: 1 })
            await wait(300)
          }
          const clickAt = async (sel: string) => {
            const b = await js(`(() => { const h = document.querySelector('${sel}').getBoundingClientRect(); return { x: Math.round(h.left + h.width / 2), y: Math.round(h.top + h.height / 2) } })()`)
            win.webContents.sendInputEvent({ type: 'mouseDown', x: b.x, y: b.y, button: 'left', clickCount: 1 })
            win.webContents.sendInputEvent({ type: 'mouseUp', x: b.x, y: b.y, button: 'left', clickCount: 1 })
            await wait(300)
          }
          const rowRatio = () => js(`(() => { const p = document.querySelector('[data-testid=split-pane][data-dir=row]').getBoundingClientRect(); const h = document.querySelector('${H('row')}').getBoundingClientRect(); return Math.round(((h.left - p.left) / p.width) * 100) })()`)
          r.splitBefore = await rowRatio()
          await dragBy(H('row'), -200, 0)
          r.splitAfter = await rowRatio()
          r.splitSaved = await js(`localStorage.getItem('split.storyboard')`)
          // 왼쪽 끝까지 → 표가 닫힘, 막대 누르면 다시 열림
          await dragBy(H('row'), -2000, 0)
          r.listClosed = await js(`document.querySelector('${H('row')}').dataset.closed ?? null`)
          r.tableVisible = await js(`!!document.querySelector('table')?.offsetParent`)
          await clickAt(H('row'))
          r.listReopened = !(await js(`!!document.querySelector('${H('row')}').dataset.closed`))
          // 타임라인: 아래 끝까지 → 닫힘, 다시 열기, 위로 끌어 키우기
          const tl = () => js(`Math.round(document.querySelector('button[data-shot]')?.closest('section')?.getBoundingClientRect().height ?? 0)`)
          r.timelineH0 = await tl()
          await dragBy(H('col'), 0, -120)
          r.timelineH1 = await tl()
          await dragBy(H('col'), 0, 2000)
          r.timelineClosed = await js(`document.querySelector('${H('col')}').dataset.closed ?? null`)
          await clickAt(H('col'))
          r.timelineReopened = !(await js(`!!document.querySelector('${H('col')}').dataset.closed`))
          await snap('tab-board-split')
          await js(`document.querySelector('[data-picture-tab=image]').click()`)
          await wait(700)
          r.boardHistoryOnImageAfter = await js(`!!document.querySelector('[data-testid=kind-history-conti]')`)
          await wait(700)
          // 0020 부터 끝 컷 입력 → 0040 까지
          await js(`document.querySelector('[data-shot-row="0020"]').click()`)
          await until(`!!document.querySelector('[data-testid=group-to]')`, 3000)
          r.groupButtons = await js(`[...document.querySelectorAll('[data-testid=group-controls] button')].map(b => b.textContent.trim())`)
          await type('[data-testid=group-to]', '40')
          await wait(200)
          await js(`document.querySelector('[data-testid=group-to-go]').click()`)
          await wait(800)
          {
            const q = await seqJson()
            r.typedGroup = (q.groups ?? []).map((g: { shotIds: string[] }) => g.shotIds.map((id) => q.shots.find((x: { id: string; no: string }) => x.id === id)?.no).join(','))
          }
          r.makeLabel = await js(`document.querySelector('[data-testid=make-by-kind]')?.textContent`)
          r.timelineOnImage = await js(`document.querySelectorAll('button[data-shot]').length`)
          // Video: 보낸 컷(0020 이 든 묶음)만
          await nav('Video')
          await until(`!!document.querySelector('[data-testid=video-view]')`, 4000)
          await wait(600)
          r.videoUnits = await js(`[...document.querySelectorAll('[data-video-unit]')].map(e => e.dataset.videoUnit + ':' + e.dataset.format)`)
          await js(`document.querySelector('[data-video-shot="0020"]')?.click()`)
          await until(`!!document.querySelector('[data-testid=video-unit-detail]')`, 3000)
          r.videoGroupButtons = await js(`[...document.querySelectorAll('[data-testid=video-unit-detail] [data-testid=group-controls] button')].map(b => b.textContent.trim())`)
          await js(`document.querySelector('[data-testid=ref-pick-open]').click()`)
          await until(`!!document.querySelector('[data-testid=ref-picker]')`, 2000)
          r.pickCount = await js(`document.querySelectorAll('[data-ref-pick]').length`)
          r.pickTags = await js(`[...new Set([...document.querySelectorAll('[data-ref-pick]')].map(b => b.dataset.refPick))].length`)
          await js(`document.querySelectorAll('[data-ref-pick]')[0].click()`)
          await wait(700)
          r.refsSaved = (((await shot('0020')).videoPlan as { refs?: string[] } | undefined)?.refs ?? []).length
          await snap('split-video')
          // 영상 생성 — [이 영상 만들기] → 승인 카드(흐름 영문화·예상 크레딧) → 승인 → 가짜 Higgsfield → mp4 버전 → 플레이어
          const h = ipcHandle!.agentHost()!
          r.genButton = await js(`document.querySelector('[data-testid=video-generate]')?.textContent`)
          await js(`document.querySelector('[data-testid=video-make-one]').click()`)
          let vreq: ReturnType<typeof h.spendList>[number] | undefined
          for (let i = 0; i < 40 && !vreq; i++) {
            vreq = h.spendList().find((x) => x.kind === 'video_generate' && x.status === 'awaiting_approval')
            if (!vreq) await wait(250)
          }
          r.videoAsked = await js(`document.querySelector('[data-testid=video-asked]')?.textContent ?? null`)
          r.videoCard = await js(`[...document.querySelectorAll('div')].some(d => d.textContent.trim().startsWith('영상 1개 생성'))`)
          if (vreq) {
            const pv = await h.spendPreview(vreq.requestId)
            r.videoPreview = { count: pv.count, model: pv.items[0]?.model, target: pv.items[0]?.target, refs: pv.items[0]?.refs, heads: pv.items[0]?.prompt.split('\n\n').map((b) => b.split('\n')[0]), fakeScene: pv.items[0]?.prompt.includes('[fake] scene'), lint: pv.items[0]?.lint }
            r.slotsSaved = !!((await shot('0020')).videoPlan as { slotsEn?: unknown } | undefined)?.slotsEn
            for (let i = 0; i < 40 && ['running', undefined].includes(h.spendList().find((x) => x.requestId === vreq!.requestId)?.estimate?.state); i++) await wait(250)
            r.cardEstimate = h.spendList().find((x) => x.requestId === vreq!.requestId)?.estimate
            await snap('video-card')
            await h.spendDecide(vreq.requestId, 'approved')
            for (let i = 0; i < 150 && !['done', 'failed'].includes(h.spendList().find((x) => x.requestId === vreq!.requestId)?.status ?? ''); i++) await wait(300)
            r.videoRequest = h.spendList().find((x) => x.requestId === vreq!.requestId)?.status
            r.videoJobs = h.jobs(vreq.requestId).map((j) => `${j.status}:${j.outFile ?? j.error}`)
            const v0020 = await shot('0020')
            r.videoVersions = ((v0020.panels as Array<{ versions: { video?: Array<{ file: string }> } }>)[0].versions.video ?? []).map((v) => v.file)
            r.videoStage = (v0020.stages as { video: { status: string } }).video.status
            r.videoPlayer = await until(`!!document.querySelector('[data-testid=video-player]')`, 4000)
            // 타임라인 재생 → 위 영상도 같이 돈다 / 멈춤 → 영상도 멈춤
            await js(`document.querySelector('[data-video-shot="0020"]')?.click()`)
            await until(`document.querySelector('[data-testid=video-player]')?.readyState >= 1`, 4000)
            await js(`document.querySelector('[data-testid=timeline-play]').click()`)
            await wait(600)
            r.playSync = await js(`(() => { const v = document.querySelector('[data-testid=video-player]'); return { paused: v.paused, t: +v.currentTime.toFixed(2), ready: v.readyState } })()`)
            await js(`document.querySelector('[data-testid=timeline-play]').click()`)
            await wait(300)
            r.pauseSync = await js(`document.querySelector('[data-testid=video-player]').paused`)
            r.hfCall = (await readFile(join(process.env.FAKE_HF_DIR ?? '', 'calls.log'), 'utf8').catch(() => '')).split('\n').filter((l) => l.startsWith('generate create seedance') || l.startsWith('generate create kling')).map((l) => l.replace(/[0-9a-f-]{36}/g, 'ID'))
            await snap('video-made')
          }
          // 이미지 탭에서 영상 체크 → 알림 줄 → [영상 만들기] = 카드 / [Video 에서 보기]
          await nav('Storyboard / Image')
          await until(`!!document.querySelector('[data-picture-tab=image]')`, 3000)
          await js(`document.querySelector('[data-picture-tab=image]').click()`)
          await until(`!!document.querySelector('[data-shot-row="0050"]')`, 3000)
          await js(`document.querySelector('[data-shot-row="0050"] [data-testid=row-video]').click()`)
          r.videoNote = await until(`!!document.querySelector('[data-testid=video-note]')`, 3000)
          r.videoNoteText = await js(`document.querySelector('[data-testid=video-note]')?.textContent`)
          r.videoMakeBtn = await js(`document.querySelector('[data-testid=video-make]')?.textContent`)
          await snap('video-note')
          const before = h.spendList().length
          await js(`document.querySelector('[data-testid=video-note-make]').click()`)
          for (let i = 0; i < 40 && h.spendList().length === before; i++) await wait(250)
          const req2 = h.spendList().slice(-1)[0]
          r.noteRequest = req2 && { kind: req2.kind, count: req2.count, shots: req2.shots }
          if (req2) await h.spendDecide(req2.requestId, 'rejected')
          await js(`document.querySelector('[data-testid=video-note-open]')?.click()`)
          r.openedVideo = await until(`!!document.querySelector('[data-testid=video-view]')`, 3000)
          // 그림 한 장으로 멀티샷 — 0050 하나를 3컷으로, 흐름에 B·C컷 자리, 예상 크레딧
          await wait(500)
          await js(`document.querySelector('[data-video-shot="0050"]')?.click()`)
          await until(`!!document.querySelector('[data-testid=inner-cuts]')`, 3000)
          await js(`document.querySelector('[data-inner-cuts="3"]').click()`)
          await wait(900)
          r.innerSaved = ((await shot('0050')).videoPlan as { innerCuts?: number } | undefined)?.innerCuts
          r.innerFormat = await js(`document.querySelector('[data-video-unit="0050"]')?.dataset.format`)
          r.innerFlow = await js(`document.querySelector('[data-testid=video-flow-text]')?.textContent`)
          await snap('inner-cuts')
          await js(`document.querySelector('[data-testid=video-estimate]').click()`)
          await until(`/예상 [0-9.]+ 크레딧/.test(document.querySelector('[data-testid=video-estimate]')?.textContent ?? '')`, 8000)
          r.estimateText = await js(`document.querySelector('[data-testid=video-estimate]')?.textContent`)
          // 영상 프롬프트 — 에셋 카드처럼: 섹션이 한글로 보이고 [KR/EN] 으로 영문, [수정] 은 한글이면 AI 가 영문을, 영문이면 한국어를
          r.sectionsKo = await until(`(() => { const el = document.querySelector('[data-testid=text-video-actionTiming]'); return !!el && /\\[번역\\]/.test(el.textContent) && !el.closest('[data-flow-row]').className.includes('opacity') })()`, 8000)
          await js(`document.querySelector('[data-testid=lang-video-actionTiming]').click()`)
          await wait(200)
          r.enTiming = await js(`document.querySelector('[data-testid=text-video-actionTiming]')?.textContent`)
          // 조명 영문 직접 고치기 → 한국어가 다시 옮겨진다
          await js(`document.querySelector('[data-testid=lang-video-lighting]').click()`)
          await wait(150)
          await js(`document.querySelector('[data-testid=edit-video-lighting]').click()`)
          await until(`!!document.querySelector('[data-testid=inline-video-lighting]')`, 2000)
          await js(`(() => { const el = document.querySelector('[data-testid=inline-video-lighting]'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, 'Hard noon sun from screen left, faces half in shadow.'); el.dispatchEvent(new Event('input', { bubbles: true })); el.blur(); return true })()`)
          await wait(1200)
          // 장면 한글 고치기 → AI 가 영문을 다시 쓴다
          await js(`document.querySelector('[data-testid=edit-video-scene]').click()`)
          await until(`!!document.querySelector('[data-testid=inline-video-scene]')`, 2000)
          await js(`(() => { const el = document.querySelector('[data-testid=inline-video-scene]'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, '해수가 탄창을 끼우고 고개를 든다'); el.dispatchEvent(new Event('input', { bubbles: true })); el.blur(); return true })()`)
          await wait(1200)
          const sl = ((await shot('0050')).videoPlan as { slotsEn?: Record<string, string> } | undefined)?.slotsEn ?? {}
          r.enSaved = [sl.lightingEn, sl.lightingKo, sl.sceneKo, sl.sceneEn]
          r.flowMsg = await js(`document.querySelector('[data-testid=flow-msg]')?.textContent`)
          await js(`document.querySelector('[data-testid=flow-prompt-toggle]').click()`)
          await until(`!!document.querySelector('[data-testid=flow-prompt]') && !/불러오는 중/.test(document.querySelector('[data-testid=flow-prompt]').textContent)`, 4000)
          r.promptNoFrame = await js(`document.querySelector('[data-testid=flow-prompt]')?.textContent.slice(0, 80)`)
          await snap('flow-en')
          // 그림이 있는 0020 — 프롬프트 전체 (KR 번역 → EN 원문)
          await js(`document.querySelector('[data-video-shot="0020"]').click()`)
          await until(`!!document.querySelector('[data-video-unit="0020"] [data-testid=flow-prompt-toggle]')`, 3000)
          await js(`document.querySelector('[data-video-unit="0020"] [data-testid=flow-prompt-toggle]').click()`)
          await until(`/\\[번역\\]/.test(document.querySelector('[data-video-unit="0020"] [data-testid=flow-prompt-text]')?.textContent ?? '')`, 6000)
          r.promptKo = await js(`document.querySelector('[data-video-unit="0020"] [data-testid=flow-prompt-text]')?.textContent.slice(0, 40)`)
          await js(`document.querySelector('[data-video-unit="0020"] [data-testid=flow-prompt-lang]').click()`)
          await until(`/ACTION TIMING/.test(document.querySelector('[data-video-unit="0020"] [data-testid=flow-prompt-text]')?.textContent ?? '')`, 3000)
          r.promptEn = await js(`document.querySelector('[data-video-unit="0020"] [data-testid=flow-prompt-text]')?.textContent.split('\\n\\n').map(b => b.split('\\n')[0])`)
          await snap('flow-prompt')
        } catch (e) {
          r.error = String((e as Error).stack ?? e)
        }
        await writeFile(out, JSON.stringify(r, null, 2))
        app.quit()
      }, 2500)
    })
  } else if (process.env.CONTI_E2E_ASSETCLICK) {
    // 에셋 카드 글자 눌러 고치기 (실제 프로젝트 사본) — 편집칸이 열리는지, 저장되는지
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const out = process.env.CONTI_E2E_OUT ?? '/tmp/conti-assetclick.json'
        const js = (c: string) => win.webContents.executeJavaScript(c)
        const wait = (ms: number) => new Promise((res) => setTimeout(res, ms))
        const r: Record<string, unknown> = {}
        try {
          for (let i = 0; i < 40 && !(await js(`!!document.querySelector('[data-seq-tab]')`)); i++) await wait(250)
          await js(`document.querySelector('[data-seq-tab="S41"]')?.click()`)
          await wait(600)
          const A = '[data-asset="@해수"]'
          await js(`document.querySelector('${A} button').click()`)
          await wait(800)
          r.fields = await js(`[...document.querySelectorAll('${A} [data-testid^=text-]')].map(e => e.dataset.testid + ':' + e.dataset.lang)`)
          r.editBtn = await js(`!!document.querySelector('${A} [data-testid=edit-anchorEn]')`)
          await js(`document.querySelector('${A} [data-testid=edit-anchorEn]')?.click()`)
          await wait(400)
          r.editorOpen = await js(`!!document.querySelector('${A} textarea')`)
          r.active = await js(`document.activeElement?.tagName + ':' + (document.activeElement?.dataset?.testid ?? '')`)
          // 한글 고쳐 저장 → AI 가 영문을 다시 씀
          const t0 = Date.now()
          await js(`(() => { const el = document.querySelector('${A} textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, el.value + ' 왼쪽 눈썹에 작은 흉터가 있다.'); el.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('${A} [data-testid=inline-descriptionKo-save]').click(); return true })()`)
          for (let i = 0; i < 240; i++) {
            const st = await js(`document.querySelector('${A} [data-testid=asset-detail]')?.textContent ?? ''`)
            if (/바뀐 점|맞췄습니다|영문에서|실패|못했|에러|Error|로그인/.test(st)) break
            await wait(500)
          }
          r.ms = Date.now() - t0
          r.detail = await js(`document.querySelector('${A} [data-testid=asset-detail]')?.textContent.slice(0, 400)`)
          const { readFile } = await import('node:fs/promises')
          const a = (JSON.parse(await readFile(join(ipcHandle!.currentRoot()!, '.conti/assets.json'), 'utf8')).assets as Array<Record<string, string>>).find((x) => x.tag === '@해수')!
          r.saved = { ko: a.descriptionKo, en: a.anchorEn }
        } catch (e) {
          r.error = String((e as Error).stack ?? e)
        }
        await writeFile(out, JSON.stringify(r, null, 2))
        app.quit()
      }, 2500)
    })
  } else if (process.env.CONTI_E2E_SHOTEDIT) {
    // 샷 표 펼친 칸 고치기: 묘사(한글 → AI 영문) / 앵글 / 인물 추가 / EN 보기 / 프롬프트 보기 (가짜 AI)
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const out = process.env.CONTI_E2E_OUT ?? '/tmp/conti-shotedit.json'
        const shots = process.env.CONTI_E2E_SHOTDIR
        const js = (c: string) => win.webContents.executeJavaScript(c)
        const wait = (ms: number) => new Promise((res) => setTimeout(res, ms))
        const until = async (cond: string, ms: number) => {
          for (let t = 0; t < ms; t += 200) {
            if (await js(cond)) return true
            await wait(200)
          }
          return false
        }
        const snap = async (name: string) => shots && writeFile(join(shots, `${name}.png`), (await win.webContents.capturePage()).toPNG())
        const click = (sel: string) => js(`(() => { const b = document.querySelector(${JSON.stringify(sel)}); if (!b) return false; b.click(); return true })()`)
        const pick = (sel: string, v: string) => js(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, ${JSON.stringify(v)}); el.dispatchEvent(new Event('change', { bubbles: true })); return true })()`)
        const { readFile } = await import('node:fs/promises')
        const shot = async (no: string) => (JSON.parse(await readFile(join(ipcHandle!.currentRoot()!, '.conti/episodes/EP01/sequences/S41.json'), 'utf8')).shots as Array<Record<string, unknown> & { no: string }>).find((x) => x.no === no)!
        const r: Record<string, unknown> = {}
        try {
          await js(`[...document.querySelectorAll('header button')].find(b => b.textContent.trim() === 'S41')?.click()`)
          await until(`!!document.querySelector('[data-shot-row="0030"]')`, 6000)
          await click('[data-shot-row="0030"]')
          await until(`!!document.querySelector('[data-testid=shot-editor]')`, 3000)
          r.before = { action: (await shot('0030')).actionKo, angle: (await shot('0030')).angle, chars: (await shot('0030')).characters }
          await snap('edit-open')
          // 묘사: 눌러서 고치기 → 저장 (AI 영문)
          await click('[data-testid=edit-action-text]')
          await until(`!!document.querySelector('[data-testid=edit-action]')`, 2000)
          await js(`(() => { const el = document.querySelector('[data-testid=edit-action]'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, '경찰차 두 대가 트럭 뒤 5미터까지 붙어 창밖으로 총을 겨눈다.'); el.dispatchEvent(new Event('input', { bubbles: true })); el.blur(); return true })()`)
          await until(`(document.querySelector('[data-testid=edit-msg]')?.textContent ?? '').includes('영문')`, 8000)
          r.actionMsg = await js(`document.querySelector('[data-testid=edit-msg]')?.textContent`)
          // 앵글 → 하이 앵글, 인물 추가
          await pick('[data-testid=edit-angle]', 'high angle')
          await wait(800)
          const charOpt = await js(`document.querySelector('[data-testid=edit-characters-add] option:nth-child(2)')?.value ?? null`)
          if (charOpt) await pick('[data-testid=edit-characters-add]', charOpt)
          await wait(800)
          const after = await shot('0030')
          r.after = { action: after.actionKo, angle: after.angle, chars: after.characters, slots: after.promptSlots, conti: (after.stages as { conti: { status: string } }).conti.status }
          // EN 보기
          await click('[data-testid=edit-lang-en]')
          await wait(300)
          r.en = await js(`document.querySelector('[data-testid=shot-editor]')?.textContent.slice(0, 260)`)
          await snap('edit-en')
          // 프롬프트 보기
          await click('[data-testid=edit-prompt-toggle]')
          await until(`!!document.querySelector('[data-testid=edit-prompt] pre')`, 8000)
          r.prompt = await js(`[...document.querySelectorAll('[data-testid=edit-prompt] pre')].map(p => p.textContent.split('\\n').slice(0, 6).join(' | '))`)
          await snap('edit-prompt')
          await click('[data-testid=edit-lang-ko]')
          await until(`(document.querySelector('[data-testid=edit-prompt-conti]')?.textContent ?? '').startsWith('[번역]')`, 8000)
          r.promptKo = await js(`[...document.querySelectorAll('[data-testid=edit-prompt] pre')].map(p => p.textContent.slice(0, 60))`)
          r.fov = await js(`!!document.querySelector('[data-testid=edit-fov]')`)
          await snap('edit-ko')
        } catch (e) {
          r.error = String((e as Error).stack ?? e)
        }
        await writeFile(out, JSON.stringify(r, null, 2))
        app.quit()
      }, 2500)
    })
  } else if (process.env.CONTI_E2E_R6) {
    // 씬 보내기·복제 대상 씬 / 이미지 투 이미지 / 생성 중단 (가짜 CLI·가짜 AI). 프로젝트에 씬 미지정 @prop_우산 이 있어야 한다
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const out = process.env.CONTI_E2E_OUT ?? '/tmp/conti-r6.json'
        const shots = process.env.CONTI_E2E_SHOTDIR
        const js = (c: string) => win.webContents.executeJavaScript(c)
        const wait = (ms: number) => new Promise((res) => setTimeout(res, ms))
        const until = async (cond: string, ms: number) => {
          for (let t = 0; t < ms; t += 200) {
            if (await js(cond)) return true
            await wait(200)
          }
          return false
        }
        const snap = async (name: string) => shots && writeFile(join(shots, `${name}.png`), (await win.webContents.capturePage()).toPNG())
        const click = (sel: string) => js(`(() => { const b = document.querySelector(${JSON.stringify(sel)}); if (!b) return false; b.click(); return true })()`)
        const select = (sel: string, v: string) => js(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, ${JSON.stringify(v)}); el.dispatchEvent(new Event('change', { bubbles: true })); return true })()`)
        const type = (sel: string, v: string) => js(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(v)}); el.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
        const tags = () => js(`[...document.querySelectorAll('[data-asset]')].map(e => e.dataset.asset)`)
        const tab = async (t: string) => {
          await click(`[data-seq-tab="${t}"]`)
          await wait(500)
        }
        const notice = () => js(`document.querySelector('[data-testid=assets-notice]')?.textContent ?? null`)
        const r: Record<string, unknown> = {}
        try {
          await until(`!!document.querySelector('[data-seq-tab]')`, 8000)
          // 1) 씬 미지정 → S41 로 보내기
          await tab('unassigned')
          r.unassigned = await tags()
          await select('[data-asset="@prop_우산"] [data-testid=scene-send-to]', 'S41')
          await wait(200)
          await click('[data-asset="@prop_우산"] [data-testid=scene-send-go]')
          await wait(800)
          r.sendNotice = await notice()
          r.unassignedTabGone = !(await js(`!!document.querySelector('[data-seq-tab="unassigned"]')`))
          await tab('S41')
          r.inS41 = (await tags()).includes('@prop_우산')
          // 2) S41 에서 S01 로 옮기기
          await select('[data-asset="@prop_우산"] [data-testid=scene-send-to]', 'S01')
          await wait(200)
          await click('[data-asset="@prop_우산"] [data-testid=scene-send-move]')
          await wait(800)
          r.moveNotice = await notice()
          r.afterMove = { s41: (await tags()).includes('@prop_우산') }
          await tab('S01')
          ;(r.afterMove as Record<string, unknown>).s01 = (await tags()).includes('@prop_우산')
          // 4) 이미지 크게 보기 → 헤더가 창 버튼과 안 겹침 / 엔진 / 글로 수정 → 승인 카드
          await tab('S01')
          await click('[data-asset="@의현_underwater"] [data-thumb="@의현_underwater:sheet"]')
          await until(`!!document.querySelector('[data-testid=asset-viewer]')`, 3000)
          r.viewer = await js(`(() => { const t = document.querySelector('[data-testid=asset-viewer] .font-mono'); const v = document.querySelector('[data-testid=asset-viewer]').getBoundingClientRect(); return { tagLeft: Math.round(t.getBoundingClientRect().left), viewerRight: Math.round(v.right), winW: window.innerWidth, engine: !!document.querySelector('[data-testid=asset-viewer] [data-testid=engine-default]') } })()`)
          await type('[data-testid=viewer-edit-text]', '오른팔에 붕대를 감아 줘')
          await click('[data-testid=viewer-edit-submit]')
          await until(`!!document.querySelector('[data-testid=viewer-edit-msg]')`, 8000)
          r.editMsg = await js(`document.querySelector('[data-testid=viewer-edit-msg]')?.textContent`)
          await wait(600)
          await snap('r6-viewer')
          const h = ipcHandle!.agentHost()!
          const editReq = h.spendList().filter((x) => x.kind === 'image_edit').slice(-1)[0]
          r.editCard = { status: editReq?.status, cardVisible: await js(`[...document.querySelectorAll('aside')].some(e => e.textContent.includes('이미지 수정 1장'))`) }
          if (editReq) {
            const pv = await h.spendPreview(editReq.requestId)
            r.editPreview = { target: pv.items[0]?.target, refs: pv.items[0]?.refs, prompt: pv.items[0]?.prompt.split('\n')[0] }
            await h.spendDecide(editReq.requestId, 'approved')
            for (let i = 0; i < 100 && !['done', 'failed'].includes(h.spendList().find((x) => x.requestId === editReq.requestId)?.status ?? ''); i++) await wait(300)
            const { readFile } = await import('node:fs/promises')
            const ea = JSON.parse(await readFile(join(ipcHandle!.currentRoot()!, '.conti/assets.json'), 'utf8'))
            const a = ea.assets.find((x: { tag: string }) => x.tag === '@의현_underwater')
            const vs = a.views.sheet as Array<{ n: number; source: string; file: string }>
            r.editResult = { status: h.spendList().find((x) => x.requestId === editReq.requestId)?.status, last: vs[vs.length - 1] }
          }
          await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`)
          await wait(300)
          // 5) 생성 중단 — 카드의 [중단]
          const req = await h.requestSpend('conti_generate', { seq: 'S41', shots: ['0050', '0060'], style: 'sketch' })
          await h.spendDecide(req.requestId, 'approved')
          for (let i = 0; i < 60 && !h.jobs(req.requestId).every((j) => ['submitted', 'running'].includes(j.status)); i++) await wait(200)
          r.beforeCancel = h.jobs(req.requestId).map((j) => j.status)
          await js(`window.confirm = () => true; true`)
          await until(`!!document.querySelector('[data-testid=spend-cancel]')`, 3000)
          await snap('r6-cancel-card')
          await click('[data-testid=spend-cancel]')
          for (let i = 0; i < 30 && !h.jobs(req.requestId).every((j) => j.status === 'cancelled'); i++) await wait(200)
          await wait(800)
          r.afterCancel = h.jobs(req.requestId).map((j) => `${j.status}:${j.error ?? ''}`)
          r.notify = (await ipcHandle!.notify.list())[0]?.title
          await snap('r6-cancelled')
        } catch (e) {
          r.error = String((e as Error).stack ?? e)
        }
        await writeFile(out, JSON.stringify(r, null, 2))
        app.quit()
      }, 2500)
    })
  } else if (process.env.CONTI_E2E_MULTI) {
    // 멀티샷: Images 에서 0020+0030+0040 묶기 → 룩은 컷마다 3장 → 최종 이미지는 → 이미지 한 장·영상 멀티샷 → (가짜 CLI) 룩 생성 = 격자 1장 → 컷별 3버전 → Video 단위·자동 모델·경고·예상 크레딧
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const out = process.env.CONTI_E2E_OUT ?? '/tmp/conti-multi.json'
        const shots = process.env.CONTI_E2E_SHOTDIR
        const js = (c: string) => win.webContents.executeJavaScript(c)
        const wait = (ms: number) => new Promise((res) => setTimeout(res, ms))
        const until = async (cond: string, ms: number) => {
          for (let t = 0; t < ms; t += 200) {
            if (await js(cond)) return true
            await wait(200)
          }
          return false
        }
        const snap = async (name: string) => shots && writeFile(join(shots, `${name}.png`), (await win.webContents.capturePage()).toPNG())
        const click = (sel: string) => js(`(() => { const b = document.querySelector(${JSON.stringify(sel)}); if (!b) return false; b.click(); return true })()`)
        const { readFile, readdir } = await import('node:fs/promises')
        const root = () => ipcHandle!.currentRoot()!
        const s41 = async () => JSON.parse(await readFile(join(root(), '.conti/episodes/EP01/sequences/S41.json'), 'utf8'))
        const r: Record<string, unknown> = {}
        try {
          await js(`[...document.querySelectorAll('header button')].find(b => b.textContent.trim() === 'S41')?.click()`)
          await until(`!!document.querySelector('[data-shot-row="0020"]')`, 6000)
          await click('[data-shot-row="0020"]')
          await until(`!!document.querySelector('[data-testid=group-to]')`, 3000)
          r.groupButtons = await js(`document.querySelector('[data-testid=group-controls]')?.textContent`)
          await snap('multi-0')
          // 0020 부터 0040 까지 (끝 컷 입력)
          await js(`(() => { const el = document.querySelector('[data-testid=group-to]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '0040'); el.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
          await wait(200)
          await click('[data-testid=group-to-go]')
          await until(`!!document.querySelector('[data-testid=group-add-next]')`, 3000)
          await wait(300)
          r.noImageGrid = !(await js(`!!document.querySelector('[data-group-image]')`))
          await click('[data-group-video="multishot"]')
          await wait(600)
          r.controls = await js(`document.querySelector('[data-testid=group-controls]')?.textContent.slice(0, 120)`)
          r.stripes = await js(`[...document.querySelectorAll('[data-shot-row] td:first-child')].filter(td => td.style.boxShadow).length`)
          await snap('multi-shots')
          // Images 에서 영상 모델 하나 (프로젝트) — Kling 3.0
          {
            const pick = (sel: string, v: string) => js(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, ${JSON.stringify(v)}); el.dispatchEvent(new Event('change', { bubbles: true })); return true })()`)
            r.imageBar = await js(`document.querySelector('[data-testid=video-model-bar]')?.textContent.slice(0, 80)`)
            await pick('[data-testid=image-video-default]', 'kling3_0')
            await wait(700)
            const pj = JSON.parse(await readFile(join(root(), '.conti/project.json'), 'utf8'))
            r.imageModels = { def: pj.defaults.videoModel, selects: await js(`document.querySelectorAll('[data-testid=video-model-bar] select').length`), timelineInImages: await js(`!!document.querySelector('[data-testid=video-model-bar]') && document.querySelectorAll('button[data-shot]').length`), headerButtons: await js(`!!document.querySelector('[data-testid=promote-look]') || !!document.querySelector('[data-testid=images-needed]')`) }
            await snap('multi-images-model')
          }
          const sq = await s41()
          r.groups = (sq.groups ?? []).map((g: { shotIds: string[]; image: string; video: string }) => ({ shots: g.shotIds.map((id: string) => sq.shots.find((x: { id: string; no: string }) => x.id === id)?.no), image: g.image, video: g.video }))
          // 가짜 CLI — 룩은 컷마다 3장, 그다음 최종 이미지는 묶음 격자 한 장
          const h = ipcHandle!.agentHost()!
          const look = await h.requestSpend('conti_generate', { seq: 'S41', shots: ['0020', '0030', '0040'], style: 'sketch' })
          r.lookPlans = (await h.spendPreview(look.requestId)).count
          await h.spendDecide(look.requestId, 'approved')
          for (let i = 0; i < 150 && !['done', 'failed'].includes(h.spendList().find((x) => x.requestId === look.requestId)?.status ?? ''); i++) await wait(300)
          const req = await h.requestSpend('image_generate', { seq: 'S41', shots: ['0020', '0030', '0040'] })
          const pv = await h.spendPreview(req.requestId)
          r.preview = { count: pv.count, notes: pv.notes }
          await h.spendDecide(req.requestId, 'approved')
          for (let i = 0; i < 150 && !['done', 'failed'].includes(h.spendList().find((x) => x.requestId === req.requestId)?.status ?? ''); i++) await wait(300)
          r.request = h.spendList().find((x) => x.requestId === req.requestId)?.status
          r.jobs = h.jobs(req.requestId).map((j) => `${j.status}${j.error ? ':' + j.error : ''}`)
          const after = await s41()
          r.versions = ['0020', '0030', '0040'].map((no) => after.shots.find((x: { no: string }) => x.no === no)?.panels[0]?.versions.image.slice(-1)[0]?.file)
          r.gridFiles = await readdir(join(root(), 'EP01/Image/S41/_grid')).catch(() => [])
          // 콘티 없는 0050 — Storyboard 를 거치지 않고 바로 최종 이미지
          const dr = await h.requestSpend('image_generate', { seq: 'S41', shots: ['0050'] })
          const dp = await h.spendPreview(dr.requestId)
          r.direct = { notes: dp.notes, refs: dp.items.find((x) => x.target.includes('0050'))?.refs, prompt: dp.items.find((x) => x.target.includes('0050'))?.prompt.split('\n').slice(0, 3) }
          await h.spendDecide(dr.requestId, 'rejected')
          // 전부 영상으로 보내고 Video 탭
          await click('[data-testid=video-all-btn]')
          await wait(1500)
          await js(`[...document.querySelectorAll('nav button')].find(b => b.title === 'Video')?.click()`)
          await until(`!!document.querySelector('[data-testid=video-view]')`, 4000)
          await wait(600)
          r.units = await js(`[...document.querySelectorAll('[data-video-unit]')].slice(0, 4).map(e => e.dataset.videoUnit + ':' + e.dataset.format + ':' + e.querySelector('.text-muted')?.textContent.slice(0, 60))`)
          await click('[data-video-shot="0020"]')
          await until(`!!document.querySelector('[data-testid=video-unit-detail]')`, 3000)
          r.flow = await js(`document.querySelector('[data-testid=video-flow-text]')?.textContent`)
          await js(`document.querySelector('[data-testid=edit-flow]').click()`)
          await until(`!!document.querySelector('[data-testid=video-flow]')`, 2000)
          // 흐름·연출 한 글로 고쳐 쓰기 → noteKo 에 저장
          await js(`(() => { const el = document.querySelector('[data-testid=video-flow]'); el.focus(); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, el.value + '\\n카메라가 트럭을 따라 오른쪽으로 패닝, 끝에 먼지가 화면을 덮는다'); el.dispatchEvent(new Event('input', { bubbles: true })); el.blur(); return true })()`)
          await wait(700)
          r.noteSaved = ((await s41()).shots.find((x: { no: string }) => x.no === '0020')?.videoPlan?.noteKo ?? '').slice(-40)
          r.flowReset = await js(`!!document.querySelector('[data-testid=video-flow-reset]')`)
          // Video 에서 묶음 고치기 — + 다음 컷 → 4컷
          r.videoGroupControls = await js(`!!document.querySelector('[data-testid=video-unit-detail] [data-testid=group-controls]')`)
          await click('[data-testid=video-unit-detail] [data-testid=group-add-next]')
          await wait(800)
          r.groupAfterVideo = ((await s41()).groups ?? []).map((g: { shotIds: string[] }) => g.shotIds.length)
          r.flowMissing = await js(`document.querySelector('[data-testid=video-flow-missing]')?.textContent ?? null`)
          r.videoPreview = await js(`document.querySelector('[data-testid=video-preview]')?.textContent.slice(0, 120)`)
          await click('[data-video-model="kling3_0"]')
          await wait(700)
          r.klingWarn = await js(`document.querySelector('[data-testid=video-unit-detail]')?.textContent.includes('첫·끝 2장만')`)
          await click('[data-video-model="auto"]')
          await wait(500)
          // Video: 0020 묶음만 Seedance 2.5 (이 영상만) — 나머지는 Images 에서 정한 Kling 3.0
          await click('[data-video-model="seedance_2_5"]')
          await wait(700)
          r.models = await js(`[...document.querySelectorAll('[data-video-unit]')].slice(0, 3).map(e => e.dataset.videoUnit + ': ' + e.querySelector('[data-video-shot]').textContent.replace(/\\s+/g, ' ').slice(0, 90))`)
          r.videoSelects = await js(`document.querySelectorAll('[data-testid=video-view] select').length`)
          r.videoTimeline = await js(`document.querySelectorAll('button[data-shot]').length`)
          r.defaultSaved = JSON.parse(await readFile(join(root(), '.conti/project.json'), 'utf8')).defaults.videoModel
          await click('[data-testid=video-estimate]')
          await until(`document.querySelector('[data-testid=video-estimate]')?.textContent.includes('예상 ') && !document.querySelector('[data-testid=video-estimate]')?.textContent.includes('확인 중')`, 15000)
          r.estimate = await js(`document.querySelector('[data-testid=video-estimate]')?.textContent`)
          await snap('multi-video')
        } catch (e) {
          r.error = String((e as Error).stack ?? e)
        }
        await writeFile(out, JSON.stringify(r, null, 2))
        app.quit()
      }, 2500)
    })
  } else if (process.env.CONTI_E2E_LOOK) {
    // 포맷·룩: Sources 첫 카드에서 화면비·해상도·룩·스타일(직접 입력 포함) → 확정 / Look 화면 머리·시트 제목 / 시트 샷 번호 → 수정 창 / Images 룩 그대로 최종으로
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const out = process.env.CONTI_E2E_OUT ?? '/tmp/conti-look.json'
        const shots = process.env.CONTI_E2E_SHOTDIR
        const js = (c: string) => win.webContents.executeJavaScript(c)
        const wait = (ms: number) => new Promise((res) => setTimeout(res, ms))
        const until = async (cond: string, ms: number) => {
          for (let t = 0; t < ms; t += 200) {
            if (await js(cond)) return true
            await wait(200)
          }
          return false
        }
        const snap = async (name: string) => shots && writeFile(join(shots, `${name}.png`), (await win.webContents.capturePage()).toPNG())
        const click = (sel: string) => js(`(() => { const b = document.querySelector(${JSON.stringify(sel)}); if (!b) return false; b.click(); return true })()`)
        const { readFile } = await import('node:fs/promises')
        const proj = async () => JSON.parse(await readFile(join(ipcHandle!.currentRoot()!, '.conti/project.json'), 'utf8'))
        const r: Record<string, unknown> = {}
        try {
          await until(`!!document.querySelector('[data-testid=look-settings]')`, 8000)
          r.cardOpen = await js(`!!document.querySelector('[data-testid=look-confirm]')`)
          for (const sel of ['[data-look-aspect="21:9"]', '[data-look-res="4k"]', '[data-look-mode="look"]', '[data-look-style="custom"]']) {
            await click(sel)
            await wait(500)
          }
          await until(`!!document.querySelector('[data-testid=look-custom]')`, 2000)
          await js(`(() => { const el = document.querySelector('[data-testid=look-custom]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '거친 목탄 느와르'); el.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
          await wait(200)
          await click('[data-testid=look-custom-save]')
          await wait(1200)
          await snap('look-card')
          await click('[data-testid=look-confirm]')
          await wait(600)
          const p = await proj()
          r.saved = { look: p.look, aspect: p.defaults.aspect, contiStyle: p.defaults.contiStyle }
          r.summary = await js(`document.querySelector('[data-testid=look-settings]')?.textContent.slice(0, 80)`)
          // Look 화면
          await js(`[...document.querySelectorAll('nav button')].find(b => b.title === 'Storyboard / Image')?.click()`)
          await until(`!!document.querySelector('[data-testid=look-bar]')`, 4000)
          await js(`[...document.querySelectorAll('[data-seq-tab],header button')].find(b => b.textContent.trim() === 'S41')?.click()`)
          await wait(1500)
          r.lookBar = await js(`document.querySelector('[data-testid=look-bar]')?.textContent.slice(0, 80)`)
          await js(`document.querySelector('[data-conti-tab=sheet]')?.click()`)
          await wait(800)
          r.sheetTitle = await js(`[...document.querySelectorAll('span')].find(s => s.textContent.startsWith('시트 미리보기'))?.textContent ?? null`)
          // 시트의 샷 번호 누르기 → 수정 창
          await js(`document.querySelector('[data-conti-tab=sheet]')?.click()`)
          await wait(800)
          await until(`!!document.querySelector('iframe')?.contentDocument?.querySelector('.cell[data-shot] .no')`, 6000)
          await js(`document.querySelector('iframe').contentDocument.querySelector('.cell[data-shot] .no').click()`)
          r.modal = await until(`!!document.querySelector('[data-testid=shot-edit-modal]')`, 3000)
          await wait(600)
          await snap('look-modal')
          r.modalTitle = await js(`document.querySelector('[data-testid=shot-edit-modal]')?.textContent.slice(0, 40)`)
          await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`)
          await wait(300)
          r.modalClosed = !(await js(`!!document.querySelector('[data-testid=shot-edit-modal]')`))
          await snap('look-view')
          // 스타일 칩 바꾸기 (애니) → 프로젝트 반영
          await click('[data-look-style="anime"]')
          await wait(600)
          r.afterChip = (await proj()).look.style
          // Images — 룩 그대로 최종으로
          await js(`[...document.querySelectorAll('nav button')].find(b => b.title === 'Storyboard / Image')?.click()`)
          await until(`!!document.querySelector('[data-testid=promote-look]')`, 4000)
          r.promoteLabel = await js(`document.querySelector('[data-testid=promote-look]').textContent`)
          await click('[data-testid=promote-look]')
          await wait(800)
          const s41 = JSON.parse(await readFile(join(ipcHandle!.currentRoot()!, '.conti/episodes/EP01/sequences/S41.json'), 'utf8')) as { shots: Array<{ no: string; stages: { image: { status: string; currentVersionId?: string } }; panels: Array<{ versions: { image: Array<{ source: string; file: string }> } }> }> }
          r.promoted = s41.shots.filter((x) => x.panels[0]?.versions.image.some((v) => v.source === 'look')).map((x) => x.no)
          r.promoteAfter = await js(`document.querySelector('[data-testid=promote-look]').textContent`)
          await snap('look-images')
        } catch (e) {
          r.error = String((e as Error).stack ?? e)
        }
        await writeFile(out, JSON.stringify(r, null, 2))
        app.quit()
      }, 2500)
    })
  } else if (process.env.CONTI_E2E_REVIEW) {
    // 확인 질문: 에셋 화면에 뜨는지 / 선택지 → 바로 적용(project.look) / 이대로 OK / 처리함 목록. 결과는 CONTI_E2E_OUT
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const out = process.env.CONTI_E2E_OUT ?? '/tmp/conti-review.json'
        const shots = process.env.CONTI_E2E_SHOTDIR
        const js = (c: string) => win.webContents.executeJavaScript(c)
        const wait = (ms: number) => new Promise((res) => setTimeout(res, ms))
        const r: Record<string, unknown> = {}
        const snap = async (name: string) => shots && writeFile(join(shots, `${name}.png`), (await win.webContents.capturePage()).toPNG())
        try {
          for (let i = 0; i < 40 && !(await js(`!!document.querySelector('[data-testid=review-panel]')`)); i++) await wait(250)
          r.before = await js(`[...document.querySelectorAll('[data-review]')].map(e => e.dataset.review)`)
          await snap('review-open')
          // 스타일 질문의 선택지(애니) → 바로 적용
          await js(`[...document.querySelectorAll('[data-testid=review-option]')].find(b => b.textContent.trim() === '애니')?.click()`)
          await wait(800)
          // 붕대 질문 → 이대로 OK
          await js(`document.querySelector('[data-review="@의현_underwater"] [data-testid=review-ok]')?.click()`)
          await wait(800)
          r.after = await js(`[...document.querySelectorAll('[data-review]')].map(e => e.dataset.review)`)
          r.header = await js(`document.querySelector('[data-testid=review-panel]')?.textContent.slice(0, 120)`)
          const { readFile } = await import('node:fs/promises')
          const root = ipcHandle!.currentRoot()!
          r.look = JSON.parse(await readFile(join(root, '.conti/project.json'), 'utf8')).look
          r.review = (JSON.parse(await readFile(join(root, '.conti/review.json'), 'utf8')) as Array<{ status: string; answer?: string }>).map((x) => `${x.status}:${x.answer ?? ''}`)
          await snap('review-done')
        } catch (e) {
          r.error = String(e)
        }
        await writeFile(out, JSON.stringify(r, null, 2))
        app.quit()
      }, 2500)
    })
  } else if (process.env.CONTI_E2E_ASSET_SEQS) {
    // 에셋 씬별 탭: 각 씬 탭의 카드 태그 / 헤더 씬과 탭이 같이 움직이는지 / 겹치는 에셋 칩
    // + 왼쪽 목록 씬 › 어셋 / 다른 씬에서 가져오기(그대로 쓰기) / 복제해서 변형 / 히스토리·되돌리기 / 이 씬에서 빼기 / VIDEO 탭. 결과는 CONTI_E2E_OUT
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const out = process.env.CONTI_E2E_OUT ?? '/tmp/conti-asset-seqs.json'
        const shots = process.env.CONTI_E2E_SHOTDIR
        const js = (c: string) => win.webContents.executeJavaScript(c)
        const wait = (ms: number) => new Promise((res) => setTimeout(res, ms))
        const r: Record<string, unknown> = {}
        const tags = () => js(`[...document.querySelectorAll('[data-asset]')].map(e => e.dataset.asset)`)
        const pressed = () => js(`document.querySelector('[data-seq-tab][aria-pressed=true]')?.dataset.seqTab ?? null`)
        const header = () => js(`document.querySelector('header')?.textContent.slice(0, 60) ?? ''`)
        try {
          for (let i = 0; i < 40 && !(await js(`!!document.querySelector('[data-seq-tab]')`)); i++) await wait(250)
          await wait(500)
          r.tabs = await js(`[...document.querySelectorAll('[data-seq-tab]')].map(b => b.textContent.trim())`)
          r.initial = { pressed: await pressed(), header: await header() }
          const seqTabs: string[] = await js(`[...document.querySelectorAll('[data-seq-tab]')].map(b => b.dataset.seqTab)`)
          r.bySeq = {}
          for (const t of seqTabs) {
            await js(`document.querySelector('[data-seq-tab="${t}"]').click()`)
            await wait(400)
            ;(r.bySeq as Record<string, unknown>)[t] = { tags: await tags(), pressed: await pressed(), header: await header(), shared: await js(`[...document.querySelectorAll('[data-shared]')].map(e => e.dataset.shared + '=' + e.textContent)`) }
            if (shots) await writeFile(join(shots, `seq-${t}.png`), (await win.webContents.capturePage()).toPNG())
          }
          const snap = async (name: string) => shots && writeFile(join(shots, `${name}.png`), (await win.webContents.capturePage()).toPNG())
          const until = async (cond: string, ms: number) => {
            for (let t = 0; t < ms; t += 200) {
              if (await js(cond)) return true
              await wait(200)
            }
            return false
          }
          const notice = () => js(`document.querySelector('[data-testid=assets-notice]')?.textContent ?? null`)
          // 왼쪽 목록: S01 › 어셋 (N) → Assets S01
          r.sidebar = { s01: await js(`document.querySelector('[data-testid=tree-assets-S01]')?.textContent ?? null`) }
          await js(`document.querySelector('[data-testid=tree-assets-S01]')?.click()`)
          await wait(400)
          ;(r.sidebar as Record<string, unknown>).afterClick = { pressed: await pressed(), count: (await tags()).length }
          // S41 에서 다른 씬 에셋 가져오기 → @loc_바닷속_night 그대로 쓰기
          await js(`document.querySelector('[data-seq-tab="S41"]').click()`)
          await wait(400)
          const before41 = (await tags()).length
          await js(`document.querySelector('[data-testid=assets-import]').click()`)
          await until(`!!document.querySelector('[data-testid=asset-import]')`, 3000)
          r.importList = await js(`[...document.querySelectorAll('[data-import]')].map(e => e.dataset.import)`)
          await snap('lib-import')
          await js(`document.querySelector('[data-import="@loc_바닷속_night"] [data-testid=import-link]').click()`)
          await until(`!document.querySelector('[data-testid=asset-import]')`, 3000)
          await wait(500)
          r.afterLink = { before: before41, after: (await tags()).length, has: (await tags()).includes('@loc_바닷속_night'), notice: await notice() }
          // 이름 두 번 고치기 → 히스토리에 남음 → 첫 수정 시점으로 되돌리기
          const A = '[data-asset="@prop_경찰차"]'
          const rename = async (v: string) => {
            await js(`document.querySelector('${A} [data-testid=name-text]').click()`)
            await until(`!!document.querySelector('[data-testid=inline-nameKo]')`, 3000)
            await js(`(() => { const el = document.querySelector('[data-testid=inline-nameKo]'); Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, ${JSON.stringify(v)}); el.dispatchEvent(new Event('input', { bubbles: true })); el.blur(); return true })()`)
            await until(`(document.querySelector('${A} [data-testid=name-text]')?.textContent ?? '') === ${JSON.stringify(v)}`, 4000)
          }
          await js(`document.querySelector('${A} button').click()`)
          await until(`!!document.querySelector('${A} [data-testid=name-text]')`, 3000)
          await rename('경찰차 (전복)')
          await rename('경찰차 2')
          await js(`document.querySelector('${A} [data-testid=card-history]').click()`)
          await until(`document.querySelectorAll('${A} [data-history]').length >= 2`, 4000)
          r.history = await js(`[...document.querySelectorAll('${A} [data-history]')].map(e => e.dataset.history + ': ' + e.textContent.slice(0, 80))`)
          await snap('lib-history')
          await js(`document.querySelectorAll('${A} [data-history=edit]')[1]?.querySelector('[data-testid=history-restore]')?.click()`)
          await until(`(document.querySelector('${A} [data-testid=name-text]')?.textContent ?? '') === '경찰차 (전복)'`, 4000)
          await wait(400)
          r.afterRestore = {
            name: await js(`document.querySelector('${A} [data-testid=name-text]')?.textContent ?? null`),
            history: await js(`[...document.querySelectorAll('${A} [data-history]')].map(e => e.dataset.history)`),
          }
          // 이 씬에서 빼기: 샷이 쓰는 원래 경찰차는 비활성 / 방금 연결한 바닷속은 뺄 수 있음
          r.unlinkDisabled = await js(`document.querySelector('[data-asset="@prop_트럭"] [data-testid=card-unlink]')?.disabled ?? null`)
          await js(`document.querySelector('[data-asset="@loc_바닷속_night"] [data-testid=card-unlink]').click()`)
          await wait(600)
          r.afterUnlink = { has: (await tags()).includes('@loc_바닷속_night'), notice: await notice() }
          // VIDEO 탭
          await js(`[...document.querySelectorAll('nav button')].find(b => b.title === 'Video')?.click()`)
          await until(`!!document.querySelector('[data-testid=video-view]')`, 3000)
          r.video = { rows: await js(`document.querySelectorAll('[data-video-shot]').length`), nav: await js(`[...document.querySelectorAll('nav button')].map(b => b.title)`) }
          await snap('lib-video')
        } catch (e) {
          r.error = String(e)
        }
        await writeFile(out, JSON.stringify(r, null, 2))
        app.quit()
      }, 2500)
    })
  } else if (process.env.CONTI_E2E_TIMELINE) {
    // 타임라인 재생바: 눈금 끌기 → 플레이헤드·보이는 컷이 바뀜 / ▶ 재생 → 흐르고 컷이 넘어감 / Space 멈춤. Conti 와 Images 둘 다.
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const out = process.env.CONTI_E2E_OUT ?? '/tmp/conti-timeline.json'
        const js = (c: string) => win.webContents.executeJavaScript(c)
        const wait = (ms: number) => new Promise((res) => setTimeout(res, ms))
        const r: Record<string, unknown> = {}
        const state = () => js(`({ time: document.querySelector('[data-testid=timeline-time]')?.textContent, shot: document.querySelector('[data-testid=shot-detail] .text-accent, [data-testid=shot-preview] .text-accent')?.textContent, playing: !!document.querySelector('[data-testid=timeline-play] svg.lucide-pause') })`)
        const scrub = (from: number, to: number) =>
          js(`(() => { const el = document.querySelector('[data-testid=timeline-ruler]'); const b = el.getBoundingClientRect(); const ev = (t, f) => el.dispatchEvent(new PointerEvent(t, { bubbles: true, clientX: b.left + b.width * f, clientY: b.top + 5, button: 0, pointerId: 7 })); ev('pointerdown', ${from}); ev('pointermove', (${from} + ${to}) / 2); ev('pointermove', ${to}); ev('pointerup', ${to}); return true })()`)
        try {
          for (const nav of ['Conti']) {
            await js(`[...document.querySelectorAll('button')].find(x => x.textContent.trim() === '${nav}')?.click()`)
            await wait(700)
            const s0 = await state()
            await scrub(0.1, 0.6)
            await wait(300)
            const s1 = await state()
            await js(`document.querySelector('[data-testid=timeline-play]').click()`)
            await wait(1600)
            const s2 = await state()
            await js(`window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', bubbles: true }))`)
            await wait(300)
            const s3 = await state()
            r[nav] = { start: s0, afterScrub: s1, playing: s2, afterSpace: s3 }
            if (process.env.CONTI_E2E_SHOTDIR) await writeFile(join(process.env.CONTI_E2E_SHOTDIR, `timeline_${nav}.png`), (await win.webContents.capturePage()).toPNG())
          }
        } catch (e) {
          r.error = String((e as Error).stack ?? e)
        }
        await writeFile(out, JSON.stringify(r, null, 2))
        app.quit()
      }, 2500)
    })
  } else if (process.env.CONTI_E2E_PDF) {
    // 빌드된 앱에서 실제 시나리오 PDF 가져오기 (pdf.js worker 포함 여부 검증) — 쉼표로 여러 개
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const out = process.env.CONTI_E2E_OUT ?? '/tmp/conti-pdf.json'
        const r: Record<string, unknown> = {}
        for (const f of process.env.CONTI_E2E_PDF!.split(',')) {
          const t0 = Date.now()
          try {
            const p = await ipcHandle!.importPreview(f)
            r[f.split('/').pop()!] = { scenes: p.scenes.length, lines: p.lineCount, first: p.scenes[0]?.headingRaw, ms: Date.now() - t0 }
          } catch (e) {
            r[f.split('/').pop()!] = { error: String((e as Error).message) }
          }
        }
        await writeFile(out, JSON.stringify(r, null, 2))
        app.quit()
      }, 2500)
    })
  } else if (process.env.CONTI_E2E_SWITCH) {
    // 프로젝트 전환: 사이드바 메뉴 열기(캡처) → 최근 목록의 다른 프로젝트 클릭 → 확인 → 닫기 → 시작 화면
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const out = process.env.CONTI_E2E_OUT ?? '/tmp/conti-switch.json'
        const shots = process.env.CONTI_E2E_SHOTDIR ?? '/tmp'
        const js = (c: string) => win.webContents.executeJavaScript(c)
        const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
        const r: Record<string, unknown> = {}
        try {
          r.before = ipcHandle!.currentRoot()
          r.menu = await js(`(() => { const b = document.querySelector('[title$="프로젝트 바꾸기"]'); if (!b) return 'no button'; b.click(); return 'ok' })()`)
          await wait(600)
          await writeFile(join(shots, 'switch_menu.png'), (await win.webContents.capturePage()).toPNG())
          const target = process.env.CONTI_E2E_SWITCH!
          r.click = await js(`(() => { const b = [...document.querySelectorAll('button[title]')].find((x) => x.title === ${JSON.stringify(target)}); if (!b) return 'no recent'; b.click(); return 'ok' })()`)
          await wait(2500)
          r.after = ipcHandle!.currentRoot()
          r.sidebarTitle = await js(`document.querySelector('[title$="프로젝트 바꾸기"]')?.textContent ?? ''`)
          await writeFile(join(shots, 'switch_after.png'), (await win.webContents.capturePage()).toPNG())
          // 닫기
          await js(`document.querySelector('[title$="프로젝트 바꾸기"]').click()`)
          await wait(400)
          r.closeClick = await js(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.includes('프로젝트 닫기')); if (!b) return 'no close'; b.click(); return 'ok' })()`)
          await wait(1500)
          r.closed = ipcHandle!.currentRoot()
          r.startScreen = await js(`document.body.textContent.includes('프로젝트 폴더를 열거나 새로 만듭니다')`)
        } catch (e) {
          r.error = String((e as Error).stack ?? e)
        }
        await writeFile(out, JSON.stringify(r, null, 2))
        app.quit()
      }, 2500)
    })
  } else if (process.env.CONTI_E2E_QA7) {
    // M7: 진단 내보내기 + 새 버전 알림(사내 서버 latest) + 설정 저장
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const out = process.env.CONTI_E2E_OUT ?? '/tmp/conti-qa7.json'
        const r: Record<string, unknown> = {}
        try {
          const h = ipcHandle!
          if (process.env.CONTI_E2E_SERVER) await h.appInfo.setSettings({ updateUrl: process.env.CONTI_E2E_SERVER })
          r.update = await h.appInfo.checkUpdate()
          r.settings = await h.appInfo.setSettings({ onboarded: true, onboardedAt: 1 })
          r.diag = await h.appInfo.exportDiagnostics(process.env.CONTI_E2E_DIAGDIR ?? '/tmp')
          await new Promise((res) => setTimeout(res, 1500))
          if (screenshotPath) await writeFile(screenshotPath, (await win.webContents.capturePage()).toPNG())
        } catch (e) {
          r.error = String((e as Error).stack ?? e)
        }
        await writeFile(out, JSON.stringify(r, null, 2))
        app.quit()
      }, 2500)
    })
  } else if (process.env.CONTI_E2E_QA5) {
    // M5 QA: 영상 재생(프록시·Range)·탐색·재생 진행, 다시 그리기 요청(승인 안 함 = 크레딧 0), 재가져오기 캐시
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const out = process.env.CONTI_E2E_OUT ?? '/tmp/conti-qa5.json'
        const seq = process.env.CONTI_E2E_QA5!
        const r: Record<string, unknown> = {}
        const js = (code: string) => win.webContents.executeJavaScript(code)
        const wait = (ms: number) => new Promise((res) => setTimeout(res, ms))
        try {
          const s = ipcHandle!.storeSnapshot(seq)!
          const proxy = s.source.proxy!
          const url = `conti-file://project/${proxy.split('/').map(encodeURIComponent).join('/')}`
          const full = await session.defaultSession.fetch(url)
          const part = await session.defaultSession.fetch(url, { headers: { range: 'bytes=1000-1999' } })
          r.range = { full: full.status, fullType: full.headers.get('content-type'), part: part.status, partLen: (await part.arrayBuffer()).byteLength, contentRange: part.headers.get('content-range') }
          await full.body?.cancel()
          // Conti 의 원본 영상은 탭 뒤에 있다 (기본은 컷 상세)
          r.videoTab = await js(`(() => { const b = [...document.querySelectorAll('[data-testid=conti-tabs] button')].find(x => x.textContent.trim() === '원본 영상'); b && b.click(); return !!b })()`)
          await wait(1500)
          r.video0 = await js(`(() => { const v = document.querySelector('video'); return v ? { ready: v.readyState, w: v.videoWidth, dur: Math.round(v.duration*10)/10, t: v.currentTime, err: v.error && v.error.message } : null })()`)
          // 컷 선택 → 탐색
          const target = s.shots.find((x) => !x.deleted && (x.tc?.inMs ?? 0) > 5000) ?? s.shots[1]
          r.clicked = await js(`(() => { const b = document.querySelector('[data-shot="${target.no}"]'); b && b.click(); return !!b })()`)
          await wait(1500)
          r.afterClick = await js(`({ header: document.querySelector('main')?.innerText.slice(0, 60), tabs: !!document.querySelector('[data-testid=conti-tabs]'), detail: !!document.querySelector('[data-testid=shot-detail]') })`)
          r.seek = { want: (target.tc?.inMs ?? 0) / 1000, video: await js(`(() => { const v = document.querySelector('video'); return v ? { t: Math.round(v.currentTime*100)/100, ready: v.readyState, seeking: v.seeking } : null })()`) }
          // 재생 1.5초
          await js(`window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', bubbles: true }))`)
          await wait(1500)
          r.play = await js(`(() => { const v = document.querySelector('video'); return v ? { t: Math.round(v.currentTime*100)/100, paused: v.paused } : null })()`)
          await js(`window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', bubbles: true }))`)
          // 다시 그리기 요청 (승인하지 않는다)
          const nos = s.shots.filter((x) => !x.deleted).slice(0, 2).map((x) => x.no)
          const req = await ipcHandle!.agentHost()!.requestSpend('panel_restyle', { seq, shotNos: nos })
          const prev = await ipcHandle!.agentHost()!.spendPreview(req.requestId)
          r.restyle = { count: req.count, status: req.status, items: prev.items.map((i) => ({ target: i.target, model: i.model, refs: i.refs })), promptHead: prev.items[0]?.prompt.split('\n')[0] }
          await ipcHandle!.agentHost()!.spendDecide(req.requestId, 'rejected')
          // 재가져오기 → 캐시 (AI 호출 0)
          if (process.env.CONTI_E2E_REIMPORT) {
            const t0 = Date.now()
            const again = await ipcHandle!.video.import({ kind: 'animatic', files: [process.env.CONTI_E2E_REIMPORT], seq, ep: s.ep, asr: true, ai: 'claude', overwrite: true })
            r.reimport = { ms: Date.now() - t0, ai: again.ai, cached: again.cached, shots: again.shots }
          }
        } catch (e) {
          r.error = String((e as Error).stack ?? e)
        }
        await writeFile(out, JSON.stringify(r, null, 2))
        if (screenshotPath) {
          const img = await win.webContents.capturePage()
          await writeFile(screenshotPath, img.toPNG())
        }
        app.quit()
      }, 3000)
    })
  } else if (process.env.CONTI_E2E_VIDEO) {
    // CONTI_E2E_VIDEO=<파일[,파일…]> CONTI_E2E_KIND=animatic|clips|longtake|audio CONTI_E2E_SEQ=S10 CONTI_E2E_AI=none|claude|codex|auto CONTI_E2E_ASR=0|1
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const out = process.env.CONTI_E2E_OUT ?? '/tmp/conti-e2e-video.json'
        const stages: Array<[number, string, number | undefined]> = []
        const t0 = Date.now()
        const orig = win.webContents.send.bind(win.webContents)
        win.webContents.send = ((ch: string, payload: unknown) => {
          if (ch === 'video:progress') {
            const p = payload as { stage: string; progress?: number }
            if (!stages.length || stages[stages.length - 1][1] !== p.stage) stages.push([Date.now() - t0, p.stage, p.progress])
          }
          return orig(ch, payload)
        }) as typeof win.webContents.send
        let r: unknown
        try {
          r = await ipcHandle!.video.import({
            kind: (process.env.CONTI_E2E_KIND as never) ?? 'animatic',
            files: process.env.CONTI_E2E_VIDEO!.split(','),
            seq: process.env.CONTI_E2E_SEQ ?? 'S10',
            ep: 'EP01',
            headingKo: process.env.CONTI_E2E_HEADING,
            asr: process.env.CONTI_E2E_ASR !== '0',
            ai: (process.env.CONTI_E2E_AI as never) ?? 'none',
            overwrite: true,
          })
        } catch (e) {
          r = { error: String((e as Error).stack ?? e) }
        }
        await writeFile(out, JSON.stringify({ result: r, stages }, null, 2))
        if (screenshotPath) {
          await new Promise((res) => setTimeout(res, 1500))
          const img = await win.webContents.capturePage()
          await writeFile(screenshotPath, img.toPNG())
        }
        app.quit()
      }, 2500)
    })
  } else if (process.env.CONTI_E2E_QA4) {
    // M4 QA: 실제 UI 조작(길이 끌기·주석 그리기·재생) + main(템플릿 실시간 반영·프로토콜 보안·동시 출력)
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const out = process.env.CONTI_E2E_OUT ?? '/tmp/conti-qa4.json'
        const seq = process.env.CONTI_E2E_QA4!
        const r: Record<string, unknown> = {}
        const js = (code: string) => win.webContents.executeJavaScript(code)
        const wait = (ms: number) => new Promise((res) => setTimeout(res, ms))
        const shotOf = (no: string) => ipcHandle!.storeSnapshot(seq)?.shots.find((x) => x.no === no)
        try {
          // 1) 프로토콜: 루트 밖 / 모르는 템플릿 / 폰트 CORS
          const f1 = await session.defaultSession.fetch('conti-file://project/..%2F..%2F..%2Fetc%2Fpasswd')
          const f2 = await session.defaultSession.fetch('conti-file://tpl/nope/style.css')
          const f3 = await session.defaultSession.fetch('conti-file://font/Pretendard-Regular.woff2')
          r.protocol = { escape: f1.status, unknownTpl: f2.status, font: f3.status, fontCors: f3.headers.get('access-control-allow-origin'), fontType: f3.headers.get('content-type') }
          // 2) 길이 끌기 (0010 오른쪽 끝을 +120px)
          const before = shotOf('0010')?.durationSec ?? null
          r.dragDom = await js(`(() => {
            const h = document.querySelectorAll('[role=separator]')[0]
            if (!h) return 'no handle'
            const b = h.getBoundingClientRect()
            const x = b.left + b.width / 2, y = b.top + b.height / 2
            h.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: x, clientY: y }))
            window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x + 120, clientY: y }))
            window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: x + 120, clientY: y }))
            return 'ok'
          })()`)
          await wait(700)
          r.drag = { before, after: shotOf('0010')?.durationSec ?? null }
          // 3) 주석 그리기: 0020 선택 → [주석] → 끌기
          await js(`document.querySelectorAll('[data-shot]').length`)
          r.selectDom = await js(`(() => { const b = document.querySelector('[data-shot="0020"]'); if (!b) return 'no cut'; b.click(); return 'ok' })()`)
          await wait(300)
          r.annotateDom = await js(`(async () => {
            const btn = [...document.querySelectorAll('button')].find(x => x.textContent.trim() === '주석')
            if (!btn) return 'no button'
            btn.click()
            await new Promise(r => setTimeout(r, 200))
            const ov = document.querySelector('.cursor-crosshair')
            if (!ov) return 'no overlay'
            const b = ov.getBoundingClientRect()
            const at = (fx, fy) => ({ bubbles: true, clientX: b.left + b.width * fx, clientY: b.top + b.height * fy })
            ov.dispatchEvent(new MouseEvent('mousedown', at(0.2, 0.7)))
            ov.dispatchEvent(new MouseEvent('mousemove', at(0.4, 0.6)))
            ov.dispatchEvent(new MouseEvent('mousemove', at(0.6, 0.5)))
            ov.dispatchEvent(new MouseEvent('mouseup', at(0.8, 0.4)))
            return 'ok'
          })()`)
          await wait(700)
          const ann = shotOf('0020')?.panels[0]?.annotations ?? []
          r.annotate = { count: ann.length, last: ann[ann.length - 1] }
          // 주석 닫기
          await js(`(() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent.trim() === '닫기'); b?.click(); return !!b })()`)
          await wait(200)
          // 3-1) 컷 상세에서 샷사이즈·지문 수정 → 저장되는가
          await js(`(() => {
            const sel = document.querySelector('[data-testid=detail-size]')
            Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, 'ECU')
            sel.dispatchEvent(new Event('change', { bubbles: true }))
            const inp = document.querySelector('[data-testid=detail-action]')
            inp.focus()
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(inp, 'QA 지문 수정')
            inp.dispatchEvent(new Event('input', { bubbles: true }))
            inp.blur()
            return true
          })()`)
          await wait(700)
          r.detailEdit = { size: shotOf('0020')?.sizeCode, action: shotOf('0020')?.actionKo }
          await js(`document.querySelector('[data-conti-tab=sheet]')?.click()`)
          await wait(1200)
          // 4) 미리보기 iframe 안 패널 수
          r.previewCells = await js(`(() => { const f = document.querySelector('iframe[title=layout]'); return f?.contentDocument?.querySelectorAll('.cell[data-shot]').length ?? -1 })()`)
          // 5) 시트 크게 보기·저장: Conti 의 시트 미리보기 [크게 보기·저장] → 전체 페이지 + PDF/PNG/애니매틱 버튼 → Esc 로 닫힘
          r.contiHasPlayer = await js(`!!document.querySelector('[data-testid=player-time]')`)
          await js(`document.querySelector('[data-testid=sheet-open]')?.click()`)
          await wait(1200)
          r.sheetViewer = await js(`(() => { const v = document.querySelector('[data-testid=sheet-viewer]'); if (!v) return null; return { buttons: [...v.querySelectorAll('button')].map(b => b.textContent.trim()).filter(t => /PDF|PNG|애니매틱/.test(t)), pages: v.querySelector('iframe[title=layout]')?.contentDocument?.querySelectorAll('.page').length ?? -1 } })()`)
          if (screenshotPath) await writeFile(screenshotPath.replace(/\.png$/, '_sheet.png'), (await win.webContents.capturePage()).toPNG())
          await js(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
          await wait(300)
          r.sheetClosed = await js(`!document.querySelector('[data-testid=sheet-viewer]')`)
          // 6) Template Lab: 복제 → style.css 수정 → 변경 이벤트·렌더 반영
          const changes: string[] = []
          const orig = win.webContents.send.bind(win.webContents)
          win.webContents.send = ((ch: string, payload: unknown) => {
            if (ch === 'layout:changed') changes.push(JSON.stringify(payload))
            return orig(ch, payload)
          }) as typeof win.webContents.send
          const dup = await ipcHandle!.layout.duplicate('placeholder-a4-6up', 'qa lab', false)
          await wait(500)
          changes.length = 0
          const { appendFile } = await import('node:fs/promises')
          await appendFile(join(dup.dir, 'style.css'), '\n.seq{color:rgb(255,0,0)}\n')
          await wait(900)
          const rendered = await ipcHandle!.layout.render(seq, { templateId: dup.id })
          r.lab = { id: dup.id, events: changes.length, applied: rendered.html.includes('.seq{color:rgb(255,0,0)}') }
          await (await import('node:fs/promises')).rm(dup.dir, { recursive: true, force: true }) // 검증용 복제본은 지운다
          // 7) 동시 출력 2번 → 버전 겹치지 않음 (두 번째는 같은 내용이라 재사용)
          const [a, b] = await Promise.all([ipcHandle!.layout.export(seq, 'pdf', { status: 'QA' }), ipcHandle!.layout.export(seq, 'pdf', { status: 'QA' })])
          r.concurrent = { a: [a.version, a.reused], b: [b.version, b.reused] }
          // 8) 상태 표기만 바꿔도 새 버전
          const c = await ipcHandle!.layout.export(seq, 'pdf', { status: '컨펌용' })
          r.statusChange = [c.version, c.reused]
        } catch (e) {
          r.error = String((e as Error).stack ?? e)
        }
        await writeFile(out, JSON.stringify(r, null, 2))
        if (screenshotPath) {
          const img = await win.webContents.capturePage()
          await writeFile(screenshotPath, img.toPNG())
        }
        app.quit()
      }, 3000)
    })
  } else if (process.env.CONTI_E2E_LAYOUT) {
    // CONTI_E2E_LAYOUT=<seq>: PDF → PNG → 애니매틱 출력 후 다시 PDF(재사용 확인), 결과 JSON 저장 후 종료
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const out = process.env.CONTI_E2E_OUT ?? '/tmp/conti-e2e-layout.json'
        const seq = process.env.CONTI_E2E_LAYOUT!
        const r: Record<string, unknown> = {}
        for (const k of ['pdf', 'png', 'animatic', 'pdf'] as const) {
          try {
            r[r[k] ? `${k}_again` : k] = await ipcHandle!.layout.export(seq, k)
          } catch (e) {
            r[r[k] ? `${k}_again` : k] = { error: String(e) }
          }
        }
        await writeFile(out, JSON.stringify(r, null, 2))
        if (screenshotPath) {
          const img = await win.webContents.capturePage()
          await writeFile(screenshotPath, img.toPNG())
        }
        app.quit()
      }, 2500)
    })
  } else if (process.env.CONTI_E2E_GEN) {
    // CONTI_E2E_GEN=<seq>: 가짜 higgsfield(CONTI_HIGGSFIELD_BIN)로 생성 흐름을 끝까지 돌리고 결과·캡처 저장 후 종료
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const out = process.env.CONTI_E2E_OUT ?? '/tmp/conti-e2e-gen.json'
        try {
          const r = await ipcHandle!.e2eGenerate(process.env.CONTI_E2E_GEN!, Number(process.env.CONTI_E2E_N ?? 2), (process.env.CONTI_E2E_DECISION as 'approved' | 'pilot') ?? 'approved', Number(process.env.CONTI_E2E_WAIT_MS ?? 60000))
          await writeFile(out, JSON.stringify(r, null, 2))
        } catch (e) {
          await writeFile(out, JSON.stringify({ error: String(e) }))
        }
        if (screenshotPath) {
          await new Promise((r) => setTimeout(r, 1200))
          const img = await win.webContents.capturePage()
          await writeFile(screenshotPath, img.toPNG())
        }
        app.quit()
      }, 2500)
    })
  } else if (screenshotPath) {
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const img = await win.webContents.capturePage()
        await writeFile(screenshotPath, img.toPNG())
        app.quit()
      }, 1500)
    })
  }

  return win
}

app.whenReady().then(async () => {
  const ipc = registerIpc(() => mainWindow)
  ipcHandle = ipc
  // conti-file://project/<rel> = 프로젝트 파일 / font/<file> = 번들 폰트 / tpl/<templateId>/<rel> = 템플릿 폴더 에셋.
  // 미리보기 iframe(srcdoc)·출력용 숨은 창(file://) 모두 다른 출처라 폰트를 읽으려면 CORS 헤더가 필요하다.
  protocol.handle('conti-file', async (req) => {
    const u = new URL(req.url)
    const rel = decodeURIComponent(u.pathname.replace(/^\//, ''))
    let base: string | undefined
    let sub = rel
    if (u.hostname === 'project') base = ipc.currentRoot() ?? undefined
    else if (u.hostname === 'font') base = ipc.layout.fontsDir()
    else if (u.hostname === 'tpl') {
      const [id, ...rest] = rel.split('/')
      base = ipc.layout.templateDir(id)
      sub = rest.join('/')
    }
    if (!base) return new Response('not found', { status: 404 })
    try {
      const file = absPath(base, sub)
      const range = req.headers.get('range')
      // <video> 탐색은 206 부분 응답이 필요하다 — net.fetch(file://) 는 Range 를 무시하고 200 을 준다 (QA M5 에서 발견)
      if (range) {
        const m = /bytes=(\d*)-(\d*)/.exec(range)
        const size = (await stat(file)).size
        let start = m?.[1] ? Number(m[1]) : NaN
        let end = m?.[2] ? Number(m[2]) : size - 1
        if (Number.isNaN(start)) {
          start = Math.max(0, size - (Number(m?.[2]) || 0)) // bytes=-N (끝에서 N)
          end = size - 1
        }
        end = Math.min(end, size - 1)
        if (start >= size || start > end) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } })
        const stream = Readable.toWeb(createReadStream(file, { start, end })) as unknown as ReadableStream
        return new Response(stream, {
          status: 206,
          headers: {
            'content-range': `bytes ${start}-${end}/${size}`,
            'content-length': String(end - start + 1),
            'accept-ranges': 'bytes',
            'content-type': sub.endsWith('.mp4') ? 'video/mp4' : sub.endsWith('.wav') ? 'audio/wav' : 'application/octet-stream',
            'access-control-allow-origin': '*',
          },
        })
      }
      const res = await net.fetch(pathToFileURL(file).toString())
      const headers = new Headers(res.headers)
      headers.set('accept-ranges', 'bytes')
      headers.set('access-control-allow-origin', '*')
      if (sub.endsWith('.woff2')) headers.set('content-type', 'font/woff2')
      if (sub.endsWith('.mp4')) headers.set('content-type', 'video/mp4')
      return new Response(res.body, { status: res.status, headers })
    } catch {
      return new Response('forbidden', { status: 403 })
    }
  })
  // CONTI_OPEN=<프로젝트 폴더> 로 띄우면 시작 화면 없이 바로 연다 (개발·검증용)
  if (process.env.CONTI_OPEN) await ipc.openProject(process.env.CONTI_OPEN).catch((e) => console.error(e))
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

let shuttingDown = false
app.on('before-quit', (e) => {
  if (shuttingDown || !ipcHandle) return
  e.preventDefault()
  shuttingDown = true
  void ipcHandle.shutdown().finally(() => app.quit())
})
