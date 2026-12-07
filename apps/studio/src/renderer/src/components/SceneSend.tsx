import { useState } from 'react'
import { Send } from 'lucide-react'
import type { Asset, Sequence } from '@conti/domain'

const clean = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': Error: /, '')

/**
 * 씬으로 보내기 — 에셋을 다른 씬에서 쓰게 한다.
 * [같이 쓰기] = 지금 씬에도 그대로 두고 그 씬에도 / [옮기기] = 그 씬으로만 (지금 씬에서 빠진다 — 지금 씬 샷이 쓰고 있으면 못 뺀다).
 * 씬 미지정 에셋은 [보내기] 하나 — 고른 씬에 붙는다.
 */
export default function SceneSend({
  asset,
  ep,
  from,
  inSeqs,
  sequences,
  onDone,
}: {
  asset: Asset
  ep: string
  /** 지금 보고 있는 씬 (씬 미지정 탭이면 null) */
  from: string | null
  /** 이 에셋이 이미 나오는 씬 */
  inSeqs: string[]
  sequences: Array<Pick<Sequence, 'seq' | 'headingKo'>>
  onDone: (msg: string) => void
}) {
  const targets = sequences.filter((s) => !inSeqs.includes(s.seq))
  const [to, setTo] = useState('')
  const [busy, setBusy] = useState(false)
  if (!targets.length) return null
  const api = window.conti.api.assets
  const run = async (move: boolean) => {
    if (!to) return
    setBusy(true)
    try {
      await api.link(ep, asset.id, to)
      if (move && from) {
        try {
          await api.unlink(ep, asset.id, from)
          onDone(`${asset.tag} 를 ${to} 로 옮겼습니다`)
        } catch (e) {
          onDone(`${asset.tag} 를 ${to} 에도 붙였지만 ${from} 에서는 빼지 못했습니다 — ${clean(e)}`)
        }
      } else onDone(from ? `${asset.tag} 를 ${to} 에서도 같이 씁니다 (고치면 양쪽에 반영)` : `${asset.tag} 를 ${to} 로 보냈습니다`)
      setTo('')
    } catch (e) {
      onDone(clean(e))
    } finally {
      setBusy(false)
    }
  }
  const btn = 'rounded border border-line px-1.5 py-0.5 text-[10.5px] text-muted hover:text-ink disabled:opacity-40'
  return (
    <span className="flex items-center gap-1" data-testid="scene-send">
      <Send size={11} className="text-muted" />
      <select
        data-testid="scene-send-to"
        value={to}
        onChange={(e) => setTo(e.target.value)}
        className="rounded border border-line bg-bg px-1 py-0.5 text-[10.5px] outline-none focus:border-accent"
        title="이 에셋을 보낼 씬"
      >
        <option value="">씬으로 보내기…</option>
        {targets.map((s) => (
          <option key={s.seq} value={s.seq}>
            {s.seq} {s.headingKo}
          </option>
        ))}
      </select>
      {to &&
        (from ? (
          <>
            <button data-testid="scene-send-move" disabled={busy} onClick={() => void run(true)} className={btn} title={`${from} 에서 빼고 ${to} 로만`}>
              옮기기
            </button>
            <button data-testid="scene-send-share" disabled={busy} onClick={() => void run(false)} className={btn} title={`${from} 에도 그대로 두고 ${to} 에서도`}>
              같이 쓰기
            </button>
          </>
        ) : (
          <button data-testid="scene-send-go" disabled={busy} onClick={() => void run(false)} className={btn}>
            보내기
          </button>
        ))}
    </span>
  )
}
