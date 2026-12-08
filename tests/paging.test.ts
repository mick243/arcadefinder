import { describe, expect, it } from 'vitest';
import { pageMeta, parsePaging } from '@/lib/paging';

/** 쪽 나누기 규칙 (lib/paging.ts · 2026-11-30) — 모든 쪽 나눈 목록이 같은 이름 · 같은 모양 */

const sp = (q: string) => new URLSearchParams(q);
const opts = { defaultLimit: 20, maxLimit: 100 };

describe('parsePaging', () => {
  it('limit · offset 을 그대로 받는다', () => {
    expect(parsePaging(sp('limit=30&offset=60'), opts)).toEqual({ limit: 30, offset: 60 });
  });
  it('limit 은 상한까지, 없거나 이상하면 기본값', () => {
    expect(parsePaging(sp('limit=999'), opts).limit).toBe(100);
    for (const bad of ['', 'limit=0', 'limit=-5', 'limit=abc', 'limit=1.5']) expect(parsePaging(sp(bad), opts).limit, bad).toBe(20);
  });
  it('offset 은 0 이상의 정수만 — 아니면 0 (목록 화면은 늘 떠야 한다)', () => {
    for (const bad of ['', 'offset=-1', 'offset=abc', 'offset=2.5']) expect(parsePaging(sp(bad), opts).offset, bad).toBe(0);
  });
});

describe('pageMeta', () => {
  it('받은 수로 다음 쪽이 있는지 정한다', () => {
    expect(pageMeta({ limit: 20, offset: 0 }, 45, 20)).toEqual({ limit: 20, offset: 0, total: 45, hasMore: true });
    expect(pageMeta({ limit: 20, offset: 40 }, 45, 5)).toEqual({ limit: 20, offset: 40, total: 45, hasMore: false });
    expect(pageMeta({ limit: 20, offset: 100 }, 45, 0).hasMore).toBe(false);
  });
});
