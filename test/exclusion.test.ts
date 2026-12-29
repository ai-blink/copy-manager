import { describe, expect, it } from 'vitest'
import { ClipboardStore, captureOnce, isExcludedFromHistory } from '../src/shared/clipboard-store'
import { EXCLUDE_FORMATS, HISTORY_PERMISSION_FORMAT } from '../src/shared/clipboard-store/exclusion'
import { WATCHER_SCRIPT, parseWatcherLine } from '../src/main/clipboard-watcher'

const probe = (formats: Record<string, number[]>) => ({
  has: (format: string) => format in formats,
  readBuffer: (format: string) => Uint8Array.from(formats[format] ?? [])
})

describe('기록 금지 표시(D45)', () => {
  it('표시가 없으면 기록한다', () => {
    expect(isExcludedFromHistory(probe({}))).toBe(false)
  })
  it.each(EXCLUDE_FORMATS)('%s 가 있으면 기록하지 않는다', (format) => {
    expect(isExcludedFromHistory(probe({ [format]: [] }))).toBe(true)
  })
  it('기록 허용 값이 0이거나 비어 있으면 막고, 1이면 허용한다', () => {
    expect(isExcludedFromHistory(probe({ [HISTORY_PERMISSION_FORMAT]: [0, 0, 0, 0] }))).toBe(true)
    expect(isExcludedFromHistory(probe({ [HISTORY_PERMISSION_FORMAT]: [] }))).toBe(true)
    expect(isExcludedFromHistory(probe({ [HISTORY_PERMISSION_FORMAT]: [1, 0, 0, 0] }))).toBe(false)
  })

  it('폴링 경로: 표시된 텍스트·이미지를 저장하지 않는다', () => {
    const store = new ClipboardStore({ filePath: 'unused' })
    expect(captureOnce({ readText: () => 'pw', readImageDataUrl: () => null, isExcluded: () => true }, store)).toBeNull()
    expect(captureOnce({ readText: () => '', readImageDataUrl: () => 'data:image/png;base64,AAAA', isExcluded: () => true }, store)).toBeNull()
    expect(store.size).toBe(0)
  })
  it('폴링 경로: 읽는 사이에 표시된 항목으로 바뀌어도 저장하지 않는다', () => {
    const store = new ClipboardStore({ filePath: 'unused' })
    let excluded = false
    const readText = (): string => { excluded = true; return 'pw' }
    expect(captureOnce({ readText, readImageDataUrl: () => null, isExcluded: () => excluded }, store)).toBeNull()
    expect(store.size).toBe(0)
  })

  it('감시 프로세스도 같은 형식 이름을 확인하고 내용 없이 EXCLUDED 만 보낸다', () => {
    for (const format of [...EXCLUDE_FORMATS, HISTORY_PERMISSION_FORMAT]) {
      expect(WATCHER_SCRIPT).toContain(`RegisterClipboardFormat("${format}")`)
    }
    expect(parseWatcherLine('EXCLUDED')).toEqual({ kind: 'excluded' })
  })
  it('감시 스크립트는 Windows 명령줄 한도 안에 들어간다', () => {
    const encoded = Buffer.from(WATCHER_SCRIPT, 'utf16le').toString('base64')
    expect(encoded.length).toBeLessThan(32_000)
  })
})
