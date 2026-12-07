// 알림 · 크레딧 — 메인 ↔ 렌더러 계약

/** 무엇이 됐고 안 됐는지 — 생성 묶음, AI 작업, 영상 분석, 내보내기, 한·영 맞춤 실패 */
export interface NotifyItem {
  id: string
  at: number
  level: 'ok' | 'fail' | 'warn' | 'info'
  title: string
  /** 성공·실패 수, 실패한 컷과 이유 등 */
  lines?: string[]
  /** 누르면 갈 곳 */
  target?: { nav: string; seq?: string; shotNo?: string }
  /** 이 알림이 난 프로젝트 (다른 프로젝트 알림은 이동 없이 보기만) */
  root?: string
  read?: boolean
}

export interface NotifyApi {
  list(): Promise<NotifyItem[]>
  markRead(ids?: string[]): Promise<void>
  clear(): Promise<void>
}

/** Higgsfield 계정 크레딧 (account status — 크레딧 0) */
export interface CreditsView {
  credits?: number
  plan?: string
  email?: string
  at: number
  error?: string
}

export interface CreditsApi {
  get(force?: boolean): Promise<CreditsView>
}

/** 승인 카드의 예상 크레딧 (generate cost — 무료 드라이런, 모델·설정별로 한 번씩) */
export interface SpendEstimate {
  state: 'running' | 'done' | 'failed'
  credits?: number
  balance?: number
  items?: Array<{ model: string; count: number; each: number }>
  note?: string
  error?: string
}
