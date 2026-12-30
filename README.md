# copy-manager

Windows 11 `win+v`보다 더 많은 클립보드 기록을 한눈에 보고, 탐색 중 창이 닫히지 않도록 만든 개인용 데스크톱 클립보드 매니저입니다.

## 해결하려는 문제

- `win+v`는 창이 좁아 한 번에 보이는 기록이 적습니다.
- 화살표 탐색이나 스크롤바 조작 중 포커스를 잃으면 창이 닫힐 수 있습니다.
- 마우스 휠 없이 긴 기록을 탐색하기 어렵습니다.

copy-manager는 넓은 카드 그리드, 유지되는 창, 키보드 탐색과 창 내부 스크롤 리모컨으로 이 불편을 줄입니다.

## 주요 기능

- 카드 2~8열과 전체 UI 배율 75~150%
- `←→↑↓` 키보드 탐색, 검색, 전체/텍스트/이미지/링크/코드 필터와 현재 결과/최대 보유 개수 표시
- 클릭하면 복사, `Enter`·더블클릭하면 직전 앱에 붙여넣기
- 핀 항목 영구 보존과 기본 100개 히스토리(1~1000개 설정, 빠른 값 선택)
- 긴 기록은 화면 주변 카드만 그려 빠르게 탐색하며, 검색과 복사에는 텍스트 원문 사용
- 핀을 보존하는 중복 클립보드 일괄 제거
- 창 내부 플로팅 스크롤 리모컨(옵트인, 드웰 또는 클릭/홀드)
- 기본 `Ctrl+Alt+V` 전역 단축키, 항상 위 토글, 선택적 자동 숨김
- 단축키를 보조키 2개와 실행 키의 세 콤보박스로 설정하며, 다른 앱과 충돌하면 경고 후 기존 단축키 유지
- 9분할 창 배치와 드래그 위치 복원
- 화면 캡처 방지와 `safeStorage`/Windows DPAPI 기반 히스토리 암호화
- Windows 시작 시 자동 실행(옵트인, 패키징 앱에서만 적용)
- 왼쪽 사이드바 탭으로 구분한 설정(일반·창/표시·히스토리·리모컨·보안)

## 설치와 실행

### 패키징 앱

- 설치본: `release\copy-manager Setup 0.4.3.exe`
- 무설치본: `release\win-unpacked\copy-manager.exe`

코드 서명이 없어 첫 실행 시 SmartScreen 경고가 나타날 수 있습니다. 최신 공개 산출물은 [GitHub Releases](https://github.com/ai-blink/copy-manager/releases/tag/v0.4.3)에서 받을 수 있습니다.

### 개발 실행

```powershell
npm install
npm run dev
```

직접 실행하면 창이 바로 열립니다. 창을 닫은 뒤에는 알림 영역(트레이)의 copy-manager 아이콘을 클릭하거나 `Ctrl+Alt+V`를 눌러 다시 엽니다. Windows 시작 때 자동 실행되면 창 없이 시작합니다.

## 개발 명령

```powershell
npm run typecheck  # TypeScript strict 검사
npm test           # Vitest 전체 검사(Windows 클립보드 통합 검사 포함)
npm run build      # main/preload/renderer 번들
npm run test:clickable  # 숨긴 창에서 모든 버튼이 배율별로 눌리는지 확인(약 10분)
npm run dist       # Windows NSIS 설치본과 무설치본 생성
```

## 저장 위치와 보안

- 저장 위치: `%APPDATA%\copy-manager\`
- `clip-history.json`: `safeStorage`/Windows DPAPI 암호화
- `clip-images\`: 항목별 암호화 이미지 파일. 예전 형식은 저장 시 자동으로 이전되며 0.4.1 이하 공개 버전은 이 파일을 읽지 못합니다.
- `settings.json`: 핫키·토글 등 비민감 설정을 평문 저장
- 비밀번호 관리자처럼 복사한 앱이 Windows 관례에 따라 «기록 금지»로 표시한 항목은 저장하지 않습니다. 표시하지 않는 앱의 비밀번호는 저장될 수 있으니 직접 삭제하세요.
- 읽을 수 없는 파일은 지우지 않고 같은 폴더에 `.unreadable`이 붙은 이름으로 보관합니다.
- 화면 캡처 방지는 소프트웨어 캡처 노출을 줄이지만 RDP·일부 가상화 환경·물리 카메라까지 보장하지 않습니다.

## 현재 상태와 문서

- 최신 버전: `0.4.3`
- S1~S6 코드 구현과 자동 검증 완료
- GUI 수동 검증과 1주 실사용 평가는 진행 전/진행 중

변경 내역은 [CHANGELOG.md](CHANGELOG.md), 수동 검증 절차는 [notes/MANUAL-SMOKE.md](notes/MANUAL-SMOKE.md), 현재 개발 상태는 [rules/dev-context.md](rules/dev-context.md)를 참고하세요.

## 범위 밖

전역 시스템 스크롤 리모컨 · 클라우드 동기화 · 다국어 · `win+v` 강제 가로채기 · macOS/Linux

## 라이선스

**개인 사용 무료.** 개인이 비상업 목적으로 사용하는 것은 무료입니다.

회사·단체·의뢰 업무에서의 사용, 상업적 이용, 재배포·판매, 수정본 제작·배포는 제작자의 허가가 필요합니다. [ikseon@blinklabs.co.kr](mailto:ikseon@blinklabs.co.kr)로 이메일 주시면 협의합니다. 소스 코드는 참고용으로만 볼 수 있습니다.

Copyright © 2026 장익선(BlinkLabs). All rights reserved. 자세한 내용은 [LICENSE](LICENSE)(영문 원문이 우선)를 참고하세요.
