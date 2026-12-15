import { useState } from 'react'
import { Layers } from 'lucide-react'
import type { Sequence } from '@conti/domain'
import { GROUP_COLORS } from './Timeline'

const VIDEO = [
  { v: 'cuts', label: '컷으로' },
  { v: 'multishot', label: '멀티샷' },
  { v: 'oneTake', label: '한 테이크' },
] as const
const btn = 'rounded-md border border-line bg-panel px-2 py-0.5 text-[11.5px] text-ink/85 hover:border-accent hover:text-ink disabled:opacity-40'
const chip = (on: boolean) => `rounded px-2.5 py-1 text-[12px] font-medium ${on ? 'bg-accent text-white shadow-sm' : 'text-muted hover:bg-panel-2 hover:text-ink'}`
/** "50", "050", "0050" → 시퀀스의 샷 번호와 맞춘다 */
const matchNo = (typed: string, nos: string[]) => {
  const t = typed.trim()
  if (!t) return undefined
  return nos.find((n) => n === t) ?? nos.find((n) => /^\d+$/.test(t) && Number(n) === Number(t))
}

/** 끝 컷 번호를 직접 쳐서 묶기 — Enter 나 [묶기] */
function EndInput({ from, nos, current, onPick, testid }: { from: number; nos: string[]; current?: string; onPick: (endIdx: number) => void; testid: string }) {
  const [v, setV] = useState('')
  const [bad, setBad] = useState(false)
  const go = () => {
    const no = matchNo(v, nos)
    const idx = no ? nos.indexOf(no) : -1
    if (idx <= from || idx - from + 1 > 9) {
      setBad(true)
      return
    }
    setBad(false)
    setV('')
    onPick(idx)
  }
  return (
    <span className="flex items-center gap-1">
      <input
        data-testid={testid}
        value={v}
        onChange={(e) => {
          setV(e.target.value)
          setBad(false)
        }}
        onKeyDown={(e) => e.key === 'Enter' && go()}
        placeholder={current ?? nos[Math.min(nos.length - 1, from + 3)]}
        className={`w-16 rounded border bg-bg px-1.5 py-0.5 font-mono text-[11.5px] outline-none focus:border-accent ${bad ? 'border-red-500' : 'border-line'}`}
        title="끝 컷 번호 (예: 0050 또는 50) — 2~9컷까지"
      />
      <span>까지</span>
      <button data-testid={`${testid}-go`} disabled={!v.trim()} onClick={go} className={btn}>
        묶기
      </button>
      {bad && <span className="text-[11px] text-warn">뒤쪽 컷 번호로, 9컷까지</span>}
    </span>
  )
}

const clean = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': Error: /, '')

/**
 * 멀티샷 (영상만) — 고른 컷부터 N컷을 묶고, 묶음마다 영상을 컷으로 / 멀티샷 / 한 테이크로 정한다. 이미지는 언제나 컷마다 한 장.
 * Storyboard / Image 와 Video 양쪽에서 같은 컨트롤 — 어디서 바꿔도 같은 묶음.
 */
export default function GroupControls({ sequence, shotNo }: { sequence: Sequence; shotNo: string | null }) {
  const [err, setErr] = useState<string | null>(null)
  const live = sequence.shots.filter((s) => !s.deleted)
  const i = live.findIndex((s) => s.no === shotNo)
  if (i < 0) return null
  const shot = live[i]
  const gi = sequence.groups.findIndex((g) => g.shotIds.includes(shot.id))
  const g = gi >= 0 ? sequence.groups[gi] : undefined
  const run = (f: () => Promise<unknown>) => {
    setErr(null)
    f().catch((e) => setErr(clean(e)))
  }
  const api = window.conti.api.sequence
  if (!g) {
    // 이 컷부터 N컷을 한 번에 — 2~9컷 (씬 끝까지 남은 만큼)
    const left = live.length - i
    const counts = [2, 3, 4, 5, 6].filter((n) => n <= left)
    const more = Array.from({ length: Math.max(0, Math.min(9, left) - 6) }, (_, k) => k + 7)
    const groupN = (n: number) => run(() => api.group(sequence.seq, live.slice(i, i + n).map((s) => s.id), { video: 'multishot' }))
    const range = (n: number) => `${shot.no}–${live[i + n - 1]?.no}`
    return (
      <div data-testid="group-controls" className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-muted">
        <Layers size={12} />
        <span>
          멀티샷 영상 — <span className="font-mono text-ink">{shot.no}</span> 부터
        </span>
        {counts.map((n) => (
          <button
            key={n}
            data-testid={n === 2 ? 'group-with-next' : `group-n-${n}`}
            onClick={() => groupN(n)}
            title={`${range(n)} (${n}컷)을 영상 하나로 묶기 — 이미지는 컷마다 그대로`}
            className={btn}
          >
            {n}컷
          </button>
        ))}
        {more.length > 0 && (
          <select data-testid="group-n-more" value="" onChange={(e) => e.target.value && groupN(Number(e.target.value))} className="rounded border border-line bg-bg px-1 py-0.5 text-[11px] outline-none">
            <option value="">더…</option>
            {more.map((n) => (
              <option key={n} value={n}>
                {n}컷 ({range(n)})
              </option>
            ))}
          </select>
        )}
        {counts.length > 0 && (
          <>
            <span className="ml-1">또는</span>
            <EndInput from={i} nos={live.map((s) => s.no)} testid="group-to" onPick={(end) => groupN(end - i + 1)} />
          </>
        )}
        {!counts.length && <span>(뒤에 컷이 없습니다)</span>}
        {err && <span className="text-warn">{err}</span>}
      </div>
    )
  }
  const nos = g.shotIds.map((id) => live.find((s) => s.id === id)?.no ?? '?')
  const lastIdx = live.findIndex((s) => s.id === g.shotIds[g.shotIds.length - 1])
  const after = live[lastIdx + 1]
  return (
    <div data-testid="group-controls" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px]">
      <span className="flex items-center gap-1.5 font-medium">
        <span className="h-2.5 w-2.5 rounded-sm" style={{ background: GROUP_COLORS[gi % GROUP_COLORS.length] }} />
        멀티샷 {nos[0]}–{nos[nos.length - 1]} <span className="text-muted">({nos.length}컷)</span>
      </span>
      <span className="flex items-center gap-1.5">
        <span className="font-medium text-ink/80">영상</span>
        <span className="flex rounded-md border border-line bg-panel p-0.5">
        {VIDEO.map((o) => (
          <button key={o.v} data-group-video={o.v} onClick={() => run(() => api.updateGroup(sequence.seq, g.id, { video: o.v, image: 'each' }))} className={chip(g.video === o.v)}>
            {o.label}
          </button>
        ))}
        </span>
      </span>
      <span className="flex items-center gap-1 text-muted">
        <span>끝 컷</span>
        <EndInput
          from={live.findIndex((s) => s.id === g.shotIds[0])}
          nos={live.map((s) => s.no)}
          current={nos[nos.length - 1]}
          testid="group-end"
          onPick={(end) => {
            const start = live.findIndex((s) => s.id === g.shotIds[0])
            run(() => api.group(sequence.seq, live.slice(start, end + 1).map((s) => s.id), { image: 'each', video: g.video }))
          }}
        />
      </span>
      <span className="flex items-center gap-1">
        <button data-testid="group-add-next" disabled={!after || g.shotIds.length >= 9} onClick={() => after && run(() => api.group(sequence.seq, [...g.shotIds, after.id], { image: 'each', video: g.video }))} className={btn} title={after ? `${after.no} 까지 넣기` : '뒤에 컷이 없습니다'}>
          + 다음 컷
        </button>
        <button
          data-testid="group-drop-last"
          onClick={() => run(() => (g.shotIds.length > 2 ? api.group(sequence.seq, g.shotIds.slice(0, -1), { image: 'each', video: g.video }) : api.ungroup(sequence.seq, g.id)))}
          className={btn}
          title="마지막 컷을 묶음에서 빼기 (2컷이면 풀림)"
        >
          − 끝 컷
        </button>
        <button data-testid="group-ungroup" onClick={() => run(() => api.ungroup(sequence.seq, g.id))} className={btn} title="묶음을 풀어 컷마다 영상으로">
          풀기
        </button>
      </span>
      {err && <span className="text-warn">{err}</span>}
    </div>
  )
}
