import { NextRequest, NextResponse } from "next/server";
import { del, list } from "@vercel/blob";

export const runtime = "nodejs";

// 入居者チャットの添付写真は public Blob として保存期限なしに残り続けていた
// （P1指摘：現地写真・生活情報が残り続ける）。ここでは一定日数を超えた
// chat-photos/ 配下のBlobを定期削除し、保持期間の上限を設ける。
const RETENTION_DAYS = 30;
const RETENTION_MS = RETENTION_DAYS * 24 * 60 * 60 * 1000;

// Vercel Cronからの呼び出しは Authorization: Bearer ${CRON_SECRET} が
// 自動付与される。それ以外からの呼び出し（誰でも叩ける公開URL）を拒否する。
function isAuthorizedCronRequest(request: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  return request.headers.get("authorization") === `Bearer ${secret}`;
}

export async function GET(request: NextRequest) {
  if (!isAuthorizedCronRequest(request)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const cutoff = Date.now() - RETENTION_MS;
  const toDelete: string[] = [];
  let cursor: string | undefined;

  do {
    const result = await list({ prefix: "chat-photos/", cursor, limit: 1000 });
    for (const blob of result.blobs) {
      if (blob.uploadedAt.getTime() < cutoff) {
        toDelete.push(blob.url);
      }
    }
    cursor = result.hasMore ? result.cursor : undefined;
  } while (cursor);

  if (toDelete.length > 0) {
    await del(toDelete);
  }

  return NextResponse.json({ deleted: toDelete.length });
}
