import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, Bell, CheckCircle2, Info, X, XCircle } from 'lucide-react'
import type { NotifyItem } from '../../../shared/notify-ipc'

const ICON = { ok: CheckCircle2, fail: XCircle, warn: AlertTriangle, info: Info } as const
const COLOR = { ok: 'text-emerald-400', fail: 'text-red-400', warn: 'text-amber-400', info: 'text-muted' } as const
const when = (t: number) => {
  const d = Date.now() - t
  if (d < 60_000) return '방금'
  if (d < 3600_000) return `${Math.floor(d / 60_000)}분 전`
  return new Date(t).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function Row({ n, onGo, compact }: { n: NotifyItem; onGo?: (n: NotifyItem) => void; compact?: boolean }) {
  const Icon = ICON[n.level]
  return (
    <button
      data-notify={n.level}
      onClick={() => onGo?.(n)}
      className={`flex w-full gap-2 px-3 py-2 text-left ${onGo && n.target ? 'hover:bg-panel-2' : 'cursor-default'} ${!n.read && !compact ? 'bg-accent/5' : ''}`}
    >
      <Icon size={15} className={`mt-0.5 shrink-0 ${COLOR[n.level]}`} />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-2">
          <span className="truncate text-[12.5px] font-medium">{n.title}</span>
          {!compact && <span className="shrink-0 text-[10.5px] text-muted">{when(n.at)}</span>}
        </div>
        {(n.lines ?? []).slice(0, compact ? 2 : 6).map((l, i) => (
          <div key={i} className="truncate text-[11.5px] text-muted" title={l}>
            {l}
          </div>
        ))}
      </div>
    </button>
  )
}

/**
 * 알림 — 무엇이 됐고 안 됐는지. 헤더의 종(안 읽은 수) + 새 알림은 오른쪽 아래에 잠깐 뜬다.
 * 누르면 그 화면(씬·컷)으로 간다. 창이 뒤에 있을 땐 메인이 macOS 알림을 띄운다.
 */
export default function NotifyBell({ root, onGo }: { root: string | null; onGo: (target: NonNullable<NotifyItem['target']>) => void }) {
  const [items, setItems] = useState<NotifyItem[]>([])
  const [open, setOpen] = useState(false)
  const [toasts, setToasts] = useState<NotifyItem[]>([])
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    void window.conti.notify.list().then(setItems)
    const off1 = window.conti.onNotify((n) => {
      setItems((xs) => [n, ...xs].slice(0, 100))
      setToasts((t) => [n, ...t].slice(0, 3))
      setTimeout(() => setToasts((t) => t.filter((x) => x.id !== n.id)), 7000)
    })
    const off2 = window.conti.onNotifyOpen((n) => go(n))
    return () => {
      off1()
      off2()
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false)
    }
    window.addEventListener('mousedown', close)
    return () => window.removeEventListener('mousedown', close)
  }, [open])

  const go = (n: NotifyItem) => {
    if (!n.target || (n.root && root && n.root !== root)) return
    setOpen(false)
    setToasts((t) => t.filter((x) => x.id !== n.id))
    onGo(n.target)
  }
  const unread = items.filter((n) => !n.read).length

  return (
    <div ref={box} className="no-drag relative">
      <button
        data-testid="notify-bell"
        onClick={() => {
          const next = !open
          setOpen(next)
          if (next && unread) {
            void window.conti.notify.markRead()
            setItems((xs) => xs.map((n) => ({ ...n, read: true })))
          }
        }}
        title="알림 — 끝난 작업·실패한 작업"
        className="relative rounded-md p-1.5 text-muted hover:bg-panel-2 hover:text-ink"
      >
        <Bell size={16} />
        {unread > 0 && (
          <span data-testid="notify-unread" className="absolute -right-0.5 -top-0.5 min-w-[16px] rounded-full bg-accent px-1 text-center text-[9.5px] font-semibold leading-4 text-white">
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </button>
      {open && (
        <div data-testid="notify-panel" className="absolute right-0 top-9 z-50 w-[360px] overflow-hidden rounded-lg border border-line bg-panel shadow-xl">
          <div className="flex items-center justify-between border-b border-line px-3 py-2 text-[12.5px] font-semibold">
            알림
            {items.length > 0 && (
              <button
                onClick={() => {
                  void window.conti.notify.clear()
                  setItems([])
                }}
                className="text-[11px] font-normal text-muted hover:text-ink"
              >
                모두 지우기
              </button>
            )}
          </div>
          <div className="max-h-[60vh] overflow-y-auto">
            {!items.length && <div className="px-3 py-8 text-center text-[12px] text-muted">아직 알림이 없습니다. 생성·AI 작업·내보내기가 끝나면 여기에 남습니다.</div>}
            {items.map((n) => (
              <Row key={n.id} n={n} onGo={go} />
            ))}
          </div>
        </div>
      )}
      {toasts.length > 0 && (
        <div className="fixed bottom-4 right-4 z-50 flex w-[340px] flex-col gap-2" data-testid="notify-toasts">
          {toasts.map((n) => (
            <div key={n.id} className="relative overflow-hidden rounded-lg border border-line bg-panel shadow-xl">
              <Row n={n} onGo={go} compact />
              <button onClick={() => setToasts((t) => t.filter((x) => x.id !== n.id))} className="absolute right-1.5 top-1.5 rounded p-0.5 text-muted hover:text-ink">
                <X size={12} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
