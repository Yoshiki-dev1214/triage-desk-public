import { NextRequest, NextResponse } from "next/server";
import {
  createKvRateLimiter,
  extractClientIp,
  validateSameOriginRequest,
} from "@/lib/apiGuard";
import { getCase, listMessages, resolveReturnToken } from "@/lib/kv";

export const runtime = "nodejs";

// ポーリング用のGETなのでClaude呼び出しがなく、書き込み系エンドポイントより緩めにする。
const RATE_LIMIT_MAX_REQUESTS = 30;
const RATE_LIMIT_WINDOW_MS = 60_000;

const isRateLimited = createKvRateLimiter(
  "chat-poll",
  RATE_LIMIT_MAX_REQUESTS,
  RATE_LIMIT_WINDOW_MS
);

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ token: string }> }
) {
  const originError = validateSameOriginRequest(request);
  if (originError) return originError;

  const { token } = await params;

  const ip = extractClientIp(request);
  if (await isRateLimited(`${ip}:${token}`)) {
    return NextResponse.json(
      { error: "リクエストが多すぎます。しばらく待ってから再度お試しください" },
      { status: 429 }
    );
  }

  const caseId = await resolveReturnToken(token);
  if (!caseId) {
    return NextResponse.json({ error: "セッションが見つかりません" }, { status: 404 });
  }

  const triageCase = await getCase(caseId);
  if (!triageCase) {
    return NextResponse.json({ error: "セッションが見つかりません" }, { status: 404 });
  }

  const messages = await listMessages(caseId);

  // returnTokenはURL/localStorageにトークンとして既に保持されているため、
  // ポーリングのたびにレスポンスへ再掲する必要はない。
  const caseWithoutToken = { ...triageCase, returnToken: undefined };

  return NextResponse.json({ case: caseWithoutToken, messages });
}
