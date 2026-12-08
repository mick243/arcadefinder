import UsageStatsPanel from '@/components/UsageStatsPanel';

export const metadata = {
  title: '이용 통계',
  // 관리자 전용 화면 — 검색 결과에 뜰 이유가 없습니다 (app/robots.ts 도 /admin 을 막습니다).
  robots: { index: false, follow: false },
};

/**
 * `/admin/stats` — 관리자 전용. 화면에 머문 시간 · 서버 요청 호출 수 (migrate-089).
 *
 * /admin · /admin/emoticons 와 같이 판정은 클라이언트 세션 스토어 + 서버 API 의 requireAdmin 두 겹입니다.
 * 페이지 자체는 정적이고, 숫자는 GET /api/admin/stats 로만 받습니다.
 */
export default function Page() {
  return <UsageStatsPanel />;
}
