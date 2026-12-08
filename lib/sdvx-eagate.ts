/**
 * 사운드 볼텍스 ∇ 공식 수록곡 페이지(p.eagate.573.jp/game/sdvx/vii/music/)의 HTML 을 읽는 순수 함수
 * (2026-11-26). 내려받기와 파일 쓰기는 scripts/fetch-sdvx-eagate.ts 가 합니다.
 *
 * ─── 난이도는 색(class)으로 짝짓습니다 ──────────────────────
 * 곡 하나의 레벨 칸은 이렇게 생겼습니다.
 *
 *   <div class="level">
 *     <p class="nov ">3</p> <p class="adv ">9</p> <p class="exh ">13</p>
 *     <p class=" none"></p>           ← 그 곡에 없는 추가 난이도 칸
 *     <p class="mxm ">18.0</p> <p class="ult none"></p>
 *   </div>
 *
 * 숫자 옆에 난이도 글자는 없고, 칸의 class(nov · adv · exh · mxm · inf · grv · hvn · vvd · xcd · nbl · ult)가
 * 곧 색입니다 — 같은 페이지의 music.css 가 class 마다 배경색과 "NOV" 같은 글자를 붙입니다. 그래서
 * 칸의 **순서가 아니라 class 로** 난이도를 정합니다 (네 번째 칸에는 곡마다 INF · GRV · HVN · VVD · XCD ·
 * NBL 중 다른 것이 들어옵니다). 숫자가 든 칸이 모르는 class 면 조용히 버리지 않고 던집니다.
 *
 * 곡명 · 레벨만 저장합니다 (사용자 결정). 아티스트 줄은 읽어서 `artist` 로 돌려주지만 파일에는 쓰지 않고,
 * **제목이 같은 서로 다른 곡을 가를 때만** 씁니다 (scripts/fetch-sdvx-eagate.ts).
 */

import { SDVX_MODES } from './sdvx-screenshots.ts';

const NAMED: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  times: '×', copy: '©', reg: '®', trade: '™', deg: '°', plusmn: '±', micro: 'µ',
  iexcl: '¡', iquest: '¿', cent: '¢', pound: '£', yen: '¥', sect: '§', para: '¶', middot: '·',
  laquo: '«', raquo: '»', divide: '÷', sup1: '¹', sup2: '²', sup3: '³', frac12: '½', frac14: '¼', frac34: '¾',
  hellip: '…', ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', bull: '•',
  hearts: '♥', spades: '♠', clubs: '♣', diams: '♦', infin: '∞', ne: '≠', le: '≤', ge: '≥',
  larr: '←', rarr: '→', uarr: '↑', darr: '↓',
};

/** 알파벳 + 악센트 이름(&auml; &eacute; &Uuml; …) → 합친 글자. 붙이는 부호(결합 문자) 코드 */
const ACCENTS: Record<string, string> = {
  grave: '̀',
  acute: '́',
  circ: '̂',
  tilde: '̃',
  uml: '̈',
  ring: '̊',
  cedil: '̧',
};
const LIGATURES: Record<string, string> = { szlig: 'ß', aelig: 'æ', AElig: 'Æ', oslash: 'ø', Oslash: 'Ø' };

/** HTML 글자 → 평문: &amp; · &#39; · &#65374; · &#x301c; · &times; · &auml; 처럼 흔한 것을 풉니다 */
export function decodeHtml(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&([a-zA-Z])(grave|acute|circ|tilde|uml|ring|cedil);/g, (_, base: string, mark: string) =>
      (base + ACCENTS[mark]).normalize('NFC'),
    )
    .replace(/&([a-zA-Z]+);/g, (m, n: string) => LIGATURES[n] ?? m)
    .replace(/&([a-z][a-z0-9]*);/gi, (m, n: string) => NAMED[n.toLowerCase()] ?? m)
    .replace(/\s+/g, ' ')
    .trim();
}

export interface EagateSong {
  title: string;
  /** 곡명이 같은 다른 곡을 가를 때만 쓴다 — 저장하지 않음 */
  artist: string;
  /** 난이도 칸 이름(NOV · ADV …) → 화면에 보이는 레벨 글자 ('18.0') */
  levels: Record<string, string>;
}

export interface EagatePage {
  songs: EagateSong[];
  /** 페이지 번호 목록의 마지막 번호 (없으면 1) */
  pages: number;
}

export function parseEagateMusicPage(html: string): EagatePage {
  const songs: EagateSong[] = [];
  for (const block of html.split('<div class="music">').slice(1)) {
    const info = /<div class="info">\s*<p>([\s\S]*?)<\/p>\s*<p>([\s\S]*?)<\/p>/.exec(block);
    const levelBox = /<div class="level">([\s\S]*?)<\/div>/.exec(block);
    if (!info || !levelBox) throw new Error('곡 칸의 모양이 다릅니다 (형식 변경?)');
    const title = decodeHtml(info[1]!.replace(/<[^>]+>/g, ''));
    if (!title) throw new Error('곡명이 비어 있습니다 (형식 변경?)');
    // 풀지 못한 HTML 글자가 남으면 곡명이 깨진 채 DB 에 들어가므로 멈춘다 (decodeHtml 의 표에 더해 주세요)
    const leftover = /&[a-zA-Z][a-zA-Z0-9]*;/.exec(title);
    if (leftover) throw new Error(`풀지 못한 HTML 글자 '${leftover[0]}': ${title}`);

    const levels: Record<string, string> = {};
    for (const m of levelBox[1]!.matchAll(/<p class="([^"]*)">([^<]*)<\/p>/g)) {
      const classes = m[1]!.trim().split(/\s+/).filter(Boolean);
      const text = m[2]!.trim();
      if (text === '' || classes.includes('none')) continue;
      const code = classes.map((c) => c.toUpperCase()).find((c) => c in SDVX_MODES);
      if (!code) throw new Error(`모르는 난이도 색 '${classes.join(' ')}' (${title}) — SDVX_MODES 에 더해 주세요`);
      if (code in levels) throw new Error(`같은 난이도가 두 번 나옵니다: ${title} ${code}`);
      levels[code] = text;
    }
    if (Object.keys(levels).length === 0) throw new Error(`레벨을 하나도 못 읽었습니다: ${title}`);
    songs.push({ title, artist: decodeHtml(info[2]!.replace(/<[^>]+>/g, '')), levels });
  }
  const pageNumbers = [...html.matchAll(/<ul id="pager">([\s\S]*?)<\/ul>/g)]
    .flatMap((m) => [...m[1]!.matchAll(/<li class="[^"]*">(\d+)<\/li>/g)].map((x) => Number(x[1])));
  return { songs, pages: pageNumbers.length ? Math.max(...pageNumbers) : 1 };
}
