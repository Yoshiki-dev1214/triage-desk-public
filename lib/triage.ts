import Anthropic from "@anthropic-ai/sdk";
import type { TriageResult } from "@/lib/types";
import { kvIncr, kvPExpire } from "@/lib/kv";

const anthropic = new Anthropic();

// IPごとのレート制限だけだと、多数の異なるIP(botや想定外のアクセス集中)から
// 叩かれた場合に総コストの歯止めにならない。ポートフォリオ公開時の想定外課金を
// 防ぐため、日次の総呼び出し回数にも上限を設ける。
const DAILY_CALL_LIMIT = Number(process.env.TRIAGE_DAILY_CALL_LIMIT ?? 300);
const DAILY_WINDOW_MS = 24 * 60 * 60 * 1000;

async function assertWithinDailyBudget(): Promise<void> {
  const today = new Date().toISOString().slice(0, 10);
  const key = `budget:classify-daily:${today}`;
  const count = await kvIncr(key);
  if (count === 1) {
    await kvPExpire(key, DAILY_WINDOW_MS);
  }
  if (count > DAILY_CALL_LIMIT) {
    throw new TriageClassificationError(
      "本日のAI判定利用上限に達しました。時間をおいて再度お試しください"
    );
  }
}

export const CATEGORIES = [
  "水回り",
  "電気・ガス",
  "鍵・防犯",
  "空調",
  "騒音・近隣",
  "設備故障",
  "契約・手続き",
  "物件問い合わせ",
  "その他",
] as const;

export const URGENCIES = ["緊急", "要対応", "通常"] as const;

export const APPLIANCE_TYPES = ["エアコン", "温水便座", "なし"] as const;

const SYSTEM_PROMPT = `あなたは不動産の現場（賃貸仲介・売買仲介・賃貸管理）に届く問い合わせ・トラブル連絡文を、実務知識に基づいて分類・トリアージするアシスタントです。

# 緊急度の判定基準
- 緊急（即時対応）：水漏れ、ガス臭、鍵の閉め出し・オートロック故障、エレベーター停止、断水など、人命・財産に直結するもの
- 要対応（当日〜翌日）：エアコン故障など生活に支障はあるが即時性はないもの／入居申込みや審査など期限のある手続き
- 通常（数日内）：軽微な設備要望、物件やローンに関する一般的な問い合わせ

賃貸・売買・管理のそれぞれで「緊急」の意味合いが異なる点に注意し、文脈に応じて判断してください。

# 機器種別の判定（applianceType）
連絡内容がエアコン（空調機）本体の不具合であれば「エアコン」、温水洗浄便座（ウォシュレット・シャワートイレ）の不具合であれば「温水便座」、それ以外は「なし」と判定してください。これらの機器は型式番号や設置状況の追加情報がないと業者手配が進められないため、判定結果と別に機器種別を報告してください。

# カテゴリの境界の目安
- 水回り：給排水・トイレ・浴室・キッチンなど水を扱う設備のトラブル（排水口の詰まりや悪臭も含む）
- 空調：エアコン・暖房など空調設備の不具合（異音・効きが悪いなどの初期症状も含む）
- 設備故障：上記（水回り／電気・ガス／鍵・防犯／空調）のいずれにも当てはまらない、給湯器・共用部設備・家電などの故障
- 水回り・空調に明確に該当する設備の不具合は「設備故障」ではなく、それぞれのカテゴリを優先する。

判定したら必ず record_triage ツールを呼び出し、カテゴリ・緊急度・判定理由・推奨アクションを構造化して報告してください。`;

const recordTriageTool: Anthropic.Tool = {
  name: "record_triage",
  description:
    "不動産の問い合わせ・トラブル連絡文の分類結果と緊急度判定を記録する",
  input_schema: {
    type: "object",
    properties: {
      category: {
        type: "string",
        enum: [...CATEGORIES],
        description: "連絡内容のカテゴリ",
      },
      urgency: {
        type: "string",
        enum: [...URGENCIES],
        description: "対応の緊急度",
      },
      reason: {
        type: "string",
        description: "その緊急度・カテゴリと判定した理由（1〜2文）",
      },
      action: {
        type: "string",
        description: "推奨される次のアクション",
      },
      applianceType: {
        type: "string",
        enum: [...APPLIANCE_TYPES],
        description:
          "型式・設置状況の追加情報収集が必要な機器種別（エアコン／温水便座／該当なし）",
      },
    },
    required: ["category", "urgency", "reason", "action", "applianceType"],
  },
};

export class TriageClassificationError extends Error {}

// 相談文をClaude APIで分類する。/api/triage と /api/chat/start の両方から共有される。
// 呼び出し元でtry/catchし、失敗理由に応じたHTTPレスポンスを組み立てること。
export async function classifyComplaint(text: string): Promise<TriageResult> {
  await assertWithinDailyBudget();

  let message: Anthropic.Message;
  try {
    message = await anthropic.messages.create({
      model: "claude-haiku-4-5",
      max_tokens: 1024,
      system: SYSTEM_PROMPT,
      tools: [recordTriageTool],
      tool_choice: { type: "tool", name: "record_triage" },
      messages: [{ role: "user", content: text }],
    });
  } catch (err) {
    console.error("Claude API request failed:", err);
    throw new TriageClassificationError(
      "AI判定の実行中にエラーが発生しました。時間をおいて再度お試しください"
    );
  }

  const toolUse = message.content.find(
    (block): block is Anthropic.ToolUseBlock => block.type === "tool_use"
  );

  const input = toolUse?.input as
    | {
        category?: unknown;
        urgency?: unknown;
        reason?: unknown;
        action?: unknown;
        applianceType?: unknown;
      }
    | undefined;
  const { category, urgency, reason, action, applianceType } = input ?? {};

  // tool_choiceで強制していてもスキーマ準拠はAPIの仕様上絶対ではない。
  // enum外の値が呼び出し元に渡ると画面側の参照が失敗しうるため、ここで最終検証する。
  if (
    typeof category !== "string" ||
    !(CATEGORIES as readonly string[]).includes(category) ||
    typeof urgency !== "string" ||
    !(URGENCIES as readonly string[]).includes(urgency) ||
    typeof reason !== "string" ||
    typeof action !== "string" ||
    typeof applianceType !== "string" ||
    !(APPLIANCE_TYPES as readonly string[]).includes(applianceType)
  ) {
    console.error("Unexpected tool output shape:", toolUse?.input);
    throw new TriageClassificationError("AIからの構造化出力を取得できませんでした");
  }

  return {
    category,
    urgency: urgency as TriageResult["urgency"],
    reason,
    action,
    applianceType: applianceType as TriageResult["applianceType"],
  };
}
