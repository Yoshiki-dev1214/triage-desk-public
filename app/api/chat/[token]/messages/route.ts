import { NextRequest, NextResponse } from "next/server";
import { createKvRateLimiter, validateSameOriginRequest } from "@/lib/apiGuard";
import {
  appendMessage,
  getCase,
  listMessages,
  putCase,
  resolveReturnToken,
} from "@/lib/kv";
import {
  ChatClassificationError,
  classifyChatMessage,
} from "@/lib/chatClassifier";
import type { ChatMessage } from "@/lib/types";

export const runtime = "nodejs";

const MAX_TEXT_LENGTH = 2000;
const RATE_LIMIT_MAX_REQUESTS = 5;
const RATE_LIMIT_WINDOW_MS = 60_000;

// 入居者のメッセージ送信はトークン単位でレート制限する。IP単位だと、同じ集合住宅の
// 共有回線（同一IP）にいる別入居者を巻き込んでしまい、逆に1つの漏洩トークンを
// IPを変えて連打された場合には防げないため、トークン単位が実態に合う。
const isRateLimited = createKvRateLimiter(
  "chat-message",
  RATE_LIMIT_MAX_REQUESTS,
  RATE_LIMIT_WINDOW_MS
);

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ token: string }> }
) {
  const originError = validateSameOriginRequest(request);
  if (originError) return originError;

  const { token } = await params;

  if (await isRateLimited(token)) {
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

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "リクエストボディが不正なJSONです" },
      { status: 400 }
    );
  }

  const { text, photoUrl } = body as { text?: unknown; photoUrl?: unknown };
  if (
    typeof text !== "string" ||
    text.trim().length === 0 ||
    text.length > MAX_TEXT_LENGTH
  ) {
    return NextResponse.json(
      { error: `メッセージは1文字以上${MAX_TEXT_LENGTH}字以内で入力してください` },
      { status: 400 }
    );
  }

  // photoUrlは/api/chat/[token]/photoが発行したVercel Blobの公開URLのみを受け付ける。
  // 任意の外部URLを紛れ込ませられないよう、ホスト名で検証する。
  let validatedPhotoUrl: string | undefined;
  if (photoUrl !== undefined) {
    if (typeof photoUrl !== "string") {
      return NextResponse.json({ error: "photoUrlが不正です" }, { status: 400 });
    }
    try {
      const host = new URL(photoUrl).host;
      if (!host.endsWith(".public.blob.vercel-storage.com")) {
        throw new Error("invalid host");
      }
      validatedPhotoUrl = photoUrl;
    } catch {
      return NextResponse.json({ error: "photoUrlが不正です" }, { status: 400 });
    }
  }

  const history = await listMessages(caseId);

  let classification;
  try {
    classification = await classifyChatMessage({
      initialComplaint: triageCase.text,
      history,
      newMessageText: text,
      hasPhoto: validatedPhotoUrl !== undefined,
    });
  } catch (err) {
    if (err instanceof ChatClassificationError) {
      return NextResponse.json({ error: err.message }, { status: 502 });
    }
    throw err;
  }

  const now = Date.now();
  const tenantMessage: ChatMessage = {
    id: crypto.randomUUID(),
    caseId,
    sender: "tenant",
    text,
    sentAt: now,
    photoUrl: validatedPhotoUrl,
    classification: {
      tier: classification.tier,
      requiresHuman: classification.requiresHuman,
      escalationReason: classification.escalationReason,
      keywordHit: classification.keywordHit,
    },
  };
  await appendMessage(tenantMessage);

  let aiMessage: ChatMessage | undefined;
  let updatedCase = triageCase;

  if (classification.tier === "escalate") {
    updatedCase = { ...triageCase, hasPendingEscalation: true };
  } else {
    aiMessage = {
      id: crypto.randomUUID(),
      caseId,
      sender: "ai",
      text: classification.replyText ?? "",
      sentAt: now + 1,
      isAutoReply: true,
    };
    await appendMessage(aiMessage);

    if (classification.tier === "scheduling" && triageCase.status === "受付") {
      updatedCase = { ...triageCase, status: "対応中" };
    }
  }

  if (updatedCase !== triageCase) {
    await putCase(updatedCase);
  }

  return NextResponse.json({ tenantMessage, aiMessage });
}
