-- 원본: db/migrate-089-usage-stats.sql
-- 이 파일은 scripts/prisma-migrations-build.mjs 가 생성합니다. 손으로 고치지 마세요 —
-- 내용을 바꾸면 체크섬이 달라져 이미 적용된 DB 에서 migrate deploy 가 거부합니다.

-- ============================================================
-- 089 · 이용 통계 — 화면에 머문 시간 · API 호출 수 (하루 합계)
--
-- ─── 왜 ──────────────────────────────────────────────────
-- Grafana(Prometheus)로는 API 별 호출 수까지만 보입니다. 화면에 얼마나 머물렀는지는 서버가
-- 모르고, 한 번도 안 불린 API 는 기록이 없어 목록에 나오지도 않습니다. 관리자 화면
-- /admin/stats 에서 둘 다 보려고 하루 합계를 우리 DB 에 쌓습니다.
--
-- ─── 사람을 기록하지 않습니다 ───────────────────────────────
-- 두 표 모두 (날짜, 화면 · API) 하나에 한 줄인 합계입니다. 계정 · IP · 세션 · 기기 정보가
-- 들어갈 칸이 없습니다. 하루 행 수는 화면 수(약 20) + API 수(약 100)를 넘지 않습니다 —
-- 화면 · API 이름은 앱이 아는 목록(lib/usage-routes-list.ts)에 있는 것만 받습니다.
--
--   usage_page_daily  day · page(라우트 패턴, '/finder')    · views · dwell_ms
--   usage_api_daily   day · method · route('/api/arcades/[id]') · calls · errors(5xx) · total_ms
--
-- day 는 한국 시각의 날짜입니다. 숫자는 프로세스가 1분마다 모아서 더합니다(lib/usage-stats.ts).
--
-- ⚠ 여러 번 실행해도 결과가 같아야 합니다. 사용자 데이터 표에 행을 만들지 않습니다.
-- ============================================================

CREATE TABLE IF NOT EXISTS usage_page_daily (
  day       DATE    NOT NULL,
  page      TEXT    NOT NULL CHECK (char_length(page) <= 120),
  views     INTEGER NOT NULL DEFAULT 0 CHECK (views >= 0),
  dwell_ms  BIGINT  NOT NULL DEFAULT 0 CHECK (dwell_ms >= 0),
  PRIMARY KEY (day, page)
);

CREATE TABLE IF NOT EXISTS usage_api_daily (
  day       DATE    NOT NULL,
  method    TEXT    NOT NULL CHECK (char_length(method) <= 10),
  route     TEXT    NOT NULL CHECK (char_length(route) <= 160),
  calls     INTEGER NOT NULL DEFAULT 0 CHECK (calls >= 0),
  errors    INTEGER NOT NULL DEFAULT 0 CHECK (errors >= 0),
  total_ms  BIGINT  NOT NULL DEFAULT 0 CHECK (total_ms >= 0),
  PRIMARY KEY (day, method, route)
);
