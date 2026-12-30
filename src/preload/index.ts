import { contextBridge, ipcRenderer } from 'electron'
import type { ClipItem, HistoryView } from '../shared/clipboard-store'
import type { AppSettings } from '../shared/settings'
import type { PasteResult } from '../main/paste'
import type { WithResolvedLanguage } from '../shared/i18n'

/** main 이 로케일까지 반영해 이미 현지화한 문자열. */
export interface AppInfo {
  version: string
  mode: string
  title: string
}
export type ClientSettings = WithResolvedLanguage<AppSettings>

// 보안: contextIsolation on 전제. 렌더러에 최소 API 표면만 노출.
const api = {
  /** 실행 중인 앱 버전·실행 형태·창 제목(모두 현재 언어로 현지화됨) */
  getAppInfo: (): Promise<AppInfo> => ipcRenderer.invoke('app:get-info'),
  /** 시작 중에 생긴 알릴 일(현재 언어). 없으면 null, 한 번 가져가면 비워진다. */
  takeStartupNotice: (): Promise<string | null> => ipcRenderer.invoke('app:take-startup-notice'),
  /** 원문 검색 결과와 카드 미리보기. 원문은 필요한 항목만 따로 조회한다. */
  getHistory: (query: string): Promise<HistoryView> => ipcRenderer.invoke('history:get', query),
  getItem: (id: string): Promise<ClipItem | undefined> => ipcRenderer.invoke('item:get', id),
  /** ✕/명시적 닫기 — 창 숨김 (D5 갱신: 창 유지 동작) */
  hideWindow: (): void => ipcRenderer.send('window:hide'),
  /** 설정의 명시적 "앱 종료" — 종료 전 main의 히스토리 flush를 거친다. */
  quitApp: (): void => ipcRenderer.send('app:quit'),
  /** 헤더 📌 — 항상 위(alwaysOnTop) 토글. 새 상태 반환 */
  toggleAlwaysOnTop: (): Promise<boolean> => ipcRenderer.invoke('window:toggle-aot'),
  /** 클릭=복사: 항목을 OS 클립보드에 쓰기(창 유지) */
  copy: (id: string): Promise<boolean> => ipcRenderer.invoke('clip:copy', id),
  /** Enter/더블클릭=붙여넣기: 클립보드에 쓴 뒤 직전 앱에 Ctrl+V. 대상 창이 없으면 복사만 하고 'copied' */
  paste: (id: string): Promise<PasteResult> => ipcRenderer.invoke('clip:paste', id),
  /** 항목 핀 토글(카드 📌/우클릭/상세) — D7/D13 */
  pinItem: (id: string, pinned: boolean): Promise<boolean> =>
    ipcRenderer.invoke('item:pin', { id, pinned }),
  /** 텍스트 항목 내용 수정(상세 모달) */
  editItem: (id: string, content: string): Promise<boolean> =>
    ipcRenderer.invoke('item:edit', { id, content }),
  /** 항목 삭제 — D13/D15 */
  deleteItem: (id: string): Promise<boolean> => ipcRenderer.invoke('clip:delete', id),
  /** 모두 지우기(핀 제외) — D15 */
  clearUnpinned: (): Promise<boolean> => ipcRenderer.invoke('clip:clear'),
  /** 중복 기록 일괄 제거 — 핀은 보존하고 비핀 중 최신 1개만 남긴다. */
  removeDuplicates: (): Promise<number> => ipcRenderer.invoke('clip:deduplicate'),
  /** 메모리 리셋(핀 포함 전체) — D15/D17 */
  resetMemory: (): Promise<boolean> => ipcRenderer.invoke('clip:reset'),
  /** 설정 조회 — D17 */
  getSettings: (): Promise<ClientSettings> => ipcRenderer.invoke('settings:get'),
  /** 설정 변경(부분 갱신). 갱신된 전체 설정 반환 — D17 */
  setSettings: (patch: Partial<AppSettings>): Promise<ClientSettings> =>
    ipcRenderer.invoke('settings:set', patch),
  /** 유지 개수를 이 값으로 바꾸면 지워질 비핀 기록 수 */
  countEvicted: (keepCount: number): Promise<number> =>
    ipcRenderer.invoke('history:count-evicted', keepCount),
  /** 새 전역 단축키 등록을 시도한다. 실패하면 기존 단축키·설정이 그대로 반환된다. */
  setHotkey: (hotkey: string): Promise<{ ok: boolean; settings: ClientSettings }> =>
    ipcRenderer.invoke('hotkey:set', hotkey),
  /** 새 항목 적재 등 히스토리 변경 알림 구독 */
  onHistoryChanged: (cb: () => void): void => {
    ipcRenderer.on('history:changed', () => cb())
  },
  /** 앱 창이 OS 포커스를 얻었을 때의 알림. 검색 입력 포커스 정책은 renderer가 결정한다. */
  onWindowFocused: (cb: () => void): void => {
    ipcRenderer.on('window:focused', () => cb())
  },
  /** 기록이나 설정을 파일에 저장하지 못했을 때의 알림 */
  onSaveFailed: (cb: () => void): void => {
    ipcRenderer.on('storage:save-failed', () => cb())
  },
  /** 설정 변경 알림 구독(다른 경로로 변경 시 동기화) */
  onSettingsChanged: (cb: (s: ClientSettings) => void): void => {
    ipcRenderer.on('settings:changed', (_e, s: ClientSettings) => cb(s))
  }
}

export type CopyManagerApi = typeof api

contextBridge.exposeInMainWorld('copyManager', api)
