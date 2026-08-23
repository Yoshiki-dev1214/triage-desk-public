import Anthropic from "@anthropic-ai/sdk";
import { NextRequest, NextResponse } from "next/server";
import {
  createDailyBudgetLimiter,
  createKvRateLimiter,
  extractClientIp,
  validateSameOriginRequest,
} from "@/lib/apiGuard";

export const runtime = "nodejs";

const MAX_FIELD_LENGTH = 2000;
const RATE_LIMIT_MAX_REQUESTS = 5;
const RATE_LIMIT_WINDOW_MS = 60_000;
// スタッフダッシュボード専用機能でproxy.tsのStaff Basic認証対象だが、
// 他のClaude呼び出しendpoint同様に日次予算で総コストを頭打ちにする
// （認証情報漏洩時の多重防御）。呼び出し頻度は/api/triageより低い想定のため
// 上限も控えめにしている。
const REPLY_DAILY_CALL_LIMIT = Number(process.env.REPLY_DAILY_CALL_LIMIT ?? 200);

const anthropic = new Anthropic();

// インメモリ版はサーバーレスインスタンスごとに独立し、複数インスタンスが
// 立ち上がる高負荷時に実効上限が人数分に膨らみClaude API課金の抜け道になるため、
// 他のClaude呼び出しendpointと同様にインスタンス横断で共有されるKV版に統一する。
const isRateLimited = createKvRateLimiter(
  "reply",
  RATE_LIMIT_MAX_REQUESTS,
  RATE_LIMIT_WINDOW_MS
);
const isOverDailyBudget = createDailyBudgetLimiter("reply-daily", REPLY_DAILY_CALL_LIMIT);

const SYSTEM_PROMPT = `あなたは不動産管理会社の担当者に代わって、入居者・顧客への連絡文（下書き）を作成するアシスタントです。

対応中の案件について、工事・訪問対応に向けて入居者に候補日時を尋ねる、丁寧で簡潔な日本語のメッセージを作成してください。

# 文面の方針
- 敬語で簡潔に。長すぎる前置きは不要
- 案件の内容（トラブル内容・機器種別・型式など分かっている情報）に軽く触れ、状況を把握していることが伝わるようにする
- 訪問・工事に対応可能な候補日時を複数教えてほしい旨を明記する
- 差出人名・宛名などの定型敬称は付けず、本文のみを生成する（担当者が自分で貼り付けて使うため）

判定したら必ず record_reply ツールを呼び出し、生成した文面を報告してください。`;

const recordReplyTool: Anthropic.Tool = {
  name: "record_reply",
  description: "入居者への連絡文（下書き）を記録する",
  input_schema: {
    type: "object",
    properties: {
      reply: {
        type: "string",
        description: "生成した連絡文の本文",
      },
    },
    required: ["reply"],
  },
};

function truncate(value: string, maxLength: number): string {
  return value.length > maxLength ? value.slice(0, maxLength) : value;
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

  if (typeof b?.text !== "string" || b.text.trim().length === 0) {
    return NextResponse.json(
      { error: "text は必須の文字列です" },
      { status: 400 }
    );
  }

  if (await isOverDailyBudget()) {
    return NextResponse.json(
      { error: "本日のAI返信文生成の利用上限に達しました。時間をおいて再度お試しください" },
      { status: 429 }
    );
  }

  // 案件のコンテキストをまとめてプロンプトに渡す。すべて任意で、
  // 文字数を切り詰めることでコストとプロンプトインジェクション面のリスクを抑える。
  const contextLines = [
    `相談内容：${truncate(b.text, MAX_FIELD_LENGTH)}`,
    typeof b.category === "string" &&
      `カテゴリ：${truncate(b.category, 100)}`,
    typeof b.reason === "string" && `判定理由：${truncate(b.reason, 500)}`,
    typeof b.action === "string" &&
      `推奨アクション：${truncate(b.action, 500)}`,
    typeof b.applianceType === "string" &&
      b.applianceType !== "なし" &&
      `対象機器：${truncate(b.applianceType, 50)}`,
    typeof b.modelNumber === "string" &&
      b.modelNumber &&
      `型式：${truncate(b.modelNumber, 100)}`,
  ]
    .filter((line): line is string => typeof line === "string")
    .join("\n");

  let message: Anthropic.Message;
  try {
    message = await anthropic.messages.create({
      model: "claude-haiku-4-5",
      max_tokens: 1024,
      system: SYSTEM_PROMPT,
      tools: [recordReplyTool],
      tool_choice: { type: "tool", name: "record_reply" },
      messages: [{ role: "user", content: contextLines }],
    });
  } catch (err) {
    console.error("Claude API request failed:", err);
    return NextResponse.json(
      { error: "返信文の生成中にエラーが発生しました。時間をおいて再度お試しください" },
      { status: 502 }
    );
  }

  const toolUse = message.content.find(
    (block): block is Anthropic.ToolUseBlock => block.type === "tool_use"
  );

  const input = toolUse?.input as { reply?: unknown } | undefined;
  const reply = input?.reply;

  if (typeof reply !== "string" || reply.trim().length === 0) {
    console.error("Unexpected tool output shape:", toolUse?.input);
    return NextResponse.json(
      { error: "AIからの構造化出力を取得できませんでした" },
      { status: 502 }
    );
  }

  return NextResponse.json({ reply });
}
