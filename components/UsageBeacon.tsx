'use client';

import { usePathname } from 'next/navigation';
import { useEffect } from 'react';

/**
 * 화면에 머문 시간을 재서 서버에 알립니다 (이용 통계 · /admin/stats · migrate-089).
 *
 * - **보이는 동안만** 셉니다. 탭을 내리거나 다른 앱으로 가면 멈추고, 돌아오면 이어서 셉니다.
 * - 화면을 옮기거나(주소가 바뀜) 탭을 내리거나 닫을 때 그때까지의 시간을 POST /api/usage/views 로
 *   보냅니다. 닫히는 중에도 가도록 navigator.sendBeacon 을 씁니다.
 * - 같은 방문에서 두 번째부터 보내는 것은 view:false(시간만 더함)라 방문 수가 늘지 않습니다.
 * - 0.5초 안에 떠난 화면(바로 넘겨주는 주소 · 개발 모드의 이중 마운트)은 보내지 않습니다.
 * - 관리 화면(/admin)은 재지 않습니다.
 *
 * 누구인지는 보내지 않습니다 — 화면 주소와 시간뿐입니다. 서버는 앱이 아는 화면만 셉니다.
 */

const ENDPOINT = '/api/usage/views';
const MIN_FIRST_MS = 500;
const MIN_MORE_MS = 1000;
const MAX_MS = 30 * 60_000;

function post(page: string, ms: number, view: boolean): void {
  const body = JSON.stringify({ page, ms: Math.min(MAX_MS, Math.round(ms)), view });
  try {
    if (navigator.sendBeacon?.(ENDPOINT, new Blob([body], { type: 'application/json' }))) return;
  } catch {
    // 아래 fetch 로
  }
  void fetch(ENDPOINT, { method: 'POST', body, keepalive: true, headers: { 'content-type': 'application/json' } }).catch(
    () => {},
  );
}

export default function UsageBeacon() {
  const pathname = usePathname();

  useEffect(() => {
    if (!pathname || pathname.startsWith('/admin')) return;

    let visibleSince: number | null = document.visibilityState === 'visible' ? performance.now() : null;
    let pending = 0;
    let viewSent = false;

    /** 지금까지 보인 시간을 보냅니다. stillVisible 이면 시계를 이어서 돌립니다 */
    const flush = (stillVisible: boolean) => {
      const now = performance.now();
      const ms = pending + (visibleSince !== null ? now - visibleSince : 0);
      pending = 0;
      visibleSince = stillVisible ? now : null;
      if (!viewSent) {
        if (ms < MIN_FIRST_MS) {
          pending = ms; // 아직 방문으로 치지 않음 — 다음에 합쳐서
          return;
        }
        post(pathname, ms, true);
        viewSent = true;
      } else if (ms >= MIN_MORE_MS) {
        post(pathname, ms, false);
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush(false);
      else visibleSince ??= performance.now();
    };
    const onPageHide = () => flush(false);

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      flush(false);
    };
  }, [pathname]);

  return null;
}
