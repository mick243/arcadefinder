'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSession } from '@/lib/use-session';
import {
  formatDwell,
  PAGE_LABEL,
  sortApis,
  sortPages,
  type ApiSort,
  type PageSort,
  type UsageApiRow,
  type UsagePageRow,
  type UsageStats,
} from '@/lib/usage-stats-types';

/**
 * 이용 통계 (`/admin/stats`). **관리자만.**
 *
 * 두 칸입니다 — 화면마다 머문 시간, 서버 요청마다 호출 수. 숫자는 GET /api/admin/stats 가 주고
 * (requireAdmin), 정렬은 여기서 합니다. 화면 문구에는 'API' 대신 '서버 요청' 이라고 씁니다
 * (docs/DESIGN-GUIDE.md §2-1). 주소 패턴(`GET /api/arcades/[id]`)은 값이라 그대로 보여 줍니다.
 *
 * 한 번도 안 연 화면 · 한 번도 안 불린 요청은 정렬과 상관없이 맨 아래에 따로 둡니다 — 평균이 0 이라
 * "짧게 머문 순" 맨 위로 올라오면 진짜로 짧게 머문 화면이 가려집니다.
 */

type Days = 1 | 7 | 30;
const DAYS_LABEL: Record<Days, string> = { 1: '오늘', 7: '최근 7일', 30: '최근 30일' };

type View = 'pages' | 'apis';
const VIEW_LABEL: Record<View, string> = { pages: '화면에 머문 시간', apis: '서버 요청' };

const PAGE_SORT_LABEL: Record<PageSort, string> = {
  long: '오래 머문 순',
  short: '짧게 머문 순',
  views: '많이 연 순',
};

const API_SORT_LABEL: Record<ApiSort, string> = {
  most: '많이 불린 순',
  least: '적게 불린 순',
  slow: '오래 걸린 순',
};

type Load = { kind: 'loading' } | { kind: 'failed'; message: string } | { kind: 'ready'; data: UsageStats };

const OFFLINE = '연결이 잠깐 끊겼어요. 다시 시도해 주세요';

function NotFound() {
  return (
    <main className="login-page">
      <section className="login-card">
        <h1>이런 주소는 없어요</h1>
        <p className="muted small">주소가 바뀌었거나 잘못 적힌 것 같아요.</p>
        <div className="form-actions">
          <Link className="btn btn-primary btn-sm" href="/">
            오락실 파인더
          </Link>
        </div>
      </section>
    </main>
  );
}

const n = (v: number) => v.toLocaleString('ko-KR');
function SortSeg<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: Record<T, string>;
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <div className="seg seg-sm" role="tablist" aria-label={label}>
      {(Object.keys(options) as T[]).map((k) => (
        <button
          key={k}
          type="button"
          role="tab"
          aria-selected={value === k}
          className={value === k ? 'is-on' : undefined}
          onClick={() => onChange(k)}
        >
          {options[k]}
        </button>
      ))}
    </div>
  );
}

function PagesTable({ rows }: { rows: UsagePageRow[] }) {
  const [sort, setSort] = useState<PageSort>('long');
  const { seen, unseen } = useMemo(() => sortPages(rows, sort), [rows, sort]);
  const label = (p: string) => PAGE_LABEL[p] ?? p;

  return (
    <>
      <div className="admin-toolbar">
        <SortSeg label="정렬" options={PAGE_SORT_LABEL} value={sort} onChange={setSort} />
        <span className="muted small admin-count">연 화면 {seen.length}개</span>
      </div>
      {seen.length === 0 ? (
        <p className="muted small">이 기간에 열린 화면이 아직 없어요. 화면을 열고 1분쯤 지나면 여기에 쌓여요.</p>
      ) : (
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th scope="col">화면</th>
                <th scope="col">평균 머문 시간</th>
                <th scope="col">연 횟수</th>
                <th scope="col">머문 시간 합</th>
              </tr>
            </thead>
            <tbody>
              {seen.map((r) => (
                <tr key={r.page}>
                  <td>
                    {label(r.page)} <span className="muted small">{r.page}</span>
                  </td>
                  <td>
                    <strong>{formatDwell(r.avgDwellMs)}</strong>
                  </td>
                  <td>{n(r.views)}번</td>
                  <td>{formatDwell(r.dwellMs)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {unseen.length > 0 && (
        <details className="usage-unseen">
          <summary className="small">아무도 안 연 화면 {unseen.length}개</summary>
          <p className="muted small">{unseen.map((r) => `${label(r.page)}(${r.page})`).join(' · ')}</p>
        </details>
      )}
    </>
  );
}

function ApisTable({ rows }: { rows: UsageApiRow[] }) {
  const [sort, setSort] = useState<ApiSort>('most');
  const { called, never } = useMemo(() => sortApis(rows, sort), [rows, sort]);

  return (
    <>
      <div className="admin-toolbar">
        <SortSeg label="정렬" options={API_SORT_LABEL} value={sort} onChange={setSort} />
        <span className="muted small admin-count">
          불린 요청 {called.length}개 / 전체 {rows.length}개
        </span>
      </div>
      {called.length === 0 ? (
        <p className="muted small">이 기간에 들어온 서버 요청이 아직 없어요. 1분쯤 지나면 여기에 쌓여요.</p>
      ) : (
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th scope="col">요청 주소</th>
                <th scope="col">호출 수</th>
                <th scope="col">서버 오류</th>
                <th scope="col">평균 처리 시간</th>
              </tr>
            </thead>
            <tbody>
              {called.map((r) => (
                <tr key={`${r.method} ${r.route}`}>
                  <td>
                    <code>
                      {r.method} {r.route}
                    </code>
                  </td>
                  <td>
                    <strong>{n(r.calls)}번</strong>
                  </td>
                  <td>{r.errors > 0 ? <span className="warn">{n(r.errors)}번</span> : <span className="muted">없음</span>}</td>
                  <td>{n(r.avgMs)}ms</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {never.length > 0 && (
        <details className="usage-unseen">
          <summary className="small">한 번도 안 불린 요청 {never.length}개</summary>
          <ul className="usage-never muted small">
            {never.map((r) => (
              <li key={`${r.method} ${r.route}`}>
                <code>
                  {r.method} {r.route}
                </code>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

export default function UsageStatsPanel() {
  const user = useSession();
  const [days, setDays] = useState<Days>(7);
  const [view, setView] = useState<View>('pages');
  const [load, setLoad] = useState<Load>({ kind: 'loading' });

  const fetchStats = useCallback(async () => {
    setLoad({ kind: 'loading' });
    try {
      const res = await fetch(`/api/admin/stats?days=${days}`, { cache: 'no-store' });
      const data = (await res.json().catch(() => ({}))) as UsageStats & { error?: string };
      setLoad(
        res.ok
          ? { kind: 'ready', data }
          : { kind: 'failed', message: data.error ?? '통계를 불러오지 못했어요. 다시 시도해 주세요' },
      );
    } catch {
      setLoad({ kind: 'failed', message: OFFLINE });
    }
  }, [days]);

  useEffect(() => {
    if (user?.isAdmin) void fetchStats();
  }, [user?.isAdmin, fetchStats]);

  if (!user?.isAdmin) return <NotFound />;

  return (
    <main className="admin-page">
      <header className="admin-head">
        <div>
          <p className="eyebrow muted small">관리자</p>
          <h1>이용 통계</h1>
          <p className="muted small">누가 썼는지는 모으지 않고 화면 · 요청별 합계만 보여 줘요. 1분쯤 늦게 반영돼요.</p>
        </div>
        <div className="form-actions">
          <Link className="btn btn-sm" href="/admin">
            관리로
          </Link>
        </div>
      </header>

      <div className="admin-toolbar">
        <div className="mod-tabs" role="tablist" aria-label="보는 것">
          {(Object.keys(VIEW_LABEL) as View[]).map((v) => (
            <button
              key={v}
              type="button"
              role="tab"
              aria-selected={view === v}
              className={view === v ? 'btn btn-on' : 'btn'}
              onClick={() => setView(v)}
            >
              {VIEW_LABEL[v]}
            </button>
          ))}
        </div>
        <SortSeg
          label="기간"
          options={DAYS_LABEL as Record<`${Days}`, string>}
          value={`${days}` as `${Days}`}
          onChange={(v) => setDays(Number(v) as Days)}
        />
      </div>

      <section className="admin-card" aria-label={VIEW_LABEL[view]}>
        {load.kind === 'loading' && <p className="muted small">불러오는 중…</p>}
        {load.kind === 'failed' && (
          <>
            <p className="warn small" role="alert">
              {load.message}
            </p>
            <div className="form-actions">
              <button type="button" className="btn btn-sm" onClick={() => void fetchStats()}>
                다시 불러오기
              </button>
            </div>
          </>
        )}
        {load.kind === 'ready' && (
          <>
            <p className="muted small usage-range">
              {load.data.from === load.data.to ? load.data.to : `${load.data.from} ~ ${load.data.to}`}
            </p>
            {view === 'pages' ? <PagesTable rows={load.data.pages} /> : <ApisTable rows={load.data.apis} />}
          </>
        )}
      </section>
    </main>
  );
}
