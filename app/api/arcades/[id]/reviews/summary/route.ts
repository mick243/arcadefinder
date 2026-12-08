import { NextResponse } from 'next/server';
import { classifyGeminiError, describeGeminiFailure } from '@/lib/gemini';
import { badId, fail, handle, notFound, parseId } from '@/lib/api-errors';
import { consume, DAY_MS, limitFromEnv, retryAfterLabel } from '@/lib/rate-limit';
import {
  buildReviewSummary,
  lookupReviewSummary,
  NotEnoughReviews,
  ReviewSummaryUnavailable,
} from '@/lib/review-summary';
import { REVIEW_SUMMARY_MIN } from '@/lib/review-summary-types';
import { logger } from '@/lib/log';

const log = logger('review-summary');

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/** 하루에 새로 만들 수 있는 요약 수(전체). 리뷰가 바뀐 오락실만 다시 만드니 넉넉합니다 */
const GLOBAL_LIMIT = limitFromEnv('REVIEW_SUMMARY_LIMIT_GLOBAL', 200);

/*
  리뷰 AI 요약 (2026-11-29 에 GET · POST 로 나눔 — RESTful 점검 ⑥).

  예전에는 GET 하나가 저장된 요약이 없거나 낡았으면 그 자리에서 Gemini 를 불러 만들고 저장했습니다.
  GET 은 브라우저 미리 불러오기 · 검색 로봇 · 재시도가 마음대로 보내도 되는 요청이라, 사람이 열지도 않았는데
  모델 비용이 나갈 수 있었습니다. 그래서 **GET 은 저장된 것만 읽고**, 만들기는 **POST** 로 옮겼습니다.
  화면(components/ArcadeReviews.tsx)은 GET 이 `reason: stale | missing` 을 주면 이어서 POST 를 보내므로
  사용자가 보는 흐름은 그대로입니다.

  로그인은 요구하지 않습니다. 리뷰 목록(GET /reviews)이 공개인 것과 같은 이유 — 요약은 그 목록을 접은 것이고,
  비로그인이 상세를 열어도 보여야 합니다. 만들기의 비용은 하루 전체 상한(GLOBAL_LIMIT)이 막습니다.
*/

/** 리뷰가 모자라 요약하지 않는 상태 — 200 (정상) */
function notEnough(reviewCount: number) {
  return NextResponse.json({ summary: null, reason: 'not-enough', reviewCount, min: REVIEW_SUMMARY_MIN });
}

/**
 * GET /api/arcades/:id/reviews/summary — **저장된** 요약만. 모델을 부르지 않습니다.
 *
 *   { summary: ReviewSummaryView }                         요약 있음
 *   { summary: null, reason: 'not-enough', reviewCount, min }  리뷰가 모자람
 *   { summary: null, reason: 'missing' | 'stale', reviewCount } 만들 수 있음 → POST
 */
async function onGet(_request: Request, ctx: Ctx) {
  const arcadeId = parseId((await ctx.params).id);
  if (arcadeId === null) return badId();

  const found = await lookupReviewSummary(arcadeId);
  if (found.kind === 'no-arcade') return notFound('오락실을 찾을 수 없어요. 지워졌을 수 있어요');
  if (found.kind === 'ready') return NextResponse.json({ summary: found.view });
  if (found.reviewCount < REVIEW_SUMMARY_MIN) return notEnough(found.reviewCount);
  return NextResponse.json({ summary: null, reason: found.kind, reviewCount: found.reviewCount });
}

/**
 * POST /api/arcades/:id/reviews/summary — 요약을 (다시) 만들어 저장합니다.
 *
 * 저장된 것이 이미 최신이면 모델을 부르지 않고 그것을 돌려줍니다(200) — 두 사람이 동시에 열어도 한 번만 만듭니다.
 *   200 { summary }                                새로 만들었거나 이미 있음
 *   200 { summary: null, reason: 'not-enough' }    리뷰가 모자람
 *   503 { reason: 'limit' | 'unavailable' } · 502 { reason: 'failed' }
 */
async function onPost(_request: Request, ctx: Ctx) {
  const arcadeId = parseId((await ctx.params).id);
  if (arcadeId === null) return badId();

  const found = await lookupReviewSummary(arcadeId);
  if (found.kind === 'no-arcade') return notFound('오락실을 찾을 수 없어요. 지워졌을 수 있어요');
  if (found.kind === 'ready') return NextResponse.json({ summary: found.view });
  if (found.reviewCount < REVIEW_SUMMARY_MIN) return notEnough(found.reviewCount);

  // 여기부터는 모델을 부릅니다 — 하루 상한을 봅니다 (기종 추정의 guess:global 과 같은 장치).
  const all = await consume('review-summary:global', GLOBAL_LIMIT, DAY_MS);
  if (!all.allowed) {
    log.warn('전체 일일 한도 도달', { limit: all.limit, retryAfter: retryAfterLabel(all.retryAfterMs) });
    return fail(503, '오늘은 AI 요약 요청이 많아 잠시 쉬고 있어요. 내일 다시 열어 주세요.', {
      extra: { summary: null, reason: 'limit' },
      retryAfterMs: all.retryAfterMs,
    });
  }

  try {
    return NextResponse.json({ summary: await buildReviewSummary(arcadeId) });
  } catch (err) {
    if (err instanceof NotEnoughReviews) return notEnough(found.reviewCount);
    if (err instanceof ReviewSummaryUnavailable) {
      return fail(503, err.message, { extra: { summary: null, reason: 'unavailable' } });
    }
    // 리뷰 본문은 로그에 남기지 않습니다 — 사용자가 쓴 글입니다. 무엇이 실패했는지만
    // (log 가 Error 의 cause 까지 풀어 적습니다 — lib/log.ts serializeError).
    log.error('요약 실패', { arcadeId, reason: describeGeminiFailure(classifyGeminiError(err)), err });
    return fail(502, '요약을 만들지 못했어요. 조금 뒤에 다시 열어 주세요.', {
      extra: { summary: null, reason: 'failed' },
    });
  }
}

export const GET = handle(onGet);
export const POST = handle(onPost);
