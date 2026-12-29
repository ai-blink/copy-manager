// 붙여넣기 대상 창 판정(D46). 감시 프로세스가 활성 창이 바뀔 때마다 핸들과 클래스 이름을 보내면,
// 우리 창을 열거나 바탕화면을 거치며 잠깐 활성화되는 셸 창을 빼고 마지막 앱 창을 기억한다.

/** 붙여 넣을 곳이 아닌 Windows 셸 창(작업 표시줄·트레이 넘침·시작/검색·창 전환·바탕화면). */
const SHELL_WINDOW_CLASSES = new Set([
  'Shell_TrayWnd',
  'Shell_SecondaryTrayWnd',
  'NotifyIconOverflowWindow',
  'TopLevelWindowForOverflowXamlIsland',
  'Windows.UI.Core.CoreWindow',
  'XamlExplorerHostIslandWindow',
  'MultitaskingViewFrame',
  'Progman',
  'WorkerW'
])

export function isPasteTargetClass(className: string): boolean {
  return !SHELL_WINDOW_CLASSES.has(className)
}

export interface ForegroundControl {
  focus(handle: number): Promise<unknown>
  /** 지금 활성 창의 핸들 */
  active(): Promise<number>
  /** 포커스가 옮겨갈 때까지 기다린다 */
  settle(): Promise<void>
}

/**
 * 대상 창을 앞으로 가져오고, 실제로 활성화됐을 때만 true.
 * false 면 Ctrl+V 를 보내면 안 된다 — 다른 앱에 붙는다.
 */
export async function focusPasteTarget(target: number | null, control: ForegroundControl): Promise<boolean> {
  if (target === null) return false
  try {
    await control.focus(target)
    await control.settle()
    return (await control.active()) === target
  } catch {
    return false
  }
}
