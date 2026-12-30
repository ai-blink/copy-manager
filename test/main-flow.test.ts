import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { ClipboardWatcherCallbacks } from '../src/main/clipboard-watcher'
import type { HistoryView } from '../src/shared/clipboard-store'
import type { AppSettings } from '../src/shared/settings'

// main 수명주기 + 실제 저장소·설정 파일(임시 폴더). OS 클립보드·창·트레이는 모두 가짜다.
const mocks = vi.hoisted(() => ({
  userData: '',
  hotkeyAvailable: true,
  clipboardText: '',
  clipboardFormats: [] as string[],
  watchers: [] as ClipboardWatcherCallbacks[],
  handlers: new Map<string, (event: unknown, arg?: unknown) => unknown>(),
  events: new Map<string, (...args: unknown[]) => void>(),
  restoreFocus: vi.fn((): Promise<boolean> => Promise.resolve(true)),
  showWindow: vi.fn(),
  sendCtrlV: vi.fn(),
  send: vi.fn()
}))

vi.mock('electron', () => ({
  app: {
    requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(),
    on: (event: string, callback: (...args: unknown[]) => void) => mocks.events.set(event, callback),
    getPath: () => mocks.userData,
    getLocale: () => 'ko',
    getVersion: () => 'test',
    isPackaged: false
  },
  clipboard: {
    readText: () => mocks.clipboardText,
    readImage: () => ({ isEmpty: () => true }),
    has: (format: string) => mocks.clipboardFormats.includes(format),
    readBuffer: () => Buffer.alloc(4),
    writeText: (text: string) => { mocks.clipboardText = text }
  },
  ipcMain: {
    handle: (name: string, handler: (event: unknown, arg?: unknown) => unknown) => mocks.handlers.set(name, handler),
    on: vi.fn()
  }
}))
vi.mock('../src/main/window', () => ({
  createWindow: () => ({ setTitle: vi.fn(), loadFile: vi.fn(), on: vi.fn(), once: (event: string, callback: () => void) => mocks.events.set(`window:${event}`, callback) }),
  getWindow: () => ({ webContents: { send: mocks.send }, hide: vi.fn(), setTitle: vi.fn() }),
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
  showWindow: mocks.showWindow
}))
vi.mock('../src/main/tray', () => ({ createTray: (onOpen: () => void) => mocks.events.set('tray:click', onOpen) }))
vi.mock('../src/main/hotkey', () => ({ registerHotkey: () => mocks.hotkeyAvailable, unregisterHotkey: vi.fn() }))
vi.mock('../src/main/paste', () => ({ sendCtrlV: mocks.sendCtrlV }))
vi.mock('../src/main/cipher', () => ({
  createSafeStorageCipher: () => ({ encrypt: (s: string) => s, decrypt: (s: string) => s })
}))
vi.mock('../src/main/clipboard-watcher', () => ({
  startWindowsClipboardWatcher: (callbacks: ClipboardWatcherCallbacks) => {
    mocks.watchers.push(callbacks)
    return { stop: vi.fn() }
  }
}))

const call = async <T>(name: string, arg?: unknown): Promise<T> =>
  (await mocks.handlers.get(name)?.(null, arg)) as T
const contents = async (): Promise<string[]> =>
  (await call<HistoryView>('history:get', '')).items.map((item) => item.content)

/** 다른 앱에서 복사한 상황: OS 클립보드 값이 바뀌고 감시 프로세스가 알린다. */
function copyFromOtherApp(text: string): void {
  mocks.clipboardText = text
  mocks.watchers.at(-1)?.onChange(text)
}

const realArgv = process.argv

async function startApp(): Promise<void> {
  mocks.watchers.length = 0
  mocks.handlers.clear()
  mocks.events.clear()
  vi.resetModules()
  await import('../src/main/index')
  await vi.waitFor(() => expect(mocks.watchers).toHaveLength(1))
}

beforeEach(async () => {
  mocks.userData = join(tmpdir(), `cm-main-${randomUUID()}`)
  await fs.mkdir(mocks.userData, { recursive: true })
  mocks.clipboardText = ''
  mocks.clipboardFormats = []
  mocks.hotkeyAvailable = true
  mocks.showWindow.mockClear()
  mocks.sendCtrlV.mockClear()
  vi.useFakeTimers()
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  await startApp()
  mocks.watchers[0].onReady?.()
  mocks.watchers[0].onChange() // 감시 프로세스가 준비 직후 스스로 보내는 첫 신호
})

afterEach(async () => {
  process.argv = realArgv
  vi.clearAllTimers()
  vi.useRealTimers()
  await call('clip:reset') // 진행 중이던 저장이 끝난 뒤 임시 폴더를 지운다
  vi.restoreAllMocks()
  await fs.rm(mocks.userData, { recursive: true, force: true, maxRetries: 5 })
})

describe('시작과 창 열기(D48)', () => {
  it('직접 실행하면 화면이 준비된 뒤 창을 보여 준다', () => {
    expect(mocks.showWindow).not.toHaveBeenCalled()
    mocks.events.get('window:ready-to-show')?.()
    expect(mocks.showWindow).toHaveBeenCalledOnce()
  })

  it('로그인 자동 시작이면 창을 띄우지 않고 트레이 클릭으로 연다', async () => {
    process.argv = [...realArgv, '--autostart']
    await startApp()
    expect(mocks.events.has('window:ready-to-show')).toBe(false)
    mocks.events.get('tray:click')?.()
    expect(mocks.showWindow).toHaveBeenCalledOnce()
  })

  it('이미 켜져 있을 때 다시 실행하면 창을 보이고, 자동 시작이 겹친 것이면 그대로 둔다', () => {
    mocks.events.get('second-instance')?.({}, ['copy-manager.exe', '--autostart'])
    expect(mocks.showWindow).not.toHaveBeenCalled()
    mocks.events.get('second-instance')?.({}, ['copy-manager.exe'])
    expect(mocks.showWindow).toHaveBeenCalledOnce()
  })

  it('단축키를 등록하지 못하면 한 번 알린다', async () => {
    expect(await call('app:take-startup-notice')).toBeNull()
    mocks.hotkeyAvailable = false
    await startApp()
    expect(await call('app:take-startup-notice')).toContain('Ctrl + Alt + V')
    expect(await call('app:take-startup-notice')).toBeNull()
  })
})

describe('붙여넣기(D46)', () => {
  async function pasteNewest(): Promise<unknown> {
    copyFromOtherApp('붙일 글')
    const [item] = (await call<HistoryView>('history:get', '')).items
    const result = call('clip:paste', item.id)
    await vi.advanceTimersByTimeAsync(300)
    return result
  }

  it('대상 창이 활성화되면 Ctrl+V 를 보낸다', async () => {
    expect(await pasteNewest()).toBe('pasted')
    expect(mocks.sendCtrlV).toHaveBeenCalledOnce()
    expect(mocks.showWindow).not.toHaveBeenCalled()
  })

  it('대상 창을 활성화하지 못하면 Ctrl+V 를 보내지 않고 창을 다시 보여 알린다', async () => {
    mocks.restoreFocus.mockResolvedValueOnce(false)
    expect(await pasteNewest()).toBe('copied')
    expect(mocks.sendCtrlV).not.toHaveBeenCalled()
    expect(mocks.showWindow).toHaveBeenCalledOnce()
    expect(mocks.clipboardText).toBe('붙일 글')
  })
})

describe('시작·설정 변경으로 기록을 잃지 않는다(D49)', () => {
  async function seed(settings: string): Promise<void> {
    await call('clip:reset') // 앞서 시작한 앱의 저장이 끝난 뒤 파일을 바꾼다
    const items = Array.from({ length: 150 }, (_, i) => ({
      id: `${i}-${i}`, type: 'text', content: `기록 ${i}`, pinned: false, createdAt: i
    }))
    await fs.writeFile(join(mocks.userData, 'clip-history.json'), JSON.stringify({ version: 2, items }))
    await fs.writeFile(join(mocks.userData, 'settings.json'), settings)
    await startApp()
  }

  it('재시작 리셋을 켜도 유지 개수를 되돌려 지우지 않는다', async () => {
    await seed(JSON.stringify({ version: 3, settings: { keepCount: 500, rebootReset: true, cols: 5 } }))
    expect(await contents()).toHaveLength(150)
    expect(await call<AppSettings>('settings:get')).toMatchObject({ keepCount: 500, cols: 3 })
  })

  it('설정 파일이 깨져 기본값으로 시작해도 기록을 지우지 않고 알린다', async () => {
    await seed('{"version":3,"sett')
    expect(await contents()).toHaveLength(150)
    expect(await call('app:take-startup-notice')).toContain('설정 파일')
  })

  it('유지 개수를 줄이면 지워질 기록 수를 미리 알려 준다(범위 밖 값은 보정)', async () => {
    await seed(JSON.stringify({ version: 3, settings: { keepCount: 500 } }))
    expect(await call('history:count-evicted', 100)).toBe(50)
    expect(await call('history:count-evicted', 0)).toBe(149)
    expect(await call('history:count-evicted', 200)).toBe(0)
    expect(await contents()).toHaveLength(150)
  })
})

describe('지운 기록은 안전망 폴링으로 되살아나지 않는다', () => {
  it('방금 복사한 항목을 삭제한 뒤', async () => {
    copyFromOtherApp('비밀번호')
    const [item] = (await call<HistoryView>('history:get', '')).items
    expect(await call('clip:delete', item.id)).toBe(true)
    vi.advanceTimersByTime(60_000)
    expect(await contents()).toEqual([])
  })

  it.each(['clip:clear', 'clip:reset'])('%s 뒤', async (channel) => {
    copyFromOtherApp('비밀번호')
    await call(channel)
    vi.advanceTimersByTime(60_000)
    expect(await contents()).toEqual([])
  })

  it('방금 복사한 글을 수정해도 원문 카드가 새로 생기지 않는다', async () => {
    copyFromOtherApp('원문')
    const [item] = (await call<HistoryView>('history:get', '')).items
    await call('item:edit', { id: item.id, content: '고친 글' })
    vi.advanceTimersByTime(60_000)
    expect(await contents()).toEqual(['고친 글'])
  })

  it('감시 프로세스가 다시 시작하며 보내는 첫 신호로도 되살아나지 않는다', async () => {
    copyFromOtherApp('비밀번호')
    await call('clip:clear')
    mocks.watchers[0].onError?.(new Error('test'))
    vi.advanceTimersByTime(2_000)
    expect(mocks.watchers).toHaveLength(2)
    mocks.watchers[1].onReady?.()
    mocks.watchers[1].onChange('비밀번호')
    expect(await contents()).toEqual([])
  })

  it('지운 뒤 같은 내용을 다시 복사하면 저장한다', async () => {
    copyFromOtherApp('다시 쓸 글')
    await call('clip:clear')
    copyFromOtherApp('다시 쓸 글')
    expect(await contents()).toEqual(['다시 쓸 글'])
  })

  it('변경 신호를 놓친 새 내용은 폴링이 저장한다', async () => {
    mocks.clipboardText = '신호 없이 바뀐 글'
    vi.advanceTimersByTime(5_000)
    expect(await contents()).toEqual(['신호 없이 바뀐 글'])
  })

  it('기록 금지로 표시된 새 내용은 폴링도 저장하지 않는다(D45)', async () => {
    mocks.clipboardText = '비밀번호'
    mocks.clipboardFormats = ['ExcludeClipboardContentFromMonitorProcessing']
    vi.advanceTimersByTime(5_000)
    expect(await contents()).toEqual([])
  })
})

describe('파일에 저장하지 못할 때(D52)', () => {
  // 백신 등이 파일을 잡고 있어 바꿔치기가 실패하는 상황
  function lockFiles(times: number): void {
    const rename = fs.rename.bind(fs)
    let left = times
    vi.spyOn(fs, 'rename').mockImplementation((from, to) =>
      left-- > 0 ? Promise.reject(Object.assign(new Error('locked'), { code: 'EPERM' })) : rename(from, to))
  }
  const sent = (): string[] => mocks.send.mock.calls.map(([channel]) => channel as string)

  beforeEach(async () => {
    vi.useRealTimers()
    copyFromOtherApp('지울 글')
    copyFromOtherApp('남길 글')
    await call('clip:deduplicate')
    mocks.send.mockClear()
  })
  const idOf = async (content: string): Promise<string | undefined> =>
    (await call<HistoryView>('history:get', '')).items.find((item) => item.content === content)?.id

  it('삭제한 카드는 바로 화면에서 사라지고, 저장하지 못했다고 알린다', async () => {
    const id = await idOf('지울 글')
    lockFiles(Infinity)
    expect(await call('clip:delete', id)).toBe(true)
    expect(await contents()).toEqual(['남길 글'])
    expect(sent()).toEqual(['history:changed', 'storage:save-failed'])
    vi.mocked(fs.rename).mockRestore()
  })

  it('파일이 잠깐 잠긴 것이면 다시 저장하고 알리지 않는다', async () => {
    const id = await idOf('지울 글')
    lockFiles(1)
    expect(await call('clip:delete', id)).toBe(true)
    expect(sent()).toEqual(['history:changed'])
    expect(await fs.readFile(join(mocks.userData, 'clip-history.json'), 'utf8')).not.toContain('지울 글')
  })

  it('설정도 저장 실패와 상관없이 고른 값으로 화면을 바꾼다', async () => {
    lockFiles(Infinity)
    expect(await call<AppSettings>('settings:set', { cols: 5 })).toMatchObject({ cols: 5 })
    expect(sent()).toContain('storage:save-failed')
    vi.mocked(fs.rename).mockRestore()
  })
})
