import { NextRequest, NextResponse } from "next/server";
import {
  createKvRateLimiter,
  extractClientIp,
  validateSameOriginRequest,
} from "@/lib/apiGuard";
import { classifyComplaint, TriageClassificationError } from "@/lib/triage";

export const runtime = "nodejs";

const MAX_INPUT_LENGTH = 2000;
const RATE_LIMIT_MAX_REQUESTS = 5;
const RATE_LIMIT_WINDOW_MS = 60_000;

// インメモリ版(createRateLimiter)はサーバーレスインスタンスごとに独立するため、
// 複数インスタンスが立ち上がる高負荷時に実効上限が人数分に膨らみClaude API課金の
// 抜け道になる。ここはKV版で全インスタンス共有のIP単位制限にする。
const isRateLimited = createKvRateLimiter(
  "triage",
  RATE_LIMIT_MAX_REQUESTS,
  RATE_LIMIT_WINDOW_MS
);

export async function POST(request: NextRequest) {
  const originError = validateSameOriginRequest(request);
  if (originError) return originError;

  const ip = extractClientIp(request);

  if (await isRateLimited(ip)) {
    return NextResponse.json(
      { error: "リクエストが多すぎます。しばらく待ってから再度お試しください" },
      { status: 429 }
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "リクエストボディが不正なJSONです" },
      { status: 400 }
    );
  }

  const text = (body as { text?: unknown })?.text;

  if (typeof text !== "string" || text.trim().length === 0) {
    return NextResponse.json(
      { error: "text は必須の文字列です" },
      { status: 400 }
    );
  }

  if (text.length > MAX_INPUT_LENGTH) {
    return NextResponse.json(
      { error: `text は${MAX_INPUT_LENGTH}字以内で入力してください` },
      { status: 400 }
    );
  }

  try {
    const result = await classifyComplaint(text);
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof TriageClassificationError) {
      return NextResponse.json({ error: err.message }, { status: 502 });
    }
    throw err;
  }
}
