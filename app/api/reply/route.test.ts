import { describe, expect, it, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const createMock = vi.hoisted(() => vi.fn());

vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    messages = { create: createMock };
  },
}));

const kvState = new Map<string, number>();
vi.mock("@/lib/kv", () => ({
  kvIncr: vi.fn(async (key: string) => {
    const next = (kvState.get(key) ?? 0) + 1;
    kvState.set(key, next);
    return next;
  }),
  kvPExpire: vi.fn(async () => {}),
}));

import { POST } from "@/app/api/reply/route";

function makeRequest(body: unknown, ip = "9.9.9.9"): NextRequest {
  return new NextRequest("https://example.com/api/reply", {
    method: "POST",
    headers: new Headers({
      "content-type": "application/json",
      "x-forwarded-for": ip,
    }),
    body: JSON.stringify(body),
  });
}

function toolUseMessage(reply: string) {
  return {
    content: [{ type: "tool_use", name: "record_reply", input: { reply } }],
  };
}

describe("POST /api/reply", () => {
  beforeEach(() => {
    createMock.mockReset();
    createMock.mockResolvedValue(toolUseMessage("返信文の下書きです"));
    kvState.clear();
  });

  it("制限内のリクエストは200を返す", async () => {
    const res = await POST(makeRequest({ text: "エアコンが壊れました" }));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.reply).toBe("返信文の下書きです");
  });

  it("同一IPからの連打はレート制限を超えると429を返す", async () => {
    for (let i = 0; i < 5; i++) {
      const res = await POST(makeRequest({ text: "テスト" }, "1.1.1.1"));
      expect(res.status).toBe(200);
    }
    const res = await POST(makeRequest({ text: "テスト" }, "1.1.1.1"));
    expect(res.status).toBe(429);
  });

  it("IPが異なれば独立してレート制限がカウントされる", async () => {
    for (let i = 0; i < 5; i++) {
      await POST(makeRequest({ text: "テスト" }, "2.2.2.2"));
    }
    const res = await POST(makeRequest({ text: "テスト" }, "3.3.3.3"));
    expect(res.status).toBe(200);
  });

  it("レート制限のKVキーが他のendpoint（例：/api/triage）と衝突しない", async () => {
    for (let i = 0; i < 5; i++) {
      await POST(makeRequest({ text: "テスト" }, "4.4.4.4"));
    }
    expect(kvState.get("ratelimit:triage:4.4.4.4")).toBeUndefined();
    expect(kvState.get("ratelimit:reply:4.4.4.4")).toBe(5);
  });

  it("日次上限を超えるとClaude APIを呼ばずに429を返す", async () => {
    const limit = Number(process.env.REPLY_DAILY_CALL_LIMIT ?? 200);
    // レート制限（5/分/IP）に引っかからないよう、リクエストごとにIPを変える
    for (let i = 0; i < limit; i++) {
      const res = await POST(makeRequest({ text: "テスト" }, `ip-${i}`));
      expect(res.status).toBe(200);
    }
    const res = await POST(makeRequest({ text: "テスト" }, "final-ip"));
    expect(res.status).toBe(429);
    expect(createMock).toHaveBeenCalledTimes(limit);
  });
});
