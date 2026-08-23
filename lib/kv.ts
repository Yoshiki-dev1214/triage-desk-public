import Redis from "ioredis";
import type { ChatMessage, TriageCase } from "@/lib/types";

let client: Redis | null = null;

// Redisクライアントは遅延生成する。モジュール読み込み時に環境変数チェックで例外を
// 投げると、KVを使わない/api/triage・/api/replyもこのファイル（apiGuard経由）を
// importするだけで巻き添えで壊れてしまうため、実際にKVへアクセスする瞬間まで遅らせる。
function getRedis(): Redis {
  if (client) return client;
  // Upstash for Redis（Vercel Marketplace連携）はTCP接続文字列をREDIS_URLとして
  // 発行する。REST API方式（KV_REST_API_URL等）は使わず、ioredisで通常の
  // Redisプロトコル接続として扱う。
  // Vercel Marketplace経由のUpstash for Redis連携は環境によって
  // REDIS_URL / KV_REDIS_URL のどちらの名前で変数を発行するかが異なるため、
  // 両対応にしておく（本番でどちらか片方しか無く接続できない事故を防ぐ）。
  const url = process.env.REDIS_URL ?? process.env.KV_REDIS_URL;
  if (!url) {
    throw new Error(
      "Redis接続用の環境変数（REDIS_URL または KV_REDIS_URL）が設定されていません"
    );
  }
  client = new Redis(url, { maxRetriesPerRequest: 3 });
  return client;
}

const CASE_KEY = (id: string) => `case:${id}`;
const MESSAGES_KEY = (caseId: string) => `case:${caseId}:messages`;
const TOKEN_KEY = (token: string) => `token:${token}`;
const CASES_INDEX_KEY = "cases:index";

export async function getCase(id: string): Promise<TriageCase | null> {
  const raw = await getRedis().get(CASE_KEY(id));
  return raw ? (JSON.parse(raw) as TriageCase) : null;
}

export async function putCase(triageCase: TriageCase): Promise<void> {
  await getRedis().set(CASE_KEY(triageCase.id), JSON.stringify(triageCase));
  await getRedis().zadd(CASES_INDEX_KEY, triageCase.judgedAt, triageCase.id);
}

// 新着順（judgedAt降順）で案件IDを取得する。Redisはテーブルスキャンができないため、
// cases:index という sorted set を一覧用インデックスとして別途維持している。
export async function listCaseIds(): Promise<string[]> {
  return await getRedis().zrange(CASES_INDEX_KEY, 0, -1, "REV");
}

export async function listCases(): Promise<TriageCase[]> {
  const ids = await listCaseIds();
  if (ids.length === 0) return [];
  const cases = await Promise.all(ids.map((id) => getCase(id)));
  return cases.filter((c): c is TriageCase => c !== null);
}

export async function appendMessage(message: ChatMessage): Promise<void> {
  await getRedis().rpush(MESSAGES_KEY(message.caseId), JSON.stringify(message));
}

export async function listMessages(caseId: string): Promise<ChatMessage[]> {
  const raw = await getRedis().lrange(MESSAGES_KEY(caseId), 0, -1);
  return raw.map((entry) => JSON.parse(entry) as ChatMessage);
}

// returnTokenはURL経由で入居者に配布される再訪問用の鍵のため、漏洩時の
// 無期限アクセスを防ぐ目的でTTLを設ける。案件対応が長引くケースを考慮し、
// 「訪問完了まで十分」な期間として30日を設定している。
const RETURN_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export async function createReturnToken(caseId: string): Promise<string> {
  const token = crypto.randomUUID();
  const key = TOKEN_KEY(token);
  await getRedis().set(key, caseId);
  await getRedis().pexpire(key, RETURN_TOKEN_TTL_MS);
  return token;
}

export async function resolveReturnToken(
  token: string
): Promise<string | null> {
  return await getRedis().get(TOKEN_KEY(token));
}

export async function kvIncr(key: string): Promise<number> {
  return await getRedis().incr(key);
}

export async function kvPExpire(key: string, ms: number): Promise<void> {
  await getRedis().pexpire(key, ms);
}
