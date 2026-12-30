import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ClipboardWatcherCallbacks } from '../src/main/clipboard-watcher'
import type { ClipItem, ClipboardReader } from '../src/shared/clipboard-store'

const mocks = vi.hoisted(() => ({
  watchers: [] as ClipboardWatcherCallbacks[],
  capture: vi.fn((_reader: ClipboardReader, ..._args: unknown[]) => null),
  items: [] as ClipItem[],
  save: vi.fn((): Promise<void> => Promise.resolve()),
  promote: vi.fn((_id: string): ClipItem | undefined => undefined),
  writeText: vi.fn(),
  restoreFocus: vi.fn((): Promise<boolean> => Promise.resolve(true)),
  sendCtrlV: vi.fn(),
  handlers: new Map<string, (event: unknown, id: string) => unknown>(),
  stop: vi.fn(),
  events: new Map<string, () => void>()
}))

vi.mock('electron', () => ({
  app: {
    requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(),
    on: (event: string, callback: () => void) => mocks.events.set(event, callback),
    getPath: () => 'unused-test-profile',
    getLocale: () => 'ko',
    getVersion: () => 'test',
    isPackaged: false
  },
  clipboard: { writeText: mocks.writeText },
  ipcMain: { handle: (name: string, handler: (event: unknown, id: string) => unknown) => mocks.handlers.set(name, handler), on: vi.fn() }
}))

vi.mock('../src/main/window', () => ({
  createWindow: () => ({ setTitle: vi.fn(), loadFile: vi.fn(), on: vi.fn(), once: vi.fn() }),
  getWindow: () => null,
  setKeepOpen: vi.fn(),
  setAlwaysOnTop: vi.fn(),
  setUiScale: vi.fn(),
  setWindowPlacement: vi.fn(),
  setWindowPosition: vi.fn(),
  setWindowSize: vi.fn(),
  setContentProtection: vi.fn(),
  restoreLastActiveWindow: mocks.restoreFocus,
  resetForegroundTracking: vi.fn(),
  trackForeground: vi.fn(),
  showWindow: vi.fn()
}))
vi.mock('../src/main/tray', () => ({ createTray: vi.fn() }))
vi.mock('../src/main/hotkey', () => ({ registerHotkey: () => true, unregisterHotkey: vi.fn() }))
vi.mock('../src/main/paste', () => ({ sendCtrlV: mocks.sendCtrlV }))
vi.mock('../src/main/cipher', () => ({ createSafeStorageCipher: vi.fn() }))
vi.mock('../src/main/clipboard-watcher', () => ({
  startWindowsClipboardWatcher: (callbacks: ClipboardWatcherCallbacks) => {
    mocks.watchers.push(callbacks)
    return { stop: mocks.stop }
  }
}))
vi.mock('../src/shared/clipboard-store', () => ({
  ClipboardStore: class {
    async load(): Promise<void> {}
    save(): Promise<void> { return mocks.save() }
    getAll(): readonly ClipItem[] { return mocks.items }
    promote(id: string): ClipItem | undefined { return mocks.promote(id) }
    setMaxSize(): void {}
  },
  captureOnce: mocks.capture
}))
vi.mock('../src/shared/settings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/shared/settings')>()
  return {
    ...actual,
    SettingsStore: class {
      async load(): Promise<void> {}
      get(): typeof actual.DEFAULT_SETTINGS { return actual.DEFAULT_SETTINGS }
    }
  }
})

beforeEach(async () => {
  vi.resetModules()
  vi.useFakeTimers()
  mocks.watchers.length = 0
  mocks.events.clear()
  mocks.handlers.clear()
  mocks.items.length = 0
  mocks.save.mockReset().mockResolvedValue(undefined)
  mocks.promote.mockReset()
  mocks.writeText.mockClear()
  mocks.restoreFocus.mockClear()
  mocks.sendCtrlV.mockClear()
  mocks.capture.mockClear()
  mocks.stop.mockClear()
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  await import('../src/main/index')
  await vi.waitFor(() => expect(mocks.watchers).toHaveLength(1))
  mocks.capture.mockClear()
})

it('1001개 기록에서도 복사 응답과 붙여넣기를 디스크 저장 전에 완료한다', async () => {
  for (let i = 0; i < 1001; i++) {
    mocks.items.push({ id: String(i), type: 'text', content: `record-${i}`, pinned: false, createdAt: i })
  }
  mocks.promote.mockImplementation((id) => mocks.items.find((item) => item.id === id))
  mocks.save.mockClear()
  let finishSave = (): void => undefined
  mocks.save.mockReturnValue(new Promise<void>((resolve) => { finishSave = resolve }))

  expect(mocks.handlers.get('clip:copy')?.(null, '500')).toBe(true)
  expect(mocks.writeText).toHaveBeenLastCalledWith('record-500')
  const paste = mocks.handlers.get('clip:paste')?.(null, '800')
  await vi.advanceTimersByTimeAsync(200)
  await expect(paste).resolves.toBe('pasted')
  expect(mocks.writeText).toHaveBeenLastCalledWith('record-800')
  expect(mocks.restoreFocus).toHaveBeenCalledOnce()
  expect(mocks.sendCtrlV).toHaveBeenCalledOnce()
  expect(mocks.save).not.toHaveBeenCalled()

  vi.advanceTimersByTime(200)
  expect(mocks.save).toHaveBeenCalledOnce()
  finishSave()
})

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('클립보드 감시 CPU 부하 회귀', () => {
  it('준비 중에는 250ms, READY 이후에는 60초에 12회만 안전망 캡처한다', () => {
    vi.advanceTimersByTime(1_000)
    expect(mocks.capture).toHaveBeenCalledTimes(4)
    mocks.watchers[0].onReady?.()
    mocks.capture.mockClear()
    vi.advanceTimersByTime(60_000)
    expect(mocks.capture).toHaveBeenCalledTimes(12)
  })

  it('정상 상태에서도 변경 알림은 즉시 처리하고 연속 텍스트 스냅샷을 보존한다', () => {
    mocks.watchers[0].onReady?.()
    mocks.watchers[0].onChange('첫 복사')
    mocks.watchers[0].onChange('두 번째 복사')
    expect(mocks.capture).toHaveBeenCalledTimes(2)
    expect(mocks.capture.mock.calls[0][0].readText()).toBe('첫 복사')
    expect(mocks.capture.mock.calls[1][0].readText()).toBe('두 번째 복사')
    expect(mocks.capture.mock.calls[0][0].readImageDataUrl()).toBeNull()
  })

  it('장애 중에는 250ms로 돌아가고 재시작 준비 후에는 느린 안전망으로 복귀한다', () => {
    mocks.watchers[0].onReady?.()
    mocks.watchers[0].onError?.(new Error('test watcher failure'))
    expect(mocks.stop).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(2_000)
    expect(mocks.capture).toHaveBeenCalledTimes(8)
    expect(mocks.watchers).toHaveLength(2)
    mocks.watchers[1].onReady?.()
    mocks.capture.mockClear()
    vi.advanceTimersByTime(5_000)
    expect(mocks.capture).toHaveBeenCalledTimes(1)
  })

  it('종료 시 감시와 폴링을 정지한다', () => {
    mocks.watchers[0].onReady?.()
    mocks.events.get('will-quit')?.()
    vi.advanceTimersByTime(60_000)
    expect(mocks.capture).not.toHaveBeenCalled()
    expect(mocks.stop).toHaveBeenCalledTimes(1)
  })
})
