import { NextResponse } from 'next/server';
import { badId, handle, parseId } from '@/lib/api-errors';
import { requireAdmin } from '@/lib/auth';
import { dismissAlert } from '@/lib/ops-alerts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/**
 * DELETE /api/ops/alerts/:id — 운영 알림 하나를 목록에서 지웁니다 (관리자 전용 · 울리는 중이어도).
 *
 * 2026-11-30 에 `DELETE /api/ops/alerts?id=` 에서 경로로 옮겼습니다(RESTful 점검). 풀린 것 전부를 지우는
 * `DELETE /api/ops/alerts?status=resolved` 는 목록 전체를 거르는 것이라 컬렉션에 그대로 둡니다.
 * 줄은 남기고 지운 시각만 찍습니다(migrate-082). 이미 지운 것을 다시 지워도 `{ dismissed: 0 }`.
 */
async function onDelete(request: Request, ctx: Ctx) {
  const id = parseId((await ctx.params).id);
  if (id === null) return badId();
  const guard = await requireAdmin(request);
  if (!guard.ok) return guard.response;
  return NextResponse.json({ dismissed: await dismissAlert(id) });
}

export const DELETE = handle(onDelete);
