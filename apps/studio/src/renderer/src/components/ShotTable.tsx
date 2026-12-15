import { Fragment, useState } from 'react'
import { Images, Brush } from 'lucide-react'
import { frameKind, stageOf, type FrameKind, type Sequence, type Shot, type ShotSize } from '@conti/domain'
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
  /** 이 표에 나오는 컷 — Storyboard = 보드, Image = 이미지. 종류를 바꾸면 그 컷은 다른 탭으로 넘어간다 */
  kind: FrameKind
}

const KIND_LABEL: Record<FrameKind, string> = { board: '스토리보드', image: '이미지' }

/**
 * 샷 표 — Storyboard(보드 컷) / Image(이미지 컷) 각각. '종류'를 바꾸면 그 컷이 다른 탭으로 넘어간다.
 * 넘어가도 이전 그림은 지워지지 않는다(보드 스케치·이미지 버전은 따로 쌓이고, 이미지는 보드 구도를 따라 그린다).
 * Image 표에는 '영상' 칸 — 체크한 컷만 Video 로 간다. 셀을 고치면 바로 저장된다.
 */
export default function ShotTable({ sequence, selectedShot, onSelect, kind: tabKind }: Props) {
  const { project } = useProject()
  const [editing, setEditing] = useState<{ id: string; field: 'actionKo' } | null>(null)
  // 고른 컷을 한 번 더 누르면 펼친 칸을 닫는다 (다른 컷을 고르면 다시 펼침)
  const [folded, setFolded] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const kindOf = (s: Shot) => frameKind(s, project)
  const all = sequence.shots.filter((s) => !s.deleted)
  const shots = all.filter((s) => kindOf(s) === tabKind)
  const isImage = tabKind === 'image'
  const sent = shots.filter((s) => s.toVideo).length
  const statusOf = (s: Shot) => s.stages[stageOf(kindOf(s))].status
  const needs = shots.filter((s) => ['none', 'prompt_ready', 'stale', 'failed'].includes(statusOf(s)))
  const style = 'sketch' as const // 스토리보드는 흑백 스케치
  // 영상 입력: 현재 버전이 원본 프레임인 컷 → 콘티 그림체로 다시 그리기
  const frames = (isImage ? [] : shots).filter((s) => {
    const all = s.panels.flatMap((p) => p.versions.conti)
    const cur = all.find((v) => v.id === s.stages.conti.currentVersionId)
    return cur?.source === 'video_frame'
  })

  const groupOf = (id: string) => sequence.groups.findIndex((g) => g.shotIds.includes(id))

  /** 종류대로 — 스토리보드 컷은 스케치, 이미지 컷은 최종 이미지 (승인 카드가 종류별로 하나씩) */
  async function requestByKind(nos: string[]) {
    setErr(null)
    const list = shots.filter((s) => nos.includes(s.no))
    const boards = list.filter((s) => kindOf(s) === 'board').map((s) => s.no)
    const images = list.filter((s) => kindOf(s) === 'image').map((s) => s.no)
    try {
      if (boards.length) await window.conti.agent.requestSpend('conti_generate', { seq: sequence.seq, shots: boards, style })
      if (images.length) await window.conti.agent.requestSpend('image_generate', { seq: sequence.seq, shots: images })
    } catch (e) {
      setErr((e as Error).message.replace(/^Error invoking remote method '[^']+': Error: /, ''))
    }
  }

  async function setKind(s: Shot, k: FrameKind | '') {
    await window.conti.api.sequence.editShot(sequence.seq, s.id, { frame: k || null })
  }

  async function sendToVideo(list: Shot[], on: boolean) {
    setErr(null)
    try {
      for (const s of list) if (!!s.toVideo !== on) await window.conti.api.sequence.editShot(sequence.seq, s.id, { toVideo: on })
    } catch (e) {
      setErr((e as Error).message.replace(/^Error invoking remote method '[^']+': Error: /, ''))
    }
  }

  async function patch(shot: Shot, p: Partial<Shot>) {
    await window.conti.api.sequence.updateShot(sequence.seq, shot.id, p)
  }

  return (
    <section className="flex min-h-0 flex-1 flex-col rounded-lg border border-line bg-panel">
      <div className="flex h-9 shrink-0 items-center justify-between px-3 text-[12.5px] font-medium">
        <span className="flex items-center gap-2">
          <span>
            {isImage ? '이미지 컷' : '스토리보드 컷'} <span className="ml-1 text-muted">{shots.length}개{shots.length !== all.length ? ` / 전체 ${all.length}` : ''}</span>
            <span className="ml-2 text-[11px] text-muted">{sequence.breakdown.status === 'accepted' ? '분해 확정' : sequence.breakdown.status === 'draft' ? '초안' : '분해 전'}</span>
          </span>
        </span>
        <span className="flex items-center gap-1.5">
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
            data-testid="make-by-kind"
            disabled={!needs.length}
            onClick={() => void requestByKind(needs.map((s) => s.no))}
            className="flex items-center gap-1 rounded-md bg-accent px-2 py-1 text-[11.5px] font-medium text-white hover:brightness-110 disabled:opacity-40"
            title={`이 탭에서 아직 없거나 재생성이 필요한 ${isImage ? '이미지' : '스토리보드'} 전체 (승인 카드에서 1장만 먼저 가능)`}
          >
            <Images size={12} /> {isImage ? '이미지' : '스토리보드'} 전체 생성 {needs.length ? `(${needs.length})` : ''}
          </button>
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full table-fixed text-[12px]">
          <thead className="sticky top-0 bg-panel text-muted">
            <tr className="text-left">
              <th className="w-14 px-3 py-1.5">#</th>
              <th className="w-20 px-2 py-1.5">샷사이즈</th>
              <th className="w-20 px-2 py-1.5">인물</th>
              {!isImage && <th className="w-16 px-2 py-1.5">장소</th>}
              {!isImage && <th className="w-16 px-2 py-1.5">소품</th>}
              <th className="px-2 py-1.5">묘사</th>
              <th className="w-[100px] px-1 py-1.5" title="바꾸면 그 컷이 다른 탭으로 넘어갑니다 (그림 기록은 남음)">
                종류
              </th>
              {isImage && (
                <th className="w-12 px-1 py-1.5 text-center" title="체크한 컷만 Video 로 넘어갑니다">
                  <label className="flex cursor-pointer flex-col items-center gap-0.5 text-[10.5px]">
                    영상
                    <input
                      data-testid="video-all"
                      type="checkbox"
                      checked={shots.length > 0 && sent === shots.length}
                      ref={(el) => {
                        if (el) el.indeterminate = sent > 0 && sent < shots.length
                      }}
                      onChange={(e) => void sendToVideo(shots, e.target.checked)}
                    />
                  </label>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {shots.map((s) => {
              const kind = kindOf(s)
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
                  {!isImage && <td className="truncate px-2 py-1.5 text-muted">{s.location?.replace(/^@loc_/, '') ?? '—'}</td>}
                  {!isImage && <td className="truncate px-2 py-1.5 text-muted">{s.props.map((p) => p.replace(/^@prop_/, '')).join(', ') || '—'}</td>}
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
                  <td className="px-1 py-1.5">
                    <span className="flex items-center gap-1">
                    <select
                      data-testid="row-kind"
                      value={s.frame ?? ''}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => void setKind(s, e.target.value as FrameKind | '')}
                      className={`w-[62px] rounded border px-0.5 py-0.5 text-[10.5px] outline-none ${kind === 'image' ? 'border-accent/60 bg-accent/10 text-ink' : 'border-line bg-bg text-muted'} ${s.frame ? 'font-semibold' : ''}`}
                      title={`이 컷을 무엇으로 뽑을지 — 비워 두면 위 막대의 기본 종류(${KIND_LABEL[frameKind({}, project)]})`}
                    >
                      <option value="">{frameKind({}, project) === 'image' ? '이미지' : '보드'}</option>
                      <option value="board">보드</option>
                      <option value="image">이미지</option>
                    </select>
                  <span className="text-center" title={`${KIND_LABEL[kind]} — ${st.label}`}>
                    {stageStatus === 'stale' || stageStatus === 'failed' ? (
                      // 재생성 필요·실패 = 표시 자체가 버튼 (누르면 이 컷만 다시)
                      <button
                        data-testid="row-regen"
                        onClick={(e) => {
                          e.stopPropagation()
                          void requestByKind([s.no])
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
                    </span>
                  </td>
                  {isImage && (
                    <td className="px-1 py-1.5 text-center" onClick={(e) => e.stopPropagation()}>
                      <input data-testid="row-video" type="checkbox" checked={!!s.toVideo} onChange={(e) => void sendToVideo([s], e.target.checked)} title="이 컷을 영상으로 보내기 (Video 에 나옴)" />
                    </td>
                  )}
                </tr>
                {open && (
                  <tr className="bg-accent-soft/40" data-testid="shot-detail-row">
                    <td colSpan={isImage ? 6 : 7} className="px-3 pb-3 pt-1">
                      <ShotEditor shot={s} sequence={sequence} />
                    </td>
                  </tr>
                )}
                </Fragment>
              )
            })}
            {!shots.length && (
              <tr>
                <td colSpan={isImage ? 6 : 7} className="px-3 py-6 text-center text-[12px] text-muted" data-testid="table-empty">
                  {isImage ? "이미지 컷이 없습니다 — Storyboard 표의 '종류'를 이미지로 바꾸면 여기로 옵니다" : "스토리보드 컷이 없습니다 — Image 표의 '종류'를 보드로 바꾸면 여기로 옵니다 (위 '기본 종류'로 한 번에)"}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  )
}
