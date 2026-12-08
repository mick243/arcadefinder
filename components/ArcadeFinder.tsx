'use client';

import dynamic from 'next/dynamic';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { SearchOutcome } from '@/lib/chat-types';
import {
  distanceKm,
  FETCH_MARGIN_KM,
  formatDistance,
  inBox,
  RADIUS_OPTIONS_KM,
  type LatLngBox,
} from '@/lib/geo';
import {
  DEFAULT_WEIGHTS,
  SIDEBAR_MAX_ITEMS,
  SIDEBAR_PAGE_SIZE,
  favoritesFirst,
  isCompleteOrder,
  missingFactors,
  pageOfArcade,
  pageSlice,
  rankArcades,
  rankReason,
  selectedFirst,
  sortForList,
  weightsFromOrder,
  type ListSort,
  type PriorityOrder,
  type ScoredArcade,
} from '@/lib/recommend';
import {
  extractConstraints,
  type ChatConstraints,
  type MentionedPlace,
} from '@/lib/query-constraints';
import { isPlaceQuery, type Place } from '@/lib/place-search';
import { detectBaseHint } from '@/lib/chat-intent';
import {
  boxCenter,
  boxOf,
  chooseSearchAction,
  favoritesPool,
  pickNamedMatch,
  readSearch,
} from '@/lib/finder-search';
import { provinceOf } from '@/lib/region-cluster';
import type { Arcade, Machine } from '@/lib/types';
import { useFavorites } from '@/lib/use-favorites';
import { useIsAdmin } from '@/lib/use-session';
import { useLiveLocation } from '@/lib/use-live-location';
import { usePriorityOrder } from '@/lib/use-priority';
import { useSearchEnter } from '@/lib/use-search-enter';
import {
  savedCoord,
  savedNumber,
  savedString,
  useSessionSnapshot,
} from '@/lib/use-session-snapshot';
import ScrollStrip from './ScrollStrip';
import MapPane, { type Coord, type MapView } from './MapPane';
import ArcadeList from './ArcadeList';
import Pagination from './Pagination';
import ArcadeForm from './ArcadeForm';
import ArcadeDetailPanel from './ArcadeDetailPanel';
import { useRegisterChatSearch, useSuppressChatBot, type ChatSearchApi } from './ChatBotHost';
import LocateButton from './LocateButton';
import SidebarHandle from './SidebarHandle';
import { useIsMapFolded, useIsStacked } from '@/lib/use-stacked';

// 계측 패널은 `/?perf=1` 에서만 쓰는 개발용이라 주 번들에서 떼어 둔다.
const MapPerfPanel = dynamic(() => import('./MapPerfPanel'), { ssr: false });

const RADIUS_OPTIONS: readonly number[] = RADIUS_OPTIONS_KM;

/** 처음 열었을 때 · 위치 추적을 다시 켤 때의 반경(km) — 1~5km 의 가운데 (2026-11-24 사용자 결정 · 옛 5km) */
const DEFAULT_RADIUS_KM = 3;

/**
 * "반경 전체" — 기준점은 있지만 반경으로 자르지 않는 상태.
 *
 * 지역 검색으로 이동한 직후의 기본값입니다. 이동하자마자 5km 로 잘라 버리면
 * "그 동네에 뭐가 있나" 를 보러 온 사람이 원 밖을 볼 수 없습니다 — 목록은
 * 어차피 지도 화면으로 좁혀지므로(inViewport) 반경 없이도 주변만 보입니다.
 * 좁히고 싶을 때만 지도 위 반경 칩에서 고릅니다.
 */
const RADIUS_NONE = 0;

/** 반경 전체일 때 추천 점수의 거리 눈금(km). 반경이 없다고 거리 감각까지
 *  버릴 수는 없어서, 예전 기본값(5km)을 눈금으로만 남깁니다. */
const SCORE_RADIUS_FALLBACK_KM = 5;

/**
 * 지점명 검색으로 이동할 때의 줌 — 건물 하나가 또렷한 수준 (네이버 줌
 * 슬라이더의 '부동산' 부근). 지역 이동(줌 14, 역 주변 몇 블록)과 다르게
 * 두는 이유: 지점 하나를 찾아온 사람에게 필요한 건 그 건물이고, 동네를
 * 훑으러 온 사람에게 필요한 건 동네 전체다.
 */
const SPOT_ZOOM = 18;

/**
 * 시·도 이름으로 엔터를 눌렀을 때의 줌 (submitSearch).
 * 도는 200km 남짓이라 8 이면 한 화면에 들고, 서울 · 광역시 · 세종은 도시 하나라 11 이면 구 단위가 보인다.
 */
const PROVINCE_ZOOM = 8;
const METRO_ZOOM = 11;

/**
 * 기준점이 이만큼 움직였을 때만 목록을 다시 받아옵니다 (km).
 *
 * GPS 는 걸어가는 동안 몇 초에 한 번씩 좌표를 줍니다. 그때마다 조회하면
 * 1분에 수십 번 요청이 나가는데, 정작 15m 옆으로 옮겨서 새로 들어올 오락실은
 * 거의 없습니다. 순위·거리는 좌표가 올 때마다 클라이언트에서 다시 계산하므로
 * (lib/recommend.ts) 화면은 조회 없이도 매번 최신입니다.
 */
const REFETCH_MOVE_KM = 0.3;

/*
 * 조회 반경에 더해 두는 여유(FETCH_MARGIN_KM · lib/geo.ts) — REFETCH_MOVE_KM 보다 커야 합니다.
 *
 * 조회는 마지막 기준점(anchor) 기준인데 내 위치는 그 뒤로 최대
 * REFETCH_MOVE_KM 만큼 더 움직여 있을 수 있습니다. 여유 없이 딱 맞춰
 * 조회하면 내 쪽으로 걸어가는 동안 반경 안에 들어온 오락실이 다음 조회
 * 전까지 목록에 안 뜹니다. 넓게 받아 두고 화면에서 실제 거리로 자릅니다.
 */

/** 지도 마커에 순위 뱃지를 다는 상위 N — 그 아래는 뱃지가 서로 구분이 안 됩니다 */
const MAP_RANK_TOP = 3;

/**
 * 마지막으로 선택한 오락실을 탭 이동 사이에 남겨 두는 자리.
 *
 * 상단 탭(커뮤니티·서열표…)은 페이지 이동이라 이 컴포넌트가 통째로 내려갑니다.
 * state 만으로는 돌아왔을 때 선택이 사라지므로 sessionStorage 에 적어 둡니다 —
 * localStorage 가 아닌 이유: 선택은 "지금 보던 것" 이지 설정이 아니라서,
 * 내일 다시 켰을 때까지 따라오면 오히려 이상합니다.
 */
const SELECTED_STORE_KEY = 'arcade-finder:selected';

/**
 * 새로고침해도 돌아오는 화면 상태 — 검색어 · 기종 · 반경 · 위치 추적 · 기준점 · 정렬 · 목록 펼침
 * (lib/use-session-snapshot.ts). 선택한 오락실은 위 SELECTED_STORE_KEY 가 따로 맡는다.
 * 목록 페이지는 남기지 않는다 — 목록이 "지도에 보이는 곳" 이라 지도가 다시 그려지고 GPS 가
 * 들어오는 동안 1페이지로 돌아가는 규칙(아래 setPage(1) effect)과 부딪힌다.
 */
const VIEW_STORE_KEY = 'arcade-finder:view';

/** 새로고침 전에 보던 지도의 가운데 · 줌. 지도가 멈출 때마다 적는다 (state 를 거치지 않는다) */
const MAP_VIEW_STORE_KEY = 'arcade-finder:map';

/** sessionStorage 에 남은 선택 (SELECTED_STORE_KEY) — 없거나 깨졌으면 null */
function storedSelectedId(): number | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(SELECTED_STORE_KEY) ?? 'null') as {
      id?: unknown;
    } | null;
    return typeof saved?.id === 'number' && Number.isInteger(saved.id) ? saved.id : null;
  } catch {
    return null;
  }
}

/**
 * 이 화면으로 **돌아온** 것인가(새로고침 · 다른 탭에 다녀옴), 딥링크로 **다른 오락실을 보러** 왔나.
 *
 * 실시간 피드의 `/finder?arcade=3` 처럼 남아 있는 선택과 다른 오락실로 들어왔으면 새로 온 것이다 —
 * 그때 옛 필터를 되살리면 그 오락실이 걸러져 지도가 찾아가지 못할 수 있다. 상세를 연 채 새로고침하면
 * 주소에 남은 `?arcade=` 가 남아 있는 선택과 같으므로 돌아온 것으로 본다.
 */
function isReturnVisit(initialArcadeId: number | null): boolean {
  return initialArcadeId === null || storedSelectedId() === initialArcadeId;
}

/**
 * 새로고침 전에 보던 지도 화면. 지도는 서버에서 그리지 않으므로(MapPane 의 ssr:false) 첫 렌더에서
 * 바로 읽어도 hydration 과 어긋나지 않는다 — 그래야 지도를 만드는 순간 이미 손에 있다.
 */
function readStoredMapView(initialArcadeId: number | null): MapView | null {
  if (typeof window === 'undefined' || !isReturnVisit(initialArcadeId)) return null;
  try {
    const saved = JSON.parse(sessionStorage.getItem(MAP_VIEW_STORE_KEY) ?? 'null') as {
      zoom?: unknown;
    } | null;
    const at = savedCoord(saved);
    const zoom = savedNumber(saved?.zoom);
    if (!at || zoom === undefined) return null;
    return { ...at, zoom, selectedId: storedSelectedId() };
  } catch {
    return null;
  }
}

/** 연결이 끊겨 fetch 자체가 못 나간 경우의 고정 문구 (docs/DESIGN-GUIDE.md §4) */
const NETWORK_ERROR = '연결이 잠깐 끊겼어요. 다시 시도해 주세요';

/**
 * 지역·지점으로 이동한 뒤 한 줄. 거리를 거는 곳은 지도 왼쪽 아래 거리 칩 하나다
 * (사이드바의 거리 선택 줄은 2026-10-01 에 걷어 냈다 — 아래 filters 주석).
 */
function aroundNotice(name: string): string {
  return `'${name}' 주변을 보고 있어요. 거리를 정하려면 지도 왼쪽 아래 칩을 눌러 주세요`;
}

type Mode = { kind: 'list' } | { kind: 'create' } | { kind: 'edit'; arcade: Arcade };

/**
 * 조회는 여유를 더해 넓게 받아 오므로 화면에서 실제 반경으로 자릅니다.
 * 목록과 탐색 요약이 같은 함수를 써야 "12곳 찾았다" 와 목록 개수가 맞습니다.
 */
function withinRadius(
  scored: ScoredArcade[],
  origin: Coord | null,
  radiusKm: number,
): ScoredArcade[] {
  // RADIUS_NONE(0) 은 "기준점은 있지만 자르지는 않는다" 다.
  if (!origin || radiusKm <= 0) return scored;
  return scored.filter((s) => s.distanceKm === null || s.distanceKm <= radiusKm);
}

export default function ArcadeFinder() {
  const searchParams = useSearchParams();
  // 실시간 피드에서 /?arcade=3 으로 넘어오면 그 오락실을 열어 둔 채로 시작한다.
  const initialArcadeId = Number(searchParams.get('arcade')) || null;
  /** `/?perf=1` — 지도 성능 계측 패널. 개발용이라 주소로만 켜진다 */
  const showPerf = searchParams.get('perf') === '1';

  /** 새로고침 전에 보던 지도 화면 — 지도를 처음 만들 때만 쓴다 (readStoredMapView 주석) */
  const [initialMapView] = useState(() => readStoredMapView(initialArcadeId));
  const saveMapView = useCallback((view: MapView) => {
    try {
      sessionStorage.setItem(
        MAP_VIEW_STORE_KEY,
        JSON.stringify({ lat: view.lat, lng: view.lng, zoom: view.zoom }),
      );
    } catch {
      // 저장이 막혀도 지도 동작에는 지장이 없다
    }
  }, []);

  /**
   * 오락실 레코드(이름·주소·좌표·보유 기종)를 고치는 건 관리자만이다.
   * 여기서 감추는 건 어디까지나 화면이고, 진짜 차단은 API 쪽이다
   * (app/api/arcades/… requireAdmin). 로그인 없이 fetch 를 직접 쏘면 401 이다.
   */
  const isAdmin = useIsAdmin();

  /**
   * 즐겨찾기. 로그인해야 담을 수 있고(canFavorite), 담긴 목록이 바뀌면
   * version 이 올라간다 — 첫 화면 목록을 다시 받아야 하는 신호다.
   */
  const favorites = useFavorites();

  const [machines, setMachines] = useState<Machine[]>([]);
  const [arcades, setArcades] = useState<Arcade[]>([]);
  const [loading, setLoading] = useState(true);
  /** 목록 조회 실패 문구. 없으면 조용히 옛 목록이 남아 "왜 안 바뀌지" 가 된다 */
  const [listError, setListError] = useState<string | null>(null);

  /**
   * 지도가 **지금 그리고 있는** 범위 (화면 + 마커 여백). 사이드바 목록이 이걸로
   * 좁혀진다 — 목록과 지도가 같은 집합이어야 "여기 근처" 라는 말이 성립한다.
   * null 이면 아직 지도가 준비되지 않은 상태다.
   */
  const [mapViewport, setMapViewport] = useState<LatLngBox | null>(null);

  // 필터
  const [q, setQ] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  /**
   * Enter 로 **해석한** 검색어 (lib/finder-search.ts). 검색칸에는 친 말이 그대로 남지만,
   * 그 말이 칸에 남아 있는 동안 서버에 보내는 이름 · 주소 검색어는 textQ 다 —
   * '홍대 사볼' 은 사볼 칩 + 홍대 주변(textQ 없음)으로, '부천 사볼' 은 사볼 칩 + '부천' 으로 찾는다.
   * 칸의 글자를 고치면(q 가 raw 와 달라지면) 해석은 저절로 풀리고 입력대로 찾는다.
   */
  const [interp, setInterp] = useState<{
    raw: string;
    textQ: string | null;
    /** 지명으로 옮겨 왔으면 사용자가 친 그 말 — 목록 머리글에 "'○○' 주변" 으로 쓴다 */
    placeLabel: string | null;
  } | null>(null);
  const interpActive = interp !== null && q.trim() === interp.raw;
  /** 서버에 보내는 이름 · 주소 검색어. 해석이 살아 있으면 그쪽, 아니면 친 그대로 */
  const searchText = interpActive ? (interp.textQ ?? '') : debouncedQ.trim();
  /** '★ 즐겨찾기' 칩 — 담은 곳만, 지도 범위와 상관없이 (F-20) */
  const [favOnlyRaw, setFavOnly] = useState(false);
  const favOnly = favOnlyRaw && favorites.canFavorite;
  const [machineIds, setMachineIds] = useState<number[]>([]);
  const [radiusKm, setRadiusKm] = useState<number>(DEFAULT_RADIUS_KM);

  // ── 기준점 ────────────────────────────────────────────────
  // 두 갈래다. GPS 추적 중이면 실시간 좌표가, 아니면 마지막으로 붙잡아 둔
  // 좌표가 기준점이다. 추적을 끄면 그 자리에 그대로 서 있는 셈이 된다.
  const live = useLiveLocation();
  const [follow, setFollow] = useState(false);
  const [fixedCenter, setFixedCenter] = useState<Coord | null>(null);
  const origin: Coord | null = follow && live.coord ? live.coord : fixedCenter;
  /*
    챗봇이 자유 질문을 보낼 때 읽어 가는 기준점 ("내 근처 사볼" — lib/chat-tools.ts).
    값이 아니라 **읽는 함수**로 넘긴다. 추적 중에는 GPS 가 올 때마다 origin 이 바뀌는데,
    값으로 넘기면 그때마다 챗봇 등록(useRegisterChatSearch)이 새로 돈다.
  */
  const originRef = useRef<Coord | null>(origin);
  useEffect(() => {
    originRef.current = origin;
  }, [origin]);
  const getOrigin = useCallback(() => originRef.current, []);

  /**
   * 서버에 보낸 기준점. origin 이 REFETCH_MOVE_KM 이상 움직였을 때만 갱신되고,
   * 그 갱신이 목록 재조회를 부른다. origin 을 그대로 쓰면 GPS 가 올 때마다
   * 조회가 나간다.
   */
  const [anchor, setAnchor] = useState<Coord | null>(null);
  useEffect(() => {
    if (!origin) {
      setAnchor(null);
      return;
    }
    setAnchor((prev) =>
      prev && distanceKm(prev, origin) < REFETCH_MOVE_KM ? prev : origin,
    );
  }, [origin]);

  // ── 우선순위 ───────────────────────────────────────────────
  // 1·2·3순위는 챗봇에서 고른다. 여기서는 마지막 선택을 들고 있다가 점수로
  // 옮길 뿐이고, 그 점수(5·3·2)는 화면 어디에도 나가지 않는다.
  const { order, setOrder } = usePriorityOrder();
  const weights = useMemo(
    () => (isCompleteOrder(order) ? weightsFromOrder(order) : DEFAULT_WEIGHTS),
    [order],
  );

  // 추천순은 챗봇이 탐색을 마쳤을 때 켜진다. 처음부터 켜 두면 아무도 순서를
  // 정하지 않았는데 "1위" 라고 주장하는 화면이 된다.
  const [sort, setSort] = useState<ListSort>('distance');

  /** 사이드바 목록의 현재 페이지 (1-based) */
  const [page, setPage] = useState(1);

  const [selectedId, setSelectedId] = useState<number | null>(initialArcadeId);
  /** 세로 스택(모바일) 레이아웃인지 — 목록·지도·상세가 위아래로 쌓인 상태 */
  const stacked = useIsStacked();
  /** 상세를 열면 지도가 접히는 폭인지 (≤1180px — 3열이 들어가지 않는다) */
  const mapFolded = useIsMapFolded();
  /**
   * '위치' 버튼을 누른 횟수. 지도에 내려보내 "선택한 곳으로 다시 옮겨라" 를
   * 말한다 (MapPane 의 focusNonce 주석 참고).
   */
  const [focusNonce, setFocusNonce] = useState(0);
  /**
   * 상세 패널이 **열려 있는지**. 선택(selectedId)과 별개다 — 상세를 닫아도
   * 목록의 하이라이트와 지도 핀 선택은 남는다. "닫기" 는 패널을 치우는 것이지
   * 방금 보던 곳을 잊는 것이 아니다.
   */
  const [detailOpen, setDetailOpen] = useState(initialArcadeId !== null);
  const [mode, setMode] = useState<Mode>({ kind: 'list' });

  // 다른 탭에 다녀와도 선택이 남는다. URL 딥링크(?arcade=3)가 있으면 그쪽이 우선.
  // sessionStorage 는 서버에 없으므로 첫 렌더가 아니라 마운트 후에 읽는다
  // (초기값으로 읽으면 SSR 결과와 어긋나 hydration 이 깨진다).
  useEffect(() => {
    if (initialArcadeId !== null) return;
    try {
      const raw = sessionStorage.getItem(SELECTED_STORE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw) as { id?: unknown; open?: unknown };
      if (typeof saved.id === 'number' && Number.isInteger(saved.id)) {
        setSelectedId(saved.id);
        setDetailOpen(saved.open === true);
        // 새로고침으로 돌아온 자리다. 칸을 쌓지 않고 주소만 맞춰 둔다 — 그래야
        // 지금 보고 있는 화면과 주소창이 같고, 그 주소를 그대로 공유할 수 있다.
        if (saved.open === true) {
          const params = new URLSearchParams(window.location.search);
          params.set('arcade', String(saved.id));
          window.history.replaceState(null, '', `${window.location.pathname}?${params}`);
        }
      }
    } catch {
      // 저장값이 깨져 있으면 없는 셈 친다
    }
    // 마운트 시 1회 — initialArcadeId 는 이 페이지 수명 동안 바뀌지 않는다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    try {
      if (selectedId === null) sessionStorage.removeItem(SELECTED_STORE_KEY);
      else
        sessionStorage.setItem(
          SELECTED_STORE_KEY,
          JSON.stringify({ id: selectedId, open: detailOpen }),
        );
    } catch {
      // 시크릿 모드 등에서 저장이 막혀도 화면 동작에는 지장이 없다
    }
  }, [selectedId, detailOpen]);

  /**
   * 상세 패널을 **브라우저 히스토리 한 칸**으로 만든다.
   *
   * 고치는 문제: 상세를 열어 둔 채 뒤로가기를 누르면 패널이 닫히는 게 아니라
   * 사이트를 통째로 벗어났다 (2026-09-13 UX 점검). 안드로이드와 설치형 앱(PWA)에서는
   * 뒤로가기가 주된 조작이라 자주 겪는다. 커뮤니티(CommunityView)는 이미 pushState 로
   * 같은 문제를 풀고 있어서, 같은 앱의 두 화면이 서로 다르게 움직이고 있었다.
   *
   * 같이 얻는 것: 주소에 `?arcade=<id>` 가 남아 **링크 공유·북마크**가 된다. 실시간
   * 피드는 이미 `/?arcade=3` 으로 넘어오고 있었는데, 정작 지도에서 고를 때는 주소가
   * 바뀌지 않아 그 주소를 만들 방법이 없었다.
   *
   * ⚠ 오락실을 **바꿀 때는 쌓지 않고 갈아끼운다**(replace). 목록을 훑으며 여러 곳을
   * 눌러 보는 화면이라, 누를 때마다 한 칸씩 쌓으면 목록으로 돌아가는 데 뒤로가기를
   * 스무 번 눌러야 한다.
   *
   * pushState/replaceState 의 state 로는 `null` 만 넘긴다 — Next 가 이 두 함수를 감싸
   * 라우터 내부 상태를 스스로 채운다(공식 문서의 사용법). 우리 값을 넣으면 그 자리를
   * 덮어써서 뒤로가기 때 페이지가 통째로 다시 마운트된다.
   */
  const pushedRef = useRef(false);

  /** 다른 쿼리(?perf=1 등)는 건드리지 않고 arcade 만 넣거나 뺀 주소 */
  const detailUrl = (id: number | null): string => {
    const params = new URLSearchParams(window.location.search);
    if (id === null) params.delete('arcade');
    else params.set('arcade', String(id));
    const qs = params.toString();
    return `${window.location.pathname}${qs ? `?${qs}` : ''}`;
  };

  /**
   * 상세를 연 곳(목록 줄 제목 단추 등). 닫으면 초점을 여기로 돌려준다 (C-3 — 패널 안의 Esc ·
   * 초점은 ArcadeDetailPanel 이, 닫힌 뒤 돌아갈 자리는 여기가 맡는다). 지도 마커는 초점을 받지
   * 않으므로 그때는 null 이고, 닫을 때 선택한 줄로 대신 돌아간다.
   */
  const openerRef = useRef<HTMLElement | null>(null);

  const openDetail = useCallback((id: number) => {
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    if (active instanceof HTMLElement && active !== document.body && !active.closest('.detail-pane')) {
      openerRef.current = active;
    }
    setSelectedId(id);
    setDetailOpen(true);
    if (pushedRef.current) {
      // 이미 우리가 쌓은 칸 위다 — 보는 대상만 바뀌므로 주소만 갈아끼운다
      window.history.replaceState(null, '', detailUrl(id));
    } else {
      window.history.pushState(null, '', detailUrl(id));
      pushedRef.current = true;
    }
  }, []);

  /**
   * 상세 닫기. 우리가 쌓은 칸 위라면 **뒤로 한 걸음** 간다 — 화면을 바꾸는 일은
   * popstate 핸들러가 하므로, 인앱 '닫기' 와 브라우저 뒤로가기가 완전히 같은 경로를
   * 지난다. 히스토리 깊이도 눈에 보이는 이동 횟수와 어긋나지 않는다.
   */
  const closeDetail = useCallback(() => {
    if (pushedRef.current) {
      window.history.back();
      return;
    }
    setDetailOpen(false);
    // 딥링크(?arcade=3)로 들어온 첫 칸이면 칸을 더 쌓지 않고 주소만 정리한다
    if (new URLSearchParams(window.location.search).has('arcade')) {
      window.history.replaceState(null, '', detailUrl(null));
    }
  }, []);

  // 상세가 닫힌 직후 — 초점이 사라진 패널과 함께 body 로 떨어졌으면 연 곳으로 돌려준다.
  // 다른 칸(검색칸 등)에 가 있으면 건드리지 않는다: 그건 사용자가 옮긴 초점이다.
  const wasOpenRef = useRef(detailOpen);
  useEffect(() => {
    const was = wasOpenRef.current;
    wasOpenRef.current = detailOpen;
    if (!was || detailOpen) return;
    const opener = openerRef.current;
    openerRef.current = null;
    const active = document.activeElement;
    if (active && active !== document.body && !active.closest('.detail-pane')) return;
    const target =
      (opener?.isConnected ? opener : null) ??
      (selectedId !== null
        ? document.querySelector<HTMLElement>(`#arcade-sidebar [data-arcade-id="${selectedId}"]`)
        : null);
    target?.focus({ preventScroll: true });
  }, [detailOpen, selectedId]);

  useEffect(() => {
    const onPop = () => {
      const id = Number(new URLSearchParams(window.location.search).get('arcade')) || null;
      if (id === null) {
        pushedRef.current = false;
        // 선택은 남긴다 — 뒤로가기는 '닫기' 와 같은 뜻이지 "방금 보던 곳을 잊어라" 가 아니다
        setDetailOpen(false);
        return;
      }
      pushedRef.current = true;
      setSelectedId(id);
      setDetailOpen(true);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  /**
   * 목록(검색칸 · 게임 칩 · 목록)이 펼쳐져 있는지. 접으면 지도가 화면을 다 쓴다 (CSS: .layout.sidebar-off)
   *
   * **처음엔 펼쳐 둔다** (2026-11-20 사용성 시험 F-1). 접힌 채로 시작하던 때(lib/use-sidebar.ts)는
   * 검색창 · 게임 칩 · 목록이 글자 없는 작은 손잡이 뒤에 숨어 처음 온 사람 대부분이 찾지 못했다.
   * 데스크톱은 왼쪽 칸 전부, 휴대폰은 위쪽 절반이 목록이고 아래 절반이 지도다.
   * SSR 과 첫 렌더가 같아야 하므로 상수로 시작하고, 새로고침이면 아래 되살리기가 덮는다.
   */
  const [sidebarOpen, setSidebarOpen] = useState(true);
  /** 손잡이로 펼치면 검색칸으로 초점을 보낸다 — 값이 바뀔 때마다 한 번 (아래 effect) */
  const [focusSearchNonce, setFocusSearchNonce] = useState(0);
  const toggleSidebar = useCallback(() => {
    if (!sidebarOpen) setFocusSearchNonce((n) => n + 1);
    setSidebarOpen(!sidebarOpen);
  }, [sidebarOpen]);
  const [picking, setPicking] = useState(false);
  const [pickedCoord, setPickedCoord] = useState<Coord | null>(null);

  // ── 기종 마스터 (1회) ──────────────────────────────────────
  // 받았는지는 따로 든다 — 실패해도 빈 배열이라 machines.length 로는 "아직" 과 "없음" 을
  // 가를 수 없고, 챗봇은 받은 뒤에야 문장의 기종을 알아볼 수 있다 (chatSearch.ready).
  const [machinesLoaded, setMachinesLoaded] = useState(false);
  useEffect(() => {
    fetch('/api/machines')
      .then((r) => r.json())
      .then((d) => setMachines(d.machines as Machine[]))
      .catch(() => setMachines([]))
      .finally(() => setMachinesLoaded(true));
  }, []);

  // ── 검색어 디바운스 ────────────────────────────────────────
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q), 300);
    return () => clearTimeout(t);
  }, [q]);

  /**
   * 필터 없이 받아 온 전체 목록 — **챗봇 문장의 오락실 언급을 알아볼 사전**.
   *
   * arcades state 는 기준점·기종으로 좁혀진 부분 목록이라, 반경 밖의 오락실을
   * 문장에 적으면 못 알아봅니다. 첫 화면 조회(필터 없음)가 전체를 주므로 그때
   * 붙잡아 둡니다. 화면 목록이 아니라 이름 대조에만 쓰므로 갱신도 필요 없습니다.
   */
  const fullListRef = useRef<Arcade[] | null>(null);
  /** 위 전체 목록의 state 판 — 즐겨찾기 모아 보기(F-20)가 그려야 해서 렌더를 부른다 */
  const [fullList, setFullList] = useState<Arcade[] | null>(null);
  const keepFullList = useCallback((list: Arcade[]) => {
    fullListRef.current = list;
    setFullList(list);
  }, []);

  // ── 목록 조회 ──────────────────────────────────────────────
  const reqSeq = useRef(0);
  const fetchArcades = useCallback(async () => {
    const seq = ++reqSeq.current;
    setLoading(true);

    const params = new URLSearchParams();
    const searching = searchText !== '';
    if (searching) params.set('q', searchText);
    if (machineIds.length) params.set('machines', machineIds.join(','));
    // 검색어가 있으면 반경을 보내지 않는다 — 이름·주소 검색은 **전국**이다.
    // 반경으로 자르면 "화면 밖에 있는 그 오락실" 을 찾으려는 검색이 항상
    // 빈손이 된다. 지역을 좁히고 싶으면 검색어를 지우면 반경이 돌아온다.
    if (anchor && !searching) {
      params.set('lat', String(anchor.lat));
      params.set('lng', String(anchor.lng));
      // 반경 전체(RADIUS_NONE)면 좌표만 보낸다 — 서버는 거리만 계산해 가까운
      // 순으로 주고, 자르지 않는다. 첫 화면(필터 없음)과 같은 크기의 응답이다.
      if (radiusKm > 0) params.set('radius', String(radiusKm + FETCH_MARGIN_KM));
    }

    try {
      const res = await fetch(`/api/arcades?${params}`);
      const data = await res.json().catch(() => ({}));
      // 상태 코드(503 등)는 사람에게 할 일을 말해 주지 않으므로 문구에 붙이지 않는다
      if (!res.ok) throw new Error(data.error ?? '오락실 목록을 불러오지 못했어요. 다시 시도해 주세요');
      // 늦게 도착한 이전 요청이 최신 결과를 덮어쓰지 않도록.
      // 필터 없는 조회는 늦게 왔어도 전체 목록으로는 맞다 — 첫 조회 직후 내 위치가 잡혀
      // 다음 조회가 앞질러도(F-2 자동 위치) 사전을 잃지 않게 순번 검사 밖에서 붙잡는다.
      if (!searchText && !machineIds.length && !anchor) {
        keepFullList((data.arcades as Arcade[]) ?? []);
      }
      if (seq === reqSeq.current) {
        setArcades((data.arcades as Arcade[]) ?? []);
        setListError(null);
      }
    } catch (e) {
      if (seq === reqSeq.current) {
        // fetch 가 못 나가면 TypeError('Failed to fetch') 다 — 영어 원문을 그대로 띄우지 않는다
        setListError(
          e instanceof TypeError
            ? NETWORK_ERROR
            : e instanceof Error
              ? e.message
              : '오락실 목록을 불러오지 못했어요. 다시 시도해 주세요',
        );
      }
    } finally {
      if (seq === reqSeq.current) setLoading(false);
    }
  }, [searchText, machineIds, anchor, radiusKm, keepFullList]);

  useEffect(() => {
    void fetchArcades();
  }, [fetchArcades]);

  // 즐겨찾기 모아 보기를 켰는데 전체 목록이 아직 없으면(처음부터 위치 · 검색으로 좁혀 받은 경우) 한 번 받는다
  // 실패하면 칩을 다시 켤 때 한 번 더 받는다 (계속 다시 부르지 않게 켤 때마다 한 번)
  const [fullListBusy, setFullListBusy] = useState(false);
  const fullListAsked = useRef(false);
  useEffect(() => {
    if (!favOnly) {
      fullListAsked.current = false;
      return;
    }
    if (fullList !== null || fullListAsked.current) return;
    fullListAsked.current = true;
    setFullListBusy(true);
    fetch('/api/arcades')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.arcades) keepFullList(d.arcades as Arcade[]);
      })
      .catch(() => {})
      .finally(() => setFullListBusy(false));
  }, [favOnly, fullList, keepFullList]);

  /**
   * 챗봇 탐색에서 뺀 오락실 ("짱오락실에 대기가 많은데…" 의 그곳).
   *
   * 순위만이 아니라 지도·목록에서도 뺀다 — 지도와 목록은 같은 집합이어야
   * 하고, "제외했다" 고 말해 놓고 핀은 그대로면 말과 화면이 어긋난다.
   * 사용자가 검색창에 직접 입력하면 푼다: 그 오락실을 이름으로 찾는 순간
   * "안 보이는 이유" 가 함정이 된다.
   */
  const [excludedId, setExcludedId] = useState<number | null>(null);
  useEffect(() => {
    if (debouncedQ.trim()) setExcludedId(null);
  }, [debouncedQ]);

  // ── 순위 ───────────────────────────────────────────────────
  // 조회 결과가 아니라 **지금 좌표** 기준으로 매긴다. 걸어가는 동안 조회는
  // 띄엄띄엄이지만 순위와 거리는 좌표가 올 때마다 다시 선다.
  // 반경 전체(0)일 때도 추천 점수는 거리 눈금이 필요하다 (scoreDistance 의
  // 정규화 기준) — 자르는 값과 눈금을 분리해 눈금만 남긴다.
  const scoreRadiusKm = radiusKm > 0 ? radiusKm : SCORE_RADIUS_FALLBACK_KM;

  /**
   * 즐겨찾기 모아 보기의 후보 — 담은 곳 전부(켜 둔 게임으로만 좁힌다). 전체 목록에 최근 조회의
   * 값(제보 반영)을 덮어 쓴다. 지도 범위 · 거리 · 검색어와는 상관없다.
   */
  const favPool = useMemo(
    () =>
      favOnly
        ? favoritesPool(mergeById(fullList ?? [], arcades), favorites.ids, machineIds)
        : [],
    [favOnly, fullList, arcades, favorites.ids, machineIds],
  );

  const ranked = useMemo(
    () =>
      rankArcades({
        arcades: favOnly
          ? favPool
          : excludedId === null
            ? arcades
            : arcades.filter((a) => a.id !== excludedId),
        origin,
        machineIds,
        weights,
        radiusKm: scoreRadiusKm,
      }),
    [favOnly, favPool, arcades, excludedId, origin, machineIds, weights, scoreRadiusKm],
  );

  /** 이름·주소 검색 중인지 — 켜져 있는 동안 반경·화면 컷을 둘 다 우회한다 */
  const searching = searchText !== '';
  /** 반경 · 지도 범위로 자르지 않는 상태 — 이름 · 주소 검색 중이거나 즐겨찾기 모아 보기 */
  const unbounded = searching || favOnly;

  /**
   * 반경 안에 있는 전부. 지도가 그리는 대상이고, 개수 표시의 분모다.
   * (조회는 여유를 더해 넓게 받아 오므로 여기서 실제 반경으로 자른다)
   *
   * 검색 중에는 자르지 않는다 — 조회 자체가 전국으로 나갔는데(fetchArcades)
   * 여기서 반경으로 자르면 서버가 준 결과를 화면이 도로 버리는 셈이다.
   */
  const inRadius = useMemo(
    () => (unbounded ? ranked : withinRadius(ranked, origin, radiusKm)),
    [ranked, origin, radiusKm, unbounded],
  );

  /**
   * 지도에 지금 그려져 있는 것들 — 사이드바 목록의 재료.
   *
   * 지도가 알려 준 범위(화면 + 마커 여백)로 좁힌다. 지도와 **같은 판정**을
   * 써야(MapPane onViewportChange) "지도에는 있는데 목록에는 없는" 줄이 안 생긴다.
   *
   * 아직 범위를 못 받았으면 **걸러내지 않는다**. 빈 목록으로 두면, 지도 SDK 가
   * 못 뜨는 경우(키가 틀렸거나 네트워크가 막힌 경우 — NaverMap 의 에러 화면)
   * 사이드바가 영영 비어 있고 그 이유가 어디에도 없다. 목록은 어차피 30곳으로
   * 잘리므로, 지도가 범위를 알려 주는 순간 제자리를 찾는다.
   */
  const inViewport = useMemo(
    () =>
      mapViewport && !unbounded
        ? // 선택한 곳은 화면 밖이어도 남긴다 — 지도도 그 핀만은 늘 그린다
          // (NaverMap 의 inView). 목록에서 사라지면 지금 열어 둔 상세가 어느
          // 줄인지 짚을 수 없다.
          //
          // 검색 중에는 아예 거르지 않는다 — 검색의 요점이 "화면 밖이라도
          // 찾는다" 인데 화면으로 거르면 요점이 사라진다. 줄을 누르면 지도가
          // 그리로 간다 (handleListSelect → 센터링).
          inRadius.filter((s) => s.arcade.id === selectedId || inBox(mapViewport, s.arcade))
        : inRadius,
    [inRadius, mapViewport, selectedId, unbounded],
  );

  /**
   * 무슨 순서로 늘어놓을지.
   *
   * 챗봇이 1·2·3순위로 탐색을 마쳤으면 그 순서가 우선이다 — 사용자가 방금 고른
   * 순서를 다른 기준으로 덮으면 그 결과가 화면에서 사라진다. 기준점이 있으면
   * 가까운 순. 둘 다 아니면 평점 높은 순이다 (거리를 모르는데 '가까운 순' 은
   * 성립하지 않고, 이름순은 첫 글자가 순위인 척하는 목록이 된다).
   */
  const listSort: ListSort = sort === 'score' ? 'score' : origin ? 'distance' : 'rating';

  /**
   * 사이드바 목록 — 화면 안 → 정렬 → 즐겨찾기 → **선택한 곳** → 앞의 30곳까지.
   *
   * 맨 위 두 자리를 정렬보다 앞세우는 이유: 목록이 화면 안으로 좁혀지고 페이지로
   * 잘리므로, 담아 둔 곳이나 방금 누른 곳이 3페이지에 있으면 사실상 없는 것과
   * 같다. 그중에서도 **선택한 곳이 즐겨찾기보다 위**다 — 지금 상세에 열려 있는
   * 그 한 곳이라 목록에서 바로 짚여야 한다.
   *
   * ⚠ 모바일(세로 스택)에서는 선택한 곳을 끌어올리지 **않는다**. 폰에서 선택은
   * 목록 줄을 손가락으로 누른 것인데, 누른 줄이 그 순간 1번으로 튀면 방금
   * 보던 자리가 사라져 훑어보던 흐름이 끊긴다 (데스크톱은 선택이 지도 핀에서도
   * 오므로 목록에서 짚어 주는 값이 있다).
   *
   * 30곳으로 자르는 건 뒤쪽 페이지를 아무도 넘겨 보지 않기 때문이다. 잘랐다는
   * 사실은 머리글의 분모와 목록 끝의 안내가 말한다.
   */
  const ordered = useMemo(() => {
    const base = favoritesFirst(sortForList(inViewport, listSort), favorites.ids);
    return (stacked ? base : selectedFirst(base, selectedId)).slice(0, SIDEBAR_MAX_ITEMS);
  }, [inViewport, listSort, favorites.ids, selectedId, stacked]);

  /**
   * 사이드바에 실제로 그리는 줄들.
   *
   * useMemo 인 이유: 이 배열이 렌더마다 새 참조면 memo(ArcadeList) 가 무력해진다.
   * 검색어 타이핑·상세 패널 갱신처럼 목록과 무관한 렌더에서 8줄(뱃지·별점 포함)을
   * 통째로 다시 그리는 것이 사이드바 렉의 큰 몫이었다.
   */
  const listed = useMemo(() => pageSlice(ordered, page, SIDEBAR_PAGE_SIZE), [ordered, page]);

  // 조건이 바뀌면 1페이지로. 검색어를 고쳐 놓고 3페이지에 남아 있으면 결과가
  // 없는 것처럼 보인다. (지도를 옮기는 것은 여기 넣지 않는다 — 조금 끌 때마다
  //  1페이지로 튀면 목록을 훑을 수 없다. 넘친 페이지는 아래에서 당겨 준다)
  useEffect(() => {
    setPage(1);
  }, [searchText, machineIds, radiusKm, anchor, sort, favOnly]);

  // 결과가 줄어 페이지 수가 지금 페이지보다 적어지면 마지막 페이지로 당긴다.
  // (반경 안 목록은 GPS 가 움직이는 동안에도 줄어든다 — 페이지네이션이 사라진
  //  채로 page 가 3에 남아 있으면, 다시 늘어나는 순간 3페이지로 뛴다)
  useEffect(() => {
    const last = Math.max(1, Math.ceil(ordered.length / SIDEBAR_PAGE_SIZE));
    if (page > last) setPage(last);
  }, [ordered.length, page]);

  /**
   * 선택한 줄이 있는 페이지로 넘어간다.
   *
   * 선택한 곳은 목록 맨 위(1페이지)로 올라오지만(위 ordered), 3페이지를 보던
   * 중에 지도 핀을 누르면 그 줄은 1페이지에 있고 화면은 3페이지에 남는다.
   * 그러면 방금 누른 곳이 목록에서 사라진 것처럼 보인다.
   *
   * 한 선택에 한 번만 넘긴다 — ordered 는 GPS 좌표가 올 때마다 새 배열이라,
   * 그때마다 넘기면 상세를 열어 둔 채로는 페이지를 넘길 수 없다.
   */
  const jumpedFor = useRef<number | null>(null);

  /** 목록이 시작되는 지점. 페이지를 넘길 때 사이드바를 여기로 올린다 */
  const listTopRef = useRef<HTMLDivElement>(null);

  /**
   * 페이지 버튼으로 이동 — 목록 첫 줄이 사이드바 맨 위로 오게 스크롤합니다
   * (CommunityView 의 changePage 와 같은 이유 — 버튼이 목록 아래에 있어서
   * 그냥 두면 다음 페이지도 바닥부터 보입니다).
   *
   * 다른 setPage 경로에는 걸지 않습니다: 필터 변경·페이지 수 줄어듦은 사용자가
   * 목록 위쪽을 보고 있고, 지도 핀 선택(jumpedFor)은 선택한 줄이 보여야지
   * 목록 맨 위가 보여야 하는 게 아닙니다.
   */
  const changePage = (next: number) => {
    setPage(next);
    listTopRef.current?.scrollIntoView({ block: 'start' });
  };
  useEffect(() => {
    if (selectedId === null) {
      jumpedFor.current = null;
      return;
    }
    if (jumpedFor.current === selectedId) return;
    const at = pageOfArcade(ordered, selectedId, SIDEBAR_PAGE_SIZE);
    if (at !== null) {
      jumpedFor.current = selectedId;
      setPage(at);
    }
  }, [selectedId, ordered]);

  /**
   * 지도는 반경 안의 **전부**를 그린다.
   *
   * 목록과 다른 집합을 쓰는 유일한 지점이다. 목록이 8곳으로 잘리는 건 "이만큼만
   * 보여 주겠다" 는 화면 사정이고, 반경 밖으로 나간 곳을 걸러내는 것과는 다른
   * 이야기다. 지도까지 8개로 줄이면 주변을 훑는 기능이 사라진다.
   */
  const visibleArcades = useMemo(() => inRadius.map((s) => s.arcade), [inRadius]);

  /**
   * 지도 마커에 붙일 순위. 추천순일 때만, 상위 몇 곳만.
   * 지도가 그리는 집합(inRadius)에서 뽑는다 — 목록의 8곳에서 뽑으면 지도에
   * 보이는 더 높은 순위의 핀에 뱃지가 없는 상태가 된다.
   */
  const rankById = useMemo(() => {
    if (sort !== 'score') return null;
    const map = new Map<number, number>();
    for (const s of inRadius) {
      if (s.rank <= MAP_RANK_TOP) map.set(s.arcade.id, s.rank);
    }
    return map;
  }, [inRadius, sort]);

  // ── 챗봇이 부르는 탐색 ─────────────────────────────────────
  /**
   * 1·2·3순위를 받아 그 자리에서 순위를 매기고, 지도·목록을 그 결과로 바꾼
   * 뒤 **말로 할 요약**을 돌려준다.
   *
   * 여기서 rankArcades 를 다시 부르는 이유: setOrder 는 다음 렌더에서야
   * 반영되므로, 위의 `ranked` 는 아직 옛 가중치로 만든 값이다. 챗봇이 방금
   * 고른 순서로 답하려면 지금 계산한 값이어야 한다.
   */
  const runSearch = useCallback(
    (
      next: PriorityOrder,
      constraints: ChatConstraints | null,
      options: { clearConditions?: boolean } = {},
    ): SearchOutcome => {
      setOrder(next);
      setSort('score');
      // 도우미 결과는 목록에서 이어 본다 — 접혀 있으면 결과가 지도 숫자로만 남는다 (F-1)
      setSidebarOpen(true);
      setFavOnly(false);
      const clear = options.clearConditions === true;

      // 문장에 언급된 오락실 = 사용자가 지금 있는 곳. 기준점으로 삼고
      // 결과에서는 뺀다 — "여기 대기가 많은데 가까운 데" 의 답에 여기가
      // 나오면(거리 0으로 1위가 된다) 질문을 안 읽은 답이 된다.
      const pivot = constraints?.arcade ?? null;
      // 문장에 적힌 지역("홍대 사볼" 의 홍대)도 기준점이다 — 다만 빼지는 않는다.
      // 오락실을 짚었으면 그쪽이 더 구체적이라 이긴다.
      const place = pivot ? null : (constraints?.place ?? null);
      const jump = pivot ?? place;
      const searchOrigin: Coord | null = jump ? { lat: jump.lat, lng: jump.lng } : origin;
      if (jump) {
        // 기존 기준점 기계를 그대로 탄다 — GPS 추적을 끄고 그 좌표에 서
        // 있는 셈으로 만들면, 재조회·거리 계산·지도 이동이 전부 따라온다.
        setFollow(false);
        setFixedCenter({ lat: jump.lat, lng: jump.lng });
        // 이전 검색어는 이전 장소의 것이다. 남겨 두면 새 기준점 주변을
        // 옛 검색어로 거른 목록이 된다.
        setQ('');
      }
      if (place) {
        setPlaceNotice(aroundNotice(place.name));
      }
      setExcludedId(pivot ? pivot.id : null);

      // 지역을 말했으면 반경 전체 — 검색창의 지역 이동(submitSearch)과 같은 규칙이다.
      // 다른 동네를 물었는데 예전 기준점의 반경 5km 를 그대로 걸면 엉뚱하게 0곳이 된다.
      // '조건 풀고 다시 찾기' 도 반경을 푼다.
      const searchRadiusKm = place || clear ? RADIUS_NONE : radiusKm;
      if (searchRadiusKm !== radiusKm) setRadiusKm(searchRadiusKm);

      // 문장에 기종이 있으면 그쪽이 이번 탐색의 필터다. 사이드바 칩도 맞춰
      // 바꾼다 — 목록·지도가 곧 그 필터로 다시 조회되므로 화면과 말이 같아진다.
      // 조건을 풀어 달라고 했으면 문장에 없는 기종(목록에서 켜 둔 칩)은 끈다.
      const searchMachineIds = constraints?.machineIds.length
        ? constraints.machineIds
        : clear
          ? []
          : machineIds;
      if (constraints?.machineIds.length || clear) setMachineIds(searchMachineIds);

      // 재조회는 다음 렌더에나 나가므로 이 스냅샷은 손에 있는 목록으로 만든다.
      // 기종 필터는 여기서 직접 건다 — arcades 는 아직 옛 필터의 결과다.
      //
      // 그런데 arcades 는 **옛 기종 필터로 이미 걸러진** 목록이라, 사볼로 좁혀 둔 뒤
      // "펌프 있는 곳" 을 물으면 펌프 오락실이 하나도 없는 목록에서 고르게 된다(0곳).
      // 전체 목록(fullListRef)이 있으면 그것을 바탕으로 하고, 같은 오락실은 더 최근 조회의
      // 값(제보 반영)으로 덮는다. 검색어가 걸려 있으면 예전처럼 손에 든 목록 — 목록 화면이
      // 그 검색 결과라 말과 화면이 같아야 한다. 단, 기준점을 옮기면 검색어를 지우므로
      // (위 setQ) 그때는 전체 목록을 쓴다 — 옮겨 간 동네는 손에 든 목록 밖일 수 있다.
      const source =
        fullListRef.current && (!searchText || jump !== null)
          ? mergeById(fullListRef.current, arcades)
          : arcades;
      const hasSearchMachine = (a: Arcade) =>
        a.machines.some((m) => searchMachineIds.includes(m.id));
      const pool = source.filter(
        (a) =>
          (pivot === null || a.id !== pivot.id) &&
          (searchMachineIds.length === 0 || hasSearchMachine(a)),
      );

      // 그 기종을 등록한 곳이 **전국에** 없는지. 전체 목록을 아는 때만 단정한다 —
      // 반경·검색어·기종으로 좁혀 받은 arcades 로는 "근처에 없음" 과 가를 수 없다.
      // 반경 없이 좌표만 보낸 조회는 걸러지지 않은 전체라(fetchArcades) 그것도 쓴다.
      const nationwide =
        fullListRef.current ??
        (radiusKm === RADIUS_NONE && !searchText && machineIds.length === 0 ? arcades : null);
      const machineUnregistered =
        searchMachineIds.length > 0 && nationwide !== null && !nationwide.some(hasSearchMachine);

      const weights = weightsFromOrder(next);
      const scored = withinRadius(
        rankArcades({
          arcades: pool,
          origin: searchOrigin,
          machineIds: searchMachineIds,
          weights,
          radiusKm: searchRadiusKm > 0 ? searchRadiusKm : SCORE_RADIUS_FALLBACK_KM,
        }),
        searchOrigin,
        searchRadiusKm,
      );

      // 1위를 선택만 한다 — 지도는 그 자리로 움직이고 목록에도 표시되지만,
      // 상세 패널은 띄우지 않는다. 챗봇 답변과 상세가 겹치면 채팅을 가리고,
      // 순위는 이미 말풍선에 적혀 있다. 보던 상세가 있었어도 새 1위의 상세로
      // 바꿔치기하지 않도록 닫는다.
      setSelectedId(scored[0]?.arcade.id ?? null);
      closeDetail();

      return {
        total: scored.length,
        radiusKm: searchRadiusKm,
        hasOrigin: searchOrigin !== null,
        top: scored.slice(0, 3).map((s) => ({
          name: s.arcade.name,
          score: s.score,
          distanceLabel: s.distanceKm === null ? null : formatDistance(s.distanceKm),
          reason: rankReason(s),
          // 근거가 하나도 없으면 이유가 이미 "비교할 정보가 아직 없습니다" 라 다시 늘어놓지 않는다.
          missing: s.topFactor === null ? [] : missingFactors(s, weights),
        })),
        machineNames: constraints?.machineIds.length
          ? constraints.machineNames
          : machines.filter((m) => searchMachineIds.includes(m.id)).map((m) => m.shortName),
        machineUnregistered,
        excluded: pivot?.name ?? null,
        placeName: place?.name ?? null,
        // 기준점이 뛰면(다른 동네의 오락실·지역을 언급) 손에 든 목록은 옛 기준점
        // 주변뿐이다 — 재조회가 돌아오면 결과가 늘 수 있다고 미리 말한다. 조건을 풀었는데
        // 전체 목록이 없을 때도 같다 (손에 든 목록은 풀기 전 조건으로 받은 것이다).
        stale:
          loading ||
          (clear && fullListRef.current === null) ||
          (jump !== null &&
            fullListRef.current === null &&
            (searchText !== '' ||
              (anchor !== null &&
                distanceKm(anchor, { lat: jump.lat, lng: jump.lng }) > REFETCH_MOVE_KM))),
      };
    },
    [arcades, origin, machineIds, radiusKm, machines, setOrder, loading, anchor, searchText],
  );

  /**
   * 도우미 문장의 지역 이름을 좌표로 — 검색창의 지역 이동(submitSearch)과 같은 API 다.
   * 실패는 null 로 접는다: 지역을 못 찾으면 지역 없이 찾을 뿐, 탐색 자체를 막지 않는다.
   */
  const locatePlace = useCallback(async (query: string): Promise<MentionedPlace | null> => {
    if (!isPlaceQuery(query)) return null;
    try {
      const res = await fetch(`/api/places?q=${encodeURIComponent(query)}`);
      if (!res.ok) return null;
      const data = (await res.json()) as { place?: Place | null };
      return data.place ? { name: data.place.name, lat: data.place.lat, lng: data.place.lng } : null;
    } catch {
      return null;
    }
  }, []);

  /**
   * 챗봇 트리거 문장에서 제약 추출. 전체 목록(fullListRef)으로 대조한다 —
   * arcades 는 반경으로 좁혀진 부분 목록이라 반경 밖 오락실 언급을 놓친다.
   * 첫 조회가 아직이면 손에 있는 것으로라도 대조한다 (못 찾으면 제약 없는
   * 탐색이 될 뿐, 틀린 탐색이 되지는 않는다).
   */
  const extract = useCallback(
    (text: string) => extractConstraints(text, fullListRef.current ?? arcades, machines),
    [arcades, machines],
  );

  // ── 위치 ───────────────────────────────────────────────────
  /** 추적만 켠다 — 반경은 건드리지 않는다 (새로고침 되살리기가 저장된 반경 그대로 켤 때 쓴다) */
  const beginFollow = () => {
    setFollow(true);
    live.start();
  };

  /**
   * 내 위치 추적 켜기 (지도의 내 위치 단추).
   * 끌 때 반경을 풀므로(stopFollow), 반경이 없으면 처음 켤 때처럼 기본 반경으로 건다 —
   * 안 그러면 한 번 껐다 켠 뒤로는 원이 다시 나오지 않는다.
   */
  const startFollow = () => {
    beginFollow();
    setRadiusKm((r) => (r === RADIUS_NONE ? DEFAULT_RADIUS_KM : r));
  };

  /**
   * 추적 끄기 = **위치 해제**. 기준점 · 반경 · "○○ 주변을 보는 중" 안내까지 모두 지운다.
   *
   * 전에는 마지막 좌표를 기준점으로 남기고, 기준점을 지우는 것은 사이드바의 '위치 해제' 가
   * 따로 맡았다. 그 줄(내 위치 · 반경 선택 · 위치 해제)을 지도 쪽 단추와 겹친다며 걷어 낸 뒤로는
   * (2026-10-01) 이 단추가 위치를 지우는 유일한 길이라, 끄면 위치를 쓰기 전으로 돌아간다.
   * 원이 남아 "꺼진 게 맞나" 가 되던 것(같은 날 먼저 고침)도 함께 풀린다.
   */
  const stopFollow = () => {
    setFollow(false);
    live.stop();
    setFixedCenter(null);
    setRadiusKm(RADIUS_NONE);
    setPlaceNotice(null);
  };

  /**
   * 위치 권한이 이미 '허용' 이면 처음부터 내 위치 · 가까운 순으로 연다 (2026-11-20 사용성 시험 F-2).
   *
   * 전에는 권한을 허용해 둔 사람도 첫 화면이 서울 전체 '평점 높은 순' 이었다 — 평점은 대부분 비어
   * 있어 순서가 뜻이 없었고, 글자 없는 과녁을 눌러야 '가까운 순' 이 됐다.
   * 묻지 않고 켜는 건 이미 허용한 사이트일 때(permissions.query → 'granted')뿐이다. 아직 안 물었으면
   * 첫 화면에서 권한 창을 띄우지 않고, 목록 위 '내 위치로 가까운 곳 보기' 단추가 맡는다.
   *
   * 건너뛰는 때 — 오락실 링크(?arcade=)로 왔을 때(거리로 잘려 그 오락실이 목록에서 빠질 수 있다),
   * 같은 창에서 돌아왔을 때(VIEW_STORE_KEY 되살리기가 위치 추적 여부까지 정한다).
   */
  useEffect(() => {
    if (initialArcadeId !== null) return;
    try {
      if (sessionStorage.getItem(VIEW_STORE_KEY)) return;
    } catch {
      // 저장소를 못 읽으면 처음 온 것으로 본다
    }
    const perms = typeof navigator !== 'undefined' ? navigator.permissions : undefined;
    if (!perms?.query) return;
    let cancelled = false;
    perms
      .query({ name: 'geolocation' as PermissionName })
      .then((s) => {
        if (!cancelled && s.state === 'granted') startFollow();
      })
      .catch(() => {
        // permissions API 를 모르는 브라우저 — 단추로 켜면 된다
      });
    return () => {
      cancelled = true;
    };
    // 마운트 때 한 번 — startFollow 는 setState 와 live.start(고정 참조)만 쓴다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── 검색칸 Enter ───────────────────────────────────────────
  /** 지역 이동을 지도에 알리는 신호 (MapPane centerNonce 주석) */
  const [centerNonce, setCenterNonce] = useState(0);
  const [placeBusy, setPlaceBusy] = useState(false);
  /** "'○○' 주변을 보고 있어요" 한 줄. 기준 위치를 지우면 같이 사라진다 */
  const [placeNotice, setPlaceNotice] = useState<string | null>(null);

  /** 지도 이동 신호 — 검색 결과 모두 보기(fitBox) · 시·도 보기 · '내 위치로 가기'(줌 유지)가 쓴다 */
  const [focusPoint, setFocusPoint] = useState<{
    lat: number;
    lng: number;
    zoom?: number;
    fitBox?: LatLngBox;
    nonce: number;
  } | null>(null);

  /**
   * 상태줄의 '내 위치로 가기' — 추적 중인 좌표로 지도만 되돌린다.
   *
   * 추적 중에는 지도가 좌표를 따라가지만(followCenter), 주변을 보러 지도를
   * 끌고 나가면 다음 좌표가 올 때까지 돌아오지 않는다 — 걸음을 멈추고 서
   * 있으면 영영 안 돌아온다. 그 "지금 당장" 을 말하는 버튼이다.
   * zoom 을 넣지 않는 것이 요점: 보던 축척은 사용자의 것이다.
   */
  const goToMyLocation = () => {
    if (!live.coord) return;
    const { lat, lng } = live.coord;
    setFocusPoint((prev) => ({ lat, lng, nonce: (prev?.nonce ?? 0) + 1 }));
  };

  /**
   * 이름 · 주소로 찾은 곳을 **모두** 지도에 맞춘다 (F-4). 검색어는 남긴다.
   *
   * 전에는 Enter 가 첫 결과 한 곳으로 줌 18까지 날아가고 검색어를 지웠다 — '부천' 13곳이
   * '보라카이 오락실 1곳 · 925곳은 화면 밖' 으로 바뀌어 무엇을 찾았는지 남지 않았다.
   * 한 곳으로 가는 건 이제 목록에서 그 줄을 누를 때뿐이다.
   */
  const fitResults = (raw: string, text: string, matches: readonly Arcade[]) => {
    setInterp({ raw, textQ: text, placeLabel: null });
    setPlaceNotice(null);
    const box = boxOf(matches);
    if (!box) return;
    // ≤1180px 에서는 상세가 지도를 가린다 — 맞춘 지도가 보이게 닫는다
    if (detailOpen) closeDetail();
    setFocusPoint((prev) => ({
      ...boxCenter(box),
      // 한 곳뿐이어도 건물까지(SPOT_ZOOM)는 안 당긴다 — 둘레가 보여야 "어디쯤" 이 읽힌다
      zoom: SPOT_ZOOM - 2,
      fitBox: box,
      nonce: (prev?.nonce ?? 0) + 1,
    }));
  };

  /**
   * 상호 조각까지 맞는 **한 곳**을 고른다 ('서울대 짱' → 짱오락실 서울대입구점).
   * 목록에서 그 줄을 누른 것과 같다 — 선택하고 상세를 연다. 지도는 그곳으로 옮기되
   * fitResults 처럼 둘레가 보이는 줌에 둔다. 검색어는 남긴다.
   */
  const pickResult = (raw: string, text: string, arcade: Arcade) => {
    setInterp({ raw, textQ: text, placeLabel: null });
    setPlaceNotice(null);
    setFocusPoint((prev) => ({
      lat: arcade.lat,
      lng: arcade.lng,
      zoom: SPOT_ZOOM - 2,
      nonce: (prev?.nonce ?? 0) + 1,
    }));
    openDetail(arcade.id);
  };

  /**
   * 검색칸 Enter (와 옆 단추). 친 말을 도우미와 같은 규칙으로 읽는다 (lib/finder-search.ts, F-5).
   *
   *  - 게임 이름('사볼' · '투덱')은 게임 칩을 켠다
   *  - 나머지가 이름 · 주소로 여러 곳이면 그곳들을 모두 지도에 맞춘다 ('부천')
   *  - 한 곳 이하인데 지명이면 그 위치 주변을 가까운 순으로 ('서울대입구' · '홍대 사볼')
   *  - 시 · 도 이름은 그 지역 전체가 보이는 줌으로
   *
   * 검색어는 지우지 않는다. 기준 위치 이름은 지역 검색이 돌려준 상호가 아니라 **사용자가 친 말**이다
   * — '홍대 사볼' 이 처음 보는 ''사부작크래프트' 주변' 으로 바뀌던 문제 (F-4).
   * 지역 검색 API 는 하루 한도가 있어 타이핑마다가 아니라 Enter 에서만 부른다 (app/api/places 주석).
   */
  const submitSearch = async (value: string) => {
    const raw = value.trim();
    if (!raw || placeBusy) return;
    setFavOnly(false);
    const reading = readSearch(raw, machines);
    if (reading.machineIds.length) setMachineIds(reading.machineIds);
    const filterIds = reading.machineIds.length ? reading.machineIds : machineIds;

    // '즐겨찾기 사볼' · '내 주변 펌프' — 도우미와 같은 말로 기준을 고른다 (lib/chat-intent.ts)
    const baseHint = detectBaseHint(raw);
    if (baseHint === 'favorites' && favorites.canFavorite) {
      setInterp({ raw, textQ: null, placeLabel: null });
      setPlaceNotice(null);
      setFavOnly(true);
      return;
    }
    if (baseHint === 'near' && !reading.placeQuery) {
      setInterp({ raw, textQ: null, placeLabel: null });
      setPlaceNotice(null);
      if (!follow) startFollow();
      return;
    }

    // 게임 이름뿐 — 칩만 켜고 보던 지도에서 찾는다
    if (!reading.textQuery) {
      setInterp({ raw, textQ: null, placeLabel: null });
      setPlaceNotice(
        `${reading.machineNames.join(' · ')} 있는 곳만 보여 드려요. 다른 동네는 지도를 옮기거나 동네 이름을 함께 써 주세요`,
      );
      return;
    }
    const text = reading.textQuery;

    // 시·도 이름("전남" · "충청남도" · "서울")은 지역 검색에 묻지 않고 그 시·도의 한가운데로, 도 전체가
    // 보이는 줌으로 옮긴다 (lib/region-cluster.ts provinceOf). 지역 검색은 "전남" 에 가게 하나를 돌려준다.
    const province = provinceOf(text);
    if (province) {
      setFollow(false);
      live.stop();
      setFixedCenter({ lat: province.lat, lng: province.lng });
      setRadiusKm(RADIUS_NONE);
      setSelectedId(null);
      if (detailOpen) closeDetail();
      setFocusPoint((prev) => ({
        lat: province.lat,
        lng: province.lng,
        zoom: province.isCity ? METRO_ZOOM : PROVINCE_ZOOM,
        nonce: (prev?.nonce ?? 0) + 1,
      }));
      setInterp({ raw, textQ: null, placeLabel: province.label });
      setPlaceNotice(`'${province.label}' 지역을 보고 있어요. 지도를 끌거나 당겨 동네를 골라 보세요`);
      return;
    }

    setPlaceBusy(true);
    try {
      // 1) 이름 · 주소로 몇 곳인지 — 켜진(또는 방금 켠) 게임 칩까지 걸어서
      const params = new URLSearchParams({ q: text });
      if (filterIds.length) params.set('machines', filterIds.join(','));
      const res = await fetch(`/api/arcades?${params}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setPlaceNotice(data.error ?? '찾지 못했어요. 잠시 뒤 다시 시도해 주세요');
        return;
      }
      const matches = (data.arcades as Arcade[]) ?? [];
      const placeQuery =
        reading.placeQuery && isPlaceQuery(reading.placeQuery) ? reading.placeQuery : null;
      const picked = pickNamedMatch(matches, reading.nameHints);
      const { action, fallbackFit } = chooseSearchAction({
        textMatches: matches.length,
        placeQuery,
        namedPick: picked !== null,
      });

      if (action === 'pick' && picked) {
        pickResult(raw, text, picked);
        return;
      }
      if (action === 'fit') {
        fitResults(raw, text, matches);
        return;
      }
      if (action === 'none' || placeQuery === null) {
        setInterp({ raw, textQ: text, placeLabel: null });
        setPlaceNotice(`'${raw}' 에 맞는 오락실이나 동네를 찾지 못했어요. 동네나 역 이름으로 다시 써 주세요`);
        return;
      }

      // 2) 지명으로 — 그 위치를 기준으로 가까운 순
      const pres = await fetch(`/api/places?q=${encodeURIComponent(placeQuery)}`);
      const pdata = (await pres.json().catch(() => ({}))) as { place?: Place | null; error?: string };
      if (!pres.ok || !pdata.place) {
        if (fallbackFit) {
          fitResults(raw, text, matches);
          return;
        }
        setInterp({ raw, textQ: text, placeLabel: null });
        setPlaceNotice(
          pres.ok
            ? `'${placeQuery}' 에 맞는 동네를 찾지 못했어요. 동네나 역 이름으로 다시 써 주세요`
            : (pdata.error ?? '동네를 찾지 못했어요. 잠시 뒤 다시 시도해 주세요'),
        );
        return;
      }
      // 기존 기준점 기계를 그대로 탄다 (runSearch 의 pivot 과 같은 방식) —
      // 재조회·거리 계산·지도 이동이 전부 따라온다.
      setFollow(false);
      live.stop();
      setFixedCenter({ lat: pdata.place.lat, lng: pdata.place.lng });
      // 이동 직후는 **거리 제한 없음**이 기본이다 — 그 동네를 보러 왔는데 원으로
      // 잘라 놓으면 지도를 조금만 끌어도 목록이 빈다. 좁히는 건 사용자 몫.
      setRadiusKm(RADIUS_NONE);
      // 이전에 보던 오락실 선택은 이전 동네의 맥락이다. 남겨 두면 선택 고정
      // 규칙(selectedFirst) 때문에 "가까운 순" 1번에 11km 밖 지점이 앉는다.
      setSelectedId(null);
      if (detailOpen) closeDetail();
      setCenterNonce((n) => n + 1);
      // 검색칸의 글자는 남기되 이름 · 주소 필터로는 쓰지 않는다 — '서울대입구' 를 글자로 거르면
      // 이름에 그 말이 든 1곳만 남고 64m 옆 오락실이 빠진다 (F-5).
      setInterp({ raw, textQ: null, placeLabel: placeQuery });
      setPlaceNotice(aroundNotice(placeQuery));
    } catch {
      setPlaceNotice(NETWORK_ERROR);
    } finally {
      setPlaceBusy(false);
    }
  };

  const toggleMachineFilter = (id: number) =>
    setMachineIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );

  /**
   * 목록을 좁히는 조건(기종 필터 · 반경)을 한꺼번에 푼다 — 빈 목록의 '조건 모두 풀기'.
   * 기준점과 위치 추적은 그대로 둔다. 그건 "어디서 보는가" 지 걸러 내는 조건이 아니라,
   * 지도 아래 반경 칩의 '반경 탐색 해제' 와 같은 규칙이다.
   */
  const clearConditions = useCallback(() => {
    setMachineIds([]);
    setRadiusKm(RADIUS_NONE);
  }, []);

  // ── 새로고침해도 그 자리로 ─────────────────────────────────
  // 적어 두는 것과 되살리는 것은 VIEW_STORE_KEY 주석. 위치 추적이 켜져 있었으면 다시 켠다 —
  // 브라우저가 위치 권한을 다시 물을 수 있다(권한을 '허용' 으로 둔 사이트면 묻지 않는다).
  useSessionSnapshot(
    VIEW_STORE_KEY,
    {
      q,
      machineIds,
      radiusKm,
      follow,
      center: fixedCenter,
      sort,
      placeNotice,
      sidebarOpen,
      interp: interpActive ? interp : null,
      favOnly: favOnlyRaw,
    },
    (saved) => {
      if (!isReturnVisit(initialArcadeId)) return;
      const savedQ = savedString(saved.q);
      if (savedQ) {
        setQ(savedQ);
        setDebouncedQ(savedQ); // 300ms 를 기다리지 않고 그 검색어로 바로 조회한다
        // Enter 로 해석해 둔 검색어면 해석째로 — 안 그러면 '서울대입구' 가 글자 검색으로 돌아간다
        const si = saved.interp as { raw?: unknown; textQ?: unknown; placeLabel?: unknown } | null;
        if (si && si.raw === savedQ.trim()) {
          setInterp({
            raw: savedQ.trim(),
            textQ: savedString(si.textQ) ?? null,
            placeLabel: savedString(si.placeLabel) ?? null,
          });
        }
      }
      if (saved.favOnly === true) setFavOnly(true);
      if (Array.isArray(saved.machineIds)) {
        setMachineIds(saved.machineIds.filter((id): id is number => Number.isInteger(id)));
      }
      const radius = savedNumber(saved.radiusKm);
      if (radius === RADIUS_NONE || (radius !== undefined && RADIUS_OPTIONS.includes(radius))) {
        setRadiusKm(radius);
      }
      const center = savedCoord(saved.center);
      if (center) {
        setFixedCenter(center);
        // "○○ 주변을 보는 중" 은 그 기준점의 설명이라 기준점이 있을 때만 되살린다
        const notice = savedString(saved.placeNotice);
        if (notice) setPlaceNotice(notice);
      }
      if (saved.sort === 'score' || saved.sort === 'distance' || saved.sort === 'rating') {
        setSort(saved.sort);
      }
      if (typeof saved.sidebarOpen === 'boolean') setSidebarOpen(saved.sidebarOpen);
      // startFollow 가 아니다 — 그쪽은 반경이 없으면 기본 반경을 거는데, 되살릴 때는 저장된
      // 반경('반경 탐색 해제' 포함)을 그대로 둬야 한다.
      if (saved.follow === true) beginFollow();
    },
  );

  // ── 액션 ───────────────────────────────────────────────────
  // 등록·수정 폼은 사이드바 안에 뜬다. 접어 둔 채로 열면 아무 일도 일어나지
  // 않은 것처럼 보이므로(폼이 접힌 칸 안에 있다) 폼을 열 때는 같이 펼친다.
  const startCreate = () => {
    setMode({ kind: 'create' });
    setPickedCoord(origin ?? null);
    setPicking(true);
    setSidebarOpen(true);
  };

  // useCallback: memo(ArcadeList) 에 그대로 내려가는 참조다.
  const startEdit = useCallback(
    (arcade: Arcade) => {
      setMode({ kind: 'edit', arcade });
      setPickedCoord({ lat: arcade.lat, lng: arcade.lng });
      setPicking(false);
      setSidebarOpen(true);
    },
    [setSidebarOpen],
  );

  const closeForm = useCallback(() => {
    setMode({ kind: 'list' });
    setPicking(false);
    setPickedCoord(null);
  }, []);

  const handleSaved = (arcade: Arcade) => {
    closeForm();
    openDetail(arcade.id);
    void fetchArcades();
  };

  // useCallback: memo(ArcadeList) 에 그대로 내려가는 참조다.
  const handleDelete = useCallback(
    async (arcade: Arcade) => {
      // 이름 뒤에 곧바로 조사를 붙이지 않는다(을/를이 받침에 따라 갈린다) — '오락실' 을
      // 사이에 두면 조사가 그쪽에 붙는다 (listEmptyState 와 같은 수). 리뷰·제보는
      // FK 가 CASCADE 라 함께 지워진다 (prisma/schema.prisma).
      if (
        !confirm(
          `'${arcade.name}' 오락실을 지울까요? 리뷰와 제보도 함께 지워지고 되돌릴 수 없어요.`,
        )
      )
        return;
      const res = await fetch(`/api/arcades/${arcade.id}`, { method: 'DELETE' });
      if (res.ok) {
        if (selectedId === arcade.id) {
          setSelectedId(null);
          closeDetail();
        }
        if (mode.kind === 'edit' && mode.arcade.id === arcade.id) closeForm();
        void fetchArcades();
      } else {
        // 401/403 이면 세션이 끊긴 것이다 — "실패했습니다" 만으로는 다시 로그인해야
        // 한다는 걸 알 수 없다.
        const data = await res.json().catch(() => null);
        alert(data?.error ?? '오락실을 지우지 못했어요. 다시 시도해 주세요');
      }
    },
    [selectedId, mode, fetchArcades, closeForm],
  );

  /**
   * 상세의 '위치' 버튼 — 지도를 이 오락실로 되돌린다.
   *
   * 좁은 폭(≤1180px)에서는 상세를 열면 지도가 접혀 있으므로, 사이드바를 접어
   * 지도를 먼저 드러낸다 — 그러지 않으면 버튼을 눌러도 보이지 않는 지도만
   * 움직인다. 레이아웃이 바뀌며 지도 칸 크기가 달라지는 것은 NaverMap 이
   * autoResize + 전환 후 재센터링으로 이미 처리한다.
   */
  const handleLocate = useCallback(() => {
    if (mapFolded) setSidebarOpen(false);
    setFocusNonce((n) => n + 1);
  }, [mapFolded, setSidebarOpen]);

  const handlePick = useCallback((coord: Coord) => {
    setPickedCoord(coord);
    setPicking(false);
  }, []);

  // 지도 핀: 고르는 행위가 곧 상세를 여는 행위다 — 닫아 둔 상세도
  // 같은 곳을 다시 누르면 도로 열린다.
  const handleSelect = useCallback((id: number) => openDetail(id), [openDetail]);

  /**
   * 목록 줄 — 핀과 똑같이 상세를 연다. 휴대폰도 같다 (2026-11-20 사용성 시험 F-3).
   *
   * 전에는 휴대폰(세로 스택, ≤860px)에서 줄을 누르면 지도 이동까지만 하고, 상세는 지도 말풍선을
   * 다시 눌러야 열렸다. "목록에서 골라 위치를 훑어보라" 는 뜻이었지만, 시험한 세 사람 모두 카드를
   * 두세 번 누르다 막혔다 — 카드에 '자세히' 같은 단서도 없었다. 위치는 상세의 '지도에서 보기' 가 맡는다.
   * 상세는 히스토리 한 칸이라(openDetail) 뒤로 가기 한 번이면 목록으로 돌아온다.
   */
  const handleListSelect = useCallback((id: number) => openDetail(id), [openDetail]);

  /**
   * 상세 "닫기". 패널만 치우고 선택은 남긴다 — 목록 하이라이트·지도 핀이 유지된다.
   * useCallback 인 이유: 이 참조가 렌더마다 바뀌면 memo(ArcadeDetailPanel) 가
   * 무력해진다 (아래 최적화 주석).
   */
  const handleCloseDetail = useCallback(() => closeDetail(), [closeDetail]);

  /**
   * 목록 행의 "위치 찾기 취소" — 선택을 통째로 푼다 (닫기와 다른 점).
   * 지도 강조 핀이 평범한 좌표 마커로 돌아가고, 열려 있던 상세도 함께 닫는다 —
   * 선택이 없는데 상세만 떠 있으면 무엇의 상세인지 목록이 말해 주지 못한다.
   */
  const handleClearSelect = useCallback(() => {
    setSelectedId(null);
    closeDetail();
  }, [closeDetail]);

  /**
   * 별 누르기. 스토어가 낙관적으로 먼저 바꾸고 서버 응답으로 한 번 더 맞춘다
   * (lib/use-favorites.ts) — 여기서 기다릴 것이 없다.
   */
  const handleToggleFavorite = useCallback(
    (id: number) => {
      void favorites.toggle(id);
    },
    // favorites 객체는 렌더마다 새로 만들어진다 (lib/use-favorites.ts 반환값).
    // toggle 자체는 playerId 가 바뀔 때만 바뀌므로 그걸 짚어야 memo 가 산다.
    [favorites.toggle],
  );

  // 폼을 열어 둔 채로 로그아웃하면(또는 권한이 회수되면) 저장이 401 로 떨어진다.
  // 채워 놓은 값이 사라지는 건 아쉽지만, 저장할 수 없는 폼을 띄워 두는 쪽이 더 나쁘다.
  useEffect(() => {
    if (!isAdmin && mode.kind !== 'list') closeForm();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAdmin, mode.kind]);

  // 제보/리뷰로 바뀐 오락실을 목록에 그대로 끼워 넣는다. 목록 전체를 다시
  // 받아오면 필터가 재실행되면서 방금 보던 항목이 화면에서 밀린다.
  // (거리·순위는 좌표에서 다시 계산되므로 따로 지켜 줄 값이 없다)
  const handleArcadeChanged = useCallback((updated: Arcade) => {
    setArcades((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
  }, []);

  // 상세 패널에 그릴 것 — 선택돼 있어도 detailOpen 이 꺼져 있으면 패널은 없다.
  const selected =
    mode.kind === 'list' && detailOpen
      ? arcades.find((a) => a.id === selectedId)
      : undefined;

  /** 조건에는 맞지만 지금 화면 밖에 있는 곳 수 — 목록이 비었을 때의 답이 된다 */
  const offscreen = inRadius.length - inViewport.length;

  /**
   * 목록 머리글의 한 줄. 개수만 쓰지 않고 **무슨 순서인지**까지 적는다 —
   * 같은 "30곳" 이 가까운 순일 때와 평점 순일 때 전혀 다른 목록이다.
   * 30곳으로 잘렸으면 분모를 함께 적는다 ("지도에 보이는 248곳 중 30곳").
   *
   * "화면 안" 이라고 쓰지 않는다. 세는 범위는 **지도 영역**인데(inViewport), 폰에서
   * 목록을 펼치면 목록이 화면 위쪽을 차지하고 지도가 아래로 줄어든다. 그때 "화면 안
   * 94곳" 이 "65곳" 으로 바뀌면 화면은 그대로인데 숫자만 줄어든 것으로 읽혔다
   * (2026-10-22 첫 사용자 점검). 세는 대상의 이름을 그대로 쓰면 지도가 줄어든 만큼
   * 줄었다는 것이 눈앞에서 보인다.
   */
  // 검색 중에는 지도 범위가 아니다 — 전국에서 찾은 결과다. 같은 말을 쓰면
  // 지도 밖의 결과가 어디서 왔는지 설명이 안 된다.
  const placeLabel = interpActive ? interp.placeLabel : null;
  const listCountLabel = favOnly
    ? `즐겨찾기 ${ordered.length}곳 · ${orderLabel(listSort)}`
    : searching
      ? inViewport.length > ordered.length
        ? `검색 결과 ${inViewport.length}곳 중 ${ordered.length}곳 · ${orderLabel(listSort)}`
        : `검색 결과 ${inViewport.length}곳 · ${orderLabel(listSort)}`
      : // Enter 로 지명에 옮겨 왔으면 사용자가 친 그 말로 "'서울대입구' 주변" 을 앞에 붙인다 (F-5)
        `${placeLabel ? `'${placeLabel}' 주변 · ` : ''}${
          inViewport.length > ordered.length
            ? `지도에 보이는 ${inViewport.length}곳 중 ${ordered.length}곳`
            : `지도에 보이는 ${ordered.length}곳`
        } · ${orderLabel(listSort)}`;

  const hint = favOnly
    ? null
    : listHint({
        canFavorite: favorites.canFavorite,
        listedCount: listed.length,
        offscreen,
        hasOrigin: origin !== null,
        truncated: inViewport.length > ordered.length,
        searching,
      });

  /**
   * 목록이 비었을 때 그 자리에 들어갈 것 (왜 비었는지 + 다음 행동).
   *
   * useMemo 인 이유: ArcadeList 는 memo 다. 이 노드를 렌더마다 새로 만들면
   * 참조가 매번 바뀌어 memo 가 무력해진다 (검색어 타이핑마다 목록 전체 재렌더).
   */
  const emptyState = useMemo(
    () =>
      favOnly ? (
        fullListBusy ? null : machineIds.length > 0 ? (
          <>
            <p className="muted">고른 게임이 모두 있는 즐겨찾기가 없어요</p>
            <button type="button" className="btn btn-sm" onClick={() => setMachineIds([])}>
              고른 게임 풀기
            </button>
          </>
        ) : (
          <p className="muted">
            아직 즐겨찾기에 담은 곳이 없어요. 목록에서 오락실 이름 옆 ☆ 를 눌러 담아 주세요
          </p>
        )
      ) : (
        listEmptyState({
          loading,
          searching,
          query: searchText,
          offscreen,
          machineNames: machines
            .filter((m) => machineIds.includes(m.id))
            .map((m) => m.shortName || m.name),
          // 반경은 기준점이 있고 검색 중이 아닐 때만 목록을 자른다 (inRadius)
          radiusKm: origin !== null && !searching ? radiusKm : 0,
          matchedTotal: arcades.length,
          onClearMachines: () => setMachineIds([]),
          onClearConditions: clearConditions,
        })
      ),
    [favOnly, fullListBusy, loading, searching, searchText, offscreen, machines, machineIds, origin, radiusKm, arcades.length, clearConditions],
  );

  // 엔터 = submitSearch (찾은 곳 모두 보기 · 지명이면 그 주변). 모바일 키보드의 입력 키 · 한글 조합
  // 중 엔터까지 받고, 터치 화면에서는 키보드를 내려 지도가 보이게 한다 (lib/use-search-enter.ts).
  const search = useSearchEnter((value) => void submitSearch(value));
  const searchInputRef = search.inputProps.ref;

  // 손잡이로 목록을 펼치면 검색칸으로 초점을 보낸다 (F-1 — 펼쳐도 초점이 손잡이에 남아 Tab 을
  // 수십 번 눌러야 했다). 터치 화면은 키보드가 올라와 목록을 가리므로 보내지 않는다.
  useEffect(() => {
    if (focusSearchNonce === 0) return;
    if (window.matchMedia('(pointer: coarse)').matches) return;
    searchInputRef.current?.focus({ preventScroll: true });
  }, [focusSearchNonce, searchInputRef]);

  /** 즐겨찾기 모아 보기를 켜면 담은 곳이 모두 들게 지도를 맞춘다 — 켤 때 한 번 */
  const favFitted = useRef(false);
  useEffect(() => {
    if (!favOnly) {
      favFitted.current = false;
      return;
    }
    if (favFitted.current || favPool.length === 0) return;
    favFitted.current = true;
    const box = boxOf(favPool);
    if (!box) return;
    setFocusPoint((prev) => ({
      ...boxCenter(box),
      zoom: SPOT_ZOOM - 2,
      fitBox: box,
      nonce: (prev?.nonce ?? 0) + 1,
    }));
  }, [favOnly, favPool]);
  const layoutClass = [
    'layout',
    selected ? 'has-detail' : '',
    sidebarOpen ? '' : 'sidebar-off',
  ]
    .filter(Boolean)
    .join(' ');

  /*
    챗봇은 레이아웃에 떠 있고(components/ChatBotHost.tsx), 탐색 기능만 여기서
    등록합니다. 순위 계산과 지도 표시는 이 컴포넌트만 할 수 있기 때문입니다.
    useMemo 로 묶지 않으면 렌더마다 새 객체가 되어 등록이 무한히 반복됩니다.
  */
  const chatSearch = useMemo<ChatSearchApi>(
    () => ({
      onSearch: runSearch,
      extract,
      locate: locatePlace,
      origin: getOrigin,
      initialOrder: order,
      ready: machinesLoaded && !loading,
    }),
    [runSearch, extract, locatePlace, getOrigin, order, machinesLoaded, loading],
  );
  useRegisterChatSearch(chatSearch);

  // 오락실 등록·수정 중에는 챗봇을 띄우지 않는다 — 단추가 폼 위에 겹쳐 앉는다.
  // (전역으로 올리기 전에는 이 조건이 렌더에 직접 붙어 있었다.)
  useSuppressChatBot(mode.kind !== 'list');

  return (
    <div className={layoutClass}>
      {/*
        접기 손잡이. 지도(.map-pane) 안이 아니라 .layout 의 자식으로 둔다 —
        좁은 화면에서 상세를 열면 지도가 display:none 이 되므로, 지도 안에
        있으면 그때 손잡이도 같이 사라져서 접은 사이드바를 다시 열 수 없다.
        **목록보다 앞에** 둔다 (F-1) — 뒤에 있으면 Tab 으로 목록 · 지도를 다 지나야 닿고,
        펼친 뒤 다음 Tab 이 목록이 아니라 화면 밖으로 간다. 자리는 CSS(position:absolute)가 잡는다.
      */}
      <SidebarHandle open={sidebarOpen} onToggle={toggleSidebar} controls="arcade-sidebar" />

      <aside className="sidebar" id="arcade-sidebar" aria-label="오락실 찾기 · 목록">
        <header className="brand">
          <h1>오락실 파인더</h1>
          <p>내 주변 오락실 · 있는 게임 · 영업시간</p>
        </header>

        {mode.kind === 'list' ? (
          <>
            <section className="filters">
              {/* Enter = 찾은 곳 모두 지도에 맞추기 · 지명이면 그 주변 (submitSearch 주석).
                  검색어는 남는다. 한 곳으로 가는 건 목록 줄을 누를 때뿐이다. */}
              <input
                {...search.inputProps}
                className="search"
                placeholder="오락실 이름 · 동네 · 역 · 게임으로 찾기"
                aria-label="오락실 찾기 — 이름, 동네, 역, 게임 이름을 쓰고 Enter"
                value={q}
                onChange={(e) => {
                  setQ(e.target.value);
                  // 직접 찾기 시작하면 즐겨찾기 모아 보기는 끈다 — 켜 둔 채면 검색이 안 먹는 것처럼 보인다
                  if (favOnlyRaw) setFavOnly(false);
                }}
              />

              {isPlaceQuery(q) && !interpActive && (
                <button
                  type="button"
                  className="btn btn-sm place-jump"
                  disabled={placeBusy}
                  onClick={() => void submitSearch(q)}
                >
                  {placeBusy ? '찾는 중…' : `'${q.trim()}' 지도에서 찾기`}
                </button>
              )}
              {placeNotice && <p className="notice">{placeNotice}</p>}

              {/* 위치를 아직 안 쓰는 동안 — 글자 있는 단추 (F-2). 지도 왼쪽 아래 과녁은 글자가 없어
                  무슨 단추인지 몰랐다. 권한을 이미 허용했으면 처음부터 켜지므로 대개 안 보인다. */}
              {!follow && (
                <button type="button" className="btn btn-sm near-me" onClick={startFollow}>
                  내 위치로 가까운 곳 보기
                </button>
              )}

              {/* 여기 있던 '내 위치 · 반경 선택 · 위치 해제' 줄은 지웠다 (2026-10-01) — 지도 위의
                  내 위치 단추(켜기 · 끄기 = 위치 해제)와 거리 칩(바꾸기 · 풀기)이 같은 일을 한다. */}
              <LocationStatusLine
                follow={follow}
                status={live.status}
                accuracyM={live.accuracyM}
                onGoToMyLocation={goToMyLocation}
              />
              {live.error && <p className="warn">{live.error}</p>}

              {/* 기종은 계속 늘어나는 목록이라 접히게 두면 사이드바 세로를 다 먹는다 —
                  한 줄로 두고 옆으로 민다 (components/ScrollStrip.tsx).
                  revealKey 는 주지 않는다: 여기는 **여러 개를 켜는** 줄이라, 칩 하나를
                  켤 때마다 첫 번째 켜진 칩으로 끌려가면 방금 누른 자리를 잃는다.
                  맨 앞의 '★ 즐겨찾기' 는 담은 곳을 지도 범위와 상관없이 모아 본다 (F-20). */}
              <ScrollStrip className="chips" remeasureKey={machines.length}>
                {favorites.canFavorite && (
                  <button
                    type="button"
                    className={`chip chip-fav ${favOnly ? 'is-on' : ''}`}
                    aria-pressed={favOnly}
                    onClick={() => setFavOnly(!favOnly)}
                    title="담아 둔 오락실만 모아 보기 (지도 범위와 상관없이)"
                  >
                    ★ 즐겨찾기
                  </button>
                )}
                {machines.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    className={`chip ${machineIds.includes(m.id) ? 'is-on' : ''}`}
                    aria-pressed={machineIds.includes(m.id)}
                    onClick={() => toggleMachineFilter(m.id)}
                    title={m.name}
                  >
                    {m.shortName}
                  </button>
                ))}
              </ScrollStrip>
              {machineIds.length > 1 && (
                <p className="muted small">고른 게임이 모두 있는 곳만 보여 드려요</p>
              )}
            </section>

            <div className="list-head">
              <span className="muted small">{listCountLabel}</span>
              {/*
                버튼만 지우면 "왜 없지"가 된다. 자리에 이유를 남긴다 —
                대신 이 화면에서 할 수 있는 일(제보)은 상세 패널에 그대로 있다.

                → 2026-09-29 뒤집음: 할 수 없는 일은 보여 주지 않는다
                  (docs/DESIGN-GUIDE.md §1-1). 일반 사용자에게 '관리자만' 은 할 일이
                  아니라 벽으로 읽힌다. 관리자에게만 단추를 그리고, 나머지에게는 없다.
              */}
              {isAdmin && (
                <button type="button" className="btn btn-primary btn-sm" onClick={startCreate}>
                  오락실 추가하기
                </button>
              )}
            </div>

            <div ref={listTopRef} />
            {listError && (
              <p className="warn pad" role="alert">
                {listError}{' '}
                <button type="button" className="btn btn-sm" onClick={() => void fetchArcades()}>
                  다시 불러오기
                </button>
              </p>
            )}
            <ArcadeList
              items={listed}
              loading={loading}
              selectedId={selectedId}
              canEdit={isAdmin}
              canFavorite={favorites.canFavorite}
              isFavorite={favorites.isFavorite}
              onToggleFavorite={handleToggleFavorite}
              onSelect={handleListSelect}
              onClearSelect={handleClearSelect}
              onEdit={startEdit}
              onDelete={handleDelete}
              /* 왜 비었는지는 이유마다 다르다 — listEmptyState 가 만든다 */
              emptyMessage={emptyState}
            />

            <Pagination
              page={page}
              total={ordered.length}
              pageSize={SIDEBAR_PAGE_SIZE}
              onChange={changePage}
            />

            {hint && <p className="muted small pad">{hint}</p>}
          </>
        ) : (
          <ArcadeForm
            machines={machines}
            initial={mode.kind === 'edit' ? mode.arcade : null}
            pickedCoord={pickedCoord}
            picking={picking}
            onTogglePick={() => setPicking((p) => !p)}
            onCoordChange={setPickedCoord}
            onCancel={closeForm}
            onSaved={handleSaved}
          />
        )}
      </aside>

      <main className="map-pane">
        <MapPane
          arcades={mode.kind === 'list' ? visibleArcades : arcades}
          selectedId={selectedId}
          onSelect={handleSelect}
          focusNonce={focusNonce}
          picking={picking}
          pickedCoord={mode.kind === 'list' ? null : pickedCoord}
          onPick={handlePick}
          center={origin}
          centerNonce={centerNonce}
          focusPoint={focusPoint}
          radiusKm={origin && radiusKm > 0 ? radiusKm : null}
          myLocation={follow ? live.coord : null}
          followCenter={follow}
          rankById={mode.kind === 'list' ? rankById : null}
          focusMachineIds={machineIds}
          onViewportChange={setMapViewport}
          initialView={initialMapView}
          onViewChange={saveMapView}
        />

        {/* 지도 왼쪽 아래 플로팅 버튼. .map-pane 이 position:relative 라
            여기(지도 형제)에 두면 네이버 지도·대체 뷰 어느 쪽이든 위에 뜬다. */}
        <LocateButton
          following={follow}
          status={live.status}
          onStart={startFollow}
          onStop={stopFollow}
        />

        {/*
          지도 위 반경 칩 (내 위치 단추 바로 위) — 누르면 반경을 **바꾸거나**, 맨 끝의
          '반경 탐색 해제' 로 끈다. 위치 추적은 그대로 둔다.
          모바일은 목록을 접은 채 지도와 내 위치 단추만 보며 쓰는 게 기본이라 지도 위에 둔다
          (2026-10-01). 처음엔 '반경 5km ✕' 단추였는데, 반경을 보여 주는 칩인지 끄는 단추인지
          헷갈렸다. native select 라 휴대폰에서는 운영체제의 고르기 화면이 뜬다.
          **기준점이 있으면 반경이 없어도 띄운다**('반경 없음 ▾') — 사이드바의 반경 선택 상자를
          걷어 낸 뒤로는 이게 반경을 거는 유일한 곳이라, 감추면 지역 검색으로 옮긴 뒤나 반경을
          푼 뒤에 다시 걸 방법이 없다.
        */}
        {mode.kind === 'list' && origin && (
          <label className="radius-fab" title="검색 거리 — 바꾸거나 풀기">
            <select
              value={radiusKm}
              onChange={(e) => setRadiusKm(Number(e.target.value))}
              aria-label="검색 거리 바꾸기 · 풀기 (위치 따라가기는 그대로)"
            >
              {RADIUS_OPTIONS.map((r) => (
                <option key={r} value={r}>
                  {r}km 안
                </option>
              ))}
              {/* 반경이 걸려 있으면 '끄는 동작', 없으면 칩에 보이는 '지금 상태' 로 읽혀야 한다 */}
              <option value={RADIUS_NONE}>{radiusKm > 0 ? '거리 제한 풀기' : '거리 제한 없음'}</option>
            </select>
            {/* 눌러서 고르는 칸이라는 표시 (▾). 글자 위를 눌러도 select 가 받도록 클릭은 통과시킨다 */}
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path
                d="M6 9l6 6 6-6"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </label>
        )}

        {/*
          지도 위 '선택 취소' (오른쪽 위). 선택을 풀 곳이 목록 줄의 '위치 찾기 취소' 뿐인데,
          그 줄이 눈에 안 들어오는 화면에서만 띄운다 —
            · 모바일(세로 스택): 선택한 줄을 맨 위로 끌어올리지 않아(ordered 주석) 목록을
              한참 내려야 그 줄이 나온다. 지도 핀을 눌러 상세를 열었다 닫으면 더 그렇다
            · 목록을 접었을 때: 줄 자체가 화면에 없다
          왼쪽 위는 네이버 확대·축소, 아래는 내 위치 · 이동 막대 · 챗봇 자리다.
        */}
        {mode.kind === 'list' && selectedId !== null && (stacked || !sidebarOpen) && (
          <button
            type="button"
            className="unselect-fab"
            onClick={handleClearSelect}
            aria-label="선택 취소 — 지도의 강조 표시를 꺼요"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path
                d="M6 6l12 12M18 6L6 18"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
              />
            </svg>
            선택 취소
          </button>
        )}

        {showPerf && <MapPerfPanel />}
      </main>

      {selected && (
        <aside className="detail-pane">
          <ArcadeDetailPanel
            arcade={selected}
            machines={machines}
            onClose={handleCloseDetail}
            onLocate={handleLocate}
            onArcadeChanged={handleArcadeChanged}
          />
        </aside>
      )}
    </div>
  );
}

/** 지금 목록이 무슨 순서인지 — 같은 개수라도 순서가 다르면 다른 목록이다 */
function orderLabel(sort: ListSort): string {
  if (sort === 'score') return '추천순';
  return sort === 'distance' ? '가까운 순' : '평점 높은 순';
}

/**
 * 목록 끝의 안내 한 줄 — **다음에 할 수 있는 일**만 적는다.
 *
 * 목록이 지도 화면을 따라가므로 "왜 비었지 / 왜 이만큼뿐이지" 의 답이 대개
 * 지도 조작이다. 그 답을 여기서 한 줄로 준다.
 */
function listHint({
  canFavorite,
  listedCount,
  offscreen,
  hasOrigin,
  truncated,
  searching,
}: {
  canFavorite: boolean;
  /** 지금 그려진 줄 수 */
  listedCount: number;
  /** 조건에는 맞지만 화면 밖에 있는 곳 수 */
  offscreen: number;
  hasOrigin: boolean;
  /** 화면 안 목록이 상한(30곳)보다 많아 잘렸는지 */
  truncated: boolean;
  /** 이름·주소 검색 중 (전국 검색 — 화면·반경 컷 없음) */
  searching: boolean;
}): string | null {
  // 비어 있을 때의 말은 여기가 아니라 listEmptyState 가 한다 — 목록 자리에서
  // 바로 보여야 하고, '필터 끄기' 같은 버튼이 함께 가야 하기 때문이다.
  if (listedCount === 0) return null;
  if (truncated) {
    // 검색 중에는 화면 컷이 없으므로 "지도를 확대하라" 는 답이 아니다.
    return searching
      ? `검색 결과가 많아 ${SIDEBAR_MAX_ITEMS}곳까지만 보여 드려요. 검색어를 더 좁혀 보세요`
      : `화면 안에서 ${SIDEBAR_MAX_ITEMS}곳까지만 보여 드려요. 지도를 확대하거나 게임을 골라 좁혀 보세요`;
  }
  if (offscreen > 0) return `${offscreen}곳은 화면 밖에 있어요. 지도를 축소하면 보여요`;
  if (!hasOrigin) return "위쪽 '내 위치로 가까운 곳 보기' 를 누르면 가까운 순으로 보여 드려요";
  if (!canFavorite) return '로그인하면 즐겨찾기한 곳을 목록 맨 위에 보여 드려요';
  return null;
}

/**
 * 전체 목록에 더 최근 조회의 값을 덮는다 — 같은 id 는 `fresh` 쪽, 전체 목록에 없던 곳은
 * 뒤에 붙인다 (페이지를 연 뒤 새로 생긴 오락실). 챗봇 탐색의 후보 풀용 (runSearch).
 */
function mergeById(all: readonly Arcade[], fresh: readonly Arcade[]): Arcade[] {
  const byId = new Map(fresh.map((a) => [a.id, a]));
  const merged = all.map((a) => byId.get(a.id) ?? a);
  const known = new Set(all.map((a) => a.id));
  return merged.concat(fresh.filter((a) => !known.has(a.id)));
}

/**
 * 목록이 **비었을 때** 그 자리에 그릴 것 — 왜 비었는지와 다음에 할 수 있는 일.
 *
 * 2026-09-13 UX 점검에서 가장 컸던 문제가 여기였다. 기종 필터를 누르면 목록이
 * 통째로 사라지는데 화면에 뜨는 것은 "화면 안 0곳" 한 줄뿐이라, 크라우드소싱으로
 * 채워지는 중이라는 사실을 알 길이 없었다 (= 고장으로 읽힌다). 이유별로 다른 말을
 * 하고, 한 번에 할 수 있는 행동이 있으면 버튼으로 같이 준다.
 *
 * **걸린 조건을 이름으로 보여 주고 한 번에 푸는 버튼을 단다** (2026-10-26 베타 QA). 사볼을
 * 켜 둔 채 내 위치를 눌러 반경 5km 가 조용히 걸리자, 목록은 "등록된 오락실이 없습니다"
 * 라고만 했다 — 실제로는 조건 둘이 겹쳐 비었는데 무엇이 걸렸는지 어디에도 없었고, 기종은
 * 칩을, 반경은 지도 아래 칩을 따로 찾아 꺼야 했다.
 */
function listEmptyState({
  loading,
  searching,
  query,
  offscreen,
  machineNames,
  radiusKm,
  matchedTotal,
  onClearMachines,
  onClearConditions,
}: {
  loading: boolean;
  searching: boolean;
  /** 지금 걸려 있는 검색어 (앞뒤 공백 없이). 빈 화면 문구에 그대로 불러 준다 */
  query: string;
  /** 조건에는 맞지만 화면 밖에 있는 곳 수 */
  offscreen: number;
  /** 켜 둔 기종 필터 이름 (없으면 빈 배열) */
  machineNames: string[];
  /** 목록을 실제로 자르고 있는 반경. 기준점이 없거나 검색 중이면 0 (걸려 있어도 안 자른다) */
  radiusKm: number;
  /** 지금 조건으로 서버가 준 전체 수 — 화면 밖까지 포함 */
  matchedTotal: number;
  onClearMachines: () => void;
  /** 기종 필터와 반경을 한꺼번에 푼다 */
  onClearConditions: () => void;
}): ReactNode {
  // 조회가 도는 동안에는 말하지 않는다 — 결과가 오기 전의 0은 0이 아니다.
  if (loading) return null;

  const conditions = [...machineNames, ...(radiusKm > 0 ? [`${radiusKm}km 안`] : [])];
  const conditionLine = conditions.length > 0 && (
    <>
      <p className="muted small">
        걸린 조건 · <strong>{conditions.join(' · ')}</strong>
      </p>
      <button type="button" className="btn btn-sm" onClick={onClearConditions}>
        조건 모두 풀기
      </button>
    </>
  );

  // 이름·주소 검색이 전국에서 0곳. 다음 행동은 지도 조작이 아니라 지역 이동이다.
  // 지역 이동 버튼은 지역처럼 보이는 검색어(isPlaceQuery)에만 뜨므로, 그때만 그 버튼을
  // 가리키고 아니면 검색어를 줄이라고 한다 — 없는 버튼을 가리키지 않는다.
  // 기종 필터는 검색에도 걸리므로(fetchArcades) 그게 이유일 수 있다 — 같이 보여 준다.
  if (searching) {
    return (
      <>
        <p className="muted">
          &apos;{query}&apos; 에 맞는 오락실이 없어요.{' '}
          {isPlaceQuery(query)
            ? 'Enter 를 누르면 그 동네 주변을 보여 드려요'
            : '검색어를 줄이거나 지워 보세요'}
        </p>
        {conditionLine}
      </>
    );
  }

  // 기종 필터가 전국에서 0곳 — 가장 자주 만나는 빈 화면이다.
  // 반경이 걸려 있으면 서버도 반경 안만 주므로(fetchArcades) matchedTotal 0 은 "근처에 0곳" 이지
  // "전국에 0곳" 이 아니다. 그때 "보유 오락실이 아직 없습니다" 라고 하면 거짓말이 된다
  // (2026-10-26 베타 QA — 강남역 · 사볼 · 반경 1km 에서 실제로 그렇게 떴다).
  if (machineNames.length > 0 && matchedTotal === 0 && radiusKm === 0) {
    // 이름 뒤에 곧바로 조사를 붙이지 않는다 — '펌프가' / '츄니즘이' 처럼 받침에 따라
    // 달라지고, IIDX·DDR 같은 영문 표기는 규칙이 아예 서지 않는다. 뒤에 명사(오락실)를
    // 두면 조사가 그쪽에 붙어 어떤 이름이 와도 문장이 맞는다.
    const names = machineNames.join(' · ');
    return (
      <>
        <p className="muted">
          <strong>{names}</strong> 있는 오락실을 아직 아무도 알려 주지 않았어요
        </p>
        <p className="muted small">
          게임 목록은 다녀온 사람들이 알려 줘서 채워져요. 가 본 곳이 있다면 오락실을 열고
          “이 게임 있어요 알리기” 를 눌러 주세요
        </p>
        <button type="button" className="btn btn-sm" onClick={onClearMachines}>
          고른 게임 풀기
        </button>
      </>
    );
  }

  // 조건에 맞는 곳은 있는데 지금 화면에 없다 — 가장 헷갈리는 상태다.
  if (offscreen > 0) {
    return (
      <>
        <p className="muted">
          조건에 맞는 {offscreen}곳이 화면 밖에 있어요. 지도를 옮기거나 축소해 보세요
        </p>
        {conditionLine}
      </>
    );
  }

  // 조건 안에는 한 곳도 없다 — 대개 거리가 이유다. "등록된 오락실이 없다" 고 하면
  // 이 동네에 오락실이 없는 것으로 읽힌다.
  if (conditions.length > 0) {
    return (
      <>
        <p className="muted">걸린 조건에 맞는 오락실이 이 근처에 없어요. 조건을 풀어 보세요</p>
        {conditionLine}
      </>
    );
  }

  // 필터도 검색도 없이 이 화면에 아무것도 없는 경우 (바다 한가운데 등).
  return <p className="muted">이 화면에는 오락실이 없어요. 지도를 옮기거나 축소해 보세요</p>;
}

/**
 * 기준점이 지금 어떤 상태인지 한 줄.
 *
 * '내 위치' 를 눌렀는데 아무 말도 없으면 눌린 건지 실패한 건지 알 수 없고,
 * 따라가는 중이라면 그 좌표가 얼마나 믿을 만한지(오차 반경)가 순위의 신뢰도를
 * 그대로 결정한다 — 오차 200m 짜리 좌표로는 200m 차이의 순위를 믿을 수 없다.
 */
function LocationStatusLine({
  follow,
  status,
  accuracyM,
  onGoToMyLocation,
}: {
  follow: boolean;
  status: ReturnType<typeof useLiveLocation>['status'];
  accuracyM: number | null;
  /** 추적 중인 좌표로 지도를 되돌린다 (추적 중일 때만 버튼이 붙는다) */
  onGoToMyLocation: () => void;
}) {
  if (follow && status === 'locating') {
    return <p className="muted small">내 위치를 찾는 중…</p>;
  }
  if (follow && status === 'tracking') {
    return (
      <p className="muted small live-dot loc-line">
        내 위치를 따라가는 중
        {accuracyM !== null && ` · 오차 ${formatDistance(accuracyM / 1000)}`}
        {/* 지도를 끌고 나갔다가 되돌아올 문 — 다음 GPS 좌표를 기다리지 않는다 */}
        <button type="button" className="btn btn-sm loc-go" onClick={onGoToMyLocation}>
          내 위치로 가기
        </button>
      </p>
    );
  }
  // '마지막 위치를 기준점으로 쓰고 있습니다' 줄은 지웠다 — 추적을 끄면 기준점까지 지우므로
  // (stopFollow) 그 상태가 더는 없다. 추적 없이 남는 기준점은 지역 검색 · 지점 이동 것이고,
  // 그건 위의 "○○ 주변을 보는 중" 안내가 이미 말한다.
  return null;
}
