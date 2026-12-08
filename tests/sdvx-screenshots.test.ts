import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { floorLevel, looseTitle, planCharts, SDVX_MODES, type ExistingChart } from '@/lib/sdvx-screenshots';

/** 게임 화면에서 읽은 사볼 채보 (2026-11-26) — 내림 · 제목 대조 · 기존 채보와 맞추기 */

describe('floorLevel — level 은 내리고 이름은 소수 그대로 (18.2 → level 18, 이름 18.2)', () => {
  it('소수 · 정수', () => {
    expect(floorLevel('18.2')).toEqual({ level: 18, label: '18.2' });
    expect(floorLevel('17.5')).toEqual({ level: 17, label: '17.5' });
    expect(floorLevel('19.9')).toEqual({ level: 19, label: '19.9' });
    expect(floorLevel('3')).toEqual({ level: 3, label: '3' });
    expect(floorLevel('18.0')).toEqual({ level: 18, label: '18' });
  });
  it('읽을 수 없으면 null', () => {
    expect(floorLevel('')).toBeNull();
    expect(floorLevel('?')).toBeNull();
    expect(floorLevel('0')).toBeNull();
    expect(floorLevel('18.25')).toBeNull();
  });
});

describe('looseTitle', () => {
  it('공백 · 부호 · 전각 반각 · 물결 표기 차이를 무시한다', () => {
    expect(looseTitle('Help me, ERINNNNNN!!（2004 ver.）')).toBe(looseTitle('Help me, ERINNNNNN!! (2004 ver.)'));
    expect(looseTitle('稲田姫様に叱られちゃいました＃ ～ Romantic Shortfall')).toBe(
      looseTitle('稲田姫様に叱られちゃいました# 〜 Romantic Shortfall'),
    );
  });
  it('공식 목록의 "(EXIT TUNES)" 표기는 같은 곡으로 본다', () => {
    expect(looseTitle('失敗作少女(EXIT TUNES)')).toBe(looseTitle('失敗作少女'));
    expect(looseTitle('Twilight ∞ nighT(EXIT TUNES)')).toBe(looseTitle('Twilight∞nighT'));
    expect(looseTitle('初音ミクの消失(Hommarju Remix)(EXIT TUNES)')).not.toBe(looseTitle('初音ミクの消失'));
  });

  it('다른 곡은 다르다', () => {
    expect(looseTitle('無意識レクイエム')).not.toBe(looseTitle('無意識レクイエム (cosmobsp rmx)'));
  });
});

describe('planCharts — 기존 채보와 맞추기', () => {
  const song = { title: 'X', levels: { NOV: '3', ADV: '11', EXH: '14', MXM: '17.5' } };

  it('새 곡은 전부 만든다 — level 은 내리고 이름에 소수를 둔다', () => {
    const ops = planCharts(song, null);
    expect(ops).toEqual([
      { kind: 'create', mode: 'NOV', label: '3', level: 3 },
      { kind: 'create', mode: 'ADV', label: '11', level: 11 },
      { kind: 'create', mode: 'EXH', label: '14', level: 14 },
      { kind: 'create', mode: 'MXM', label: '17.5', level: 17 },
    ]);
  });

  it('같은 (모드, 이름)이 이미 있으면 keep', () => {
    const have: ExistingChart[] = [{ id: 9, mode: 'MXM', levelLabel: '17.5', voteCount: 0 }];
    const ops = planCharts(song, have);
    expect(ops.filter((o) => o.kind === 'keep')).toEqual([{ kind: 'keep', mode: 'MXM' }]);
    expect(ops.filter((o) => o.kind === 'create')).toHaveLength(3);
  });

  it('같은 층에 소수만 다르면 줄은 두고 이름만 바꾼다 (relabel) — 투표가 붙어 있어도', () => {
    const have: ExistingChart[] = [{ id: 9, mode: 'MXM', levelLabel: '17', voteCount: 7 }];
    expect(planCharts(song, have)).toContainEqual({ kind: 'relabel', chartId: 9, mode: 'MXM', label: '17.5', have: '17' });
    const moved: ExistingChart[] = [{ id: 9, mode: 'MXM', levelLabel: '17.2', voteCount: 7 }];
    expect(planCharts(song, moved)).toContainEqual({ kind: 'relabel', chartId: 9, mode: 'MXM', label: '17.5', have: '17.2' });
  });

  it('투표가 붙은 줄의 레벨이 다르면 바꾸지 않고 conflict', () => {
    const have: ExistingChart[] = [{ id: 9, mode: 'MXM', levelLabel: '18', voteCount: 7 }];
    const ops = planCharts(song, have);
    expect(ops).toContainEqual({ kind: 'conflict', mode: 'MXM', chartId: 9, have: '18', want: '17.5' });
    expect(ops.some((o) => o.kind === 'create' && o.mode === 'MXM')).toBe(false);
  });

  it('투표가 없는 줄의 레벨이 다르면 옛 데이터의 낡은 값이라 그 줄을 고친다 (relevel)', () => {
    const have: ExistingChart[] = [{ id: 11, mode: 'EXH', levelLabel: '17', voteCount: 0 }];
    const ops = planCharts({ title: 'G', levels: { EXH: '18.3' } }, have);
    expect(ops).toEqual([{ kind: 'relevel', chartId: 11, mode: 'EXH', label: '18.3', level: 18, have: '17' }]);
  });

  it('투표가 없어도 옛 데이터의 17 · 18 이 아닌 레벨이 다르면 다른 곡일 수 있어 건드리지 않는다 (conflict)', () => {
    // FLOOR 의 「Prayer」(EXH 18)와 BEMANI 의 「Prayer」(EXH 15)처럼 이름만 같은 다른 곡
    const have: ExistingChart[] = [{ id: 21, mode: 'EXH', levelLabel: '15', voteCount: 0 }];
    const ops = planCharts({ title: 'Prayer', levels: { EXH: '18.3' } }, have);
    expect(ops).toEqual([{ kind: 'conflict', mode: 'EXH', chartId: 21, have: '15', want: '18.3' }]);
  });

  it('난이도 미표기 17 줄은 17 로 내려가는 채보가 하나뿐일 때 그 줄을 쓴다 (adopt)', () => {
    const only17 = { title: 'Y', levels: { NOV: '5', ADV: '12', EXH: '17' } };
    const have: ExistingChart[] = [{ id: 4, mode: null, levelLabel: '17', voteCount: 0 }];
    const ops = planCharts(only17, have);
    expect(ops).toContainEqual({ kind: 'adopt', chartId: 4, mode: 'EXH', label: '17', level: 17 });
    expect(ops.filter((o) => o.kind === 'create').map((o) => (o as { mode: string }).mode)).toEqual(['NOV', 'ADV']);
  });

  it('미표기 줄이 있는데 17 후보가 둘이면 어느 쪽인지 몰라 새로 만들고 알린다', () => {
    const two17 = { title: 'Z', levels: { EXH: '17', XCD: '17.2' } };
    const have: ExistingChart[] = [{ id: 4, mode: null, levelLabel: '17', voteCount: 0 }];
    const ops = planCharts(two17, have);
    expect(ops).toContainEqual({ kind: 'ambiguous', label: '17', modes: ['EXH', 'XCD'] });
    expect(ops.filter((o) => o.kind === 'create')).toHaveLength(2);
    expect(ops.some((o) => o.kind === 'adopt')).toBe(false);
  });

  it('모르는 난이도 칸은 던진다', () => {
    expect(() => planCharts({ title: 'Q', levels: { ZZZ: '5' } }, null)).toThrow(/ZZZ/);
  });
});

