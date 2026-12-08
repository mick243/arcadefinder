import { NextResponse } from 'next/server';
import { handle, parseBody } from '@/lib/api-errors';
import { recordPageView } from '@/lib/usage-stats';
import { usageViewSchema } from '@/lib/validation';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 화면에 머문 시간 하나 (이용 통계 · migrate-089)
 *
 *   POST /api/usage/views {page: '/finder', ms: 42000, view: true}   → 204
 *
 * 브라우저(components/UsageBeacon.tsx)가 화면을 떠날 때 navigator.sendBeacon 으로 보냅니다 — 응답을
 * 읽지 않으므로 늘 204 입니다. 목록에 없는 화면은 조용히 버립니다(lib/usage-stats.ts pageOf).
 * 로그인이 필요 없고 누구인지 보지 않습니다. 계정 · IP 를 기록하지 않습니다.
 *
 * DB 에 바로 쓰지 않습니다 — 프로세스 메모리에 더해 두었다가 1분마다 한꺼번에 씁니다.
 */
async function onPost(request: Request) {
  const body = await parseBody(request, usageViewSchema);
  if (!body.ok) return body.response;
  recordPageView(body.value.page, body.value.ms, body.value.view);
  return new NextResponse(null, { status: 204 });
}

export const POST = handle(onPost);
