import type { ClipItem } from '../../shared/clipboard-store'

// 상세 창의 편집·핀 판단(DOM 비의존 — 단위 시험용).

/** 상세 창에서 열어 둔 편집칸. initial 은 열었을 때의 값(textarea 가 줄바꿈을 정규화한 뒤). */
export interface DetailDraft {
  readonly initial: string
  readonly value: string
}

/** 그냥 닫으면 잃는 수정 내용이 있는지. */
export function hasUnsavedEdit(draft: DetailDraft | null): boolean {
  return draft !== null && draft.value !== draft.initial
}

/** 핀을 뒤집고 성공했을 때만 열려 있는 항목에도 반영한다 — 다시 누르면 반대로 동작한다. */
export async function toggleDetailPin(
  item: ClipItem,
  pinItem: (id: string, pinned: boolean) => Promise<boolean>
): Promise<void> {
  const next = !item.pinned
  if (await pinItem(item.id, next)) item.pinned = next
}

/** 바깥 클릭으로 닫을지. 글자를 끌어 선택하다 바깥에서 놓은 클릭은 닫지 않는다. */
export function isBackdropClick(overlay: unknown, pressedOn: unknown, clickedOn: unknown): boolean {
  return pressedOn === overlay && clickedOn === overlay
}
