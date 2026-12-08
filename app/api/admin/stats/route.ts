import { NextResponse } from 'next/server';
import { fail, handle } from '@/lib/api-errors';
import { requireAdmin } from '@/lib/auth';
import { getUsageStats, USAGE_RANGES, type UsageRange } from '@/lib/usage-stats';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 이용 통계 (관리자 전용 · migrate-089 · 화면은 /admin/stats)
 *
 *   GET /api/admin/stats?days=7    오늘을 포함한 최근 1 · 7 · 30일 (없으면 7)
 *     → { from, to, pages: [{page, views, dwellMs, avgDwellMs}], apis: [{method, route, calls, errors, avgMs}] }
 *
 * 앱의 모든 화면 · API 를 기록이 없어도 0 으로 넣어 돌려줍니다 — "한 번도 안 불린 API" 를 보려고요.
 * 정렬은 화면이 합니다. 숫자는 1분마다 DB 에 더해지므로 최근 1분 몫은 아직 없을 수 있습니다.
 */
async function onGet(request: Request) {
  const guard = await requireAdmin(request);
  if (!guard.ok) return guard.response;

  const raw = new URL(request.url).searchParams.get('days') ?? '7';
  const days = Number(raw) as UsageRange;
  if (!USAGE_RANGES.includes(days)) return fail(400, '기간은 1일 · 7일 · 30일 중에서 골라 주세요');

  return NextResponse.json(await getUsageStats(days), { headers: { 'cache-control': 'no-store' } });
}

export const GET = handle(onGet);
