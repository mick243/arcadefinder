/**
 * 게임 화면에서 읽은 사운드 볼텍스 곡 · 채보 레벨을 songs / charts 에 넣습니다 (2026-11-26).
 *
 *   node scripts/import-sdvx-screenshots.ts                  미리보기 (DB 안 건드림)
 *   node scripts/import-sdvx-screenshots.ts --write          반영
 *   node scripts/import-sdvx-screenshots.ts <파일> [--write]  다른 데이터 파일
 *
 * 데이터는 scripts/data/sdvx-screenshots-2026-11-26.json 입니다. 소수 레벨은 level 은 내려서(18) 칸을 그대로 두고
 * 이름(level_label)에 소수를 그대로('18.2') 넣습니다 — 이유와 맞추는 규칙은 lib/sdvx-screenshots.ts 머리말에 있습니다.
 * 예전에 내려서 넣은 줄('18')은 다시 돌리면 이름만 소수로 바뀝니다(relabel).
 *
 * ─── 몇 번을 돌려도 같은 결과다 ───────────────────────────────
 * 이미 있는 채보는 건드리지 않습니다(keep). 투표가 붙은 줄은 어떤 경우에도 레벨을 바꾸지 않고,
 * 다른 레벨이 보이면 conflict 로 세어서 알리기만 합니다. 아티스트는 넣지 않습니다
 * (화면의 곡명 줄과 레벨 줄만 읽은 것).
 *
 * ⚠ 서열표에는 바로 뜹니다 — 사볼은 tier_settings 가 있어서, 새 레벨(1~19)이 레벨 선택에 늘어납니다.
 */

import fs from 'node:fs';
import path from 'node:path';
import { planCharts, looseTitle, SDVX_MODES, type ChartOp, type ExistingChart, type ScreenshotSong } from '../lib/sdvx-screenshots.ts';
import { BULK_TX_OPTIONS, getPrismaClient } from '../lib/prisma.ts';
import { describeTarget, loadScriptEnv } from '../lib/script-env.ts';

loadScriptEnv();

const args = process.argv.slice(2);
const write = args.includes('--write');
const file =
  args.find((a) => !a.startsWith('--')) ?? path.join(process.cwd(), 'scripts/data/sdvx-screenshots-2026-11-26.json');

const doc = JSON.parse(fs.readFileSync(file, 'utf8')) as { songs: (ScreenshotSong & { n: number })[] };
console.log(`대상 DB: ${describeTarget()}`);
console.log(`데이터: ${path.basename(file)} — 곡 ${doc.songs.length}`);
if (!write) console.log('※ 미리보기입니다 — DB 를 건드리지 않습니다 (--write 로 반영)');

const prisma = await getPrismaClient();
const machine = await prisma.machines.findFirst({ where: { short_name: '사볼' }, select: { id: true } });
if (!machine) throw new Error("machines 에 short_name='사볼' 이 없습니다");
const machineId = machine.id;

// 기존 곡 — 제목을 느슨하게 맞춘 열쇠로 찾는다
const existingSongs = await prisma.songs.findMany({
  where: { machine_id: machineId },
  select: { id: true, title: true, charts: { select: { id: true, mode: true, level_label: true, vote_count: true } } },
});
const byLoose = new Map<string, typeof existingSongs>();
for (const s of existingSongs) {
  const k = looseTitle(s.title);
  byLoose.set(k, [...(byLoose.get(k) ?? []), s]);
}

/** 채보에 붙은 기록 수 — 투표 · 평가 · 클리어 · 특수 표시 (하나라도 있으면 레벨을 고치지 않는다) */
async function referencesOf(chartId: number): Promise<number> {
  const [votes, comments, clears, specials] = await Promise.all([
    prisma.difficulty_votes.count({ where: { chart_id: chartId } }),
    prisma.chart_comments.count({ where: { chart_id: chartId } }),
    prisma.clear_records.count({ where: { chart_id: chartId } }),
    prisma.special_marks.count({ where: { chart_id: chartId } }),
  ]);
  return votes + comments + clears + specials;
}

const tally: Record<string, number> = { songsNew: 0, songsExisting: 0, songsAmbiguous: 0 };
const bump = (k: string, n = 1) => (tally[k] = (tally[k] ?? 0) + n);
const plans: { song: (typeof doc.songs)[number]; songId: number | null; title: string; ops: ChartOp[] }[] = [];

for (const song of doc.songs) {
  const hits = byLoose.get(looseTitle(song.title)) ?? [];
  if (hits.length > 1) {
    bump('songsAmbiguous');
    console.log(`   ⚠ 제목이 같은 곡이 DB 에 ${hits.length}개 — 건너뜀: ${song.title}`);
    continue;
  }
  const hit = hits[0] ?? null;
  const existing: ExistingChart[] | null = hit
    ? hit.charts.map((c) => ({ id: c.id, mode: c.mode, levelLabel: c.level_label, voteCount: c.vote_count }))
    : null;
  bump(hit ? 'songsExisting' : 'songsNew');
  const ops: ChartOp[] = [];
  for (const op of planCharts(song, existing)) {
    // 투표가 없는 줄의 낡은 레벨은 고치되, 평가 · 클리어 · 특수 표시가 붙었으면 건드리지 않고 알리기만 한다
    if (op.kind === 'relevel' && (await referencesOf(op.chartId)) > 0) {
      ops.push({ kind: 'conflict', mode: op.mode, chartId: op.chartId, have: op.have, want: op.label });
    } else {
      ops.push(op);
    }
  }
  for (const op of ops) bump(`chart:${op.kind}`);
  plans.push({ song, songId: hit?.id ?? null, title: hit?.title ?? song.title, ops });
}

const order = ['songsNew', 'songsExisting', 'songsAmbiguous', 'chart:create', 'chart:adopt', 'chart:relabel', 'chart:relevel', 'chart:keep', 'chart:conflict', 'chart:ambiguous'];
for (const k of order) if (tally[k] !== undefined) console.log(`   ${k.padEnd(16)} ${tally[k]}`);
for (const p of plans) {
  for (const op of p.ops) {
    if (op.kind === 'relevel') console.log(`   · 낡은 레벨을 고침: ${p.title} ${op.mode} ${op.have} → ${op.label}`);
    if (op.kind === 'conflict') console.log(`   ⚠ 레벨이 달라 건드리지 않음: ${p.title} ${op.mode} 있는 값 ${op.have} · 새 값 ${op.want}`);
    if (op.kind === 'ambiguous') console.log(`   ⚠ 미표기 줄 하나에 후보가 여럿: ${p.title} 레벨 ${op.label} (${op.modes.join('·')}) — 새로 만들고 미표기 줄은 둠`);
  }
}

if (!write) {
  console.log('\n(미리보기 — --write 로 반영)');
  process.exit(0);
}

await prisma.$transaction(async (tx) => {
  // 모드 — **데이터에 실제로 나오는** 코드 중 없는 것만 더한다 (순서는 기존 것 뒤)
  const used = new Set(plans.flatMap((p) => p.ops.flatMap((op) => ('mode' in op ? [op.mode] : []))));
  const have = await tx.machine_modes.findMany({ where: { machine_id: machineId }, select: { code: true, sort_order: true } });
  const haveCodes = new Set(have.map((m) => m.code));
  let next = Math.max(0, ...have.map((m) => m.sort_order)) + 1;
  for (const [code, label] of Object.entries(SDVX_MODES)) {
    if (haveCodes.has(code) || !used.has(code)) continue;
    await tx.machine_modes.create({ data: { machine_id: machineId, code, label, sort_order: next++ } });
    console.log(`   모드 추가: ${code} (${label})`);
  }

  for (const p of plans) {
    const songId =
      p.songId ??
      (await tx.songs.create({ data: { machine_id: machineId, title: p.title, artist: null }, select: { id: true } })).id;
    for (const op of p.ops) {
      if (op.kind === 'create') {
        await tx.charts.create({ data: { song_id: songId, mode: op.mode, level: op.level, level_label: op.label } });
      } else if (op.kind === 'relevel') {
        await tx.charts.update({ where: { id: op.chartId }, data: { level: op.level, level_label: op.label } });
      } else if (op.kind === 'relabel') {
        // 같은 층의 소수만 다름 — level(칸)은 그대로, 이름만 바꾼다. 줄(id)이 그대로라 투표가 따라온다
        await tx.charts.update({ where: { id: op.chartId }, data: { level_label: op.label } });
      } else if (op.kind === 'adopt') {
        // 미표기 줄에 모드를 붙인다 — 줄(id)은 그대로라 거기 붙은 기록이 따라온다
        await tx.charts.update({ where: { id: op.chartId }, data: { mode: op.mode, level: op.level, level_label: op.label } });
      }
    }
  }
}, BULK_TX_OPTIONS);

console.log('\n끝났습니다.');
process.exit(0);
