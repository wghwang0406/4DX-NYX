// 동시 작업 오류 — 저장소·생성 엔진·서버가 같은 종류로 던지고, 화면은 종류로 안내를 고른다.

/** 다른 사람(또는 AI)이 먼저 고쳤다 — current 는 지금 저장된 값 (화면이 다시 불러온다) */
export class ConflictError extends Error {
  readonly code = 'conflict' as const
  constructor(
    message: string,
    readonly current?: unknown,
  ) {
    super(message)
  }
}

/** 승인(잠김)된 컷·에셋이라 바꿀 수 없다 */
export class LockedError extends Error {
  readonly code = 'locked' as const
}

/** 같은 대상을 누군가 이미 만드는 중 — by 는 그 요청자 이름 */
export class DuplicateJobError extends Error {
  readonly code = 'duplicate' as const
  constructor(
    message: string,
    readonly by?: string,
  ) {
    super(message)
  }
}
