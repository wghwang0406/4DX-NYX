// 팀 서버 — 계정·공유 프로젝트·켜기/끄기 (main/ipc.ts team:*, main/server.ts)
export type TeamRole = 'admin' | 'worker' | 'reviewer'
export const ROLE_LABEL: Record<TeamRole, string> = { admin: '관리자', worker: '작업자', reviewer: '검수자' }

export interface TeamUser {
  id: string
  name: string
  role: TeamRole
  active: boolean
  createdAt: number
}
export interface SharedProject {
  root: string
  title: string
  code: string
  addedAt: number
}
export interface TeamStatus {
  running: boolean
  port: number | null
  urls: string[]
  clients: number
  users: number
  shared: SharedProject[]
  windowRoot: string | null
  open: Array<{ root: string; title: string; users: number }>
}
export interface TeamMe {
  id: string
  name: string
  role: TeamRole
  /** 서버 PC 의 앱 창 */
  local: boolean
}

export interface TeamApi {
  status(): Promise<TeamStatus>
  /** 서버 PC 에서만. 처음이면 admin 계정을 함께 만든다 */
  start(o?: { port?: number; admin?: { name: string; password: string } }): Promise<{ port: number; urls: string[] }>
  stop(): Promise<void>
  me(): Promise<TeamMe>
  users(): Promise<TeamUser[]>
  addUser(u: { name: string; password: string; role: TeamRole }): Promise<TeamUser>
  updateUser(id: string, patch: { role?: TeamRole; active?: boolean; password?: string }): Promise<TeamUser>
  removeUser(id: string): Promise<void>
  projects(): Promise<SharedProject[]>
  /** 이 창의 프로젝트(또는 root)를 팀에 공유 */
  share(root?: string): Promise<SharedProject[]>
  unshare(root: string): Promise<SharedProject[]>
}
