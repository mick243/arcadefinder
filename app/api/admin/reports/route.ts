import { NextResponse } from 'next/server';
import { handle } from '@/lib/api-errors';
import { requireAdmin } from '@/lib/auth';
import { listReportGroups } from '@/lib/moderation';
import type { ReportStatus } from '@/lib/moderation-types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const STATUSES: ReportStatus[] = ['open', 'actioned', 'dismissed'];

/**
 * 신고함 (관리자 전용)
 *
 *   GET /api/admin/reports?status=open|actioned|dismissed   대상마다 묶은 신고
 *   PATCH /api/admin/reports/:targetType/:targetId {action}  그 대상의 처리 전 신고를 한꺼번에 처리
 *       — [targetType]/[targetId]/route.ts (2026-11-29 에 컬렉션 PUT 에서 옮김)
 */
async function onGet(request: Request) {
  const guard = await requireAdmin(request);
  if (!guard.ok) return guard.response;
  const raw = new URL(request.url).searchParams.get('status');
  const status = STATUSES.includes(raw as ReportStatus) ? (raw as ReportStatus) : 'open';
  return NextResponse.json(
    { status, groups: await listReportGroups(status) },
    { headers: { 'cache-control': 'no-store' } },
  );
}

export const GET = handle(onGet);
