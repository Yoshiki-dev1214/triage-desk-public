import Anthropic from "@anthropic-ai/sdk";
import type { ChatMessage, ChatMessageTier } from "@/lib/types";
import { createDailyBudgetLimiter } from "@/lib/apiGuard";

const anthropic = new Anthropic();

// /api/chat/[token]/messages はtoken単位のレート制限（5req/60s）はあるが、
// 1つの有効tokenを使い続けられれば1日あたりの呼び出し回数に歯止めがなかった。
// 会話は1案件につき複数メッセージが往復する前提のため、triageの日次予算とは
// 別枠で、チャット分類専用の日次上限を設ける。
const CHAT_DAILY_CALL_LIMIT = Number(process.env.CHAT_DAILY_CALL_LIMIT ?? 500);
const isOverChatDailyBudget = createDailyBudgetLimiter(
  "chat-classify-daily",
  CHAT_DAILY_CALL_LIMIT
);

// 層2：LLM呼び出し前の決定的バックストップ。契約・金銭・法律に関連する代表的な語を
// 部分一致でチェックし、ヒットすれば問答無用でエスカレーション確定・LLM呼び出しは
// スキップする（誤検知防止をAIの判断だけに委ねない設計と、コスト最適化を兼ねる）。
// 網羅的な辞書ではなく、あくまで「AIに全権委任しない」ことを示す最小限のリストとする。
export const ESCALATION_KEYWORDS = [
  "解約",
  "敷金",
  "違約金",
  "訴訟",
  "弁護士",
  "家賃",
  "保証人",
  "値引き",
  "退去",
  "損害賠償",
] as const;

export function findKeywordHit(text: string): string | null {
  return ESCALATION_KEYWORDS.find((keyword) => text.includes(keyword)) ?? null;
}

const SYSTEM_PROMPT = `あなたは不動産管理会社のチャット窓口で、入居者からのメッセージに一次対応するアシスタントです。過去のやり取り（あれば）を踏まえて、直近の入居者メッセージにどう対応すべきかを判定してください。

# 3段階の対応方針（tier）
- ai_complete：型式番号・症状の詳細・写真の依頼など、事実確認で完結する内容。replyTextに直接の回答を書くこと。
- scheduling：訪問・工事の日程調整に関する内容。訪問日を確定させず、3営業日以内の候補日を複数尋ねる文面をreplyTextに書くこと。あなたが日程を確定させてはならない。
- escalate：契約・金銭・法律に関わる内容、またはどちらに分類すべきか少しでも迷う内容。この場合はreplyTextを書く必要はなく、requiresHumanを必ずtrueにすること。

# 安全側に倒す原則
契約・金銭・法律の要素を少しでも含む可能性がある場合、あるいは判断に迷う場合は、必ずtierをescalateとし、requiresHumanをtrueにしてください。中途半端に自動回答するくらいなら、エスカレーションを選んでください。

判定したら必ず record_chat_classification ツールを呼び出してください。`;

const recordChatClassificationTool: Anthropic.Tool = {
  name: "record_chat_classification",
  description: "入居者チャットメッセージの対応方針を記録する",
  input_schema: {
    type: "object",
    properties: {
      tier: {
        type: "string",
        enum: ["ai_complete", "scheduling", "escalate"],
        description: "このメッセージへの対応方針",
      },
      requiresHuman: {
        type: "boolean",
        description: "人間による対応が必要かどうか",
      },
      escalationReason: {
        type: "string",
        description: "requiresHumanがtrueの場合、その理由（1文）",
      },
      replyText: {
        type: "string",
        description:
          "tierがai_completeまたはschedulingの場合の、入居者への返信文本文",
      },
    },
    required: ["tier", "requiresHuman", "replyText"],
  },
};

export type ChatClassificationResult = {
  tier: ChatMessageTier;
  requiresHuman: boolean;
  escalationReason?: string;
  keywordHit?: string;
  replyText?: string;
};

function buildContext(
  initialComplaint: string,
  history: ChatMessage[],
  newMessageText: string,
  hasPhoto: boolean
): string {
  const senderLabel: Record<ChatMessage["sender"], string> = {
    tenant: "入居者",
    ai: "AI",
    staff: "スタッフ",
  };
  const historyLines = history
    .slice(-10)
    .map(
      (m) =>
        `${senderLabel[m.sender]}${m.photoUrl ? "（写真添付あり）" : ""}：${m.text}`
    )
    .join("\n");
  return [
    `最初の相談内容：${initialComplaint}`,
    historyLines && `これまでのやり取り：\n${historyLines}`,
    `直近の入居者メッセージ（判定対象）${hasPhoto ? "（写真添付あり。写真の依頼は不要）" : ""}：${newMessageText}`,
  ]
    .filter((line): line is string => Boolean(line))
    .join("\n\n");
}

export class ChatClassificationError extends Error {}

// チャット1メッセージあたりの3層判定パイプライン本体。
// 層2（キーワード）→層1（LLM）→層3（サーバー側でrequiresHumanを最終権威として扱う）の順に適用する。
export async function classifyChatMessage(params: {
  initialComplaint: string;
  history: ChatMessage[];
  newMessageText: string;
  hasPhoto?: boolean;
}): Promise<ChatClassificationResult> {
  const { initialComplaint, history, newMessageText, hasPhoto = false } = params;

  const keywordHit = findKeywordHit(newMessageText);
  if (keywordHit) {
    return {
      tier: "escalate",
      requiresHuman: true,
      escalationReason: "禁止ワード検出",
      keywordHit,
    };
  }

  if (await isOverChatDailyBudget()) {
    throw new ChatClassificationError(
      "本日のAI応答利用上限に達しました。時間をおいて再度お試しください"
    );
  }

  let message: Anthropic.Message;
  try {
    message = await anthropic.messages.create({
      model: "claude-haiku-4-5",
      max_tokens: 1024,
      system: SYSTEM_PROMPT,
      tools: [recordChatClassificationTool],
      tool_choice: { type: "tool", name: "record_chat_classification" },
      messages: [
        {
          role: "user",
          content: buildContext(initialComplaint, history, newMessageText, hasPhoto),
        },
      ],
    });
  } catch (err) {
    console.error("Claude API request failed:", err);
    throw new ChatClassificationError(
      "AI判定の実行中にエラーが発生しました。時間をおいて再度お試しください"
    );
  }

  const toolUse = message.content.find(
    (block): block is Anthropic.ToolUseBlock => block.type === "tool_use"
  );

  const input = toolUse?.input as
    | {
        tier?: unknown;
        requiresHuman?: unknown;
        escalationReason?: unknown;
        replyText?: unknown;
      }
    | undefined;
  const { tier, requiresHuman, escalationReason, replyText } = input ?? {};

  const validTiers: readonly string[] = ["ai_complete", "scheduling", "escalate"];
  if (
    typeof tier !== "string" ||
    !validTiers.includes(tier) ||
    typeof requiresHuman !== "boolean" ||
    // escalateではreplyTextの省略をプロンプトで指示しているため、その場合は必須にしない
    (!requiresHuman && typeof replyText !== "string")
  ) {
    console.error("Unexpected tool output shape:", toolUse?.input);
    throw new ChatClassificationError("AIからの構造化出力を取得できませんでした");
  }

  // 層3：LLM自身がtierとrequiresHumanで矛盾した出力をした場合でも
  // （例：tier=ai_completeなのにrequiresHuman=true）、requiresHumanを最終権威として扱い、
  // コード側で強制的にescalateへ倒す。プロンプト指示だけに頼らない安全側設計。
  if (requiresHuman) {
    return {
      tier: "escalate",
      requiresHuman: true,
      escalationReason:
        typeof escalationReason === "string" && escalationReason
          ? escalationReason
          : "AIが人間対応を要すると判定",
    };
  }

  return {
    tier: tier as ChatMessageTier,
    requiresHuman: false,
    replyText: replyText as string,
  };
}
