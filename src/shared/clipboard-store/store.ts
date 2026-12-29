import { promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'
import type { AddInput, ClipItem, ClipType, PersistShape } from './types'
import { classifyText } from './classify'

/** 기록 파일 옆에 이미지를 id 별로 두는 폴더와 확장자(version 2). */
const IMAGE_DIR = 'clip-images'
const IMAGE_EXT = '.bin'

/**
 * 영속 데이터 암호화 포트 (느슨 결합 — electron 무관, D29).
 * main 프로세스가 safeStorage(DPAPI) 기반 구현을 주입한다. 미주입 시 평문(IDENTITY_CIPHER).
 * - encrypt: 평문 JSON 문자열 → 파일에 쓸 문자열(암호문 래퍼)
 * - decrypt: 파일에서 읽은 문자열 → 평문 JSON 문자열. 구 평문 파일은 그대로 통과(마이그레이션)
 */
export interface Cipher {
  encrypt(plain: string): string
  decrypt(stored: string): string
}

/** 기본 cipher — 평문 그대로(현재 동작 보존, 테스트는 electron 없이 통과). */
export const IDENTITY_CIPHER: Cipher = {
  encrypt: (plain) => plain,
  decrypt: (stored) => stored
}

export interface ClipboardStoreOptions {
  /** JSON 영속화 파일 경로 */
  filePath: string
  /** 비핀 항목 최대 보유 수 (기본 100, D7) */
  maxSize?: number
  /** 영속 암호화 포트(D29). 미지정 시 평문(IDENTITY_CIPHER). */
  cipher?: Cipher
}

const DEFAULT_MAX = 100

/** 기록 파일은 있으나 복호화·해석할 수 없음. 원문 예외에는 기록 내용이 섞일 수 있어 담지 않는다(D47). */
export class HistoryUnreadableError extends Error {
  constructor() {
    super('HISTORY_UNREADABLE')
  }
}

/**
 * 클립보드 히스토리 스토어 (느슨 결합 — electron 무관).
 * - ring buffer: 비핀 항목이 maxSize 초과하면 가장 오래된 비핀부터 축출
 * - 핀 항목은 카운트에서 제외되고 절대 축출되지 않음 (D7)
 * - 로컬 JSON 영속화 (save/load)
 *
 * items 는 [가장 오래된 ... 가장 최신] 순서로 보관(push 가 최신).
 */
export class ClipboardStore {
  private items: ClipItem[] = []
  private seq = 0
  private maxSize: number
  private readonly filePath: string
  private readonly cipher: Cipher
  /** 같은 파일에 대한 저장을 호출 순서대로 직렬화한다. */
  private saveQueue: Promise<void> = Promise.resolve()
  /** 디스크에 이미지 파일이 이미 있는 id. 저장 큐 안에서만 갱신한다. */
  private persistedImageIds = new Set<string>()
  private unreadableImages = 0

  constructor(opts: ClipboardStoreOptions) {
    this.filePath = opts.filePath
    this.maxSize = opts.maxSize ?? DEFAULT_MAX
    this.cipher = opts.cipher ?? IDENTITY_CIPHER
  }

  /** 최신이 마지막인 불변 뷰. */
  getAll(): readonly ClipItem[] {
    return this.items
  }

  /** 가장 최근 항목(없으면 undefined). */
  latest(): ClipItem | undefined {
    return this.items[this.items.length - 1]
  }

  /** 마지막 load 에서 읽지 못해 따로 보관한 이미지 수. */
  get unreadableImageCount(): number {
    return this.unreadableImages
  }

  /** 비핀 항목 수 (ring buffer 카운트 기준). */
  get unpinnedCount(): number {
    return this.items.reduce((n, it) => (it.pinned ? n : n + 1), 0)
  }

  /** 총 보유 항목 수(핀 포함). */
  get size(): number {
    return this.items.length
  }

  add(input: AddInput): ClipItem {
    const createdAt = input.createdAt ?? Date.now()
    const item: ClipItem = {
      id: `${createdAt}-${this.seq++}`,
      type: input.type ?? classifyText(input.content),
      content: input.content,
      pinned: input.pinned ?? false,
      createdAt
    }
    this.items.push(item)
    this.evict()
    return item
  }

  /**
   * 이미 있는 항목을 최신 위치(배열 끝 = 화면 맨 앞)로 옮긴다 — 재복사 승격(D34).
   * 새 카드를 만들지 않으므로 보유 개수·id·pinned 가 그대로 유지되고, createdAt 만
   * 갱신해 카드의 경과 시간 표시가 실제 마지막 사용 시각을 따른다.
   * @returns 승격된 항목. 해당 id 가 없으면 undefined.
   */
  promote(id: string, at?: number): ClipItem | undefined {
    const index = this.items.findIndex((i) => i.id === id)
    if (index < 0) return undefined
    const [item] = this.items.splice(index, 1)
    if (!item) return undefined
    item.createdAt = at ?? Date.now()
    this.items.push(item)
    return item
  }

  /**
   * 같은 타입·내용의 항목 중 가장 최신 것을 찾는다 — 적재 전 중복 판정(D34)에 쓴다.
   * 핀 여부는 가리지 않는다(핀도 승격 대상).
   */
  findLatestByContent(type: ClipType, content: string): ClipItem | undefined {
    for (let index = this.items.length - 1; index >= 0; index--) {
      const item = this.items[index]
      if (item && item.type === type && item.content === content) return item
    }
    return undefined
  }

  /** 핀 토글. 핀 해제 시 즉시 ring buffer 규칙 재적용. */
  setPinned(id: string, pinned: boolean): void {
    const it = this.items.find((i) => i.id === id)
    if (!it) return
    it.pinned = pinned
    if (!pinned) this.evict()
  }

  /**
   * 텍스트 계열 항목의 내용을 수정한다. id·핀·createdAt 은 유지하고 type 만 재분류한다.
   * 이미지이거나 공백뿐인 내용은 거부한다.
   */
  updateContent(id: string, content: string): ClipItem | undefined {
    const it = this.items.find((i) => i.id === id)
    if (!it || it.type === 'image' || content.trim().length === 0) return undefined
    it.content = content
    it.type = classifyText(content)
    return it
  }

  /** id 항목 삭제. 핀 항목은 삭제하지 않는다(핀을 먼저 해제해야 함). */
  remove(id: string): boolean {
    const target = this.items.find((i) => i.id === id)
    if (!target || target.pinned) return false
    this.items = this.items.filter((i) => i.id !== id)
    return true
  }

  /** 전체 비우기(핀 포함) — 메모리 리셋용(D17). */
  clear(): void {
    this.items = []
  }

  /** 핀을 제외한 모든 항목 삭제 — "모두 지우기"(D15). 핀은 보존. */
  clearUnpinned(): void {
    this.items = this.items.filter((i) => i.pinned)
  }

  /**
   * 비핀 중 같은 타입·내용의 중복을 최신 항목 하나만 남기고 제거한다.
   * 핀 항목은 영구 보존 규칙(D7)에 따라 건드리지 않으며, 같은 내용의 비핀도 제거한다.
   */
  removeDuplicates(): number {
    const seenByType = new Map<ClipItem['type'], Set<string>>()
    const seenContents = (type: ClipItem['type']): Set<string> => {
      let contents = seenByType.get(type)
      if (!contents) {
        contents = new Set<string>()
        seenByType.set(type, contents)
      }
      return contents
    }

    // 핀은 항상 보존한다. 같은 내용의 비핀은 핀보다 새로워도 중복으로 정리한다.
    this.items.filter((item) => item.pinned).forEach((item) => seenContents(item.type).add(item.content))

    const keptIds = new Set<string>()
    let removed = 0
    for (let index = this.items.length - 1; index >= 0; index--) {
      const item = this.items[index]
      if (!item) continue
      if (item.pinned) {
        keptIds.add(item.id)
        continue
      }
      const contents = seenContents(item.type)
      if (contents.has(item.content)) {
        removed++
        continue
      }
      contents.add(item.content)
      keptIds.add(item.id)
    }
    this.items = this.items.filter((item) => keptIds.has(item.id))
    return removed
  }

  /** 비핀 유지 개수(maxSize) 변경 — 설정 모달(D17). 즉시 ring buffer 규칙 재적용. */
  setMaxSize(n: number): void {
    this.maxSize = Math.max(1, Math.floor(n))
    this.evict()
  }

  /** 유지 개수를 n 으로 바꾸면 지워질 비핀 항목 수 — 확인 모달용(D49). */
  countEvictedBy(n: number): number {
    return Math.max(0, this.unpinnedCount - n)
  }

  /** 비핀 항목이 maxSize 를 넘으면 가장 오래된 비핀부터 제거. 핀은 건너뜀. */
  private evict(): void {
    let overflow = this.unpinnedCount - this.maxSize
    if (overflow <= 0) return
    this.items = this.items.filter((it) => {
      if (!it.pinned && overflow > 0) {
        overflow--
        return false
      }
      return true
    })
  }

  /**
   * 현재 상태를 JSON 파일로 저장한다.
   * - 호출 시점의 항목 상태만 복사한다. 큰 content 문자열은 불변이므로 공유한다.
   * - JSON 변환·암호화는 큐 안에서 수행해 대기 중 대용량 문자열이 쌓이지 않게 한다.
   * - 임시 파일을 완성한 뒤 교체해 종료/오류 중 기존 파일이 잘리는 위험을 줄인다.
   */
  save(): Promise<void> {
    // 이미지 dataURL 은 id 별 파일로 따로 둔다(version 2). 이미지는 id 별로 불변이라 새 이미지만 한 번 쓰고,
    // 기록 JSON 에는 내용을 비운 자리만 남겨 복사 1회마다 전체 이미지를 다시 직렬화·암호화하지 않는다.
    const images = this.items.filter((item) => item.type === 'image')
    const payload: PersistShape = {
      version: 2,
      items: this.items.map((item) => (item.type === 'image' ? { ...item, content: '' } : { ...item }))
    }
    const tempPath = `${this.filePath}.tmp`
    const operation = this.saveQueue.then(async () => {
      await fs.mkdir(this.imageDir, { recursive: true })
      // 순서: 새 이미지 파일 → 기록 JSON 교체 → 참조 없는 이미지 파일 삭제. 중간에 끊겨도 JSON 이 가리키는 파일은 남는다.
      for (const image of images) {
        if (this.persistedImageIds.has(image.id)) continue
        const path = this.imagePath(image.id)
        await fs.writeFile(`${path}.tmp`, this.cipher.encrypt(image.content), 'utf8')
        await fs.rename(`${path}.tmp`, path)
        this.persistedImageIds.add(image.id)
      }
      const encrypted = this.cipher.encrypt(JSON.stringify(payload, null, 2))
      await fs.writeFile(tempPath, encrypted, 'utf8')
      await fs.rename(tempPath, this.filePath)
      const live = new Set(images.map((image) => image.id))
      for (const name of await fs.readdir(this.imageDir)) {
        const id = name.endsWith(IMAGE_EXT) ? name.slice(0, -IMAGE_EXT.length) : null
        if (id === null || live.has(id)) continue
        await fs.rm(join(this.imageDir, name), { force: true })
        this.persistedImageIds.delete(id)
      }
    })

    // 한 저장이 실패해도 다음 저장은 실행되게 큐 자체는 복구하고,
    // 현재 호출자에게는 원래 operation 을 반환해 실패를 관찰할 수 있게 한다.
    this.saveQueue = operation.catch(() => undefined)
    return operation
  }

  /** JSON 파일에서 재로딩. 파일 없으면 빈 상태로 시작. cipher 로 복호화(평문 파일은 그대로, D29). */
  async load(): Promise<void> {
    let raw: string
    try {
      raw = await fs.readFile(this.filePath, 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        this.items = []
        return
      }
      throw err
    }
    const parsed = this.parseHistory(raw)
    const items = parsed.items
    this.persistedImageIds = new Set()
    this.unreadableImages = 0
    if (parsed.version === 2) {
      // version 2: 이미지 내용은 id 별 파일에 있다. 파일이 없거나 읽을 수 없는 이미지는 빈 카드로 두지 않고 뺀다.
      const loaded: ClipItem[] = []
      for (const item of items) {
        if (item.type !== 'image') {
          loaded.push(item)
          continue
        }
        const path = this.imagePath(item.id)
        try {
          const content = this.cipher.decrypt(await fs.readFile(path, 'utf8'))
          if (!content.startsWith('data:image/')) throw new HistoryUnreadableError()
          loaded.push({ ...item, content })
          this.persistedImageIds.add(item.id)
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue
          // 이미지 하나가 깨졌다고 전체를 막지 않는다. 다음 저장의 정리에서 지워지지 않게 이름을 바꿔 보관한다.
          // 이름도 못 바꾸면(다른 프로그램이 사용 중) 일시적 오류일 수 있으므로 기록을 건드리지 않고 멈춘다.
          await fs.rename(path, `${path}.unreadable`)
          this.unreadableImages++
        }
      }
      this.items = loaded
    } else {
      // version 1(이미지 내용이 JSON 안에 있음)은 그대로 읽고, 다음 저장에서 이미지 파일로 옮긴다.
      this.items = items
    }
    this.seq = this.items.length
  }

  private parseHistory(raw: string): PersistShape {
    try {
      const parsed = JSON.parse(this.cipher.decrypt(raw)) as PersistShape | null
      if (Array.isArray(parsed?.items)) return parsed
    } catch {
      // 아래에서 읽을 수 없는 기록으로 알린다.
    }
    throw new HistoryUnreadableError()
  }

  /**
   * 읽을 수 없는 기록과 이미지 폴더를 이름만 바꿔 보관한다(삭제하지 않음). 이후 load 는 빈 기록으로 시작한다.
   * 이미지 폴더를 남겨 두면 다음 저장이 참조 없는 파일로 보고 지우므로 먼저 옮긴다.
   */
  async quarantine(): Promise<void> {
    const suffix = `.unreadable-${Date.now()}`
    const keptImages = `${this.imageDir}${suffix}`
    await fs.rename(this.imageDir, keptImages).catch((err: unknown) => {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    })
    try {
      await fs.rename(this.filePath, `${this.filePath}${suffix}`)
    } catch (err) {
      // 기록과 이미지가 서로 떨어지지 않게 되돌린다.
      await fs.rename(keptImages, this.imageDir).catch(() => undefined)
      throw err
    }
  }

  private get imageDir(): string {
    return join(dirname(this.filePath), IMAGE_DIR)
  }

  private imagePath(id: string): string {
    if (!/^[\w.-]+$/.test(id)) throw new Error(`잘못된 이미지 id: ${id}`)
    return join(this.imageDir, `${id}${IMAGE_EXT}`)
  }
}
