import { describe, expect, it, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const kvState = new Map<string, number>();

vi.mock("@/lib/kv", () => ({
  kvIncr: vi.fn(async (key: string) => {
    const next = (kvState.get(key) ?? 0) + 1;
    kvState.set(key, next);
    return next;
  }),
  kvPExpire: vi.fn(async () => {}),
}));

import {
  createDailyBudgetLimiter,
  createKvRateLimiter,
  createRateLimiter,
  extractClientIp,
  validateSameOriginRequest,
} from "@/lib/apiGuard";

function makeRequest(headers: Record<string, string>): NextRequest {
  return new NextRequest("https://example.com/api/staff/cases", {
    headers: new Headers(headers),
  });
}

describe("validateSameOriginRequest", () => {
  it("同一オリジンのリクエストは通す", () => {
    const req = makeRequest({
      origin: "https://example.com",
      host: "example.com",
    });
    expect(validateSameOriginRequest(req)).toBeNull();
  });

  it("Originヘッダがない場合は通す（curl等）", () => {
    const req = makeRequest({ host: "example.com" });
    expect(validateSameOriginRequest(req)).toBeNull();
  });

  it("異なるオリジンからのリクエストは403で拒否する", async () => {
    const req = makeRequest({
      origin: "https://evil.example",
      host: "example.com",
    });
    const res = validateSameOriginRequest(req);
    expect(res).not.toBeNull();
    expect(res?.status).toBe(403);
  });

  it("不正なOriginヘッダは403で拒否する", () => {
    const req = makeRequest({ origin: "not-a-url", host: "example.com" });
    const res = validateSameOriginRequest(req);
    expect(res?.status).toBe(403);
  });
});

describe("extractClientIp", () => {
  it("x-forwarded-forの先頭IPを返す", () => {
    const req = makeRequest({ "x-forwarded-for": "1.2.3.4, 5.6.7.8" });
    expect(extractClientIp(req)).toBe("1.2.3.4");
  });

  it("ヘッダがなければunknownを返す", () => {
    const req = makeRequest({});
    expect(extractClientIp(req)).toBe("unknown");
  });
});

describe("createRateLimiter", () => {
  it("上限内のリクエストは制限されない", () => {
    const isRateLimited = createRateLimiter(3, 60_000);
    expect(isRateLimited("1.1.1.1")).toBe(false);
    expect(isRateLimited("1.1.1.1")).toBe(false);
    expect(isRateLimited("1.1.1.1")).toBe(false);
  });

  it("上限を超えると制限される", () => {
    const isRateLimited = createRateLimiter(2, 60_000);
    expect(isRateLimited("2.2.2.2")).toBe(false);
    expect(isRateLimited("2.2.2.2")).toBe(false);
    expect(isRateLimited("2.2.2.2")).toBe(true);
  });

  it("IPごとに独立してカウントする", () => {
    const isRateLimited = createRateLimiter(1, 60_000);
    expect(isRateLimited("3.3.3.3")).toBe(false);
    expect(isRateLimited("4.4.4.4")).toBe(false);
  });
});

describe("createKvRateLimiter", () => {
  beforeEach(() => {
    kvState.clear();
  });

  it("上限を超えるとtrueを返す", async () => {
    const isRateLimited = createKvRateLimiter("test-route", 2, 60_000);
    expect(await isRateLimited("key-a")).toBe(false);
    expect(await isRateLimited("key-a")).toBe(false);
    expect(await isRateLimited("key-a")).toBe(true);
  });

  it("キーごとに独立してカウントする", async () => {
    const isRateLimited = createKvRateLimiter("test-route-2", 1, 60_000);
    expect(await isRateLimited("key-b")).toBe(false);
    expect(await isRateLimited("key-c")).toBe(false);
  });
});

describe("createDailyBudgetLimiter", () => {
  beforeEach(() => {
    kvState.clear();
  });

  it("上限を超えるとtrueを返す", async () => {
    const isOverBudget = createDailyBudgetLimiter("test-budget", 2);
    expect(await isOverBudget()).toBe(false);
    expect(await isOverBudget()).toBe(false);
    expect(await isOverBudget()).toBe(true);
  });

  it("budget名ごとに独立してカウントする（endpoint間でキーが衝突しない）", async () => {
    const isOverBudgetA = createDailyBudgetLimiter("budget-a", 1);
    const isOverBudgetB = createDailyBudgetLimiter("budget-b", 1);
    expect(await isOverBudgetA()).toBe(false);
    expect(await isOverBudgetA()).toBe(true);
    // budget-aが上限に達していてもbudget-bは独立してカウントされる
    expect(await isOverBudgetB()).toBe(false);
  });
});
