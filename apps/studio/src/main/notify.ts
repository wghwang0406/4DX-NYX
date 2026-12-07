// 알림 센터 — 무엇이 됐고 안 됐는지 한 곳에. 앱 데이터 폴더에 최근 100개를 남기고,
// 창이 뒤에 있으면 macOS 알림도 띄운다. 누르면 그 화면(씬·컷)으로 간다.
import { app, Notification, type BrowserWindow } from 'electron'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { writeAtomic } from '@conti/core'
import type { CreditsView, NotifyItem } from '../shared/notify-ipc'

const MAX = 100

export class Notifier {
  private items: NotifyItem[] | null = null

  constructor(private getWindow: () => BrowserWindow | null) {}

  private path() {
    return join(app.getPath('userData'), 'notifications.json')
  }

  async list(): Promise<NotifyItem[]> {
    if (!this.items) {
      try {
        this.items = JSON.parse(await readFile(this.path(), 'utf8')) as NotifyItem[]
      } catch {
        this.items = []
      }
    }
    return this.items
  }

  async push(n: Omit<NotifyItem, 'id' | 'at'>): Promise<NotifyItem> {
    const item: NotifyItem = { ...n, id: randomUUID(), at: Date.now() }
    const list = await this.list()
    list.unshift(item)
    list.splice(MAX)
    await this.save()
    const win = this.getWindow()
    win?.webContents.send('notify:new', item)
    // 창을 보고 있지 않으면 OS 알림 — 누르면 창을 앞으로 + 그 화면으로
    if (win && !win.isFocused() && Notification.isSupported() && !process.env.CONTI_E2E_OUT) {
      const os = new Notification({ title: item.title, body: (item.lines ?? []).slice(0, 3).join('\n'), silent: item.level === 'info' })
      os.on('click', () => {
        win.show()
        win.focus()
        win.webContents.send('notify:open', item)
      })
      os.show()
    }
    return item
  }

  async markRead(ids?: string[]) {
    for (const n of await this.list()) if (!ids || ids.includes(n.id)) n.read = true
    await this.save()
  }

  async clear() {
    this.items = []
    await this.save()
  }

  private async save() {
    await writeAtomic(this.path(), JSON.stringify(this.items ?? [], null, 1))
  }
}

type Cli = {
  accountStatus(): Promise<{ credits: number; email?: string; plan?: string }>
  cost(model: string, params: Record<string, string | string[]>, prompt: string): Promise<{ credits: number }>
}

/**
 * Higgsfield 계정 크레딧 — `account status` (무료). 30초 안에 다시 물으면 지난 값.
 * 생성이 끝나면 다시 읽어 줄어든 잔액을 보여준다.
 */
export class CreditsService {
  private last: CreditsView | null = null
  private inflight: Promise<CreditsView> | null = null

  constructor(
    private getWindow: () => BrowserWindow | null,
    private makeCli: () => Cli,
  ) {}

  cli(): Cli {
    return this.makeCli()
  }

  async get(force = false): Promise<CreditsView> {
    if (!force && this.last && Date.now() - this.last.at < 30_000) return this.last
    if (this.inflight) return this.inflight
    this.inflight = (async () => {
      try {
        const r = await this.makeCli().accountStatus()
        this.last = { credits: r.credits, plan: r.plan, email: r.email, at: Date.now() }
      } catch (e) {
        this.last = { ...(this.last ?? {}), at: Date.now(), error: (e as Error).message.split('\n')[0] }
      }
      this.getWindow()?.webContents.send('credits:changed', this.last)
      return this.last!
    })().finally(() => {
      this.inflight = null
    })
    return this.inflight
  }

  /** 지난 값 (없으면 null) — 예상 크레딧 옆에 잔액으로 */
  peek(): CreditsView | null {
    return this.last
  }
}
