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

import { classifyComplaint, TriageClassificationError } from "@/lib/triage";

function toolUseMessage(input: Record<string, unknown>) {
  return {
    content: [{ type: "tool_use", name: "record_triage", input }],
  };
}

describe("classifyComplaint", () => {
  beforeEach(() => {
    createMock.mockReset();
    kvState.clear();
  });

  it("正しいtool_use出力をTriageResultとして返す", async () => {
    createMock.mockResolvedValue(
      toolUseMessage({
        category: "水回り",
        urgency: "緊急",
        reason: "水漏れのため",
        action: "業者を即時手配",
        applianceType: "なし",
      })
    );

    const result = await classifyComplaint("水漏れしています");

    expect(result).toEqual({
      category: "水回り",
      urgency: "緊急",
      reason: "水漏れのため",
      action: "業者を即時手配",
      applianceType: "なし",
    });
  });

  it("enum外のcategoryが返るとTriageClassificationErrorを投げる", async () => {
    createMock.mockResolvedValue(
      toolUseMessage({
        category: "存在しないカテゴリ",
        urgency: "緊急",
        reason: "reason",
        action: "action",
        applianceType: "なし",
      })
    );

    await expect(classifyComplaint("テスト")).rejects.toThrow(
      TriageClassificationError
    );
  });

  it("tool_useブロックが存在しない場合はTriageClassificationErrorを投げる", async () => {
    createMock.mockResolvedValue({ content: [{ type: "text", text: "no tool use" }] });

    await expect(classifyComplaint("テスト")).rejects.toThrow(
      TriageClassificationError
    );
  });

  it("Claude API呼び出しが失敗した場合はTriageClassificationErrorを投げる", async () => {
    createMock.mockRejectedValue(new Error("network error"));

    await expect(classifyComplaint("テスト")).rejects.toThrow(
      TriageClassificationError
    );
  });

  it("日次呼び出し上限を超えるとClaude APIを呼ばずにエラーを投げる", async () => {
    createMock.mockResolvedValue(
      toolUseMessage({
        category: "水回り",
        urgency: "緊急",
        reason: "reason",
        action: "action",
        applianceType: "なし",
      })
    );

    const limit = Number(process.env.TRIAGE_DAILY_CALL_LIMIT ?? 300);
    for (let i = 0; i < limit; i++) {
      await classifyComplaint("テスト");
    }

    await expect(classifyComplaint("テスト")).rejects.toThrow(
      TriageClassificationError
    );
    expect(createMock).toHaveBeenCalledTimes(limit);
  });
});
