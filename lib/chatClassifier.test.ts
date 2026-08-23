import { describe, expect, it, vi, beforeEach } from "vitest";

const createMock = vi.hoisted(() => vi.fn());

vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    messages = { create: createMock };
  },
}));

const kvState = new Map<string, number>();
vi.mock("@/lib/kv", () => ({
  kvIncr: vi.fn(async (key: string) => {
    const next = (kvState.get(key) ?? 0) + 1;
    kvState.set(key, next);
    return next;
  }),
  kvPExpire: vi.fn(async () => {}),
}));

import {
  classifyChatMessage,
  ChatClassificationError,
  findKeywordHit,
} from "@/lib/chatClassifier";

function toolUseMessage(input: Record<string, unknown>) {
  return {
    content: [
      { type: "tool_use", name: "record_chat_classification", input },
    ],
  };
}

describe("findKeywordHit", () => {
  it("禁止ワードを含む場合はそのワードを返す", () => {
    expect(findKeywordHit("解約したいのですが")).toBe("解約");
  });

  it("禁止ワードを含まない場合はnullを返す", () => {
    expect(findKeywordHit("エアコンの調子が悪いです")).toBeNull();
  });
});

describe("classifyChatMessage", () => {
  beforeEach(() => {
    createMock.mockReset();
    kvState.clear();
  });

  it("禁止ワードを含む場合、LLMを呼ばずに即エスカレーションする", async () => {
    const result = await classifyChatMessage({
      initialComplaint: "エアコンが壊れた",
      history: [],
      newMessageText: "敷金は返ってきますか",
    });

    expect(result).toEqual({
      tier: "escalate",
      requiresHuman: true,
      escalationReason: "禁止ワード検出",
      keywordHit: "敷金",
    });
    expect(createMock).not.toHaveBeenCalled();
  });

  it("AIがai_completeでrequiresHuman=falseならそのまま返す", async () => {
    createMock.mockResolvedValue(
      toolUseMessage({
        tier: "ai_complete",
        requiresHuman: false,
        replyText: "型式番号を教えてください",
      })
    );

    const result = await classifyChatMessage({
      initialComplaint: "エアコンが壊れた",
      history: [],
      newMessageText: "型式はABC123です",
    });

    expect(result).toEqual({
      tier: "ai_complete",
      requiresHuman: false,
      replyText: "型式番号を教えてください",
    });
  });

  it("AIがtier=ai_completeでもrequiresHuman=trueならescalateへ強制する（層3の安全弁）", async () => {
    createMock.mockResolvedValue(
      toolUseMessage({
        tier: "ai_complete",
        requiresHuman: true,
        escalationReason: "契約に関する言及あり",
        replyText: "本来は不要だが矛盾して返ってきた文面",
      })
    );

    const result = await classifyChatMessage({
      initialComplaint: "エアコンが壊れた",
      history: [],
      newMessageText: "ところで今後どうなりますか",
    });

    expect(result.tier).toBe("escalate");
    expect(result.requiresHuman).toBe(true);
    expect(result.escalationReason).toBe("契約に関する言及あり");
  });

  it("不正な形の出力に対してはChatClassificationErrorを投げる", async () => {
    createMock.mockResolvedValue(
      toolUseMessage({ tier: "unknown_tier", requiresHuman: false })
    );

    await expect(
      classifyChatMessage({
        initialComplaint: "エアコンが壊れた",
        history: [],
        newMessageText: "テスト",
      })
    ).rejects.toThrow(ChatClassificationError);
  });

  it("Claude API呼び出しが失敗した場合はChatClassificationErrorを投げる", async () => {
    createMock.mockRejectedValue(new Error("network error"));

    await expect(
      classifyChatMessage({
        initialComplaint: "エアコンが壊れた",
        history: [],
        newMessageText: "テスト",
      })
    ).rejects.toThrow(ChatClassificationError);
  });

  it("日次上限を超えるとClaude APIを呼ばずにChatClassificationErrorを投げる", async () => {
    createMock.mockResolvedValue(
      toolUseMessage({
        tier: "ai_complete",
        requiresHuman: false,
        replyText: "OK",
      })
    );

    const limit = Number(process.env.CHAT_DAILY_CALL_LIMIT ?? 500);
    for (let i = 0; i < limit; i++) {
      await classifyChatMessage({
        initialComplaint: "エアコンが壊れた",
        history: [],
        newMessageText: `テスト${i}`,
      });
    }

    await expect(
      classifyChatMessage({
        initialComplaint: "エアコンが壊れた",
        history: [],
        newMessageText: "最後のテスト",
      })
    ).rejects.toThrow(ChatClassificationError);
    expect(createMock).toHaveBeenCalledTimes(limit);
  });
});
