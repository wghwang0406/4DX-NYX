import { useEffect, useState } from 'react'
import { useProject } from '../state/project'

/**
 * 이미지 엔진 — Higgsfield(크레딧) / GPT(로그인한 Codex·ChatGPT 의 이미지, Higgsfield 크레딧 안 씀).
 * 프로젝트 기본값을 바꾼다. 승인 카드에서도 요청마다 바꿀 수 있다.
 */
export default function EngineSwitch({ compact }: { compact?: boolean }) {
  const { project, refresh } = useProject()
  const [codexReady, setCodexReady] = useState<boolean | null>(null)
  useEffect(() => {
    void window.conti.auth
      ?.status()
      .then((list) => setCodexReady(!!list.find((a) => a.tool === 'codex')?.loggedIn))
      .catch(() => setCodexReady(null))
  }, [])
  if (!project) return null
  const cur = project.defaults.imageEngine ?? 'higgsfield'
  const set = (imageEngine: 'higgsfield' | 'codex') => void window.conti.api.project.setDefaults({ imageEngine }).then(() => refresh())
  const btn = (on: boolean) => `rounded px-2 py-0.5 ${on ? 'bg-accent text-white' : 'text-muted hover:text-ink'} disabled:opacity-40`
  return (
    <div data-testid="engine-default" className={`flex items-center gap-1 rounded-md border border-line p-0.5 ${compact ? 'text-[11px]' : 'text-[12px]'}`} title="이미지를 무엇으로 만들지 (프로젝트 기본값 — 승인 카드에서 요청마다 바꿀 수도 있음)">
      {!compact && <span className="px-1 text-muted">엔진</span>}
      <button data-engine-default="higgsfield" onClick={() => set('higgsfield')} className={btn(cur === 'higgsfield')} title="Higgsfield 모델 — 크레딧을 씁니다">
        Higgsfield
      </button>
      <button
        data-engine-default="codex"
        disabled={codexReady === false && cur !== 'codex'}
        onClick={() => set('codex')}
        className={btn(cur === 'codex')}
        title={codexReady === false ? '설정 › 계정에서 Codex(ChatGPT) 에 로그인하면 쓸 수 있습니다' : '로그인한 Codex(ChatGPT)의 GPT 이미지 — Higgsfield 크레딧을 쓰지 않습니다'}
      >
        GPT
      </button>
    </div>
  )
}
