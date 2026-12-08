# 오락실 파인더 — API 명세

> 작성일: 2026-08-25 · **2026-12-03 갱신 — 라우트 70개 / 핸들러 104개 전부**(12-03 이용 통계 2개 · RESTful 점검 — 11-29 빠졌던 21개 채움 · 경로 바꿈, 11-30 쪽 나누기 규칙 · 운영 알림 · 이모티콘 관리 경로)
> 라우트를 더하면 이 문서에도 적으세요 — `tests/api-spec-coverage.test.ts` 가 빠진 경로를 잡습니다.
> 출처: `app/api/` 전 라우트 전수 조사, [오락실파인더_기획서.html](../../오락실파인더_기획서.html)

## 에러 응답 계약 (2026-09-11 정규화)

실패 응답은 **어떤 경로로 나가도** 이 모양입니다. 클라이언트가 전부 이걸 전제로 씁니다.

```ts
const data = await res.json();
if (!res.ok) setError(data.error ?? '기본 문구');
```

```json
{ "error": "사람이 읽는 한 문장" }
{ "error": "입력한 내용을 다시 확인해 주세요", "details": ["닉네임은 2자 이상으로 써 주세요"] }
```

문구는 [DESIGN-GUIDE.md](DESIGN-GUIDE.md) 를 따릅니다. 해요체, "무슨 일 + 할 일", 내부 이름 없이.
`details` 도 화면에 그대로 뜨므로 필드 이름(`nickname:`)을 앞에 붙이지 않습니다 (2026-09-29 부터,
`lib/validation.ts` formatIssues). 어느 칸인지가 필요한 곳(가입)은 `field` 를 따로 줍니다.

| 상태 | 언제 | 만드는 곳 |
|---|---|---|
| 400 | 경로 id 가 잘못됨 | `badId()` |
| 400 | 본문이 JSON 이 아님 | `badJson()` |
| 400 | 스키마 위반 (+`details`) | `invalid(parsed.error)` |
| 401 | 세션이 없음 | `needLogin()` |
| 404 | 대상이 없음 | `notFound('오락실을 찾을 수 없어요. 지워졌을 수 있어요')` |
| 409 | 상태가 어긋남 (중복 리뷰 등) | `fail(409, '…')` |
| 500 | 그 밖의 모든 예외 | `handle()` 이 자동으로 |

전부 `lib/api-errors.ts` 에 있습니다. 라우트마다 다시 쓰지 마세요. 정규화 전에는
`'잘못된 id 입니다'` 13곳 · `'JSON 본문을 파싱할 수 없습니다'` 19곳 ·
`'입력값이 올바르지 않습니다'` 17곳 · `'로그인이 필요합니다'` 11곳이었고,
`parseId` 가 7곳에 재정의돼 있었습니다. (2026-09-29 에 이 문구들은 모두 해요체로 바뀌었습니다 — 아래 §1-2.)

### 500 은 원인을 말하지 않습니다

본문은 늘 같은 문구이고 실제 원인은 **서버 로그로만** 갑니다. 스택·SQL·연결 문자열이
화면으로 새면 그게 정찰 자료입니다. 사용자가 고칠 수 있는 잘못(입력값·권한·중복)만
구체적으로 말합니다.

### 요청 ID (2026-11-29)

모든 `/api/*` 응답에 `x-request-id` 헤더가 붙고, 500 본문에는 같은 값이 `requestId` 로 실립니다.

```json
{ "error": "잠깐 문제가 생겼어요. 조금 뒤에 다시 시도해 주세요", "requestId": "3f1c…" }
```

그 요청 안에서 찍힌 서버 로그(`lib/log.ts`)에도 같은 값이 붙으므로, 사용자가 알려 준 번호 하나로
그 요청의 로그를 통째로 뽑습니다 (`deploy/README.md` §2-2). 요청에 `x-request-id`(영문·숫자·`._-`
8~64자)가 실려 오면 새로 만들지 않고 그대로 이어 씁니다 — 앞단 프록시의 로그와 같은 열쇠가 됩니다.
만드는 곳은 `handle()` 입니다(`lib/api-errors.ts`).

### ✅ 모든 라우트가 `handle()` 을 거칩니다 (2026-10-08 · 테스트가 지킴)

예전에는 7개만 감싸 나머지가 예외 때 **본문 없는 500** 을 냈습니다. 10-08 Prisma 2차 병합으로 전부 감쌌고,
`tests/architecture.test.ts` 가 `export function GET` 꼴(감싸지 않은 핸들러)을 막습니다.

---


## 0. 공통 규약

- 모든 라우트: `runtime = 'nodejs'`, `dynamic = 'force-dynamic'` (예외: `/api/uploads/[id]`는 runtime만, `/api/chat`은 `maxDuration = 120` 추가)
- JSON 본문 파싱 실패 → `400 {error: '보낸 내용을 읽지 못했어요. 새로고침한 뒤 다시 시도해 주세요'}`
- zod 검증 실패 → `400 {error: '입력한 내용을 다시 확인해 주세요', details: string[]}` (`/api/account*`는 `{error: details[0]}`, `/api/auth/signup` 은 `{error: details[0], details, field}`)
- 경로 id 불량 → `400 {error: '찾는 대상을 알 수 없어요. 주소를 다시 확인해 주세요'}`
- **관리자 게이트**: `requireAdmin(request)` — 세션 쿠키를 읽고 DB에서 `is_admin`을 **재조회**(권한 회수 즉시 반영). 관리자-또는-소유자 판정은 `isAdminRequest(request)`.
- 인증: 서명된 세션 쿠키 `arcade_session` (scrypt 해시, `sealPayload` 서명 토큰).
- **대상은 경로에, 고르는 값은 쿼리에** (2026-11-29 RESTful 점검): 다루는 자원 · 하위 자원의 id 는 경로 칸입니다 —
  `DELETE /api/posts/:id/comments/:commentId` · `PUT /api/favorites/:arcadeId` · `PATCH /api/admin/reports/:targetType/:targetId`.
  쿼리는 **보는 방식**(쪽 · 거르기 · 돌려받을 화면 `commentOffset`)에만 씁니다. 예전의 `?commentId=` · `?reviewId=` ·
  `?arcadeId=` · `?playerId=` · 본문의 id 는 모두 경로로 옮겼습니다. 한 사람에 하나뿐인 것(내 리뷰 · 내 채보 평가 ·
  내 투표)은 세션이 대상을 정하므로 id 없이 `DELETE /api/arcades/:id/reviews` 그대로입니다.
- **GET 은 아무것도 바꾸지 않습니다**: 미리 불러오기 · 메일 보안 검사 · 로봇이 마음대로 보내는 요청이라, 쓰기나 비용(모델 호출)은 POST 로만.
  2026-11-29 에 메일 인증(`GET` 이 토큰을 쓰던 것)과 리뷰 AI 요약(`GET` 이 모델을 부르던 것)을 나눴습니다.
- **관리자 처리는 `PATCH {action}`** 을 그 항목 경로에 — 신고 묶음 · 정보 고침 제보 · AI 추정. 버리기만 하는 것은 `DELETE`.
- **쪽 나누기는 한 가지** (2026-11-30 · `lib/paging.ts`): 쪽으로 나눠 주는 목록은 `?limit=&offset=`(limit 은 상한이 있고 offset 은 0 부터)을 받고 `{<목록>, total, hasMore, limit, offset}` 으로 답합니다(limit · offset 은 서버가 다듬은 값). 지금 이 모양인 것: `GET /api/posts` · `GET /api/admin/emoticons`.
  일부러 다른 것 — **최근 N건 피드**(`/api/reports` · `/api/arcades/:id/reports`)는 `limit` + `sinceHours` 만(4시간이면 사라지는 값이라 다음 쪽이 없음) · **통째로 주는 목록**(오락실 — 지도에 전부 그림 · 참조 목록 · 관리자 검수 목록은 상한만) · **글 안의 댓글 쪽**은 `commentOffset`(글 자체 필드와 갈라 읽으려고 이름에 comment). 잘못된 값은 400 이 아니라 기본값입니다 — 목록 화면은 늘 떠야 합니다.
- **DELETE 의 응답**: 지운 뒤 화면이 다시 그릴 것이 있으면 `200` + 그 상태(`{post}` · `{reviews, arcade}` · `{arcadeIds}`), 없으면 `204`.
- **신원은 오직 세션**: 쓰기는 `requirePlayer(request)`(비로그인 `401 {error: '로그인한 뒤 다시 시도해 주세요'}`), 개인 표시가 섞인 읽기는 `sessionPlayerId(request)`(비로그인 = `null`). **본문·쿼리의 `playerId` 는 어디서도 읽지 않습니다** — 스키마에 없어 zod 가 버립니다(`lib/validation.ts` 머리말). 제보만 로그인 없이 받고 그때 `playerId = null` 입니다.

---

## 1. 오락실 (Arcades)

### `GET /api/arcades`
목록/검색. 인증 불요.

| 쿼리 | 의미 |
|---|---|
| `q` | 이름·주소 검색. 최대 8토큰으로 분해해 각 토큰을 이름·주소에 ILIKE, AND 결합("홍대 짱" → "짱오락실 홍대점" 매칭) |
| `machines=1,3` | 나열된 기종을 **모두** 보유한 곳만 (AND 필터) |
| `lat` `lng` `radius` | 반경(km) 검색 — SQL haversine. 좌표가 있을 때만 radius 적용, 응답에 `distanceKm` 포함. radius 는 최대 5.5(화면 반경 1~5km + 여유 0.5) — 넘으면 5.5 로 줄입니다 |

응답 `200 {arcades: Arcade[]}`. `LIMIT` 없음(942행 307KB 전체 반환 — 프런트 `fullListRef` 재사용 설계, 부하 리포트 '남은 것' 참조).

### `POST /api/arcades` — 관리자 전용
본문 `arcadeInputSchema`: `{name, address, lat, lng, openTime, closeTime, is24h, phone, note, machines: [{machineId, cabinets: [{condition: 1~5|null}]}]}` — 기체 수 = `cabinets.length`.
`201 {arcade}` · `401/403`(관리자 아님). 크라우드소싱은 제보·리뷰 위에서 돌고 기준 레코드(이름·주소·좌표)는 자유 편집 불가라는 설계.

### `GET /api/arcades/[id]` → `200 {arcade}` | `404`
### `PUT /api/arcades/[id]` — 관리자 전용. POST와 동일 스키마. 보유 기종·기체 재작성 — **자동 반영된 보유 제보를 되돌릴 수 있는 유일한 경로**. `200 {arcade}` | `404`
### `DELETE /api/arcades/[id]` — 관리자 전용. `204` | `404`. 제보·리뷰 CASCADE.

### `GET /api/arcades/[id]/reports`
`?limit`(기본 30, 상한 200). `200 {reports: MachineReport[]}`.

### `POST /api/arcades/[id]/reports`
본문 `reportInputSchema`: `{kind: 'presence'|'absence'|'queue'|'condition', machineId, cabinetId?, waitCount?, condition?, comment?}` — 종류별 필수 필드는 스키마+DB CHECK 이중 강제.

| 상태 | 의미 |
|---|---|
| `201 {report, outcome, support: {count, threshold}, arcade}` | 성공. 갱신된 `arcade` 동봉 — 임계값 도달 시 보유 기종이 그 순간 바뀌므로 |
| `404` | 오락실 없음 · 기종 목록에 없는 `machineId`. 오락실은 미리 확인하지 않고 저장하며 알아냅니다(2026-11-24) — 그래서 없는 오락실에 보낸 제보도 시도 횟수(429)에는 셉니다 |
| `409` | `MachineNotAtArcadeError` / `CabinetNotFoundError` — "입력이 틀렸다"가 아니라 "화면이 낡았다"는 뜻 |

### `GET /api/arcades/[id]/reviews` → `200 {reviews}`
### `POST /api/arcades/[id]/reviews`
`{rating: 1~5, body?}` (로그인 필요 `401`) — **1인 1리뷰 UPSERT**(평점 물타기 차단). `201 {review, reviews, arcade}`(평점 캐시 변경으로 arcade 동봉) | `404`.
### `DELETE /api/arcades/[id]/reviews` → `200 {reviews, arcade}` | `401` | `404` — 세션 주인의 리뷰
### `DELETE /api/arcades/[id]/reviews/[reviewId]` — 관리자 전용 → `200 {reviews, arcade}` | `403` | `404`
남의 리뷰를 번호로 지웁니다. 2026-11-29 에 `?reviewId=` 에서 경로로 옮김.

### `GET /api/arcades/[id]/reviews/summary` — 저장된 리뷰 AI 요약만 (모델을 부르지 않음)
`200 {summary}` · `200 {summary: null, reason: 'not-enough', reviewCount, min}` · `200 {summary: null, reason: 'missing' | 'stale', reviewCount}`(만들 수 있음 → 화면이 이어서 POST) · `404`. 로그인 불요.
### `POST /api/arcades/[id]/reviews/summary` — 요약을 (다시) 만들어 저장
이미 최신이면 모델을 부르지 않고 그것을 `200 {summary}`. 하루 전체 상한(`REVIEW_SUMMARY_LIMIT_GLOBAL`, 기본 200) → `503 {reason: 'limit'}` + `Retry-After` · 키 없음 `503 {reason: 'unavailable'}` · 모델 실패 `502 {reason: 'failed'}`. 2026-11-29 에 GET 에서 나눔.

### `GET /api/arcades/[id]/guesses` → `200 {guesses}` — AI 보유 기종 추정(검수 전). 로그인 불요
### `POST /api/arcades/[id]/guesses` — 이 한 곳을 지금 검색해 추정을 만듦
누구나 하루 1회(`guess:<ip>`) · 전체 하루 상한. 이미 추정한 곳이면 다시 검색하지 않고 그대로(관리자는 다시 돌림). `200 {guesses}` · `429` · `502`(모델 실패).

### `POST /api/arcades/[id]/info-reports` — "정보가 달라요" (로그인 필요 · migrate-087)
`{kind: closed|moved|hours|other, hoursText?, detail?}` → `201` | `404` | `429`(계정당 시간 상한 · lib/write-limits.ts).

---

## 2. 제보 (전국)

### `GET /api/reports`
전국 피드. `arcadeId` · `machineId` · `kind=queue,condition`(쉼표 목록) · `sinceHours`(**생략 = 시간 조건 없음**) · `limit`(기본 50, 상한 200).
`200 {reports, settings}` — `settings`는 `report_settings` 행(유효기간·임계값).
부수효과: 조회 시 `purgeExpiredQueueReports()` 실행 — 스케줄러가 없어 읽기/쓰기에서 만료 대기 제보를 **행째 삭제**.

### `DELETE /api/reports/[id]` — 관리자 전용
제보엔 수정 경로가 없어 장난 제보·메모 속 개인정보 제거의 유일한 수단. 작성자에겐 의도적으로 미개방(철거 임계값을 채운 뒤 증거를 지우는 악용 차단). `204` | `404`. 삭제해도 `arcade_machines`는 **되돌리지 않음**.

---

## 3. 인증 (Auth)

### `POST /api/auth/login`
`{nickname, password}`. 순서: 레이트리밋(`429`, 남은 분 포함) → 파싱 → 관리자 비밀번호 미설정 `503` → `ensureAdminAccount()` → `authenticate()`.
실패 → `401 {error: '아이디나 비밀번호가 맞지 않아요. 다시 확인해 주세요'}` — 닉네임 존재 여부를 탐지할 수 없게 단일 메시지. 성공 → `200 {user}` + 세션 쿠키.

### `POST /api/auth/signup`
`{nickname, password, passwordConfirm}`. 레이트리밋 키를 로그인과 **분리**(`signup:` 접두 — 남의 가입 실패가 기존 사용자를 잠그면 안 됨). 중복 닉네임·이메일 → `409 {error, field}`(의도적으로 숨기지 않음 — 숨기면 가입 자체가 불가능). 400·409 의 `field`(`nickname` · `email` · `password` · `passwordConfirm` · `termsAccepted`)는 가입 화면이 **그 칸을 묻는 단계로 되돌아가는** 데 씁니다(가입은 4단계 — `components/SignupForm.tsx`). 성공 → `201 {user}` + 세션 쿠키(가입 즉시 로그인).

### `POST /api/auth/logout` → `200 {user: null}` + 쿠키 삭제

### `GET /api/auth/session`
쿠키를 읽고 DB에서 닉네임·`is_admin`을 재조회. `200 {user}` | `{user: null}`. 계정이 사라졌으면 쿠키도 삭제.

### `GET /api/auth/nickname` → `200 {nickname, pending}` | `401`
### `POST /api/auth/nickname`
`{nickname, password?, passwordConfirm?}`. `nickname_pending`인 계정만 통과. `401 gone`(쿠키 삭제) · `409 settled/reserved/중복`. 비밀번호는 닉네임 성공 **후** 설정(409면 아무것도 안 바뀜). 성공 시 세션 쿠키 재서명(토큰에 닉네임이 들어 있으므로) → `200 {user}`.

### `GET /api/auth/oauth/[provider]?next=…` — OAuth 시작
제공자·자격증명 검증 실패 시 `/login?error=unconfigured`로 복귀(제공자 에러 페이지로 안 보냄). `newStateSecrets(pkce)` 생성 후 서명된 state 쿠키(`httpOnly` · `sameSite: lax` — strict는 복귀 내비게이션에서 쿠키 소실 · TTL 600초) 설정, 제공자 인가 URL로 `302`.
- Google·카카오는 **PKCE(S256)**, 셋 다 OAuth 2.0 인가 코드 흐름 — 차이는 주소와 프로필 JSON 모양뿐이라 라우트 한 벌이 처리(기획서).

### `GET /api/auth/password-reset` → `200 {available, contactEmail}` — 지금 메일로 찾을 수 있는지
### `POST /api/auth/password-reset` — `{identifier}`(아이디나 이메일) → 늘 `200 {ok: true}`
있는 계정인지 알려 주지 않습니다(계정 존재 탐색 방지). 사람 · 주소별 시간 상한(`429`).
### `POST /api/auth/password-reset/check` — `{token}` → `200 {status}`(ok · invalid · expired · used · changed). 아무것도 바꾸지 않음
### `POST /api/auth/password-reset/confirm` — `{token, password, passwordConfirm}` → `200` | `400` | `409`(이미 쓴 · 만료된 링크)
토큰을 GET 쿼리로 받지 않는 이유: 서버 · 프록시 접근 로그에 주소째 남습니다.

### `GET /api/auth/verify?token=…` — 옛 인증 메일 링크 → `/verify-email?token=…` 로 `307` (**아무것도 바꾸지 않음**)
### `POST /api/auth/verify` — `{token}` → 확인 도장
`200 {status: 'ok' | 'used'}` · `400 {status: 'invalid'}` · `410 {status: 'expired'}` · `409 {status: 'changed'}`(보낸 뒤 주소가 바뀜). 로그인 불요(링크가 증명).
2026-11-29 까지는 메일 링크가 GET 이고 열자마자 확인했습니다 — 메일 보안 검사가 링크를 미리 열면 사용자가 누르기 전에 확인이 써졌습니다. 지금 메일 링크는 화면(`/verify-email?token=`)이고 버튼이 POST 를 보냅니다.
### `GET /api/auth/verify/resend` → `200 {email, verified, mailConfigured, masked}` | `401` — 지금 상태
### `POST /api/auth/verify/resend` — 확인 메일 한 통 더 → `200 {sent: true, email}` | `401` | `409`(이메일 없음 · 이미 확인함) | `429` | `502`(발송 실패)

### `GET /api/auth/oauth/[provider]/callback`
3중 검증: state 쿠키 존재 · `state.n === ?state` · `state.p === provider`(세 번째가 없으면 카카오 시작 흐름을 네이버 콜백으로 밀어 넣을 수 있음). `next`는 **오직 봉인된 쿠키에서만**(콜백 쿼리 불신). `exchangeCode → fetchProfile → linkOAuthAccount`. 첫 로그인이면 `/welcome?next=…`, 아니면 `next`로 리다이렉트 + 세션 쿠키. 모든 실패는 `/login?error=<code>`로 수렴, 상세는 `console.error`에만(공격자에게 진행 단계 비노출).

---

## 4. 계정 (Account)

### `GET /api/account` → `200 {nickname, hasPassword}` | `401`
### `PUT /api/account`
`{currentPassword?, nickname?, newPassword?, newPasswordConfirm?}` (닉네임/새 비밀번호 중 하나 필수).
비밀번호 있는 계정: 계정별 레이트리밋 키(`account:{playerId}`, `429`) → `currentPassword` 필수(`400`) → 검증 실패 `403`. OAuth 전용 계정: 검증 생략하되 첫 비밀번호 설정 필수. 닉네임 먼저, 비밀번호 나중(409면 무변경). 성공 시 쿠키 재서명 → `200 {user}`.

### `DELETE /api/account/sessions` — 다른 기기에서 모두 로그아웃 → `200 {user}` | `401`
세대 번호(`token_epoch`)를 올려 다른 쿠키를 모두 무효로 하고, 이 기기에는 새로 서명한 쿠키를 줍니다.

### `POST /api/account/verify`
`/account` 화면 게이트. `{password}` → `200 {ok: true}` | `401`/`403`/`429`. PUT과 **레이트리밋 키 공유**(이 라우트로 잠금 우회 불가). 성공해도 서버에 아무것도 남기지 않는 **무상태** 설계(PUT이 다시 검증).

---

## 5. 게시판 (Posts)

### `GET /api/boards` → `200 {boards, categories}` — 글 0개인 게임도 포함(아니면 새 게임이 첫 글을 받을 수 없음)

### `GET /api/posts`
`machineId`(없음 = 전체 탭) · `category` · `sort=recent|popular`(popular = 추천 ≥ 5) · `limit`(기본 20, 상한 100) · `offset`. 내 추천 여부는 세션에서 옵니다.
`200 {posts, notices, total, hasMore, limit, offset}` — `notices`는 탭·말머리·정렬과 무관하게 고정(최신 5), `posts`와 중복 없고 `total`에 **불포함**.

### `POST /api/posts`
`postInputSchema`: `{machineId|null, category, title, body?, bodyDoc?}` (로그인 필요 `401`) — `bodyDoc`은 zod가 아닌 `normalizeDoc`이 단독 검증(재귀 화이트리스트 중복 방지). **`noticeGuard`** 통과 필요. `201 {post}` · FK 위반 → `400 {error: '말머리 또는 게임을 다시 확인해 주세요'}`(500 아님).

> **noticeGuard** (`app/api/posts/notice-guard.ts`): 말머리가 `notice`면 세션 쿠키로 관리자 확인 → 아니면 `403`. 작성자가 세션 주인이므로 "남의 이름으로 공지" 는 성립하지 않습니다(예전에는 본문의 `playerId` 가 작성자라 그 대조가 필요했습니다).

### `GET /api/posts/[id]`
`?view=1`(조회수 증가 — 첫 열람에만) · `?commentOffset`(서버가 범위로 클램프, 실제 사용값이 `post.commentOffset`으로 회신). `200 {post}` | `404`.

### `PUT /api/posts/[id]`
POST와 동일 스키마 + `noticeGuard` 재실행("일반 글로 쓰고 말머리만 공지로 바꾸기" 경로 차단). 소유자 아님 → `403`. `200 {post}` | `404` | FK `400`.

### `DELETE /api/posts/[id]`
관리자(`isAdminRequest`) → 남의 글 삭제 가능. 일반 사용자 → 본인 글만(`403`), 비로그인 `401`. `204` | `404`. **수정은 관리자에게도 미개방** — 삭제는 중재, 남의 이름으로 고쳐 쓰기는 아님.

### `PUT /api/posts/[id]/like` · `DELETE /api/posts/[id]/like?commentOffset=`
켜기/끄기를 나눈 **멱등** 쌍입니다. 토글은 재전송·두 번 탭에 뒤집혀 인기글 정렬이 조용히 틀어집니다. `PUT` 본문 `{commentOffset?}` 은 생략 가능(보고 있던 댓글 페이지 유지용). `200 {liked, post}` | `401` | `404`.

### `POST /api/posts/[id]/comments`
`{body}` (로그인 필요 `401`). 갱신된 글 전체를 **막 쓴 댓글이 보이는 페이지**(`lastCommentOffset`)로 반환. `201 {post}` | `404`.

### `DELETE /api/posts/[id]/comments/[commentId]?commentOffset=`
본인 또는 관리자 — 둘 다 근거는 세션입니다. `commentOffset` 은 지울 대상이 아니라 돌려받을 댓글 쪽이라 쿼리입니다(2026-11-29 에 `?commentId=` 를 경로로). 결과 null → 관리자 `404`(댓글 없음) vs 일반 `403`(본인 것만). `200 {post}` | `401`.

---

## 6. 업로드 (Uploads)

### `POST /api/uploads`
multipart: `file`(레거시 별칭 `image` 허용). 로그인 필요 — **본문을 읽기 전에** `401` 로 막습니다(비로그인이 50MB 를 올려 두고 거절당하지 않게).
선언된 `file.size`를 **버퍼링 전에** 검사(500MB 업로드를 메모리에 다 읽고 거부하는 사고 방지) → `413`. 저장은 **매직 바이트 판정**(확장자·Content-Type은 클라이언트 통제물) + 타입별 상한(이미지 5MB · 영상 50MB).
`201 {file, image}` · 미지원 형식 `415` · 초과 `413`.
2026-11-20 상한: `Content-Length` 가 없으면 `411`(본문을 읽지 않음) · 한 프로세스 동시 업로드 `UPLOAD_MAX_CONCURRENT`(기본 2)개를 넘으면 `503` + `Retry-After` · 사람마다 한 시간 `UPLOAD_HOURLY_LIMIT`(30)회 · 24시간 `UPLOAD_DAILY_MB`(300)MB 를 넘으면 `429`. 횟수 · 총량은 본문을 받기 전에 봅니다.
고아 첨부(`post_id IS NULL` 24시간)는 업로드마다 덤으로 20개씩 치우고, 글 삭제로 행만 사라진 파일은 `npm run uploads:purge` 가 쓸어 냅니다(lib/upload-housekeeping.ts).

### `GET /api/uploads/[id]`
원본 서빙. 파일은 `public/` 밖 — 향후 비공개 게시판 규칙이 생겨도 자리가 한 곳.
`Cache-Control: public, max-age=31536000, immutable`(파일명이 콘텐츠 해시라 id의 바이트는 불변) · `Accept-Ranges: bytes` · 단일 Range 지원(`206`/`416`) — 멀티 Range는 `<video>`가 안 쓰므로 전체 `200`. `404`.

---

## 7. 서열표 (Tier / Charts)

### `GET /api/tier`
`machineId` · `versionId` · `mode` · `level` · `sub`(내 클리어·투표 표시는 세션 기준). `sub` 는 소수 필터(사볼 17~20 · `sub=18.4`) — 그 레벨의 `levels[].labels` 에 있는 이름만 받고, 걸면 그 소수의 채보끼리 줄을 세웁니다(`board.sub`). `machineId`는 `listGames()` 검증 후 폴백(서열표 없는 기종 URL이 화면을 비우지 않게). `versionId`도 그 게임의 `versions` 로 검증 후 **첫 버전**으로 폴백 — 버전이 없는 게임(펌프·사볼)은 언제나 `null` 이고 `charts.version_id` 로 좁히지 않음. `mode`/`level`은 *희망값* — `정확 일치 ?? 같은 모드 ?? levels[0]` 순으로 서버가 결정(`levels` 자체가 이미 그 버전으로 좁혀진 목록). `level=unknown`(`UNKNOWN_LEVEL`)은 **난이도 미상 채보들의 칸** — 그 칸의 `levels[].level` 과 `board.level` 은 `null` 입니다. `200 {games, machineId, versionId, levels, board}` (`board: null` = 채보 없음).

### `GET /api/charts/[id]` → `200 {chart}` | `404` — 내 클리어·투표는 세션 기준

### `PUT /api/charts/[id]/clear` · `DELETE /api/charts/[id]/clear`
클리어 표시 켜기 · 끄기(본문 없음 · 로그인 필요 `401`). 끄면 그 채보의 투표가 FK CASCADE로 소멸. `200 {chart}`.
(2026-11-29 바로잡음 — 이 문서는 `POST {cleared}` 로 적혀 있었으나 09-13 부터 PUT/DELETE 였습니다.)

### `PUT /api/charts/[id]/vote` `{value}` · `DELETE /api/charts/[id]/vote`(철회)
로그인 필요 `401`. 범위는 하드코딩이 아닌 `tier_settings`의 `voteMin/voteMax`로 검증 → `400`. 미클리어 `NotClearedError` → `403` — **DB 복합 FK로도 강제**되는 이중 게이트. `200 {chart}`.

### `PUT /api/charts/[id]/special` · `DELETE /api/charts/[id]/special`
본문 없음(로그인 필요 `401`) — 특수패턴(개인차 아닌 기믹 채보) 표시. 마이그레이션 041부터 **1인 1표 `special_marks` + `special_min`(기본 3) 합의제**. 클리어 게이트 없음(세는 대상이 사람이므로). `200 {chart}`.

### `GET /api/charts/search?machineId=&q=`(버전이 있는 게임은 `&versionId=`) → `200 {q, songs}`
곡 이름으로 그 게임의 모든 레벨에서 찾습니다(서열표 곡 검색). 이름이 검색어로 시작하는 곡 먼저 · 곡 20 · 곡당 채보 40 상한. 채보마다 `level`(정수 · 서열표 칸)과 `levelLabel`(소수 · 사볼 18.4). `q` 가 비면 `400`. 캐시 헤더 · ETag.
### `GET /api/charts/[id]/siblings` → `200 {songId, title, charts}` | `404` — 같은 곡의 채보들(자기 포함 · 채보 상세의 "다른 채보")

### `GET /api/charts/[id]/comments` → `200 {comments}`
### `POST /api/charts/[id]/comments`
`{body, tags}`(로그인 필요 `401`) — 태그는 `CHART_TAGS` 화이트리스트 최대 4개, 1인 1건 UPSERT, **클리어 게이트 없음**(어디서 막혔는지도 정보). `201 {chart}` | `404`.
### `DELETE /api/charts/[id]/comments` → `200 {chart}` | `401` | `404` — 세션 주인의 평가

---

## 8. 즐겨찾기 (Favorites) — 세션 전용

플레이어는 **세션에서만** 결정합니다. R1 이후로는 이 문서의 모든 쓰기가 같습니다. 여기가 그 첫 자리였을 뿐입니다.

- `GET /api/favorites` → `200 {arcadeIds}` — 비로그인은 `401`이 아닌 `200 {arcadeIds: []}`(사이드바가 무조건 호출하며, 비로그인은 오류가 아님)
- `PUT /api/favorites/[arcadeId]` → `200 {arcadeIds}` | `401` | `400` | `404`(FK 위반을 존재 검사로 사용 — TOCTOU 없음). 본문 없음
- `DELETE /api/favorites/[arcadeId]` → `200 {arcadeIds}` — 애초에 없던 것을 지워도 `200`(별은 이미 꺼져 있고, 오류는 사용자가 고칠 수 없음)
- 2026-11-29 에 `POST|PUT /api/favorites {arcadeId}` · `DELETE ?arcadeId=` 에서 경로로 옮겼습니다.

---

## 9. 참조 목록

- `GET /api/machines` → `200 {machines}` — 서버 5분 TTL 캐시
- `GET /api/games` → `200 {games}` — `tier_settings` 있는 기종만(모드·버전 포함), 캐시

### 이모티콘
- `GET /api/emoticons` → `200 {emoticons}` — 고를 수 있는 것 전부(지운 것 제외)
- `POST /api/emoticons` — 관리자 전용 · multipart(`file`, `name`) → `201 {emoticon}` | `400` | `413` | `415`
- `PATCH /api/emoticons/[id]` `{name}` 이름 바꾸기 · `{restore: true}` 되살리기 — 관리자 전용
- `DELETE /api/emoticons/[id]` — 관리자 전용 · 목록에서 뺌(soft delete · 이미 쓴 글의 그림은 그대로)
- `GET /api/emoticons/[id]/image` — 그림 바이트 · 오래 캐시(내용이 바뀌지 않음)
- `GET /api/admin/emoticons?status=live|deleted|all&q=&limit=&offset=` — 관리자 전용 관리 목록 → `{rows, total, hasMore, limit, offset}` (2026-11-30 에 옛 주소 `emoticons/admin?page=&pageSize=` 에서 옮김 — 관리자 목록은 모두 `admin/` 경로 아래로 · 공개 목록과는 주소를 갈라 둠: 지운 것이 고르는 칸에 새지 않게)

## 10. 지역 검색 (Places)

### `GET /api/places?q=강남역`
`isPlaceQuery`(2~60자) 검증 → `400`. `lib/naver-local.searchLocal` 래핑, `pickPlace`(정상 좌표를 가진 첫 항목)로 `200 {place: Place|null}`.
라우트를 따로 둔 이유는 `NAVER_HUB_API_KEY_*`를 서버에 두려는 것 하나뿐. 자격증명 미설정 → `503`, 그 외 실패 → `502`. **버튼/Enter에서만 호출**(일 쿼터를 오락실 임포터와 공유).

## 11. 챗봇 (Chat)

### `POST /api/chat` (`maxDuration = 120`)
`GEMINI_API_KEY` 없음 → `503`(순위 기반 검색은 키 없이도 동작한다는 안내 포함).

**본문** `chatInputSchema`: `{turns: [{role: 'user'|'assistant', text: 1~4000자}]}` 1~24턴, 마지막은 반드시 `user`.

**시스템 프롬프트**는 요청 시점에 현재 리듬 기종 목록(`listMachines()` → rhythm 필터)으로 조립 — 답변 범위가 하드코딩이 아니라 DB를 따라 움직임. 범위 밖 질문 고정 거절문, 인메시지 탈옥 저항, **"최신/현재/신곡" 질문엔 Google 검색 필수**(모델의 "최신 펌프 버전" 기억은 낡았고 틀렸다는 신호가 없으므로) + 답변에 기준 버전 명시.

**도구**: `search_arcades{query?, machine?}` · `search_reports{machine?, kind?, sinceHours?}` · `search_posts{query?, machine?}` (lib/chat-tools 디스패치, 도구별 결과 상한) + 내장 `googleSearch`. 모델 `GEMINI_MODEL`(기본 `gemini-3.5-flash-lite`, lib/gemini.ts), 왕복당 30초 · 전체 90초 시간 제한, 최대 8회 왕복(마지막 회는 `functionCallingConfig.mode = NONE`으로 언어 답변 강제), 모델 턴은 **원문 그대로** 되돌려 `thoughtSignature` 보존. 도구 실패는 대화 중단이 아니라 `{error}`로 모델에 회신.

**출처**: `groundingMetadata.groundingChunks[].web`에서만 수집 — 답변 텍스트 정규식 스크래핑 금지(환각 URL 귀속 방지).

| 상태 | 조건 |
|---|---|
| `200 {text, sources?}` | 정상 (안전 차단 시에도 `200 {text: '이 질문에는 답할 수 없습니다.'}`) |
| `429` | Gemini 429 (Notion 개인 프로젝트 3의 무료 플랜 429 이슈 → 이후 재연결·예외처리 강화, 개인프로젝트 4·5) |
| `502` | 키 무효(401/403) 또는 모델 미제공(404) |
| `504` | SDK fetch 오류(TypeError) |
| `500` | 그 외 |

---

## 13. 신고 · 차단 · 관리 (2026-11-20, db/migrate-083)

### `POST /api/content-reports` — 로그인 필요
`{targetType: post|post_comment|arcade_review|chart_comment, targetId, reason: spam|abuse|privacy|false_info|other, detail?(≤500)}`.
`201` 접수 · `200 {duplicate: true}` 같은 대상을 다시 신고(새 줄 없음) · `400` 내 글 · `404` 대상 없음 · `429` 하루 `CONTENT_REPORT_DAILY_LIMIT`(20)건 초과.
기종 제보(`/api/reports`)와는 다른 것입니다.

### `GET /api/blocks` · `PUT /api/blocks/[playerId]` · `DELETE /api/blocks/[playerId]` — 로그인 필요 (2026-11-29 에 본문 · 쿼리에서 경로로)
내 화면에서만 가립니다(상대에게 알리지 않음). 가리기는 화면이 작성자 id 로 합니다(lib/use-blocks.ts). 나 자신 · 없는 사람은 `404`.

### `GET /api/admin/reports?status=open|actioned|dismissed` · `PATCH /api/admin/reports/[targetType]/[targetId] {action: delete|dismiss}` — 관리자 전용
대상마다 묶은 신고(`groups`). PATCH 는 그 대상의 처리 전 신고를 한꺼번에 처리하고(2026-11-29 에 컬렉션 PUT 에서 옮김 · 모르는 대상 종류나 숫자 아닌 id 는 `400`) `{resolved, deleted}` — 두 번 보내도 결과가 같습니다.

### `GET /api/admin/players?q=` — 관리자 전용
q 가 없으면 처리 전 신고가 들어온 사람 · 정지 중인 사람. 최대 50명.

### `PUT /api/admin/players/[id]/suspension {days: 1~3650|null, reason}` · `DELETE …/suspension` — 관리자 전용
`days=null` 은 무기한. 정지하면 세대 번호를 올리고 `getSession` 이 그 계정을 비로그인으로 봅니다(즉시). 로그인 · 소셜 로그인은 비밀번호가 맞은 뒤 `403` + 정지 문구. 관리자 계정은 `400`. `reason` 은 비우면 `400`(정지된 사람에게 그대로 보입니다 · 2026-11-21).

### `GET /api/admin/guesses` · `PATCH /api/admin/guesses/[arcadeId]/[machineId] {action: 'approve'}` · `DELETE /api/admin/guesses/[arcadeId]/[machineId]` — 관리자 전용
AI 보유 기종 추정 검수(추정은 (오락실, 기종) 짝이라 둘 다 경로 · 2026-11-29 에 옮김). 승인은 보유 기종에 넣고(기체 1대, 이미 있으면 기체는 그대로) 추정을 지움. 없으면 `404`.

### `GET /api/admin/info-reports` · `PATCH /api/admin/info-reports/[id]` — 관리자 전용 (migrate-087)
열린 정보 고침 제보(오래된 것부터). PATCH `{action: 'apply', hoursText?}` 반영(영업시간은 오락실에 넣음) · `{action: 'dismiss'}` 버리기 → `200 {resolved}` | `404`(이미 처리됨). 문 닫음 · 옮김은 apply 해도 오락실을 바꾸지 않고 확인 표시만 남깁니다(지우기 · 옮기기는 오락실 수정 화면).

---

## 14. 운영 (Ops) — 관리자 · 감시 도구

### `GET /api/metrics` — Prometheus 텍스트
`METRICS_TOKEN` 이 없으면 `404`(감춤), 토큰이 틀리면 `401`. 라우트별 응답 시간 · Prisma 연산 시간 · 풀 연결 수.

### `POST /api/ops/alerts` — Grafana Cloud 알림 웹훅
`OPS_ALERT_TOKEN` 이 없으면 `404` · 틀리면 `401`. 적고 바로 응답한 뒤 Gemini 로 요약 · 관리자 기기에 웹 푸시. 외부 도구가 정한 모양이라 REST 모양으로 바꾸지 않습니다.
### `GET /api/ops/alerts` → `200 {alerts, unread, pushReady}` — 관리자 전용 (종 아이콘이 1분마다)
### `DELETE /api/ops/alerts/[id]` — 알림 하나 · `DELETE /api/ops/alerts?status=resolved` — 풀린 것 전부 — 관리자 전용
줄은 남기고 지운 시각만 찍음(반복 · 풀림이 와도 다시 안 뜸). 2026-11-30 에 `?id=` 를 경로로 옮김 · `?status=` 는 목록 전체를 거르는 것이라 쿼리.
### `PATCH /api/ops/alerts` `{read: true}` — 안 읽은 알림을 모두 읽음으로 — 관리자 전용 → `200 {updated}`
2026-11-30 에 옛 `PUT …/ops/alerts/read`(동사 경로)에서 옮김 — 목록 전체의 상태 일부를 바꾸는 것이라 컬렉션에 PATCH.
### `POST /api/ops/alerts/test` — 시험 알림 하나를 만들어 요약 · 푸시까지 — 관리자 전용 · `202` · `429`

### `GET /api/ops/push` → `200 {publicKey, devices}` · `PUT /api/ops/push`(본문 = `PushSubscription.toJSON()`) · `DELETE /api/ops/push?endpoint=` — 관리자 전용
이 기기의 웹 푸시 켜기 · 끄기. 구독은 브라우저가 준 `endpoint`(긴 URL)로 가려서 경로가 아니라 쿼리로 받습니다 — 클라이언트는 우리 쪽 id 를 모릅니다.

### `POST /api/usage/views {page, ms, view}` → `204` — 화면에 머문 시간 (이용 통계 · migrate-089 · 2026-12-03)
로그인 필요 없음. 브라우저(`components/UsageBeacon.tsx`)가 화면을 떠날 때 `sendBeacon` 으로 보내므로 늘 `204`(본문이 틀리면 `400`). `view: true` 는 방문 1회 + 시간, `false` 는 같은 방문의 이어진 시간만. 앱이 아는 화면(`lib/usage-routes-list.ts`)이 아니면 조용히 버리고, 한 번에 30분까지만 셉니다. 계정 · IP 를 기록하지 않고, 프로세스 메모리에 더했다가 1분마다 DB 에 씁니다.

### `GET /api/admin/stats?days=1|7|30` → `200 {from, to, pages, apis}` — 관리자 전용 (화면 `/admin/stats`)
오늘(한국 날짜)을 포함한 최근 n일 합계(기본 7). `pages: [{page, views, dwellMs, avgDwellMs}]` · `apis: [{method, route, calls, errors(5xx), avgMs}]`. 앱의 모든 화면 · API 를 기록이 없어도 0 으로 넣어 줍니다 — 한 번도 안 불린 API 를 보려고요(`/api/health` · `/api/metrics` 와 관리 화면은 뺍니다). 다른 `days` 는 `400`. 최근 1분 몫은 아직 없을 수 있습니다.

---

## 12. 상태 점검 (Health) — 2026-09-07 추가, 기획서 집계 밖

### `GET /api/health`
외부 모니터링용. 인증 불요, `Cache-Control: no-store`.

| 상태 | HTTP | 의미 |
|---|---|---|
| `healthy` | 200 | DB · 첨부 저장소 모두 정상 |
| `degraded` | 200 | DB 는 정상인데 **첨부를 받을 수 없음** — 업로드 폴더에 못 쓰거나(`checks.uploads`) 디스크 여유가 하한보다 적음(`checks.disk`). 읽기는 그대로 되므로 200 (2026-11-24 · QA H7). 503 이면 무중단 재기동이 새 인스턴스를 받지 않아 디스크를 비우는 배포도 막힙니다 |
| `unhealthy` | 503 | DB 조회 실패 |

응답 `{status, checks: {db, db_primary, uploads, disk}, db: {driver, client, fallback}, version, uptime_s, latency_ms}`.
`checks.*` 는 `'ok' | 'fail'` 만 쓴다. Pulse 프로브가 항목마다 `check.<이름>` 지표(1/0)로 받아 룰을 걸 수 있게 정한 규약이다. `db_primary` 는 옛 PGlite 폴백 시절 이름이라 남겨 두었고 지금은 `db` 와 같은 값이다(폴백은 Prisma 이관으로 없어짐).
`disk` 의 하한은 `HEALTH_MIN_FREE_MB`(기본: 가장 큰 첨부 50MB × 4 = 200MB). 여유를 읽지 못해도 `fail` 이다. 실패 사유(경로 · DB 호스트)는 응답에 싣지 않는다(서버 로그).
