import { useState } from 'react'
import { ChevronLeft, ChevronRight, PenLine, X } from 'lucide-react'
import type { Annotation, Sequence } from '@conti/domain'
import type { Scene } from '../data/sampleScene'
import AnnotatedFrame from './AnnotatedFrame'

interface Props {
  scene: Scene
  sequence: Sequence | null
  selectedShot: string | null
  onSelect: (no: string) => void
}

/**
 * 스토리보드 컷 크게: 선택한 컷의 현재 스케치를 크게 보고 주석(화살표·프레임·메모)을 그린다.
 * 샷 정보는 왼쪽 표의 펼친 칸에서 고친다 (여기엔 설명을 두지 않는다 — 이미지 컷과 같게).
 */
export default function ShotDetail({ scene, sequence, selectedShot, onSelect }: Props) {
  const [edit, setEdit] = useState(false)
  const idx = scene.shots.findIndex((s) => s.no === selectedShot)
  const viewShot = idx >= 0 ? scene.shots[idx] : null
  const shot = sequence?.shots.find((s) => !s.deleted && s.no === selectedShot) ?? null
  const annotations: Annotation[] = shot?.panels[0]?.annotations ?? []

  function go(dir: 1 | -1) {
    const next = scene.shots[Math.min(scene.shots.length - 1, Math.max(0, (idx < 0 ? 0 : idx + dir)))]
    if (next) onSelect(next.no)
  }

  async function saveAnnotations(list: Annotation[]) {
    if (sequence && shot) await window.conti.api.sequence.setAnnotations(sequence.seq, shot.id, 0, list)
  }

  return (
    <section data-testid="shot-detail" className="flex min-h-0 flex-1 flex-col rounded-lg border border-line bg-panel">
      <div className="flex h-9 shrink-0 items-center justify-between px-3 text-[12.5px] font-medium">
        <span className="flex items-center gap-1">
          <button onClick={() => go(-1)} disabled={idx <= 0} title="이전 컷" className="rounded p-0.5 text-muted hover:bg-panel-2 hover:text-ink disabled:opacity-30">
            <ChevronLeft size={14} />
          </button>
          <span>
            컷 상세 {viewShot && <span className="ml-1 font-mono text-accent">{viewShot.no}</span>}
            {viewShot && <span className="ml-1.5 text-[11px] text-muted">{idx + 1} / {scene.shots.length}</span>}
          </span>
          <button onClick={() => go(1)} disabled={idx >= scene.shots.length - 1} title="다음 컷" className="rounded p-0.5 text-muted hover:bg-panel-2 hover:text-ink disabled:opacity-30">
            <ChevronRight size={14} />
          </button>
        </span>
        {sequence && (
          <button
            data-testid="annotate-toggle"
            disabled={!shot}
            onClick={() => setEdit((v) => !v)}
            title="이 컷에 화살표·프레임·메모 그리기"
            className={`flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] disabled:opacity-40 ${edit ? 'border-accent bg-accent-soft text-ink' : 'border-line text-muted hover:text-ink'}`}
          >
            {edit ? <X size={11} /> : <PenLine size={11} />} {edit ? '닫기' : '주석'}
          </button>
        )}
      </div>

      {!viewShot ? (
        <div className="mx-3 mb-3 flex flex-1 items-center justify-center rounded-md border border-dashed border-line text-[12px] text-muted">
          타임라인이나 시트에서 컷을 고르세요
        </div>
      ) : (
        <>
          <AnnotatedFrame image={viewShot.image} annotations={annotations} editing={edit && !!shot} onChange={(l) => void saveAnnotations(l)}>
            {!viewShot.image && <div className="absolute inset-0 flex items-center justify-center text-[12px] text-white/50">아직 콘티 이미지가 없습니다</div>}
          </AnnotatedFrame>
          <div className="h-3" />
        </>
      )}
    </section>
  )
}
