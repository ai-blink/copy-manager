import { describe, expect, it, vi } from 'vitest'
const storage = vi.hoisted(() => ({
  isEncryptionAvailable: vi.fn(),
  encryptString: vi.fn(),
  decryptString: vi.fn()
}))
vi.mock('electron', () => ({ safeStorage: storage }))
import { createSafeStorageCipher } from '../src/main/cipher'
describe('암호화 불가 시 평문 저장 금지', () => {
  it('키 기능이 없으면 시작을 중단한다', () => {
    storage.isEncryptionAvailable.mockReturnValue(false)
    expect(() => createSafeStorageCipher()).toThrow('ENCRYPTION_UNAVAILABLE')
    expect(storage.encryptString).not.toHaveBeenCalled()
  })
})
