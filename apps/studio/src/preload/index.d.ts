import type { Conti } from '../shared/client'

export {}

declare global {
  interface Window {
    /** 설치형(preload) · 팀 서버 웹(web-bootstrap) 둘 다 shared/client.ts 의 createConti 로 만든다 */
    conti: Conti
  }
}
