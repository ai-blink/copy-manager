import { describe, it, expect } from 'vitest'
import { omitKnownImageContent, type ClipItem } from '../src/shared/clipboard-store'

const img = (id: string): ClipItem => ({
  id,
  type: 'image',
  content: `data:image/png;base64,${id}`,
  pinned: false,
  createdAt: 1
})
const text = (id: string): ClipItem => ({ id, type: 'text', content: `t-${id}`, pinned: false, createdAt: 1 })

describe('omitKnownImageContent', () => {
  it('렌더러가 가진 이미지만 내용을 비우고 나머지는 그대로 보낸다', () => {
    const items = [img('a'), img('b'), text('a')]
    const out = omitKnownImageContent(items, ['a'])
    expect(out.map((i) => i.content)).toEqual(['', 'data:image/png;base64,b', 't-a'])
    expect(out[0]).toMatchObject({ id: 'a', type: 'image', pinned: false })
    // 원본 store 항목은 변경하지 않는다.
    expect(items[0].content).toBe('data:image/png;base64,a')
  })

  it('알려진 id 가 없거나 형식이 틀리면 전체를 그대로 보낸다', () => {
    const items = [img('a')]
    expect(omitKnownImageContent(items, undefined)).toBe(items)
    expect(omitKnownImageContent(items, [])).toBe(items)
    expect(omitKnownImageContent(items, 'a')).toBe(items)
    expect(omitKnownImageContent(items, [1, null])[0].content).toBe('data:image/png;base64,a')
  })
})
