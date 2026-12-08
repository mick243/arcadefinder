/**
 * 목록의 쪽 나누기 — 모든 "쪽으로 나눠 주는" 목록 API 가 같은 이름 · 같은 모양을 씁니다 (2026-11-30 · RESTful 점검 ⑦).
 *
 *   요청   ?limit=20&offset=40        limit = 한 번에 받을 수(상한이 있음) · offset = 건너뛸 수(0 부터)
 *   응답   { <목록>, total, hasMore, limit, offset }
 *          limit · offset 은 서버가 **다듬은 값**을 돌려줍니다 — 화면이 보낸 값이 상한에 잘려도 화면이 그대로 따라옵니다.
 *
 * 예전에는 글 목록이 limit/offset, 이모티콘 관리 목록이 page/pageSize 처럼 목록마다 이름이 달랐습니다.
 *
 * 이 규칙을 쓰지 않는 목록(일부러 · docs/API-SPEC.md 0장):
 *   - 최근 N건 피드(`/api/reports` · `/api/arcades/:id/reports`) — `limit` + `sinceHours` 만. 4시간이면 사라지는 값이라
 *     "다음 쪽" 이 없습니다.
 *   - 통째로 주는 작은 목록 — 오락실(지도에 전부 그려야 함) · 참조 목록 · 관리자 검수 목록(상한 있음).
 *   - 글 하나 안의 댓글 쪽은 `commentOffset` — 글 자체의 필드와 갈라 읽으려고 이름에 `comment` 를 붙였습니다.
 *
 * 잘못된 값은 400 이 아니라 기본값으로 둡니다 — 목록 화면은 늘 떠야 합니다.
 */

export interface Paging {
  limit: number;
  offset: number;
}

export interface PageMeta extends Paging {
  total: number;
  /** offset + 받은 수 < total */
  hasMore: boolean;
}

/** 쿼리스트링의 limit · offset 을 다듬는다. limit 은 1..max, offset 은 0 이상의 정수 */
export function parsePaging(
  params: URLSearchParams,
  opts: { defaultLimit: number; maxLimit: number },
): Paging {
  const limit = Number(params.get('limit'));
  const offset = Number(params.get('offset'));
  return {
    limit: Number.isInteger(limit) && limit > 0 ? Math.min(limit, opts.maxLimit) : opts.defaultLimit,
    offset: Number.isInteger(offset) && offset > 0 ? offset : 0,
  };
}

/** 응답에 붙일 쪽 정보 — 받은 수(returned)로 다음 쪽이 있는지 정한다 */
export function pageMeta(paging: Paging, total: number, returned: number): PageMeta {
  return { ...paging, total, hasMore: paging.offset + returned < total };
}
