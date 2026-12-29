import { describe, expect, it, vi } from 'vitest'
import { hasUnsavedEdit, isBackdropClick, toggleDetailPin } from '../src/renderer/src/detail-edit'
import type { ClipItem } from '../src/shared/clipboard-store'

describe('상세 창 편집·핀', () => {
  it('편집칸을 열고 바꾼 내용이 있을 때만 저장하지 않은 수정으로 본다', () => {
    expect(hasUnsavedEdit(null)).toBe(false)
    expect(hasUnsavedEdit({ initial: 'a\nb', value: 'a\nb' })).toBe(false)
    expect(hasUnsavedEdit({ initial: 'a', value: '' })).toBe(true)
  })

  it('배경에서 누르고 배경에서 뗀 클릭만 닫는다(글자 끌기 선택은 닫지 않음)', () => {
    const overlay = {}
    const textarea = {}
    expect(isBackdropClick(overlay, overlay, overlay)).toBe(true)
    expect(isBackdropClick(overlay, textarea, overlay)).toBe(false)
    expect(isBackdropClick(overlay, overlay, textarea)).toBe(false)
  })

  it('핀을 두 번 누르면 켜졌다가 꺼진다', async () => {
    const item: ClipItem = { id: '1', type: 'text', content: 'a', pinned: false, createdAt: 1 }
    const pinItem = vi.fn(() => Promise.resolve(true))
    await toggleDetailPin(item, pinItem)
    await toggleDetailPin(item, pinItem)
    expect(pinItem.mock.calls).toEqual([['1', true], ['1', false]])
    expect(item.pinned).toBe(false)
  })

  it('핀 변경이 실패하면 표시를 바꾸지 않는다', async () => {
    const item: ClipItem = { id: '1', type: 'text', content: 'a', pinned: false, createdAt: 1 }
    await toggleDetailPin(item, () => Promise.resolve(false))
    expect(item.pinned).toBe(false)
  })
})
