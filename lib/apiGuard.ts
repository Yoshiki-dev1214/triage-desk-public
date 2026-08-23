import { NextRequest, NextResponse } from "next/server";
import { kvIncr, kvPExpire } from "@/lib/kv";

// ブラウザからのクロスサイト呼び出しを拒否する。悪意あるサイトに埋め込まれた
// スクリプトが訪問者のブラウザ経由でこのAPIを叩くと、訪問者ごとに別IPになるため
// IPレート制限だけでは防げない。Originはブラウザが偽装できないヘッダなので、
// ここで同一ホストであることを検証する（Originを送らないcurl等はレート制限で扱う）。
export function validateSameOriginRequest(
  request: NextRequest
): NextResponse | null {
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  if (origin && host) {
    let originHost: string | null;
    try {
      originHost = new URL(origin).host;
    } catch {
      originHost = null;
    }
    if (originHost !== host) {
      return NextResponse.json(
        { error: "許可されていないオリジンからのリクエストです" },
        { status: 403 }
      );
    }
  }
  return null;
}

export function extractClientIp(request: NextRequest): string {
  return (
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown"
  );
}

// インメモリの簡易レート制限。サーバーレス関数のインスタンスごとに独立し、
// コールドスタートでリセットされるため厳密な制限ではないが、
// 同一IPからの短時間の連打を弾く目的には十分。
export function createRateLimiter(
  maxRequests: number,
  windowMs: number,
  maxLogEntries = 1000
) {
  const requestLog = new Map<string, number[]>();

  return function isRateLimited(ip: string): boolean {
    const now = Date.now();

    // 多数の異なるIPからアクセスされてもMapが際限なく成長しないよう、
    // 一定サイズを超えたらウィンドウ外の古いエントリを掃除する。
    if (requestLog.size >= maxLogEntries) {
      for (const [key, log] of requestLog) {
        if (log.every((t) => now - t >= windowMs)) {
          requestLog.delete(key);
        }
      }
    }

    const timestamps = (requestLog.get(ip) ?? []).filter(
      (t) => now - t < windowMs
    );

    if (timestamps.length >= maxRequests) {
      requestLog.set(ip, timestamps);
      return true;
    }

    timestamps.push(now);
    requestLog.set(ip, timestamps);
    return false;
  };
}

// サーバーレス関数のインスタンスをまたいで共有される必要があるレート制限用。
// KV上のカウンタを固定ウィンドウ方式でインクリメントし、ウィンドウの先頭でTTLを張る。
// createRateLimiter（インメモリ版）と異なり、入居者チャットのようにトークン単位/
// 複数インスタンスにまたがって効かせたい場合に使う。
export function createKvRateLimiter(
  routeName: string,
  maxRequests: number,
  windowMs: number
) {
  return async function isRateLimited(key: string): Promise<boolean> {
    const redisKey = `ratelimit:${routeName}:${key}`;
    const count = await kvIncr(redisKey);
    if (count === 1) {
      await kvPExpire(redisKey, windowMs);
    }
    return count > maxRequests;
  };
}

const DAILY_WINDOW_MS = 24 * 60 * 60 * 1000;

// IP/token単位のレート制限だけでは、多数の異なるIPやtoken（分散した連打・
// 漏洩トークンの長時間利用など）から呼ばれた場合に総コストの歯止めにならない。
// Claude APIを呼び出すendpointごとに、budget名単位で1日の総呼び出し回数を
// キャップすることで、レート制限をすり抜けても最終的な課金上限を保証する。
export function createDailyBudgetLimiter(budgetName: string, dailyLimit: number) {
  return async function isOverDailyBudget(): Promise<boolean> {
    const today = new Date().toISOString().slice(0, 10);
    const key = `budget:${budgetName}:${today}`;
    const count = await kvIncr(key);
    if (count === 1) {
      await kvPExpire(key, DAILY_WINDOW_MS);
    }
    return count > dailyLimit;
  };
}
