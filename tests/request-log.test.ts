import { afterEach, describe, expect, it, vi } from 'vitest';
import { handle } from '@/lib/api-errors';
import { currentRequestId, formatLine, logger, pickRequestId, runWithRequest, serializeError } from '@/lib/log';

/** 요청 ID · 구조화 로그 (2026-11-29) — lib/log.ts · lib/api-errors.ts handle() */

const req = (url = 'http://localhost/api/x', init?: RequestInit) => new Request(url, init);

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('pickRequestId — 들어온 값을 믿을지', () => {
  it('영문 · 숫자 · ._- 8~64자면 이어 쓴다 (프록시 로그와 같은 열쇠)', () => {
    expect(pickRequestId('caddy-12345678')).toBe('caddy-12345678');
  });
  it('없거나 이상하면 새로 만든다 — 로그에 줄바꿈 · 제어 문자를 심지 못하게', () => {
    for (const bad of [null, '', 'short', 'ab\ncd\nef\ngh', 'x'.repeat(65), '한글요청아이디입니다']) {
      const id = pickRequestId(bad);
      expect(id).not.toBe(bad);
      expect(id).toMatch(/^[0-9a-f-]{36}$/);
    }
  });
});

describe('formatLine', () => {
  const ctx = { requestId: 'req-abcdef123', method: 'POST', path: '/api/posts' };
  const now = new Date('2026-11-29T12:00:00.000Z');

  it('JSON — 한 줄에 객체 하나, 요청 컨텍스트가 붙는다', () => {
    const line = formatLine('error', 'api', '처리하지 못한 예외', { status: 500 }, ctx, true, now);
    expect(line).not.toContain('\n');
    expect(JSON.parse(line)).toEqual({
      ts: '2026-11-29T12:00:00.000Z',
      level: 'error',
      scope: 'api',
      msg: '처리하지 못한 예외',
      requestId: 'req-abcdef123',
      method: 'POST',
      path: '/api/posts',
      status: 500,
    });
  });

  it('필드가 기본 키(level · requestId)를 덮지 못한다', () => {
    const o = JSON.parse(formatLine('info', 'x', 'm', { level: 'debug', requestId: 'fake' }, ctx, true, now));
    expect(o.level).toBe('info');
    expect(o.requestId).toBe('req-abcdef123');
  });

  it('비밀처럼 보이는 키는 값을 가린다', () => {
    const o = JSON.parse(
      formatLine(
        'info',
        'x',
        'm',
        { password: 'p', accessToken: 't', apiKey: 'k', cookie: 'c', nickname: 'n' },
        undefined,
        true,
        now,
      ),
    );
    expect(o).toMatchObject({
      password: '[가림]',
      accessToken: '[가림]',
      apiKey: '[가림]',
      cookie: '[가림]',
      nickname: 'n',
    });
  });

  it('Error 는 name · message · stack · cause 로 풀어 적는다 (JSON.stringify(err) 는 {})', () => {
    const err = new Error('fetch failed', {
      cause: Object.assign(new Error('ECONNRESET'), { code: 'ECONNRESET' }),
    });
    const o = JSON.parse(formatLine('error', 'x', 'm', { err }, undefined, true, now));
    expect(o.err.message).toBe('fetch failed');
    expect(o.err.cause).toMatchObject({ message: 'ECONNRESET', code: 'ECONNRESET' });
    expect(typeof o.err.stack).toBe('string');
    expect(serializeError('그냥 문자열')).toBe('그냥 문자열');
  });

  it('개발 형식 — 사람이 읽는 한 줄에 요청 ID 앞 8자', () => {
    expect(formatLine('warn', 'chat', '한도 도달', { limit: 100 }, ctx, false, now)).toBe(
      '[chat] 한도 도달 (POST /api/posts · req req-abcd) {"limit":100}',
    );
  });
});

describe('logger — 수준 · 형식 환경변수', () => {
  it('LOG_LEVEL 아래 수준은 찍지 않는다', () => {
    vi.stubEnv('LOG_LEVEL', 'warn');
    const out = vi.spyOn(console, 'log').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    logger('t').info('안 보임');
    logger('t').warn('보임');
    expect(out).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('요청 컨텍스트 안의 로그는 lib 깊은 곳에서도 같은 요청 ID 를 단다', async () => {
    vi.stubEnv('LOG_FORMAT', 'json');
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await runWithRequest({ requestId: 'req-deep-0001', method: 'GET', path: '/api/a' }, async () => {
      await new Promise((r) => setTimeout(r, 1));
      expect(currentRequestId()).toBe('req-deep-0001');
      logger('mail').error('발송 실패');
    });
    expect(JSON.parse(err.mock.calls[0]![0] as string).requestId).toBe('req-deep-0001');
    expect(currentRequestId()).toBeNull();
  });
});

describe('handle — 요청 ID 와 요청 기록', () => {
  it('모든 응답에 x-request-id 를 단다 — 들어온 값이 멀쩡하면 그대로', async () => {
    const wrapped = handle(async () => Response.json({ ok: true }));
    const res = await wrapped(req('http://localhost/api/x', { headers: { 'x-request-id': 'edge-abc12345' } }));
    expect(res.headers.get('x-request-id')).toBe('edge-abc12345');
    const fresh = await wrapped(req());
    expect(fresh.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('500 본문의 requestId 와 헤더 · 로그의 ID 가 같다 — 사용자가 알려 준 번호로 로그를 찾는다', async () => {
    vi.stubEnv('LOG_FORMAT', 'json');
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const wrapped = handle(async () => {
      throw new Error('DB 가 끊겼습니다');
    });
    const res = await wrapped(req('http://localhost/api/posts/7?q=secret', { method: 'DELETE' }));
    const body = (await res.json()) as { error: string; requestId: string };
    expect(body.requestId).toBe(res.headers.get('x-request-id'));
    expect(body.error).not.toContain('DB');
    const lines = err.mock.calls.map((c) => JSON.parse(c[0] as string));
    const crash = lines.find((l) => l.scope === 'api');
    expect(crash).toMatchObject({ requestId: body.requestId, method: 'DELETE', path: '/api/posts/7' });
    expect(crash.err.message).toBe('DB 가 끊겼습니다');
    // 쿼리(검색어 · 토큰이 실릴 수 있다)는 로그에 남기지 않는다
    expect(JSON.stringify(lines)).not.toContain('secret');
    // 요청 기록도 같은 ID 로 한 줄 (500 이라 error 수준)
    expect(lines.find((l) => l.scope === 'access')).toMatchObject({ requestId: body.requestId, status: 500 });
  });

  it('요청 기록 — 상태 · 걸린 시간을 남기고, 상태 점검 · 지표 수집은 뺀다', async () => {
    vi.stubEnv('LOG_LEVEL', 'info');
    vi.stubEnv('LOG_FORMAT', 'json');
    const out = vi.spyOn(console, 'log').mockImplementation(() => {});
    const wrapped = handle(async () => new Response(null, { status: 204 }));
    await wrapped(req('http://localhost/api/favorites'));
    await wrapped(req('http://localhost/api/health'));
    await wrapped(req('http://localhost/api/metrics'));
    expect(out).toHaveBeenCalledTimes(1);
    const line = JSON.parse(out.mock.calls[0]![0] as string);
    expect(line).toMatchObject({ scope: 'access', msg: '요청', status: 204, path: '/api/favorites' });
    expect(typeof line.ms).toBe('number');
  });

  it('헤더가 잠긴 응답(Response.redirect)에도 ID 를 단다', async () => {
    const wrapped = handle(async () => Response.redirect('http://localhost/login', 302));
    const res = await wrapped(req());
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('http://localhost/login');
    expect(res.headers.get('x-request-id')).toBeTruthy();
  });
});
