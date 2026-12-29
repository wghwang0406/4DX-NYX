import { useEffect, useState } from 'react'
import { LogOut, User } from 'lucide-react'
import { ROLE_LABEL, type TeamMe } from '../../../shared/team-ipc'

/** 팀 서버 브라우저 — 누구로 들어왔는지 + 로그아웃 */
export default function WebUser({ compact }: { compact?: boolean }) {
  const [me, setMe] = useState<TeamMe | null>(null)
  useEffect(() => {
    void window.conti.team.me().then(setMe).catch(() => setMe(null))
  }, [])
  if (!me) return null
  const logout = async () => {
    await fetch('/api/logout', { method: 'POST', headers: { 'x-nyx': '1' } })
    location.reload()
  }
  return (
    <div data-testid="web-user" className={`flex items-center gap-2 text-[12px] ${compact ? 'mb-1 rounded-md px-2 py-1.5 text-muted' : 'mt-3 rounded-md border border-line px-3 py-2'}`}>
      <User size={13} className="shrink-0" />
      <span className="min-w-0 flex-1 truncate">
        {me.name} <span className="text-[11px] text-muted">· {ROLE_LABEL[me.role]}</span>
      </span>
      <button data-testid="web-logout" onClick={() => void logout()} title="로그아웃" className="shrink-0 text-muted hover:text-ink">
        <LogOut size={13} />
      </button>
    </div>
  )
}
