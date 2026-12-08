import { NextResponse } from 'next/server';
import { badId, handle, notFound, parseId } from '@/lib/api-errors';
import { requirePlayer } from '@/lib/auth';
import { setBlock } from '@/lib/moderation';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ playerId: string }> };

/*
  차단 한 사람 — `/api/blocks/:playerId` (2026-11-29 · RESTful 점검 ①).
  예전에는 `PUT /api/blocks {playerId}` · `DELETE /api/blocks?playerId=` 였습니다. 목록은 그대로 GET /api/blocks.
  상대에게는 알리지 않고, 상대의 화면은 바뀌지 않습니다(app/api/blocks/route.ts 머리말).
*/

/** PUT /api/blocks/:playerId — 차단 (이미 차단했으면 그대로 — 멱등). 없는 사람이면 404 */
async function onPut(request: Request, ctx: Ctx) {
  const guard = await requirePlayer(request);
  if (!guard.ok) return guard.response;
  const id = parseId((await ctx.params).playerId);
  if (id === null) return badId();
  const ok = await setBlock(guard.playerId, id, true);
  return ok ? NextResponse.json({ blocked: true }) : notFound('차단할 사용자를 찾지 못했어요');
}

/** DELETE /api/blocks/:playerId — 차단 풀기 (차단하지 않았던 사람이어도 200) */
async function onDelete(request: Request, ctx: Ctx) {
  const guard = await requirePlayer(request);
  if (!guard.ok) return guard.response;
  const id = parseId((await ctx.params).playerId);
  if (id === null) return badId();
  await setBlock(guard.playerId, id, false);
  return NextResponse.json({ blocked: false });
}

export const PUT = handle(onPut);
export const DELETE = handle(onDelete);
