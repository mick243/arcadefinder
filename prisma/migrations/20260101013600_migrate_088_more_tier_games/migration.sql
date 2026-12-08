-- 원본: db/migrate-088-more-tier-games.sql
-- 이 파일은 scripts/prisma-migrations-build.mjs 가 생성합니다. 손으로 고치지 마세요 —
-- 내용을 바꾸면 체크섬이 달라져 이미 적용된 DB 에서 migrate deploy 가 거부합니다.

-- ============================================================
-- 088 · 서열표에 게임 열 개를 더한다
--       (IIDX · 태고 · DDR · maimai · 츄니즘 · 유비트 · 기타도라 · 댄스러쉬 · 팝픈 · 노스탤지어)
--
-- ─── 왜 ──────────────────────────────────────────────────
-- 2026-11-26 에 scripts/import-charts.ts 로 이 게임들의 곡 · 채보를 넣었습니다(IIDX 는
-- BEMANIWiki, maimai · 츄니즘은 공식 JSON, 나머지는 arcade-songs). 그런데 서열표 · 곡 검색 ·
-- 챗봇 채보 도구는 tier_settings 가 있는 게임만 보여 줍니다(lib/tier.ts listGames) — 그래서
-- 채보가 있어도 화면 어디에도 나오지 않았습니다.
--
-- ─── 값 ───────────────────────────────────────────────────
-- 임계값은 사볼 · EZ2DJ 와 같습니다: 투표 -1~1 · 0.1 눈금 · 등급 폭 0.5 · 3표부터 · 수렴도 0.2
-- 이상 · 특수패턴 3명. 등급은 펌프와 같은 일곱 칸(최상 ~ 최하)입니다. 어느 게임에서 검증된
-- 숫자가 아니라 출발점입니다 — 바꾸려면 이 두 표만 고치면 됩니다(seed-tier.sql 머리말과 같음).
--
-- mode_is_difficulty — 서열표를 무엇으로 묶는가:
--   true  레벨 하나에 모든 난이도가 한 표 (maimai 13+ 에 EXPERT · MASTER 가 함께)
--         maimai · 츄니즘 · 유비트 · 태고 · 팝픈 — 모드 코드가 곧 난이도인 게임
--   false (모드, 레벨)로 한 표 (IIDX 'SP ☆12' 에 ANOTHER · LEGGENDARIA 가 함께)
--         IIDX · DDR · 기타도라 · 댄스러쉬 — 모드가 플레이 방식(SP/DP, 파트, 1인/2인)
--         노스탤지어 — Real(◆1~3)이 다른 척도라 레벨 숫자로 섞으면 안 되어 난이도별로
--
-- 기종은 short_name 으로 찾습니다 — 기종 id 는 DB 마다 다를 수 있습니다. 없는 기종은
-- 조용히 건너뜁니다(JOIN). 채보가 아직 없는 DB 에서도 서열표 게임 목록에 뜨지만 레벨 선택이
-- 비어 있을 뿐 오류는 아닙니다.
--
-- ⚠ 여러 번 실행해도 결과가 같아야 합니다 (ON CONFLICT DO NOTHING — 이미 있는 설정은 두기).
--   사용자 데이터 표에 행을 만들지 않습니다.
--
-- 되돌리려면:
--   DELETE FROM tier_settings WHERE machine_id IN (SELECT id FROM machines WHERE short_name IN (…));
--   DELETE FROM tier_grades   WHERE machine_id IN (… 같은 목록 …);
-- ============================================================

INSERT INTO tier_settings
  (machine_id, vote_min, vote_max, vote_step, tier_step, min_votes, min_convergence, special_min, mode_is_difficulty)
SELECT m.id, -1.00, 1.00, 0.10, 0.50, 3, 0.20, 3, v.mode_is_difficulty
FROM (VALUES
  ('IIDX',       false),
  ('태고',       true),
  ('DDR',        false),
  ('maimai',     true),
  ('츄니즘',     true),
  ('유비트',     true),
  ('기타도라',   false),
  ('댄스러쉬',   false),
  ('팝픈',       true),
  ('노스탤지어', false)
) AS v(short_name, mode_is_difficulty)
JOIN machines m ON m.short_name = v.short_name
ON CONFLICT (machine_id) DO NOTHING;

INSERT INTO tier_grades (machine_id, code, label, anchor, sort_order)
SELECT m.id, g.code, g.label, g.anchor, g.sort_order
FROM machines m
CROSS JOIN (VALUES
  ('ss', '최상',  1.00, 1),
  ('s',  '상',    0.70, 2),
  ('a',  '중상',  0.40, 3),
  ('b',  '중',    0.00, 4),
  ('c',  '중하', -0.40, 5),
  ('d',  '하',   -0.70, 6),
  ('dd', '최하', -1.00, 7)
) AS g(code, label, anchor, sort_order)
WHERE m.short_name IN ('IIDX', '태고', 'DDR', 'maimai', '츄니즘', '유비트', '기타도라', '댄스러쉬', '팝픈', '노스탤지어')
ON CONFLICT (machine_id, code) DO NOTHING;
