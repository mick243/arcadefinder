import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

/**
 * 서버 로그 — 요청 ID 를 붙인 한 줄짜리 기록 (2026-11-29).
 *
 * ─── 왜 만들었나 ─────────────────────────────────────────────
 * 예전에는 `console.error('[chat] …', err)` 처럼 모듈마다 손으로 머리말을 붙여 찍었습니다.
 * 운영(journald)에서 "이 500 은 어느 요청이었나" 를 물으면 답할 길이 없었습니다 — 같은 시각에
 * 들어온 요청끼리 로그가 섞이고, 사용자가 본 오류와 서버 로그를 이을 열쇠가 없었습니다.
 *
 *   ① **요청 ID** — `handle()`(lib/api-errors.ts)이 요청마다 하나 정해 `x-request-id` 응답 헤더와
 *      500 본문의 `requestId` 로 돌려주고, 그 요청 안에서 찍힌 모든 로그에 같은 값을 붙입니다.
 *      AsyncLocalStorage 라서 lib 깊은 곳(메일 · Gemini · 업로드)의 로그도 인자로 넘기지 않고 이어집니다.
 *   ② **구조화** — 운영에서는 한 줄에 JSON 하나(`{"ts","level","msg","requestId",…}`)로 찍어
 *      `journalctl -u arcade-finder -o cat | jq 'select(.requestId=="…")'` 로 한 요청을 통째로 뽑습니다.
 *      개발에서는 사람이 읽는 한 줄로 찍습니다 (LOG_FORMAT=json 이면 개발에서도 JSON).
 *
 * 비밀이 새지 않게 키 이름이 password · token · secret · authorization · cookie 꼴인 필드는 값을 가립니다.
 * Error 는 name · message · stack(+cause) 로 풀어 적습니다 — `JSON.stringify(err)` 는 `{}` 입니다.
 *
 * 서버 전용입니다 (node:async_hooks). 화면 컴포넌트에서 부르지 마세요.
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export interface RequestContext {
  requestId: string;
  method: string;
  /** 쿼리를 뺀 경로 — 쿼리에는 검색어 · 토큰이 실릴 수 있다 */
  path: string;
}

const store = new AsyncLocalStorage<RequestContext>();

/** 이 요청 컨텍스트 안에서 fn 을 돌린다 — 그 안의 모든 log.* 에 요청 ID 가 붙는다 */
export function runWithRequest<T>(ctx: RequestContext, fn: () => T): T {
  return store.run(ctx, fn);
}

/** 지금 요청의 ID. 요청 밖(기동 · 배경 작업)이면 null */
export function currentRequestId(): string | null {
  return store.getStore()?.requestId ?? null;
}

/**
 * 들어온 `x-request-id` 를 믿을지 — 앞단(Caddy · 부하 분산기)이 붙여 준 값을 이어 쓰면 프록시 로그와
 * 앱 로그가 같은 열쇠로 묶인다. 대신 아무 글자나 받으면 로그에 줄바꿈 · 제어 문자를 심을 수 있어
 * 영문 · 숫자 · `._-` 8~64자만 받고, 아니면 새로 만든다.
 */
export function pickRequestId(incoming: string | null | undefined): string {
  return incoming && /^[A-Za-z0-9._-]{8,64}$/.test(incoming) ? incoming : randomUUID();
}

/** 기록기가 정하는 키 — 필드로 덮지 못한다 (요청 밖에서도 requestId 를 꾸며 넣지 못하게) */
const RESERVED = new Set(['ts', 'level', 'scope', 'msg', 'requestId', 'method', 'path']);

const SECRET_KEY =/pass(word)?|token|secret|authorization|cookie|api[-_]?key/i;

/** Error → 적을 수 있는 객체. cause 도 한 단계 따라간다 (fetch 실패의 진짜 원인이 cause 에 있다) */
export function serializeError(err: unknown, depth = 0): unknown {
  if (!(err instanceof Error)) return err;
  const out: Record<string, unknown> = { name: err.name, message: err.message };
  const code = (err as { code?: unknown }).code;
  if (code !== undefined) out.code = code;
  if (err.stack) out.stack = err.stack;
  if (err.cause !== undefined && depth < 2) out.cause = serializeError(err.cause, depth + 1);
  return out;
}

function clean(fields: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined) continue;
    out[k] = SECRET_KEY.test(k) ? '[가림]' : v instanceof Error ? serializeError(v) : v;
  }
  return out;
}

function envLevel(): LogLevel {
  const raw = process.env.LOG_LEVEL?.toLowerCase();
  if (raw === 'debug' || raw === 'info' || raw === 'warn' || raw === 'error') return raw;
  // 개발에서는 요청 기록(info)을 기본으로 숨긴다 — Next dev 가 이미 요청마다 한 줄을 찍는다
  return process.env.NODE_ENV === 'production' ? 'info' : 'warn';
}

function useJson(): boolean {
  const f = process.env.LOG_FORMAT?.toLowerCase();
  if (f === 'json') return true;
  if (f === 'pretty') return false;
  return process.env.NODE_ENV === 'production';
}

/**
 * 한 줄을 만든다 (테스트가 쓴다). JSON 이면 `{ts, level, scope, msg, requestId, method, path, …fields}`.
 * 필드가 앞의 기본 키를 덮지 못하게 기본 키를 뒤에 다시 쓴다.
 */
export function formatLine(
  level: LogLevel,
  scope: string,
  msg: string,
  fields: Record<string, unknown>,
  ctx: RequestContext | undefined,
  json: boolean,
  now = new Date(),
): string {
  const extra = clean(fields);
  if (json) {
    // 기본 키를 앞에 두고(눈으로 훑기 쉽게), 필드가 그 이름을 쓰면 버린다(덮어쓰지 못하게)
    const base: Record<string, unknown> = {
      ts: now.toISOString(),
      level,
      scope,
      msg,
      ...(ctx ? { requestId: ctx.requestId, method: ctx.method, path: ctx.path } : {}),
    };
    for (const [k, v] of Object.entries(extra)) if (!(k in base) && !RESERVED.has(k)) base[k] = v;
    return JSON.stringify(base);
  }
  const req = ctx ? ` (${ctx.method} ${ctx.path} · req ${ctx.requestId.slice(0, 8)})` : '';
  const rest = Object.keys(extra).length > 0 ? ` ${JSON.stringify(extra)}` : '';
  return `[${scope}] ${msg}${req}${rest}`;
}

function write(level: LogLevel, scope: string, msg: string, fields: Record<string, unknown> = {}): void {
  if (ORDER[level] < ORDER[envLevel()]) return;
  const json = useJson();
  const line = formatLine(level, scope, msg, fields, store.getStore(), json);
  // 개발에서는 Error 의 stack 을 사람이 읽게 따로 찍는다 (JSON 한 줄에 넣으면 \n 이 이스케이프된다)
  const sink = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log;
  sink(line);
  if (!json) {
    for (const v of Object.values(fields)) if (v instanceof Error && v.stack) sink(v.stack);
  }
}

export interface Logger {
  debug(msg: string, fields?: Record<string, unknown>): void;
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
}

/** 모듈 이름(scope)을 붙인 기록기 — `const log = logger('chat')` */
export function logger(scope: string): Logger {
  return {
    debug: (msg, fields) => write('debug', scope, msg, fields),
    info: (msg, fields) => write('info', scope, msg, fields),
    warn: (msg, fields) => write('warn', scope, msg, fields),
    error: (msg, fields) => write('error', scope, msg, fields),
  };
}
