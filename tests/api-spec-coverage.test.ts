import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * docs/API-SPEC.md 가 코드의 라우트를 전부 적고 있는가 (2026-11-29 · RESTful 점검 ④).
 *
 * 08-25 에 28개로 쓰인 뒤 라우트가 68개가 되는 동안 21개가 문서에 없었고, 몇 개는 메서드가 틀렸습니다
 * (클리어 · 투표 · 특수 표시가 POST 로 적혀 있었음). 문서만 보고 부르면 405 가 납니다. 경로가 빠지거나
 * 사라진 경로가 남으면 여기서 멈춥니다 — 메서드 · 본문까지는 보지 않습니다(그건 사람이 읽고 고칠 몫).
 */

const root = process.cwd();
const apiDir = path.join(root, 'app', 'api');

function routes(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return routes(p);
    return e.name === 'route.ts' ? ['/api/' + path.relative(apiDir, dir).replaceAll('\\', '/')] : [];
  });
}

const code = new Set(routes(apiDir).map((r) => r.replace(/\/$/, '')));
const spec = fs.readFileSync(path.join(root, 'docs', 'API-SPEC.md'), 'utf8');
/** 문서에 적힌 /api/… 경로 — 파일 이름(notice-guard.ts)과 생략 표기(…)는 뺀다 */
const documented = new Set(
  // 점까지 함께 잡아야 `notice-guard.ts` 가 `/api/posts/notice-guard` 로 잘려 경로처럼 보이지 않는다
  [...spec.matchAll(/\/api\/[A-Za-z0-9_.\-/[\]]+/g)]
    .map((m) => m[0].replace(/[./]+$/, ''))
    .filter((p) => !/\.\w+$/.test(p)),
);

describe('docs/API-SPEC.md ↔ app/api', () => {
  it('코드의 라우트가 문서에 모두 있다', () => {
    const missing = [...code].filter((r) => !documented.has(r)).sort();
    expect(missing, '문서에 없는 라우트 — docs/API-SPEC.md 에 적으세요').toEqual([]);
  });

  it('문서의 경로가 코드에 모두 있다 — 옮기거나 지운 경로가 남지 않게', () => {
    const stale = [...documented].filter((p) => !code.has(p)).sort();
    expect(stale, '코드에 없는 경로 — 문서에서 고치세요').toEqual([]);
  });

  it('라우트 수가 문서 머리말과 같다', () => {
    const m = /라우트 (\d+)개/.exec(spec);
    expect(Number(m?.[1])).toBe(code.size);
  });
});
