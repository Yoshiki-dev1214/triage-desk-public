import { describe, expect, it, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { proxy, config } from "./proxy";

const ORIGINAL_ENV = { ...process.env };

function basicAuthHeader(user: string, pass: string): string {
  return "Basic " + Buffer.from(`${user}:${pass}`).toString("base64");
}

function makeRequest(headers: Record<string, string> = {}): NextRequest {
  return new NextRequest("https://example.com/", { headers: new Headers(headers) });
}

describe("staff auth proxy", () => {
  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it("STAFF_USERNAME/STAFF_PASSWORDが未設定なら503でフェイルクローズする", async () => {
    delete process.env.STAFF_USERNAME;
    delete process.env.STAFF_PASSWORD;

    const res = proxy(makeRequest());
    expect(res.status).toBe(503);
  });

  it("Authorizationヘッダがない場合は401を返す", async () => {
    process.env.STAFF_USERNAME = "admin";
    process.env.STAFF_PASSWORD = "hunter2";

    const res = proxy(makeRequest());
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain("Basic");
  });

  it("誤った認証情報の場合は401を返す", async () => {
    process.env.STAFF_USERNAME = "admin";
    process.env.STAFF_PASSWORD = "hunter2";

    const res = proxy(
      makeRequest({ authorization: basicAuthHeader("admin", "wrong") })
    );
    expect(res.status).toBe(401);
  });

  it("正しい認証情報の場合は通す（next()相当）", async () => {
    process.env.STAFF_USERNAME = "admin";
    process.env.STAFF_PASSWORD = "hunter2";

    const res = proxy(
      makeRequest({ authorization: basicAuthHeader("admin", "hunter2") })
    );
    expect(res.status).toBe(200);
  });

  describe("matcherの境界（Staff領域とTenant/Cron領域の分離）", () => {
    it("/api/triageと/api/replyがStaff Basic認証の対象に含まれる", () => {
      expect(config.matcher).toContain("/api/triage");
      expect(config.matcher).toContain("/api/reply");
    });

    it("/、/api/staff/*に加え、Staff認証対象は/api/triageと/api/replyのみに限定される", () => {
      expect(config.matcher).toEqual([
        "/",
        "/api/staff/:path*",
        "/api/triage",
        "/api/reply",
      ]);
    });

    it("Tenant側（/chat/*、/api/chat/*）がmatcherに含まれない", () => {
      for (const pattern of config.matcher) {
        expect(pattern.startsWith("/chat")).toBe(false);
        expect(pattern.startsWith("/api/chat")).toBe(false);
      }
    });

    it("Cron側（/api/cron/*）がmatcherに含まれない", () => {
      for (const pattern of config.matcher) {
        expect(pattern.startsWith("/api/cron")).toBe(false);
      }
    });
  });

  describe("認証未設定時、Staff対象endpointは一律fail-closedになる（/api/triage・/api/replyを含む）", () => {
    afterEach(() => {
      process.env = { ...ORIGINAL_ENV };
    });

    it.each(["/", "/api/staff/cases", "/api/triage", "/api/reply"])(
      "%s はSTAFF_USERNAME/STAFF_PASSWORD未設定時に503を返す",
      (path) => {
        delete process.env.STAFF_USERNAME;
        delete process.env.STAFF_PASSWORD;

        const res = proxy(
          new NextRequest(`https://example.com${path}`, {
            headers: new Headers(),
          })
        );
        expect(res.status).toBe(503);
      }
    );
  });

  describe("正しい認証情報で/api/triage・/api/replyも通過できる", () => {
    it.each(["/api/triage", "/api/reply"])(
      "%s は正しいBasic認証情報で200相当を返す",
      (path) => {
        process.env.STAFF_USERNAME = "admin";
        process.env.STAFF_PASSWORD = "hunter2";

        const res = proxy(
          new NextRequest(`https://example.com${path}`, {
            headers: new Headers({
              authorization: basicAuthHeader("admin", "hunter2"),
            }),
          })
        );
        expect(res.status).toBe(200);
      }
    );
  });
});
