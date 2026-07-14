import Redis from "ioredis";
import type { ChatMessage, TriageCase } from "@/lib/types";

let client: Redis | null = null;

// Redisクライアントは遅延生成する。モジュール読み込み時に環境変数チェックで例外を
// 投げると、KVを使わない/api/triage・/api/replyもこのファイル（apiGuard経由）を
// importするだけで巻き添えで壊れてしまうため、実際にKVへアクセスする瞬間まで遅らせる。
function getRedis(): Redis {
  if (client) return client;
  // Vercelの新しいRedisストレージ連携はTCP接続文字列（KV_REDIS_URL、または
  // 標準名のREDIS_URL）を発行する。旧Upstash REST API方式（KV_REST_API_URL等）
  // ではないため、ioredisで通常のRedisプロトコル接続として扱う。
  const url = process.env.KV_REDIS_URL ?? process.env.REDIS_URL;
  if (!url) {
    throw new Error(
      "Redis接続用の環境変数が設定されていません（KV_REDIS_URL、またはREDIS_URL）"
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

export async function createReturnToken(caseId: string): Promise<string> {
  const token = crypto.randomUUID();
  await getRedis().set(TOKEN_KEY(token), caseId);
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
