import { NextResponse } from 'next/server';
import { fail, handle, parseBody } from '@/lib/api-errors';
import { appUrl } from '@/lib/app-url';
import { consumeVerification, type ConsumeResult } from '@/lib/email-verify';
import { tokenBodySchema } from '@/lib/password-reset-schema';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/*
  이메일 인증 (2026-11-29 에 바꿈 — RESTful 점검 ⑥).

  예전에는 메일의 링크가 이 라우트의 GET 이었고, **링크를 여는 순간** 토큰을 써서 확인 도장을 찍었습니다.
  GET 은 "읽기" 라 누구나 미리 열어 볼 수 있습니다 — 메일 보안 검사(Outlook Safe Links · 회사 메일 게이트웨이)가
  링크를 먼저 열면 사용자가 누르기도 전에 확인이 끝나고, 사용자가 누르면 '이미 쓴 링크예요' 를 봅니다.
  그래서 확인(쓰기)은 POST 로 옮기고, 메일 링크는 화면(/verify-email?token=…)으로 보냅니다. 화면이 버튼으로
  POST 를 보냅니다 — 비밀번호 재설정(/reset-password?token=… → POST check · confirm)과 같은 모양입니다.

  로그인은 요구하지 않습니다. 메일은 다른 기기 · 다른 브라우저에서 열리는 것이 보통이고, 링크를 가진 사람이
  그 메일함의 주인이라는 것 자체가 증명입니다.
*/

/**
 * GET /api/auth/verify?token=… — **이미 보낸 메일**의 옛 링크가 도착하는 자리.
 *
 * 아무것도 바꾸지 않고 확인 화면으로 보냅니다(토큰은 그대로 실어서). 11-29 전에 보낸 메일은 아직 이 주소를
 * 담고 있어 없앨 수 없습니다. 토큰이 없으면 결과 화면으로 바로(`invalid`).
 */
async function onGet(request: Request) {
  const token = new URL(request.url).searchParams.get('token');
  const target = token ? `/verify-email?token=${encodeURIComponent(token)}` : '/verify-email?status=invalid';
  return NextResponse.redirect(appUrl(request, target));
}

/** 결과 → 상태 코드. 본문의 status 로 화면이 문구를 고릅니다 */
const STATUS_CODE: Record<ConsumeResult, number> = {
  ok: 200,
  // 이미 확인한 링크를 다시 연 것 — 실패가 아니라 "이미 끝났다" 입니다
  used: 200,
  invalid: 400,
  // 기한이 지나 더는 쓸 수 없는 링크
  expired: 410,
  // 보낸 뒤 주소가 바뀌어 지금 상태와 맞지 않음
  changed: 409,
};

/** 실패 응답의 한 줄 — 화면은 status 로 자세한 문구를 고르고, 이 문장은 화면을 거치지 않는 호출을 위한 것 */
const FAIL_TEXT: Partial<Record<ConsumeResult, string>> = {
  invalid: '열 수 없는 링크예요. 가장 최근에 받은 메일을 열어 주세요',
  expired: '링크 기한이 지났어요. 새 확인 메일을 받아 주세요',
  changed: '메일을 보낸 뒤 주소가 바뀌었어요. 새 확인 메일을 받아 주세요',
};

/**
 * POST /api/auth/verify `{token}` → `{status}` — 확인 도장을 찍습니다.
 * status: ok · used(200) · invalid(400) · expired(410) · changed(409). 실패에는 `error` 도 실립니다.
 */
async function onPost(request: Request) {
  const body = await parseBody(request, tokenBodySchema, 'first');
  if (!body.ok) return body.response;
  const status = await consumeVerification(body.value.token);
  const code = STATUS_CODE[status];
  return code === 200
    ? NextResponse.json({ status })
    : fail(code, FAIL_TEXT[status] ?? '열 수 없는 링크예요', { extra: { status } });
}

export const GET = handle(onGet);
export const POST = handle(onPost);
