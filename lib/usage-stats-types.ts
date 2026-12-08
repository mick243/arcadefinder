/**
 * 이용 통계(/admin/stats)의 응답 모양 — 화면(components/UsageStatsPanel.tsx)과 서버(lib/usage-stats.ts)가 같이 씁니다.
 * 서버 전용 모듈을 끌어오지 않도록 타입과 순수 함수만 둡니다.
 */

export type UsagePageRow = {
  /** 화면 주소 패턴 — '/finder' */
  page: string;
  /** 연 횟수 */
  views: number;
  /** 머문 시간 합 (밀리초) */
  dwellMs: number;
  /** 한 번 열 때 평균 머문 시간 (밀리초). 연 적이 없으면 0 */
  avgDwellMs: number;
};

export type UsageApiRow = {
  method: string;
  /** '/api/arcades/[id]' */
  route: string;
  calls: number;
  /** 서버 오류(5xx) 수 */
  errors: number;
  /** 평균 처리 시간 (밀리초). 불린 적이 없으면 0 */
  avgMs: number;
};

export type UsageStats = {
  /** 한국 날짜 'YYYY-MM-DD' — 보는 기간의 첫날과 마지막 날(오늘) */
  from: string;
  to: string;
  /** 앱의 모든 화면 (관리 화면 제외) — 기록이 없으면 0 */
  pages: UsagePageRow[];
  /** 앱의 모든 API — 기록이 없으면 calls 0 */
  apis: UsageApiRow[];
};

/** 머문 시간 → '1분 5초' · '42초' · '0초' */
export function formatDwell(ms: number): string {
  const sec = Math.round(ms / 1000);
  if (sec < 60) return `${sec}초`;
  const min = Math.floor(sec / 60);
  if (min < 60) return sec % 60 ? `${min}분 ${sec % 60}초` : `${min}분`;
  const h = Math.floor(min / 60);
  return min % 60 ? `${h}시간 ${min % 60}분` : `${h}시간`;
}

/** 화면 주소 → 사람이 읽는 이름. 모르는 주소는 주소 그대로 */
export const PAGE_LABEL: Record<string, string> = {
  '/': '첫 화면',
  '/account': '내 정보',
  '/community': '커뮤니티',
  '/finder': '오락실 찾기',
  '/forgot-password': '비밀번호 찾기',
  '/live': '실시간',
  '/login': '로그인',
  '/offline': '연결 끊김 안내',
  '/privacy': '개인정보처리방침',
  '/reset-password': '비밀번호 다시 정하기',
  '/signup': '가입',
  '/terms': '이용약관',
  '/tier': '서열표',
  '/verify-email': '이메일 확인',
  '/welcome': '가입 환영',
};

export type PageSort = 'long' | 'short' | 'views';
export type ApiSort = 'most' | 'least' | 'slow';

/** 같은 값이면 이름순 — 순서가 매번 같게 */
const byName = (a: string, b: string) => a.localeCompare(b);

/** 연 화면은 고른 순서로, 아무도 안 연 화면은 따로 이름순 */
export function sortPages(rows: UsagePageRow[], sort: PageSort): { seen: UsagePageRow[]; unseen: UsagePageRow[] } {
  const seen = rows.filter((r) => r.views > 0);
  const unseen = rows.filter((r) => r.views === 0).sort((a, b) => byName(a.page, b.page));
  seen.sort((a, b) => {
    const d =
      sort === 'long' ? b.avgDwellMs - a.avgDwellMs : sort === 'short' ? a.avgDwellMs - b.avgDwellMs : b.views - a.views;
    return d || byName(a.page, b.page);
  });
  return { seen, unseen };
}

/** 불린 요청은 고른 순서로, 한 번도 안 불린 요청은 따로 주소순 */
export function sortApis(rows: UsageApiRow[], sort: ApiSort): { called: UsageApiRow[]; never: UsageApiRow[] } {
  const key = (r: UsageApiRow) => `${r.route} ${r.method}`;
  const called = rows.filter((r) => r.calls > 0);
  const never = rows.filter((r) => r.calls === 0).sort((a, b) => byName(key(a), key(b)));
  called.sort((a, b) => {
    const d = sort === 'most' ? b.calls - a.calls : sort === 'least' ? a.calls - b.calls : b.avgMs - a.avgMs;
    return d || byName(key(a), key(b));
  });
  return { called, never };
}

