import { useEffect, useState } from 'react'
import { Coins, RefreshCw } from 'lucide-react'
import type { CreditsView } from '../../../shared/notify-ipc'

/** Higgsfield 계정 잔액 — 사이드바 아래. 누르면 다시 읽는다 (account status, 크레딧 0). 생성이 끝나면 메인이 다시 읽어 보내 준다. */
export default function CreditsChip({ open }: { open: boolean }) {
  const [c, setC] = useState<CreditsView | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    void window.conti.credits.get().then(setC)
    return window.conti.onCredits(setC)
  }, [])
  const refresh = async () => {
    setBusy(true)
    try {
      setC(await window.conti.credits.get(true))
    } finally {
      setBusy(false)
    }
  }
  const amount = c?.credits != null ? (Math.round(c.credits * 100) / 100).toLocaleString('ko-KR') : '—'
  const low = c?.credits != null && c.credits < 10
  const title = c?.error
    ? `크레딧을 읽지 못했습니다: ${c.error}\n설정 › 계정에서 Higgsfield 로그인을 확인하세요`
    : `Higgsfield 크레딧 ${amount}${c?.plan ? ` · ${c.plan}` : ''}${c?.email ? `\n${c.email}` : ''}${c?.at ? `\n${new Date(c.at).toLocaleTimeString('ko-KR')} 기준 · 눌러서 다시 읽기` : ''}`
  return (
    <button
      data-testid="credits-chip"
      onClick={() => void refresh()}
      title={title}
      className={`mb-1 flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-[12px] hover:bg-panel-2 ${open ? '' : 'justify-center'} ${low ? 'text-amber-400' : 'text-muted'}`}
    >
      {busy ? <RefreshCw size={15} className="shrink-0 animate-spin" /> : <Coins size={15} className="shrink-0" />}
      {open && (
        <span className="truncate">
          크레딧 <b className={low ? '' : 'text-ink'}>{amount}</b>
          {c?.plan ? <span className="ml-1 text-[10.5px] opacity-70">{c.plan}</span> : null}
        </span>
      )}
    </button>
  )
}
