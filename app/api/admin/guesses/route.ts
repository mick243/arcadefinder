import { NextResponse } from 'next/server';
import { handle } from '@/lib/api-errors';
import { requireAdmin } from '@/lib/auth';
import { listGuessesForReview } from '@/lib/moderation';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * AI 보유 기종 추정 검수 (관리자 전용)
 *
 *   GET    /api/admin/guesses                              검수 대기 중인 추정 (lib/machine-guess.ts 가 쌓은 것)
 *   PATCH  /api/admin/guesses/:arcadeId/:machineId {action: 'approve'}  승인 — 보유 기종에 넣고(기체 1대) 추정은 지움
 *   DELETE /api/admin/guesses/:arcadeId/:machineId                     버리기
 *   — [arcadeId]/[machineId]/route.ts (2026-11-29 에 본문 · 쿼리에서 경로로 옮김)
 *
 * 예전에는 추정이 상세 화면에 "AI가 찾은 기종" 으로만 뜨고, 확정하려면 오락실 수정 폼에서 손으로
 * 다시 넣어야 했습니다 (2026-11-20 문제점 조사).
 */
async function onGet(request: Request) {
  const guard = await requireAdmin(request);
  if (!guard.ok) return guard.response;
  return NextResponse.json(
    { guesses: await listGuessesForReview() },
    { headers: { 'cache-control': 'no-store' } },
  );
}

export const GET = handle(onGet);
