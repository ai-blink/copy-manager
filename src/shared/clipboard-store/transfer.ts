import type { ClipItem } from './types'

/**
 * 히스토리를 렌더러로 보낼 때, 렌더러가 이미 가진 이미지의 dataURL 을 빈 문자열로 바꾼다.
 * 이미지 내용은 id 별로 불변(updateContent 가 이미지를 거부)이라 한 번 보낸 것을 다시 보낼 필요가 없다.
 * 복사 1회마다 수십~수백 MB 의 이미지 문자열이 IPC·contextBridge 로 두 번 복제되던 비용을 없앤다.
 */
export function omitKnownImageContent(
  items: readonly ClipItem[],
  knownImageIds: unknown
): readonly ClipItem[] {
  if (!Array.isArray(knownImageIds) || knownImageIds.length === 0) return items
  const known = new Set(knownImageIds.filter((id): id is string => typeof id === 'string'))
  return items.map((it) => (it.type === 'image' && known.has(it.id) ? { ...it, content: '' } : it))
}
