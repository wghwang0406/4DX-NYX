import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, ChevronDown, ChevronRight, Clapperboard, Code2, Coins, Loader2, Pencil, Plus, X } from 'lucide-react'
import { ASSET_VIEWS, VIDEO_GEN_READY, VIDEO_MODELS, VIDEO_SLOT_SECTIONS, autoFlowKo, innerCutsOf, videoSlotsKey, sentUnits, videoUnits, type Asset, type Sequence, type VideoModel, type VideoUnit } from '@conti/domain'
import { fileUrl } from '../data/adapters'
import { useProject } from '../state/project'
import { GROUP_COLORS } from '../components/Timeline'
import GroupControls from '../components/GroupControls'
import SplitPane from '../components/SplitPane'
import { InlineEdit } from '../components/AssetKoView'

const FORMAT_LABEL = { single: '컷', multishot: '멀티샷', oneTake: '한 테이크' } as const
const STATUS_LABEL: Record<string, string> = { none: '아직 없음', queued: '대기', running: '생성 중', review: '확인 필요', done: '완료', stale: '재생성 필요', failed: '실패' }
const clean = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': Error: /, '')

/**
 * 최종 VIDEO — 영상 단위(컷 / 멀티샷·한 테이크 묶음)마다 모델·길이·소리·시작/끝 프레임·레퍼런스·연출 메모를 정한다.
 * 모델은 비우면 자동(Kling 3.0 기본, 키프레임 3장+·레퍼런스·21:9 면 Seedance). 예상 크레딧은 generate cost(무료)로.
 * [영상 생성] = 보낸 영상 전부, 펼친 칸의 [이 영상 만들기] = 하나 → 채팅의 승인 카드(예상 크레딧) → 승인해야 Higgsfield 로 간다.
 */
/**
 * 레퍼런스 직접 고르기 — 이 에피소드의 모든 에셋(등장체·배경·소품)의 뷰 이미지. 자동 추천 말고 원하는 것을 넣는다.
 */
function AssetRefPicker({ assets, chosen, onAdd }: { assets: Asset[]; chosen: string[]; onAdd: (file: string) => void }) {
  const [open, setOpen] = useState(false)
  const [kind, setKind] = useState<'all' | 'char' | 'loc' | 'prop'>('all')
  const [q, setQ] = useState('')
  const items = assets
    .filter((a) => (kind === 'all' || a.kind === kind) && (!q.trim() || `${a.tag} ${a.nameKo}`.toLowerCase().includes(q.trim().toLowerCase())))
    .flatMap((a) =>
      ASSET_VIEWS[a.kind]
        .map((v) => ({ view: v, ver: [...(a.views[v] ?? [])].sort((x, y) => y.n - x.n)[0] }))
        .filter((x) => !!x.ver)
        .map((x) => ({ file: x.ver!.file, label: `${a.nameKo || a.tag} · ${x.view}`, tag: a.tag })),
    )
  if (!open)
    return (
      <button data-testid="ref-pick-open" onClick={() => setOpen(true)} className="self-start rounded-md border border-line px-2 py-0.5 text-[11.5px] text-muted hover:border-accent hover:text-ink">
        <Plus size={11} className="mr-1 inline" />
        에셋에서 직접 고르기
      </button>
    )
  return (
    <div data-testid="ref-picker" className="rounded-md border border-line bg-bg/60 p-2">
      <div className="mb-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
        {(
          [
            ['all', '전체'],
            ['char', '등장체'],
            ['loc', '배경'],
            ['prop', '소품'],
          ] as const
        ).map(([k, label]) => (
          <button key={k} onClick={() => setKind(k)} className={`rounded px-2 py-0.5 ${kind === k ? 'bg-accent-soft text-ink' : 'text-muted hover:text-ink'}`}>
            {label}
          </button>
        ))}
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="이름 검색" className="w-32 rounded border border-line bg-bg px-1.5 py-0.5 outline-none focus:border-accent" />
        <button onClick={() => setOpen(false)} className="ml-auto text-muted hover:text-ink">
          <X size={12} />
        </button>
      </div>
      <div className="flex max-h-48 flex-wrap gap-1.5 overflow-y-auto">
        {items.map((it) => {
          const has = chosen.includes(it.file)
          return (
            <button
              key={it.file}
              data-ref-pick={it.tag}
              disabled={has}
              onClick={() => onAdd(it.file)}
              title={has ? `${it.label} — 이미 넣음` : `${it.label} — 레퍼런스로 넣기`}
              className={`relative h-14 w-14 shrink-0 overflow-hidden rounded border ${has ? 'border-accent opacity-50' : 'border-line hover:border-accent'}`}
            >
              <img src={fileUrl(it.file)} alt="" className="h-full w-full object-cover" draggable={false} />
              <span className="absolute inset-x-0 bottom-0 truncate bg-black/70 px-0.5 text-[8.5px] text-white">{it.label}</span>
            </button>
          )
        })}
        {!items.length && <span className="text-[11px] text-muted">이미지가 있는 에셋이 없습니다 — Assets 에서 시트를 먼저 만드세요</span>}
      </div>
    </div>
  )
}

/**
 * 영상 프롬프트 — 에셋 카드처럼 칸마다 한글로 보여 주고 [✎ 수정]·[KR/EN].
 * 맨 위 "흐름·연출" 은 감독이 쓰는 원본(한글). AI 가 그 글로 아래 섹션(장면·블로킹·시간대별 행동·물리·조명·소리)의 영문과 한국어를 쓴다.
 * 섹션 한글을 고치면 AI 가 그 섹션 영문을 다시 쓰고, 영문을 고치면 한국어를 다시 옮긴다. [프롬프트 전체 보기] = 실제로 넘어갈 전체(앱이 채우는 앵커·화각·스타일·대사 포함).
 */
function FlowPanel({ seq, unit, onSave }: { seq: string; unit: VideoUnit; onSave: (patch: Record<string, unknown>) => Promise<void> }) {
  const [langs, setLangs] = useState<Record<string, 'ko' | 'en'>>({})
  const [editing, setEditing] = useState<string | null>(null)
  const [busy, setBusy] = useState<Record<string, string>>({})
  const [msg, setMsg] = useState<string | null>(null)
  const [fillErr, setFillErr] = useState<string | null>(null)
  const [showPrompt, setShowPrompt] = useState(false)
  const [promptLang, setPromptLang] = useState<'ko' | 'en'>('ko')
  const [preview, setPreview] = useState<{ prompt: string; model: string; refs: string[]; lint: string[]; notes: string[] } | null>(null)
  const [previewErr, setPreviewErr] = useState<string | null>(null)
  const [ko, setKo] = useState<Record<string, string>>({})
  const auto = autoFlowKo(unit).join('\n')
  const saved = unit.plan.noteKo.trim()
  const flow = saved || auto
  const missing = saved ? unit.shots.map((s) => s.no).filter((no) => !saved.includes(no)) : []
  const slots = unit.plan.slotsEn
  const key = videoSlotsKey(unit)
  const fresh = !!slots && slots.key === key
  const filling = busy.fill != null
  const anchorNo = unit.shots[0].no

  const work = async (k: string, label: string, f: () => Promise<unknown>, done?: string) => {
    setBusy((b) => ({ ...b, [k]: label }))
    setMsg(null)
    try {
      await f()
      if (done) setMsg(done)
      return true
    } catch (e) {
      setMsg(clean(e))
      return false
    } finally {
      setBusy((b) => {
        const { [k]: _, ...rest } = b
        return rest
      })
    }
  }
  // 흐름이 바뀌었거나 섹션이 없으면 AI 가 다시 쓴다 (같은 흐름이면 한 번만)
  const fill = async () => {
    setFillErr(null)
    setBusy((b) => ({ ...b, fill: 'AI 가 흐름으로 섹션을 쓰는 중…' }))
    try {
      await window.conti.api.sequence.videoSlots(seq, anchorNo)
    } catch (e) {
      setFillErr(clean(e))
    } finally {
      setBusy((b) => {
        const { fill: _, ...rest } = b
        return rest
      })
    }
  }
  const tried = useRef('')
  useEffect(() => {
    if (fresh || tried.current === key) return
    tried.current = key
    void fill()
  }, [fresh, key]) // eslint-disable-line react-hooks/exhaustive-deps

  // 프롬프트 전체 보기 — 설정이 바뀔 때마다 다시 (무료)
  const planKey = JSON.stringify([unit.plan, unit.format, unit.durationSec, unit.model, unit.shots.map((s) => s.id)])
  useEffect(() => {
    if (!showPrompt) return
    let live = true
    setPreviewErr(null)
    window.conti.api.sequence
      .videoPromptPreview(seq, anchorNo)
      .then((p) => live && setPreview(p))
      .catch((e) => live && (setPreview(null), setPreviewErr(clean(e))))
    return () => {
      live = false
    }
  }, [showPrompt, planKey, seq]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!showPrompt || promptLang !== 'ko' || !preview || ko[preview.prompt]) return
    let live = true
    const t = preview.prompt
    window.conti.api.sequence
      .promptToKo(t)
      .then((x) => live && setKo((m) => ({ ...m, [t]: x })))
      .catch((e) => live && setKo((m) => ({ ...m, [t]: `번역하지 못했습니다 — ${clean(e)}` })))
    return () => {
      live = false
    }
  }, [showPrompt, promptLang, preview]) // eslint-disable-line react-hooks/exhaustive-deps

  const chip = 'flex items-center gap-0.5 rounded border border-line px-1 text-[9.5px] text-muted hover:border-accent/60 hover:text-ink disabled:opacity-40'
  return (
    <div className="flex flex-col gap-1.5" data-testid="video-flow-panel">
      <dl className="space-y-2.5 rounded border border-line/60 bg-bg/60 p-2 text-[11px]">
        {/* 흐름·연출 — 원본 (한글) */}
        <div data-flow-row="flow">
          <dt className="flex items-center justify-between gap-2 text-[10px] text-muted">
            <span>흐름·연출 {saved ? '· 고쳐 쓴 글' : '· 자동'}</span>
            <span className="flex items-center gap-1">
              {editing !== 'flow' && (
                <button data-testid="edit-flow" onClick={() => setEditing('flow')} className={chip} title="고치면 AI 가 아래 섹션을 이 글대로 다시 씁니다">
                  <Pencil size={9} /> 수정
                </button>
              )}
              {saved && editing !== 'flow' && (
                <button data-testid="video-flow-reset" onClick={() => void work('flow', '되돌리는 중', () => onSave({ noteKo: '' }), '자동 흐름으로 되돌렸습니다')} className={chip}>
                  자동 흐름으로
                </button>
              )}
            </span>
          </dt>
          {editing === 'flow' ? (
            <InlineEdit
              value={flow}
              testid="video-flow"
              onCancel={() => setEditing(null)}
              onCommit={(v) => {
                setEditing(null)
                const t = v.trim()
                const next = t === auto.trim() ? '' : t
                if (next !== saved) void work('flow', '저장 중', () => onSave({ noteKo: next }), '흐름을 저장했습니다 — 아래 섹션을 이 글로 다시 씁니다')
              }}
            />
          ) : (
            <dd data-testid="video-flow-text" onClick={() => setEditing('flow')} title="눌러서 고치기" className="-mx-1 cursor-text whitespace-pre-wrap rounded px-1 text-[11.5px] leading-relaxed text-ink/85 hover:bg-panel-2/60">
              {flow}
            </dd>
          )}
          {missing.length > 0 && <div data-testid="video-flow-missing" className="mt-0.5 text-[10.5px] text-amber-300">묶음이 바뀌어 흐름에 {missing.join(', ')} 이(가) 없습니다 — 글에 넣거나 [자동 흐름으로]</div>}
        </div>

        {(filling || fillErr || (!fresh && slots)) && (
          <div className={`flex items-center gap-2 text-[10.5px] ${fillErr ? 'text-amber-300' : 'text-muted'}`} data-testid="flow-fill-status">
            {filling ? (
              <>
                <Loader2 size={11} className="animate-spin" /> {busy.fill}
              </>
            ) : fillErr ? (
              <>
                {fillErr}
                <button data-testid="flow-translate" onClick={() => void fill()} className={chip}>
                  다시 쓰기
                </button>
              </>
            ) : (
              <>
                흐름이 바뀌어 아래는 예전 글 기준입니다
                <button data-testid="flow-translate" onClick={() => void fill()} className={chip}>
                  다시 쓰기
                </button>
              </>
            )}
          </div>
        )}

        {/* AI 가 쓴 섹션 — 한글로 보이고 [KR/EN] 으로 실제 영문 */}
        {VIDEO_SLOT_SECTIONS.map(([k, label]) => {
          if (!slots) return null
          const l = langs[k] ?? 'ko'
          const enV = slots[`${k}En`]
          const koV = slots[`${k}Ko`]
          const value = l === 'ko' ? koV || enV : enV
          const b = busy[k]
          const id = `${k}:${l}`
          const locked = !fresh || filling
          return (
            <div key={k} data-flow-row={k} className={locked ? 'opacity-60' : ''}>
              <dt className="flex items-center justify-between gap-2 text-[10px] text-muted">
                <span>{label}</span>
                <span className="flex items-center gap-1">
                  {!b && editing !== id && (
                    <button data-testid={`edit-video-${k}`} disabled={locked} onClick={() => setEditing(id)} className={chip} title={l === 'ko' ? '한글을 고치면 AI 가 영문을 다시 씁니다' : '영문(실제로 넘어가는 문장)을 직접 고칩니다'}>
                      <Pencil size={9} /> 수정
                    </button>
                  )}
                  <button
                    data-testid={`lang-video-${k}`}
                    onClick={() => {
                      setEditing(null)
                      setLangs((x) => ({ ...x, [k]: l === 'ko' ? 'en' : 'ko' }))
                    }}
                    className={`rounded border px-1 font-mono text-[9.5px] ${l === 'en' ? 'border-accent/60 text-accent' : 'border-line text-muted hover:text-ink'}`}
                    title={l === 'ko' ? '눌러서 실제로 넘어가는 영문 보기' : '눌러서 한글 보기'}
                  >
                    {l === 'ko' ? 'KR' : 'EN'}
                  </button>
                </span>
              </dt>
              {editing === id ? (
                <InlineEdit
                  value={value}
                  mono={l === 'en'}
                  testid={`inline-video-${k}`}
                  onCancel={() => setEditing(null)}
                  onCommit={(v) => {
                    setEditing(null)
                    if (!v.trim() || v.trim() === value.trim()) return
                    void work(k, l === 'ko' ? 'AI 가 영문으로 옮기는 중…' : '한국어로 옮기는 중…', () => window.conti.api.sequence.videoSlotEdit(seq, anchorNo, k, l, v), l === 'ko' ? `${label}: 영문을 다시 썼습니다 — KR 버튼을 누르면 영문이 보입니다` : `${label}: 영문을 저장했습니다`)
                  }}
                />
              ) : (
                <dd
                  data-testid={`text-video-${k}`}
                  data-lang={l}
                  onClick={() => !b && !locked && setEditing(id)}
                  className={`-mx-1 whitespace-pre-wrap rounded px-1 leading-relaxed ${locked ? '' : 'cursor-text hover:bg-panel-2/60'} ${l === 'en' ? 'font-mono text-[10.5px] text-ink/75' : 'text-[11.5px] text-ink/85'}`}
                >
                  {b ? <span className="text-accent">{b}</span> : value || <span className="text-muted">—</span>}
                  {!b && l === 'ko' && !koV && enV && <span className="ml-1 text-[10px] text-muted">(한국어 없음 — 영문)</span>}
                </dd>
              )}
            </div>
          )
        })}
      </dl>
      <div className="flex flex-wrap items-center gap-2">
        <button data-testid="flow-prompt-toggle" onClick={() => setShowPrompt((v) => !v)} className={`flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] ${showPrompt ? 'border-accent text-ink' : 'border-line text-muted hover:text-ink'}`}>
          <Code2 size={11} /> 프롬프트 전체 보기
        </button>
        {msg && (
          <span data-testid="flow-msg" className="min-w-0 flex-1 truncate text-[11px] text-accent" title={msg}>
            {msg}
          </span>
        )}
      </div>
      {showPrompt && (
        <div data-testid="flow-prompt" className="space-y-1.5 rounded border border-line bg-panel p-2">
          {!preview && !previewErr && <div className="text-[11px] text-muted">불러오는 중…</div>}
          {previewErr && <div className="text-[11px] text-red-300">{previewErr}</div>}
          {preview && (
            <>
              <div className="flex items-center justify-between gap-2 text-[10.5px] text-muted">
                <span>
                  {VIDEO_MODELS[preview.model as VideoModel]?.label ?? preview.model} · 이미지: {preview.refs.join(', ') || '없음'}
                </span>
                <button data-testid="flow-prompt-lang" onClick={() => setPromptLang((x) => (x === 'ko' ? 'en' : 'ko'))} className={`rounded border px-1 font-mono text-[9.5px] ${promptLang === 'en' ? 'border-accent/60 text-accent' : 'border-line text-muted hover:text-ink'}`}>
                  {promptLang === 'ko' ? 'KR' : 'EN'}
                </button>
              </div>
              {promptLang === 'ko' && <div className="text-[10.5px] text-amber-400/90">한국어 번역 — 보기용입니다. 실제로 넘어가는 건 영문(EN)입니다</div>}
              <pre data-testid="flow-prompt-text" className="max-h-[420px] overflow-y-auto whitespace-pre-wrap font-mono text-[11px] text-ink/85">
                {promptLang === 'en' ? preview.prompt : (ko[preview.prompt] ?? '한국어로 옮기는 중…')}
              </pre>
              {preview.lint.length > 0 && (
                <ul className="text-[10.5px] text-amber-300">
                  {preview.lint.map((w) => (
                    <li key={w}>⚠ {w}</li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}

/**
 * 고른 영상 크게 — 만들어진 영상이 있으면 재생(버전 고르기), 없으면 시작 프레임과 키프레임을 보여 준다.
 * 영상 버전은 단위의 첫 컷 패널(versions.video)에 쌓인다 (생성이 켜지면).
 */
/** 아래 타임라인의 시계 — 재생하면 플레이헤드 아래 영상 단위가 그 시점부터 같이 돈다 */
export interface VideoClock {
  playhead: number
  playing: boolean
  /** 컷 번호 → 타임라인 구간(초) */
  spans: Record<string, { tIn: number; tOut: number }>
  onSeek: (t: number) => void
  onPlayPause: () => void
}

function VideoPreview({ sequence, unit, clock }: { sequence: Sequence; unit?: VideoUnit; clock?: VideoClock }) {
  const anchor = unit ? sequence.shots.find((x) => x.id === unit.id) : undefined
  const versions = [...(anchor?.panels.flatMap((p) => p.versions.video ?? []) ?? [])].sort((a, b) => b.n - a.n)
  const curId = anchor?.stages.video.currentVersionId
  const cur = versions.find((v) => v.id === curId) ?? versions[0]
  const videoRef = useRef<HTMLVideoElement>(null)
  // 우리가 멈춘 것(타임라인이 이 단위를 지나감·멈춤)과 사용자가 영상 컨트롤로 멈춘 것을 가른다
  const selfPause = useRef(false)
  // 이 영상 단위가 타임라인에서 차지하는 구간 — 첫 컷 시작 ~ 마지막 컷 끝
  const start = unit && clock ? clock.spans[unit.shots[0].no]?.tIn : undefined
  const stop = unit && clock ? clock.spans[unit.shots[unit.shots.length - 1].no]?.tOut : undefined
  const local = start != null && clock ? clock.playhead - start : null
  const inside = local != null && stop != null && start != null && local >= 0 && clock!.playhead < stop
  useEffect(() => {
    const v = videoRef.current
    if (!v || !clock || local == null) return
    const want = Math.min(Math.max(local, 0), Number.isFinite(v.duration) ? v.duration : local)
    if (clock.playing && inside) {
      // 타임라인이 시계 — 0.25초 넘게 어긋날 때만 맞춘다 (매 프레임 맞추면 끊긴다)
      if (Math.abs(v.currentTime - want) > 0.25) v.currentTime = want
      if (v.paused && !v.ended && (!Number.isFinite(v.duration) || want < v.duration - 0.05)) void v.play().catch(() => {})
    } else {
      if (!v.paused) {
        selfPause.current = true
        v.pause()
      }
      if (inside && Math.abs(v.currentTime - want) > 0.05) v.currentTime = want
    }
  }, [clock?.playing, clock?.playhead, inside, local, cur?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!unit) return <section className="rounded-lg border border-line bg-panel" />
  const range = unit.shots.length > 1 ? `${unit.shots[0].no}–${unit.shots[unit.shots.length - 1].no}` : unit.shots[0].no
  return (
    <section data-testid="video-preview" className="flex min-h-0 flex-1 flex-col rounded-lg border border-line bg-panel">
      <div className="flex h-9 shrink-0 items-center gap-2 px-3 text-[12.5px] font-medium">
        <span className="font-mono text-accent">{range}</span> 영상
        <span className="text-[11px] font-normal text-muted">
          {FORMAT_LABEL[unit.format]} · {VIDEO_MODELS[unit.model].label} · {unit.durationSec}초 · {STATUS_LABEL[anchor?.stages.video.status ?? 'none'] ?? ''}
        </span>
      </div>
      <div className="relative mx-3 flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-md bg-black">
        {cur ? (
          <video
            key={cur.id}
            ref={videoRef}
            data-testid="video-player"
            src={fileUrl(cur.file)}
            controls
            playsInline
            className="max-h-full max-w-full"
            // 영상 자체 컨트롤로 재생·멈춤해도 타임라인이 같이 움직인다
            onPlay={(e) => {
              if (!clock || clock.playing || start == null) return
              clock.onSeek(start + e.currentTarget.currentTime)
              clock.onPlayPause()
            }}
            onPause={(e) => {
              if (selfPause.current) {
                selfPause.current = false
                return
              }
              if (clock?.playing && !e.currentTarget.ended) clock.onPlayPause()
            }}
          />
        ) : unit.keyframes[0] ? (
          <>
            <img src={fileUrl(unit.keyframes[0])} alt="" className="max-h-full max-w-full object-contain opacity-60" draggable={false} />
            <div className="absolute inset-x-0 bottom-3 text-center text-[12px] text-white/80" data-testid="video-empty">
              아직 영상이 없습니다 — [영상 생성] 을 누르면 승인 카드가 뜹니다 (지금은 시작 프레임)
            </div>
          </>
        ) : (
          <div className="text-[12px] text-white/50">시작 프레임이 없습니다 — Storyboard / Image 에서 그림을 먼저 만드세요</div>
        )}
      </div>
      <div className="flex h-[64px] shrink-0 items-center gap-1.5 overflow-x-auto px-3 py-2" data-testid="video-preview-versions">
        {versions.length === 0 && <span className="text-[11px] text-muted">버전 없음 — 영상을 만들면 여기에 쌓이고 이전 것은 지워지지 않습니다</span>}
        {versions.map((v) => (
          <button
            key={v.id}
            onClick={() => anchor && void window.conti.api.sequence.setCurrentVersion(sequence.seq, anchor.id, v.id, 'video')}
            className={`relative h-12 w-20 shrink-0 overflow-hidden rounded border ${v.id === cur?.id ? 'border-accent' : 'border-line'}`}
          >
            <video src={fileUrl(v.file)} muted className="h-full w-full object-cover" />
            <span className="absolute left-0.5 top-0.5 rounded bg-black/70 px-1 text-[9.5px] text-white">v{v.n}</span>
          </button>
        ))}
      </div>
    </section>
  )
}

export default function VideoView({ sequence, selectedShot, onSelect, clock }: { sequence: Sequence; selectedShot: string | null; onSelect: (shotNo: string) => void; clock?: VideoClock }) {
  const { project } = useProject()
  const aspect = project?.defaults.aspect ?? '16:9'
  const defaultModel = project?.defaults.videoModel
  // Image 에서 '영상' 으로 보낸 컷만
  const units = useMemo(() => sentUnits(sequence, videoUnits(sequence, aspect, defaultModel)), [sequence, aspect, defaultModel])
  const [open, setOpen] = useState<string | null>(null)
  const [assets, setAssets] = useState<Asset[]>([])
  const [est, setEst] = useState<{ units: Array<{ id: string; credits?: number; error?: string }>; total: number; balance?: number } | null>(null)
  const [estBusy, setEstBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [asking, setAsking] = useState<string | null>(null)
  const [asked, setAsked] = useState<string | null>(null)

  useEffect(() => {
    void window.conti.api.assets.list(sequence.ep).then(setAssets).catch(() => setAssets([]))
  }, [sequence.ep])
  useEffect(() => setEst(null), [units])

  const set = (u: VideoUnit, patch: Record<string, unknown>) => {
    setErr(null)
    window.conti.api.sequence.setVideoPlan(sequence.seq, u.id, patch).catch((e) => setErr(clean(e)))
  }
  const estimate = async () => {
    setEstBusy(true)
    setErr(null)
    try {
      setEst(await window.conti.api.sequence.videoEstimate(sequence.seq))
    } catch (e) {
      setErr(clean(e))
    } finally {
      setEstBusy(false)
    }
  }
  // 레퍼런스 후보 — 이 단위 컷에 나오는 에셋의 대표 뷰
  const refCandidates = (u: VideoUnit) => {
    const full = u.shots.map((s) => sequence.shots.find((x) => x.id === s.id)!).filter(Boolean)
    const tags = new Set(full.flatMap((s) => [...s.characters, ...s.props, s.location].filter((x): x is string => !!x)))
    return assets
      .filter((a) => tags.has(a.tag))
      .flatMap((a) =>
        ASSET_VIEWS[a.kind]
          .map((v) => [...(a.views[v] ?? [])].sort((x, y) => y.n - x.n)[0])
          .filter((v): v is NonNullable<typeof v> => !!v)
          .slice(0, 2)
          .map((v) => ({ file: v.file, label: a.tag })),
      )
  }
  /** 영상 생성 요청 → 채팅에 승인 카드 (흐름 영문화가 먼저 돌아 몇 초 걸릴 수 있다) */
  const make = async (list: VideoUnit[], key: string) => {
    setErr(null)
    setAsked(null)
    const blocked = list.filter((u) => !VIDEO_GEN_READY.has(u.model) || !u.keyframes.length)
    if (blocked.length) {
      const u = blocked[0]
      setErr(`${u.shots[0].no}: ${!u.keyframes.length ? '시작 프레임이 없습니다 — 스토리보드나 이미지를 먼저 만드세요' : `${VIDEO_MODELS[u.model].label} 는 아직 이 앱에서 만들 수 없습니다 — Kling 3.0 / Seedance 를 고르세요`}`)
      return
    }
    setAsking(key)
    try {
      await window.conti.agent.requestSpend('video_generate', { seq: sequence.seq, units: list.map((u) => u.shots[0].no) })
      setAsked(`영상 ${list.length}개 승인 카드를 오른쪽 채팅에 띄웠습니다 — 예상 크레딧을 보고 [승인] 하면 만들기 시작합니다`)
    } catch (e) {
      setErr(clean(e))
    } finally {
      setAsking(null)
    }
  }
  const durTotal = units.reduce((n, u) => n + u.durationSec, 0)
  const withWarn = units.filter((u) => u.warnings.length).length

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 p-3 pt-0" data-testid="video-view">
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-panel p-4">
        <div className="min-w-0">
          <div className="text-[14px] font-semibold">최종 영상 — {sequence.seq}</div>
          <div className="text-[12px] text-muted">
            영상 {units.length}개 · 합계 {durTotal}초 · 화면비 {aspect}
            {withWarn ? <span className="text-amber-400"> · 확인 필요 {withWarn}</span> : null} · 기본 영상 모델은 Storyboard / Image 에서 · 묶기·흐름은 여기서도 고칩니다
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button data-testid="video-estimate" disabled={estBusy || !units.length} onClick={() => void estimate()} className="flex items-center gap-1.5 rounded-md border border-line px-3 py-1.5 text-[12.5px] hover:bg-panel-2 disabled:opacity-50" title="모델·길이·화면비로 예상 크레딧을 묻는다 (generate cost — 크레딧 0)">
            <Coins size={14} /> {estBusy ? '확인 중…' : est ? `예상 ${est.total} 크레딧${est.balance != null ? ` · 잔액 ${est.balance}` : ''}` : '예상 크레딧'}
          </button>
          <button
            data-testid="video-generate"
            disabled={!units.length || !!asking}
            onClick={() => void make(units, 'all')}
            className="flex items-center gap-2 rounded-md bg-accent px-3 py-1.5 text-[12.5px] font-medium text-white hover:brightness-110 disabled:opacity-50"
            title="보낸 영상 전부 — 채팅의 승인 카드에서 예상 크레딧을 보고 승인하면 Higgsfield 로 만듭니다"
          >
            <Clapperboard size={14} /> {asking === 'all' ? '준비 중…' : `영상 생성 (${units.length})`}
          </button>
        </div>
      </section>
      {err && <div className="rounded-md border border-red-900/60 bg-red-950/40 px-3 py-2 text-[12px] text-red-300">{err}</div>}
      {asked && (
        <div data-testid="video-asked" className="flex items-center justify-between gap-2 rounded-md border border-accent/40 bg-accent-soft/40 px-3 py-2 text-[12px]">
          <span>{asked}</span>
          <button onClick={() => setAsked(null)} className="shrink-0 text-muted hover:text-ink">
            <X size={13} />
          </button>
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col">
      <SplitPane storageKey="split.video" initial={0.6} min={0.35} max={0.8}>
      <div className="min-h-0 flex-1 overflow-y-auto rounded-lg border border-line bg-panel">
        {!units.length && (
          <div data-testid="video-empty-list" className="flex h-full items-center justify-center px-6 text-center text-[12px] text-muted">
            영상으로 보낸 컷이 없습니다 — Storyboard / Image 표의 '영상' 칸을 체크하면 여기로 옵니다
          </div>
        )}
        {units.map((u) => {
          const anchor = u.shots[0]
          const isOpen = open === u.id
          const gi = u.groupId ? sequence.groups.findIndex((g) => g.id === u.groupId) : -1
          const e = est?.units.find((x) => x.id === u.id)
          const sel = u.shots.some((s) => s.no === selectedShot)
          const caps = VIDEO_MODELS[u.model]
          return (
            <div key={u.id} data-video-unit={anchor.no} data-format={u.format} className={`border-b border-line ${sel ? 'bg-accent-soft/60' : ''}`}>
              {/* 행 전체가 펼치기 — 안에 모델 드롭다운이 있어서 <button> 이 아니라 div (button 안의 select 는 클릭이 막힌다) */}
              <div
                role="button"
                tabIndex={0}
                data-video-shot={anchor.no}
                onClick={() => {
                  onSelect(anchor.no)
                  setOpen(isOpen ? null : u.id)
                }}
                onKeyDown={(e) => {
                  if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) {
                    e.preventDefault()
                    onSelect(anchor.no)
                    setOpen(isOpen ? null : u.id)
                  }
                }}
                className="flex w-full cursor-pointer items-center gap-3 px-3 py-2 text-left text-[12px] hover:bg-panel-2"
              >
                {isOpen ? <ChevronDown size={13} className="text-muted" /> : <ChevronRight size={13} className="text-muted" />}
                <span className="w-24 font-mono">
                  {u.shots.length > 1 ? `${anchor.no}–${u.shots[u.shots.length - 1].no}` : anchor.no}
                  {gi >= 0 && <span className="ml-1 inline-block h-2 w-2 rounded-sm align-middle" style={{ background: GROUP_COLORS[gi % GROUP_COLORS.length] }} />}
                </span>
                <div className="flex shrink-0 gap-1">
                  {u.keyframes.slice(0, 4).map((f, k) => (
                    <div key={k} className={`relative h-12 overflow-hidden rounded border border-line bg-black ${u.keyframes.length > 1 ? 'w-14' : 'w-20'}`}>
                      <img src={fileUrl(f)} alt="" className="h-full w-full object-cover" draggable={false} />
                      <span className="absolute inset-x-0 bottom-0 bg-black/60 text-center text-[9px] text-white">{k === 0 ? '시작' : k === u.keyframes.length - 1 ? '끝' : `${k + 1}`}</span>
                    </div>
                  ))}
                  {!u.keyframes.length && <div className="flex h-12 w-20 items-center justify-center rounded border border-dashed border-line text-[10px] text-muted">그림 없음</div>}
                  {u.keyframes.length > 4 && <span className="self-center text-[10.5px] text-muted">+{u.keyframes.length - 4}</span>}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="truncate">
                    <span className="mr-1.5 rounded bg-panel-2 px-1 text-[10.5px]">{innerCutsOf(u) ? `멀티샷 ${innerCutsOf(u)}컷 · 그림 1장` : FORMAT_LABEL[u.format]}</span>
                    {anchor.actionKo || anchor.dialogue.map((d) => d.text).join(' / ') || '—'}
                  </div>
                  <div className="truncate text-[11px] text-muted" title={u.autoReason ? `${caps.label} — ${u.autoReason}` : caps.label}>
                    {caps.label}
                    {u.plan.model ? ' (이 영상만)' : ''} · {u.durationSec}초 · 소리 {u.plan.sound ? '켬' : '끔'}
                    {u.plan.refs.length ? ` · 레퍼런스 ${u.plan.refs.length}` : ''}
                    {u.shots.length > 1 ? ` · ${u.shots.length}컷` : ''}
                  </div>
                </div>
                {u.warnings.length > 0 && <AlertTriangle size={14} className="shrink-0 text-amber-400" />}
                <span className="w-24 text-right text-[11px] text-muted">{e ? (e.error ? '견적 실패' : `≈ ${e.credits} 크레딧`) : ''}</span>
                <span className="w-16 text-right text-[11px] text-muted">{STATUS_LABEL[anchor.stages.video.status] ?? anchor.stages.video.status}</span>
              </div>
              {isOpen && (
                <div data-testid="video-unit-detail" className="grid grid-cols-[96px_1fr] items-start gap-x-3 gap-y-2 px-10 pb-3 text-[12px]">
                  <span className="pt-1 text-muted" title="기본 영상 모델은 Storyboard / Image 에서 정합니다 — 여기서는 이 영상만 다르게">이 영상만</span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button data-video-model="auto" onClick={() => set(u, { model: null })} className={`rounded-md border px-2 py-0.5 ${!u.plan.model ? 'border-accent bg-accent/15' : 'border-line text-muted hover:text-ink'}`}>
                      {defaultModel ? `기본 (${VIDEO_MODELS[defaultModel].label})` : '기본 (자동)'}
                    </button>
                    {(Object.keys(VIDEO_MODELS) as VideoModel[]).map((m) => (
                      <button key={m} data-video-model={m} onClick={() => set(u, { model: m })} title={VIDEO_GEN_READY.has(m) ? undefined : '이 모델은 아직 이 앱에서 생성하지 못합니다 (설정만 저장)'} className={`rounded-md border px-2 py-0.5 ${u.plan.model === m ? 'border-accent bg-accent/15' : 'border-line text-muted hover:text-ink'} ${VIDEO_GEN_READY.has(m) ? '' : 'opacity-60'}`}>
                        {VIDEO_MODELS[m].label}
                        {VIDEO_GEN_READY.has(m) ? '' : ' · 곧'}
                      </button>
                    ))}
                    <span className="text-[11px] text-muted">
                      {caps.label}: 이미지 {caps.maxImages}장까지 · 레퍼런스 {caps.refs ? '가능' : '없음'} · 최대 {caps.maxRes}
                    </span>
                  </div>
                  <span className="pt-1 text-muted">길이</span>
                  <div className="flex items-center gap-2">
                    <input data-testid="video-duration" type="range" min={3} max={15} value={u.durationSec} onChange={(ev) => set(u, { durationSec: Number(ev.target.value) })} />
                    <span className="w-10">{u.durationSec}초</span>
                    {u.plan.durationSec != null && (
                      <button onClick={() => set(u, { durationSec: null })} className="text-[11px] text-muted hover:text-ink">
                        컷 길이대로
                      </button>
                    )}
                    <label className="ml-3 flex items-center gap-1 text-muted">
                      <input data-testid="video-sound" type="checkbox" checked={u.plan.sound} onChange={(ev) => set(u, { sound: ev.target.checked })} /> 소리(대사·효과음)
                    </label>
                  </div>
                  <span className="pt-1 text-muted">프레임</span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {u.keyframes.map((f, k) => (
                      <img key={k} src={fileUrl(f)} alt="" title={f} className="h-14 w-24 rounded border border-line object-cover" />
                    ))}
                    <span className="text-[11px] text-muted">
                      시작 = 첫 컷, {u.shots.length > 1 ? '가운데·끝 = 묶음의 다음 컷들' : '끝 프레임은 없음(한 컷)'} — 컷의 최종 이미지가 있으면 그것, 없으면 룩
                    </span>
                  </div>
                  <span className="pt-1 text-muted">레퍼런스</span>
                  <div className="flex flex-col gap-1.5">
                    <div className="flex flex-wrap gap-1.5">
                      {u.plan.refs.map((f) => (
                        <span key={f} className="relative">
                          <img src={fileUrl(f)} alt="" title={f} className="h-12 w-12 rounded border border-line object-cover" />
                          <button onClick={() => set(u, { refs: u.plan.refs.filter((x) => x !== f) })} className="absolute -right-1 -top-1 rounded-full bg-panel p-0.5 text-muted hover:text-ink">
                            <X size={10} />
                          </button>
                        </span>
                      ))}
                      {!caps.refs && <span className="text-[11px] text-muted">{caps.label} 는 레퍼런스를 못 씁니다 (넣으면 자동 모드에서 Seedance 로 바뀝니다)</span>}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[10.5px] text-muted">추천</span>
                      {refCandidates(u)
                        .filter((c) => !u.plan.refs.includes(c.file))
                        .slice(0, 8)
                        .map((c) => (
                          <button key={c.file} data-video-ref-add={c.label} onClick={() => set(u, { refs: [...u.plan.refs, c.file] })} title={`${c.label} — 레퍼런스로 넣기`} className="relative opacity-70 hover:opacity-100">
                            <img src={fileUrl(c.file)} alt="" className="h-10 w-10 rounded border border-dashed border-line object-cover" />
                            <Plus size={10} className="absolute right-0.5 top-0.5 rounded bg-black/70 text-white" />
                          </button>
                        ))}
                    </div>
                    <AssetRefPicker assets={assets} chosen={u.plan.refs} onAdd={(file) => set(u, { refs: [...u.plan.refs, file] })} />
                  </div>
                  {!u.groupId && (
                    <>
                      <span className="pt-1 text-muted" title="컷 하나를 영상 안에서 여러 컷으로 — 첫 컷은 이 그림 그대로, 다음 컷은 아래 흐름 글대로 새 앵글">그림 한 장으로</span>
                      <div className="flex flex-wrap items-center gap-1.5" data-testid="inner-cuts">
                        {[0, 2, 3, 4].map((n) => (
                          <button
                            key={n}
                            data-inner-cuts={n}
                            onClick={() => {
                              if (n === innerCutsOf(u)) return
                              // 고쳐 쓴 흐름이 있으면 새 컷 수로 다시 채울지 묻는다 (안 채우면 글은 그대로)
                              const reset = u.plan.noteKo.trim() && window.confirm('흐름·연출 글을 새 컷 수에 맞게 다시 채울까요?\n\n[취소] = 지금 글은 그대로 두고 컷 수만 바꿈')
                              set(u, { innerCuts: n || null, ...(reset ? { noteKo: '' } : {}) })
                            }}
                            className={`rounded-md border px-2 py-0.5 ${innerCutsOf(u) === n ? 'border-accent bg-accent/15' : 'border-line text-muted hover:text-ink'}`}
                          >
                            {n ? `멀티샷 ${n}컷` : '한 컷'}
                          </button>
                        ))}
                        <span className="text-[11px] text-muted">{innerCutsOf(u) ? `첫 컷 = 이 그림, 나머지 ${innerCutsOf(u) - 1}컷은 아래 흐름 글에 쓴 대로 (앵글·사이즈·내용)` : '다음 컷들의 그림이 있으면 아래 [묶기] 로 이어 붙이세요'}</span>
                      </div>
                    </>
                  )}
                  <span className="pt-1 text-muted" title="멀티샷·한 테이크로 묶거나 풀면 아래 흐름도 바뀝니다">묶기</span>
                  <div className="pt-0.5">
                    <GroupControls sequence={sequence} shotNo={u.shots[0].no} />
                  </div>
                  <span className="pt-1 text-muted">영상 프롬프트</span>
                  <FlowPanel seq={sequence.seq} unit={u} onSave={(patch) => window.conti.api.sequence.setVideoPlan(sequence.seq, u.id, patch)} />
                  <span />
                  <div>
                    <button
                      data-testid="video-make-one"
                      disabled={!!asking}
                      onClick={() => void make([u], u.id)}
                      className="flex items-center gap-1.5 rounded-md border border-accent/60 px-3 py-1 text-[12px] hover:bg-accent/15 disabled:opacity-50"
                      title="이 영상 하나만 — 승인 카드에서 예상 크레딧을 보고 승인"
                    >
                      <Clapperboard size={13} /> {asking === u.id ? '준비 중…' : '이 영상 만들기'}
                    </button>
                  </div>
                  {u.warnings.length > 0 && (
                    <>
                      <span className="pt-1 text-amber-400">확인</span>
                      <ul className="text-[11.5px] text-amber-300">
                        {u.warnings.map((w) => (
                          <li key={w}>· {w}</li>
                        ))}
                      </ul>
                    </>
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>
      <VideoPreview sequence={sequence} unit={units.find((u) => u.shots.some((x) => x.no === selectedShot)) ?? units[0]} clock={clock} />
      </SplitPane>
      </div>
    </div>
  )
}
