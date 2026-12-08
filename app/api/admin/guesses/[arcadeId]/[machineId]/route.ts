import { NextResponse } from 'next/server';
import { badId, handle, notFound, parseBody, parseId } from '@/lib/api-errors';
import { requireAdmin } from '@/lib/auth';
import { approveGuess, rejectGuess } from '@/lib/moderation';
import { guessResolveSchema } from '@/lib/validation';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ arcadeId: string; machineId: string }> };

/*
  AI 보유 기종 추정 하나 — `/api/admin/guesses/:arcadeId/:machineId` (관리자 전용).
  추정은 (오락실, 기종) 짝으로 하나라 둘 다 주소에 둡니다. 2026-11-29 에 `PUT /api/admin/guesses {arcadeId, machineId}`
  · `DELETE /api/admin/guesses?arcadeId=&machineId=` 에서 옮겼습니다(RESTful 점검 ②). 목록은 그대로 GET /api/admin/guesses.
*/

async function keyOf(ctx: Ctx): Promise<{ arcadeId: number; machineId: number } | null> {
  const p = await ctx.params;
  const arcadeId = parseId(p.arcadeId);
  const machineId = parseId(p.machineId);
  return arcadeId === null || machineId === null ? null : { arcadeId, machineId };
}

/** PATCH `{action: 'approve'}` — 승인: 보유 기종에 넣고(기체 1대) 추정은 지움. 없으면 404(이미 처리됐을 수 있음) */
async function onPatch(request: Request, ctx: Ctx) {
  const key = await keyOf(ctx);
  if (!key) return badId();
  const guard = await requireAdmin(request);
  if (!guard.ok) return guard.response;
  const body = await parseBody(request, guessResolveSchema);
  if (!body.ok) return body.response;
  return (await approveGuess(key.arcadeId, key.machineId))
    ? NextResponse.json({ approved: true })
    : notFound('그 추정을 찾지 못했어요. 이미 처리됐을 수 있어요');
}

/** DELETE — 버리기 (이미 없어도 200) */
async function onDelete(request: Request, ctx: Ctx) {
  const key = await keyOf(ctx);
  if (!key) return badId();
  const guard = await requireAdmin(request);
  if (!guard.ok) return guard.response;
  await rejectGuess(key.arcadeId, key.machineId);
  return NextResponse.json({ rejected: true });
}

export const PATCH = handle(onPatch);
export const DELETE = handle(onDelete);
