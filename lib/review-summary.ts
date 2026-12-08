import { ThinkingLevel, Type } from '@google/genai';
import { EMOTICON_TOKEN_RE } from './community-types';
import { getEmoticonsByIds } from './emoticons';
// 모델 · 연결 실패 판단은 네 기능이 함께 씁니다. isTransportError: undici 는 TLS·DNS·연결 끊김을
// 전부 `TypeError: fetch failed` 로 던지고, 재시작 직후 첫 호출이 이걸로 한 번 떨어지는 것을 봤습니다 (2026-09-17).
import { geminiClient, geminiModel, geminiTimeout, GEMINI_TIMEOUT_MS, isTransportError } from './gemini';
import type { Prisma } from './generated/prisma/client.ts';
import { getPrismaClient, iso, num } from './prisma';
import { listReviews } from './reviews';
import {
  limitImages,
  prepareReviewParts,
  REVIEW_SUMMARY_KEYS,
  REVIEW_SUMMARY_MAX_REVIEWS,
  REVIEW_SUMMARY_MIN,
  selectReviewsForSummary,
  type ReviewSummary,
  type ReviewSummaryView,
} from './review-summary-types';
import { read } from './uploads';
import { logger } from './log';

const log = logger('review-summary');

/**
 * 오락실 **한 곳**의 리뷰를 세 줄로 요약해 arcade_review_summaries 에 저장합니다
 * (db/migrate-073-review-summaries.sql).
 *
 * 부르는 곳은 POST /api/arcades/:id/reviews/summary 하나입니다(GET 은 저장된 것만 읽음 · 2026-11-29) — 상세를 여는 사람이
 * 저장된 요약이 없거나 낡았을 때 한 번 만듭니다. 리뷰를 쓰거나 지우면 lib/reviews.ts
 * 가 저장된 줄을 지우므로, 다음 사람이 새로 만듭니다.
 *
 * ─── 이모티콘만 있는 리뷰는 그림으로 보냅니다 ──────────────
 * 글이 없으면 이름만으로는 부족합니다("Hmm" 이라는 이름은 감정을 말해 주지 않습니다).
 * 그 리뷰의 이모티콘 파일을 inlineData 로 붙여 모델이 그림을 보게 합니다. 글이 있는
 * 리뷰는 이모티콘을 이름으로 바꿔 글에 끼웁니다 — 판단은 lib/review-summary-types.ts
 * prepareReviewParts 가 하고(순수 함수, 테스트 있음), 여기는 파일만 읽어 붙입니다.
 *
 * ─── 한 요청의 분량에 상한이 있습니다 (2026-09-28) ──────────
 * 최근 리뷰 60개 · 본문 15,000자 · 서로 다른 그림 4장까지만 보냅니다(lib/review-summary-types.ts).
 * 상한이 없을 때 리뷰 300개(이모티콘만 40개)인 오락실의 요청이 27.8MB 였습니다 — 같은 그림을
 * 리뷰마다 다시 붙였기 때문입니다. 저장하는 review_count 는 **전체** 수(낡음 판정용)이고, 실제로
 * 읽은 수는 summary JSON 의 basedOn 에 함께 둡니다 — 화면이 "최근 후기 N개 기준" 이라고 밝힙니다.
 *
 * ─── 숫자는 모델에 맡기지 않습니다 ────────────────────────
 * 별점 평균은 arcades.rating_avg(SQL)에서 읽습니다. 모델이 "평균 4.2" 라고 적으면
 * 그 값이 맞는지 아무도 모릅니다. 프롬프트에서도 숫자를 적지 말라고 합니다.
 */

/**
 * inlineData 로 보낼 수 있는 그림 형식.
 *
 * 공식 문서 목록에는 png·jpeg·webp·heic·heif 만 있지만, **gif 도 실제로 받습니다**
 * (2026-09-17 에 이 저장소의 이모티콘 파일로 확인). 이 프로젝트의 이모티콘은 대부분
 * gif 라 이걸 빼면 기능이 거의 비어 버립니다. 언젠가 거절하기 시작하면 아래 fallback
 * (이름만 보냄)으로 조용히 내려갑니다 — 요약 자체는 계속 됩니다.
 */
const IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
/** 이모티콘 등록 상한(EMOTICON_MAX_BYTES)과 같습니다. 그보다 큰 파일은 있을 수 없지만, 있다면 보내지 않습니다 */
const IMAGE_MAX_BYTES = 2 * 1024 * 1024;

export class ReviewSummaryUnavailable extends Error {}
export class NotEnoughReviews extends Error {}

const schema = {
  type: Type.OBJECT,
  properties: {
    good: { type: Type.STRING, nullable: true, description: '좋은 점 — 한 문장. 리뷰에 없으면 null' },
    bad: { type: Type.STRING, nullable: true, description: '아쉬운 점 — 한 문장. 없으면 null' },
    condition: {
      type: Type.STRING,
      nullable: true,
      description: '기체 상태(센서·발판·모니터·음향) — 한 문장. 없으면 null',
    },
  },
  required: ['good', 'bad', 'condition'],
};

const SYSTEM = `당신은 오락실 리뷰를 요약하는 편집자입니다. 아래 리뷰들만 근거로 세 칸을 채우세요.

- good: 좋은 점 / bad: 아쉬운 점 / condition: 기체 상태(센서·발판·모니터·음향)
- 각 칸은 한국어 평서문 한 문장, 60자 이내.
- 대기 시간·혼잡도·사람이 많다/적다는 **어느 칸에도 적지 마세요.** 손님이 몇 명 오느냐는 지점이 어떻게 할 수 있는 일이 아니라 지점 평가가 아닙니다. 리뷰가 대기 얘기만 하면 그 리뷰는 요약에서 빼세요.
- 리뷰에 없는 내용은 지어내지 말고 그 칸을 null 로 두세요. 빈 칸이 틀린 문장보다 낫습니다.
- 그림(이모티콘)만 있는 리뷰는 그림이 나타내는 감정·태도를 그 리뷰의 뜻으로 삼되, 함께 적힌 별점과 같이 보세요.
- 별점 평균·리뷰 수 같은 숫자는 적지 마세요. 따로 계산됩니다.
- 특정 작성자를 가리키지 마세요. "한 리뷰는", "여러 리뷰가" 처럼 적으세요.`;

type Part =
  | { text: string }
  /** 그림 조각. `fallback` 은 그림을 보낼 수 없을 때 대신 넣을 한 줄(이름만) */
  | { inlineData: { mimeType: string; data: string }; fallback: string };

/** 그림 조각을 전부 이름 한 줄로 바꾼 사본 — 본문이 수 KB 로 줄어듭니다 */
function withoutImages(parts: Part[]): { text: string }[] {
  return parts.map((p) => ('inlineData' in p ? { text: p.fallback } : p));
}

/** 모델이 준 값을 화면에 그대로 내보낼 수 있게 다듬습니다 — 빈 문자열은 null, 길면 자름 */
function tidy(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.replace(/\s+/g, ' ').trim();
  return s === '' ? null : s.slice(0, 200);
}

export type SummaryLookup =
  | { kind: 'ready'; view: ReviewSummaryView }
  /** 저장된 것이 없거나(missing) 리뷰 수가 달라 낡았음(stale) */
  | { kind: 'missing' | 'stale'; reviewCount: number; ratingAvg: number | null }
  | { kind: 'no-arcade' };

/**
 * 저장된 요약을 봅니다. 모델을 부르지 않습니다.
 *
 * 낡았는지는 `review_count` 비교로 봅니다. 같은 사람이 리뷰를 **고친** 경우는 수가
 * 같아 여기서 못 잡지만, 그때는 lib/reviews.ts 가 줄을 지워 두므로 missing 이 됩니다.
 */
export async function lookupReviewSummary(arcadeId: number): Promise<SummaryLookup> {
  const prisma = await getPrismaClient();
  const r = await prisma.arcades.findUnique({
    where: { id: arcadeId },
    select: {
      review_count: true,
      rating_avg: true,
      arcade_review_summaries: { select: { review_count: true, summary: true, created_at: true } },
    },
  });
  if (!r) return { kind: 'no-arcade' };

  const reviewCount = r.review_count;
  const ratingAvg = num(r.rating_avg);
  const cached = r.arcade_review_summaries;
  if (!cached || !cached.summary) return { kind: 'missing', reviewCount, ratingAvg };
  if (cached.review_count !== reviewCount) return { kind: 'stale', reviewCount, ratingAvg };

  // 저장된 JSON 에는 세 칸과 basedOn(읽은 수)이 같이 있습니다. 화면에는 세 칸만 summary 로 넘깁니다.
  const stored = cached.summary as Record<string, unknown>;
  return {
    kind: 'ready',
    view: {
      summary: Object.fromEntries(REVIEW_SUMMARY_KEYS.map(({ key }) => [key, stored[key] ?? null])) as unknown as ReviewSummary,
      reviewCount: cached.review_count,
      basedOn: typeof stored.basedOn === 'number' ? stored.basedOn : null,
      ratingAvg,
      createdAt: iso(cached.created_at),
    },
  };
}

/**
 * 리뷰를 읽어 모델에 보내고, 받은 세 칸을 저장한 뒤 돌려줍니다.
 *
 * 같은 오락실을 여럿이 동시에 열면 **진행 중인 한 번을 같이 기다립니다** (2026-11-25).
 * 전에는 연 사람 수만큼 모델을 불렀습니다 — 결과는 UPSERT 라 같았지만 호출 값과 전체
 * 하루 상한(200회)이 사람 수만큼 나갔습니다. 같이 기다리는 쪽은 자기 것을 새로 만드는
 * 것보다 늦지 않으므로 잃는 것이 없습니다. 프로세스 하나 안에서만 묶입니다
 * (운영은 INSTANCES=1).
 */
const building = new Map<number, Promise<ReviewSummaryView>>();

export function buildReviewSummary(arcadeId: number): Promise<ReviewSummaryView> {
  const running = building.get(arcadeId);
  if (running) return running;
  const job = buildReviewSummaryOnce(arcadeId).finally(() => building.delete(arcadeId));
  building.set(arcadeId, job);
  return job;
}

async function buildReviewSummaryOnce(arcadeId: number): Promise<ReviewSummaryView> {
  const ai = geminiClient();
  if (!ai) {
    // 원인은 로그에, 화면에는 사람이 읽을 말만 (docs/DESIGN-GUIDE.md §6)
    log.warn('GEMINI_API_KEY 가 없어 요약하지 않습니다');
    throw new ReviewSummaryUnavailable('지금은 AI 요약을 만들 수 없어요');
  }

  const prisma = await getPrismaClient();
  const total = await prisma.arcade_reviews.count({ where: { arcade_id: arcadeId } });
  if (total < REVIEW_SUMMARY_MIN) {
    throw new NotEnoughReviews(`리뷰가 ${REVIEW_SUMMARY_MIN}개 모이면 요약해 드려요`);
  }
  // 최근 것부터 상한만큼 — 전부 읽어 오지 않습니다.
  const reviews = selectReviewsForSummary(await listReviews(arcadeId, { limit: REVIEW_SUMMARY_MAX_REVIEWS }));

  // 본문에 박힌 이모티콘 id 를 모아 이름·파일을 한 번에 읽습니다 (지운 것도 — 옛 리뷰).
  const ids: number[] = [];
  for (const r of reviews) {
    for (const m of (r.body ?? '').matchAll(EMOTICON_TOKEN_RE)) ids.push(Number(m[1]));
  }
  const emoticons = await getEmoticonsByIds(ids);
  const names = new Map([...emoticons].map(([id, e]) => [id, e.name]));

  // 같은 그림은 한 번만, 서로 다른 그림은 상한까지만 (limitImages).
  const prepared = limitImages(
    prepareReviewParts(
      reviews.map((r) => ({ rating: r.rating, body: r.body })),
      names,
    ),
  );

  const head =
    reviews.length < total
      ? `오락실 리뷰 ${total}개 중 최근 ${reviews.length}개입니다. 최근 것부터입니다.`
      : `오락실 리뷰 ${reviews.length}개입니다. 최근 것부터입니다.`;
  const parts: Part[] = [{ text: head }];
  for (const p of prepared) {
    if (p.kind === 'text') {
      parts.push({ text: p.text });
      continue;
    }
    // 이모티콘만 있는 리뷰의 그림. 파일이 없거나 형식이 안 맞으면 이름만 — 요약은 계속됩니다.
    const e = emoticons.get(p.emoticonId);
    const buf = e && IMAGE_MIMES.has(e.mime) ? await read(e.storageKey) : null;
    if (!e || !buf || buf.byteLength > IMAGE_MAX_BYTES) {
      parts.push({ text: `(이모티콘 "${p.label}" — 그림을 보낼 수 없어 이름만 적습니다)` });
      continue;
    }
    parts.push({
      inlineData: { mimeType: e.mime, data: buf.toString('base64') },
      fallback: `(이모티콘 "${p.label}" — 그림을 보낼 수 없어 이름만 적습니다)`,
    });
  }

  const images = parts.filter((p) => 'inlineData' in p).length;
  // 본문은 남기지 않습니다 — 얼마나 큰 요청이었는지만 (운영에서 비용·실패를 볼 때 씁니다).
  const model = geminiModel();
  log.info('리뷰 요약', { arcadeId, reviews: reviews.length, total, images, model });

  const call = (body: Part[]) =>
    ai.models.generateContent({
      model,
      // SDK 에는 우리 fallback 필드를 넘기지 않습니다 — 모르는 키를 거절할 수 있습니다.
      contents: [{ role: 'user', parts: body.map((p) => ('inlineData' in p ? { inlineData: p.inlineData } : p)) }],
      config: {
        // 시도마다 새 신호 — 끊긴 연결을 다시 보낼 때 앞 시도의 남은 시간을 물려받지 않게 (R29)
        abortSignal: geminiTimeout(GEMINI_TIMEOUT_MS.summary),
        // 세 줄 요약이라 깊게 생각할 일이 아닙니다. 생각 토큰은 출력 값으로 매겨집니다.
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        systemInstruction: SYSTEM,
        responseMimeType: 'application/json',
        responseSchema: schema,
        maxOutputTokens: 1500,
      },
    });

  /*
    시도 순서 — 그림 포함 → 그림 포함(재시도) → 그림 없이.

    이 PC 에서 1.4MB 짜리 요청이 간헐적으로 `fetch failed` 로 끊기는 것을 봤습니다
    (2026-09-17 · 같은 본문이 바로 다음엔 통과). 두 번 연속 끊기면 그림을 빼고 이름만으로
    한 번 더 보냅니다 — 본문이 수 KB 라 거의 확실히 통과하고, 요약의 뼈대(글이 있는
    리뷰)는 그대로입니다. 이모티콘만 있는 리뷰는 이때 이름으로만 반영됩니다. 그림을
    못 본 요약을 저장하는 것과 502 를 돌려주는 것 중, 사용자에게는 앞이 낫습니다.
    API 가 거절한 오류(400·429 등)는 재시도하지 않습니다 — 다시 보내도 같은 답입니다.
  */
  const attempts: { label: string; body: Part[] }[] = [
    { label: '그림 포함', body: parts },
    { label: '그림 포함 · 재시도', body: parts },
    { label: '그림 없이', body: images > 0 ? withoutImages(parts) : parts },
  ];
  let res: Awaited<ReturnType<typeof call>> | undefined;
  for (let i = 0; i < attempts.length; i++) {
    try {
      res = await call(attempts[i].body);
      if (i > 0) log.warn('다른 경로로 성공', { arcadeId, via: attempts[i].label });
      break;
    } catch (err) {
      const last = i === attempts.length - 1;
      if (!isTransportError(err) || last) throw err;
      log.warn('연결 실패 — 다른 경로로 다시', { arcadeId, failed: attempts[i].label, next: attempts[i + 1].label });
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  if (!res) throw new Error('요약 호출이 끝나지 않았습니다');

  const parsed = JSON.parse(res.text ?? '{}') as Record<string, unknown>;
  const summary = Object.fromEntries(
    REVIEW_SUMMARY_KEYS.map(({ key }) => [key, tidy(parsed[key])]),
  ) as unknown as ReviewSummary;

  const summaryJson = { ...summary, basedOn: reviews.length } as unknown as Prisma.InputJsonValue;
  // 저장(UPSERT)과 평점 읽기를 한 트랜잭션 묶음으로 — 옛 SQL 은 RETURNING 안의 서브쿼리 하나였습니다.
  const [saved, arcade] = await prisma.$transaction([
    prisma.arcade_review_summaries.upsert({
      where: { arcade_id: arcadeId },
      create: { arcade_id: arcadeId, review_count: total, summary: summaryJson, model },
      update: { review_count: total, summary: summaryJson, model, created_at: new Date() },
      select: { created_at: true },
    }),
    prisma.arcades.findUnique({ where: { id: arcadeId }, select: { rating_avg: true } }),
  ]);
  return {
    summary,
    reviewCount: total,
    basedOn: reviews.length,
    ratingAvg: num(arcade?.rating_avg ?? null),
    createdAt: iso(saved.created_at),
  };
}
