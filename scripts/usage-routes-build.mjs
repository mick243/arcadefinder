/**
 * app/ 의 화면 · API 목록 → lib/usage-routes-list.ts
 *
 *   node scripts/usage-routes-build.mjs           생성 · 갱신
 *   node scripts/usage-routes-build.mjs --check   어긋나면 실패 (쓰지 않음)
 *
 * 왜 필요한가 — 이용 통계(/admin/stats)는 두 가지에 이 목록을 씁니다.
 *   1. 받을 이름 거르기: 브라우저가 보낸 화면 주소 · 서버가 받은 요청을 목록에 있는 패턴으로만 셉니다.
 *      아무 주소나 받으면 표 행이 끝없이 늘고(/posts/1, /posts/2 …) 장난 값이 쌓입니다.
 *   2. "한 번도 안 불린 API": 기록이 없는 API 는 기록만 봐서는 존재조차 모릅니다.
 * 운영 서버에는 app/ 원본이 없을 수 있어서 실행 중에 폴더를 훑지 않고, 빌드 전에 목록을 만들어 둡니다.
 * tests/usage-routes.test.ts 가 --check 와 같은 비교를 해서, 라우트를 더하고 이 도구를 잊으면 실패합니다.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = path.join(root, 'app');
export const OUT = path.join(root, 'lib', 'usage-routes-list.ts');

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });
}

/** app/ 아래 폴더 경로 → URL 패턴. (묶음) 폴더는 주소에 안 나오고, _폴더는 라우트가 아닙니다 */
function patternOf(file) {
  const segs = path.relative(APP, path.dirname(file)).split(path.sep).filter(Boolean);
  if (segs.some((s) => s.startsWith('_'))) return null;
  return '/' + segs.filter((s) => !/^\(.*\)$/.test(s)).join('/');
}

export function collect() {
  const files = walk(APP);
  const pages = files
    .filter((f) => path.basename(f) === 'page.tsx')
    .map(patternOf)
    .filter((p) => p !== null)
    .sort();
  const apis = files
    .filter((f) => path.basename(f) === 'route.ts' && patternOf(f)?.startsWith('/api/'))
    .flatMap((f) => {
      const src = fs.readFileSync(f, 'utf8');
      const route = patternOf(f);
      return METHODS.filter((m) => new RegExp(`export\\s+(const|async\\s+function|function)\\s+${m}\\b`).test(src)).map(
        (m) => `${m} ${route}`,
      );
    })
    .sort();
  return { pages, apis };
}

export function render({ pages, apis }) {
  const list = (xs) => xs.map((x) => `  '${x}',`).join('\n');
  return `// 이 파일은 scripts/usage-routes-build.mjs 가 만듭니다. 손으로 고치지 마세요 —
// 화면이나 API 를 더하거나 지웠으면 \`node scripts/usage-routes-build.mjs\` 를 다시 돌리세요.

/** 화면(app 아래 page.tsx)의 주소 패턴 — ${pages.length}개 */
export const PAGE_ROUTES: readonly string[] = [
${list(pages)}
];

/** API(app/api 아래 route.ts)의 '메서드 패턴' — ${apis.length}개 */
export const API_ROUTES: readonly string[] = [
${list(apis)}
];
`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const next = render(collect());
  const prev = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (process.argv.includes('--check')) {
    if (prev !== next) {
      console.error('lib/usage-routes-list.ts 가 app/ 과 다릅니다 — node scripts/usage-routes-build.mjs 를 돌리세요');
      process.exit(1);
    }
    console.log('lib/usage-routes-list.ts 최신');
  } else if (prev === next) {
    console.log('바뀐 것 없음');
  } else {
    fs.writeFileSync(OUT, next);
    console.log(`썼습니다: ${path.relative(root, OUT)}`);
  }
}
