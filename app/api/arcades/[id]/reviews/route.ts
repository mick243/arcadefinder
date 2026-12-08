import { NextResponse } from 'next/server';
import { badId, forbidden, handle, notFound, parseBody, parseId } from '@/lib/api-errors';
import { newAccountMessage, playerAccountWaitMs } from '@/lib/account-age';
import { getArcade } from '@/lib/arcades';
import { isAdminRequest, requireAdmin, requirePlayer } from '@/lib/auth';
import { deleteReview, deleteReviewById, listReviews, upsertReview } from '@/lib/reviews';
import { reviewInputSchema } from '@/lib/validation';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/arcades/:id/reviews */
async function onGet(_request: Request, ctx: Ctx) {
  const arcadeId = parseId((await ctx.params).id);
  if (arcadeId === null) return badId();

  return NextResponse.json({ reviews: await listReviews(arcadeId) });
}

/**
 * POST /api/arcades/:id/reviews — 리뷰 등록/수정 (1인 1리뷰라 UPSERT)
 * 평점 캐시가 갱신되므로 오락실도 함께 돌려줍니다.
 *
 * 누구의 리뷰인지는 세션이 정합니다 — 1인 1리뷰라 본문의 playerId 를 믿으면
 * 그 한 줄을 남의 것으로 덮어쓸 수 있습니다.
 *
 * 가입한 지 하루가 안 된 계정은 받지 않습니다 (lib/account-age.ts). 평점이 있는 곳이
 * 거의 없어서 별 하나가 곧 목록 1위였습니다. 관리자는 막지 않습니다.
 */
async function onPost(request: Request, ctx: Ctx) {
  const arcadeId = parseId((await ctx.params).id);
  if (arcadeId === null) return badId();

  const guard = await requirePlayer(request);
  if (!guard.ok) return guard.response;

  const wait = await playerAccountWaitMs(guard.playerId);
  if (wait > 0 && !(await isAdminRequest(request))) {
    return forbidden(newAccountMessage('리뷰를 남길', '평점이', wait));
  }

  const body = await parseBody(request, reviewInputSchema);
  if (!body.ok) return body.response;

  if (!(await getArcade(arcadeId))) return notFound('오락실을 찾을 수 없어요. 지워졌을 수 있어요');

  const review = await upsertReview({ ...body.value, arcadeId, playerId: guard.playerId });
  return NextResponse.json(
    { review, reviews: await listReviews(arcadeId), arcade: await getArcade(arcadeId) },
    { status: 201 },
  );
}

/**
 * DELETE /api/arcades/:id/reviews — 본인 리뷰 삭제 (한 사람에 하나라 누구인지는 세션이 정합니다)
 *
 * 관리자가 남의 리뷰를 지우는 것은 `DELETE /api/arcades/:id/reviews/:reviewId` 입니다
 * ([reviewId]/route.ts · 2026-11-29 에 `?reviewId=` 에서 경로로 옮김).
 */
async function onDelete(request: Request, ctx: Ctx) {
  const arcadeId = parseId((await ctx.params).id);
  if (arcadeId === null) return badId();

  const guard = await requirePlayer(request);
  if (!guard.ok) return guard.response;

  const deleted = await deleteReview(arcadeId, guard.playerId);
  if (!deleted) return notFound('지울 리뷰가 없어요');

  return NextResponse.json({
    reviews: await listReviews(arcadeId),
    arcade: await getArcade(arcadeId),
  });
}

export const GET = handle(onGet);
export const POST = handle(onPost);
export const DELETE = handle(onDelete);
