import { NextRequest, NextResponse } from "next/server";
import { createKvRateLimiter, validateSameOriginRequest } from "@/lib/apiGuard";
import { getCase, putCase } from "@/lib/kv";
import { CASE_STATUSES } from "@/lib/types";

export const runtime = "nodejs";

const MAX_FIELD_LENGTH = 200;
const RATE_LIMIT_MAX_REQUESTS = 30;
const RATE_LIMIT_WINDOW_MS = 60_000;

const isRateLimited = createKvRateLimiter(
  "staff-case-patch",
  RATE_LIMIT_MAX_REQUESTS,
  RATE_LIMIT_WINDOW_MS
);

export async function PATCH(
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
  const updated = { ...triageCase };

  if (b.status !== undefined) {
    if (
      typeof b.status !== "string" ||
      !(CASE_STATUSES as readonly string[]).includes(b.status)
    ) {
      return NextResponse.json({ error: "status が不正です" }, { status: 400 });
    }
    updated.status = b.status as typeof updated.status;
  }

  if (b.scheduledDate !== undefined) {
    if (typeof b.scheduledDate !== "string") {
      return NextResponse.json(
        { error: "scheduledDate が不正です" },
        { status: 400 }
      );
    }
    updated.scheduledDate = b.scheduledDate || undefined;
  }

  if (b.modelNumber !== undefined) {
    if (
      typeof b.modelNumber !== "string" ||
      b.modelNumber.length > MAX_FIELD_LENGTH
    ) {
      return NextResponse.json(
        { error: "modelNumber が不正です" },
        { status: 400 }
      );
    }
    updated.modelNumber = b.modelNumber.trim() || undefined;
  }

  if (b.outdoorUnitLocation !== undefined) {
    if (
      typeof b.outdoorUnitLocation !== "string" ||
      b.outdoorUnitLocation.length > MAX_FIELD_LENGTH
    ) {
      return NextResponse.json(
        { error: "outdoorUnitLocation が不正です" },
        { status: 400 }
      );
    }
    updated.outdoorUnitLocation = b.outdoorUnitLocation || undefined;
  }

  if (b.hasPhoto !== undefined) {
    if (typeof b.hasPhoto !== "boolean") {
      return NextResponse.json(
        { error: "hasPhoto が不正です" },
        { status: 400 }
      );
    }
    updated.hasPhoto = b.hasPhoto;
  }

  if (b.replyDraft !== undefined) {
    if (typeof b.replyDraft !== "string") {
      return NextResponse.json(
        { error: "replyDraft が不正です" },
        { status: 400 }
      );
    }
    updated.replyDraft = b.replyDraft || undefined;
  }

  await putCase(updated);

  return NextResponse.json({ case: updated });
}
