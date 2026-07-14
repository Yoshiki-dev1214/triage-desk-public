import { NextRequest, NextResponse } from "next/server";
import { createKvRateLimiter, validateSameOriginRequest } from "@/lib/apiGuard";
import { appendMessage, getCase, listMessages, putCase } from "@/lib/kv";
import type { ChatMessage } from "@/lib/types";

export const runtime = "nodejs";

const MAX_TEXT_LENGTH = 2000;
const RATE_LIMIT_MAX_REQUESTS = 30;
const RATE_LIMIT_WINDOW_MS = 60_000;

const isRateLimited = createKvRateLimiter(
  "staff-case-messages",
  RATE_LIMIT_MAX_REQUESTS,
  RATE_LIMIT_WINDOW_MS
);

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const originError = validateSameOriginRequest(request);
  if (originError) return originError;

  const { id } = await params;

  const triageCase = await getCase(id);
  if (!triageCase) {
    return NextResponse.json({ error: "案件が見つかりません" }, { status: 404 });
  }

  const messages = await listMessages(id);
  return NextResponse.json({ case: triageCase, messages });
}

// スタッフからの通常返信、または訪問・工事予定日の確定連絡を追記する。
// いずれもAI呼び出しは行わない（人間が内容を決めて送る操作のため）。
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const originError = validateSameOriginRequest(request);
  if (originError) return originError;

  const { id } = await params;

  if (await isRateLimited(id)) {
    return NextResponse.json(
      { error: "リクエストが多すぎます。しばらく待ってから再度お試しください" },
      { status: 429 }
    );
  }

  const triageCase = await getCase(id);
  if (!triageCase) {
    return NextResponse.json({ error: "案件が見つかりません" }, { status: 404 });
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

  const b = body as Record<string, unknown>;
  const isFinalization = b.scheduledDate !== undefined;

  let text: string;
  if (typeof b.text === "string" && b.text.trim().length > 0) {
    if (b.text.length > MAX_TEXT_LENGTH) {
      return NextResponse.json(
        { error: `メッセージは${MAX_TEXT_LENGTH}字以内で入力してください` },
        { status: 400 }
      );
    }
    text = b.text;
  } else if (isFinalization && typeof b.scheduledDate === "string") {
    text = `訪問日は${b.scheduledDate}に決定しました。よろしくお願いいたします。`;
  } else {
    return NextResponse.json(
      { error: "text は必須の文字列です" },
      { status: 400 }
    );
  }

  if (isFinalization && typeof b.scheduledDate !== "string") {
    return NextResponse.json(
      { error: "scheduledDate が不正です" },
      { status: 400 }
    );
  }

  // スタッフが何らかの返信をした時点で、ダッシュボードの「要対応」バッジは
  // その案件については解消されたとみなす（次にエスカレーションが来れば再度trueになる）。
  const updatedCase: typeof triageCase = {
    ...triageCase,
    hasPendingEscalation: false,
    ...(isFinalization
      ? { scheduledDate: (b.scheduledDate as string) || undefined }
      : {}),
  };

  const message: ChatMessage = {
    id: crypto.randomUUID(),
    caseId: id,
    sender: "staff",
    text,
    sentAt: Date.now(),
    isScheduleFinalization: isFinalization,
  };
  await appendMessage(message);
  await putCase(updatedCase);

  return NextResponse.json({ message, case: updatedCase });
}
