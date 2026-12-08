'use client';

import Link from 'next/link';

import { Fragment, useCallback, useEffect, useState } from 'react';
import { REVIEWS_PAGE_SIZE, timeAgo, type ArcadeReview } from '@/lib/community-types';
import {
  REVIEW_SUMMARY_KEYS,
  REVIEW_SUMMARY_MIN,
  summaryBasisLabel,
  type ReviewSummaryView,
} from '@/lib/review-summary-types';
import { totalPagesOf } from '@/lib/board-types';
import type { Arcade } from '@/lib/types';
import { useBlockedIds } from '@/lib/use-blocks';
import { usePlayerId } from '@/lib/use-player';
import { useIsAdmin } from '@/lib/use-session';
import EmoticonPicker from './EmoticonPicker';
import EmoticonText from './EmoticonText';
import Pagination from './Pagination';
import ReportMenu from './ReportMenu';
import StarRating from './StarRating';

interface Props {
  arcade: Arcade;
  onArcadeChanged: (arcade: Arcade) => void;
}

/** 연결이 끊겨 fetch 자체가 못 나간 경우의 고정 문구 (docs/DESIGN-GUIDE.md §4) */
const NETWORK_ERROR = '연결이 잠깐 끊겼어요. 다시 시도해 주세요';

export default function ArcadeReviews({ arcade, onArcadeChanged }: Props) {
  const playerId = usePlayerId();
  const isAdmin = useIsAdmin();

  const [reviews, setReviews] = useState<ArcadeReview[]>([]);
  const [rating, setRating] = useState(0);
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 1-based. 목록이 줄어 지금 쪽이 비면 마지막 쪽으로 당깁니다 (아래 clamp) */
  const [page, setPage] = useState(1);

  /**
   * AI 요약. 리뷰가 REVIEW_SUMMARY_MIN 개 이상일 때만 묻습니다.
   * 첫 사람은 만드는 데 몇 초가 걸리므로 '만드는 중' 을 따로 보여 줍니다 —
   * 그 사이 빈 상자는 고장으로 읽힙니다.
   */
  const [summary, setSummary] = useState<
    | { kind: 'idle' }
    | { kind: 'loading' }
    | { kind: 'ready'; view: ReviewSummaryView }
    | { kind: 'error'; message: string }
  >({ kind: 'idle' });

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/arcades/${arcade.id}/reviews`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? '리뷰를 불러오지 못했어요. 다시 시도해 주세요');
      setReviews((data.reviews as ArcadeReview[]) ?? []);
    } catch (e) {
      // fetch 가 못 나가면 TypeError('Failed to fetch') 다 — 영어 원문을 그대로 띄우지 않는다
      setError(
        e instanceof TypeError
          ? NETWORK_ERROR
          : e instanceof Error
            ? e.message
            : '리뷰를 불러오지 못했어요. 다시 시도해 주세요',
      );
    }
  }, [arcade.id]);

  useEffect(() => {
    // 다른 오락실을 열면 목록이 통째로 바뀝니다 — 3쪽을 보고 있었어도 1쪽부터.
    setPage(1);
    void load();
  }, [load]);

  // 목록이 바뀔 때마다(불러오기 · 등록 · 삭제) 요약을 다시 묻습니다. 서버는 리뷰가
  // 바뀌면 저장된 요약을 지우므로 이 요청이 새 요약을 만들거나, 아니면 저장된 것을 돌려줍니다.
  useEffect(() => {
    if (reviews.length < REVIEW_SUMMARY_MIN) {
      setSummary({ kind: 'idle' });
      return;
    }
    let alive = true;
    setSummary({ kind: 'loading' });
    void (async () => {
      try {
        const url = `/api/arcades/${arcade.id}/reviews/summary`;
        let res = await fetch(url, { cache: 'no-store' });
        let data = (await res.json().catch(() => ({}))) as {
          summary?: ReviewSummaryView | null;
          reason?: string;
          error?: string;
        };
        // GET 은 저장된 요약만 읽습니다. 없거나 낡았으면 만들어 달라고 POST 를 보냅니다 (2026-11-29 —
        // 만들기는 모델 비용이 드는 쓰기라 GET 에서 뺐습니다. 미리 불러오기 · 로봇이 비용을 쓰지 않게)
        if (alive && res.ok && !data.summary && (data.reason === 'missing' || data.reason === 'stale')) {
          res = await fetch(url, { method: 'POST' });
          data = (await res.json().catch(() => ({}))) as typeof data;
        }
        if (!alive) return;
        if (!res.ok || !data.summary) {
          setSummary({
            kind: 'error',
            message: data.error ?? '요약을 불러오지 못했어요. 다시 시도해 주세요',
          });
          return;
        }
        setSummary({ kind: 'ready', view: data.summary });
      } catch {
        if (alive) setSummary({ kind: 'error', message: NETWORK_ERROR });
      }
    })();
    return () => {
      alive = false;
    };
  }, [arcade.id, reviews]);

  // 오락실이나 플레이어가 바뀌면 내가 이미 쓴 리뷰를 폼에 채워 "수정" 이 되게 한다.
  const mine = playerId ? reviews.find((r) => r.playerId === playerId) : undefined;
  // 내가 차단한 사람의 리뷰는 가린다 (lib/use-blocks.ts). 평점 · 요약은 그대로 둔다 — 모두에게 같은 값이다.
  const blockedIds = useBlockedIds();
  const visible = reviews.filter((r) => !blockedIds.has(r.playerId));
  const hiddenCount = reviews.length - visible.length;
  const totalPages = totalPagesOf(visible.length, REVIEWS_PAGE_SIZE);
  const currentPage = Math.min(page, totalPages);
  const pageItems = visible.slice(
    (currentPage - 1) * REVIEWS_PAGE_SIZE,
    currentPage * REVIEWS_PAGE_SIZE,
  );
  useEffect(() => {
    setRating(mine?.rating ?? 0);
    setBody(mine?.body ?? '');
    setError(null);
  }, [mine?.id, mine?.rating, mine?.body]);

  /** 고른 이모티콘을 본문 끝에 붙인다. 화면 maxLength 는 타이핑만 막으므로 여기서도 본다 */
  const addEmoticon = (token: string) => {
    setBody((v) => (v.length + token.length > 1000 ? v : v + token));
  };

  const save = async () => {
    if (!playerId || rating === 0) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/arcades/${arcade.id}/reviews`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rating, body: body.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? '리뷰를 저장하지 못했어요. 다시 시도해 주세요');
        return;
      }
      setReviews(data.reviews as ArcadeReview[]);
      if (data.arcade) onArcadeChanged(data.arcade as Arcade);
    } catch {
      setError(NETWORK_ERROR);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!playerId) return;
    // 되돌릴 수 없는 일은 한 번 묻습니다 (docs/DESIGN-GUIDE.md §4 — 되돌릴 수 없는 확인)
    if (!window.confirm('내 리뷰를 지울까요? 되돌릴 수 없어요.')) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/arcades/${arcade.id}/reviews`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? '리뷰를 지우지 못했어요. 다시 시도해 주세요');
        return;
      }
      setReviews(data.reviews as ArcadeReview[]);
      setRating(0);
      setBody('');
      if (data.arcade) onArcadeChanged(data.arcade as Arcade);
    } catch {
      setError(NETWORK_ERROR);
    } finally {
      setBusy(false);
    }
  };

  /** 관리자가 남의 리뷰를 지웁니다 — 글 삭제와 같이 한 번 묻고, 되돌릴 수 없다고 알립니다 */
  const removeAsAdmin = async (review: ArcadeReview) => {
    if (!window.confirm(`${review.nickname} 님의 리뷰를 지울까요? 평점도 다시 계산되고 되돌릴 수 없어요.`)) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/arcades/${arcade.id}/reviews/${review.id}`, {
        method: 'DELETE',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? '리뷰를 지우지 못했어요. 다시 시도해 주세요');
        return;
      }
      setReviews(data.reviews as ArcadeReview[]);
      if (data.arcade) onArcadeChanged(data.arcade as Arcade);
    } catch {
      setError('네트워크 오류');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="section">
      <h3>
        리뷰
        {arcade.reviewCount > 0 && (
          <span className="rating-inline">
            <StarRating value={arcade.ratingAvg} />
            <strong>{arcade.ratingAvg?.toFixed(1)}</strong>
            <span className="muted small">{arcade.reviewCount}개</span>
          </span>
        )}
      </h3>

      {!playerId ? (
        <p className="muted small">
          <Link href="/login?next=%2Ffinder">로그인</Link>하면 리뷰를 남길 수 있어요
        </p>
      ) : (
        <div className="review-form">
          <div className="review-form-head">
            <StarRating value={rating === 0 ? null : rating} onChange={setRating} disabled={busy} />
            <span className="muted small">{mine ? '내가 남긴 리뷰예요' : '평점을 골라 주세요'}</span>
          </div>
          <textarea
            rows={3}
            maxLength={1000}
            aria-label="리뷰 내용"
            placeholder="기계 상태, 대기, 찾아가는 길 등 다음 사람에게 도움이 될 내용"
            value={body}
            onChange={(e) => setBody(e.target.value)}
          />
          <div className="form-actions">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={busy || rating === 0}
              onClick={save}
            >
              {mine ? '고친 리뷰 저장하기' : '리뷰 남기기'}
            </button>
            <EmoticonPicker disabled={busy} onPick={addEmoticon} />
          </div>
          {error && <p className="warn">{error}</p>}
          {/* 되돌릴 수 없는 지우기는 주 버튼과 같은 줄에 두지 않는다 (docs/DESIGN-GUIDE.md §1-2) */}
          {mine && (
            <div className="form-actions">
              <button
                type="button"
                className="btn btn-sm btn-danger"
                disabled={busy}
                onClick={remove}
              >
                내 리뷰 지우기
              </button>
            </div>
          )}
        </div>
      )}

      {/*
        AI 요약 — 리뷰가 다섯 개를 넘을 때만. 사람이 쓴 카드와 같은 모양이면 누가 쓴
        글인지 헷갈리므로 점선 상자에 'AI 요약' 딱지를 붙입니다(기종 추정과 같은 결).
        별점 평균은 서버가 SQL 로 낸 값이라 모델 답과 섞이지 않습니다.
      */}
      {reviews.length >= REVIEW_SUMMARY_MIN && summary.kind !== 'idle' && (
        <section className="review-summary" aria-live="polite">
          <p className="guess-head">
            <span className="guess-tag">AI 요약</span>
            {summary.kind === 'loading' && <span>리뷰 {reviews.length}개를 읽고 요약하는 중…</span>}
            {summary.kind === 'ready' && (
              <span>
                {summaryBasisLabel(summary.view)}
                {summary.view.ratingAvg !== null && ` · 평균 ★ ${summary.view.ratingAvg.toFixed(1)}`}
              </span>
            )}
            {summary.kind === 'error' && <span>요약 없음</span>}
          </p>
          {summary.kind === 'ready' &&
            (REVIEW_SUMMARY_KEYS.some(({ key }) => summary.view.summary[key]) ? (
              <dl>
                {REVIEW_SUMMARY_KEYS.filter(({ key }) => summary.view.summary[key]).map(({ key, label }) => (
                  <Fragment key={key}>
                    <dt>{label}</dt>
                    <dd>{summary.view.summary[key]}</dd>
                  </Fragment>
                ))}
              </dl>
            ) : (
              <p className="muted small">리뷰에서 요약할 만한 내용을 아직 찾지 못했어요</p>
            ))}
          {summary.kind === 'error' && <p className="warn small">{summary.message}</p>}
        </section>
      )}

      {hiddenCount > 0 && (
        <p className="muted small blocked-note">차단한 사용자의 리뷰 {hiddenCount}개를 가렸어요.</p>
      )}
      {visible.length === 0 ? (
        reviews.length === 0 && (
          <p className="muted small">아직 리뷰가 없어요. 다녀왔다면 첫 리뷰를 남겨 주세요</p>
        )
      ) : (
        <>
          <ul className="review-list">
            {pageItems.map((r) => (
              <li key={r.id} className={r.playerId === playerId ? 'is-mine' : ''}>
                <div className="review-head">
                  <StarRating value={r.rating} />
                  <strong>{r.nickname}</strong>
                  <span className="muted small">{timeAgo(r.updatedAt)}</span>
                  {isAdmin && r.playerId !== playerId && (
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      disabled={busy}
                      title="관리자 권한으로 남의 리뷰 지우기"
                      onClick={() => removeAsAdmin(r)}
                    >
                      삭제
                    </button>
                  )}
                  {!isAdmin && (
                    <ReportMenu
                      targetType="arcade_review"
                      targetId={r.id}
                      author={{ playerId: r.playerId, nickname: r.nickname }}
                    />
                  )}
                </div>
                {r.body && (
                  <p className="review-body">
                    <EmoticonText text={r.body} />
                  </p>
                )}
              </li>
            ))}
          </ul>
          <Pagination
            page={currentPage}
            total={visible.length}
            pageSize={REVIEWS_PAGE_SIZE}
            onChange={setPage}
          />
        </>
      )}
    </div>
  );
}
