import { NextRequest, NextResponse } from "next/server";
import {
  createKvRateLimiter,
  extractClientIp,
  validateSameOriginRequest,
} from "@/lib/apiGuard";
import { listCases, putCase } from "@/lib/kv";
import { APPLIANCE_TYPES, CATEGORIES, URGENCIES } from "@/lib/triage";
import type { TriageCase } from "@/lib/types";

export const runtime = "nodejs";

const MAX_TEXT_LENGTH = 2000;
const MAX_FIELD_LENGTH = 500;
const RATE_LIMIT_MAX_REQUESTS = 20;
const RATE_LIMIT_WINDOW_MS = 60_000;

const isRateLimited = createKvRateLimiter(
  "staff-cases",
  RATE_LIMIT_MAX_REQUESTS,
  RATE_LIMIT_WINDOW_MS
);

export async function GET(request: NextRequest) {
  const originError = validateSameOriginRequest(request);
  if (originError) return originError;

  const cases = await listCases();
  return NextResponse.json({ cases });
}

// 電話受付で既に /api/triage による判定が終わった相談内容を、
// スタッフの明示的な操作（「案件として登録」）で案件として永続化する。
// 判定自体はここでは行わない（クライアントが既に持つ判定結果をそのまま登録する）。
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
    typeof b.text !== "string" ||
    b.text.trim().length === 0 ||
    b.text.length > MAX_TEXT_LENGTH ||
    typeof b.category !== "string" ||
    !(CATEGORIES as readonly string[]).includes(b.category) ||
    typeof b.urgency !== "string" ||
    !(URGENCIES as readonly string[]).includes(b.urgency) ||
    typeof b.reason !== "string" ||
    b.reason.length > MAX_FIELD_LENGTH ||
    typeof b.action !== "string" ||
    b.action.length > MAX_FIELD_LENGTH ||
    typeof b.applianceType !== "string" ||
    !(APPLIANCE_TYPES as readonly string[]).includes(b.applianceType)
  ) {
    return NextResponse.json(
      { error: "登録内容が不正です" },
      { status: 400 }
    );
  }

  const modelNumber =
    typeof b.modelNumber === "string" && b.modelNumber.length <= MAX_FIELD_LENGTH
      ? b.modelNumber.trim() || undefined
      : undefined;
  const outdoorUnitLocation =
    typeof b.outdoorUnitLocation === "string" &&
    b.outdoorUnitLocation.length <= MAX_FIELD_LENGTH
      ? b.outdoorUnitLocation || undefined
      : undefined;
  const hasPhoto = b.hasPhoto === true;

  const triageCase: TriageCase = {
    id: crypto.randomUUID(),
    text: b.text,
    judgedAt: Date.now(),
    status: "受付",
    origin: "phone",
    category: b.category,
    urgency: b.urgency as TriageCase["urgency"],
    reason: b.reason,
    action: b.action,
    applianceType: b.applianceType as TriageCase["applianceType"],
    modelNumber,
    outdoorUnitLocation,
    hasPhoto,
  };

  await putCase(triageCase);

  return NextResponse.json({ case: triageCase }, { status: 201 });
}
