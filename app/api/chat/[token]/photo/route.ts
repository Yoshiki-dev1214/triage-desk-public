import { NextRequest, NextResponse } from "next/server";
import { put } from "@vercel/blob";
import { createKvRateLimiter, validateSameOriginRequest } from "@/lib/apiGuard";
import { getCase, resolveReturnToken } from "@/lib/kv";

export const runtime = "nodejs";

const MAX_FILE_SIZE_BYTES = 8 * 1024 * 1024;
const ALLOWED_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/heic"]);
const RATE_LIMIT_MAX_REQUESTS = 10;
const RATE_LIMIT_WINDOW_MS = 60_000;

// アップロードは通常のメッセージ送信よりコスト・容量インパクトが大きいため、
// メッセージ送信用とは別枠のトークン単位レート制限を設ける。
const isRateLimited = createKvRateLimiter(
  "chat-photo",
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

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return NextResponse.json(
      { error: "アップロード形式が不正です" },
      { status: 400 }
    );
  }

  const file = formData.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "ファイルが見つかりません" }, { status: 400 });
  }
  if (!ALLOWED_TYPES.has(file.type)) {
    return NextResponse.json(
      { error: "対応していない画像形式です（jpeg/png/webp/heic）" },
      { status: 400 }
    );
  }
  if (file.size > MAX_FILE_SIZE_BYTES) {
    return NextResponse.json(
      { error: "ファイルサイズは8MB以内にしてください" },
      { status: 400 }
    );
  }

  const extension = file.type.split("/")[1];
  const blob = await put(
    `chat-photos/${caseId}/${crypto.randomUUID()}.${extension}`,
    file,
    { access: "public", contentType: file.type }
  );

  return NextResponse.json({ url: blob.url }, { status: 201 });
}
