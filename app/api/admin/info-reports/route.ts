import { NextResponse } from 'next/server';
import { handle } from '@/lib/api-errors';
import { listInfoReportsForReview } from '@/lib/arcade-info-reports';
import { requireAdmin } from '@/lib/auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 오락실 정보 고침 제보 검수 (관리자 전용 · migrate-087)
 *
 *   GET /api/admin/info-reports                                       열린 제보 (오래된 것부터)
 *   PATCH /api/admin/info-reports/:id {action: 'apply', hoursText?}  반영 — 영업시간은 오락실에 넣음
 *   PATCH /api/admin/info-reports/:id {action: 'dismiss'}            버리기
 *   — [id]/route.ts (2026-11-29 에 컬렉션 PUT 에서 옮김)
 *
 * 문 닫음 · 옮김 · 그 밖은 apply 해도 오락실을 바꾸지 않습니다 — 확인했다는 표시만 남고, 지우기 ·
 * 옮기기는 오락실 수정 화면에서 합니다 (lib/arcade-info-reports.ts resolveInfoReport).
 */
async function onGet(request: Request) {
  const guard = await requireAdmin(request);
  if (!guard.ok) return guard.response;
  return NextResponse.json(
    { reports: await listInfoReportsForReview() },
    { headers: { 'cache-control': 'no-store' } },
  );
}

export const GET = handle(onGet);
