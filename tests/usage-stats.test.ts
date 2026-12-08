import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createSessionToken } from '@/lib/auth';
import { SESSION_COOKIE } from '@/lib/auth-types';
import { API_ROUTES, PAGE_ROUTES } from '@/lib/usage-routes-list';
import { formatDwell, sortApis, sortPages, type UsageApiRow, type UsagePageRow } from '@/lib/usage-stats-types';

/**
 * 이용 통계 (2026-12-03 · migrate-089 · /admin/stats).
 *
 * 보려는 것: ① 앱이 아는 화면 · API 만 센다(장난 값 · 404 는 버림) ② 메모리에 모았다가 DB 에 **더한다**
 * ③ DB 에 못 쓰면 잃지 않고 다음에 다시 쓴다 ④ 관리자만 본다 ⑤ 정렬에서 0 인 것은 따로 ⑥ 목록이 app/ 과 같다.
 * DB 는 대역입니다.
 */

const players: Record<number, { nickname: string; is_admin: boolean; token_epoch: number; suspended_until: null }> = {
  1: { nickname: '관리자', is_admin: true, token_epoch: 0, suspended_until: null },
  2: { nickname: '이용자', is_admin: false, token_epoch: 0, suspended_until: null },
};
const db = {
  pageUpsert: vi.fn(async (_: unknown) => ({})),
  apiUpsert: vi.fn(async (_: unknown) => ({})),
  pageGroup: vi.fn(async (_: unknown): Promise<unknown[]> => []),
  apiGroup: vi.fn(async (_: unknown): Promise<unknown[]> => []),
};
vi.mock('@/lib/prisma', () => ({
  getPrismaClient: async () => ({
    players: { findUnique: async ({ where }: { where: { id: number } }) => players[where.id] ?? null },
    usage_page_daily: { upsert: (a: unknown) => db.pageUpsert(a), groupBy: (a: unknown) => db.pageGroup(a) },
    usage_api_daily: { upsert: (a: unknown) => db.apiUpsert(a), groupBy: (a: unknown) => db.apiGroup(a) },
  }),
}));

const usage = await import('@/lib/usage-stats');
const views = await import('@/app/api/usage/views/route');
const stats = await import('@/app/api/admin/stats/route');

// 2026-12-03 23:30 KST = 14:30 UTC — 한국 날짜가 UTC 날짜와 같은 시각
const NOW = Date.parse('2026-12-03T14:30:00Z');

beforeEach(() => {
  usage._resetUsageForTests();
  for (const fn of Object.values(db)) fn.mockClear();
  db.pageUpsert.mockImplementation(async () => ({}));
  db.apiUpsert.mockImplementation(async () => ({}));
});

describe('kstDay · pageOf', () => {
  it('한국 날짜로 끊는다 — UTC 15:00 은 한국 다음 날 0시', () => {
    expect(usage.kstDay(Date.parse('2026-12-03T14:59:59Z'))).toBe('2026-12-03');
    expect(usage.kstDay(Date.parse('2026-12-03T15:00:00Z'))).toBe('2026-12-04');
  });

  it('아는 화면만 — 끝의 / · 쿼리 · 조각은 떼고 본다', () => {
    expect(usage.pageOf('/finder')).toBe('/finder');
    expect(usage.pageOf('/finder/')).toBe('/finder');
    expect(usage.pageOf('/community?post=12#c3')).toBe('/community');
    expect(usage.pageOf('/')).toBe('/');
    expect(usage.pageOf('/wp-admin')).toBeNull();
    expect(usage.pageOf('/finder/12')).toBeNull();
  });
});

describe('모으기', () => {
  it('API — 목록에 있는 것만, 5xx 는 오류로 센다', () => {
    usage.recordApiCall('get', '/api/arcades/[id]', 200, 10.4, NOW);
    usage.recordApiCall('GET', '/api/arcades/[id]', 503, 20, NOW);
    usage.recordApiCall('GET', '/api/arcades/12', 404, 5, NOW); // 패턴이 아닌 실제 주소(404) — 버림
    usage.recordApiCall('GET', '/api/health', 200, 1, NOW); // 감시 도구 — 버림
    const b = usage._usageBufferForTests();
    expect([...b.apis]).toEqual([['2026-12-03 GET /api/arcades/[id]', { calls: 2, errors: 1, totalMs: 30 }]]);
  });

  it('화면 — view=false 는 방문 수를 늘리지 않고, 한 번에 30분까지만 센다', () => {
    expect(usage.recordPageView('/finder', 40_000, true, NOW)).toBe(true);
    expect(usage.recordPageView('/finder', 5_000, false, NOW)).toBe(true);
    expect(usage.recordPageView('/tier', 3 * 3_600_000, true, NOW)).toBe(true);
    expect(usage.recordPageView('/nope', 1_000, true, NOW)).toBe(false);
    const b = usage._usageBufferForTests();
    expect(b.pages.get('2026-12-03 /finder')).toEqual({ views: 1, dwellMs: 45_000 });
    expect(b.pages.get('2026-12-03 /tier')).toEqual({ views: 1, dwellMs: usage.DWELL_MAX_MS });
    expect(b.pages.size).toBe(2);
  });

  it('USAGE_STATS=off 면 아무것도 모으지 않는다', () => {
    vi.stubEnv('USAGE_STATS', 'off');
    try {
      usage.recordApiCall('GET', '/api/arcades/[id]', 200, 1, NOW);
      usage.recordPageView('/finder', 1_000, true, NOW);
      const b = usage._usageBufferForTests();
      expect(b.apis.size + b.pages.size).toBe(0);
      expect(usage.startUsageFlusher()).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('flushUsage — DB 에 더하기', () => {
  it('하루 · 이름 한 줄에 increment 로 더하고, 버퍼를 비운다', async () => {
    usage.recordPageView('/finder', 40_000, true, NOW);
    usage.recordApiCall('POST', '/api/chat', 200, 1200, NOW);
    await usage.flushUsage();

    expect(db.pageUpsert).toHaveBeenCalledWith({
      where: { day_page: { day: new Date('2026-12-03T00:00:00Z'), page: '/finder' } },
      create: { day: new Date('2026-12-03T00:00:00Z'), page: '/finder', views: 1, dwell_ms: 40_000n },
      update: { views: { increment: 1 }, dwell_ms: { increment: 40_000n } },
    });
    expect(db.apiUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { day_method_route: { day: new Date('2026-12-03T00:00:00Z'), method: 'POST', route: '/api/chat' } },
        update: { calls: { increment: 1 }, errors: { increment: 0 }, total_ms: { increment: 1200n } },
      }),
    );
    const b = usage._usageBufferForTests();
    expect(b.pages.size + b.apis.size).toBe(0);
  });

  it('쓰지 못한 줄은 버퍼로 돌아가 그 사이 쌓인 것과 합쳐진다', async () => {
    usage.recordPageView('/finder', 10_000, true, NOW);
    db.pageUpsert.mockImplementationOnce(async () => {
      // 쓰는 도중에 새 기록이 들어옴
      usage.recordPageView('/finder', 2_000, true, NOW);
      throw new Error('연결 끊김');
    });
    await usage.flushUsage();
    expect(usage._usageBufferForTests().pages.get('2026-12-03 /finder')).toEqual({ views: 2, dwellMs: 12_000 });

    await usage.flushUsage();
    expect(db.pageUpsert).toHaveBeenLastCalledWith(
      expect.objectContaining({ update: { views: { increment: 2 }, dwell_ms: { increment: 12_000n } } }),
    );
    expect(usage._usageBufferForTests().pages.size).toBe(0);
  });

  it('모은 게 없으면 DB 를 부르지 않는다', async () => {
    await usage.flushUsage();
    expect(db.pageUpsert).not.toHaveBeenCalled();
    expect(db.apiUpsert).not.toHaveBeenCalled();
  });
});

describe('POST /api/usage/views', () => {
  const post = (body: unknown) =>
    views.POST(
      new Request('http://localhost/api/usage/views', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );

  it('로그인 없이 204 — 모르는 화면도 204 지만 세지 않는다', async () => {
    expect((await post({ page: '/finder', ms: 3000, view: true })).status).toBe(204);
    expect((await post({ page: '/../../etc', ms: 3000, view: true })).status).toBe(204);
    expect([...usage._usageBufferForTests().pages.keys()].map((k) => k.slice(11))).toEqual(['/finder']);
  });

  it('본문이 틀리면 400', async () => {
    expect((await post({ page: '/finder', ms: -1, view: true })).status).toBe(400);
    expect((await post({ page: '/finder', ms: 1.5, view: true })).status).toBe(400);
    expect((await post({ page: '/finder', ms: 100 })).status).toBe(400);
  });
});

describe('GET /api/admin/stats', () => {
  const get = (q: string, as?: number) =>
    stats.GET(
      new Request(`http://localhost/api/admin/stats${q}`, {
        headers: as ? { cookie: `${SESSION_COOKIE}=${createSessionToken(as, 0)}` } : {},
      }),
    );

  it('관리자만 — 비로그인 401 · 일반 계정 403', async () => {
    expect((await get('')).status).toBe(401);
    expect((await get('', 2)).status).toBe(403);
    expect(db.pageGroup).not.toHaveBeenCalled();
  });

  it('기간은 1 · 7 · 30 만', async () => {
    const res = await get('?days=90', 1);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain('1일 · 7일 · 30일');
  });

  it('기록이 없는 화면 · API 도 0 으로 넣어 준다 — 관리 화면 · 감시 API 는 빼고', async () => {
    db.pageGroup.mockResolvedValueOnce([{ page: '/finder', _sum: { views: 4, dwell_ms: 80_000n } }]);
    db.apiGroup.mockResolvedValueOnce([
      { method: 'GET', route: '/api/arcades', _sum: { calls: 10, errors: 1, total_ms: 250n } },
    ]);
    const res = await get('?days=7', 1);
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.to).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(body.pages.find((p: UsagePageRow) => p.page === '/finder')).toEqual({
      page: '/finder',
      views: 4,
      dwellMs: 80_000,
      avgDwellMs: 20_000,
    });
    expect(body.pages.find((p: UsagePageRow) => p.page === '/tier')).toMatchObject({ views: 0, avgDwellMs: 0 });
    expect(body.pages.some((p: UsagePageRow) => p.page.startsWith('/admin'))).toBe(false);

    expect(body.apis.find((a: UsageApiRow) => a.route === '/api/arcades' && a.method === 'GET')).toEqual({
      method: 'GET',
      route: '/api/arcades',
      calls: 10,
      errors: 1,
      avgMs: 25,
    });
    expect(body.apis.some((a: UsageApiRow) => a.route === '/api/health')).toBe(false);
    expect(body.apis.length).toBe(API_ROUTES.length - 2);
  });

  it('기간은 오늘을 포함한 n일 — 7일이면 첫날은 6일 전', async () => {
    const s = await usage.getUsageStats(7, NOW);
    expect(s).toMatchObject({ from: '2026-11-27', to: '2026-12-03' });
    expect(db.pageGroup).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { day: { gte: new Date('2026-11-27T00:00:00Z'), lte: new Date('2026-12-03T00:00:00Z') } },
      }),
    );
  });
});

describe('정렬 · 표시', () => {
  const page = (p: string, views: number, avg: number): UsagePageRow => ({
    page: p,
    views,
    dwellMs: views * avg,
    avgDwellMs: avg,
  });
  const api = (route: string, calls: number, avgMs = 0): UsageApiRow => ({ method: 'GET', route, calls, errors: 0, avgMs });

  it('안 연 화면은 "짧게 머문 순" 맨 위로 올라오지 않고 따로 모인다', () => {
    const rows = [page('/a', 3, 5000), page('/b', 0, 0), page('/c', 9, 1000), page('/d', 1, 60_000)];
    const short = sortPages(rows, 'short');
    expect(short.seen.map((r) => r.page)).toEqual(['/c', '/a', '/d']);
    expect(short.unseen.map((r) => r.page)).toEqual(['/b']);
    expect(sortPages(rows, 'long').seen.map((r) => r.page)).toEqual(['/d', '/a', '/c']);
    expect(sortPages(rows, 'views').seen.map((r) => r.page)).toEqual(['/c', '/a', '/d']);
  });

  it('적게 불린 순은 1번 이상 불린 것부터, 안 불린 것은 따로 — 같은 수면 주소순', () => {
    const rows = [api('/api/z', 1), api('/api/a', 1), api('/api/m', 0), api('/api/b', 40)];
    const least = sortApis(rows, 'least');
    expect(least.called.map((r) => r.route)).toEqual(['/api/a', '/api/z', '/api/b']);
    expect(least.never.map((r) => r.route)).toEqual(['/api/m']);
    expect(sortApis(rows, 'most').called[0].route).toBe('/api/b');
  });

  it('머문 시간을 읽기 쉽게', () => {
    expect(formatDwell(0)).toBe('0초');
    expect(formatDwell(42_400)).toBe('42초');
    expect(formatDwell(65_000)).toBe('1분 5초');
    expect(formatDwell(120_000)).toBe('2분');
    expect(formatDwell(3_900_000)).toBe('1시간 5분');
  });
});

describe('화면 · API 목록 (lib/usage-routes-list.ts)', () => {
  it('app/ 과 같다 — 라우트를 더하면 node scripts/usage-routes-build.mjs', () => {
    const script = path.join(process.cwd(), 'scripts', 'usage-routes-build.mjs');
    expect(() => execFileSync(process.execPath, [script, '--check'], { stdio: 'pipe' })).not.toThrow();
  });

  it('이 기능의 화면 · API 가 들어 있다', () => {
    expect(PAGE_ROUTES).toContain('/admin/stats');
    expect(API_ROUTES).toContain('POST /api/usage/views');
    expect(API_ROUTES).toContain('GET /api/admin/stats');
  });
});
