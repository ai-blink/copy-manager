import { HistoryUnreadableError } from '../shared/clipboard-store'

/** 로그인 때 Windows 가 붙여 실행하는 인자. 이 인자가 있으면 창을 띄우지 않는다(D48). */
export const AUTOSTART_ARG = '--autostart'

export function isAutostart(argv: readonly string[]): boolean {
  return argv.includes(AUTOSTART_ARG)
}

export type RecoveryChoice = 'fresh' | 'folder' | 'exit'

/**
 * 기록을 읽는다. 복호화·해석할 수 없으면 사용자가 고른 대로 따로 보관하고 새로 시작하거나 끝낸다(D47).
 * 그 밖의 오류(파일 사용 중 등)는 그대로 던져 기록을 건드리지 않는다.
 * @returns 계속 시작해도 되면 true, 사용자가 종료를 골랐으면 false
 */
export async function loadHistoryOrRecover(effects: {
  load: () => Promise<void>
  quarantine: () => Promise<void>
  ask: () => RecoveryChoice
  openFolder: () => Promise<unknown>
}): Promise<boolean> {
  try {
    await effects.load()
    return true
  } catch (err) {
    if (!(err instanceof HistoryUnreadableError)) throw err
  }
  for (;;) {
    const choice = effects.ask()
    if (choice === 'exit') return false
    if (choice === 'fresh') {
      await effects.quarantine()
      await effects.load()
      return true
    }
    await effects.openFolder()
  }
}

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
