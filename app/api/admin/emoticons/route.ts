import { NextResponse } from 'next/server';
import { handle } from '@/lib/api-errors';
import { requireAdmin } from '@/lib/auth';
import { listEmoticonsForAdmin, normalizeAdminQuery } from '@/lib/emoticons';
import { pageMeta } from '@/lib/paging';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/admin/emoticons?status=live|deleted|all&q=&limit=&offset= — 이모티콘 관리 목록. **관리자만.**
 *
 * 2026-11-30 에 `/api/emoticons/admin?page=&pageSize=` 에서 옮겼습니다(RESTful 점검 ③ · ⑦) — 관리자 목록은
 * 모두 `/api/admin/*` 아래에 두고(신고 · 계정 · 추정 · 정보 고침과 같은 자리), 쪽 나누기는 다른 목록과 같은
 * limit · offset 으로(lib/paging.ts).
 *
 * 공개 목록(GET /api/emoticons)과 주소를 갈라 둔 이유는 그대로입니다: 그쪽은 고르는 칸이 부르는 가벼운 표
 * (id · 이름)이고 지운 것을 절대 담지 않습니다. 여기는 지운 것 · 올린 사람 · 크기까지 보이는 관리자용이라,
 * **같은 주소에 관리자면 더 보여 주는** 식으로 섞으면 언젠가 조건을 빠뜨려 지운 것이 고르는 칸에 뜹니다.
 *
 * 응답 `{ rows, total, hasMore, limit, offset }` — limit · offset 은 서버가 다듬은 값입니다.
 */
async function onGet(request: Request) {
  const guard = await requireAdmin(request);
  if (!guard.ok) return guard.response;
  const query = normalizeAdminQuery(new URL(request.url).searchParams);
  const { rows, total } = await listEmoticonsForAdmin(query);
  return NextResponse.json({ rows, ...pageMeta({ limit: query.limit, offset: query.offset }, total, rows.length) });
}

export const GET = handle(onGet);
