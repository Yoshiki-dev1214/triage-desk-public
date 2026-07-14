import { NextRequest, NextResponse } from "next/server";
import {
  createKvRateLimiter,
  extractClientIp,
  validateSameOriginRequest,
} from "@/lib/apiGuard";
import { classifyComplaint, TriageClassificationError } from "@/lib/triage";
import { appendMessage, createReturnToken, putCase } from "@/lib/kv";
import type { ChatMessage, TriageCase } from "@/lib/types";

export const runtime = "nodejs";

const MAX_TEXT_LENGTH = 2000;
const MAX_PROFILE_FIELD_LENGTH = 200;
const RATE_LIMIT_MAX_REQUESTS = 5;
const RATE_LIMIT_WINDOW_MS = 60_000;

const isRateLimited = createKvRateLimiter(
  "chat-start",
  RATE_LIMIT_MAX_REQUESTS,
  RATE_LIMIT_WINDOW_MS
);

function validProfileField(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= MAX_PROFILE_FIELD_LENGTH
  );
}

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

  const b = body as Record<string, unknown>;

  if (
    !validProfileField(b.propertyName) ||
    !validProfileField(b.roomNumber) ||
    !validProfileField(b.tenantName) ||
    !validProfileField(b.contactInfo)
  ) {
    return NextResponse.json(
      {
        error:
          "物件名・号室・契約者名・連絡先はすべて必須です（各200字以内）",
      },
      { status: 400 }
    );
  }

  if (
    typeof b.text !== "string" ||
    b.text.trim().length === 0 ||
    b.text.length > MAX_TEXT_LENGTH
  ) {
    return NextResponse.json(
      { error: `相談内容は1文字以上${MAX_TEXT_LENGTH}字以内で入力してください` },
      { status: 400 }
    );
  }

  const text = b.text;

  let triageResult;
  try {
    triageResult = await classifyComplaint(text);
  } catch (err) {
    if (err instanceof TriageClassificationError) {
      return NextResponse.json({ error: err.message }, { status: 502 });
    }
    throw err;
  }

  const caseId = crypto.randomUUID();
  const token = await createReturnToken(caseId);

  const triageCase: TriageCase = {
    ...triageResult,
    id: caseId,
    text,
    judgedAt: Date.now(),
    status: "受付",
    origin: "chat",
    tenantProfile: {
      propertyName: b.propertyName,
      roomNumber: b.roomNumber,
      tenantName: b.tenantName,
      contactInfo: b.contactInfo,
    },
    returnToken: token,
    hasPendingEscalation: false,
  };

  await putCase(triageCase);

  const firstMessage: ChatMessage = {
    id: crypto.randomUUID(),
    caseId,
    sender: "tenant",
    text,
    sentAt: triageCase.judgedAt,
  };
  await appendMessage(firstMessage);

  return NextResponse.json({ caseId, token }, { status: 201 });
}
