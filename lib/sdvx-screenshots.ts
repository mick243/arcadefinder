/**
 * 사운드 볼텍스 곡 · 채보를 게임 화면 캡처에서 읽은 값(scripts/data/sdvx-screenshots-*.json)으로
 * 채울 때의 **순수한 부분** — 레벨 내림 · 제목 대조 · 기존 채보와 맞추는 계획 (2026-11-26).
 * DB 를 건드리는 쪽은 scripts/import-sdvx-screenshots.ts 입니다.
 *
 * ─── 소수 레벨 (2026-11-27 사용자 결정) ──────────────────────────
 * 공식의 MXM 18.2 같은 소수는 의도된 값일 수 있어 버리지 않습니다. level(서열표 칸의 열쇠)은 내려서(18)
 * 칸 나누기를 그대로 두고, 이름(level_label)에 소수를 그대로('18.2') 둡니다. 소수로 칸을 나눌지는 나중에 정합니다.
 * 공식이 같은 층 안에서 소수만 고치면(18.2 → 18.3) 새 줄을 만들지 않고 이름만 바꿉니다(relabel) —
 * 채보의 열쇠가 (곡, 모드, 이름)이라 새 줄을 만들면 투표가 붙은 옛 줄이 버려지기 때문입니다.
 */

/** 화면의 난이도 칸 이름 → 우리 모드 (machine_modes) */
export const SDVX_MODES: Record<string, string> = {
  NOV: 'NOVICE',
  ADV: 'ADVANCED',
  EXH: 'EXHAUST',
  MXM: 'MAXIMUM',
  INF: 'INFINITE',
  GRV: 'GRAVITY',
  HVN: 'HEAVENLY',
  VVD: 'VIVID',
  XCD: 'EXCEED',
  NBL: 'NABLA',
  ULT: 'ULTIMATE',
};

/**
 * 제목을 느슨하게 맞추는 열쇠 — 공백 · 부호 · 전각/반각 · 물결 표기 차이를 무시합니다.
 * 공식 목록이 곡명 끝에 붙이는 "(EXIT TUNES)" 도 뗍니다 — 옛 데이터에는 이 표기가 없어서 같은 곡이
 * 두 줄로 갈라졌습니다 (2026-11-26 보컬로이드 22곡).
 */
export function looseTitle(s: string): string {
  return s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/(exit tunes)/g, '')
    .replace(/[〜～~]/g, '')
    .replace(/[\s　"'`´’“”!?！？.,，。、・:：;；\-–—−_()（）[\]「」『』《》<>#＃☆★♪&＆]/g, '');
}

/**
 * '18.2' → { level: 18, label: '18.2' }. 읽을 수 없으면 null.
 * level(서열표 칸의 열쇠)은 내리고 이름(level_label)에는 소수를 그대로 둡니다. '18.0' 은 '18'.
 */
export function floorLevel(raw: string): { level: number; label: string } | null {
  if (!/^\d{1,2}(\.\d)?$/.test(raw.trim())) return null;
  const x = Number(raw);
  const n = Math.floor(x);
  if (n < 1) return null;
  return { level: n, label: Number.isInteger(x) ? String(x) : x.toFixed(1) };
}

/** 이름('18.4' · '17')의 정수 부분 — 서열표 칸 */
export function levelOfLabel(label: string): number {
  return Math.floor(Number(label));
}

export interface ScreenshotSong {
  title: string;
  /** 난이도 칸 이름(NOV · ADV …) → 화면에 보인 레벨 글자 */
  levels: Record<string, string>;
}

export interface ExistingChart {
  id: number;
  /** null = 난이도 미표기(옛 데이터의 '레벨 17') */
  mode: string | null;
  levelLabel: string;
  voteCount: number;
}

export type ChartOp =
  /** 이미 있고 레벨도 같다 */
  | { kind: 'keep'; mode: string }
  /** 난이도 미표기 줄이 이 채보였다 — 그 줄에 모드를 붙인다 (새 줄을 만들지 않음) */
  | { kind: 'adopt'; chartId: number; mode: string; label: string; level: number }
  | { kind: 'create'; mode: string; label: string; level: number }
  /**
   * 같은 모드에 다른 레벨의 줄이 이미 있고, 투표가 없고, 그 레벨이 옛 데이터의 17 · 18 이다 — 낡은 레벨이므로 그 줄의
   * 레벨을 고친다.
   * (투표 외에 평가 · 클리어 · 특수 표시가 붙었는지는 DB 를 보는 쪽이 한 번 더 확인합니다.)
   */
  | { kind: 'relevel'; chartId: number; mode: string; label: string; level: number; have: string }
  /** 같은 모드에 다른 레벨의 줄이 이미 있고 투표가 붙었다 — 건드리지 않고 알린다 */
  | { kind: 'conflict'; mode: string; chartId: number; have: string; want: string }
  /** 같은 모드 · 같은 층인데 소수 이름만 다르다 ('18' → '18.4') — 이름만 바꾼다 */
  | { kind: 'relabel'; chartId: number; mode: string; label: string; have: string }
  /** 미표기 줄 하나에 이 층의 채보 후보가 둘 이상 — 어느 쪽인지 알 수 없어 새로 만들고 미표기 줄은 둔다 */
  | { kind: 'ambiguous'; label: string; modes: string[] };

/**
 * 한 곡의 채보를 기존 DB 줄과 맞춘다. existing 이 null 이면 새 곡입니다 (전부 create).
 *
 * 맞추는 순서: ① 같은 (모드, 이름)이 있으면 keep ② 같은 모드에 다른 이름이면 투표가 없을 때 relevel,
 * 있으면 conflict ③ 아직 짝이 없는 채보가 층마다 하나뿐이고 미표기 줄이 있으면 adopt ④ 나머지는 create.
 */
export function planCharts(song: ScreenshotSong, existing: ExistingChart[] | null): ChartOp[] {
  const have = existing ?? [];
  const targets = Object.entries(song.levels).flatMap(([cell, raw]) => {
    const mode = SDVX_MODES[cell];
    if (!mode) throw new Error(`모르는 난이도 칸 '${cell}' (${song.title})`);
    const fl = floorLevel(raw);
    return fl ? [{ mode: cell, ...fl }] : [];
  });
  // 모드 코드는 화면의 약어(NOV · ADV …)를 그대로 씁니다 — 이미 있는 machine_modes 와 같은 코드입니다.

  const ops: ChartOp[] = [];
  const open: typeof targets = [];
  for (const t of targets) {
    const same = have.find((h) => h.mode === t.mode && h.levelLabel === t.label);
    if (same) { ops.push({ kind: 'keep', mode: t.mode }); continue; }
    // 같은 층(정수 부분)이면 같은 채보의 소수만 다른 것 — 줄은 그대로 두고 이름만 바꾼다 (투표가 붙어 있어도 안전)
    const sameFloor = have.find((h) => h.mode === t.mode && levelOfLabel(h.levelLabel) === t.level);
    if (sameFloor) { ops.push({ kind: 'relabel', chartId: sameFloor.id, mode: t.mode, label: t.label, have: sameFloor.levelLabel }); continue; }
    const sameMode = have.find((h) => h.mode === t.mode);
    if (sameMode) {
      // 낡은 값은 첫 출처(레벨 17 · 18 칸만 있던 옛 데이터)의 것뿐입니다. 그 밖의 레벨이 다르면 낡은 값이 아니라
      // **이름만 같은 다른 곡**일 수 있어(예: FLOOR 의 「Prayer」와 BEMANI 의 「Prayer」) 고치지 않고 알립니다.
      const staleLevel = sameMode.levelLabel === '17' || sameMode.levelLabel === '18';
      ops.push(
        sameMode.voteCount === 0 && staleLevel
          ? { kind: 'relevel', chartId: sameMode.id, mode: t.mode, label: t.label, level: t.level, have: sameMode.levelLabel }
          : { kind: 'conflict', mode: t.mode, chartId: sameMode.id, have: sameMode.levelLabel, want: t.label },
      );
      continue;
    }
    open.push(t);
  }

  const unmarked = have.filter((h) => h.mode === null);
  const floors = [...new Set(open.map((t) => t.level))];
  for (const floor of floors) {
    const group = open.filter((t) => t.level === floor);
    const label = String(floor);
    const spare = unmarked.filter((h) => levelOfLabel(h.levelLabel) === floor);
    if (spare.length > 0 && group.length === 1) {
      ops.push({ kind: 'adopt', chartId: spare[0]!.id, mode: group[0]!.mode, label: group[0]!.label, level: group[0]!.level });
    } else {
      if (spare.length > 0) ops.push({ kind: 'ambiguous', label, modes: group.map((g) => g.mode) });
      for (const t of group) ops.push({ kind: 'create', mode: t.mode, label: t.label, level: t.level });
    }
  }
  return ops;
}
