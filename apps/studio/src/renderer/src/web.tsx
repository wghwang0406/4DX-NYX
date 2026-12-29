// 팀 서버 웹 — 서버 PC 의 NYX 에 사내망 브라우저로 접속. 로그인한 뒤 같은 화면(App)을 HTTP 통로로 띄운다.
import React, { useState } from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { createConti } from '../../shared/client'
import './index.css'

const root = ReactDOM.createRoot(document.getElementById('root')!)

/** HTTP 통로 — 처리기 호출은 POST /rpc/<채널>, 푸시는 SSE /events 하나로 받아 채널별로 나눈다 */
function httpTransport() {
  const listeners = new Map<string, Set<(p: unknown) => void>>()
  let es: EventSource | null = null
  const ensure = () => {
    if (es) return
    es = new EventSource('/events')
    es.onmessage = (m) => {
      try {
        const { ch, p } = JSON.parse(m.data) as { ch: string; p: unknown }
        for (const fn of listeners.get(ch) ?? []) fn(p)
      } catch {
        /* 모르는 줄은 버린다 */
      }
    }
  }
  return createConti({
    async invoke(channel, ...args) {
      const r = await fetch(`/rpc/${encodeURIComponent(channel)}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-nyx': '1' }, body: JSON.stringify({ args }) })
      const j = (await r.json().catch(() => ({}))) as { value?: unknown; error?: string; code?: string; current?: unknown }
      if (r.status === 401) {
        location.reload()
        throw new Error('로그인이 필요합니다')
      }
      if (!r.ok) throw Object.assign(new Error(j.error ?? `요청 실패 (${r.status})`), { code: j.code, current: j.current, status: r.status })
      return j.value
    },
    on(channel, fn) {
      ensure()
      const set = listeners.get(channel) ?? new Set()
      set.add(fn)
      listeners.set(channel, set)
      return () => set.delete(fn)
    },
    platform: 'web',
    fileUrl: (rel) => `/files/${rel.split('/').map(encodeURIComponent).join('/')}`,
    mode: 'web',
  })
}

function Login({ onDone }: { onDone: () => void }) {
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setErr(null)
    const r = await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-nyx': '1' }, body: JSON.stringify({ name, password }) })
    setBusy(false)
    if (r.ok) onDone()
    else setErr(((await r.json().catch(() => ({}))) as { error?: string }).error ?? '로그인하지 못했습니다')
  }
  return (
    <div className="flex h-screen items-center justify-center bg-bg text-ink">
      <form data-testid="web-login" onSubmit={(e) => void submit(e)} className="w-[320px] space-y-3 rounded-xl border border-line bg-panel p-6">
        <div>
          <div className="text-[18px] font-semibold tracking-wide">NYX</div>
          <div className="text-[12px] text-muted">팀 서버 — 관리자에게 받은 이름과 비밀번호로 들어오세요</div>
        </div>
        <input data-testid="web-login-name" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="이름" className="w-full rounded-md border border-line bg-bg px-3 py-2 text-[13px] outline-none focus:border-accent" />
        <input data-testid="web-login-password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="비밀번호" className="w-full rounded-md border border-line bg-bg px-3 py-2 text-[13px] outline-none focus:border-accent" />
        {err && <div className="text-[12px] text-red-300">{err}</div>}
        <button data-testid="web-login-submit" disabled={busy || !name || !password} className="w-full rounded-md bg-accent py-2 text-[13px] font-medium text-white hover:brightness-110 disabled:opacity-50">
          {busy ? '들어가는 중…' : '들어가기'}
        </button>
      </form>
    </div>
  )
}

async function boot() {
  const me = await fetch('/api/me')
  if (!me.ok) {
    root.render(<Login onDone={() => void boot()} />)
    return
  }
  const conti = httpTransport()
  // 서버 PC 의 탐색기 열기 대신 브라우저에서 파일을 연다(내려받기)
  conti.layout.reveal = async (rel: string) => {
    window.open(conti.fileUrl(rel), '_blank')
  }
  conti.layout.openFolder = async () => {
    window.alert('템플릿 폴더는 서버 PC 에서 엽니다')
  }
  window.conti = conti
  root.render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  )
}

void boot()
