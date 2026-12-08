/**
 * 채보 출처의 **원문 → SourceSong** 변환 (순수 함수 · 2026-11-26).
 *
 * 내려받기는 lib/chart-sources.ts 가 하고, 여기는 받은 글을 읽기만 합니다 — 네트워크 없이
 * 시험할 수 있게 갈라 뒀습니다 (tests/chart-source-parsers.test.ts).
 *
 *   · arcade-songs (arcade-songs.zetaraku.dev) — 팬이 각 게임 공식 사이트에서 모아 JSON 으로
 *     내놓는 곡 목록. 게임마다 `songs[].sheets[{type, difficulty, level}]` 같은 꼴입니다.
 *   · BEMANIWiki 2nd (bemaniwiki.com) — beatmania IIDX 의 旧曲リスト · 新曲リスト 표.
 *     IIDX 는 arcade-songs 에 없고 공식 곡 목록은 로그인 뒤에만 보여서 위키 표를 읽습니다.
 *
 * 형식이 바뀌면 **조용히 비우지 않고 던집니다** (lib/chart-sources.ts 머리말과 같은 규칙).
 */

import type { SourceChart, SourceMode, SourceSong } from './chart-sources';

/**
 * 난이도 표기 → (정렬값, 이름).
 *
 * 세 가지 표기를 받습니다.
 *   '12'    → 12    · '12'      정수 (태고·IIDX·DDR·사볼·팝픈…)
 *   '13+'   → 13.5  · '13+'     플러스 (maimai·츄니즘·노스탤지어)
 *   '10.9'  → 10.9  · '10.9'    소수 (jubeat·기타도라)
 *
 * `13+` 를 13.5 로 두는 것은 그 게임이 13.5 라고 말해서가 아니라 **13 과 14 사이에
 * 세우기 위한 정렬 키**입니다. 화면에 보이는 것은 언제나 label 쪽입니다
 * (db/migrate-058-chart-level-notation.sql).
 *
 * 빈 값·'-' 는 그 난이도가 없는 곡입니다 (Re:MASTER 가 없는 곡처럼). null 을
 * 돌려주고 호출부가 건너뜁니다 — 0 으로 넣으면 없는 채보가 1레벨로 생깁니다.
 */
export function parseLevelNotation(raw: unknown): { level: number; label: string } | null {
  if (typeof raw !== 'string') return null;
  const label = raw.trim();
  if (label === '' || label === '-') return null;

  const plus = label.endsWith('+');
  const body = plus ? label.slice(0, -1) : label;
  const n = Number(body);
  if (!Number.isFinite(n) || n < 1) return null;

  return { level: plus ? n + 0.5 : n, label };
}


// ─── arcade-songs ─────────────────────────────────────────────

/** arcade-songs 의 (type, difficulty) → 우리 모드 코드 · 이름 (· 난이도 코드) */
export interface ArcadeSongsMode {
  /** 'std/basic' 꼴. type 이 없는 게임은 'std' 로 씁니다 */
  key: string;
  /** machine_modes.code */
  code: string;
  label: string;
  /**
   * machine_difficulties.code — 모드가 플레이 방식(SP · DP, 기타 · 베이스 · 드럼)이고 그 안에서
   * 난이도가 갈리는 게임만. 이때 같은 code 가 여러 줄에 나오고 label 은 모드 이름입니다.
   */
  difficulty?: string;
}

export interface ArcadeSongsOptions {
  /**
   * 정렬값을 정수로 내립니다 (이름은 그대로). 기타도라는 1.00~9.99 라 그대로 두면 값마다
   * 서열표가 하나씩(196개) 생깁니다 — 7.00~7.99 를 '7' 서열표 하나에 모읍니다.
   */
  floorLevel?: boolean;
}

interface ArcadeSongsSheet {
  type?: unknown;
  difficulty?: unknown;
  level?: unknown;
}

/**
 * 레벨 글자 → (정렬값, 이름).
 *
 * 게임마다 앞에 붙는 표시가 있습니다. 태고는 '★5' 라 별을 떼고 5 로, 노스탤지어 Real 은
 * '◆1' 이라는 **다른 축**이라 이름은 그대로 두고 정렬값만 1 로 둡니다 (모드가 따로라 다른
 * 난이도와 섞여 줄 서지 않습니다).
 */
export function parseSheetLevel(raw: unknown): { level: number; label: string } | null {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (text.startsWith('★')) return parseLevelNotation(text.slice(1));
  if (text.startsWith('◆')) {
    const inner = parseLevelNotation(text.slice(1));
    return inner ? { level: inner.level, label: text } : null;
  }
  return parseLevelNotation(text);
}

/**
 * arcade-songs 의 `data.json` 한 게임 → SourceSong[].
 *
 * 모르는 (type, difficulty) 가 오면 던집니다 — 새 난이도가 생겼다는 뜻이고, 조용히 버리면
 * 그 채보가 영영 안 들어옵니다. 레벨을 못 읽은 채보는 건너뛰고 수를 돌려줍니다.
 */
export function parseArcadeSongs(
  data: unknown,
  modes: readonly ArcadeSongsMode[],
  options: ArcadeSongsOptions = {},
): { songs: SourceSong[]; skippedSheets: number } {
  const root = data as { songs?: unknown };
  if (!root || !Array.isArray(root.songs)) throw new Error('arcade-songs: songs 배열이 없습니다 (형식 변경?)');
  const byKey = new Map(modes.map((m) => [m.key, m]));

  const songs: SourceSong[] = [];
  let skippedSheets = 0;
  for (const s of root.songs as { title?: unknown; artist?: unknown; sheets?: unknown }[]) {
    const title = typeof s.title === 'string' ? s.title.trim() : '';
    if (!title || !Array.isArray(s.sheets)) continue;

    const charts: SourceChart[] = [];
    for (const sh of s.sheets as ArcadeSongsSheet[]) {
      const key = `${typeof sh.type === 'string' && sh.type ? sh.type : 'std'}/${String(sh.difficulty)}`;
      const mode = byKey.get(key);
      if (!mode) throw new Error(`arcade-songs: 모르는 난이도 '${key}' (모드 표에 더해 주세요)`);
      const parsed = parseSheetLevel(sh.level);
      if (!parsed) {
        skippedSheets += 1;
        continue;
      }
      charts.push({
        mode: mode.code,
        ...(mode.difficulty ? { difficulty: mode.difficulty } : {}),
        levelLabel: parsed.label,
        level: options.floorLevel ? Math.floor(parsed.level) : parsed.level,
      });
    }
    if (charts.length === 0) continue;
    songs.push({
      title,
      artist: typeof s.artist === 'string' && s.artist.trim() ? s.artist.trim() : null,
      charts,
    });
  }
  if (songs.length === 0) throw new Error('arcade-songs: 곡을 한 곡도 못 읽었습니다 (형식 변경?)');
  return { songs: separateSameTitles(songs), skippedSheets };
}

/**
 * 제목이 같은 **다른 곡**에 작곡가를 붙여 가릅니다 — 'Phoenix (작곡가)'.
 *
 * songs 는 (기종, 제목)이 UNIQUE 라, 그대로 넣으면 두 곡의 채보가 한 곡에 섞이고 같은
 * (모드, 레벨) 채보는 하나만 남습니다(scripts/import-charts.ts). 팝픈 16곡 · 태고 11곡처럼
 * 실제로 다른 곡이 흔해서 가릅니다. 작곡가까지 같으면 원문 순서대로 ' #2' 를 붙입니다.
 * 한 번만 나오는 제목은 손대지 않습니다 (다음 실행에서 같은 곡을 알아봐야 하므로).
 */
export function separateSameTitles(songs: SourceSong[]): SourceSong[] {
  const count = new Map<string, number>();
  for (const s of songs) count.set(s.title, (count.get(s.title) ?? 0) + 1);
  const used = new Map<string, number>();
  return songs.map((s) => {
    if ((count.get(s.title) ?? 0) < 2) return s;
    const base = `${s.title} (${s.artist ?? '작곡가 미상'})`;
    const n = (used.get(base) ?? 0) + 1;
    used.set(base, n);
    return { ...s, title: n === 1 ? base : `${base} #${n}` };
  });
}

/** 표에 나온 순서대로 모드 목록 — 같은 모드가 여러 난이도로 여러 번 나와도 한 번만 */
export function modesOfArcadeSongs(modes: readonly ArcadeSongsMode[]): SourceMode[] {
  const seen = new Map<string, SourceMode>();
  for (const { code, label } of modes) if (!seen.has(code)) seen.set(code, { code, label });
  return [...seen.values()];
}

// ─── BEMANIWiki · beatmania IIDX ──────────────────────────────

/**
 * IIDX 는 모드가 플레이 방식(SP · DP), 그 안의 난이도가 BEGINNER~LEGGENDARIA 입니다.
 * 서열표는 'SP ☆12' 처럼 (모드, 레벨)로 묶고 ANOTHER · LEGGENDARIA 가 한 표에 섞입니다 —
 * IIDX 서열표를 보는 익숙한 방식입니다 (EZ2DJ 의 모드 · 난이도 축과 같은 구조).
 */
export const IIDX_MODES: readonly SourceMode[] = [
  { code: 'SP', label: 'SP' },
  { code: 'DP', label: 'DP' },
];

export const IIDX_DIFFICULTIES: readonly SourceMode[] = [
  { code: 'B', label: 'BEGINNER' },
  { code: 'N', label: 'NORMAL' },
  { code: 'H', label: 'HYPER' },
  { code: 'A', label: 'ANOTHER' },
  { code: 'L', label: 'LEGGENDARIA' },
];

/** 표의 앞 9칸이 차례로 무엇인지 — SP B·N·H·A·L, DP N·H·A·L (DP 에는 BEGINNER 가 없습니다) */
export const IIDX_COLUMNS: readonly { mode: string; difficulty: string }[] = [
  { mode: 'SP', difficulty: 'B' },
  { mode: 'SP', difficulty: 'N' },
  { mode: 'SP', difficulty: 'H' },
  { mode: 'SP', difficulty: 'A' },
  { mode: 'SP', difficulty: 'L' },
  { mode: 'DP', difficulty: 'N' },
  { mode: 'DP', difficulty: 'H' },
  { mode: 'DP', difficulty: 'A' },
  { mode: 'DP', difficulty: 'L' },
];

const ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#039;': "'",
  '&#39;': "'",
  '&nbsp;': ' ',
};

/** 표 칸 하나의 글자만 — 태그를 걷고 줄바꿈은 공백으로, 흔한 엔티티와 숫자 엔티티를 풉니다 */
export function cellText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&(amp|lt|gt|quot|nbsp|#0?39);/g, (m) => ENTITIES[m] ?? m)
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 레벨 칸 → 숫자. '[CN][BSS]12' 처럼 앞에 붙는 노트 종류 표시를 떼고 끝의 정수를 읽습니다.
 * '-' · 빈 칸은 그 난이도가 없는 곡입니다 (null).
 */
export function parseIidxLevel(cell: string): number | null {
  const body = cell.replace(/\[[^\]]*\]/g, '').trim();
  if (!/^\d{1,2}$/.test(body)) return null;
  const n = Number(body);
  return n >= 1 && n <= 12 ? n : null;
}

const BPM_RE = /^\d+(?:\s*[-～~]\s*\d+)?$/;

/**
 * BEMANIWiki 의 IIDX 곡 목록 페이지 HTML → SourceSong[].
 *
 * 곡 표의 한 줄은 13칸입니다: SP B·N·H·A·L, DP N·H·A·L, BPM, 장르, 곡명, 작곡가.
 * 같은 페이지에 노트 수 표처럼 다른 꼴의 표도 있어서, **앞 9칸이 레벨 모양이고 10번째가
 * BPM 모양인 줄만** 곡으로 봅니다 (노트 수 표는 첫 칸이 곡명입니다).
 */
export function parseBemaniwikiIidx(html: string): { songs: SourceSong[]; rows: number } {
  const songs: SourceSong[] = [];
  let rows = 0;
  for (const tr of html.match(/<tr[\s\S]*?<\/tr>/gi) ?? []) {
    const cells = [...tr.matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((m) => cellText(m[1]));
    if (cells.length !== 13) continue;
    const levels = cells.slice(0, 9);
    const looksLikeLevels = levels.every((c) => c === '' || c === '-' || parseIidxLevel(c) !== null);
    if (!looksLikeLevels || !BPM_RE.test(cells[9])) continue;
    const title = cells[11];
    if (!title) continue;
    rows += 1;

    const charts: SourceChart[] = [];
    levels.forEach((c, i) => {
      const level = parseIidxLevel(c);
      if (level !== null) charts.push({ ...IIDX_COLUMNS[i], levelLabel: String(level), level });
    });
    if (charts.length === 0) continue;
    songs.push({ title, artist: cells[12] || null, charts });
  }
  return { songs, rows };
}
