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
const chip = (on: boolean) => `rounded px-1.5 py-0.5 ${on ? 'bg-accent/20 text-ink' : 'text-muted hover:text-ink'}`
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
    const next = live[i + 1]
    return (
      <div data-testid="group-controls" className="flex items-center gap-2 text-[11.5px] text-muted">
        <Layers size={12} />
        <button
          data-testid="group-with-next"
          disabled={!next}
          onClick={() => next && run(() => api.group(sequence.seq, [shot.id, next.id]))}
          className="rounded border border-line px-2 py-0.5 hover:text-ink disabled:opacity-40"
          title="이 컷과 다음 컷을 멀티샷 하나로 — 영상은 한 덩어리로, 이미지는 컷마다 또는 한 장에"
        >
          다음 컷({next?.no ?? '—'})과 멀티샷으로 묶기
        </button>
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
      <span className="flex items-center gap-1">
        <span className="text-muted">이미지</span>
        {IMAGE.map((o) => (
          <button key={o.v} data-group-image={o.v} onClick={() => run(() => api.updateGroup(sequence.seq, g.id, { image: o.v }))} className={chip(g.image === o.v)}>
            {o.label}
          </button>
        ))}
      </span>
      <span className="flex items-center gap-1">
        <span className="text-muted">영상</span>
        {VIDEO.map((o) => (
          <button key={o.v} data-group-video={o.v} onClick={() => run(() => api.updateGroup(sequence.seq, g.id, { video: o.v }))} className={chip(g.video === o.v)}>
            {o.label}
          </button>
        ))}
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
