import type { ReactNode } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import type { Scene } from '../data/sampleScene'

interface Props {
  scene: Scene | null
  scenes: Scene[]
  onSwitch: (seq: string) => void
  projectTitle: string
  /** 오른쪽 끝 (알림 종) */
  right?: ReactNode
  /** 왼쪽을 비운다 — 사이드바가 접히면 창 버튼(신호등)이 제목 위로 온다 */
  inset?: boolean
}

export default function Header({ scene, scenes, onSwitch, projectTitle, right, inset }: Props) {
  const idx = scene ? scenes.findIndex((s) => s.seq === scene.seq) : -1
  const prev = idx > 0 ? scenes[idx - 1] : undefined
  const next = idx >= 0 ? scenes[idx + 1] : undefined
  const window = [prev, scene, next].filter(Boolean) as Scene[]

  return (
    <header className={`drag flex h-[52px] shrink-0 items-center justify-between pr-3 ${inset ? 'pl-[36px]' : 'pl-3'}`}>
      <div className="min-w-0">
        <div className="text-[11px] text-muted">
          {projectTitle}
          {scene ? ` / ${scene.ep} / ${scene.seq}` : ''}
        </div>
        <h1 className="truncate text-[17px] font-semibold leading-tight">
          {scene?.title ?? '시퀀스 없음'}
        </h1>
      </div>

      <div className="flex items-center gap-2">
        {scene && (
          <div className="no-drag flex items-center rounded-lg border border-line bg-panel p-1">
            <button disabled={!prev} onClick={() => prev && onSwitch(prev.seq)} className="rounded-md p-1 text-muted hover:text-ink disabled:opacity-30">
              <ChevronLeft size={16} />
            </button>
            {window.map((s) => (
              <button
                key={s.seq}
                onClick={() => onSwitch(s.seq)}
                className={`mx-0.5 rounded-md px-3 py-1 text-[12.5px] ${s.seq === scene.seq ? 'bg-accent text-white' : 'text-muted hover:text-ink'}`}
              >
                {s.seq}
              </button>
            ))}
            <button disabled={!next} onClick={() => next && onSwitch(next.seq)} className="rounded-md p-1 text-muted hover:text-ink disabled:opacity-30">
              <ChevronRight size={16} />
            </button>
          </div>
        )}
        {right}
      </div>
    </header>
  )
}
