import { describe, it, expect } from 'vitest'
import { ClipboardStore, historyView } from '../src/shared/clipboard-store'

describe('historyView', () => {
  it('1000개와 추가 핀의 목록을 일정 크기로 전달하고 원문을 보존한다', () => {
    const store = new ClipboardStore({ filePath: 'unused', maxSize: 1000 })
    const longText = 'x'.repeat(32_000) + '숨은 검색어'
    const image = 'data:image/png;base64,' + 'a'.repeat(5_000_000)
    const pinned = store.add({ content: image, type: 'image', pinned: true })
    for (let i = 0; i < 999; i++) store.add({ type: 'text', content: `기록 ${i}` })
    const newest = store.add({ type: 'text', content: longText })

    const view = historyView(store.getAll(), '')
    expect(view.items).toHaveLength(1001)
    expect(view.counts).toEqual({ text: 1000, image: 1, link: 0, code: 0 })
    expect(view.items[0]).toMatchObject({ id: pinned.id, pinned: true, content: '' })
    expect(view.items.at(-1)?.content).toBe(longText.slice(0, 1024))
    expect(JSON.stringify(view).length).toBeLessThan(150_000)
    expect(store.getAll()[0].content).toBe(image)
    expect(store.latest()?.content).toBe(longText)

    const search = historyView(store.getAll(), '숨은 검색어')
    expect(search.items.map((item) => item.id)).toEqual([newest.id])
    expect(search.latest).toEqual({ id: newest.id, createdAt: newest.createdAt })
    expect(search.counts).toEqual(view.counts)
  })
})
