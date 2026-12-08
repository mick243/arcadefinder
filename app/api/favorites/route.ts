import { NextResponse } from 'next/server';
import { handle } from '@/lib/api-errors';
import { sessionPlayerId } from '@/lib/auth';
import { listFavoriteIds } from '@/lib/favorites';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 즐겨찾기 — 내가 담아 둔 오락실 id 목록.
 *
 * 누구인지는 **세션에서만** 읽습니다. 쓰기 경로가 전부 그렇게 바뀌기 전까지
 * 이 라우트만 그랬고(lib/auth.ts requirePlayer 주석), 그 시절의 근거는 이랬습니다
 * — 본문의 playerId 를 믿으면 남의 즐겨찾기에 곳을 담을 수 있는데, 리뷰·제보는
 * 공개되는 값이라 티라도 나지만 즐겨찾기는 조용히 어긋납니다.
 */

/**
 * GET /api/favorites
 *
 * 비로그인은 401 이 아니라 빈 목록입니다 — 화면은 로그인 여부와 무관하게 이걸
 * 한 번 부르고(사이드바가 별을 그릴지 정하려면 필요합니다), 로그인하지 않은
 * 상태는 오류가 아니라 정상입니다.
 */
async function onGet(request: Request) {
  const playerId = await sessionPlayerId(request);
  return NextResponse.json({
    arcadeIds: playerId === null ? [] : await listFavoriteIds(playerId),
  });
}

/*
  담기 · 빼기는 `PUT · DELETE /api/favorites/:arcadeId` 입니다 (app/api/favorites/[arcadeId]/route.ts · 2026-11-29).
*/

export const GET = handle(onGet);
