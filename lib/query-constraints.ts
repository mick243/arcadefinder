/**
 * 탐색 트리거 문장에서 **제약**을 뽑아냅니다.
 *
 * "짱오락실 서울대점에 펌프 대기가 많은데 가까운 오락실 찾아줘" 같은 문장은
 * 의도 판별(chat-types.ts)로 우선순위 폼에 도착하는데, 폼 흐름은 문장을
 * 버립니다. 그러면 문장에 담긴 세 가지 — 어느 기종인지, 지금 어디에 있는지,
 * 그곳을 빼야 한다는 것 — 가 전부 사라지고, 거리 1순위 탐색은 **지금 있는
 * 바로 그곳**을 1위로 올립니다. 여기서 그 제약을 건져 탐색에 넘깁니다.
 *
 * 문장에 언급된 오락실은 "사용자가 지금 있는 곳"으로 봅니다 — 기준점으로
 * 삼고 결과에서는 뺍니다. 오인식일 수 있으므로 화면(ChatBot)이 이 판단을
 * 보여 주고 끌 수 있게 합니다.
 *
 * 순수 함수만 둡니다 — 클라이언트 번들에 들어갑니다 (lib/recommend.ts 와
 * 같은 규칙).
 */

import { machineTerms, matchMachines } from './machine-aliases';
import type { Arcade, Machine } from './types';

/** 문장에 언급된 오락실 — 탐색의 기준점이자 제외 대상 */
export interface MentionedArcade {
  id: number;
  name: string;
  lat: number;
  lng: number;
}

/** 문장에 적힌 지역을 지역 검색으로 찾은 곳 — 탐색의 기준점 (빼지는 않습니다) */
export interface MentionedPlace {
  name: string;
  lat: number;
  lng: number;
}

export interface ChatConstraints {
  arcade: MentionedArcade | null;
  /** 문장에 언급된 기종. 비어 있으면 기종 제약 없음 */
  machineIds: number[];
  /** 위 기종들의 축약명 — 말풍선에 그대로 적습니다 */
  machineNames: string[];
  /** 문장에서 지역 이름으로 보이는 부분 ("홍대 사볼" 의 '홍대'). 없으면 null */
  placeQuery: string | null;
  /**
   * placeQuery 를 지역 검색으로 찾은 곳. 추출은 순수 함수라 여기서는 늘 null 이고,
   * 화면(ChatBot)이 /api/places 로 찾아 채웁니다.
   */
  place: MentionedPlace | null;
}

/** 이름·문장을 같은 꼴로 — 대소문자와 띄어쓰기는 사람마다 다릅니다 */
const norm = (s: string): string => s.toLowerCase().replace(/\s+/g, '');

/**
 * 이 말들로 **시작하는** 매칭은 그만큼을 넘어서야 인정합니다.
 *
 * "오락실"은 탐색 문장 거의 전부에 들어 있어서, '오락실나라' 같은 상호가
 * "오락실 나가서" 에 걸립니다. 잘못 걸리면 그 오락실이 결과에서 빠지므로
 * (없는 곳을 안 빼는 것보다 있는 곳을 빼는 쪽이 훨씬 나쁩니다) 보수적으로
 * 잡습니다.
 */
const GENERIC_STARTS = ['오락실', '아케이드', '게임센터', '게임장', '게임', '겜'];

/** 이보다 짧은 일치는 우연입니다 */
const MIN_MATCH = 4;

/**
 * 상호 앞부분이 문장에 얼마나 들어 있는지 (글자 수, 없으면 0).
 *
 * 접두 매칭인 이유: 사람은 상호를 앞에서부터 적고 뒤(지점명)를 줄입니다 —
 * "짱오락실 서울대입구점"을 "짱오락실 서울대점"으로 쓰지, "오락실입구점"
 * 으로 쓰지는 않습니다.
 */
function prefixScore(name: string, sentence: string): number {
  const n = norm(name);
  for (let len = n.length; len >= MIN_MATCH; len--) {
    const prefix = n.slice(0, len);
    if (!sentence.includes(prefix)) continue;
    // 일치가 일반 명사를 살짝 넘는 정도면 상호를 알아본 게 아닙니다.
    const generic = GENERIC_STARTS.find((g) => prefix.startsWith(g));
    if (generic && len < generic.length + 2) return 0;
    return len;
  }
  return 0;
}

/**
 * 지점명 보너스 — 같은 상호의 지점들을 가릅니다.
 *
 * 뒤쪽 토큰("서울대입구점")도 접두로 봅니다. 꼬리의 '점'은 사람이 흔히
 * 떼거나 붙이므로 떼고 비교합니다 ("서울대점" ↔ "서울대입구점" → "서울대").
 */
function branchBonus(name: string, sentence: string): number {
  let bonus = 0;
  for (const raw of name.toLowerCase().split(/\s+/).slice(1)) {
    const token = norm(raw).replace(/점$/, '');
    for (let len = token.length; len >= 2; len--) {
      if (sentence.includes(token.slice(0, len))) {
        bonus += len;
        break;
      }
    }
  }
  return bonus;
}

/**
 * 문장이 가리키는 오락실 하나. 확신이 없으면 null 입니다 —
 * 최고점이 여럿이면(같은 이름의 지점들 등) 아무나 빼느니 아무도 안 뺍니다.
 */
export function findMentionedArcade(text: string, arcades: Arcade[]): MentionedArcade | null {
  const sentence = norm(text);
  if (sentence === '') return null;

  let best: Arcade | null = null;
  let bestPrimary = 0;
  let bestBonus = 0;
  let tied = false;

  for (const arcade of arcades) {
    const primary = prefixScore(arcade.name, sentence);
    if (primary === 0 || primary < bestPrimary) continue;
    const bonus = branchBonus(arcade.name, sentence);
    if (primary > bestPrimary || bonus > bestBonus) {
      best = arcade;
      bestPrimary = primary;
      bestBonus = bonus;
      tied = false;
    } else if (bonus === bestBonus && arcade.id !== best?.id) {
      tied = true;
    }
  }

  if (!best || tied) return null;
  return { id: best.id, name: best.name, lat: best.lat, lng: best.lng };
}

/**
 * 문장에 언급된 기종들. 정식 명칭·축약명·별칭('PIU' · '투덱') 어느 쪽이 있어도 잡습니다
 * (lib/machine-aliases.ts).
 */
export function findMentionedMachines(text: string, machines: Machine[]): Machine[] {
  return matchMachines(text, machines);
}

// ─── 지역 이름 ───────────────────────────────────────────────

/**
 * 낱말 끝에 붙어 오는 위치 말 — 떼고 남는 쪽이 지역 이름입니다 ("홍대근처에" → "홍대").
 * 긴 것부터 뗍니다. '로'·'의' 처럼 지명의 끝 글자와 겹치는 조사는 넣지 않습니다
 * — '종로'·'구로' 가 '종'·'구' 가 됩니다.
 */
const PLACE_SUFFIXES = [
  '근처에서', '근처에', '근처', '주변에서', '주변에', '주변', '부근에', '부근', '인근에', '인근',
  '쪽에서', '쪽에', '쪽', '에서', '에',
];

/** 지역이 아닌 낱말 — 이것만 남으면 지역을 말하지 않은 문장입니다 */
const NON_PLACE_WORDS = new Set([
  '내', '나', '저', '우리', '여기', '거기', '어디', '지금', '오늘', '내일', '주말', '좀', '그냥',
  '가장', '제일', '곳', '데', '거', '것', '수', '혼자', '친구', '동네', '집',
  '대기', '줄', '사람', '컨디션', '상태', '기체', '발판', '버튼', '플레이', '게임', '리듬게임',
  '영업시간', '시간', '가격', '요금', '신곡', '채보', '곡', '대회',
]);

/** 이렇게 시작하는 낱말은 행동·상태 말입니다 ("찾아줘", "있는", "가까운", "할만한", "어때") */
const NON_PLACE_STEMS = [
  '찾', '추천', '알려', '골라', '탐색', '있', '없', '갈', '가볼', '가고', '가까', '할', '하고', '해',
  '보여', '말해', '부탁', '어때', '어떤', '어떻', '몇',
];

/**
 * 이렇게 끝나는 낱말은 꾸미는 말·서술어입니다 ("적은", "좋은", "할만한", "나가서").
 * '서' 하나로 끝나는 것은 넣지 않습니다 — '강서' 가 걸립니다.
 */
const NON_PLACE_ENDINGS = /(은|는|을|를|한|던|고|게|다|요|까|야|아서|어서|해서|가서|와서|면서)$/;

/**
 * 지역도 상호도 아닌 **군말**인가 — 장소 말(오락실) · 위치 말(근처) · 행동·꾸밈 말(찾아줘 · 있는).
 *
 * 파인더 검색칸이 "지명 해석에서 빠진 낱말" 중 상호 조각만 골라낼 때 씁니다
 * (lib/finder-search.ts nameHints). '서울대입구 오락실' 의 '오락실' 은 상호 조각이 아닙니다.
 */
export function isFillerToken(raw: string): boolean {
  const token = raw.toLowerCase();
  if (token === '') return true;
  if (GENERIC_STARTS.includes(token)) return true;
  if (PLACE_SUFFIXES.includes(token)) return true;
  if (NON_PLACE_WORDS.has(token)) return true;
  if (NON_PLACE_STEMS.some((s) => token.startsWith(s))) return true;
  return NON_PLACE_ENDINGS.test(token);
}

/**
 * 탐색 문장에서 **지역 이름**으로 보이는 부분 — "홍대 근처에 사볼 있는 오락실" 의 '홍대'.
 *
 * 2026-10-26 베타 QA 에서 "홍대 근처에 사볼 있는 오락실" 이 홍대를 버리고 지금 지도
 * 기준으로 찾았습니다. 지역은 이 앱에 사전이 없으므로(오락실·기종과 달리) **지역이 아닌
 * 말을 지우고 남는 것**을 지역으로 봅니다 — 장소 말(오락실), 기종 이름, 위치 말(근처),
 * 행동·꾸밈 말(찾아줘·있는·적은). 남은 것은 지역 검색(/api/places)에 물어보고, 못 찾으면
 * 지역 없이 찾습니다. 그래서 여기서 틀려도 "엉뚱한 동네" 보다 "지역 없이" 쪽으로 물러섭니다.
 *
 * 한글이 없는 낱말(PIU 같은 영문 약칭)은 지역으로 보지 않습니다 — 지명은 한글로 씁니다.
 */
export function findPlaceQuery(text: string, machines: Machine[]): string | null {
  // 별칭도 기종 말이다 — '투덱' 이 지역 이름으로 넘어가 지역 검색에 실리면 안 된다.
  const terms = machines.flatMap(machineTerms);

  const kept: string[] = [];
  for (const raw of text.split(/[\s,.!?~·]+/)) {
    let token = raw.toLowerCase();
    if (token === '') continue;
    if (GENERIC_STARTS.some((g) => g.length >= 2 && token.includes(g))) continue;
    if (terms.some((t) => token.includes(t))) continue;
    const suffix = PLACE_SUFFIXES.find((s) => token.endsWith(s) && token.length > s.length);
    if (suffix) token = token.slice(0, -suffix.length);
    if (PLACE_SUFFIXES.includes(token)) continue;
    if (!/[가-힣]/.test(token) || token.length < 2) continue;
    if (NON_PLACE_WORDS.has(token)) continue;
    if (NON_PLACE_STEMS.some((s) => token.startsWith(s))) continue;
    if (NON_PLACE_ENDINGS.test(token)) continue;
    kept.push(token);
  }

  const query = kept.join(' ');
  return query.length >= 2 ? query : null;
}

export function extractConstraints(
  text: string,
  arcades: Arcade[],
  machines: Machine[],
): ChatConstraints {
  const mentioned = findMentionedMachines(text, machines);
  const arcade = findMentionedArcade(text, arcades);
  return {
    arcade,
    machineIds: mentioned.map((m) => m.id),
    machineNames: mentioned.map((m) => m.shortName),
    // 오락실을 짚었으면 그곳이 기준점이다 — 상호의 나머지("서울대입구점")를 지역으로 또 찾지 않는다.
    placeQuery: arcade ? null : findPlaceQuery(text, machines),
    place: null,
  };
}
