import { Tray, nativeImage } from 'electron'

// 알림 영역(트레이) 아이콘(D48). 한 번 클릭하면 창을 연다.
// 단순한 클립보드 그림이며 배율(100·200·300%)별 PNG 를 코드에 담아 별도 파일을 배포하지 않는다.
const ICONS: readonly { scaleFactor: number; dataURL: string }[] = [
  { scaleFactor: 1, dataURL: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAA40lEQVR42mNgwAJevHgjAcQ1QNwAxSC2BAM+UOCwigWIA4A44fjOW6uBGv4jY5AYSA6qhgWbAeuB+D8Ir5ly+j+6ASAxmDxILbpmESTJ/9NK9v9/8vgVXDOIDRJDVgPSg2yAApokMViBNgas6jv7HxcAyRE0oCli6/+tcy//37HgCgoGiYHkCBpQ6bP+/5SC/VgxSI6gARunX8TpBZAcQQOKnFeDnYoNg+QIGtCdsgvF7yu6T5MWCwubjv9/+/wLHN8+/4ooAyTISAcS6Mn5OAmaj2PLTDxAXADEDQQwSA0PTB8AdGgKRLbnHTMAAAAASUVORK5CYII=' },
  { scaleFactor: 2, dataURL: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAABU0lEQVR42mNgGErgxYs3IUD8Goj/48AguRBaWc4BxO/xWA7DIDUcFFlW4LBKAIibgXg/DDdHbz1OhOVgDFKLrBdqlgCxlisA8WMg/o+M60M3/SfWASC16PqhZioQ44DNWDRTwwEgvJmYoMequcR1zf8H914QtBykBqQWlzl4owIa/Dg1TyvZ///2tac4LQfJgdTgMwNvNBByAJXwqAOGoAOOb7n3n1QA0kM1B5ALqOaAHQuu/H/7/AtJGKRnNBFSzQGTcveBg5QUDNJDNQd8+/yL5AQI0kM1B7x+8plkB4D0UM0B1f4b/y9sOv5/WccpojBILUjP8MoFTRFbseKG0M20d8DNMy/ILXap44C/f/6Rm+Co44AV3af/3z7/CisGhc7cmqPDpySUoIMDJAi1jM/T0PLzxPQLbID4Nw0sB5lpQ2zvyASId1PJIb+hZpkMyh43AGQfjnwG88tKAAAAAElFTkSuQmCC' },
  { scaleFactor: 3, dataURL: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAYAAABXAvmHAAACC0lEQVR42u2au0tDMRjF79ChY4eO/gEd/AMcOwmCo0OHDuri0sFBUEHwAYIODq7FolIUfBZfXKUOimipSBEV6uC7gwq6tEIHHzFHWpBiMcnNDakmcLb7ne/80ia5JbUsMyzr4eHJQxWiGmAUnvXoFN6mIpyytYCgISIC4cuKKAvaGZz3UtVTBb/r/CRniwKgttKv1MMrM3iAaoGqSEUqlZw7FZ39r9qfPEu90DPgNHwLVaFKEzcBykLvFiczX/ilgdsAZYiACECCwVwFAJTgDe+jemUxX53ICAOglhEAWXw8AA2MxmQwtEbubh65w6MGtax9kIkHIMhhTEbabXK0e8kcHs+ihqcHMrkGoEgGwAAYAANQUlfjEjneyZH3tw/idMADXvBUBrA4niGyBzyVAWzETqUDwFMZwFBog+Sfi9LCwwueShdxb3OCTPYfkNmRQ0eCB7zMLmQAag1geyZLHm/z5Pn+xZHgAS+lAPHhtPRtFJ7KADanzqQDwFMZwFhHUsprxPfXCXgqXQOjbVtfpydmzongAS+zCxmAWgOYHkqRtH3NJHzXu5uW9QGI9u5x7zSp9St9AETOAZy6Nf0J7K9c6LUGYn37zGtgLXrC8pvX7EJ/CqBOQ4A63kuOrEbhsyJXTGGNAMKiF31xDcLHnV619lS7I3ZZ6Nkj67LbT9VKNaBI6OX/F/+U+QS8HvXWQRVoPgAAAABJRU5ErkJggg==' }
]

/** 참조를 놓치면 GC 되어 아이콘이 사라진다. */
let tray: Tray | null = null

export function createTray(onOpen: () => void): void {
  const image = nativeImage.createEmpty()
  for (const icon of ICONS) image.addRepresentation(icon)
  tray = new Tray(image)
  tray.setToolTip('copy-manager')
  tray.on('click', onOpen)
}
