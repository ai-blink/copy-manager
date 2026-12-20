/** 시작 실패 시 원문 예외를 노출하지 않고 안내 후 반드시 종료한다. */
export async function runStartup(
  initialize: () => Promise<void>,
  effects: { report: () => void; exit: () => void }
): Promise<void> {
  try {
    await initialize()
  } catch {
    try { effects.report() } catch { /* 안내 실패도 종료를 막지 않는다. */ }
    finally { effects.exit() }
  }
}
