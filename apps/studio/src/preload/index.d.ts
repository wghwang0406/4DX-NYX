import type { Api, StoreChange } from '../shared/ipc'
import type { AgentApi, AgentUiEvent } from '../shared/agent-ipc'
import type { AuthApi, AuthEvent } from '../shared/auth-ipc'
import type { LayoutApi } from '../shared/layout-ipc'
import type { VideoApi, VideoProgress } from '../shared/video-ipc'
import type { AppApi, UpdateInfo } from '../shared/app-ipc'
import type { CreditsApi, CreditsView, NotifyApi, NotifyItem } from '../shared/notify-ipc'

export {}

declare global {
  interface Window {
    conti: {
      platform: NodeJS.Platform
      version: string
      api: Api
      agent: AgentApi
      auth: AuthApi
      layout: LayoutApi
      video: VideoApi
      app: AppApi
      notify: NotifyApi
      credits: CreditsApi
      onNotify(fn: (n: NotifyItem) => void): () => void
      /** OS 알림을 눌렀을 때 — 그 화면으로 */
      onNotifyOpen(fn: (n: NotifyItem) => void): () => void
      onCredits(fn: (c: CreditsView) => void): () => void
      onUpdate(fn: (u: UpdateInfo) => void): () => void
      onMenu(fn: (action: 'new-project' | 'settings') => void): () => void
      onVideoProgress(fn: (p: VideoProgress) => void): () => void
      onLayoutChange(fn: (e: { file: string }) => void): () => void
      onAuthEvent(fn: (e: AuthEvent) => void): () => void
      onStoreChange(fn: (c: StoreChange) => void): () => void
      onAgentEvent(fn: (e: AgentUiEvent) => void): () => void
    }
  }
}
