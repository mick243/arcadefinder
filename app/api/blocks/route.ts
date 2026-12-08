import { NextResponse } from 'next/server';
import { handle } from '@/lib/api-errors';
import { requirePlayer } from '@/lib/auth';
import { listBlocked } from '@/lib/moderation';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 차단 — 차단한 사람의 글 · 댓글 · 리뷰 · 채보 평가를 **내 화면에서** 가립니다 (로그인 필요).
 *
 *   GET    /api/blocks               내가 차단한 사람 목록
 *   PUT    /api/blocks/:playerId     차단 (이미 차단했으면 그대로 — 멱등) — app/api/blocks/[playerId]/route.ts
 *   DELETE /api/blocks/:playerId     차단 풀기 (2026-11-29 에 본문 · 쿼리에서 경로로 옮김)
 *
 * 상대에게는 알리지 않고, 상대의 화면은 바뀌지 않습니다. 가리기는 화면이 합니다
 * (lib/use-blocks.ts) — 목록마다 SQL 에 조건을 넣으면 캐시하는 목록(게시판)이 사람마다 갈립니다.
 */
async function onGet(request: Request) {
  const guard = await requirePlayer(request);
  if (!guard.ok) return guard.response;
  return NextResponse.json(
    { blocked: await listBlocked(guard.playerId) },
    { headers: { 'cache-control': 'no-store' } },
  );
}

export const GET = handle(onGet);
