import { describe, expect, it } from 'vitest';
import {
  cellText,
  IIDX_COLUMNS,
  IIDX_DIFFICULTIES,
  IIDX_MODES,
  modesOfArcadeSongs,
  parseArcadeSongs,
  parseBemaniwikiIidx,
  parseIidxLevel,
  parseSheetLevel,
  type ArcadeSongsMode,
} from '@/lib/chart-source-parsers';
import { parseLevelNotation, SOURCES } from '@/lib/chart-sources';

/**
 * 채보 출처 파서 (2026-11-26) — arcade-songs JSON 과 BEMANIWiki IIDX 표.
 * 네트워크 없이, 실제 원문에서 꼴만 옮겨 온 작은 표본으로 봅니다.
 */

describe('parseSheetLevel — 게임별 레벨 앞 표시', () => {
  it('태고의 ★ 는 떼고 숫자로', () => {
    expect(parseSheetLevel('★10')).toEqual({ level: 10, label: '10' });
  });
  it('노스탤지어 Real 의 ◆ 는 이름에 남기고 정렬값만 숫자로', () => {
    expect(parseSheetLevel('◆2')).toEqual({ level: 2, label: '◆2' });
  });
  it('소수 · 플러스 · 정수는 parseLevelNotation 그대로', () => {
    expect(parseSheetLevel('7.20')).toEqual({ level: 7.2, label: '7.20' });
    expect(parseSheetLevel('13+')).toEqual({ level: 13.5, label: '13+' });
    expect(parseSheetLevel('18')).toEqual({ level: 18, label: '18' });
  });
  it('못 읽으면 null', () => {
    expect(parseSheetLevel('?')).toBeNull();
    expect(parseSheetLevel(null)).toBeNull();
    expect(parseSheetLevel('★')).toBeNull();
  });
  it('parseLevelNotation 은 chart-sources 에서도 그대로 불러올 수 있다', () => {
    expect(parseLevelNotation('12')).toEqual({ level: 12, label: '12' });
  });
});

describe('parseArcadeSongs', () => {
  const modes: ArcadeSongsMode[] = [
    { key: 'std/oni', code: 'ONI', label: 'おに' },
    { key: 'ura/ura_oni', code: 'URA', label: 'おに(裏)' },
  ];

  it('곡마다 (type, difficulty) 를 모드 코드로 옮긴다 — type 이 없으면 std', () => {
    const { songs, skippedSheets } = parseArcadeSongs(
      {
        songs: [
          {
            title: ' 幽玄ノ乱 ',
            artist: 'zarigani$',
            sheets: [
              { difficulty: 'oni', level: '★10' },
              { type: 'ura', difficulty: 'ura_oni', level: '★10' },
            ],
          },
        ],
      },
      modes,
    );
    expect(skippedSheets).toBe(0);
    expect(songs).toEqual([
      {
        title: '幽玄ノ乱',
        artist: 'zarigani$',
        charts: [
          { mode: 'ONI', levelLabel: '10', level: 10 },
          { mode: 'URA', levelLabel: '10', level: 10 },
        ],
      },
    ]);
  });

  it('레벨을 못 읽은 채보는 건너뛰고 센다 · 채보가 하나도 없는 곡은 뺀다', () => {
    const { songs, skippedSheets } = parseArcadeSongs(
      {
        songs: [
          { title: 'A', artist: '', sheets: [{ type: 'std', difficulty: 'oni', level: '?' }] },
          { title: 'B', artist: null, sheets: [{ type: 'std', difficulty: 'oni', level: '★3' }] },
        ],
      },
      modes,
    );
    expect(skippedSheets).toBe(1);
    expect(songs.map((s) => [s.title, s.artist])).toEqual([['B', null]]);
  });

  it('제목이 같은 다른 곡은 작곡가로 가른다 — 한 번만 나오는 제목은 그대로', () => {
    const sheet = [{ type: 'std', difficulty: 'oni', level: '★5' }];
    const { songs } = parseArcadeSongs(
      {
        songs: [
          { title: 'Phoenix', artist: 'A', sheets: sheet },
          { title: 'Phoenix', artist: 'B', sheets: sheet },
          { title: 'Phoenix', artist: 'B', sheets: sheet },
          { title: 'Solo', artist: 'C', sheets: sheet },
        ],
      },
      modes,
    );
    expect(songs.map((s) => s.title)).toEqual(['Phoenix (A)', 'Phoenix (B)', 'Phoenix (B) #2', 'Solo']);
  });

  it('난이도 축 · 정수 내림 — 기타도라 7.20 은 이름은 그대로, 서열표는 7', () => {
    const gd: ArcadeSongsMode[] = [{ key: 'guitar/extreme', code: 'GUITAR', label: 'GUITAR', difficulty: 'EXT' }];
    const { songs } = parseArcadeSongs(
      { songs: [{ title: 'X', artist: 'Y', sheets: [{ type: 'guitar', difficulty: 'extreme', level: '7.20' }] }] },
      gd,
      { floorLevel: true },
    );
    expect(songs[0].charts).toEqual([{ mode: 'GUITAR', difficulty: 'EXT', levelLabel: '7.20', level: 7 }]);
    expect(modesOfArcadeSongs([...gd, { ...gd[0], key: 'guitar/master', difficulty: 'MAS' }])).toEqual([
      { code: 'GUITAR', label: 'GUITAR' },
    ]);
  });

  it('모르는 난이도는 조용히 버리지 않고 던진다 (새 난이도가 생긴 것)', () => {
    expect(() =>
      parseArcadeSongs({ songs: [{ title: 'A', sheets: [{ type: 'std', difficulty: 'edit', level: '5' }] }] }, modes),
    ).toThrow(/std\/edit/);
  });

  it('형식이 다르거나 곡이 0곡이면 던진다', () => {
    expect(() => parseArcadeSongs({}, modes)).toThrow();
    expect(() => parseArcadeSongs({ songs: [] }, modes)).toThrow();
  });
});

describe('BEMANIWiki IIDX 표', () => {
  const row = (cells: string[]) => `<tr>${cells.map((c) => `<td class="style_td">${c}</td>`).join('')}</tr>`;
  const html = [
    // 버전별 곡 수 표 — 6칸이라 무시
    row(['Ver.', '曲数', 'Ver.', '曲数', 'Ver.', '曲数']),
    // 곡 줄: SP B N H A L · DP N H A L · BPM · 장르 · 곡명 · 작곡가
    row(['-', '4', '8', '-', '-', '4', '7', '-', '-', '155', 'HYPER EUROBEAT', "CAN&#039;T STOP FALLIN&#039;IN LOVE", 'NAOKI']),
    row(['1', '<span>[CN]</span>3', '[CN][BSS]6', '[CN]10', '12', '3', '6', '10', '12', '120-190', 'アニメ', 'Ex-Otogibanashi', 'ryo (supercell)']),
    // 노트 수 표 — 첫 칸이 곡명이라 무시
    row(['BENiZAKURA', '-', '525', '928', '1405', '-', '527', '926', '1384', '-', '2:06', '専用:ヒロサキ', '']),
  ].join('\n');

  it('곡 줄만 읽고, 레벨 칸의 노트 종류 표시를 뗀다', () => {
    const { songs, rows } = parseBemaniwikiIidx(html);
    expect(rows).toBe(2);
    expect(songs[0]).toEqual({
      title: "CAN'T STOP FALLIN'IN LOVE",
      artist: 'NAOKI',
      charts: [
        { mode: 'SP', difficulty: 'N', levelLabel: '4', level: 4 },
        { mode: 'SP', difficulty: 'H', levelLabel: '8', level: 8 },
        { mode: 'DP', difficulty: 'N', levelLabel: '4', level: 4 },
        { mode: 'DP', difficulty: 'H', levelLabel: '7', level: 7 },
      ],
    });
    expect(songs[1].charts.map((c) => `${c.mode}${c.difficulty}${c.level}`)).toEqual([
      'SPB1', 'SPN3', 'SPH6', 'SPA10', 'SPL12', 'DPN3', 'DPH6', 'DPA10', 'DPL12',
    ]);
  });

  it('레벨 칸 해석', () => {
    expect(parseIidxLevel('[CN][BSS]12')).toBe(12);
    expect(parseIidxLevel('[CN?]5')).toBe(5);
    expect(parseIidxLevel('-')).toBeNull();
    expect(parseIidxLevel('13')).toBeNull();
    expect(parseIidxLevel('525')).toBeNull();
  });

  it('칸 글자 — 태그 · 엔티티 · 줄바꿈', () => {
    expect(cellText('<a href="x">A&amp;B</a><br/>C&#9733;')).toBe('A&B C★');
  });

  it('모드는 SP · DP, 난이도는 B~L — 표의 9칸은 SP 5 · DP 4', () => {
    expect(IIDX_MODES.map((m) => m.code)).toEqual(['SP', 'DP']);
    expect(IIDX_DIFFICULTIES.map((d) => d.code)).toEqual(['B', 'N', 'H', 'A', 'L']);
    expect(IIDX_COLUMNS.map((c) => c.mode + c.difficulty)).toEqual(['SPB', 'SPN', 'SPH', 'SPA', 'SPL', 'DPN', 'DPH', 'DPA', 'DPL']);
  });
});

describe('SOURCES 등록', () => {
  it('IIDX 와 arcade-songs 일곱 게임이 붙어 있고, 사볼은 일부러 없다', () => {
    expect(Object.keys(SOURCES).sort()).toEqual(
      ['chunithm', 'ddr', 'drs', 'gitadora', 'iidx', 'jubeat', 'maimai', 'nostalgia', 'popn', 'taiko'].sort(),
    );
  });

  it('출처마다 모드 · 난이도 코드가 겹치지 않는다 (machine_modes · machine_difficulties 열쇠)', () => {
    for (const src of Object.values(SOURCES)) {
      for (const list of [src.modes, src.difficulties ?? []]) {
        const codes = list.map((m) => m.code);
        expect(new Set(codes).size).toBe(codes.length);
      }
    }
  });

  it('모드가 플레이 방식인 게임은 난이도 목록을 함께 낸다', () => {
    for (const key of ['iidx', 'ddr', 'drs', 'gitadora']) expect(SOURCES[key].difficulties?.length).toBeGreaterThan(0);
    expect(SOURCES.ddr.modes.map((m) => m.code)).toEqual(['SP', 'DP']);
    expect(SOURCES.gitadora.modes.map((m) => m.code)).toEqual(['GUITAR', 'BASS', 'DRUM']);
  });
});
