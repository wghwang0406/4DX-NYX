import { Children, useRef, useState, type ReactNode } from 'react'

const read = (key: string, fallback: number) => {
  try {
    const v = Number(localStorage.getItem(key))
    return v > 0 && v < 1 ? v : fallback
  } catch {
    return fallback
  }
}

/**
 * 좌우 두 칸 사이 경계를 끌어서 넓이를 바꾼다 (더블클릭 = 처음 비율). 비율은 이 PC 에 기억한다.
 * 아이가 하나뿐이면(왼쪽이 없을 때) 그 하나를 꽉 채운다.
 */
export default function SplitPane({ storageKey, initial = 0.6, min = 0.25, max = 0.8, children }: { storageKey: string; initial?: number; min?: number; max?: number; children: ReactNode }) {
  const parts = Children.toArray(children)
  const box = useRef<HTMLDivElement>(null)
  const [ratio, setRatioState] = useState(() => read(storageKey, initial))
  const latest = useRef(ratio)
  const setRatio = (r: number) => {
    latest.current = r
    setRatioState(r)
  }
  const [drag, setDrag] = useState(false)
  const save = (r: number) => {
    try {
      localStorage.setItem(storageKey, String(r))
    } catch {
      /* 저장 못 해도 화면은 그대로 */
    }
  }
  if (parts.length < 2) return <div className="flex min-h-0 min-w-0 flex-1 flex-col">{parts[0]}</div>
  const move = (clientX: number) => {
    const b = box.current?.getBoundingClientRect()
    if (!b?.width) return
    setRatio(Math.min(max, Math.max(min, (clientX - b.left) / b.width)))
  }
  return (
    <div ref={box} className={`flex min-h-0 min-w-0 flex-1 ${drag ? 'cursor-col-resize select-none' : ''}`} data-testid="split-pane">
      <div className="flex min-h-0 min-w-0 flex-col" style={{ width: `${ratio * 100}%` }}>
        {parts[0]}
      </div>
      <div
        data-testid="split-handle"
        role="separator"
        aria-orientation="vertical"
        title="끌어서 넓이 조절 · 더블클릭 = 처음대로"
        onPointerDown={(e) => {
          e.preventDefault()
          setDrag(true)
          // 창 전체에서 따라간다 — 손잡이 밖으로 빨리 움직여도 놓치지 않게
          const onMove = (ev: PointerEvent) => move(ev.clientX)
          const onUp = () => {
            window.removeEventListener('pointermove', onMove)
            window.removeEventListener('pointerup', onUp)
            setDrag(false)
            save(latest.current)
          }
          window.addEventListener('pointermove', onMove)
          window.addEventListener('pointerup', onUp)
        }}
        onDoubleClick={() => {
          setRatio(initial)
          save(initial)
        }}
        className="group flex w-3 shrink-0 cursor-col-resize items-center justify-center"
      >
        <div className={`h-12 w-1 rounded-full ${drag ? 'bg-accent' : 'bg-line group-hover:bg-accent/70'}`} />
      </div>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">{parts[1]}</div>
    </div>
  )
}
