// 팀 서버 계정 — 관리자가 만든 사용자(이름+비밀번호, 역할), 로그인 세션, 팀에 공유한 프로젝트.
// 저장: userData/nyx.db (node:sqlite). 비밀번호는 scrypt 해시만 둔다.
import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import type { Role } from './rpc'

export interface TeamUser {
  id: string
  name: string
  role: Role
  active: boolean
  createdAt: number
}

export interface Session {
  token: string
  userId: string
  /** 이 브라우저가 연 프로젝트 폴더 (없으면 프로젝트 고르기 화면) */
  root: string | null
}

export interface SharedProject {
  root: string
  title: string
  code: string
  addedAt: number
}

const SESSION_DAYS = 14

function hash(password: string, salt: string): string {
  return scryptSync(password, salt, 32).toString('hex')
}

export class TeamDb {
  private db: DatabaseSync

  constructor(file: string) {
    this.db = new DatabaseSync(file)
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, salt TEXT NOT NULL, pw TEXT NOT NULL, role TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id TEXT NOT NULL, root TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS projects (root TEXT PRIMARY KEY, title TEXT NOT NULL, code TEXT NOT NULL, added_at INTEGER NOT NULL);
    `)
  }

  close() {
    this.db.close()
  }

  // ── 사용자 ───────────────────────────────────────────────────────────────
  users(): TeamUser[] {
    return (this.db.prepare('SELECT id, name, role, active, created_at FROM users ORDER BY created_at').all() as Array<Record<string, unknown>>).map((r) => ({
      id: String(r.id),
      name: String(r.name),
      role: r.role as Role,
      active: !!r.active,
      createdAt: Number(r.created_at),
    }))
  }

  user(id: string): TeamUser | undefined {
    return this.users().find((u) => u.id === id)
  }

  addUser(name: string, password: string, role: Role): TeamUser {
    const n = name.trim()
    if (!n) throw new Error('이름을 쓰세요')
    if (password.length < 4) throw new Error('비밀번호는 4자 이상')
    if (!['admin', 'worker', 'reviewer'].includes(role)) throw new Error('역할은 관리자·작업자·검수자 중 하나')
    if (this.users().some((u) => u.name === n)) throw new Error(`이미 있는 이름입니다: ${n}`)
    const salt = randomBytes(16).toString('hex')
    const id = randomUUID()
    this.db.prepare('INSERT INTO users (id, name, salt, pw, role, active, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)').run(id, n, salt, hash(password, salt), role, Date.now())
    return this.user(id)!
  }

  updateUser(id: string, patch: { role?: Role; active?: boolean; password?: string }) {
    const u = this.user(id)
    if (!u) throw new Error('사용자가 없습니다')
    if (patch.role) this.db.prepare('UPDATE users SET role = ? WHERE id = ?').run(patch.role, id)
    if (patch.active != null) {
      this.db.prepare('UPDATE users SET active = ? WHERE id = ?').run(patch.active ? 1 : 0, id)
      if (!patch.active) this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id)
    }
    if (patch.password != null) {
      if (patch.password.length < 4) throw new Error('비밀번호는 4자 이상')
      const salt = randomBytes(16).toString('hex')
      this.db.prepare('UPDATE users SET salt = ?, pw = ? WHERE id = ?').run(salt, hash(patch.password, salt), id)
      this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id)
    }
    return this.user(id)!
  }

  removeUser(id: string) {
    this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id)
    this.db.prepare('DELETE FROM users WHERE id = ?').run(id)
  }

  // ── 로그인 ───────────────────────────────────────────────────────────────
  login(name: string, password: string): { token: string; user: TeamUser } | null {
    const row = this.db.prepare('SELECT id, salt, pw, active FROM users WHERE name = ?').get(name.trim()) as Record<string, unknown> | undefined
    if (!row || !row.active) return null
    const a = Buffer.from(hash(password, String(row.salt)), 'hex')
    const b = Buffer.from(String(row.pw), 'hex')
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null
    const token = randomBytes(24).toString('base64url')
    const now = Date.now()
    this.db.prepare('INSERT INTO sessions (token, user_id, root, created_at, expires_at) VALUES (?, ?, NULL, ?, ?)').run(token, String(row.id), now, now + SESSION_DAYS * 86_400_000)
    return { token, user: this.user(String(row.id))! }
  }

  session(token: string | undefined): (Session & { user: TeamUser }) | null {
    if (!token) return null
    const row = this.db.prepare('SELECT token, user_id, root, expires_at FROM sessions WHERE token = ?').get(token) as Record<string, unknown> | undefined
    if (!row || Number(row.expires_at) < Date.now()) return null
    const user = this.user(String(row.user_id))
    if (!user?.active) return null
    return { token: String(row.token), userId: user.id, root: row.root ? String(row.root) : null, user }
  }

  setSessionRoot(token: string, root: string | null) {
    this.db.prepare('UPDATE sessions SET root = ? WHERE token = ?').run(root, token)
  }

  logout(token: string) {
    this.db.prepare('DELETE FROM sessions WHERE token = ?').run(token)
  }

  // ── 공유 프로젝트 ────────────────────────────────────────────────────────
  projects(): SharedProject[] {
    return (this.db.prepare('SELECT root, title, code, added_at FROM projects ORDER BY added_at').all() as Array<Record<string, unknown>>).map((r) => ({
      root: String(r.root),
      title: String(r.title),
      code: String(r.code),
      addedAt: Number(r.added_at),
    }))
  }

  share(p: { root: string; title: string; code: string }) {
    this.db.prepare('INSERT INTO projects (root, title, code, added_at) VALUES (?, ?, ?, ?) ON CONFLICT(root) DO UPDATE SET title = excluded.title, code = excluded.code').run(p.root, p.title, p.code, Date.now())
  }

  unshare(root: string) {
    this.db.prepare('DELETE FROM projects WHERE root = ?').run(root)
    this.db.prepare('UPDATE sessions SET root = NULL WHERE root = ?').run(root)
  }

  isShared(root: string): boolean {
    return this.projects().some((p) => p.root === root)
  }
}
