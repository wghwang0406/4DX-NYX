// 처리기 레지스트리 — main/ipc.ts 의 처리기를 채널 이름으로 모아 둔다.
// 설치형 창은 지금처럼 ipc 로, 팀 서버(웹)는 같은 처리기를 dispatch() 로 부른다 (HTTP RPC, P3).
// 누가 불렀는지(caller)는 AsyncLocalStorage 로 처리기 깊숙이(저장소 기록·생성 요청)까지 따라간다.
import { AsyncLocalStorage } from 'node:async_hooks'
import { ipcMain } from 'electron'

export type Role = 'admin' | 'worker' | 'reviewer'
export interface Caller {
  userId: string
  userName: string
  role: Role
  /** 이 PC 의 앱 창에서 부름 (경로·파일 대화상자·탐색기 같은 PC 기능을 쓸 수 있다) */
  local: boolean
  /** 팀 서버 브라우저: 로그인 세션과 그 세션이 연 프로젝트 폴더 (창은 창이 연 프로젝트) */
  session?: string
  projectRoot?: string | null
}

/** 혼자 쓰는 설치형 · 서버 PC 의 앱 창 — 관리자 권한, 로그인 없음 */
export const OWNER: Caller = { userId: 'owner', userName: '나', role: 'admin', local: true }

const als = new AsyncLocalStorage<Caller>()
/** 지금 처리 중인 요청을 부른 사람 (처리기 밖에서 부르면 OWNER) */
export const currentCaller = (): Caller => als.getStore() ?? OWNER
export const runAs = <T>(caller: Caller, fn: () => T): T => als.run(caller, fn)

/**
 * 이 PC 의 경로·창·외부 프로그램을 다루는 처리기 — 원격(웹)에서는 부를 수 없다.
 * 웹은 대신 업로드·다운로드를 쓴다 (P3).
 */
export const LOCAL_ONLY = new Set([
  'project:openDialog',
  'project:createDialog',
  'screenplay:importDialog',
  'video:pick',
  'video:import',
  'layout:reveal',
  'layout:openFolder',
  'app:openDownload',
  'app:exportDiagnostics',
  'auth:openUrl',
  // 공용 CLI 계정 로그인은 서버 PC 에서 관리자가 (로그인 콜백이 그 PC 로 돌아온다)
  'auth:login',
  'auth:pasteCode',
  'auth:cancel',
  'auth:logout',
  // 팀 서버 켜기·끄기는 서버 PC 의 앱 창에서만
  'team:start',
  'team:stop',
])

/** 관리자만 — 계정·공유 프로젝트·앱 설정 */
export const ADMIN_ONLY = new Set(['team:users', 'team:addUser', 'team:updateUser', 'team:removeUser', 'team:share', 'team:unshare', 'app:setSettings', 'project:forgetRecent'])

/** 검수자가 할 수 있는 것 — 보기 + 승인·확인 질문 답 + 알림 정리 + 프로젝트 고르기 */
const READ = /:(list|get|current|recent|history|status|version|settings|sources|templates|pending|availability|threads|tools|spendList|jobs|busy|promptPreview|videoPromptPreview|videoEstimate|render|open|suggest|me|projects|promptToKo)$/
const REVIEWER_WRITE = new Set(['sequence:setApproval', 'review:resolve', 'notify:markRead', 'notify:clear', 'project:openPath', 'project:close', 'credits:get'])

/** 이 사람이 이 기능을 쓸 수 있나 — 안 되면 이유 */
export function denied(caller: Caller, channel: string): string | null {
  if (!caller.local && LOCAL_ONLY.has(channel)) return '서버 PC 에서만 할 수 있습니다'
  if (ADMIN_ONLY.has(channel) && caller.role !== 'admin') return '관리자만 할 수 있습니다'
  if (caller.role === 'reviewer' && !READ.test(channel) && !REVIEWER_WRITE.has(channel)) return '검수자는 보기·승인·확인 질문 답만 할 수 있습니다'
  return null
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Handler = (event: unknown, ...args: any[]) => unknown
const registry = new Map<string, Handler>()

export class RpcError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

/** 처리기 등록 — ipcMain.handle 과 같은 모양. 창(ipc)에서 오면 OWNER 로 실행한다 */
export function handle(channel: string, fn: Handler) {
  if (registry.has(channel)) throw new Error(`처리기 중복: ${channel}`)
  registry.set(channel, fn)
  ipcMain.handle(channel, (e, ...args) => als.run(OWNER, () => fn(e, ...args)))
}

/** 원격(웹)·테스트에서 처리기를 부른다 — 권한 검사 후 caller 로 실행 */
export async function dispatch(caller: Caller, channel: string, args: unknown[]): Promise<unknown> {
  const fn = registry.get(channel)
  if (!fn) throw new RpcError(404, `없는 기능입니다: ${channel}`)
  const why = denied(caller, channel)
  if (why) throw new RpcError(403, `${why} (${channel})`)
  return als.run(caller, () => fn(undefined, ...args))
}

export const channels = (): string[] => [...registry.keys()].sort()
