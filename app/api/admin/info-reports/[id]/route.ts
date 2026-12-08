import { NextResponse } from 'next/server';
import { badId, handle, notFound, parseBody, parseId } from '@/lib/api-errors';
import { resolveInfoReport } from '@/lib/arcade-info-reports';
import { requireAdmin } from '@/lib/auth';
import { arcadeInfoResolveSchema } from '@/lib/validation';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/**
 * PATCH /api/admin/info-reports/:id — 정보 고침 제보 처리 (관리자 전용 · migrate-087)
 *   `{action: 'apply', hoursText?}`  반영 — 영업시간은 오락실에 넣음
 *   `{action: 'dismiss'}`            버리기
 *
 * 2026-11-29 에 `PUT /api/admin/info-reports {id, …}` 에서 옮겼습니다(RESTful 점검 ②).
 * 문 닫음 · 옮김 · 그 밖은 apply 해도 오락실을 바꾸지 않습니다 — 확인했다는 표시만 남고, 지우기 ·
 * 옮기기는 오락실 수정 화면에서 합니다 (lib/arcade-info-reports.ts resolveInfoReport).
 */
async function onPatch(request: Request, ctx: Ctx) {
  const id = parseId((await ctx.params).id);
  if (id === null) return badId();

  const guard = await requireAdmin(request);
  if (!guard.ok) return guard.response;
  const body = await parseBody(request, arcadeInfoResolveSchema);
  if (!body.ok) return body.response;

  const done = await resolveInfoReport({ ...body.value, id, adminId: guard.user.playerId });
  return done
    ? NextResponse.json({ resolved: body.value.action })
    : notFound('그 제보를 찾지 못했어요. 이미 처리됐을 수 있어요');
}

export const PATCH = handle(onPatch);
