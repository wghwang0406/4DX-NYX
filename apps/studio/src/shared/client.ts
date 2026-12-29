import type { Api, StoreChange } from '../shared/ipc'
import type { AgentApi, AgentUiEvent } from '../shared/agent-ipc'
import type { AuthApi, AuthEvent } from '../shared/auth-ipc'
import type { LayoutApi } from '../shared/layout-ipc'
import type { VideoApi, VideoProgress } from '../shared/video-ipc'
import type { AppApi, UpdateInfo } from '../shared/app-ipc'
import type { CreditsApi, CreditsView, NotifyApi, NotifyItem } from '../shared/notify-ipc'
import type { TeamApi } from '../shared/team-ipc'

/**
 * window.conti 를 만든다 — 같은 모양을 두 통로가 쓴다: 설치형(Electron preload → ipc) / 팀 서버 웹(브라우저 → HTTP RPC + SSE).
 * 채널 이름 = main 의 처리기 이름 (main/ipc.ts). 화면 코드는 통로를 모른다.
 */
export interface Transport {
  invoke(channel: string, ...args: unknown[]): Promise<any> // eslint-disable-line @typescript-eslint/no-explicit-any
  on(channel: string, fn: (payload: any) => void): () => void // eslint-disable-line @typescript-eslint/no-explicit-any
  platform: string
  fileUrl(rel: string): string
  mode: 'desktop' | 'web'
}

export function createConti(t: Transport) {
const on = <T,>(channel: string) => (fn: (v: T) => void) => t.on(channel, fn)

const api: Api = {
  project: {
    openDialog: () => t.invoke('project:openDialog'),
    createDialog: (init) => t.invoke('project:createDialog', init),
    openPath: (root) => t.invoke('project:openPath', root),
    current: () => t.invoke('project:current'),
    recent: () => t.invoke('project:recent'),
    close: () => t.invoke('project:close'),
    busy: () => t.invoke('project:busy'),
    forgetRecent: (root) => t.invoke('project:forgetRecent', root),
    setDefaults: (patch) => t.invoke('project:setDefaults', patch),
    setLook: (patch) => t.invoke('project:setLook', patch),
  },
  sequence: {
    list: () => t.invoke('sequence:list'),
    get: (seq) => t.invoke('sequence:get', seq),
    updateShot: (seq, shotId, patch) => t.invoke('sequence:updateShot', seq, shotId, patch),
    setCurrentVersion: (seq, shotId, versionId, stage) => t.invoke('sequence:setCurrentVersion', seq, shotId, versionId, stage),
    setApproval: (seq, shotIds, stage, approved) => t.invoke('sequence:setApproval', seq, shotIds, stage, approved),
    promoteLook: (seq, shotNos, force) => t.invoke('sequence:promoteLook', seq, shotNos, force),
    setToVideo: (seq, shotIds, on) => t.invoke('sequence:setToVideo', seq, shotIds, on),
    group: (seq, shotIds, opts) => t.invoke('sequence:group', seq, shotIds, opts),
    setVideoPlan: (seq, shotId, patch) => t.invoke('sequence:setVideoPlan', seq, shotId, patch),
    editShot: (seq, shotId, patch) => t.invoke('sequence:editShot', seq, shotId, patch),
    promptPreview: (seq, shotNo) => t.invoke('sequence:promptPreview', seq, shotNo),
    promptToKo: (en) => t.invoke('sequence:promptToKo', en),
    videoEstimate: (seq) => t.invoke('sequence:videoEstimate', seq),
    videoSlots: (seq, anchorNo) => t.invoke('sequence:videoSlots', seq, anchorNo),
    videoSlotEdit: (seq, anchorNo, section, lang, text) => t.invoke('sequence:videoSlotEdit', seq, anchorNo, section, lang, text),
    videoPromptPreview: (seq, anchorNo) => t.invoke('sequence:videoPromptPreview', seq, anchorNo),
    updateGroup: (seq, groupId, patch) => t.invoke('sequence:updateGroup', seq, groupId, patch),
    ungroup: (seq, groupId) => t.invoke('sequence:ungroup', seq, groupId),
    setAnnotations: (seq, shotId, panelIndex, annotations) => t.invoke('sequence:setAnnotations', seq, shotId, panelIndex, annotations),
  },
  screenplay: {
    importDialog: () => t.invoke('screenplay:importDialog'),
    importUpload: (rel) => t.invoke('screenplay:importUpload', rel),
    commit: (sourceId, picks) => t.invoke('screenplay:commit', sourceId, picks),
    sources: () => t.invoke('screenplay:sources'),
    open: (rel) => t.invoke('screenplay:open', rel),
  },
  assets: {
    list: (ep) => t.invoke('assets:list', ep),
    update: (ep, id, patch) => t.invoke('assets:update', ep, id, patch),
    koToEn: (ep, id, items) => t.invoke('assets:koToEn', ep, id, items),
    reconcileKo: (ep, ids, force) => t.invoke('assets:reconcileKo', ep, ids, force),
    history: (ep, id) => t.invoke('assets:history', ep, id),
    editImage: (ep, id, view, versionId, textKo) => t.invoke('assets:editImage', ep, id, view, versionId, textKo),
    restore: (ep, id, entryId) => t.invoke('assets:restore', ep, id, entryId),
    restoreImage: (ep, id, view, versionId) => t.invoke('assets:restoreImage', ep, id, view, versionId),
    link: (ep, id, seq) => t.invoke('assets:link', ep, id, seq),
    unlink: (ep, id, seq) => t.invoke('assets:unlink', ep, id, seq),
    copy: (ep, id, seq, init) => t.invoke('assets:copy', ep, id, seq, init),
  },
  review: {
    list: () => t.invoke('review:list'),
    resolve: (id, choice) => t.invoke('review:resolve', id, choice),
  },
  md: {
    pending: () => t.invoke('md:pending'),
    accept: (rel) => t.invoke('md:accept', rel),
    discard: (rel) => t.invoke('md:discard', rel),
  },
  diag: {
    tools: () => t.invoke('diag:tools'),
  },
}

const agent: AgentApi = {
  availability: () => t.invoke('agent:availability'),
  threads: () => t.invoke('agent:threads'),
  history: (id) => t.invoke('agent:history', id),
  open: (opts) => t.invoke('agent:open', opts),
  send: (id, text, ctx) => t.invoke('agent:send', id, text, ctx),
  interrupt: (id) => t.invoke('agent:interrupt', id),
  close: (id) => t.invoke('agent:close', id),
  spendList: () => t.invoke('agent:spendList'),
  spendDecide: (id, d, n, engine, model) => t.invoke('agent:spendDecide', id, d, n, engine, model),
  spendPreview: (id, n, engine, model) => t.invoke('agent:spendPreview', id, n, engine, model),
  reanalyze: (id) => t.invoke('agent:reanalyze', id),
  requestSpend: (kind, args) => t.invoke('agent:requestSpend', kind, args),
  jobs: (requestId) => t.invoke('agent:jobs', requestId),
  jobResubmit: (id) => t.invoke('agent:jobResubmit', id),
  jobCancel: (id) => t.invoke('agent:jobCancel', id),
  spendCancel: (id) => t.invoke('agent:spendCancel', id),
  runTask: (task, seq) => t.invoke('agent:runTask', task, seq),
}

const layout: LayoutApi = {
  templates: () => t.invoke('layout:templates'),
  render: (seq, opts) => t.invoke('layout:render', seq, opts),
  export: (seq, kind, opts) => t.invoke('layout:export', seq, kind, opts),
  history: (seq) => t.invoke('layout:history', seq),
  reveal: (rel) => t.invoke('layout:reveal', rel),
  setTemplate: (id) => t.invoke('layout:setTemplate', id),
  duplicate: (id, name) => t.invoke('layout:duplicate', id, name),
  openFolder: (id) => t.invoke('layout:openFolder', id),
}

const video: VideoApi = {
  pick: (kind) => t.invoke('video:pick', kind),
  suggest: () => t.invoke('video:suggest'),
  import: (o) => t.invoke('video:import', o),
}

const appApi: AppApi = {
  version: () => t.invoke('app:version'),
  settings: () => t.invoke('app:settings'),
  setSettings: (patch) => t.invoke('app:setSettings', patch),
  checkUpdate: () => t.invoke('app:checkUpdate'),
  openDownload: (url) => t.invoke('app:openDownload', url),
  exportDiagnostics: () => t.invoke('app:exportDiagnostics'),
}

const notify: NotifyApi = {
  list: () => t.invoke('notify:list'),
  markRead: (ids) => t.invoke('notify:markRead', ids),
  clear: () => t.invoke('notify:clear'),
}

const credits: CreditsApi = {
  get: (force) => t.invoke('credits:get', force),
}

const team: TeamApi = {
  status: () => t.invoke('team:status'),
  start: (o) => t.invoke('team:start', o),
  stop: () => t.invoke('team:stop'),
  me: () => t.invoke('team:me'),
  users: () => t.invoke('team:users'),
  addUser: (u) => t.invoke('team:addUser', u),
  updateUser: (id, patch) => t.invoke('team:updateUser', id, patch),
  removeUser: (id) => t.invoke('team:removeUser', id),
  projects: () => t.invoke('team:projects'),
  share: (root) => t.invoke('team:share', root),
  unshare: (root) => t.invoke('team:unshare', root),
}

const auth: AuthApi = {
  status: () => t.invoke('auth:status'),
  login: (tool, opts) => t.invoke('auth:login', tool, opts),
  pasteCode: (tool, code) => t.invoke('auth:pasteCode', tool, code),
  cancel: (tool) => t.invoke('auth:cancel', tool),
  logout: (tool) => t.invoke('auth:logout', tool),
  openUrl: (url) => t.invoke('auth:openUrl', url),
}

return {
  platform: t.platform,
  /** 프로젝트 상대경로 → 이 화면이 읽을 수 있는 URL (Electron = conti-file 프로토콜, 웹 = 서버 /files) */
  fileUrl: t.fileUrl,
  /** web = 브라우저(팀 서버), desktop = 설치형 앱 창 */
  mode: t.mode,
  version: '0.0.1',
  api,
  agent,
  auth,
  layout,
  video,
  app: appApi,
  notify,
  credits,
  team,
  onNotify: on<NotifyItem>('notify:new'),
  onNotifyOpen: on<NotifyItem>('notify:open'),
  onCredits: on<CreditsView>('credits:changed'),
  onMenu(fn: (action: 'new-project' | 'settings') => void) {
    const a = t.on('menu:new-project', () => fn('new-project'))
    const b = t.on('menu:settings', () => fn('settings'))
    return () => {
      a()
      b()
    }
  },
  onUpdate: on<UpdateInfo>('app:update'),
  onVideoProgress: on<VideoProgress>('video:progress'),
  onLayoutChange: on<{ file: string }>('layout:changed'),
  onAuthEvent: on<AuthEvent>('auth:event'),
  onAgentEvent: on<AgentUiEvent>('agent:event'),
  onStoreChange: on<StoreChange>('store:change'),
}
}

export type Conti = ReturnType<typeof createConti>
