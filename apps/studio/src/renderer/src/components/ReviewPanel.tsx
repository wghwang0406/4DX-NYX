import { useEffect, useState } from 'react'
import { Check, ChevronDown, ChevronRight, HelpCircle, Send } from 'lucide-react'
import type { ReviewItem } from '@conti/domain'

const clean = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': Error: /, '')
const STATUS = { ok: '이대로 확정', applied: '적용함', answered: 'AI 가 반영', open: '' } as const

/**
 * 확인 필요 — AI 가 추출·분해 뒤 남긴 질문(1, 2, 3…). 채팅까지 가지 않고 여기서 바로:
 * [이대로 OK] = 지금 임시값으로 확정 / 선택지 = 바로 적용 / [다르게 답하기] = 쓴 답을 AI 가 반영(끝나면 알림).
 */
export default function ReviewPanel({ area, seq, ep }: { area: ReviewItem['area']; seq: string | null; ep: string }) {
  const [items, setItems] = useState<ReviewItem[]>([])
  const [typing, setTyping] = useState<Record<string, string | undefined>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [showDone, setShowDone] = useState(false)

  useEffect(() => {
    const load = () => void window.conti.api.review.list().then(setItems)
    load()
    return window.conti.onStoreChange((c) => {
      if (c.type === 'review') load()
    })
  }, [])

  const mine = items.filter((x) => x.area === area && (!x.ep || x.ep === ep) && (!seq || !x.seq || x.seq === seq))
  const open = mine.filter((x) => x.status === 'open')
  const done = mine.filter((x) => x.status !== 'open')
  if (!mine.length) return null

  const resolve = async (it: ReviewItem, choice: { ok: true } | { option: number } | { text: string }, label: string) => {
    setBusy(it.id)
    setMsg(null)
    try {
      const r = await window.conti.api.review.resolve(it.id, choice)
      setMsg(`${label}${r.staleShots ? ` · 이 에셋이 나오는 콘티 ${r.staleShots}컷 재생성 필요` : ''}`)
      setTyping((t) => ({ ...t, [it.id]: undefined }))
    } catch (e) {
      setMsg(clean(e))
    } finally {
      setBusy(null)
    }
  }

  return (
    <section data-testid="review-panel" className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5 text-[13px] font-semibold">
          <HelpCircle size={14} className="text-amber-400" /> 확인 필요 {open.length ? <span className="text-amber-400">{open.length}</span> : <span className="text-[11.5px] font-normal text-muted">— 모두 처리함</span>}
        </div>
        {msg && <span className="text-[11.5px] text-accent">{msg}</span>}
      </div>
      <ol className="mt-2 space-y-2">
        {open.map((it, i) => (
          <li key={it.id} data-review={it.tag ?? it.question.slice(0, 10)} className="rounded-md border border-line bg-panel p-2.5 text-[12.5px]">
            <div className="font-medium">
              {i + 1}. {it.question} {it.tag && <span className="font-mono text-[11px] text-accent">{it.tag}</span>}
            </div>
            <div className="mt-0.5 text-[12px] text-muted">지금: {it.current || '(정하지 않음)'}</div>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <button
                data-testid="review-ok"
                disabled={busy === it.id}
                onClick={() => void resolve(it, { ok: true }, `${i + 1}번 — 이대로 확정했습니다`)}
                className="flex items-center gap-1 rounded-md bg-accent px-2.5 py-1 text-[12px] font-medium text-white disabled:opacity-50"
              >
                <Check size={12} /> 이대로 OK
              </button>
              {it.options.map((o, k) => (
                <button
                  key={k}
                  data-testid="review-option"
                  disabled={busy === it.id}
                  onClick={() => void resolve(it, { option: k }, `${i + 1}번 — "${o.label}" 로 바꿨습니다`)}
                  title={o.apply ? '누르면 바로 적용됩니다' : undefined}
                  className="rounded-md border border-line px-2.5 py-1 text-[12px] hover:border-accent hover:bg-panel-2 disabled:opacity-50"
                >
                  {o.label}
                </button>
              ))}
              <button
                data-testid="review-text-open"
                onClick={() => setTyping((t) => ({ ...t, [it.id]: t[it.id] == null ? '' : undefined }))}
                className="rounded-md px-2 py-1 text-[12px] text-muted hover:text-ink"
              >
                다르게 답하기
              </button>
            </div>
            {typing[it.id] != null && (
              <form
                className="mt-2 flex gap-1.5"
                onSubmit={(e) => {
                  e.preventDefault()
                  const t = (typing[it.id] ?? '').trim()
                  if (t) void resolve(it, { text: t }, `${i + 1}번 — AI 에게 넘겼습니다. 반영되면 알림이 옵니다`)
                }}
              >
                <input
                  data-testid="review-text"
                  autoFocus
                  value={typing[it.id]}
                  onChange={(e) => setTyping((x) => ({ ...x, [it.id]: e.target.value }))}
                  placeholder="예: 이후 씬의 해수다. 28세, 짧은 단발"
                  className="flex-1 rounded border border-line bg-bg px-2 py-1 text-[12px] outline-none focus:border-accent"
                />
                <button disabled={busy === it.id || !(typing[it.id] ?? '').trim()} className="flex items-center gap-1 rounded bg-accent px-2.5 text-[12px] text-white disabled:opacity-50">
                  <Send size={11} /> 보내기
                </button>
              </form>
            )}
          </li>
        ))}
      </ol>
      {done.length > 0 && (
        <div className="mt-2">
          <button onClick={() => setShowDone((v) => !v)} className="flex items-center gap-1 text-[11.5px] text-muted hover:text-ink">
            {showDone ? <ChevronDown size={12} /> : <ChevronRight size={12} />} 처리함 {done.length}
          </button>
          {showDone && (
            <ul className="mt-1 space-y-0.5 text-[11.5px] text-muted">
              {done.map((it) => (
                <li key={it.id}>
                  {it.question} → <span className="text-ink/80">{it.answer}</span> <span className="opacity-70">({STATUS[it.status]})</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  )
}
