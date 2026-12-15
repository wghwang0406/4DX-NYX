import { useState } from 'react'
import { Layers } from 'lucide-react'
import type { Sequence } from '@conti/domain'
import { GROUP_COLORS } from './Timeline'

const IMAGE = [
  { v: 'each', label: '컷마다 한 장' },
  { v: 'grid', label: '한 장에 여러 컷' },
] as const
const VIDEO = [
  { v: 'cuts', label: '컷으로' },
  { v: 'multishot', label: '멀티샷' },
  { v: 'oneTake', label: '한 테이크' },
] as const
const chip = (on: boolean) => `rounded px-2.5 py-1 text-[12px] font-medium ${on ? 'bg-accent text-white shadow-sm' : 'text-muted hover:bg-panel-2 hover:text-ink'}`
const clean = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': Error: /, '')

/**
 * 멀티샷 — 고른 컷을 다음 컷과 묶고, 묶음마다 이미지(컷마다 한 장 / 한 장에 여러 컷)·영상(컷으로 / 멀티샷 / 한 테이크)을 정한다.
 * 한 장에 여러 컷이면 최종 이미지(Images) 생성 때 격자 한 장으로 그려 컷별로 자른다 (장수·크레딧이 준다). 콘티·룩은 컷마다.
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
          멀티샷 — <span className="font-mono text-ink">{shot.no}</span> 부터
        </span>
        {counts.map((n) => (
          <button
            key={n}
            data-testid={n === 2 ? 'group-with-next' : `group-n-${n}`}
            onClick={() => groupN(n)}
            title={`${range(n)} (${n}컷)을 멀티샷 하나로 — 영상은 한 덩어리로, 이미지는 컷마다 또는 한 장에`}
            className="rounded border border-line px-2 py-0.5 hover:border-accent hover:text-ink"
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
        <span>묶기</span>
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
        <span className="font-medium text-ink/80">이미지</span>
        <span className="flex rounded-md border border-line bg-panel p-0.5">
        {IMAGE.map((o) => (
          <button key={o.v} data-group-image={o.v} onClick={() => run(() => api.updateGroup(sequence.seq, g.id, { image: o.v }))} className={chip(g.image === o.v)}>
            {o.label}
          </button>
        ))}
        </span>
      </span>
      <span className="flex items-center gap-1.5">
        <span className="font-medium text-ink/80">영상</span>
        <span className="flex rounded-md border border-line bg-panel p-0.5">
        {VIDEO.map((o) => (
          <button key={o.v} data-group-video={o.v} onClick={() => run(() => api.updateGroup(sequence.seq, g.id, { video: o.v }))} className={chip(g.video === o.v)}>
            {o.label}
          </button>
        ))}
        </span>
      </span>
      <span className="flex items-center gap-1 text-muted">
        <button data-testid="group-add-next" disabled={!after || g.shotIds.length >= 9} onClick={() => after && run(() => api.group(sequence.seq, [...g.shotIds, after.id], { image: g.image, video: g.video }))} className="rounded px-1 hover:text-ink disabled:opacity-40">
          + 다음 컷
        </button>
        <button
          data-testid="group-drop-last"
          onClick={() => run(() => (g.shotIds.length > 2 ? api.group(sequence.seq, g.shotIds.slice(0, -1), { image: g.image, video: g.video }) : api.ungroup(sequence.seq, g.id)))}
          className="rounded px-1 hover:text-ink"
        >
          − 끝 컷
        </button>
        <button data-testid="group-ungroup" onClick={() => run(() => api.ungroup(sequence.seq, g.id))} className="rounded px-1 hover:text-ink">
          풀기
        </button>
      </span>
      {g.image === 'grid' && <span className="text-[11px] text-muted">최종 이미지를 만들 때 {nos.length}컷을 한 장({nos.length <= 4 ? '2×2' : '3×3'})으로 그려 컷별로 자릅니다 (콘티·룩은 컷마다)</span>}
      {err && <span className="text-warn">{err}</span>}
    </div>
  )
}
