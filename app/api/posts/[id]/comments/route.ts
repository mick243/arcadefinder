import { NextResponse } from 'next/server';
import { badId, handle, notFound, parseBody, parseId } from '@/lib/api-errors';
import { requirePlayer } from '@/lib/auth';
import { checkWriteLimit } from '@/lib/write-limits';
import { createComment, getPost, lastCommentOffset } from '@/lib/board';
import { postCommentInputSchema } from '@/lib/validation';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST /api/posts/:id/comments — 댓글 작성
 *
 * 갱신된 글 전체를 돌려줍니다 — 댓글 수 캐시(comment_count)가 함께 바뀌므로,
 * 목록과 상세가 각자 다른 숫자를 들고 있지 않게 하기 위해서입니다.
 *
 * 댓글은 오래된 것부터 정렬되므로 방금 쓴 것은 항상 **마지막 페이지**에 있습니다.
 * 그 페이지를 담아 보냅니다 — 1페이지를 보고 있었다면 방금 쓴 댓글이 화면에
 * 없는 상태로 응답이 오게 되고, 사용자는 등록이 안 된 줄 압니다.
 */
async function onPost(request: Request, ctx: Ctx) {
  const postId = parseId((await ctx.params).id);
  if (postId === null) return badId();

  const guard = await requirePlayer(request);
  if (!guard.ok) return guard.response;

  const body = await parseBody(request, postCommentInputSchema);
  if (!body.ok) return body.response;

  const existing = await getPost(postId, null);
  if (!existing) return notFound('글을 찾을 수 없어요. 지워졌을 수 있어요');

  // 한 사람이 한 시간에 쓸 수 있는 댓글 수 (lib/write-limits.ts)
  const limited = await checkWriteLimit('comment', guard.playerId);
  if (limited) return limited;

  await createComment({ ...body.value, postId, playerId: guard.playerId });
  return NextResponse.json(
    {
      post: await getPost(
        postId,
        guard.playerId,
        lastCommentOffset(existing.commentCount + 1),
      ),
    },
    { status: 201 },
  );
}

/* 댓글 삭제는 `DELETE /api/posts/:id/comments/:commentId` 입니다 ([commentId]/route.ts · 2026-11-29). */

export const POST = handle(onPost);
