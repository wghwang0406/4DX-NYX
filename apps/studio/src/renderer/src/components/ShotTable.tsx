import { Fragment, useMemo, useState } from 'react'
import { Images, Brush, Clapperboard, Play } from 'lucide-react'
import { sentUnits, videoUnits, type FrameKind, type Sequence, type Shot, type ShotSize } from '@conti/domain'
import { useProject } from '../state/project'
import { GROUP_COLORS } from './Timeline'
import ShotEditor from './ShotEditor'

const SIZES: ShotSize[] = ['EWS', 'WS', 'MWS', 'MS', 'MCU', 'CU', 'ECU', 'POV', 'INSERT', 'OTS']
const STATUS: Record<string, { icon: string; label: string }> = {
  none: { icon: '·', label: '아직 없음' },
  prompt_ready: { icon: '·', label: '프롬프트 준비' },
  awaiting_approval: { icon: '⏳', label: '승인 대기' },
  queued: { icon: '🔄', label: '대기열' },
  running: { icon: '🔄', label: '생성 중' },
  review: { icon: '✅', label: '생성됨' },
  approved: { icon: '✅', label: '확정' },
  failed: { icon: '❌', label: '실패' },
  stale: { icon: '🔁', label: '재생성 필요' },
}

interface Props {
  sequence: Sequence
  /** 샷 번호(0010…) — 시트 미리보기·타임라인·채팅 컨텍스트와 같은 키 */
  selectedShot: string | null
  onSelect: (no: string) => void
  /** 화면 안 탭 — 스토리보드(흑백 스케치) / 이미지(룩 스타일 완성). 같은 컷들, 그림·생성만 다르다 */
  tab: FrameKind
  /** Video 화면으로 */
  onOpenVideo?: () => void
}

/**
 * Storyboard / Image 샷 표 — 두 탭 모두 모든 컷. 탭이 정하는 것: 그림 칸 상태, [스토리보드 전체 생성] / [이미지 전체 생성].
 * 두 탭 모두 '영상' 칸 — 체크한 컷만 Video 로 간다(전부는 [영상 전체 선택]). 이미지가 없는 컷은 보드 그림이 시작 프레임. 이미지는 스케치가 있으면 그 구도를 따라 그린다. 셀을 고치면 바로 저장된다.
 */
export default function ShotTable({ sequence, selectedShot, onSelect, tab, onOpenVideo }: Props) {
  const [editing, setEditing] = useState<{ id: string; field: 'actionKo' } | null>(null)
  // 고른 컷을 한 번 더 누르면 펼친 칸을 닫는다 (다른 컷을 고르면 다시 펼침)
  const [folded, setFolded] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const isImage = tab === 'image'
  const shots = sequence.shots.filter((s) => !s.deleted)
  const sent = shots.filter((s) => s.toVideo).length
  // 보낸 컷이 든 영상 단위 (멀티샷 묶음은 한 개) — Video 화면과 같은 규칙
  const { project } = useProject()
  const units = useMemo(() => sentUnits(sequence, videoUnits(sequence, project?.defaults.aspect ?? '16:9', project?.defaults.videoModel)), [sequence, project?.defaults.aspect, project?.defaults.videoModel])
  // 영상으로 보낸 직후 알림 줄 — [영상 만들기] / [Video 에서 보기]
  const [videoNote, setVideoNote] = useState<string | null>(null)
  const [asking, setAsking] = useState(false)
  const statusOf = (s: Shot) => s.stages[isImage ? 'image' : 'conti'].status
  const needs = shots.filter((s) => ['none', 'prompt_ready', 'stale', 'failed'].includes(statusOf(s)))
  const style = 'sketch' as const // 스토리보드는 흑백 스케치
  // 영상 입력: 현재 버전이 원본 프레임인 컷 → 콘티 그림체로 다시 그리기
  const frames = (isImage ? [] : shots).filter((s) => {
    const all = s.panels.flatMap((p) => p.versions.conti)
    const cur = all.find((v) => v.id === s.stages.conti.currentVersionId)
    return cur?.source === 'video_frame'
  })

  const groupOf = (id: string) => sequence.groups.findIndex((g) => g.shotIds.includes(id))

  /** 이 탭의 그림 생성 — 스토리보드 = 스케치(conti), 이미지 = 최종 이미지 (승인 카드) */
  async function generate(nos: string[]) {
    setErr(null)
    try {
      if (isImage) await window.conti.agent.requestSpend('image_generate', { seq: sequence.seq, shots: nos })
      else await window.conti.agent.requestSpend('conti_generate', { seq: sequence.seq, shots: nos, style })
    } catch (e) {
      setErr((e as Error).message.replace(/^Error invoking remote method '[^']+': Error: /, ''))
    }
  }

  // 스토리보드 → 이미지로 보내기 (크레딧 0): 지금 보드 그림을 이미지 버전으로 하나 더 쌓는다 — 기존 이미지는 지워지지 않고 기록으로
  const boardFile = (s: Shot) => s.panels.some((p) => p.versions.conti.length > 0)
  const [sentNote, setSentNote] = useState<string | null>(null)
  async function boardToImage(list: Shot[]) {
    setErr(null)
    try {
      const done = await window.conti.api.sequence.promoteLook(sequence.seq, list.map((s) => s.no), true)
      setSentNote(done.length ? `${done.length}컷을 이미지로 보냈습니다 — [이미지] 탭에서 보입니다 (이전 이미지는 버전 기록에 남음)` : '보낼 보드 그림이 없습니다')
    } catch (e) {
      setErr((e as Error).message.replace(/^Error invoking remote method '[^']+': Error: /, ''))
    }
  }

  async function sendToVideo(list: Shot[], on: boolean) {
    setErr(null)
    try {
      const ids = list.filter((s) => !!s.toVideo !== on).map((s) => s.id)
      if (ids.length) await window.conti.api.sequence.setToVideo(sequence.seq, ids, on)
      if (on && ids.length) setVideoNote(`${ids.length === 1 ? list.find((s) => s.id === ids[0])?.no : `${ids.length}컷`} → 영상`)
      else if (!on && sent - ids.length <= 0) setVideoNote(null)
    } catch (e) {
      setErr((e as Error).message.replace(/^Error invoking remote method '[^']+': Error: /, ''))
    }
  }

  /** 보낸 영상 전부 → 채팅에 승인 카드 (예상 크레딧, 승인해야 생성) */
  async function makeVideos() {
    setErr(null)
    setAsking(true)
    try {
      await window.conti.agent.requestSpend('video_generate', { seq: sequence.seq, units: units.map((u) => u.shots[0].no) })
      setVideoNote(`영상 ${units.length}개 승인 카드를 오른쪽 채팅에 띄웠습니다 — [승인] 하면 만들기 시작`)
    } catch (e) {
      setErr((e as Error).message.replace(/^Error invoking remote method '[^']+': Error: /, ''))
    } finally {
      setAsking(false)
    }
  }

  async function patch(shot: Shot, p: Partial<Shot>) {
    await window.conti.api.sequence.updateShot(sequence.seq, shot.id, p)
  }

  return (
    <section className="flex min-h-0 flex-1 flex-col rounded-lg border border-line bg-panel">
      <div className="flex min-h-9 shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 px-3 py-1 text-[12.5px] font-medium">
        <span className="flex items-center gap-2 whitespace-nowrap">
          <span>
            샷 목록 <span className="ml-1 text-muted">{shots.length}개</span>
            <span className="ml-2 text-[11px] text-muted">{sequence.breakdown.status === 'accepted' ? '분해 확정' : sequence.breakdown.status === 'draft' ? '초안' : '분해 전'}</span>
          </span>
        </span>
        <span className="flex flex-wrap items-center justify-end gap-1.5 whitespace-nowrap">
          {err && <span className="text-[11px] text-red-300">{err}</span>}
          {frames.length > 0 && (
            <button
              onClick={() => void window.conti.agent.requestSpend('panel_restyle', { seq: sequence.seq, shotNos: frames.map((s) => s.no) }).catch((e: Error) => setErr(e.message))}
              className="flex items-center gap-1 rounded-md border border-line px-2 py-1 text-[11.5px] hover:bg-panel-2"
              title="원본 프레임 컷을 구도 그대로 스케치로 (승인 카드에서 1장만 먼저 가능)"
            >
              <Brush size={12} /> 다시 그리기 ({frames.length})
            </button>
          )}
          <button
            data-testid="video-all-btn"
            disabled={!shots.length}
            onClick={() => void sendToVideo(shots, sent !== shots.length)}
            className={`flex items-center gap-1 rounded-md border px-2 py-1 text-[11.5px] disabled:opacity-40 ${sent ? 'border-accent/60 text-ink' : 'border-line text-muted hover:text-ink'}`}
            title="모든 컷을 영상으로 보내기 / 모두 빼기 — 체크한 컷만 Video 에 나옵니다"
          >
            <Clapperboard size={12} /> {sent === shots.length && shots.length ? '영상 전체 해제' : '영상 전체 선택'} <span className="text-muted">({sent}/{shots.length})</span>
          </button>
          <button
            data-testid="video-make"
            disabled={!units.length || asking}
            onClick={() => void makeVideos()}
            className="flex items-center gap-1 rounded-md border border-accent/60 px-2 py-1 text-[11.5px] text-ink hover:bg-accent/15 disabled:opacity-40"
            title="체크한 컷으로 영상 만들기 — 승인 카드에서 예상 크레딧을 보고 승인"
          >
            <Play size={12} /> {asking ? '준비 중…' : `영상 만들기${units.length ? ` (${units.length})` : ''}`}
          </button>
          <button
            data-testid="make-by-kind"
            disabled={!needs.length}
            onClick={() => void generate(needs.map((s) => s.no))}
            className="flex items-center gap-1 rounded-md bg-accent px-2 py-1 text-[11.5px] font-medium text-white hover:brightness-110 disabled:opacity-40"
            title={`아직 없거나 재생성이 필요한 컷 전체의 ${isImage ? '이미지 (스케치가 있으면 그 구도대로)' : '스토리보드 스케치'} — 승인 카드에서 1장만 먼저 가능`}
          >
            <Images size={12} /> {isImage ? '이미지' : '스토리보드'} 전체 생성 {needs.length ? `(${needs.length})` : ''}
          </button>
        </span>
      </div>
      {videoNote && units.length > 0 && (
        <div data-testid="video-note" className="flex flex-wrap items-center gap-2 border-t border-accent/40 bg-accent-soft/40 px-3 py-1.5 text-[11.5px]">
          <Clapperboard size={13} className="text-accent" />
          <span className="min-w-0 flex-1 truncate">
            {videoNote} · 대기 {units.length}개
          </span>
          <button data-testid="video-note-make" disabled={asking} onClick={() => void makeVideos()} className="rounded-md bg-accent px-2 py-0.5 text-[11px] font-medium text-white hover:brightness-110 disabled:opacity-50">
            영상 만들기
          </button>
          {onOpenVideo && (
            <button data-testid="video-note-open" onClick={onOpenVideo} className="rounded-md border border-line px-2 py-0.5 text-[11px] hover:text-ink">
              Video 에서 보기
            </button>
          )}
          <button onClick={() => setVideoNote(null)} className="text-muted hover:text-ink">
            닫기
          </button>
        </div>
      )}
      {sentNote && (
        <div data-testid="to-image-note" className="flex items-center justify-between gap-2 border-t border-line/60 px-3 py-1 text-[11px] text-accent">
          <span className="truncate" title={sentNote}>
            {sentNote}
          </span>
          <button onClick={() => setSentNote(null)} className="shrink-0 text-muted hover:text-ink">
            닫기
          </button>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full min-w-[560px] table-fixed text-[12px]">
          <thead className="sticky top-0 bg-panel text-muted">
            <tr className="text-left">
              <th className="w-14 px-3 py-1.5">#</th>
              <th className="w-20 px-2 py-1.5">샷사이즈</th>
              <th className="w-20 px-2 py-1.5">인물</th>
              <th className="w-16 px-2 py-1.5">장소</th>
              <th className="px-2 py-1.5">묘사</th>
              <th className="w-14 px-1 py-1.5 text-center">{isImage ? '이미지' : '보드'}</th>
              {!isImage && (
                <th className="w-16 px-1 py-1.5 text-center" title="보드 그림을 그대로 이미지로 보내기 (크레딧 0)">
                  이미지로
                </th>
              )}
              <th className="w-12 px-1 py-1.5 text-center text-[10.5px]" title="체크한 컷만 Video 로 넘어갑니다 — 전부는 위 [영상 전체 선택]">
                영상
              </th>
            </tr>
          </thead>
          <tbody>
            {shots.map((s) => {
              const stageStatus = statusOf(s)
              const st = STATUS[stageStatus] ?? STATUS.none
              const sel = selectedShot === s.no
              const open = sel && folded !== s.no
              return (
                <Fragment key={s.id}>
                <tr
                  data-shot-row={s.no}
                  data-open={open || undefined}
                  onClick={() => {
                    if (sel) setFolded(open ? s.no : null)
                    else {
                      setFolded(null)
                      onSelect(s.no)
                    }
                  }}
                  className={`cursor-pointer border-t border-line/60 ${sel ? 'bg-accent-soft' : 'hover:bg-panel-2'}`}
                >
                  <td className="px-3 py-1.5 font-mono" style={groupOf(s.id) >= 0 ? { boxShadow: `inset 3px 0 0 ${GROUP_COLORS[groupOf(s.id) % GROUP_COLORS.length]}` } : undefined} title={groupOf(s.id) >= 0 ? '멀티샷 묶음' : undefined}>
                    {s.no}
                  </td>
                  <td className="px-2 py-1.5">
                    <select
                      value={s.sizeCode ?? ''}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => void patch(s, { sizeCode: (e.target.value || undefined) as ShotSize })}
                      className="rounded border border-line bg-bg px-1 py-0.5 text-[11.5px] outline-none"
                    >
                      <option value="">—</option>
                      {SIZES.map((z) => (
                        <option key={z} value={z}>
                          {z}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="truncate px-2 py-1.5 text-muted">{s.characters.map((c) => c.replace(/^@/, '')).join(', ') || '—'}</td>
                  <td className="truncate px-2 py-1.5 text-muted">{s.location?.replace(/^@loc_/, '') ?? '—'}</td>
                  <td className="px-2 py-1.5 align-top">
                    {s.dialogue.length > 0 && (
                      <span className="mr-1 rounded bg-dialog/30 px-1 text-[10.5px]">
                        {s.tag ?? '대사'} {s.dialogue[0].speaker}
                      </span>
                    )}
                    {editing?.id === s.id ? (
                      <input
                        autoFocus
                        defaultValue={s.dialogue[0]?.text ?? s.actionKo}
                        onClick={(e) => e.stopPropagation()}
                        onBlur={(e) => {
                          const v = e.target.value.trim()
                          setEditing(null)
                          if (s.dialogue.length) void patch(s, { dialogue: [{ ...s.dialogue[0], text: v }, ...s.dialogue.slice(1)] })
                          else void patch(s, { actionKo: v })
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                          if (e.key === 'Escape') setEditing(null)
                        }}
                        className="w-full rounded border border-accent bg-bg px-1 py-0.5 outline-none"
                      />
                    ) : (
                      <span
                        onDoubleClick={(e) => {
                          e.stopPropagation()
                          setEditing({ id: s.id, field: 'actionKo' })
                        }}
                        title={s.dialogue[0]?.text || s.actionKo || '더블클릭으로 수정'}
                        className="line-clamp-2"
                      >
                        {s.dialogue[0]?.text || s.actionKo || <span className="text-muted">—</span>}
                      </span>
                    )}
                  </td>
                  <td className="px-1 py-1.5 text-center">
                  <span title={st.label}>
                    {stageStatus === 'stale' || stageStatus === 'failed' ? (
                      // 재생성 필요·실패 = 표시 자체가 버튼 (누르면 이 컷만 다시)
                      <button
                        data-testid="row-regen"
                        onClick={(e) => {
                          e.stopPropagation()
                          void generate([s.no])
                        }}
                        className="rounded px-0.5 hover:bg-panel-2"
                        title={`${st.label} — 눌러서 이 컷만 다시 생성`}
                      >
                        {st.icon}
                      </button>
                    ) : (
                      st.icon
                    )}
                  </span>
                  </td>
                  {!isImage && (
                    <td className="px-1 py-1.5 text-center" onClick={(e) => e.stopPropagation()}>
                      <button
                        data-testid="row-to-image"
                        disabled={!boardFile(s)}
                        onClick={() => void boardToImage([s])}
                        className="rounded border border-line px-1.5 py-0.5 text-[10.5px] text-muted hover:border-accent hover:text-ink disabled:opacity-30"
                        title={boardFile(s) ? '이 보드 그림을 이미지로 보내기 (크레딧 0, 이전 이미지는 기록으로 남음)' : '보드 그림이 아직 없습니다'}
                      >
                        → 이미지
                      </button>
                    </td>
                  )}
                  <td className="p-0 text-center" onClick={(e) => e.stopPropagation()}>
                    {/* 칸 전체가 이 컷 하나의 체크 — 다른 컷은 건드리지 않는다 */}
                    <label className="flex cursor-pointer items-center justify-center px-1 py-1.5" title="이 컷만 영상으로 보내기 (Video 에 나옴)">
                      <input data-testid="row-video" type="checkbox" checked={!!s.toVideo} onChange={(e) => void sendToVideo([s], e.target.checked)} />
                    </label>
                  </td>
                </tr>
                {open && (
                  <tr className="bg-accent-soft/40" data-testid="shot-detail-row">
                    <td colSpan={isImage ? 7 : 8} className="px-3 pb-3 pt-1">
                      <ShotEditor shot={s} sequence={sequence} />
                    </td>
                  </tr>
                )}
                </Fragment>
              )
            })}
            {!shots.length && (
              <tr>
                <td colSpan={isImage ? 7 : 8} className="px-3 py-6 text-center text-[12px] text-muted" data-testid="table-empty">
                  샷이 없습니다 — Sources 에서 시나리오를 가져와 샷 분해를 먼저 하세요
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  )
}
