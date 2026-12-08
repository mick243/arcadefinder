import { NextResponse } from 'next/server';
import { badId, handle, parseBody, parseId } from '@/lib/api-errors';
import { requireAdmin } from '@/lib/auth';
import { resolveReports } from '@/lib/moderation';
import { reportResolveSchema, reportTargetSchema } from '@/lib/validation';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ targetType: string; targetId: string }> };

/**
 * PATCH /api/admin/reports/:targetType/:targetId `{action}` — 그 대상에 모인 처리 전 신고를 한꺼번에 처리 (관리자 전용)
 *   action = delete(대상을 지움) | dismiss(기각)
 *
 * 2026-11-29 에 `PUT /api/admin/reports {targetType, targetId, action}` 에서 옮겼습니다(RESTful 점검 ②) —
 * 무엇을 처리하는지가 주소에 드러나고, PUT(통째로 바꾸기)이 아니라 상태 일부를 바꾸는 PATCH 가 뜻에 맞습니다.
 * 같은 요청을 두 번 보내도 결과는 같습니다(이미 처리된 신고는 다시 바꾸지 않고, 이미 지운 대상은 넘어감).
 */
async function onPatch(request: Request, ctx: Ctx) {
  const params = await ctx.params;
  const targetType = reportTargetSchema.safeParse(params.targetType);
  const targetId = parseId(params.targetId);
  if (!targetType.success || targetId === null) return badId();

  const guard = await requireAdmin(request);
  if (!guard.ok) return guard.response;
  const body = await parseBody(request, reportResolveSchema);
  if (!body.ok) return body.response;

  const result = await resolveReports({
    targetType: targetType.data,
    targetId,
    action: body.value.action,
    adminId: guard.user.playerId,
  });
  return NextResponse.json(result);
}

export const PATCH = handle(onPatch);
