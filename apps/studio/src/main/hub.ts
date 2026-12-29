// 이벤트 허브 — main 이 화면으로 보내는 푸시(store:change, agent:event, notify:new …)를 받을 곳에 나눠 준다.
// 받을 곳 = 이 PC 의 앱 창 + 팀 서버에 접속한 브라우저(SSE). 프로젝트 이벤트는 그 프로젝트를 보고 있는 곳에만.
import type { ServerResponse } from 'node:http'
import type { BrowserWindow } from 'electron'

interface Client {
  id: string
  res: ServerResponse
  userId: string
  /** 이 브라우저가 지금 보고 있는 프로젝트 폴더 */
  root: () => string | null
}

export class Hub {
  private clients = new Map<string, Client>()

  constructor(
    private getWindow: () => BrowserWindow | null,
    /** 앱 창이 지금 연 프로젝트 */
    private windowRoot: () => string | null,
  ) {}

  /** SSE 연결 하나 — 끊기면 알아서 빠진다. 15초마다 주석 줄로 연결을 살린다 */
  addClient(c: Client) {
    c.res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive' })
    c.res.write(': nyx\n\n')
    this.clients.set(c.id, c)
    const ping = setInterval(() => c.res.write(': ping\n\n'), 15_000)
    ping.unref()
    c.res.on('close', () => {
      clearInterval(ping)
      this.clients.delete(c.id)
    })
  }

  private send(c: Client, channel: string, payload: unknown) {
    try {
      c.res.write(`data: ${JSON.stringify({ ch: channel, p: payload })}\n\n`)
    } catch {
      this.clients.delete(c.id)
    }
  }

  /** 앱 전체 — 알림·크레딧·도구 상태 (창 + 모든 브라우저) */
  pushAll(channel: string, payload: unknown) {
    this.getWindow()?.webContents.send(channel, payload)
    for (const c of this.clients.values()) this.send(c, channel, payload)
  }

  /** 이 프로젝트를 보고 있는 곳에만 (창은 같은 프로젝트를 열었을 때만) */
  pushProject(root: string, channel: string, payload: unknown) {
    if (this.windowRoot() === root) this.getWindow()?.webContents.send(channel, payload)
    for (const c of this.clients.values()) if (c.root() === root) this.send(c, channel, payload)
  }

  /** 한 사용자의 브라우저에만 */
  pushUser(userId: string, channel: string, payload: unknown) {
    for (const c of this.clients.values()) if (c.userId === userId) this.send(c, channel, payload)
  }

  clientCount(): number {
    return this.clients.size
  }

  /**
   * 기존 서비스(알림·생성 호스트·레이아웃·영상)는 "창"에 webContents.send 로 보낸다 — 그 모양 그대로 허브로 흘려 보내는 가짜 창.
   * root 를 주면 그 프로젝트 이벤트, 없으면 앱 전체. 창 기능(포커스 등)은 진짜 창이 있으면 그대로 넘긴다.
   */
  fanout(root?: () => string | null): () => BrowserWindow | null {
    return () => {
      const w = this.getWindow()
      const target = root
      const proxy = {
        isFocused: () => (w ? w.isFocused() : true),
        isDestroyed: () => false,
        show: () => w?.show(),
        focus: () => w?.focus(),
        webContents: {
          send: (channel: string, payload: unknown) => {
            const r = target?.()
            if (target && r) this.pushProject(r, channel, payload)
            else this.pushAll(channel, payload)
          },
          isDestroyed: () => false,
        },
      }
      return proxy as unknown as BrowserWindow
    }
  }
}
