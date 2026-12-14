import { useState } from 'react'
import { Check, Loader2, Pencil } from 'lucide-react'
import type { Project } from '@conti/domain'
import { useProject } from '../state/project'
import type { LookPatch } from '../../../shared/ipc'
import EngineSwitch from './EngineSwitch'

export const ASPECTS: Array<{ v: string; label: string; hint?: string }> = [
  { v: '16:9', label: '16:9', hint: 'HD 와이드' },
  { v: '21:9', label: '2.39:1', hint: '시네마스코프 (21:9)' },
  { v: '4:3', label: '4:3' },
  { v: '1:1', label: '1:1' },
  { v: '4:5', label: '4:5', hint: '세로 피드' },
  { v: '9:16', label: '9:16', hint: '세로 숏폼' },
]
export const RESOLUTIONS = [
  { v: '1k', label: '1K', long: 1024 },
  { v: '2k', label: '2K', long: 2048 },
  { v: '4k', label: '4K', long: 4096 },
] as const
export const STYLES = [
  { v: 'live', label: '실사' },
  { v: 'anime', label: '애니' },
  { v: '3d', label: '3D' },
  { v: 'custom', label: '직접 입력' },
] as const
export const MODES = [
  { v: 'conti', label: '콘티 (흑백 스케치)', hint: '연필 선화로 구도·동선·연기만 빠르게 봅니다. 색·조명·질감은 없습니다' },
  { v: 'look', label: '룩 (스타일 그림)', hint: '같은 구도를 아래 룩 스타일(실사·애니·3D)로, 색·조명까지 그려 완성 톤을 봅니다' },
] as const

/** 화면비 + 해상도 → 대략의 픽셀 크기 (긴 변 기준) */
export function pixelSize(aspect: string, res: string): string {
  const [w, h] = aspect.split(':').map(Number)
  const long = RESOLUTIONS.find((r) => r.v === res)?.long ?? 2048
  if (!w || !h) return ''
  const [W, H] = w >= h ? [long, Math.round((long * h) / w)] : [Math.round((long * w) / h), long]
  return `약 ${W}×${H}`
}

export function lookSummary(p: Project): string {
  const style = STYLES.find((s) => s.v === p.look.style)?.label ?? ''
  const aspect = ASPECTS.find((a) => a.v === p.defaults.aspect)?.label ?? p.defaults.aspect
  return `${p.look.mode === 'look' ? `룩 · ${p.look.style === 'custom' ? p.look.customKo || '직접 입력' : style}` : '콘티(스케치)'} · ${aspect} · ${p.look.resolution.toUpperCase()}`
}

const chip = (on: boolean) => `rounded-md border px-2.5 py-1 text-[12px] ${on ? 'border-accent bg-accent/15 text-ink' : 'border-line text-muted hover:text-ink'}`

/**
 * 앞단 포맷·룩 — 화면비, 해상도(크기), 콘티/룩, 룩 스타일(실사·애니·3D·직접 입력).
 * full: Sources 맨 위 카드 (처음엔 펼친 채, [이대로 시작] 으로 확정) / compact: Storyboard 화면 머리 한 줄.
 */
export default function LookSettings({ variant = 'full' }: { variant?: 'full' | 'compact' }) {
  const { project, refresh } = useProject()
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [customDraft, setCustomDraft] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  if (!project) return null
  const p = project
  const set = async (patch: LookPatch) => {
    setBusy(true)
    setErr(null)
    try {
      await window.conti.api.project.setLook(patch)
      await refresh()
    } catch (e) {
      setErr((e as Error).message.replace(/^Error invoking remote method '[^']+': Error: /, ''))
    } finally {
      setBusy(false)
    }
  }
  const customBox = p.look.style === 'custom' && (
    <div className="flex items-center gap-1.5">
      <input
        data-testid="look-custom"
        value={customDraft ?? p.look.customKo}
        onChange={(e) => setCustomDraft(e.target.value)}
        placeholder="예: 거친 목탄 느와르 일러스트, 강한 명암"
        className="w-72 rounded border border-line bg-bg px-2 py-1 text-[12px] outline-none focus:border-accent"
      />
      <button
        data-testid="look-custom-save"
        disabled={busy || customDraft == null || customDraft.trim() === p.look.customKo}
        onClick={() => void set({ customKo: customDraft ?? '' }).then(() => setCustomDraft(null))}
        className="rounded border border-line px-2 py-1 text-[11.5px] hover:bg-panel-2 disabled:opacity-40"
      >
        적용
      </button>
      {p.look.customEn && <span className="max-w-[360px] truncate font-mono text-[10.5px] text-muted" title={p.look.customEn}>{p.look.customEn}</span>}
    </div>
  )

  if (variant === 'compact')
    return (
      <div data-testid="look-bar" className="flex flex-wrap items-center gap-1.5 text-[12px]">
        {MODES.map((m) => (
          <button key={m.v} data-look-mode={m.v} title={m.hint} disabled={busy} onClick={() => void set({ mode: m.v, confirmed: true })} className={chip(p.look.mode === m.v)}>
            {m.label}
          </button>
        ))}
        {p.look.mode === 'look' && (
          <>
            <span className="mx-1 h-4 w-px bg-line" />
            {STYLES.map((s) => (
              <button key={s.v} data-look-style={s.v} disabled={busy} onClick={() => void set({ style: s.v, confirmed: true })} className={chip(p.look.style === s.v)}>
                {s.label}
              </button>
            ))}
          </>
        )}
        <span className="ml-1 text-[11px] text-muted">
          {ASPECTS.find((a) => a.v === p.defaults.aspect)?.label ?? p.defaults.aspect} · {p.look.resolution.toUpperCase()} ({pixelSize(p.defaults.aspect, p.look.resolution)})
        </span>
        {busy && <Loader2 size={12} className="animate-spin text-muted" />}
        <span className="ml-auto">
          <EngineSwitch compact />
        </span>
        {p.look.mode === 'look' && customBox}
        {err && <span className="text-warn">{err}</span>}
      </div>
    )

  const collapsed = p.look.confirmed && !editing
  return (
    <section data-testid="look-settings" className="rounded-lg border border-line bg-panel p-4">
      <div className="flex items-center justify-between">
        <div>
          <div className="text-[14px] font-semibold">포맷 · 룩</div>
          <div className="text-[12px] text-muted">
            {collapsed ? lookSummary(p) : '맨 먼저 정합니다 — 에셋·룩·최종 이미지가 모두 이 화면비·크기·스타일로 만들어집니다. 나중에 Storyboard 화면 위 막대에서도 바꿀 수 있습니다.'}
          </div>
        </div>
        {collapsed ? (
          <button data-testid="look-edit" onClick={() => setEditing(true)} className="flex items-center gap-1 rounded-md border border-line px-3 py-1.5 text-[12.5px] hover:bg-panel-2">
            <Pencil size={13} /> 바꾸기
          </button>
        ) : (
          <button
            data-testid="look-confirm"
            disabled={busy}
            onClick={() => void set({ confirmed: true }).then(() => setEditing(false))}
            className="flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-[12.5px] font-medium text-white disabled:opacity-50"
          >
            {busy ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />} {p.look.confirmed ? '완료' : '이대로 시작'}
          </button>
        )}
      </div>
      {!collapsed && (
        <div className="mt-3 grid grid-cols-[88px_1fr] items-center gap-x-3 gap-y-2.5 text-[12.5px]">
          <span className="text-muted">포맷(화면비)</span>
          <div className="flex flex-wrap gap-1.5">
            {ASPECTS.map((a) => (
              <button key={a.v} data-look-aspect={a.v} title={a.hint} disabled={busy} onClick={() => void set({ aspect: a.v })} className={chip(p.defaults.aspect === a.v)}>
                {a.label}
              </button>
            ))}
          </div>
          <span className="text-muted">크기·해상도</span>
          <div className="flex flex-wrap items-center gap-1.5">
            {RESOLUTIONS.map((r) => (
              <button key={r.v} data-look-res={r.v} disabled={busy} onClick={() => void set({ resolution: r.v })} className={chip(p.look.resolution === r.v)}>
                {r.label}
              </button>
            ))}
            <span className="text-[11.5px] text-muted">{pixelSize(p.defaults.aspect, p.look.resolution)} · 4K 는 장당 크레딧이 더 듭니다</span>
          </div>
          <span className="text-muted">무엇을 뽑나</span>
          <div className="flex flex-wrap items-center gap-1.5">
            {MODES.map((m) => (
              <button key={m.v} data-look-mode={m.v} disabled={busy} onClick={() => void set({ mode: m.v })} className={chip(p.look.mode === m.v)}>
                {m.label}
              </button>
            ))}
            <span className="text-[11.5px] text-muted">
              {MODES.find((m) => m.v === p.look.mode)?.hint}. 둘 다 같은 샷·구도이고 장당 크레딧도 같습니다. 최종 이미지는 Images 에서 (룩을 그대로 쓰거나 다시 그림)
            </span>
          </div>
          <span className="text-muted">룩 스타일</span>
          <div className="flex flex-col gap-1.5">
            <div className="flex flex-wrap gap-1.5">
              {STYLES.map((s) => (
                <button key={s.v} data-look-style={s.v} disabled={busy} onClick={() => void set({ style: s.v })} className={chip(p.look.style === s.v)}>
                  {s.label}
                </button>
              ))}
            </div>
            {customBox}
          </div>
          {err && <span className="col-span-2 text-[12px] text-warn">{err}</span>}
        </div>
      )}
    </section>
  )
}
