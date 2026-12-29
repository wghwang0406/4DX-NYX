import { useEffect, useState } from 'react'
import { Copy, Power, RefreshCw, Trash2, UserPlus, Users } from 'lucide-react'
import { ROLE_LABEL, type TeamMe, type TeamRole, type TeamStatus, type TeamUser } from '../../../shared/team-ipc'

const clean = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
const input = 'rounded-md border border-line bg-bg px-2 py-1 text-[12px] outline-none focus:border-accent'

/**
 * 팀 서버 — 서버 PC 의 앱 창: 켜기/끄기·접속 주소·계정·공유 프로젝트.
 * 팀원 브라우저: 내 이름·역할과 공유 프로젝트 (관리자면 계정도 관리).
 */
export default function TeamServerPanel() {
  const web = window.conti.mode === 'web'
  const [st, setSt] = useState<TeamStatus | null>(null)
  const [me, setMe] = useState<TeamMe | null>(null)
  const [users, setUsers] = useState<TeamUser[]>([])
  const [err, setErr] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [port, setPort] = useState('8790')
  const [admin, setAdmin] = useState({ name: '', password: '' })
  const [nu, setNu] = useState<{ name: string; password: string; role: TeamRole }>({ name: '', password: '', role: 'worker' })
  const isAdmin = me?.role === 'admin'

  async function load() {
    setErr(null)
    try {
      const [s, m] = await Promise.all([window.conti.team.status(), window.conti.team.me()])
      setSt(s)
      setMe(m)
      if (m.role === 'admin') setUsers(await window.conti.team.users())
    } catch (e) {
      setErr(clean(e))
    }
  }
  useEffect(() => {
    void load()
  }, [])
  const run = async (f: () => Promise<unknown>, done?: string) => {
    setErr(null)
    setMsg(null)
    try {
      await f()
      if (done) setMsg(done)
    } catch (e) {
      setErr(clean(e))
    }
    void load()
  }
  const firstTime = !web && st && !st.running && st.users === 0

  return (
    <div className="space-y-3" data-testid="team-panel">
      <section className="rounded-lg border border-line bg-panel p-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-[14px] font-semibold">
              <Users size={15} /> 팀 서버 {st?.running ? <span className="rounded bg-emerald-500/20 px-1.5 text-[11px] font-normal text-emerald-300">켜짐</span> : <span className="rounded bg-panel-2 px-1.5 text-[11px] font-normal text-muted">꺼짐</span>}
            </div>
            <div className="text-[12px] text-muted">
              {web
                ? `${me?.name ?? ''} · ${me ? ROLE_LABEL[me.role] : ''} 로 접속 중 — 같은 프로젝트를 팀원과 함께 씁니다`
                : '이 PC 를 서버로 — 팀원은 설치 없이 사내망 브라우저로 같은 프로젝트에 들어옵니다. 생성은 이 PC 에 로그인된 Claude·Higgsfield 계정으로 합니다'}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button onClick={() => void load()} className="flex items-center gap-1 rounded-md border border-line px-2 py-1 text-[12px] text-muted hover:text-ink">
              <RefreshCw size={12} /> 새로 고침
            </button>
            {!web && st?.running && (
              <button data-testid="team-stop" onClick={() => void run(() => window.conti.team.stop(), '팀 서버를 껐습니다')} className="flex items-center gap-1 rounded-md border border-red-900/60 px-2 py-1 text-[12px] text-red-300 hover:bg-red-950/40">
                <Power size={12} /> 끄기
              </button>
            )}
          </div>
        </div>
        {!web && st && !st.running && (
          <div className="mt-3 flex flex-wrap items-end gap-2 text-[12px]">
            {firstTime && (
              <>
                <label className="flex flex-col gap-0.5">
                  <span className="text-[11px] text-muted">관리자 이름 (처음 한 번)</span>
                  <input data-testid="team-admin-name" value={admin.name} onChange={(e) => setAdmin({ ...admin, name: e.target.value })} className={input} />
                </label>
                <label className="flex flex-col gap-0.5">
                  <span className="text-[11px] text-muted">비밀번호</span>
                  <input data-testid="team-admin-password" type="password" value={admin.password} onChange={(e) => setAdmin({ ...admin, password: e.target.value })} className={input} />
                </label>
              </>
            )}
            <label className="flex flex-col gap-0.5">
              <span className="text-[11px] text-muted">포트</span>
              <input data-testid="team-port" value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, ''))} className={`${input} w-20`} />
            </label>
            <button
              data-testid="team-start"
              disabled={!!firstTime && (!admin.name || admin.password.length < 4)}
              onClick={() => void run(() => window.conti.team.start({ port: Number(port) || 8790, admin: firstTime ? admin : undefined }), '팀 서버를 켰습니다 — 아래 주소를 팀원에게 알려 주세요')}
              className="flex items-center gap-1 rounded-md bg-accent px-3 py-1.5 font-medium text-white hover:brightness-110 disabled:opacity-50"
            >
              <Power size={12} /> 팀 서버 켜기
            </button>
          </div>
        )}
        {st?.running && !web && (
          <div className="mt-3 space-y-1 text-[12px]" data-testid="team-urls">
            <div className="text-[11px] text-muted">접속 주소 (같은 사내망에서) · 접속 중 {st.clients}</div>
            {st.urls.map((u) => (
              <div key={u} className="flex items-center gap-2 font-mono">
                {u}
                <button onClick={() => void navigator.clipboard?.writeText(u)} className="text-muted hover:text-ink" title="주소 복사">
                  <Copy size={12} />
                </button>
              </div>
            ))}
          </div>
        )}
        {err && <div className="mt-2 text-[12px] text-red-300">{err}</div>}
        {msg && <div className="mt-2 text-[12px] text-accent">{msg}</div>}
      </section>

      <section className="rounded-lg border border-line bg-panel p-4" data-testid="team-shared">
        <div className="mb-2 flex items-center justify-between">
          <div className="text-[13px] font-semibold">팀에 공유한 프로젝트</div>
          {isAdmin && !web && st?.windowRoot && !st.shared.some((p) => p.root === st.windowRoot) && (
            <button data-testid="team-share" onClick={() => void run(() => window.conti.team.share(), '이 프로젝트를 팀에 공유했습니다')} className="rounded-md border border-line px-2 py-1 text-[12px] hover:bg-panel-2">
              지금 연 프로젝트 공유
            </button>
          )}
        </div>
        {!st?.shared.length && <div className="text-[12px] text-muted">아직 없습니다{!web ? ' — 팀 서버를 켜면 지금 연 프로젝트가 공유됩니다' : ''}</div>}
        {st?.shared.map((p) => (
          <div key={p.root} className="flex items-center justify-between border-t border-line/60 py-1.5 text-[12px] first:border-t-0">
            <span>
              {p.title} <span className="ml-1 font-mono text-[11px] text-muted">{p.code}</span>
              {!web && <span className="ml-2 text-[11px] text-muted">{p.root}</span>}
            </span>
            {isAdmin && (
              <button onClick={() => void run(() => window.conti.team.unshare(p.root))} className="text-[11px] text-muted hover:text-red-300">
                공유 해제
              </button>
            )}
          </div>
        ))}
      </section>

      {isAdmin && (
        <section className="rounded-lg border border-line bg-panel p-4" data-testid="team-users">
          <div className="mb-2 text-[13px] font-semibold">팀원 계정</div>
          <table className="w-full text-[12px]">
            <tbody>
              {users.map((u) => (
                <tr key={u.id} data-team-user={u.name} className="border-t border-line/60">
                  <td className="py-1.5">{u.name}</td>
                  <td>
                    <select value={u.role} onChange={(e) => void run(() => window.conti.team.updateUser(u.id, { role: e.target.value as TeamRole }))} className={input}>
                      {(Object.keys(ROLE_LABEL) as TeamRole[]).map((r) => (
                        <option key={r} value={r}>
                          {ROLE_LABEL[r]}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <label className="flex items-center gap-1 text-muted">
                      <input type="checkbox" checked={u.active} onChange={(e) => void run(() => window.conti.team.updateUser(u.id, { active: e.target.checked }))} /> 사용
                    </label>
                  </td>
                  <td className="text-right">
                    <button
                      onClick={() => {
                        const pw = window.prompt(`${u.name} 의 새 비밀번호 (4자 이상)`)
                        if (pw) void run(() => window.conti.team.updateUser(u.id, { password: pw }), '비밀번호를 바꿨습니다 (다시 로그인해야 합니다)')
                      }}
                      className="mr-2 text-[11px] text-muted hover:text-ink"
                    >
                      비밀번호
                    </button>
                    <button
                      onClick={() => {
                        if (window.confirm(`${u.name} 계정을 지울까요?`)) void run(() => window.conti.team.removeUser(u.id))
                      }}
                      className="text-muted hover:text-red-300"
                      title="계정 지우기"
                    >
                      <Trash2 size={12} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-line/60 pt-2 text-[12px]">
            <input data-testid="team-new-name" value={nu.name} onChange={(e) => setNu({ ...nu, name: e.target.value })} placeholder="이름" className={`${input} w-28`} />
            <input data-testid="team-new-password" type="password" value={nu.password} onChange={(e) => setNu({ ...nu, password: e.target.value })} placeholder="비밀번호" className={`${input} w-28`} />
            <select data-testid="team-new-role" value={nu.role} onChange={(e) => setNu({ ...nu, role: e.target.value as TeamRole })} className={input}>
              {(Object.keys(ROLE_LABEL) as TeamRole[]).map((r) => (
                <option key={r} value={r}>
                  {ROLE_LABEL[r]}
                </option>
              ))}
            </select>
            <button
              data-testid="team-add-user"
              disabled={!nu.name || nu.password.length < 4}
              onClick={() => void run(() => window.conti.team.addUser(nu).then(() => setNu({ name: '', password: '', role: 'worker' })), '계정을 만들었습니다')}
              className="flex items-center gap-1 rounded-md border border-line px-2 py-1 hover:bg-panel-2 disabled:opacity-50"
            >
              <UserPlus size={12} /> 계정 만들기
            </button>
            <span className="text-[11px] text-muted">작업자 = 편집·생성 · 검수자 = 보기·승인 · 관리자 = 계정·공유</span>
          </div>
        </section>
      )}
    </div>
  )
}
