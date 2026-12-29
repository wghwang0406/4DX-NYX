import { contextBridge, ipcRenderer } from 'electron'
import { createConti } from '../shared/client'

// 설치형 앱 창 — 같은 window.conti 를 ipc 통로로 (팀 서버 웹은 renderer/src/web-bootstrap.ts 가 HTTP 통로로 만든다)
contextBridge.exposeInMainWorld(
  'conti',
  createConti({
    invoke: (channel, ...args) => ipcRenderer.invoke(channel, ...args),
    on: (channel, fn) => {
      const handler = (_e: unknown, v: unknown) => fn(v)
      ipcRenderer.on(channel, handler)
      return () => ipcRenderer.removeListener(channel, handler)
    },
    platform: process.platform,
    fileUrl: (rel) => `conti-file://project/${rel.split('/').map(encodeURIComponent).join('/')}`,
    mode: 'desktop',
  }),
)
