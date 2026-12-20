import type { ClipItem, ClipType } from './types'

export interface HistoryView {
  items: ClipItem[] // content에는 카드 미리보기만 들어간다.
  counts: Record<ClipType, number>
  latest: Pick<ClipItem, 'id' | 'createdAt'> | undefined
}

/** 목록 IPC에는 이미지 원본이나 긴 텍스트 전체를 보내지 않는다. 검색은 저장된 원문에서 수행한다. */
export function historyView(items: readonly ClipItem[], rawQuery: unknown): HistoryView {
  const query = typeof rawQuery === 'string' ? rawQuery.toLowerCase() : ''
  const counts = { text: 0, image: 0, link: 0, code: 0 }
  const results: ClipItem[] = []
  for (const item of items) {
    counts[item.type]++
    if (query && (item.type === 'image' || !item.content.toLowerCase().includes(query))) continue
    results.push({ ...item, content: item.type === 'image' ? '' : item.content.slice(0, 1024) })
  }
  const last = items.at(-1)
  return { items: results, counts, latest: last && { id: last.id, createdAt: last.createdAt } }
}
