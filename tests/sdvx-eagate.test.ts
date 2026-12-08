import { describe, expect, it } from 'vitest';
import { decodeHtml, parseEagateMusicPage } from '@/lib/sdvx-eagate';

/** 사볼 공식 수록곡 페이지 읽기 (2026-11-26) — 난이도는 칸의 색(class)으로 짝짓는다 */

const song = (title: string, level: string, artist = 'artist') => `
<div class="music">
  <div class="cat">
    <div class="inner">
      <div class="info"><p>${title}</p><p>${artist}</p></div>
      <div class="level">${level}</div>
    </div>
  </div>
</div>`;

const page = (body: string, pager = '<li class="active">1</li><li class="">2</li><li class="">3</li>') =>
  `<div id="music-result">${body}</div><ul id="pager">${pager}<li class="next"></li></ul>`;

describe('decodeHtml', () => {
  it('이름 · 숫자 · 16진 글자를 푼다', () => {
    expect(decodeHtml('What&#39;s up? Pop!')).toBe("What's up? Pop!");
    expect(decodeHtml('ひとしずく&times;やま△')).toBe('ひとしずく×やま△');
    expect(decodeHtml('A &amp; B&nbsp;C')).toBe('A & B C');
    expect(decodeHtml('エンタンメ&#65374;ン')).toBe('エンタンメ～ン');
    expect(decodeHtml('&#x301c;')).toBe('〜');
    // 유럽 글자의 이름 표기 — 공식 곡명에 실제로 나온다 (Lichtsäule · Bolérrot · Übertreffen · Chloé)
    expect(decodeHtml('Lichts&auml;ule')).toBe('Lichtsäule');
    expect(decodeHtml('Bol&eacute;rrot')).toBe('Bolérrot');
    expect(decodeHtml('&Uuml;bertreffen')).toBe('Übertreffen');
    expect(decodeHtml('Chlo&eacute;')).toBe('Chloé');
    expect(decodeHtml('Stra&szlig;e')).toBe('Straße');
    // FLOOR 의 곡명 (¡¡Fanta∽cramble!! · S(TAR)²☆pistol · ゜*。Chantilly Fille。*°)
    expect(decodeHtml('&iexcl;&iexcl;Fanta')).toBe('¡¡Fanta');
    expect(decodeHtml('S(TAR)&sup2;')).toBe('S(TAR)²');
    expect(decodeHtml('Fille。*&deg;')).toBe('Fille。*°');
  });
});

describe('parseEagateMusicPage', () => {
  const normal = `
    <p class="nov ">3</p><p class="adv ">9</p><p class="exh ">13</p>
    <p class=" none"></p><p class="mxm ">18.0</p><p class="ult none"></p>`;

  it('칸의 class 로 난이도를 정하고, 비어 있는 칸은 버린다', () => {
    const { songs } = parseEagateMusicPage(page(song('ダイダイ', normal)));
    expect(songs).toEqual([
      { title: 'ダイダイ', artist: 'artist', levels: { NOV: '3', ADV: '9', EXH: '13', MXM: '18.0' } },
    ]);
  });

  it('아티스트 줄도 돌려준다 (같은 제목의 다른 곡을 가를 때만 쓴다)', () => {
    const { songs } = parseEagateMusicPage(page(song('T', normal, 'covered&nbsp;by&nbsp;A &amp; B')));
    expect(songs[0]!.artist).toBe('covered by A & B');
  });

  it('네 번째 칸의 추가 난이도는 칸 순서가 아니라 class(색)로 알아본다', () => {
    const lv = `
      <p class="nov ">6</p><p class="adv ">13</p><p class="exh ">16</p>
      <p class="xcd ">19.1</p><p class="mxm none"></p><p class="ult none"></p>`;
    const { songs } = parseEagateMusicPage(page(song('X', lv)));
    expect(songs[0]!.levels).toEqual({ NOV: '6', ADV: '13', EXH: '16', XCD: '19.1' });
    const nbl = '<p class="nov ">2</p><p class="adv ">7</p><p class="exh ">13</p><p class="nbl ">17</p><p class="mxm none"></p>';
    expect(parseEagateMusicPage(page(song('Y', nbl))).songs[0]!.levels.NBL).toBe('17');
  });

  it('곡명의 HTML 글자를 풀어서 돌려준다', () => {
    const { songs } = parseEagateMusicPage(page(song('Vampire&#39;s Territory', normal)));
    expect(songs[0]!.title).toBe("Vampire's Territory");
  });

  it('페이지 번호 목록에서 쪽 수를 읽는다 (없으면 1)', () => {
    expect(parseEagateMusicPage(page(song('A', normal))).pages).toBe(3);
    expect(parseEagateMusicPage('<div id="music-result"></div>').pages).toBe(1);
  });

  it('모르는 난이도 색에 숫자가 있으면 던진다 (조용히 버리지 않는다)', () => {
    const bad = '<p class="nov ">1</p><p class="adv ">2</p><p class="exh ">3</p><p class="zzz ">9</p>';
    expect(() => parseEagateMusicPage(page(song('Q', bad)))).toThrow(/zzz/);
  });

  it('풀지 못한 HTML 글자가 곡명에 남으면 던진다 (깨진 곡명을 넣지 않는다)', () => {
    expect(() => parseEagateMusicPage(page(song('Foo&zzzz;bar', normal)))).toThrow(/zzzz/);
  });

  it('형식이 다르면 던진다', () => {
    expect(() => parseEagateMusicPage('<div class="music"><p>x</p></div>')).toThrow();
    expect(() => parseEagateMusicPage(page(song('E', '<p class="nov none"></p>')))).toThrow(/하나도/);
  });
});
