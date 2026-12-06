# N-TETRIS 🧱

넷마블 스타일의 **아이템 배틀 테트리스**를 모듈형 웹 게임 아키텍처로 구현한 프로젝트입니다.
하나의 거대한 `index.html` 대신 **공유 엔진(core) · 권위 서버(server) · Phaser 클라이언트(client)** 세 패키지로 분리되어 있으며, 로컬 1인 연습부터 최대 6인 실시간 대전까지 동작합니다.

**서버 없는 100% 정적 웹 모드**를 지원합니다. GitHub Pages 같은 정적 호스팅에 `packages/client/dist`만 올려도 `@ntetris/core` 엔진을 브라우저에서 직접 돌리는 `LocalRoomEngine`이 로비 → 방(1~6번 슬롯, 개인전/2:2/3:3) → 아레나 전체 흐름을 AI 봇과 함께 실행합니다. WebSocket 서버가 있으면 같은 클라이언트가 실시간 멀티플레이로 전환됩니다.

```
┌──────────────────────────────────────────────────────────────────────┐
│                          Browser (packages/client)                   │
│  ┌───────────────┐   ┌────────────────────┐   ┌───────────────────┐  │
│  │ Lobby / Room  │   │  Phaser Arena      │   │ HUD · Chat · Pad  │  │
│  │ (DOM)         │   │  6 boards + FX     │   │ (DOM)             │  │
│  └───────┬───────┘   └─────────┬──────────┘   └─────────┬─────────┘  │
│          └───────────────┬─────┴────────────────────────┘            │
└──────────────────────────┼───────────────────────────────────────────┘
                           │  WebSocket (JSON protocol)
┌──────────────────────────▼───────────────────────────────────────────┐
│                     Node.js server (packages/server)                 │
│   rooms · matchmaking · 60Hz authoritative loop · bots · chat        │
│   ┌──────────────────────────────────────────────────────────────┐   │
│   │         @ntetris/core  (deterministic engine, pure TS)       │   │
│   │  SRS · T-Spin · B2B · 7-bag · lock delay · garbage · items   │   │
│   └──────────────────────────────────────────────────────────────┘   │
└──────────────────────────────────────────────────────────────────────┘
```

`@ntetris/core`는 DOM도 타이머도 네트워크도 모릅니다. 같은 시드로 돌리면 브라우저와 Node가 **완전히 동일한 결과**를 내기 때문에, 서버는 권위(authoritative) 시뮬레이션을 하고 클라이언트는 연습 모드에서 동일한 엔진을 그대로 재사용합니다.

## 패키지

| 패키지 | 설명 |
| --- | --- |
| `packages/core` | 순수 TypeScript 테트리스 엔진. 4단계 SRS(공식 JLSTZ·I 킥 테이블), T-스핀(3코너)·B2B, 7-bag, 홀드, 락 딜레이(리셋 상한), 가비지 공격/상쇄, 8종 아이템(최대 8칸 FIFO), AI 배치 휴리스틱, DAS/ARR 입력 리피터, **브라우저용 `LocalRoomEngine`**, **넷마블 직급/승점(`rank.ts`)**, **프로필 스키마 검증(`persist.ts`)**, 공용 프로토콜 타입 |
| `packages/server` | Node.js + `ws` 권위 서버(선택 사항). 방 생성/입장/퇴장, 준비·시작, 60Hz 시뮬레이션과 20Hz 스냅샷, 팀 배정, 아이템 타겟팅, 봇 충전, 채팅 중계, 관전/탈락 처리 |
| `packages/client` | Vite + TypeScript + **Phaser 3** 클라이언트. 로비/방/아레나 UI, 6개 보드 렌더링, 파티클·화면 흔들림·배너, Web Audio 효과음, 키보드 + 터치 조작, 직급 배지·RP 표시, `localStorage` 자동 저장 |

## 게임 모드

| 구분 | 내용 |
| --- | --- |
| **아이템전** | 블록에 박힌 아이템을 줄 클리어로 획득해 상대에게 사용합니다. |
| **노아이템전** | 아이템 없이 순수 테트리스로 대전합니다. |
| **개인전** | 최대 6명, 모두가 적입니다. |
| **2:2 팀전** | 4명, 팀원끼리는 공격·아이템이 통하지 않습니다. |
| **3:3 팀전** | 6명, 팀 배정은 입장 순서대로 번갈아 이루어집니다. |
| **연습게임** | 탈락 후에도 매치가 진행 중이면 개인 연습 보드로 계속 플레이할 수 있습니다. 아이템은 자신·상대 누구에게도 적용되지 않습니다. |
| **오프라인(정적) 대전** | WebSocket 서버 없이 브라우저 `LocalRoomEngine` + AI 봇으로 로비 → 방 → 아레나 전체 흐름을 실행합니다. |

빈 자리는 시작 시 AI가 채워 6인 아레나를 완성합니다.

## 직급 시스템 (넷마블 스타일)

경기 결과에 따라 **RP(승점)** 가 오르내리고, RP가 직급 문턱을 넘으면 자동으로 **승급/강등**됩니다. 직급 배지는 로비, 방 슬롯, HUD, 결과 화면에 표시됩니다.

| 직급 | 필요 RP | 직급 | 필요 RP |
| --- | --- | --- | --- |
| 수습사원 | 0 | 부장 | 1,840 |
| 사원 | 120 | 이사 | 2,480 |
| 주임 | 300 | 상무 | 3,240 |
| 대리 | 560 | 전무 | 4,120 |
| 과장 | 900 | 부사장 | 5,120 |
| 차장 | 1,320 | 사장 | 6,240 |
| | | 회장 | 8,000 |

- 승리 시 기본 `+22 RP`에 줄 수 보너스(최대 +16), 1위 +8, 4인 이상 +4가 붙습니다.
- 패배 시 `-12 ~ -16 RP` 로 강등될 수 있습니다.
- 승/패/줄 수/경기 수가 함께 기록되며, RP는 0 아래로 내려가지 않습니다.
- 계산은 모두 `packages/core/src/rank.ts` 의 순수 함수(`applyMatchResult`, `rankProgress`)로 처리되어 브라우저와 테스트가 동일합니다.

## 자동 저장 (`localStorage`)

`packages/core/src/persist.ts` 의 스키마 검증을 거쳐 아래 항목을 자동 저장하고, 다음 접속 때 복원합니다.

- 닉네임
- 직급/RP/전적(승·패·줄·경기 수)
- DAS / ARR / 소프트 드롭 속도
- 음소거 / 음량
- 선호 모드(아이템전·노템전)와 선호 매치(개인전·2:2·3:3)

손상된 JSON, 범위를 벗어난 값, 알 수 없는 필드는 **예외 없이 기본값으로 복구**됩니다(`sanitizeProfile`). 사파리 프라이빗 모드처럼 저장소 자체가 막힌 경우에도 게임은 메모리 프로필로 계속 동작합니다.

### 프로필 암호화 저장 (AES-256-GCM)

저장되는 프로필은 브라우저 안에서 먼저 봉인된 뒤 `localStorage`에 들어갑니다(`packages/core/src/crypto.ts` 의 `ProfileCipher`).

- **AES-256-GCM** (Web Crypto) + 쓰기마다 새 96-bit IV → 암호문에 GCM 무결성 태그가 함께 붙습니다. 닉네임·직급·RP·설정 어느 한 바이트만 손봐도 복호화가 실패하고 기본값으로 복구됩니다.
- 열쇠는 앱 시크릿 + `location.origin` + 무작위 솔트(16바이트, 암호문과 함께 저장)로 **PBKDF2-SHA-256 12만 회** 유도합니다. origin과 저장 슬롯은 AAD로 묶여 있어 다른 사이트나 다른 슬롯으로 복사한 암호문도 열리지 않습니다.
- 기존 평문 프로필(`nt_profile_v1`의 JSON)과 예전 닉네임 캐시(`nt_name`)는 첫 로드에서 암호화 형식으로 **자동 마이그레이션**되고, 평문 닉네임 키는 삭제됩니다.
- `crypto.subtle` 을 쓸 수 없는 환경(비보안 컨텍스트·구형 브라우저)에서는 같은 봉투 형식의 XOR+FNV-1a 폴백으로 저장해 게임이 멈추지 않습니다. 이때 설정 패널은 🔒 대신 🛡️ 를 표시하고 "암호화"라고 주장하지 않습니다.

설정 패널 하단에는 현재 상태가 작은 배지로 표시됩니다: `🔒 프로필 암호화 저장 AES-256-GCM · Web Crypto`.

> 이 암호화는 **저장 데이터 보호(at-rest)** 입니다. 같은 origin에서 실행되는 코드는 같은 열쇠를 유도할 수 있으므로 사용자 비밀번호 수준의 보호는 아닙니다. 목적은 `localStorage`를 열었을 때 닉네임·직급·설정이 평문으로 보이지 않게 하고, 손으로 고친 값을 신뢰하지 않게(fail-closed) 만드는 것입니다.

## 정적 웹 배포 (GitHub Pages)

`packages/client/vite.config.ts` 는 `base: './'` 이므로 `/N-Tetris/` 하위 경로든 루트든 자산 경로가 깨지지 않습니다. 서버가 없으면 클라이언트가 자동으로 **오프라인 모드**로 전환되어 로비(채널·방 목록·방 만들기/입장) → 방(1~6 슬롯, 개인전/2:2/3:3, 시작) → 아레나 전체 흐름이 AI 봇과 함께 동작합니다. `?local=1` 쿼리로 처음부터 오프라인 모드를 강제할 수도 있습니다.

```bash
# 정적 빌드만 생성 (core → client)
npm run build:static
# 결과물: packages/client/dist  — 이 폴더를 정적 호스팅에 그대로 올리면 됩니다.
```

### GitHub Pages 배포 워크플로

[`ci/pages-workflow.yml`](ci/pages-workflow.yml) 을 `.github/workflows/pages.yml` 로 복사하면 `main` 푸시마다 자동 배포됩니다.

```bash
mkdir -p .github/workflows
cp ci/pages-workflow.yml .github/workflows/pages.yml
git add .github/workflows/pages.yml && git commit -m "ci: deploy static build to GitHub Pages" && git push
```

워크플로 구성: `actions/checkout@v4` → `actions/setup-node@v4` → `npm ci` → `npm run build -w @ntetris/core` → `npm run build -w packages/client` → `actions/upload-pages-artifact@v3`(`packages/client/dist`) → `actions/deploy-pages@v4`. 저장소 **Settings → Pages → Source** 를 **GitHub Actions** 로 지정해야 합니다.

> `packages/client` 가 `@ntetris/core` 를 import하므로 클라이언트 빌드 전에 core 빌드가 반드시 필요합니다. (워크플로에 포함되어 있음)

## 테트리스 버그 예방

클래식 테트리스·UI에서 자주 발생하는 문제를 엔진/클라이언트 양쪽에서 막고, `packages/core/test/bugs.test.ts` 로 회귀 테스트합니다.

- **락 딜레이 리셋 상한** — 이동·회전으로 최대 15회까지만 락 타이머를 리셋하고, 조각이 **새로운 최저 Y** 에 도달할 때만 리셋 예산을 회복합니다.
- **스폰/히든 버퍼** — 보드 위(버퍼 위)를 충돌 영역으로 취급해 킥이 조각을 보드 밖에 세우지 못하게 하고, 조각이 **보이는 필드 밖에서만** 잠기면 락아웃으로 처리합니다. 가비지가 스택을 필드 밖으로 밀어내면 보드를 건드리지 않고 즉시 탑아웃합니다.
- **키 고착 방지** — `window.blur`, `pagehide`, `visibilitychange`, `Esc` 채팅 전환, 게임오버/결과 화면, 방 나가기에서 DAS/ARR·소프트 드롭 입력을 즉시 해제합니다.
- **연습게임 격리** — 탈락 후 연습 보드는 별도 엔진에서 돌며, 연습 중 아이템 사용이 차단되고 연습에서 발생한 공격/아이템 이벤트는 라이브 플레이어에게 절대 라우팅되지 않습니다.
- **아이템 후 조각 검증** — `Q`(지진)·`S`(필드 스왑)·`+`(가비지) 등으로 보드가 바뀐 뒤 활성 조각이 잠긴 블록과 겹치면 위쪽 빈 공간으로 밀어내고, 불가능할 때만 스폰 위치로 재배치합니다.
- **타이머/씬 정리** — 방을 나가거나 재시작할 때 Phaser 게임과 씬의 Graphics·Text·Zone·ParticleEmitter·리사이즈 리스너를 모두 파괴해 중복 루프와 메모리 누수를 막습니다.
- **T-스핀 판정** — 중력 낙하는 플레이어 조작이 아니므로 `lastRot` 을 지우지 않아, 회전 후 낙하해도 T-스핀이 정상 인정됩니다.

## 테트리스 규칙

- **SRS(Super Rotation System)** — 4개 회전 상태와 JLSTZ·I 전용 5단계 월킥 테이블을 시계/반시계 모두 적용.
- **T-스핀** — 3코너 규칙, 앞쪽 코너 2개가 막히면 풀 T-스핀, 1개면 미니(마지막 킥이 5번째 오프셋이면 풀로 승격).
- **Back-to-Back** — 테트리스·T-스핀 등 난이도 기술 연속 시 점수 ×1.5, 공격 +1.
- **콤보** — 연속 클리어 시 공격 +1~+4, 점수 50 × 콤보 × 레벨.
- **7-Bag** — 7종을 한 번씩 섞어 뽑는 시드 기반 난수.
- **락 딜레이** — 바닥 접촉 후 500ms, 이동·회전으로 최대 15회 리셋.
- **고스트 / 홀드 / 넥스트 5개**.

### 점수

| 동작 | 점수 |
| --- | --- |
| 싱글 / 더블 / 트리플 | 100 / 300 / 500 |
| 테트리스 | 800 |
| T-스핀 싱글 / 더블 / 트리플 | 800 / 1200 / 1600 |
| T-스핀 미니 | 200 (더블 400) |
| B2B | ×1.5 |
| 콤보 | 50 × 콤보 × 레벨 |
| 소프트 / 하드 드롭 | 1점 / 2점 (칸당) |

### 공격(가비지)

| 공격 | 가비지 |
| --- | --- |
| 2줄 / 3줄 | 1 / 1 |
| 4줄 (테트리스) | 3 |
| T-스핀 싱글 / 더블 / 트리플 | 2 / 4 / 6 |
| T-스핀 미니 | 1 |
| B2B | +1 |
| 콤보 (2연속부터) | +1 ~ +4 |

받은 가비지는 대기열에 쌓였다가 **다음 줄 클리어의 공격력으로 상쇄**되고, 남은 양만 상대에게 전달됩니다. 상쇄되지 않은 대기 가비지는 다음 블록이 고정될 때 올라오며, 보드 옆 게이지로 표시됩니다.

## 아이템 8종

줄 클리어 시 그 줄에 박혀 있던 아이템이 **FIFO 큐(최대 8칸)** 에 쌓이고, 항상 **가장 왼쪽(가장 오래된) 아이템**부터 사용합니다.

| 코드 | 이름 | 효과 |
| --- | --- | --- |
| `+` | 줄 추가 | 대상 필드에 방해 줄 2줄 |
| `C` | 줄 삭제 | 대상 필드의 가장 아래 줄 제거 |
| `B` | 폭탄 | 하단에서 가장 많이 찬 4×4 칸 폭파 |
| `R` | 랜덤 제거 | 블록 8칸 무작위 제거 |
| `G` | 중력 정리 | 블록을 아래로 압축 |
| `Q` | 지진 | 모든 줄을 좌우로 1칸 흔들기 |
| `S` | 필드 스왑 | 나와 대상의 필드 교환 |
| `X` | 정화 | 상대: 아이템 큐 제거 / 나: 대기 가비지 정화 |

## AI 상대

블록이 나올 때마다 **가능한 모든 회전 × 모든 가로 위치**를 시뮬레이션하고, `완성 줄 수 · 전체 높이 · 구멍 · 높이 편차 · 최대 높이`를 조합해 최적 위치를 고릅니다. 사람처럼 생각 시간을 두고 한 칸씩 움직인 뒤 하드 드롭하며, 12% 확률로 2순위 배치를 선택해 완벽하지 않은 상대처럼 플레이합니다.

## 조작

### 키보드

| 키 | 동작 |
| --- | --- |
| `←` / `→` | 좌우 이동 (DAS/ARR 자동 반복) |
| `↑` 또는 `X` | 시계 방향 회전 |
| `Z` | 반시계 방향 회전 |
| `↓` | 소프트 드롭 (누르고 있으면 반복) |
| `Space` | 하드 드롭 |
| `Shift` / `C` | 홀드 |
| `1` ~ `6` | 가장 왼쪽 아이템을 **해당 번호 플레이어**에게 사용 |
| `Insert` / `Home` / `PageUp` | 각각 1 / 2 / 3번 플레이어에게 사용 |
| `Delete` / `End` / `PageDown` | 각각 4 / 5 / 6번 플레이어에게 사용 |
| `D` | 가장 왼쪽(가장 오래된) 아이템 버리기 |
| `Esc` | **채팅 입력 ↔ 게임 보드 포커스 전환** |

채팅 입력에 포커스가 있을 때는 `d`, `1~6` 등이 게임 동작이 아니라 **글자로 입력**됩니다. `Esc`를 다시 누르면 게임으로 돌아옵니다.

### 터치 (모바일)

- 하단 패드: `↺` 반시계 · `◀` `▶` 이동(누르고 있으면 DAS/ARR) · `▼` 소프트 드롭 · `↻` 시계 · `HOLD` · `HARD DROP`
- 아이템 바: 6개 슬롯 표시, **상대 미니 보드나 `1~6` 타겟 알약을 탭**하면 가장 왼쪽 아이템을 그 플레이어에게 사용, `D 버리기` 버튼으로 폐기
- 채팅: 우측 상단 `💬` 버튼으로 드로어를 열고 닫습니다 (보드를 가리지 않음)
- 세로 화면에서는 상대 5개 미니 보드가 **상단 스트립**으로, 가로/데스크톱에서는 우측 2열 그리드로 배치됩니다.

## 실행 방법

```bash
# 1) 의존성 설치 (Node 20+)
npm install

# 2-A) 한 번에 빌드하고 서버로 실행 (클라이언트 정적 파일도 함께 서빙)
npm run build
npm start                 # http://localhost:3000

# 2-B) 개발 모드 (HMR)
npm run dev:server        # ws://localhost:3000
npm run dev:client        # http://localhost:5173 (Vite dev server, /ws 프록시)
```

- 서버 포트는 `PORT` 환경 변수로 변경할 수 있습니다 (`PORT=8080 npm start`).
- `npm start`는 `packages/client/dist`를 정적 서빙하므로, 빌드 후에는 단일 포트로 게임 전체가 동작합니다.
- 정적 호스팅(GitHub Pages 등)에 `packages/client/dist`만 올려도 **로비 → 방 → 아레나 전체가 오프라인 엔진 + AI로 동작**합니다. 멀티플레이는 WebSocket 서버가 필요합니다.

### 멀티플레이 확인

1. 두 개 이상의 브라우저 탭에서 접속합니다.
2. 한쪽에서 **방 만들기** → 모드/매치 선택 → 생성.
3. 다른 쪽에서 방 목록의 **입장** → 양쪽 모두 **준비** → 방장이 **시작**.
4. 팀전은 `2:2`(4명) / `3:3`(6명) 인원이 맞아야 시작되며, 빈 자리는 AI가 채웁니다.

## 테스트

```bash
npm test                      # core 단위 테스트 (vitest, 99 tests · 암호화/마이그레이션 포함)
node packages/server/test/smoke.mjs   # 서버 E2E 스모크 (빌드 후)
```

- `packages/core/test/*.test.ts` — SRS 킥/회전, T-스핀(미니·풀·킥 승격), 7-bag 시드 결정성, 라인 클리어·점수·B2B·콤보, 아이템 효과, 가비지 상쇄, 락 딜레이, 홀드, 스냅샷 인코딩, AI 시뮬레이션, **직급/승점·프로필 스키마 복구**, **LocalRoomEngine 슬롯/팀/연습 격리**, **버그 예방(락 리셋 상한·버퍼·아이템 후 조각 검증)**.
- `packages/server/test/smoke.mjs` — 실제 서버를 띄워 두 클라이언트가 방을 만들고 입장·준비·시작한 뒤, 입력으로 보드를 쌓고 채팅·타겟 지정·퇴장까지 검증합니다.

### GitHub Actions

CI 정의는 `.github/workflows/ci.yml` 이며 `npm ci → core build → typecheck → test → build → 멀티플레이 스모크` 순서로 실행됩니다.
정적 배포는 [`ci/pages-workflow.yml`](ci/pages-workflow.yml) 을 `.github/workflows/pages.yml` 로 복사해 사용하세요.

> **권한 안내** — 저장소에 연결된 GitHub App에 `workflows` 권한이 없어 이 파일은 자동 푸시되지 않았습니다.
> 동일한 내용이 [`ci/github-workflow.yml`](ci/github-workflow.yml) 에 있으니, 그대로 `.github/workflows/ci.yml` 로 복사해 커밋하거나
> GitHub App 설치 권한에서 **Workflows** 를 허용하면 CI가 활성화됩니다.

## 프로토콜

WebSocket(`/ws`) 위에서 JSON 메시지를 주고받습니다 (`packages/core/src/protocol.ts`).

- 클라이언트 → 서버: `hello`, `listRooms`, `createRoom`, `joinRoom`, `leaveRoom`, `ready`, `start`, `input`, `useItem`, `discardItem`, `setTarget`, `chat`, `ping`
- 서버 → 클라이언트: `welcome`, `rooms`, `room`, `start`, `snapshot`, `effects`, `chat`, `finished`, `error`, `pong`

서버는 60Hz로 각 플레이어의 엔진을 틱하고 20Hz로 압축 스냅샷(보드는 문자열, 아이템은 희소 배열)을 브로드캐스트합니다. 모든 공격·아이템 판정은 서버에서만 이루어집니다.

## 파일 구조

```
packages/
  core/
    src/{types,pieces,rng,board,scoring,garbage,items,tspin,engine,ai,input,protocol,rank,crypto,persist,local-room,index}.ts
    test/{srs,tspin,bag,clear,items,engine,rank,crypto,persist,local-room,bugs}.test.ts
  server/
    src/{index,room}.ts
    test/smoke.mjs
  client/
    index.html
    src/{main,net,scene,hud,input,local,profile,audio,types}.ts
    src/styles.css
.github/workflows/ci.yml
ci/github-workflow.yml
ci/pages-workflow.yml
```

## 브라우저 지원

Chrome / Edge / Safari / Firefox 최신 버전. Phaser 3(WebGL, 미지원 시 Canvas 폴백), `pointerdown` 기반 터치, `100dvh`·`env(safe-area-inset-*)` 대응.
