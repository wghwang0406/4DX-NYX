// 팀 서버 — 서버 PC 에서 띄우고 팀원이 사내망 브라우저로 접속한다 (PLAN B).
// 같은 화면(web.html)·같은 처리기(rpc.dispatch)를 HTTP 로 연다:
//   POST /api/login · /api/logout · GET /api/me
//   POST /rpc/<채널>  {args: [...]}       ← 로그인 세션 필수, 권한은 rpc.denied
//   GET  /events                          ← SSE 푸시 (Hub)
//   GET  /files/<프로젝트 상대경로>        ← 세션이 연 프로젝트 안만, Range(206)
//   POST /upload?name=<파일 이름>          ← 시나리오 등 올리기 → <프로젝트>/.conti/uploads/
//   그 밖 = 화면 정적 파일 (out/renderer)
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, readFile, stat } from 'node:fs/promises'
import { networkInterfaces } from 'node:os'
import { extname, join, normalize, resolve, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import { pipeline } from 'node:stream/promises'
import { safeName } from '@conti/domain'
import { dispatch, RpcError, type Caller } from './rpc'
import type { Hub } from './hub'
import type { TeamDb } from './team'

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.pdf': 'application/pdf',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
}
const MAX_UPLOAD = 600 * 1024 * 1024
const COOKIE = 'nyx_session'

export interface TeamServerOptions {
  port: number
  host?: string
  team: TeamDb
  hub: Hub
  /** 화면 정적 파일 폴더 (out/renderer) */
  staticDir: string
}

export interface TeamServer {
  port: number
  urls: string[]
  stop(): Promise<void>
}

/** 이 PC 의 사내망 주소들 */
export function lanUrls(port: number): string[] {
  const out: string[] = []
  for (const list of Object.values(networkInterfaces())) for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) out.push(`http://${a.address}:${port}`)
  return out.length ? out : [`http://127.0.0.1:${port}`]
}

const cookieOf = (req: IncomingMessage): string | undefined =>
  (req.headers.cookie ?? '')
    .split(';')
    .map((x) => x.trim())
    .find((x) => x.startsWith(`${COOKIE}=`))
    ?.slice(COOKIE.length + 1)

function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers })
  res.end(JSON.stringify(body))
}

async function body(req: IncomingMessage, limit = 4 * 1024 * 1024): Promise<string> {
  const chunks: Buffer[] = []
  let n = 0
  for await (const c of req) {
    n += (c as Buffer).length
    if (n > limit) throw new RpcError(413, '요청이 너무 큽니다')
    chunks.push(c as Buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/** 프로젝트 안의 경로만 (../ 로 밖을 못 본다) */
function inside(root: string, rel: string): string | null {
  const abs = resolve(root, normalize(decodeURIComponent(rel)).replace(/^([/\\])+/, ''))
  return abs === resolve(root) || abs.startsWith(resolve(root) + sep) ? abs : null
}

async function sendFile(req: IncomingMessage, res: ServerResponse, abs: string, cache = 'no-cache') {
  let st
  try {
    st = await stat(abs)
  } catch {
    res.writeHead(404).end()
    return
  }
  if (!st.isFile()) {
    res.writeHead(404).end()
    return
  }
  const type = MIME[extname(abs).toLowerCase()] ?? 'application/octet-stream'
  const range = /bytes=(\d*)-(\d*)/.exec(String(req.headers.range ?? ''))
  if (range) {
    const start = range[1] ? Number(range[1]) : Math.max(0, st.size - Number(range[2]))
    const end = range[1] && range[2] ? Math.min(Number(range[2]), st.size - 1) : st.size - 1
    if (start >= st.size || start > end) {
      res.writeHead(416, { 'content-range': `bytes */${st.size}` }).end()
      return
    }
    res.writeHead(206, { 'content-type': type, 'content-length': end - start + 1, 'content-range': `bytes ${start}-${end}/${st.size}`, 'accept-ranges': 'bytes', 'cache-control': cache })
    createReadStream(abs, { start, end }).pipe(res)
    return
  }
  res.writeHead(200, { 'content-type': type, 'content-length': st.size, 'accept-ranges': 'bytes', 'cache-control': cache })
  createReadStream(abs).pipe(res)
}

function errorStatus(e: unknown): { status: number; body: Record<string, unknown> } {
  const err = e as Error & { status?: number; code?: string; current?: unknown; by?: string }
  const message = (err?.message ?? String(e)).replace(/^Error: /, '')
  if (e instanceof RpcError) return { status: e.status, body: { error: message } }
  if (err?.code === 'conflict') return { status: 409, body: { error: message, code: 'conflict', current: err.current } }
  if (err?.code === 'duplicate') return { status: 409, body: { error: message, code: 'duplicate', by: err.by } }
  if (err?.code === 'locked') return { status: 423, body: { error: message, code: 'locked' } }
  return { status: 500, body: { error: message } }
}

export async function startTeamServer(o: TeamServerOptions): Promise<TeamServer> {
  const callerOf = (req: IncomingMessage): Caller | null => {
    const s = o.team.session(cookieOf(req))
    if (!s) return null
    return { userId: s.user.id, userName: s.user.name, role: s.user.role, local: false, session: s.token, projectRoot: s.root }
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    const path = url.pathname
    try {
      // 다른 사이트가 몰래 부르지 못하게 — 쓰기 요청은 이 화면만 붙이는 머리를 요구한다 (교차 출처면 사전 확인에서 막힌다)
      if (req.method === 'POST' && req.headers['x-nyx'] !== '1') return json(res, 403, { error: '잘못된 요청' })

      if (path === '/api/login' && req.method === 'POST') {
        const { name, password } = JSON.parse(await body(req)) as { name?: string; password?: string }
        const r = o.team.login(String(name ?? ''), String(password ?? ''))
        if (!r) return json(res, 401, { error: '이름 또는 비밀번호가 맞지 않습니다' })
        return json(res, 200, { user: r.user }, { 'set-cookie': `${COOKIE}=${r.token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${14 * 86400}` })
      }
      if (path === '/api/logout' && req.method === 'POST') {
        const t = cookieOf(req)
        if (t) o.team.logout(t)
        return json(res, 200, { ok: true }, { 'set-cookie': `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0` })
      }
      if (path === '/api/me') {
        const c = callerOf(req)
        if (!c) return json(res, 401, { error: '로그인이 필요합니다' })
        return json(res, 200, { user: { id: c.userId, name: c.userName, role: c.role }, root: c.projectRoot, projects: o.team.projects() })
      }

      if (path.startsWith('/rpc/') && req.method === 'POST') {
        const c = callerOf(req)
        if (!c) return json(res, 401, { error: '로그인이 필요합니다' })
        const channel = decodeURIComponent(path.slice(5))
        const { args } = JSON.parse((await body(req)) || '{}') as { args?: unknown[] }
        try {
          const value = await dispatch(c, channel, Array.isArray(args) ? args : [])
          return json(res, 200, { value: value === undefined ? null : value })
        } catch (e) {
          const { status, body: b } = errorStatus(e)
          return json(res, status, b)
        }
      }

      if (path === '/events') {
        const c = callerOf(req)
        if (!c) return json(res, 401, { error: '로그인이 필요합니다' })
        o.hub.addClient({ id: randomUUID(), res, userId: c.userId, root: () => o.team.session(c.session)?.root ?? null })
        return
      }

      if (path.startsWith('/files/')) {
        const c = callerOf(req)
        if (!c) return json(res, 401, { error: '로그인이 필요합니다' })
        if (!c.projectRoot) return json(res, 404, { error: '연 프로젝트가 없습니다' })
        const abs = inside(c.projectRoot, path.slice('/files/'.length))
        if (!abs) return json(res, 403, { error: '프로젝트 밖입니다' })
        return sendFile(req, res, abs)
      }

      if (path === '/upload' && req.method === 'POST') {
        const c = callerOf(req)
        if (!c) return json(res, 401, { error: '로그인이 필요합니다' })
        if (c.role === 'reviewer') return json(res, 403, { error: '검수자는 올릴 수 없습니다' })
        if (!c.projectRoot) return json(res, 400, { error: '프로젝트를 먼저 여세요' })
        if (Number(req.headers['content-length'] ?? 0) > MAX_UPLOAD) return json(res, 413, { error: '파일이 너무 큽니다 (600MB 까지)' })
        const name = safeName(url.searchParams.get('name') ?? 'upload') || 'upload'
        const rel = `.conti/uploads/${randomUUID().slice(0, 8)}__${name}`
        const abs = join(c.projectRoot, rel)
        await mkdir(join(c.projectRoot, '.conti', 'uploads'), { recursive: true })
        await pipeline(req, createWriteStream(abs))
        return json(res, 200, { rel, name })
      }

      // 화면 — 정적 파일, 모르는 경로는 web.html (앱 안 이동)
      if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: '허용되지 않음' })
      const rel = path === '/' ? 'web.html' : path.slice(1)
      const abs = inside(o.staticDir, rel)
      if (abs && (await stat(abs).catch(() => null))?.isFile()) return sendFile(req, res, abs, rel.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache')
      res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-cache' })
      res.end(await readFile(join(o.staticDir, 'web.html')))
    } catch (e) {
      const { status, body: b } = errorStatus(e)
      if (!res.headersSent) json(res, status, b)
      else res.end()
    }
  })

  await new Promise<void>((ok, fail) => {
    server.once('error', fail)
    server.listen(o.port, o.host ?? '0.0.0.0', () => ok())
  })
  const port = (server.address() as { port: number }).port
  return {
    port,
    urls: lanUrls(port),
    stop: () =>
      new Promise<void>((ok) => {
        server.closeAllConnections?.()
        server.close(() => ok())
      }),
  }
}
