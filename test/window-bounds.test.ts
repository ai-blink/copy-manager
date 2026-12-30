import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

// 실제 main·window·설정 파일(임시 폴더)로 창 크기·위치의 저장과 복원을 확인한다. 창과 모니터는 가짜다.
interface Rect { x: number; y: number; width: number; height: number }

const mocks = vi.hoisted(() => {
  const state = {
    userData: '',
    displays: [] as { workArea: Rect }[],
    scale: 1,
    win: null as unknown,
    events: new Map<string, (...args: unknown[]) => void>(),
    handlers: new Map<string, (event: unknown, arg?: unknown) => unknown>()
  }
  // Windows 배율이 125% 등이면 논리 좌표와 실제 픽셀을 오갈 때마다 바깥쪽으로 반올림된다(실제 Electron 으로 재서 확인).
  const enclose = (r: Rect, k: number): Rect => {
    const x = Math.floor(r.x * k), y = Math.floor(r.y * k)
    return { x, y, width: Math.ceil((r.x + r.width) * k) - x, height: Math.ceil((r.y + r.height) * k) - y }
  }
  class FakeWindow {
    pixels: Rect
    zoom = 1
    isLoaded = false
    listeners = new Map<string, ((...args: unknown[]) => void)[]>()
    navigated: (() => void)[] = []
    webContents = {
      send: vi.fn(),
      on: (_name: string, listener: () => void): void => { this.navigated.push(listener) },
      // 화면을 불러오기 전에 지정한 배율은 버려진다(실제 Electron 으로 확인).
      setZoomFactor: (value: number): void => { if (this.isLoaded) this.zoom = value }
    }
    constructor(options: { width: number; height: number }) {
      this.pixels = enclose({ x: 0, y: 0, width: options.width, height: options.height }, state.scale)
      state.win = this
    }
    on(name: string, listener: () => void): void {
      this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener])
    }
    once(): void {}
    emit(name: string): void {
      this.listeners.get(name)?.forEach((listener) => listener())
    }
    /** 크기나 위치가 실제로 바뀔 때만 OS 처럼 알린다. */
    change(next: Partial<Rect>): void {
      const prev = this.getBounds()
      this.pixels = enclose({ ...prev, ...next }, state.scale)
      const now = this.getBounds()
      if (prev.x !== now.x || prev.y !== now.y) this.emit('move')
      if (prev.width !== now.width || prev.height !== now.height) this.emit('resize')
    }
    getBounds(): Rect { return enclose(this.pixels, 1 / state.scale) }
    getNormalBounds(): Rect { return this.getBounds() }
    getPosition(): [number, number] { return [this.getBounds().x, this.getBounds().y] }
    getSize(): [number, number] { return [this.getBounds().width, this.getBounds().height] }
    setPosition(x: number, y: number): void { this.change({ x, y }) }
    setBounds(next: Rect): void { this.change(next) }
    setTitle(): void {}
    setContentProtection(): void {}
    setAlwaysOnTop(): void {}
    loadFile(): void {
      this.isLoaded = true
      this.navigated.forEach((listener) => listener())
    }
  }
  return Object.assign(state, { FakeWindow })
})

const overlap = (a: Rect, b: Rect): number =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))
const distance = (p: { x: number; y: number }, r: Rect): number =>
  Math.hypot(Math.max(r.x - p.x, 0, p.x - (r.x + r.width)), Math.max(r.y - p.y, 0, p.y - (r.y + r.height)))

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
  BrowserWindow: mocks.FakeWindow,
  screen: {
    getAllDisplays: () => mocks.displays,
    getPrimaryDisplay: () => mocks.displays[0],
    getDisplayNearestPoint: (p: { x: number; y: number }) =>
      [...mocks.displays].sort((a, b) => distance(p, a.workArea) - distance(p, b.workArea))[0],
    getDisplayMatching: (r: Rect) =>
      [...mocks.displays].sort((a, b) => overlap(r, b.workArea) - overlap(r, a.workArea))[0]
  },
  clipboard: { readText: () => '', readImage: () => ({ isEmpty: () => true }), has: () => false },
  ipcMain: {
    handle: (name: string, handler: (event: unknown, arg?: unknown) => unknown) => mocks.handlers.set(name, handler),
    on: vi.fn()
  }
}))
vi.mock('@nut-tree-fork/nut-js', () => ({ providerRegistry: {} }))
vi.mock('../src/main/tray', () => ({ createTray: vi.fn() }))
vi.mock('../src/main/hotkey', () => ({ registerHotkey: () => true, unregisterHotkey: vi.fn() }))
vi.mock('../src/main/paste', () => ({ sendCtrlV: vi.fn() }))
vi.mock('../src/main/cipher', () => ({
  createSafeStorageCipher: () => ({ encrypt: (s: string) => s, decrypt: (s: string) => s })
}))
const watcher = vi.hoisted(() => ({ started: 0 }))
vi.mock('../src/main/clipboard-watcher', () => ({
  startWindowsClipboardWatcher: () => {
    watcher.started++
    return { stop: vi.fn() }
  }
}))

const MAIN = { workArea: { x: 0, y: 0, width: 1920, height: 1040 } }
const RIGHT = { workArea: { x: 1920, y: 0, width: 1920, height: 1040 } }
const window = (): InstanceType<typeof mocks.FakeWindow> => mocks.win as InstanceType<typeof mocks.FakeWindow>

async function startApp(): Promise<void> {
  watcher.started = 0
  vi.clearAllTimers()
  vi.resetModules()
  await import('../src/main/index')
  await vi.waitFor(() => expect(watcher.started).toBe(1))
}
/** 저장 지연이 지나고 설정 파일 쓰기까지 끝나기를 기다린다. */
async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(300)
  await mocks.handlers.get('settings:set')?.(null, {})
}
const placeWindow = (placement: string): unknown =>
  mocks.handlers.get('settings:set')?.(null, { windowPlacement: placement })

beforeEach(async () => {
  mocks.userData = join(tmpdir(), `cm-bounds-${randomUUID()}`)
  mocks.displays = [MAIN]
  mocks.scale = 1
  await fs.mkdir(mocks.userData, { recursive: true })
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  await startApp()
})
afterEach(async () => {
  vi.clearAllTimers()
  vi.useRealTimers()
  await mocks.handlers.get('clip:reset')?.(null)
  vi.restoreAllMocks()
  await fs.rm(mocks.userData, { recursive: true, force: true, maxRetries: 5 })
})

describe('사용자가 옮긴 창 위치', () => {
  it('화면 가장자리에 걸치게 둔 창을 앱이 다시 움직이지 않는다', async () => {
    window().change({ x: 1500, y: 700 })
    await settle()
    expect(window().getPosition()).toEqual([1500, 700])
  })

  it('두 모니터에 걸친 창을 한쪽 모니터로 옮기지 않는다', async () => {
    mocks.displays = [MAIN, RIGHT]
    window().change({ x: 1800, y: 100 })
    await settle()
    expect(window().getPosition()).toEqual([1800, 100])
  })

  it('다시 시작해도 둔 자리 그대로 연다', async () => {
    window().change({ x: 1500, y: 700 })
    await settle()
    await startApp()
    expect(window().getPosition()).toEqual([1500, 700])
  })

  it('있던 모니터가 없어졌으면 보이는 화면 안에 열고, 모니터가 돌아오면 원래 자리에 연다', async () => {
    mocks.displays = [MAIN, RIGHT]
    window().change({ x: 2500, y: 100 })
    await settle()
    mocks.displays = [MAIN]
    await startApp()
    expect(window().getPosition()).toEqual([1920 - 760, 100])
    await settle()
    mocks.displays = [MAIN, RIGHT]
    await startApp()
    expect(window().getPosition()).toEqual([2500, 100])
  })
})

describe('사용자가 바꾼 창 크기', () => {
  it('다시 시작해도 바꾼 크기와 자리로 연다', async () => {
    const before = window().getPosition()
    window().change({ width: 1000, height: 700 })
    await settle()
    await startApp()
    expect(window().getBounds()).toEqual({ x: before[0], y: before[1], width: 1000, height: 700 })
  })

  it('창 배치를 골라도 크기는 그대로다', async () => {
    window().change({ width: 1000, height: 700 })
    await settle()
    await placeWindow('bottom-right')
    await settle()
    await startApp()
    expect(window().getBounds()).toEqual({ x: 920, y: 340, width: 1000, height: 700 })
  })

  it.each([1.25, 1.5, 1.75])('Windows 배율 %s 에서 옮기고 다시 켜기를 되풀이해도 창이 커지지 않는다', async (scale) => {
    mocks.scale = scale
    await startApp()
    window().change({ x: 101, y: 55, width: 1000, height: 700 })
    await settle()
    const [width, height] = window().getSize()
    for (let i = 0; i < 6; i++) {
      await startApp()
      window().pixels = { ...window().pixels, x: 130 + i * 9, y: 71 + i * 5 } // 끌어 옮기면 실제 픽셀 크기는 그대로다
      window().emit('move')
      await settle()
      await placeWindow(i % 2 ? 'top-left' : 'center')
      await settle()
    }
    expect(Math.abs(window().getSize()[0] - width)).toBeLessThanOrEqual(2)
    expect(Math.abs(window().getSize()[1] - height)).toBeLessThanOrEqual(2)
  })

  it('아주 작게 줄인 창은 다시 열 때 버튼을 누를 수 있는 크기로 연다', async () => {
    window().change({ width: 120, height: 60 })
    await settle()
    await startApp()
    expect(window().getSize()).toEqual([360, 300])
  })

  it('저장한 크기가 지금 화면보다 크면 화면에 맞춰 연다', async () => {
    window().change({ x: 0, y: 0, width: 1900, height: 1000 })
    await settle()
    mocks.displays = [{ workArea: { x: 0, y: 0, width: 1280, height: 680 } }]
    await startApp()
    expect(window().getBounds()).toEqual({ x: 0, y: 0, width: 1280, height: 680 })
  })
})

describe('전체 UI 배율', () => {
  it('저장한 배율이 시작할 때 화면에 적용된다', async () => {
    await mocks.handlers.get('settings:set')?.(null, { uiScale: 1.25 })
    expect(window().zoom).toBe(1.25)
    await startApp()
    expect(window().zoom).toBe(1.25)
  })
})
