import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 리뷰 AI 요약 라우트 (2026-11-29 · RESTful 점검 ⑥) — GET 은 저장된 것만 읽고 모델을 부르지 않는다.
 * 만들기(모델 비용)는 POST 로만.
 */

const lookup = vi.fn();
const build = vi.fn();
const consume = vi.fn();
vi.mock('@/lib/review-summary', () => ({
  lookupReviewSummary: (id: number) => lookup(id),
  buildReviewSummary: (id: number) => build(id),
  NotEnoughReviews: class extends Error {},
  ReviewSummaryUnavailable: class extends Error {},
}));
vi.mock('@/lib/rate-limit', () => ({
  consume: (...a: unknown[]) => consume(...a),
  DAY_MS: 86_400_000,
  limitFromEnv: (_k: string, d: number) => d,
  retryAfterLabel: () => '1시간',
}));

const { GET, POST } = await import('@/app/api/arcades/[id]/reviews/summary/route');
const ctx = (id = '7') => ({ params: Promise.resolve({ id }) });
const req = (method = 'GET') => new Request('http://localhost/api/arcades/7/reviews/summary', { method });
const view = { summary: { good: 'g', bad: null, condition: null }, reviewCount: 5, basedOn: 5, ratingAvg: 4, createdAt: 'x' };

beforeEach(() => {
  lookup.mockReset();
  build.mockReset();
  consume.mockReset().mockResolvedValue({ allowed: true, limit: 200, retryAfterMs: 0 });
});

describe('GET — 읽기만', () => {
  it('저장된 요약을 돌려준다', async () => {
    lookup.mockResolvedValue({ kind: 'ready', view });
    const res = await GET(req(), ctx());
    expect(await res.json()).toEqual({ summary: view });
  });

  it('없거나 낡았으면 모델을 부르지 않고 reason 만 — 화면이 이어서 POST', async () => {
    for (const kind of ['missing', 'stale'] as const) {
      lookup.mockResolvedValue({ kind, reviewCount: 6, ratingAvg: 4 });
      const res = await GET(req(), ctx());
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ summary: null, reason: kind, reviewCount: 6 });
    }
    expect(build).not.toHaveBeenCalled();
    expect(consume).not.toHaveBeenCalled();
  });

  it('리뷰가 모자라면 not-enough', async () => {
    lookup.mockResolvedValue({ kind: 'missing', reviewCount: 1, ratingAvg: null });
    expect(await (await GET(req(), ctx())).json()).toMatchObject({ reason: 'not-enough', reviewCount: 1 });
  });

  it('없는 오락실 404 · 이상한 id 400', async () => {
    lookup.mockResolvedValue({ kind: 'no-arcade' });
    expect((await GET(req(), ctx())).status).toBe(404);
    expect((await GET(req(), ctx('x'))).status).toBe(400);
  });
});

describe('POST — 만들기', () => {
  it('없으면 하루 상한을 보고 만든다', async () => {
    lookup.mockResolvedValue({ kind: 'missing', reviewCount: 6, ratingAvg: 4 });
    build.mockResolvedValue(view);
    const res = await POST(req('POST'), ctx());
    expect(await res.json()).toEqual({ summary: view });
    expect(consume).toHaveBeenCalledTimes(1);
    expect(build).toHaveBeenCalledWith(7);
  });

  it('이미 최신이면 모델을 부르지 않는다 — 두 사람이 동시에 열어도 한 번', async () => {
    lookup.mockResolvedValue({ kind: 'ready', view });
    expect(await (await POST(req('POST'), ctx())).json()).toEqual({ summary: view });
    expect(build).not.toHaveBeenCalled();
    expect(consume).not.toHaveBeenCalled();
  });

  it('하루 상한이면 503 · Retry-After', async () => {
    lookup.mockResolvedValue({ kind: 'stale', reviewCount: 6, ratingAvg: 4 });
    consume.mockResolvedValue({ allowed: false, limit: 200, retryAfterMs: 3_600_000 });
    const res = await POST(req('POST'), ctx());
    expect(res.status).toBe(503);
    expect(res.headers.get('retry-after')).toBeTruthy();
    expect(build).not.toHaveBeenCalled();
  });
});
