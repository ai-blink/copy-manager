// 복사한 앱이 «기록하지 말라»고 표시한 클립보드 항목을 가려내는 규칙(D45).
// 비밀번호 관리자 등이 Windows 관례에 따라 붙인다. 감시 프로세스(C#)와 폴링(main)이 이 이름과 규칙을 함께 쓴다.

/** 들어 있기만 하면 기록하지 않는 형식. */
export const EXCLUDE_FORMATS = [
  'ExcludeClipboardContentFromMonitorProcessing',
  'Clipboard Viewer Ignore'
] as const
/** 값이 0(DWORD)이면 기록하지 않는 형식. 값을 읽지 못해도 기록하지 않는다. */
export const HISTORY_PERMISSION_FORMAT = 'CanIncludeInClipboardHistory'

export interface ClipboardFormatProbe {
  has(format: string): boolean
  readBuffer(format: string): Uint8Array
}

export function isExcludedFromHistory(probe: ClipboardFormatProbe): boolean {
  if (EXCLUDE_FORMATS.some((format) => probe.has(format))) return true
  if (!probe.has(HISTORY_PERMISSION_FORMAT)) return false
  return !probe.readBuffer(HISTORY_PERMISSION_FORMAT).subarray(0, 4).some((byte) => byte !== 0)
}
