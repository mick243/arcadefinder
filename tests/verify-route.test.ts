import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 이메일 인증 라우트 (2026-11-29 · RESTful 점검 ⑥) — GET 은 아무것도 바꾸지 않고, 확인은 POST 로만.
 * 메일 보안 검사가 링크를 미리 열어도(GET) 확인이 써지지 않아야 합니다.
 */

const consume = vi.fn();
vi.mock('@/lib/email-verify', () => ({ consumeVerification: (t: string) => consume(t) }));

const { GET, POST } = await import('@/app/api/auth/verify/route');

const post = (body: unknown) =>
  POST(
    new Request('http://localhost:3000/api/auth/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );

beforeEach(() => {
  consume.mockReset();
  process.env.APP_URL = 'https://arcade.example.com';
});
afterEach(() => {
  delete process.env.APP_URL;
});

describe('GET /api/auth/verify — 옛 메일 링크', () => {
  it('토큰을 쓰지 않고 확인 화면으로 보낸다 (토큰은 그대로 실어서)', async () => {
    const res = await GET(new Request('http://localhost:3000/api/auth/verify?token=abc_DEF-123'));
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe('https://arcade.example.com/verify-email?token=abc_DEF-123');
    expect(consume).not.toHaveBeenCalled();
  });

  it('토큰이 없으면 결과 화면(invalid)으로', async () => {
    const res = await GET(new Request('http://localhost:3000/api/auth/verify'));
    expect(res.headers.get('location')).toBe('https://arcade.example.com/verify-email?status=invalid');
    expect(consume).not.toHaveBeenCalled();
  });
});

describe('POST /api/auth/verify — 확인 도장', () => {
  it.each([
    ['ok', 200],
    ['used', 200],
    ['invalid', 400],
    ['expired', 410],
    ['changed', 409],
  ] as const)('%s → %d · 본문 status', async (result, code) => {
    consume.mockResolvedValueOnce(result);
    const res = await post({ token: 't'.repeat(43) });
    expect(res.status).toBe(code);
    const body = (await res.json()) as { status: string; error?: string };
    expect(body.status).toBe(result);
    if (code !== 200) expect(typeof body.error).toBe('string');
    expect(consume).toHaveBeenCalledWith('t'.repeat(43));
  });

  it('토큰이 없거나 터무니없이 길면 400 — DB 를 보지 않는다', async () => {
    expect((await post({})).status).toBe(400);
    expect((await post({ token: 'x'.repeat(201) })).status).toBe(400);
    expect(consume).not.toHaveBeenCalled();
  });
});
