import { NextResponse } from 'next/server';
import { badId, forbidden, handle, needLogin, notFound, parseId } from '@/lib/api-errors';
import { isAdminRequest, sessionPlayerId } from '@/lib/auth';
import { deleteComment, deleteCommentAsAdmin, getPost } from '@/lib/board';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string; commentId: string }> };

/**
 * DELETE /api/posts/:id/comments/:commentId?commentOffset=10 — 댓글 삭제 (본인 또는 **관리자**).
 *
 * 2026-11-29 에 `?commentId=` 에서 경로로 옮겼습니다(RESTful 점검 ①). `commentOffset` 은 지울 대상이 아니라
 * **돌려받을 화면**(보고 있던 댓글 쪽)이라 쿼리에 남깁니다 — 그 쪽이 비면 getPost 가 마지막 쪽으로 당깁니다.
 * 본인이든 관리자든 근거는 세션 쿠키입니다.
 */
async function onDelete(request: Request, ctx: Ctx) {
  const params = await ctx.params;
  const postId = parseId(params.id);
  const commentId = parseId(params.commentId);
  if (postId === null || commentId === null) return badId();

  const playerId = await sessionPlayerId(request);
  const isAdmin = await isAdminRequest(request);
  if (!isAdmin && playerId === null) return needLogin();

  const rawOffset = Number(new URL(request.url).searchParams.get('commentOffset'));
  const commentOffset = Number.isInteger(rawOffset) && rawOffset > 0 ? rawOffset : 0;

  const removedFrom = isAdmin
    ? await deleteCommentAsAdmin(commentId)
    : await deleteComment(commentId, playerId!);

  if (removedFrom === null) {
    // 관리자에게는 "없는 댓글", 그 외에는 "남의 댓글" — 관리자는 소유자 검사를
    // 거치지 않으므로 실패의 뜻이 하나뿐이다.
    return isAdmin
      ? notFound('댓글을 찾을 수 없어요. 이미 지워졌을 수 있어요')
      : forbidden('내가 쓴 댓글만 지울 수 있어요');
  }

  return NextResponse.json({ post: await getPost(postId, playerId, commentOffset) });
}

export const DELETE = handle(onDelete);
