import { logger } from './log';
import { getPrismaClient } from './prisma';
import { API_ROUTES, PAGE_ROUTES } from './usage-routes-list';
import type { UsageApiRow, UsagePageRow, UsageStats } from './usage-stats-types';

const log = logger('usage');

/**
 * 이용 통계 — 화면에 머문 시간과 API 호출 수를 **하루 합계**로 모읍니다 (migrate-089 · /admin/stats).
 *
 * ─── 모으는 길 ───────────────────────────────────────────────
 *   API   lib/telemetry-node.ts 의 스팬 처리기가 요청이 끝날 때마다 recordApiCall()
 *   화면  브라우저(components/UsageBeacon.tsx)가 화면을 떠날 때 POST /api/usage/views → recordPageView()
 * 둘 다 프로세스 메모리에 더해 두었다가 1분마다 한 번 DB 에 더합니다(flushUsage). 요청마다 DB 에 쓰면
 * 읽기 요청 하나가 쓰기 하나를 끌고 다닙니다 — 이 서비스는 읽기 : 쓰기가 54 : 1 입니다(GUIDELINES §0).
 * 대신 프로세스가 갑자기 죽으면 마지막 1분 몫은 잃습니다. 통계라 그 정도는 받아들입니다.
 * 프로세스가 둘이어도(start:cluster) 각자 **더하기**로 쓰므로 합계가 맞습니다.
 *
 * ─── 받지 않는 것 ─────────────────────────────────────────────
 * 이름은 lib/usage-routes-list.ts 에 있는 화면 · API 만 받습니다. 없는 주소(404 · 장난 값)는 버립니다 —
 * 받으면 표가 끝없이 늘어납니다. 계정 · IP 는 받지도 저장하지도 않습니다.
 *
 * USAGE_STATS=off 면 아무것도 모으지 않습니다 (기록 함수가 바로 돌아갑니다).
 */

const KNOWN_PAGES = new Set(PAGE_ROUTES);
/** 감시 도구가 부르는 API — 사람이 쓰는 기능이 아니라 목록에서 뺍니다 (lib/telemetry-node.ts 의 IGNORE 와 같은 둘) */
const MONITOR_ROUTES = new Set(['/api/health', '/api/metrics']);
const USER_APIS = API_ROUTES.filter((name) => !MONITOR_ROUTES.has(name.slice(name.indexOf(' ') + 1)));
const KNOWN_APIS = new Set(USER_APIS);

/** 화면 하나에 한 번 머문 시간의 상한 — 탭을 열어 두고 자리를 비운 시간까지 세지 않게 */
export const DWELL_MAX_MS = 30 * 60_000;
const FLUSH_MS = 60_000;
/** DB 에 못 쓰는 동안 쌓아 둘 줄 수의 상한 — DB 가 오래 죽어 있어도 메모리가 늘지 않게 */
const BUFFER_MAX_KEYS = 5_000;

type PageAcc = { views: number; dwellMs: number };
type ApiAcc = { calls: number; errors: number; totalMs: number };
type Buffer = { pages: Map<string, PageAcc>; apis: Map<string, ApiAcc> };

const g = globalThis as unknown as { __usageBuffer?: Buffer; __usageFlusher?: ReturnType<typeof setInterval> };

function buffer(): Buffer {
  return (g.__usageBuffer ??= { pages: new Map(), apis: new Map() });
}

export function usageEnabled(): boolean {
  return process.env.USAGE_STATS !== 'off';
}

/** 한국 시각의 날짜 'YYYY-MM-DD' (한국은 서머타임이 없어 +9시간이면 됩니다) */
export function kstDay(now = Date.now()): string {
  return new Date(now + 9 * 3_600_000).toISOString().slice(0, 10);
}

/** 브라우저가 보낸 주소 → 화면 패턴. 목록에 없으면 null. 끝의 / 와 ?쿼리 · #조각은 떼고 봅니다 */
export function pageOf(pathname: string): string | null {
  const bare = pathname.replace(/[?#].*$/, '');
  const p = bare.length > 1 ? bare.replace(/\/+$/, '') : bare;
  return KNOWN_PAGES.has(p) ? p : null;
}

/** 요청 하나 — method 'GET', route '/api/arcades/[id]' (Next 가 준 라우트 패턴) */
export function recordApiCall(method: string, route: string, status: number, ms: number, now = Date.now()): void {
  if (!usageEnabled()) return;
  const name = `${method.toUpperCase()} ${route}`;
  if (!KNOWN_APIS.has(name)) return;
  const b = buffer();
  const key = `${kstDay(now)} ${name}`;
  const acc = b.apis.get(key);
  if (!acc && b.apis.size >= BUFFER_MAX_KEYS) return;
  const v = acc ?? { calls: 0, errors: 0, totalMs: 0 };
  v.calls += 1;
  if (status >= 500) v.errors += 1;
  v.totalMs += Math.max(0, Math.round(ms));
  b.apis.set(key, v);
}

/**
 * 화면 한 번분. view=true 는 "이 화면을 새로 열었다"(방문 1회), false 는 같은 방문의 이어진 시간
 * (탭을 내렸다가 돌아온 경우)입니다. 목록에 없는 화면이면 false 를 돌려줍니다.
 */
export function recordPageView(pathname: string, ms: number, view: boolean, now = Date.now()): boolean {
  if (!usageEnabled()) return true;
  const page = pageOf(pathname);
  if (!page) return false;
  const b = buffer();
  const key = `${kstDay(now)} ${page}`;
  const acc = b.pages.get(key);
  if (!acc && b.pages.size >= BUFFER_MAX_KEYS) return true;
  const v = acc ?? { views: 0, dwellMs: 0 };
  if (view) v.views += 1;
  v.dwellMs += Math.min(DWELL_MAX_MS, Math.max(0, Math.round(ms)));
  b.pages.set(key, v);
  return true;
}

const dateOf = (day: string) => new Date(`${day}T00:00:00Z`);
const split = (key: string) => {
  const sp = key.indexOf(' ');
  return [key.slice(0, sp), key.slice(sp + 1)] as const;
};

/** 쓰지 못한 몫을 버퍼에 다시 더합니다 (그 사이 새로 쌓인 것과 합쳐서) */
function mergeBack(b: Buffer, pages: Map<string, PageAcc>, apis: Map<string, ApiAcc>): void {
  for (const [key, v] of pages) {
    const cur = b.pages.get(key) ?? { views: 0, dwellMs: 0 };
    b.pages.set(key, { views: cur.views + v.views, dwellMs: cur.dwellMs + v.dwellMs });
  }
  for (const [key, v] of apis) {
    const cur = b.apis.get(key) ?? { calls: 0, errors: 0, totalMs: 0 };
    b.apis.set(key, { calls: cur.calls + v.calls, errors: cur.errors + v.errors, totalMs: cur.totalMs + v.totalMs });
  }
}

/** 모아 둔 것을 DB 에 더합니다. 실패한 줄은 버퍼로 되돌려 다음 번에 다시 씁니다 */
export async function flushUsage(): Promise<void> {
  const b = buffer();
  if (b.pages.size === 0 && b.apis.size === 0) return;
  const pages = b.pages;
  const apis = b.apis;
  b.pages = new Map();
  b.apis = new Map();

  let prisma;
  try {
    prisma = await getPrismaClient();
  } catch (err) {
    log.warn('이용 통계를 쓰지 못했습니다 — DB 에 붙지 못함, 다음에 다시 씁니다', { err });
    mergeBack(b, pages, apis);
    return;
  }
  let failed = 0;
  for (const [key, v] of pages) {
    const [day, page] = split(key);
    try {
      await prisma.usage_page_daily.upsert({
        where: { day_page: { day: dateOf(day), page } },
        create: { day: dateOf(day), page, views: v.views, dwell_ms: BigInt(v.dwellMs) },
        update: { views: { increment: v.views }, dwell_ms: { increment: BigInt(v.dwellMs) } },
      });
    } catch (err) {
      failed += 1;
      if (failed === 1) log.warn('이용 통계를 쓰지 못했습니다 — 다음에 다시 씁니다', { err });
      mergeBack(b, new Map([[key, v]]), new Map());
    }
  }
  for (const [key, v] of apis) {
    const [day, rest] = split(key);
    const [method, route] = split(rest);
    try {
      await prisma.usage_api_daily.upsert({
        where: { day_method_route: { day: dateOf(day), method, route } },
        create: { day: dateOf(day), method, route, calls: v.calls, errors: v.errors, total_ms: BigInt(v.totalMs) },
        update: {
          calls: { increment: v.calls },
          errors: { increment: v.errors },
          total_ms: { increment: BigInt(v.totalMs) },
        },
      });
    } catch (err) {
      failed += 1;
      if (failed === 1) log.warn('이용 통계를 쓰지 못했습니다 — 다음에 다시 씁니다', { err });
      mergeBack(b, new Map(), new Map([[key, v]]));
    }
  }
}

/** 1분마다 flushUsage. instrumentation(lib/telemetry-node.ts)이 nodejs 런타임에서 한 번 부릅니다 */
export function startUsageFlusher(): boolean {
  if (!usageEnabled() || g.__usageFlusher) return false;
  const timer = setInterval(() => void flushUsage(), FLUSH_MS);
  timer.unref?.(); // 이 타이머 때문에 프로세스가 못 내려가면 안 된다
  g.__usageFlusher = timer;
  return true;
}

/** 보는 기간 — 오늘을 포함한 최근 n일 */
export const USAGE_RANGES = [1, 7, 30] as const;
export type UsageRange = (typeof USAGE_RANGES)[number];

/** 관리자 화면용 합계. 최근 1분 몫(아직 버퍼에 있는 것)은 빠집니다 */
export async function getUsageStats(days: UsageRange, now = Date.now()): Promise<UsageStats> {
  const to = kstDay(now);
  const from = kstDay(now - (days - 1) * 86_400_000);
  const where = { day: { gte: dateOf(from), lte: dateOf(to) } };
  const prisma = await getPrismaClient();
  const [pageSums, apiSums] = await Promise.all([
    prisma.usage_page_daily.groupBy({ by: ['page'], where, _sum: { views: true, dwell_ms: true } }),
    prisma.usage_api_daily.groupBy({
      by: ['method', 'route'],
      where,
      _sum: { calls: true, errors: true, total_ms: true },
    }),
  ]);

  const pageMap = new Map(pageSums.map((r) => [r.page, r._sum]));
  // 관리 화면 자신은 빼고, 기록이 없는 화면도 0 으로 넣습니다 — "아무도 안 들어온 화면" 이 보이게
  const pages: UsagePageRow[] = PAGE_ROUTES.filter((p) => !p.startsWith('/admin')).map((page) => {
    const s = pageMap.get(page);
    const views = s?.views ?? 0;
    const dwellMs = Number(s?.dwell_ms ?? 0);
    return { page, views, dwellMs, avgDwellMs: views > 0 ? Math.round(dwellMs / views) : 0 };
  });

  const apiMap = new Map(apiSums.map((r) => [`${r.method} ${r.route}`, r._sum]));
  const apis: UsageApiRow[] = USER_APIS.map((name) => {
    const [method, route] = split(name);
    const s = apiMap.get(name);
    const calls = s?.calls ?? 0;
    return {
      method,
      route,
      calls,
      errors: s?.errors ?? 0,
      avgMs: calls > 0 ? Math.round(Number(s?.total_ms ?? 0) / calls) : 0,
    };
  });

  return { from, to, pages, apis };
}

/** 테스트용 — 버퍼를 비웁니다 */
export function _resetUsageForTests(): void {
  g.__usageBuffer = undefined;
}

/** 테스트용 — 버퍼를 들여다봅니다 */
export function _usageBufferForTests(): Buffer {
  return buffer();
}
