import { useEffect, useState } from 'react'
import { RefreshCw, X } from 'lucide-react'
import type { Sequence } from '@conti/domain'
import type { Scene } from '../data/sampleScene'
import { useProject } from '../state/project'
import ShotDetail from './ShotDetail'

/**
 * 시트에서 샷 번호를 누르면 뜨는 수정 창 — 그 컷을 크게 보고 사이즈·앵글·카메라·지문·대사·주석을 고친다 (컷 상세와 같은 편집).
 * [이 컷 다시 그리기] 는 지금 룩 설정(콘티/룩)으로 승인 카드를 만든다.
 */
export default function ShotEditModal({ scene, sequence, shotNo, onClose, onSelect }: { scene: Scene; sequence: Sequence; shotNo: string; onClose: () => void; onSelect: (no: string) => void }) {
  const { project } = useProject()
  const [msg, setMsg] = useState<string | null>(null)
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !(e.target as HTMLElement | null)?.closest?.('input,textarea,select')) onClose()
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])
  const redraw = async () => {
    setMsg(null)
    try {
      await window.conti.agent.requestSpend('conti_generate', { seq: sequence.seq, shots: [shotNo], style: project?.look.mode === 'look' ? 'cinematic' : (project?.defaults.contiStyle ?? 'sketch') })
      setMsg('승인 카드를 오른쪽 채팅에 띄웠습니다')
    } catch (e) {
      setMsg((e as Error).message.replace(/^Error invoking remote method '[^']+': Error: /, ''))
    }
  }
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/60" onClick={onClose} data-testid="shot-edit-modal">
      <div className="flex h-[86vh] w-[min(1100px,92vw)] flex-col rounded-lg border border-line bg-panel" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
          <div className="text-[14px] font-semibold">
            {sequence.seq} <span className="font-mono">{shotNo}</span> 수정
          </div>
          <div className="flex items-center gap-2">
            {msg && <span className="text-[11.5px] text-accent">{msg}</span>}
            <button data-testid="shot-edit-redraw" onClick={() => void redraw()} className="flex items-center gap-1 rounded-md border border-line px-2.5 py-1 text-[12px] hover:bg-panel-2">
              <RefreshCw size={12} /> 이 컷 다시 그리기 ({project?.look.mode === 'look' ? '룩' : '콘티'})
            </button>
            <button onClick={onClose} className="rounded p-1 text-muted hover:text-ink" title="닫기 (Esc)">
              <X size={16} />
            </button>
          </div>
        </div>
        <div className="flex min-h-0 flex-1 flex-col p-3">
          <ShotDetail scene={scene} sequence={sequence} selectedShot={shotNo} onSelect={onSelect} />
        </div>
      </div>
    </div>
  )
}
