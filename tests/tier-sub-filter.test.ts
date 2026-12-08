import { describe, expect, it } from 'vitest';
import { parseTierQuery, sameSelection, tierQuery } from '@/lib/tier-url';
import { subLabelText } from '@/lib/tier-types';

/** 소수 필터 (사볼 17~20 레벨) — 주소 · 이름 표기 */

describe('subLabelText — 이름을 소수 한 자리로', () => {
  it('정수 이름은 .0 을 붙이고 소수는 그대로', () => {
    expect(subLabelText('18')).toBe('18.0');
    expect(subLabelText('18.4')).toBe('18.4');
    expect(subLabelText('17')).toBe('17.0');
  });
});

describe('주소의 sub', () => {
  it('?sub=18.4 를 읽고 다시 쓰면 같은 주소', () => {
    const s = parseTierQuery('machineId=3&level=18&sub=18.4');
    expect(s.sel.sub).toBe('18.4');
    expect(tierQuery(s)).toBe('machineId=3&level=18&sub=18.4');
  });

  it('sub 가 없으면 키를 두지 않고 주소에도 적지 않는다', () => {
    const s = parseTierQuery('machineId=3&level=18');
    expect('sub' in s.sel).toBe(false);
    expect(tierQuery(s)).toBe('machineId=3&level=18');
  });

  it('이상한 sub 는 버린다', () => {
    for (const bad of ['abc', '18.45', '-1', '18;DROP', '']) {
      expect(parseTierQuery(`level=18&sub=${encodeURIComponent(bad)}`).sel.sub).toBeUndefined();
    }
  });

  it('sub 가 다르면 다른 표 — 같은 레벨에서 소수만 바꿔도 다시 불러온다', () => {
    const base = { machineId: 3, versionId: null, mode: null, level: 18 };
    expect(sameSelection({ ...base, sub: '18.4' }, { ...base, sub: '18.5' })).toBe(false);
    expect(sameSelection({ ...base, sub: null }, { ...base })).toBe(true);
    expect(sameSelection({ ...base, sub: '18.4' }, { ...base })).toBe(false);
  });
});

import { chartStepLabel, sortSongCharts } from '@/lib/chart-search-types';

describe('곡 검색 결과 · 다른 채보 — 소수 레벨', () => {
  const game = { modes: [{ code: 'NOV', label: 'NOVICE' }, { code: 'MXM', label: 'MAXIMUM' }], difficulties: [] };
  it('소수가 있으면 Lv.18.4, 없으면 정수 그대로, 모르면 Lv.?', () => {
    expect(chartStepLabel({ mode: 'MXM', difficulty: null, level: 18, levelLabel: '18.4' }, game)).toBe('MAXIMUM Lv.18.4');
    expect(chartStepLabel({ mode: 'NOV', difficulty: null, level: 5, levelLabel: '5' }, game)).toBe('NOVICE Lv.5');
    expect(chartStepLabel({ mode: 'MXM', difficulty: null, level: 18 }, game)).toBe('MAXIMUM Lv.18');
    expect(chartStepLabel({ mode: 'MXM', difficulty: null, level: null }, game)).toBe('MAXIMUM Lv.?');
  });
  it('같은 모드에서 정수가 같으면 소수 순으로 세운다', () => {
    const mk = (id: number, levelLabel: string) => ({ id, mode: 'MXM', difficulty: null, level: 18, levelLabel, versionId: null });
    const sorted = sortSongCharts([mk(3, '18.9'), mk(1, '18'), mk(2, '18.4')], game);
    expect(sorted.map((c) => c.levelLabel)).toEqual(['18', '18.4', '18.9']);
  });
});
