/**
 * 기종별 수록곡·채보 출처.
 *
 * 게임마다 난이도 체계도 공개 방식도 달라서, 각 출처를 **같은 모양**으로
 * 바꿔 주는 어댑터를 여기 모읍니다. 실제 DB 반영은 scripts/import-charts.ts 가 합니다 —
 * 이 파일은 "어디서 무엇을 어떻게 읽어 오는가" 만 압니다.
 *
 * 새 게임을 붙이려면 `SOURCES` 에 어댑터 하나를 더하면 됩니다. 어댑터가 지켜야 할 것은
 * 두 가지뿐입니다.
 *
 *   · 곡 제목은 **출처가 쓰는 그대로** 둔다. 손대면 다음 실행에서 같은 곡을 못 알아본다.
 *   · 난이도는 `parseLevelNotation` 을 통과시킨다 (13+ 같은 표기를 혼자 해석하지 않는다).
 *
 * ⚠ 여기 있는 출처는 전부 **각 게임사·커뮤니티의 것**입니다. 호출 간격을 지키고,
 *   상대 서버가 형식을 바꾸면 조용히 틀리는 게 아니라 **에러로 멈추도록** 짰습니다
 *   (필드가 없으면 던집니다). 조용히 빈 결과를 넣으면 곡이 사라진 것처럼 보입니다.
 */

import {
  IIDX_DIFFICULTIES,
  IIDX_MODES,
  modesOfArcadeSongs,
  parseArcadeSongs,
  parseBemaniwikiIidx,
  parseLevelNotation,
  type ArcadeSongsMode,
  type ArcadeSongsOptions,
} from './chart-source-parsers.ts';

/** 어댑터가 내놓는 채보 한 줄 — DB 모양이 아니라 '출처가 말한 것' 그대로다 */
export interface SourceChart {
  /** machine_modes.code 로 그대로 들어간다 */
  mode: string;
  /**
   * machine_difficulties.code — 모드(플레이 방식) 안에서 갈리는 난이도 (IIDX 의 SP 안의 ANOTHER).
   * 없으면 모드가 곧 난이도인 게임입니다 (maimai · 태고 …). 2026-11-26
   */
  difficulty?: string | null;
  /** 게임이 부르는 이름 (`'13+'`) */
  levelLabel: string;
  /** 줄 세우는 값 (`13.5`) */
  level: number;
}

export interface SourceSong {
  title: string;
  artist: string | null;
  charts: SourceChart[];
}

/** 그 게임의 모드 목록 — machine_modes 에 넣을 값 */
export interface SourceMode {
  code: string;
  label: string;
}

export interface ChartSource {
  /** machines.short_name — 이 값으로 machine_id 를 찾는다 */
  machineShortName: string;
  /** 사람이 읽는 출처 설명. 실행 로그와 문서에 그대로 쓴다 */
  origin: string;
  modes: SourceMode[];
  /** machine_difficulties 에 넣을 값 — 채보가 difficulty 를 쓰는 게임만 */
  difficulties?: SourceMode[];
  fetch(): Promise<SourceSong[]>;
}

// 난이도 표기 해석은 lib/chart-source-parsers.ts 에 있습니다 (출처별 파서와 함께 · 순환 import 를 피하려고).
export { parseLevelNotation };

// ─── 세가 (maimai DX · CHUNITHM) ─────────────────────────────
/*
  둘 다 공식 사이트가 전곡 JSON 을 그대로 내놓습니다. 필드 이름이 같은 꼴이라
  (`lev_bas` · `lev_adv` …) 읽는 코드를 공유합니다.

  ⚠ 한 곡이 여러 번 나오는 경우가 있습니다 — maimai 는 같은 제목으로 STANDARD 와
    DX 채보가 따로 실리고, 이벤트용 '宴' 채보도 섞입니다. songs 는 (기종, 제목)이
    UNIQUE 라 그런 항목들은 **한 곡으로 합쳐집니다**. 모드 코드가 다르므로 채보는
    안 겹치지만, 정말 다른 곡인데 제목이 같은 경우는 임포터가 세어서 알려 줍니다.
*/

/** 세가식 난이도 칸 — [JSON 키, 모드 코드, 모드 이름] */
type SegaColumn = readonly [string, string, string];

async function fetchSegaJson(url: string, columns: readonly SegaColumn[]): Promise<SourceSong[]> {
  const res = await fetch(url, { headers: { 'User-Agent': 'arcade-finder/chart-import' } });
  if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`);

  const rows: unknown = await res.json();
  if (!Array.isArray(rows)) throw new Error(`${url} 이 배열이 아닙니다`);

  const songs: SourceSong[] = [];
  for (const row of rows as Record<string, unknown>[]) {
    const title = typeof row.title === 'string' ? row.title.trim() : '';
    if (!title) continue;

    const charts: SourceChart[] = [];
    for (const [key, mode] of columns) {
      const parsed = parseLevelNotation(row[key]);
      if (parsed) charts.push({ mode, levelLabel: parsed.label, level: parsed.level });
    }
    // 난이도가 하나도 없으면 곡이 아니라 표 머리글 같은 잡행이다.
    if (charts.length === 0) continue;

    songs.push({
      title,
      artist: typeof row.artist === 'string' && row.artist.trim() ? row.artist.trim() : null,
      charts,
    });
  }
  if (songs.length === 0) throw new Error(`${url} 에서 곡을 한 곡도 못 읽었습니다 (형식 변경?)`);
  return songs;
}

/**
 * maimai DX — STANDARD 5 난이도 + DX 5 난이도.
 *
 * 같은 곡에 두 벌이 실리므로 모드 코드를 갈라 둡니다 (`EXP` vs `DX_EXP`).
 * 갈라두지 않으면 (곡, 모드, 층) UNIQUE 에 걸려 한쪽이 버려집니다.
 */
const MAIMAI_COLUMNS: readonly SegaColumn[] = [
  ['lev_bas', 'BAS', 'BASIC'],
  ['lev_adv', 'ADV', 'ADVANCED'],
  ['lev_exp', 'EXP', 'EXPERT'],
  ['lev_mas', 'MAS', 'MASTER'],
  ['lev_remas', 'REM', 'Re:MASTER'],
  ['dx_lev_bas', 'DX_BAS', 'DX BASIC'],
  ['dx_lev_adv', 'DX_ADV', 'DX ADVANCED'],
  ['dx_lev_exp', 'DX_EXP', 'DX EXPERT'],
  ['dx_lev_mas', 'DX_MAS', 'DX MASTER'],
  ['dx_lev_remas', 'DX_REM', 'DX Re:MASTER'],
];

const CHUNITHM_COLUMNS: readonly SegaColumn[] = [
  ['lev_bas', 'BAS', 'BASIC'],
  ['lev_adv', 'ADV', 'ADVANCED'],
  ['lev_exp', 'EXP', 'EXPERT'],
  ['lev_mas', 'MAS', 'MASTER'],
  ['lev_ult', 'ULT', 'ULTIMA'],
];

const modesOf = (columns: readonly SegaColumn[]): SourceMode[] =>
  columns.map(([, code, label]) => ({ code, label }));

// ─── arcade-songs (팬이 공식 사이트에서 모은 JSON · 2026-11-26) ──────────────
/*
  KONAMI · 반다이남코 게임은 공식 곡 목록이 HTML 뿐이거나(유비트 · 기타도라 · 팝픈 · 태고 · DDR)
  아예 찾을 수 없어서(노스탤지어 · 댄스러쉬), arcade-songs.zetaraku.dev 가 공식 사이트에서 모아
  내놓는 게임별 data.json 을 읽습니다. 그 사이트 화면이 이 파일을 그대로 그립니다.

  ⚠ 사운드 볼텍스는 여기서 가져오지 않습니다. 앱의 사볼 채보(17 · 18)에는 서열 투표가 붙어
    있는데, ∇ 에서 일부 레벨이 소수(18.2)로 바뀌어 같은 채보가 다른 층 이름으로 한 줄 더
    생깁니다 — 채보 열쇠가 (곡, 모드, 층 이름) 이기 때문입니다 (scripts/import-charts.ts).
*/
const ARCADE_SONGS_BASE = 'https://dp4p6x0xfi5o9.cloudfront.net';

async function fetchArcadeSongs(
  game: string,
  modes: readonly ArcadeSongsMode[],
  options?: ArcadeSongsOptions,
): Promise<SourceSong[]> {
  const url = `${ARCADE_SONGS_BASE}/${game}/data.json`;
  const res = await fetch(url, { headers: { 'User-Agent': 'arcade-finder/chart-import' } });
  if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`);
  const data = (await res.json()) as { updateTime?: unknown };
  const { songs, skippedSheets } = parseArcadeSongs(data, modes, options);
  const skipped = skippedSheets ? ` · 레벨을 못 읽어 건너뛴 채보 ${skippedSheets}` : '';
  console.log(`   arcade-songs ${game}: 기준 ${String(data.updateTime ?? '?')}${skipped}`);
  return songs;
}

const m = (key: string, code: string, label: string): ArcadeSongsMode => ({ key, code, label });

const JUBEAT_MODES = [
  m('std/basic', 'BSC', 'BASIC'),
  m('std/advanced', 'ADV', 'ADVANCED'),
  m('std/extreme', 'EXT', 'EXTREME'),
  m('v2/basic', 'V2_BSC', '[2] BASIC'),
  m('v2/advanced', 'V2_ADV', '[2] ADVANCED'),
  m('v2/extreme', 'V2_EXT', '[2] EXTREME'),
];

const TAIKO_MODES = [
  m('std/easy', 'EASY', 'かんたん'),
  m('std/normal', 'NORMAL', 'ふつう'),
  m('std/hard', 'HARD', 'むずかしい'),
  m('std/oni', 'ONI', 'おに'),
  m('ura/ura_oni', 'URA', 'おに(裏)'),
];

/*
  아래 셋(DDR · 댄스러쉬 · 기타도라)은 IIDX 처럼 모드가 플레이 방식이고 그 안에서 난이도가 갈립니다.
  서열표는 (모드, 레벨)로 묶입니다 — 'SP 15' 에 DIFFICULT · EXPERT · CHALLENGE 가 함께 실립니다.
*/
const md = (key: string, code: string, label: string, difficulty: string): ArcadeSongsMode => ({
  key,
  code,
  label,
  difficulty,
});

const DDR_MODES = [
  md('std/beginner', 'SP', 'SP', 'BEG'),
  md('std/basic', 'SP', 'SP', 'BAS'),
  md('std/difficult', 'SP', 'SP', 'DIF'),
  md('std/expert', 'SP', 'SP', 'EXP'),
  md('std/challenge', 'SP', 'SP', 'CHA'),
  md('dbl/basic', 'DP', 'DP', 'BAS'),
  md('dbl/difficult', 'DP', 'DP', 'DIF'),
  md('dbl/expert', 'DP', 'DP', 'EXP'),
  md('dbl/challenge', 'DP', 'DP', 'CHA'),
];
const DDR_DIFFICULTIES: SourceMode[] = [
  { code: 'BEG', label: 'BEGINNER' },
  { code: 'BAS', label: 'BASIC' },
  { code: 'DIF', label: 'DIFFICULT' },
  { code: 'EXP', label: 'EXPERT' },
  { code: 'CHA', label: 'CHALLENGE' },
];

const DRS_MODES = [
  md('std/easy', 'SOLO', '1인', 'EASY'),
  md('std/normal', 'SOLO', '1인', 'NORMAL'),
  md('dual/easy', 'DUAL', '2인', 'EASY'),
  md('dual/normal', 'DUAL', '2인', 'NORMAL'),
];
const DRS_DIFFICULTIES: SourceMode[] = [
  { code: 'EASY', label: 'EASY' },
  { code: 'NORMAL', label: 'NORMAL' },
];

const GITADORA_PARTS = [
  ['guitar', 'GUITAR'],
  ['bass', 'BASS'],
  ['drum', 'DRUM'],
] as const;
const GITADORA_MODES = GITADORA_PARTS.flatMap(([part, name]) => [
  md(`${part}/basic`, name, name, 'BSC'),
  md(`${part}/advanced`, name, name, 'ADV'),
  md(`${part}/extreme`, name, name, 'EXT'),
  md(`${part}/master`, name, name, 'MAS'),
]);
const GITADORA_DIFFICULTIES: SourceMode[] = [
  { code: 'BSC', label: 'BASIC' },
  { code: 'ADV', label: 'ADVANCED' },
  { code: 'EXT', label: 'EXTREME' },
  { code: 'MAS', label: 'MASTER' },
];

const POPN_MODES = [
  m('std/light', 'E', 'EASY'),
  m('std/normal', 'N', 'NORMAL'),
  m('std/hyper', 'H', 'HYPER'),
  m('std/ex', 'EX', 'EX'),
  m('upper/light', 'UP_E', 'UPPER EASY'),
  m('upper/normal', 'UP_N', 'UPPER NORMAL'),
  m('upper/hyper', 'UP_H', 'UPPER HYPER'),
  m('upper/ex', 'UP_EX', 'UPPER EX'),
];

const NOSTALGIA_MODES = [
  m('std/normal', 'NORMAL', 'Normal'),
  m('std/hard', 'HARD', 'Hard'),
  m('std/expert', 'EXPERT', 'Expert'),
  m('std/real', 'REAL', 'Real'),
];

function arcadeSongsSource(
  game: string,
  machineShortName: string,
  modes: readonly ArcadeSongsMode[],
  extra: { difficulties?: SourceMode[]; options?: ArcadeSongsOptions } = {},
): ChartSource {
  return {
    machineShortName,
    origin: `arcade-songs.zetaraku.dev 의 ${game} 곡 목록 (공식 사이트에서 모은 팬 데이터)`,
    modes: modesOfArcadeSongs(modes),
    ...(extra.difficulties ? { difficulties: extra.difficulties } : {}),
    fetch: () => fetchArcadeSongs(game, modes, extra.options),
  };
}

// ─── BEMANIWiki · beatmania IIDX (2026-11-26) ─────────────────
/*
  IIDX 는 arcade-songs 에 없고, 공식 곡 목록은 로그인한 사람의 DJ DATA 안에만 있습니다.
  BEMANIWiki 2nd 의 현행 작품 페이지 아래 旧曲リスト · 新曲リスト 두 표를 읽습니다.
  새 작품이 나오면 IIDX_VERSION_PAGE 만 바꾸면 됩니다. 위키라 두 요청 사이에 쉬고, 한 번
  실행에 두 페이지만 받습니다.
*/
export const IIDX_VERSION_PAGE = 'beatmania IIDX 34 ZINRAI';

function bemaniwikiUrl(page: string): string {
  return `https://bemaniwiki.com/?${encodeURIComponent(page).replace(/%20/g, '+')}`;
}

async function fetchBemaniwikiIidx(): Promise<SourceSong[]> {
  const byTitle = new Map<string, SourceSong>();
  for (const [i, sub] of ['旧曲リスト', '新曲リスト'].entries()) {
    if (i > 0) await new Promise((r) => setTimeout(r, 2000));
    const url = bemaniwikiUrl(`${IIDX_VERSION_PAGE}/${sub}`);
    const res = await fetch(url, { headers: { 'User-Agent': 'arcade-finder/chart-import' } });
    if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`);
    const { songs, rows } = parseBemaniwikiIidx(await res.text());
    if (songs.length === 0) throw new Error(`${url} 에서 곡을 한 곡도 못 읽었습니다 (표 형식 변경?)`);
    console.log(`   BEMANIWiki ${sub}: 곡 줄 ${rows} · 곡 ${songs.length}`);
    // 같은 곡이 두 표에 다 있으면 앞(旧曲)을 둡니다 — 新曲 표는 해금 조건별로 같은 곡이 또 나옵니다.
    for (const s of songs) if (!byTitle.has(s.title)) byTitle.set(s.title, s);
  }
  return [...byTitle.values()];
}

/**
 * 붙일 수 있는 출처 목록.
 *
 * 여기 없는 기종(EZ2AC · 사볼 등)은 출처가 없거나 따로 넣습니다. 어댑터만 더하면 스크립트는
 * 그대로 씁니다 — 같은 `ChartSource` 모양이면 됩니다.
 */
export const SOURCES: Record<string, ChartSource> = {
  maimai: {
    machineShortName: 'maimai',
    origin: 'maimai 공식 전곡 목록 (maimai.sega.jp/data/maimai_songs.json)',
    modes: modesOf(MAIMAI_COLUMNS),
    fetch: () => fetchSegaJson('https://maimai.sega.jp/data/maimai_songs.json', MAIMAI_COLUMNS),
  },
  chunithm: {
    machineShortName: '츄니즘',
    origin: 'CHUNITHM 공식 전곡 목록 (chunithm.sega.jp/storage/json/music.json)',
    modes: modesOf(CHUNITHM_COLUMNS),
    fetch: () =>
      fetchSegaJson('https://chunithm.sega.jp/storage/json/music.json', CHUNITHM_COLUMNS),
  },
  iidx: {
    machineShortName: 'IIDX',
    origin: `BEMANIWiki 2nd 「${IIDX_VERSION_PAGE}」 旧曲リスト · 新曲リスト`,
    modes: [...IIDX_MODES],
    difficulties: [...IIDX_DIFFICULTIES],
    fetch: fetchBemaniwikiIidx,
  },
  jubeat: arcadeSongsSource('jubeat', '유비트', JUBEAT_MODES),
  taiko: arcadeSongsSource('taiko', '태고', TAIKO_MODES),
  ddr: arcadeSongsSource('ddr', 'DDR', DDR_MODES, { difficulties: DDR_DIFFICULTIES }),
  drs: arcadeSongsSource('drs', '댄스러쉬', DRS_MODES, { difficulties: DRS_DIFFICULTIES }),
  gitadora: arcadeSongsSource('gitadora', '기타도라', GITADORA_MODES, {
    difficulties: GITADORA_DIFFICULTIES,
    options: { floorLevel: true },
  }),
  popn: arcadeSongsSource('popn', '팝픈', POPN_MODES),
  nostalgia: arcadeSongsSource('nostalgia', '노스탤지어', NOSTALGIA_MODES),
};
