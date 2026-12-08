import { NextResponse } from 'next/server';
import { badId, handle, notFound, parseId } from '@/lib/api-errors';
import { getArcade } from '@/lib/arcades';
import { requireAdmin } from '@/lib/auth';
import { deleteReviewById, listReviews } from '@/lib/reviews';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string; reviewId: string }> };

/**
 * DELETE /api/arcades/:id/reviews/:reviewId — 관리자가 남의 리뷰를 지웁니다.
 *
 * 관리자 경로가 없던 동안에는 악성 리뷰 하나를 앱 안에서 치울 방법이 없었습니다(2026-10-28 QA).
 * 2026-11-29 에 `?reviewId=` 에서 경로로 옮겼습니다(RESTful 점검 ①). 본인 리뷰는 한 사람에 하나라
 * 그대로 `DELETE /api/arcades/:id/reviews`(누구인지는 세션이 정함)입니다.
 */
async function onDelete(request: Request, ctx: Ctx) {
  const params = await ctx.params;
  const arcadeId = parseId(params.id);
  const reviewId = parseId(params.reviewId);
  if (arcadeId === null || reviewId === null) return badId();

  const admin = await requireAdmin(request);
  if (!admin.ok) return admin.response;

  const deleted = await deleteReviewById(arcadeId, reviewId);
  if (!deleted) return notFound('지울 리뷰가 없어요');

  return NextResponse.json({
    reviews: await listReviews(arcadeId),
    arcade: await getArcade(arcadeId),
  });
}

export const DELETE = handle(onDelete);
