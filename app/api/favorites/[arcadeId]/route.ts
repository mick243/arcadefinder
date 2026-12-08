import { NextResponse } from 'next/server';
import { badId, handle, needLogin, notFound, parseId } from '@/lib/api-errors';
import { sessionPlayerId } from '@/lib/auth';
import { addFavorite, listFavoriteIds, removeFavorite } from '@/lib/favorites';
import { isForeignKeyViolation } from '@/lib/pg-errors';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ arcadeId: string }> };

/*
  즐겨찾기 한 곳 — `/api/favorites/:arcadeId` (2026-11-29 · RESTful 점검 ①).
  예전에는 담기가 `PUT /api/favorites {arcadeId}`, 빼기가 `DELETE /api/favorites?arcadeId=` 였습니다.
  다루는 대상(그 오락실의 즐겨찾기)이 주소에 드러나도록 경로로 옮겼습니다. 목록은 그대로 GET /api/favorites.
  누구인지는 세션에서만 읽습니다(app/api/favorites/route.ts 머리말).
*/

/**
 * PUT /api/favorites/:arcadeId — 담기. 이미 담아 뒀으면 그대로 성공(멱등 · GUIDELINES §4-1).
 * 응답은 담은 뒤의 전체 목록 `{arcadeIds}` — 다른 탭에서 담은 곳까지 화면이 맞춥니다.
 */
async function onPut(request: Request, ctx: Ctx) {
  const playerId = await sessionPlayerId(request);
  if (playerId === null) return needLogin();

  const arcadeId = parseId((await ctx.params).arcadeId);
  if (arcadeId === null) return badId();

  try {
    await addFavorite(playerId, arcadeId);
  } catch (err) {
    // 없는 오락실이면 FK 위반이다. 존재 확인을 따로 하면 그 사이에 지워지는
    // 틈이 남으므로 DB 제약을 그대로 답으로 옮긴다.
    if (isForeignKeyViolation(err)) return notFound('오락실을 찾을 수 없어요. 지워졌을 수 있어요');
    throw err;
  }
  return NextResponse.json({ arcadeIds: await listFavoriteIds(playerId) });
}

/**
 * DELETE /api/favorites/:arcadeId — 빼기. 담아 두지 않았던 곳이어도 200 입니다 — 별을 두 번 누른 것뿐인데
 * 오류를 띄우면, 화면에는 이미 빠져 있는 상태라 사람이 고칠 방법이 없습니다.
 */
async function onDelete(request: Request, ctx: Ctx) {
  const playerId = await sessionPlayerId(request);
  if (playerId === null) return needLogin();

  const arcadeId = parseId((await ctx.params).arcadeId);
  if (arcadeId === null) return badId();

  await removeFavorite(playerId, arcadeId);
  return NextResponse.json({ arcadeIds: await listFavoriteIds(playerId) });
}

export const PUT = handle(onPut);
export const DELETE = handle(onDelete);
