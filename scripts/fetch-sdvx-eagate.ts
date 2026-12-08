/**
 * 사운드 볼텍스 ∇ 공식 수록곡 페이지에서 한 장르의 곡명 · 난이도별 레벨을 읽어 데이터 파일로 씁니다.
 *
 *   node scripts/fetch-sdvx-eagate.ts 3                       장르 3(ボーカロイド) 전체 쪽을 읽어 파일로
 *   node scripts/fetch-sdvx-eagate.ts 3 --out <파일>           파일 이름을 직접
 *
 * 장르 번호: 1 POPS&アニメ · 2 東方アレンジ · 3 ボーカロイド · 4 BEMANI · 5 ひなビタ♪/バンめし♪ ·
 *           6 FLOOR · 7 SDVXオリジナル · 8 その他
 *
 * 쓴 파일은 scripts/import-sdvx-screenshots.ts 가 그대로 DB 에 넣습니다 (이름은 캡처에서 시작했지만
 * 데이터 모양이 같은 어떤 파일이든 읽습니다). 읽는 규칙(난이도는 칸의 색 class 로)은
 * lib/sdvx-eagate.ts 머리말에 있습니다. 아티스트는 읽지 않습니다.
 *
 * 공식 사이트이므로 쪽마다 2초씩 쉬고, 형식이 바뀌면 조용히 비우지 않고 던집니다.
 */

import fs from 'node:fs';
import path from 'node:path';
import { parseEagateMusicPage, type EagateSong } from '../lib/sdvx-eagate.ts';

const args = process.argv.slice(2);
const category = args.find((a) => /^\d+$/.test(a));
if (!category) {
  console.error('장르 번호가 필요합니다. 예: node scripts/fetch-sdvx-eagate.ts 3');
  process.exit(1);
}
/*
  --suffix-artist <곡명>  (여러 번 가능) 그 곡명의 곡에 아티스트를 이름 뒤에 붙입니다 — '곡명 (아티스트)'.
  **다른 장르에 이름만 같은 다른 곡이 이미 들어 있을 때** 씁니다 (songs 는 기종 + 제목이 하나뿐). 예:
  FLOOR 의 「Prayer」(ぺのれり)는 BEMANI 의 「Prayer」(溝口ゆうま)와 다른 곡이라
  `--suffix-artist "Prayer"`. 어느 곡명을 붙일지는 가져오기 미리보기의 "레벨이 달라 건드리지 않음" 경고로 압니다.
*/
const suffixTitles = new Set<string>();
args.forEach((a, i) => {
  if (a === '--suffix-artist' && args[i + 1]) suffixTitles.add(args[i + 1]!);
});
const outIdx = args.indexOf('--out');
const today = new Date().toISOString().slice(0, 10);
const out =
  outIdx >= 0 && args[outIdx + 1]
    ? args[outIdx + 1]!
    : path.join(process.cwd(), `scripts/data/sdvx-eagate-cat${category}-${today}.json`);

const url = (page: number) =>
  `https://p.eagate.573.jp/game/sdvx/vii/music/index.html?search_category=${category}&search_name=&search_level=&page=${page}`;

/*
  쪽 수는 페이지 번호 표시로 알 수 없습니다 — 번호는 지금 쪽 둘레 몇 개만 보여 줘서(1 2 3 …) 3쪽까지만 있는 것처럼
  읽힙니다 (2026-11-26 BEMANI 장르는 5쪽 이상). 그래서 한 쪽에 가득 찬 100곡이 나오는 동안 다음 쪽을 읽고,
  100곡 미만이 나온 쪽에서 멈춥니다.
*/
const PAGE_SIZE = 100;
const MAX_PAGES = 60;
const songs: EagateSong[] = [];
for (let page = 1; ; page++) {
  if (page > MAX_PAGES) throw new Error(`${MAX_PAGES}쪽을 넘었습니다 — 끝나지 않는 것 같아 멈춥니다`);
  if (page > 1) await new Promise((r) => setTimeout(r, 2000));
  const res = await fetch(url(page), { headers: { 'User-Agent': 'arcade-finder/chart-import' } });
  if (!res.ok) throw new Error(`${url(page)} → HTTP ${res.status}`);
  const parsed = parseEagateMusicPage(await res.text());
  console.log(`   ${page}쪽: 곡 ${parsed.songs.length}`);
  songs.push(...parsed.songs);
  if (parsed.songs.length < PAGE_SIZE) break;
}
if (songs.length === 0) throw new Error('곡을 한 곡도 못 읽었습니다 (형식 변경?)');

/*
  제목이 같은 곡. 레벨까지 같으면 같은 곡이 두 번 나온 것이라 하나만 둡니다. 레벨이 다르면 서로 다른 곡이라
  (songs 는 기종 + 제목이 하나뿐이라) 아티스트를 이름 뒤에 붙여서 가릅니다 — '제목 (아티스트)'. 이때만
  아티스트를 씁니다. 2026-11-26 BEMANI 의 「カジノファイヤーことみちゃん」(원곡 · 커버)이 그랬습니다.
*/
const groups = new Map<string, EagateSong[]>();
for (const s of songs) groups.set(s.title, [...(groups.get(s.title) ?? []), s]);
const kept: EagateSong[] = [];
for (const s of songs) {
  const same = groups.get(s.title)!;
  if (same.length === 1) {
    if (suffixTitles.has(s.title)) {
      const titled = `${s.title} (${s.artist})`;
      console.log(`   다른 장르의 같은 이름 곡과 가르려고 아티스트를 붙임: ${titled}`);
      kept.push({ ...s, title: titled });
    } else {
      kept.push(s);
    }
    continue;
  }
  const sameLevels = same.every((x) => JSON.stringify(x.levels) === JSON.stringify(same[0]!.levels));
  if (sameLevels) {
    if (same[0] === s) kept.push(s);
    else console.log(`   같은 곡이 두 번 나옴(레벨도 같음) — 하나만 둠: ${s.title}`);
    continue;
  }
  const titled = `${s.title} (${s.artist})`;
  console.log(`   제목이 같은 다른 곡 — 아티스트로 가름: ${titled}`);
  kept.push({ ...s, title: titled });
}
const titles = kept.map((s) => s.title);
const stillDup = titles.filter((t, i) => titles.indexOf(t) !== i);
if (stillDup.length) throw new Error(`아티스트까지 같은데 레벨이 다른 곡: ${stillDup.join(' · ')}`);
songs.length = 0;
songs.push(...kept);

const doc = {
  _comment:
    '사운드 볼텍스 ∇ 공식 수록곡 페이지에서 읽은 곡명 · 난이도별 레벨. 난이도는 칸의 색(class)으로 짝지었고 레벨은 화면에 보이는 값 그대로(소수 포함)다. 아티스트는 읽지 않았다. DB 에는 scripts/import-sdvx-screenshots.ts 가 소수를 내려서 넣는다.',
  source: `https://p.eagate.573.jp/game/sdvx/vii/music/index.html?search_category=${category}`,
  capturedAt: today,
  songs: songs.map((s, i) => ({ n: i + 1, title: s.title, levels: s.levels })),
};
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(doc, null, 1) + '\n');
console.log(`곡 ${songs.length} → ${out}`);
