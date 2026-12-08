import { z } from 'zod';
import { MIN_PASSWORD_LENGTH } from './auth-types';
import { attachmentIdsInBody, stripMarkers } from './board-content';
import {
  isNotice,
  isPostSort,
  MAX_ATTACHMENTS_PER_POST,
  POSTS_PAGE_SIZE,
} from './board-types';
import { CHART_TAGS, REPORT_COMMENT_MAX, WAIT_OVER } from './community-types';
import { ARCADE_INFO_KINDS, INFO_DETAIL_MAX, INFO_HOURS_MAX, infoFieldsOf } from './arcade-info-report-types';
import { REPORT_DETAIL_MAX, REPORT_REASONS, REPORT_TARGETS } from './moderation-types';
import { isKnownPushEndpoint } from './ops-alert-input';
import { MAX_QUERY_RADIUS_KM } from './geo';
import { normalizeDoc, toPlainText } from './rich-text';
import { parsePaging } from './paging';

/**
 * **`playerId` 는 어느 스키마에도 없습니다.**
 *
 * "누가 하는가" 는 요청이 말하는 것이 아니라 서명된 세션 쿠키가 말합니다
 * (lib/auth.ts requirePlayer). 여기서 받아 주면 숫자 하나만 바꿔 남의 이름으로
 * 글·리뷰·평가를 남길 수 있고, 스키마가 통과시킨 값이라 라우트는 그것을
 * 검증된 값으로 취급합니다. 받지 않는 것이 가장 확실한 차단입니다 — 섞어
 * 보내도 zod 가 조용히 버립니다.
 */

/**
 * DB id 열(PostgreSQL `integer`)이 담을 수 있는 가장 큰 값.
 *
 * 이보다 큰 값은 모양만 보면 멀쩡한 양의 정수라 그대로 통과했고, DB 에 가서야
 * 22003(범위 초과)으로 터져 500 이 됐습니다 — `/api/arcades/2147483648` 한 줄로 누구나
 * 서버 오류를 만들고 실패 지표에 잡혔습니다. 경로·쿼리·본문의 id 는 전부 여기서 거릅니다.
 */
export const MAX_DB_ID = 2_147_483_647;

/** DB id 로 쓸 수 있는 양의 정수인가 (parseId · 쿼리스트링 · 본문 스키마가 함께 씁니다) */
export function isDbId(n: number): boolean {
  return Number.isInteger(n) && n > 0 && n <= MAX_DB_ID;
}

const dbId = z.number().int().positive().max(MAX_DB_ID);

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/** '' → null 로 정규화하는 선택 문자열 */
const optionalText = z
  .string()
  .trim()
  .transform((v) => (v === '' ? null : v))
  .nullable()
  .default(null);

/** optionalText 에 길이 상한을 더한 것. '' → null 은 그대로 */
const boundedOptionalText = (max: number, subject: string) =>
  z
    .string()
    .trim()
    .max(max, `${subject} ${max}자까지 쓸 수 있어요`)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .default(null);

const timeField = optionalText.refine(
  (v) => v === null || TIME_RE.test(v),
  { message: '시간은 10:00 처럼 써 주세요' },
);

export const arcadeInputSchema = z
  .object({
    name: z.string().trim().min(1, '오락실 이름을 써 주세요').max(100),
    address: z.string().trim().min(1, '주소를 써 주세요').max(200),
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
    openTime: timeField,
    closeTime: timeField,
    is24h: z.boolean().default(false),
    phone: optionalText,
    note: optionalText,
    machines: z
      .array(
        z.object({
          machineId: dbId,
          /**
           * 대수는 이 배열의 길이입니다 (배열 순서 = 1호기, 2호기…).
           * cabinets 를 아예 안 보내면 컨디션 모르는 1대로 봅니다 — 기체 개념이
           * 없던 시절의 페이로드가 400 으로 떨어지지 않게.
           */
          cabinets: z
            .array(
              z.object({
                condition: z.number().int().min(1).max(5).nullable().default(null),
              }),
            )
            .min(1, '기계는 1대 이상 넣어 주세요')
            .max(20, '같은 게임은 20대까지 넣을 수 있어요')
            .default([{ condition: null }]),
        }),
      )
      .default([]),
  })
  // 24시간 영업이면 영업시간 입력은 무시한다.
  .transform((v) =>
    v.is24h ? { ...v, openTime: null, closeTime: null } : v,
  );

export type ArcadeInputParsed = z.infer<typeof arcadeInputSchema>;

// ─── 로그인 ──────────────────────────────────────────────────
// 형식만 봅니다. "그런 계정이 없다"와 "비밀번호가 틀렸다"를 구분해 돌려주면
// 닉네임 존재 여부가 새어 나가므로, 판정은 전부 lib/auth.ts 가 한 마디로 합니다.
export const loginInputSchema = z.object({
  nickname: z.string().trim().min(1, '아이디를 입력해 주세요').max(100),
  password: z.string().min(1, '비밀번호를 입력해 주세요').max(200),
});

// ─── 회원가입 ────────────────────────────────────────────────
// 로그인과 달리 여기서는 **깐깐하게** 봅니다. 로그인은 이미 정해진 값을 맞히는
// 일이라 형식을 따져도 얻는 게 없지만, 가입은 그 값을 처음 정하는 자리입니다.
//
// 아이디는 곧 플레이어 닉네임입니다 (players.nickname · lib/auth.ts 주석) —
// 제보·리뷰·글에 그대로 찍히므로 공백만으로 된 이름이나 줄바꿈이 섞인 이름이
// 들어오면 목록이 무너집니다.
/**
 * 이름 한 칸의 규칙. 가입 화면은 '아이디', 소셜 첫 진입 화면은 '닉네임' 이라고
 * 부르지만 들어가는 칸은 players.nickname 하나입니다 — 한쪽만 느슨하면 그 길로
 * 규칙 밖의 이름이 들어옵니다.
 *
 * 부르는 말을 인자로 받는 이유는 조사 때문입니다. '아이디는/아이디에' 와
 * '닉네임은/닉네임에' 가 달라서, 명사 하나만 받으면 문장이 어그러집니다.
 */
function nicknameField(topic: string, locative: string) {
  return (
    z
      .string()
      .trim()
      // 같은 글자라도 조합형(NFD)과 완성형(NFC)은 바이트가 달라 UNIQUE 를
      // 통과합니다 — 겉보기가 같은 이름 둘이 생기지 않도록 저장 전에 NFC 로
      // 맞춥니다. macOS 파일명 붙여넣기 등으로 NFD 가 실제로 들어옵니다.
      .transform((v) => v.normalize('NFC'))
      .pipe(
        z
          .string()
          .min(2, `${topic} 2자 이상으로 써 주세요`)
          .max(20, `${topic} 20자까지 쓸 수 있어요`)
          .regex(/^[^\s]+$/, `${topic} 띄어쓰기 없이 써 주세요`)
          // 제어·서식 문자(zero-width space 등)는 눈에 안 보여서, 섞어 넣으면
          // 기존 이름과 똑같아 보이는 다른 이름을 만들 수 있습니다.
          .regex(/^[^\p{Cc}\p{Cf}]+$/u, `${locative} 보이지 않는 글자가 섞여 있어요. 지우고 다시 써 주세요`),
      )
  );
}

/**
 * 가입할 때 받는 이메일 한 칸.
 *
 * **소문자로 맞춰 저장합니다.** 도메인은 원래 대소문자를 가리지 않고, 로컬
 * 파트를 가리는 제공자는 현실에 없습니다. 맞춰 두지 않으면 `A@x.com` 과
 * `a@x.com` 이 서로 다른 계정이 되어, 비밀번호 찾기가 "어느 쪽으로 보낼지"
 * 정할 수 없게 됩니다 (DB 도 lower(email) 로 한 번 더 막습니다 —
 * db/migrate-050-player-email.sql).
 *
 * 길이 상한 254 는 주소 하나가 가질 수 있는 최대 길이입니다(RFC 5321).
 * 모양 검사는 zod 에 맡깁니다 — 정규식을 직접 쓰면 반드시 실재하는 주소를
 * 틀렸다고 하게 됩니다. 어차피 **모양이 맞는 것과 받는 사람이 있는 것은
 * 다른 문제**이고, 그건 인증 메일만 답할 수 있습니다.
 */
const emailField = z
  // 칸이 아예 없을 때도 우리 문장으로 답합니다 — 옵션 없이 두면 zod 의 기본
  // 영문 메시지("expected string, received undefined")가 화면까지 그대로 나갑니다.
  .string({ error: '이메일을 입력해 주세요' })
  .trim()
  .min(1, '이메일을 입력해 주세요')
  .max(254, '이메일 주소가 너무 길어요. 다른 주소를 써 주세요')
  .transform((v) => v.toLowerCase())
  .pipe(z.email('이메일 주소를 다시 확인해 주세요 (예: you@example.com)'));

export const signupInputSchema = z
  .object({
    nickname: nicknameField('아이디는', '아이디에'),
    /**
     * 비밀번호를 잊었을 때 돌려줄 유일한 길입니다. 소셜 가입에는 이 칸이
     * 없습니다 — 그쪽 신원은 제공자가 보증하고, 이메일은 참고용 사본으로
     * player_identities 에 따로 남습니다 (lib/auth.ts linkOAuthAccount).
     */
    email: emailField,
    password: z
      .string()
      .min(MIN_PASSWORD_LENGTH, `비밀번호는 ${MIN_PASSWORD_LENGTH}자 이상으로 정해 주세요`)
      .max(200, '비밀번호는 200자까지 쓸 수 있어요'),
    // 화면에서도 같은 검사를 하지만, 여기서 빠뜨리면 브라우저를 거치지 않는
    // 요청이 확인 없이 통과합니다.
    passwordConfirm: z.string(),
    // 약관·개인정보처리방침 동의 + 만 14세 이상 확인. 화면의 체크박스 하나가 이 값이고,
    // 브라우저를 거치지 않는 요청이 체크 없이 가입하지 못하게 서버가 다시 봅니다.
    termsAccepted: z.literal(true, {
      error: '이용약관과 개인정보처리방침에 동의하면 가입할 수 있어요',
    }),
  })
  .refine((v) => v.password === v.passwordConfirm, {
    message: '두 비밀번호가 달라요. 다시 확인해 주세요',
    path: ['passwordConfirm'],
  });

// ─── 소셜 로그인 뒤 닉네임 정하기 ────────────────────────────
// 본인이 이름을 처음 정하는 순간이라 규칙은 가입과 같습니다
// (app/api/auth/nickname · lib/auth.ts claimNickname).
//
// 비밀번호는 **선택**입니다 — 소셜 로그인만 쓸 사람에게 강요할 이유가 없지만,
// 설정해 두면 아이디/비밀번호 로그인과 개인정보 수정(/account)의 본인 확인에
// 쓰입니다. 빈 문자열은 "설정 안 함" 으로 봅니다 (폼이 빈 칸을 그대로 보냅니다).
export const nicknameInputSchema = z
  .object({
    nickname: nicknameField('닉네임은', '닉네임에'),
    password: z
      .string()
      .max(200, '비밀번호는 200자까지 쓸 수 있어요')
      .optional()
      .transform((v) => (v === '' ? undefined : v))
      .refine((v) => v === undefined || v.length >= MIN_PASSWORD_LENGTH, {
        message: `비밀번호는 ${MIN_PASSWORD_LENGTH}자 이상으로 정해 주세요`,
      }),
    passwordConfirm: z.string().optional(),
  })
  .refine((v) => v.password === undefined || v.password === v.passwordConfirm, {
    message: '두 비밀번호가 달라요. 다시 확인해 주세요',
    path: ['passwordConfirm'],
  });

// ─── 개인정보 수정 (/account) ────────────────────────────────
// 입장 검증 — 비밀번호 한 칸. 형식은 로그인과 같은 이유로 느슨하게 봅니다.
export const accountVerifySchema = z.object({
  password: z.string().min(1, '비밀번호를 입력해 주세요').max(200),
});

/**
 * 수정 요청. currentPassword 필요 여부는 여기서 판단하지 않습니다 — "비밀번호가
 * 있는 계정인가" 는 DB 만 알므로 라우트(app/api/account)가 봅니다.
 * 닉네임과 새 비밀번호 중 적어도 하나는 있어야 합니다.
 */
export const accountUpdateSchema = z
  .object({
    currentPassword: z.string().max(200).optional(),
    nickname: nicknameField('닉네임은', '닉네임에').optional(),
    newPassword: z
      .string()
      .min(MIN_PASSWORD_LENGTH, `비밀번호는 ${MIN_PASSWORD_LENGTH}자 이상으로 정해 주세요`)
      .max(200, '비밀번호는 200자까지 쓸 수 있어요')
      .optional(),
    newPasswordConfirm: z.string().optional(),
  })
  .refine((v) => v.nickname !== undefined || v.newPassword !== undefined, {
    message: '바꿀 내용을 넣어 주세요',
  })
  .refine((v) => v.newPassword === undefined || v.newPassword === v.newPasswordConfirm, {
    message: '두 비밀번호가 달라요. 다시 확인해 주세요',
    path: ['newPasswordConfirm'],
  });

// ─── 기종 제보 ───────────────────────────────────────────────
// arcadeId 는 경로(/api/arcades/:id/reports)에서 오므로 본문에 받지 않습니다.
export const reportInputSchema = z
  .object({
    machineId: dbId,
    /** 컨디션 제보가 가리키는 기체. 나머지 종류에서는 무시됩니다 */
    cabinetId: dbId.nullable().default(null),
    // 익명 여부(playerId = null)는 세션이 있는지로 정해집니다 — 제보만은
    // 로그인 없이도 되므로 라우트가 401 대신 null 을 넣습니다.
    kind: z.enum(['presence', 'absence', 'queue', 'condition']),
    // 화면이 보낼 수 있는 가장 큰 값은 WAIT_OVER("12명+") 입니다. 전에는 DB 상한(99)까지 받아서
    // 장난 값 하나가 machine_live 의 MAX 로 그대로 떴습니다 (2026-11-25).
    waitCount: z.number().int().min(0).max(WAIT_OVER).nullable().default(null),
    condition: z.number().int().min(1).max(5).nullable().default(null),
    // 화면에 한 줄로 보이는 메모입니다. 상한이 없으면 TEXT 컬럼에 무제한으로
    // 들어가고, 그 문장이 /live 피드와 챗봇 프롬프트(lib/chat-tools.ts)에 실립니다.
    comment: boundedOptionalText(REPORT_COMMENT_MAX, '메모는'),
  })
  // 종류와 무관한 필드가 섞여 들어오면 DB CHECK 에서 걸린다. 그 전에 여기서
  // 뜻이 통하는 메시지로 돌려주고, 남는 값은 잘라낸다.
  .superRefine((v, ctx) => {
    if (v.kind === 'queue' && v.waitCount === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['waitCount'],
        message: '대기 인원을 골라 주세요',
      });
    }
    if (v.kind === 'condition' && v.condition === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['condition'],
        message: '상태를 1~5 중에서 골라 주세요',
      });
    }
    // 컨디션은 기체 1대에 대한 제보다. 어느 기체인지 없이 받으면 2대 중
    // 어느 쪽 얘기인지 영영 알 수 없는 행이 된다.
    if (v.kind === 'condition' && v.cabinetId === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['cabinetId'],
        message: '어느 기계인지 골라 주세요',
      });
    }
  })
  .transform((v) => ({
    ...v,
    waitCount: v.kind === 'queue' ? v.waitCount : null,
    condition: v.kind === 'condition' ? v.condition : null,
    cabinetId: v.kind === 'condition' ? v.cabinetId : null,
  }));

// ─── 오락실 리뷰 ─────────────────────────────────────────────
export const reviewInputSchema = z.object({
  rating: z.number().int().min(1, '별점은 1~5 중에서 골라 주세요').max(5, '별점은 1~5 중에서 골라 주세요'),
  body: z.string().trim().max(1000).transform((v) => (v === '' ? null : v)).nullable().default(null),
});

// ─── 채보 평가 ───────────────────────────────────────────────
export const commentInputSchema = z.object({
  body: z.string().trim().min(2, '평가를 2자 이상 써 주세요').max(1000),
  // 자유 입력을 막는 이유는 lib/community-types.ts CHART_TAGS 주석 참고.
  tags: z.array(z.enum(CHART_TAGS)).max(4, '태그는 4개까지 고를 수 있어요').default([]),
});

// ─── 커뮤니티 게시판 ─────────────────────────────────────────
// category 는 board_categories 를 참조하는 FK 라서 값 검증은 DB 가 합니다.
// 여기서는 형식만 봅니다 (없는 말머리는 FK 위반 → 400 으로 변환).
/**
 * 첨부 id 목록을 따로 받지 않습니다 — 어떤 첨부가 붙는지는 **본문의 마커가 유일한
 * 근거** 입니다. 목록을 따로 받으면 본문과 어긋날 수 있고(본문에서 지웠는데 목록엔
 * 남는 등), 둘 중 무엇을 믿을지 정해야 하는 문제가 생깁니다. 서버가 본문에서 유도합니다.
 */
/** 평문 본문의 최대 길이. 서식 있는 글도 평문 투영본이 이 안에 들어와야 한다 */
const MAX_BODY = 20000;

export const postInputSchema = z
  .object({
    /**
     * 글이 속한 게임. 공지는 비워 둘 수 있습니다 (아래 superRefine) — 모든 탭 맨
     * 위에 붙는 글이라 어느 게시판에 썼는지가 뜻이 없습니다.
     */
    machineId: dbId.nullable().default(null),
    category: z.string().trim().min(1, '말머리를 골라 주세요').max(20),
    title: z.string().trim().min(2, '제목을 2자 이상 써 주세요').max(120),
    /**
     * 평문 본문. 서식 있는 글에서는 아래 transform 이 문서에서 다시 만들므로
     * 보내지 않아도 됩니다 (문서가 없는 요청에서만 이 값이 쓰입니다).
     */
    body: z.string().max(MAX_BODY).optional(),
    /**
     * 서식 있는 본문(편집기가 보낸 JSON 문서).
     *
     * 모양 검사를 zod 로 하지 않습니다 — 재귀 스키마를 zod 로 적으면
     * lib/rich-text.ts 의 화이트리스트와 규칙이 두 곳에 갈라지고, 둘이 어긋나는
     * 순간 "검증은 통과했는데 렌더러가 버리는" 문서가 생깁니다. 여기서는 통째로
     * unknown 으로 받고 normalizeDoc 하나에만 맡깁니다.
     */
    bodyDoc: z.unknown().optional(),
  })
  .transform((v) => {
    const bodyDoc = normalizeDoc(v.bodyDoc ?? null);
    // 문서가 있으면 평문은 **문서에서 다시 만든다**. 클라이언트가 보낸 평문을
    // 믿으면 검색·목록 미리보기·이미지 연결(마커)이 본문과 어긋날 수 있다.
    const body = (bodyDoc ? toPlainText(bodyDoc) : (v.body ?? '')).trim();
    return {
      // 공지는 게임을 고르든 말든 **게임 없는 글**로 저장한다 — 고정 위치가 모든
      // 탭이라 게임 값이 화면에 쓰이지 않고, 남겨 두면 탭 글 수만 부풀린다.
      machineId: isNotice(v.category) ? null : v.machineId,
      category: v.category,
      title: v.title,
      body,
      bodyDoc,
    };
  })
  .superRefine((v, ctx) => {
    // 공지가 아닌 글은 반드시 어느 게시판(게임)에 속해야 한다.
    if (v.machineId === null && !isNotice(v.category)) {
      ctx.addIssue({ code: 'custom', path: ['machineId'], message: '게임을 골라 주세요' });
    }
    if (v.body.length > MAX_BODY) {
      ctx.addIssue({
        code: 'custom',
        path: ['body'],
        message: `본문은 ${MAX_BODY.toLocaleString('ko-KR')}자까지 쓸 수 있어요`,
      });
    }
    const ids = attachmentIdsInBody(v.body);
    if (ids.length > MAX_ATTACHMENTS_PER_POST) {
      ctx.addIssue({
        code: 'custom',
        path: ['body'],
        message: `사진·동영상은 합쳐서 ${MAX_ATTACHMENTS_PER_POST}개까지 붙일 수 있어요`,
      });
    }
    // 첨부만 있고 글이 없는 것은 허용하지만, 둘 다 비면 막는다.
    if (stripMarkers(v.body).trim().length === 0 && ids.length === 0) {
      ctx.addIssue({ code: 'custom', path: ['body'], message: '내용을 입력해 주세요' });
    }
  });

export const postCommentInputSchema = z.object({
  body: z.string().trim().min(1, '댓글을 입력해 주세요').max(2000),
});

/**
 * 목록 검색어 (`?q=`). 게시판과 제보 피드가 같은 것을 씁니다.
 *
 * 트림해서 빈 문자열은 null 로 내립니다 — 빈 검색어로 조건을 걸면 모든 행이
 * `ILIKE '%%'` 를 통과하느라 인덱스를 못 타고, 결과는 안 거른 것과 같습니다.
 *
 * 길이는 **자릅니다**. 검색어가 그대로 `ILIKE '%…%'` 의 패턴이 되므로 상한이
 * 없으면 남의 브라우저에서 수십 KB짜리 패턴을 보내 DB 를 태울 수 있습니다.
 * 거절하지 않고 자르는 이유 — 이 길이를 넘겨 검색하는 사람은 없어서, 거절은
 * 사람에게는 안 보이고 공격자에게만 재시도 신호가 됩니다.
 *
 * 제어 문자는 공백으로 바꿉니다 — NUL 은 PostgreSQL 텍스트에 들어가지 못해 500 이
 * 됩니다 (lib/arcades.ts searchTokens 와 같은 이유).
 */
const SEARCH_TERM_MAX = 60;

function searchTerm(searchParams: URLSearchParams): string | null {
  const raw = searchParams.get('q')?.replace(/\p{Cc}/gu, ' ').trim();
  return raw ? raw.slice(0, SEARCH_TERM_MAX) : null;
}

/** 게시판 목록 쿼리스트링 → listPosts 파라미터 */
export function parsePostQuery(searchParams: URLSearchParams) {
  const int = (key: string): number | null => {
    const raw = searchParams.get(key);
    if (raw === null || raw.trim() === '') return null;
    const n = Number(raw);
    return isDbId(n) ? n : null;
  };

  const rawSort = searchParams.get('sort') ?? '';

  return {
    // machineId 없음 = '전체' 탭
    machineId: int('machineId'),
    category: searchParams.get('category')?.trim() || null,
    sort: isPostSort(rawSort) ? rawSort : ('recent' as const),
    // playerId(= 내 추천 여부 표시용)는 쿼리스트링이 아니라 세션에서 옵니다.
    // 라우트가 붙입니다 — 받아 주면 남이 무엇을 추천했는지 훑을 수 있습니다.
    q: searchTerm(searchParams),
    // 쪽 나누기는 모든 목록이 같은 규칙 (lib/paging.ts · 2026-11-30)
    ...parsePaging(searchParams, { defaultLimit: POSTS_PAGE_SIZE, maxLimit: 100 }),
  };
}

/** 제보 피드 쿼리스트링 → listReports 파라미터 */
export function parseReportQuery(searchParams: URLSearchParams) {
  const int = (key: string): number | null => {
    const raw = searchParams.get(key);
    if (raw === null || raw.trim() === '') return null;
    const n = Number(raw);
    return isDbId(n) ? n : null;
  };
  // 시간 창은 id 가 아니라서 상한이 따로 있어야 합니다 — 수억 시간 전은 DB timestamp
  // 범위 밖이라 22008 로 터집니다. 10년이면 사실상 '전부' 와 같습니다.
  const sinceHours = int('sinceHours');

  const KINDS = ['presence', 'absence', 'queue', 'condition'] as const;
  const kinds = (searchParams.get('kind') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s): s is (typeof KINDS)[number] => (KINDS as readonly string[]).includes(s));

  return {
    arcadeId: int('arcadeId'),
    machineId: int('machineId'),
    kinds: kinds.length ? kinds : null,
    sinceHours: sinceHours === null ? null : Math.min(sinceHours, 24 * 365 * 10),
    q: searchTerm(searchParams),
    limit: Math.min(int('limit') ?? 50, 200),
  };
}

// ─── 챗봇 ────────────────────────────────────────────────────
/**
 * 대화 기록. **길이를 여기서 막습니다** — 클라이언트가 보내는 그대로 모델에
 * 실리므로, 상한이 없으면 남의 브라우저에서 수십만 자를 보내 토큰을 태울 수
 * 있습니다. 오래된 턴은 클라이언트가 잘라서 보냅니다.
 */
export const chatInputSchema = z.object({
  turns: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        text: z.string().trim().min(1).max(4000),
      }),
    )
    .min(1, '보낼 메시지를 써 주세요')
    .max(24, '대화가 너무 길어졌어요. 새로고침한 뒤 다시 물어봐 주세요')
    // 대화는 사용자 말로 끝나야 합니다. 조수 말로 끝나면 모델이 답할 차례가
    // 아니라서 빈 응답이 돌아옵니다.
    .refine((t) => t[t.length - 1]?.role === 'user', {
      message: '마지막 메시지는 사용자 차례여야 해요',
    }),
  /**
   * 사용자의 기준점 — 파인더가 떠 있을 때만 옵니다 (내 위치 또는 지도 기준점).
   * 오락실 도구가 거리를 재는 데만 쓰고, 저장하지도 모델에 보내지도 않습니다 (lib/chat-tools.ts).
   */
  near: z
    .object({
      lat: z.number().min(-90).max(90),
      lng: z.number().min(-180).max(180),
    })
    .nullish(),
});

/** zod 이슈를 "필드: 메시지" 문자열 배열로 평탄화 */
export function formatIssues(error: z.ZodError): string[] {
  // 필드 이름(`body:` · `waitCount:`)을 앞에 붙이지 않습니다. 이 배열은 화면에 그대로
  // 뜨는데(PostForm · ArcadeForm · ChartComments 가 `data.details` 를 먼저 봅니다), 문구가
  // 이미 "제목을 …" 처럼 칸 이름을 담고 있어 내부 이름은 읽는 사람에게 소음입니다
  // (docs/DESIGN-GUIDE.md §2-1). 어느 칸인지가 필요한 곳은 issueFields 를 씁니다.
  return error.issues.map((i) => i.message);
}

/** 문제가 난 칸의 이름(최상위 키). formatIssues 와 같은 순서 — 가입 단계 되돌리기 등에 씁니다 */
export function issueFields(error: z.ZodError): string[] {
  return error.issues.map((i) => String(i.path[0] ?? ''));
}

/** 반경(km)을 MAX_QUERY_RADIUS_KM 이하로 */
function clampRadius(km: number | null): number | null {
  return km === null ? null : Math.min(km, MAX_QUERY_RADIUS_KM);
}

/** 쿼리스트링 → listArcades 파라미터 */
export function parseListQuery(searchParams: URLSearchParams) {
  const num = (key: string): number | null => {
    const raw = searchParams.get(key);
    if (raw === null || raw.trim() === '') return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  };

  const machineIds = (searchParams.get('machines') ?? '')
    .split(',')
    .map((s) => Number(s.trim()))
    .filter(isDbId);

  return {
    q: searchParams.get('q'),
    machineIds: machineIds.length ? machineIds : null,
    lat: num('lat'),
    lng: num('lng'),
    // 5km 넘는 반경은 받지 않습니다 — 넘겨 오면 상한(반경 + 여유)으로 줄입니다 (lib/geo.ts).
    // 0 이하는 기존처럼 그대로 넘겨 SQL 이 무시하게 둡니다.
    radiusKm: clampRadius(num('radius')),
  };
}

// ─── 운영 알림 (Grafana 웹훅 · 관리자 푸시 구독) ──────────────────
/**
 * Grafana 알림 웹훅 본문 중 우리가 쓰는 것만. 나머지 칸(receiver · groupKey · message 등)은 버립니다.
 *
 * 여기서 길이를 막는 이유는 토큰이 있어도 본문을 그대로 믿지 않기 위해서입니다 — 이 값들이
 * 표에 저장되고 Gemini 요청에 실립니다(lib/ops-alert-input.ts 가 한 번 더 줄입니다).
 * 라벨 · 설명은 키 수가 아니라 값의 길이만 여기서 봅니다. 수는 정규화할 때 자릅니다.
 */
const grafanaAlertSchema = z.object({
  status: z.enum(['firing', 'resolved']),
  labels: z.record(z.string().max(200), z.string().max(2000)).default({}),
  annotations: z.record(z.string().max(200), z.string().max(4000)).default({}),
  startsAt: z.string().min(1).max(64),
  endsAt: z.string().max(64).optional(),
  generatorURL: z.string().max(2000).optional(),
  fingerprint: z.string().trim().min(1).max(200),
  // 규칙이 평가한 값 — 데이터 소스 관리 규칙이나 시험 알림에는 없습니다
  values: z.record(z.string().max(100), z.number().nullable()).nullable().optional(),
});

export const grafanaWebhookSchema = z.object({
  alerts: z.array(grafanaAlertSchema).min(1, '알림이 없습니다').max(100, '알림이 너무 많습니다'),
});
export type GrafanaWebhook = z.output<typeof grafanaWebhookSchema>;
export type GrafanaAlert = GrafanaWebhook['alerts'][number];

/**
 * 브라우저가 준 푸시 구독(`PushSubscription.toJSON()`). 주소는 알려진 브라우저 푸시 서버만 —
 * 다른 주소를 받으면 우리 서버가 그 주소로 요청을 보내는 통로가 됩니다 (isKnownPushEndpoint).
 */
export const pushSubscriptionSchema = z.object({
  endpoint: z
    .string()
    .trim()
    .max(1000)
    .refine(isKnownPushEndpoint, { message: '브라우저 푸시 서버의 주소가 아닙니다' }),
  keys: z.object({
    p256dh: z.string().trim().min(1).max(200),
    auth: z.string().trim().min(1).max(100),
  }),
});
export type PushSubscriptionInput = z.output<typeof pushSubscriptionSchema>;

// ─── 신고 · 차단 · 관리 (db/migrate-083) ─────────────────────
const reportTarget = z.enum(REPORT_TARGETS);
const positiveInt = z.number().int().positive().max(2_147_483_647);

/** POST /api/content-reports — 글 · 댓글 · 리뷰 · 채보 평가 신고 */
export const contentReportInputSchema = z.object({
  targetType: reportTarget,
  targetId: positiveInt,
  reason: z.enum(REPORT_REASONS),
  detail: z.string().trim().max(REPORT_DETAIL_MAX, `설명은 ${REPORT_DETAIL_MAX}자까지 쓸 수 있어요`).nullish(),
});

/** 신고 대상 종류 — 경로 /api/admin/reports/:targetType/:targetId 의 앞 칸 */
export const reportTargetSchema = reportTarget;

/** PATCH /api/ops/alerts — 지금 바꿀 수 있는 것은 '모두 읽음' 하나 (2026-11-30 에 PUT /api/ops/alerts/read 에서 옮김) */
export const opsAlertsPatchSchema = z.object({ read: z.literal(true, { message: '바꿀 것을 {"read": true} 로 알려 주세요' }) });

/** PATCH /api/admin/reports/:targetType/:targetId — 한 대상에 모인 신고 처리 (2026-11-29 에 PUT {targetType, targetId, action} 에서 옮김) */
export const reportResolveSchema = z.object({
  action: z.enum(['delete', 'dismiss']),
});

/** PUT /api/admin/players/:id/suspension — days 가 null 이면 무기한 */
export const suspendInputSchema = z.object({
  days: z.number().int().min(1).max(3650).nullable(),
  reason: z.string().trim().max(200, '사유는 200자까지 쓸 수 있어요').nullish(),
});

/** PATCH /api/admin/guesses/:arcadeId/:machineId — AI 추정 처리 (2026-11-29 에 PUT {arcadeId, machineId} 에서 옮김). 버리기는 DELETE */
export const guessResolveSchema = z.object({ action: z.literal('approve') });

// ─── 오락실 정보 고침 제보 (migrate-087) ─────────────────────
// arcadeId 는 경로(/api/arcades/:id/info-reports)에서 오므로 본문에 받지 않습니다.
export const arcadeInfoReportInputSchema = z
  .object({
    kind: z.enum(ARCADE_INFO_KINDS, { message: '무엇이 다른지 골라 주세요' }),
    hoursText: boundedOptionalText(INFO_HOURS_MAX, '영업시간은'),
    detail: boundedOptionalText(INFO_DETAIL_MAX, '설명은'),
  })
  // 종류에 맞지 않는 칸은 버리고, 꼭 필요한 칸이 비면 할 일을 알려 줍니다 (DB CHECK 에 닿기 전에)
  .superRefine((v, ctx) => {
    const need = infoFieldsOf(v.kind);
    if (need.hours && v.hoursText === null) {
      ctx.addIssue({ code: 'custom', path: ['hoursText'], message: '영업시간을 적어 주세요. 예: 매일 12:00~24:00' });
    }
    if (need.detail === 'required' && v.detail === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['detail'],
        message: v.kind === 'moved' ? '옮긴 곳을 적어 주세요. 예: 같은 건물 2층' : '무엇이 다른지 적어 주세요',
      });
    }
  })
  .transform((v) => ({ ...v, hoursText: infoFieldsOf(v.kind).hours ? v.hoursText : null }));

/** 관리자 검수 — 승인할 때 영업시간 문장을 다듬어 넣을 수 있습니다 */
/** PATCH /api/admin/info-reports/:id (2026-11-29 에 PUT {id, …} 에서 옮김) */
export const arcadeInfoResolveSchema = z.object({
  action: z.enum(['apply', 'dismiss']),
  hoursText: boundedOptionalText(INFO_HOURS_MAX, '영업시간은'),
});

/** POST /api/usage/views — 화면에 머문 시간 (이용 통계 · migrate-089). 주소는 목록에 있는 것만 셉니다 (lib/usage-stats.ts) */
export const usageViewSchema = z.object({
  page: z.string().min(1).max(200),
  // 브라우저가 30분 넘게 보내지 않지만, 서버도 한 번 더 자릅니다 (DWELL_MAX_MS)
  ms: z.number().int().min(0).max(24 * 3_600_000),
  view: z.boolean(),
});
