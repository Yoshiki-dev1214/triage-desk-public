"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { SAMPLE_CASES } from "./sample-cases";
import { CaseChatThread } from "./chat/CaseChatThread";
import {
  CASE_STATUSES,
  STATUS_ORDER,
  URGENCY_ORDER,
  type CaseStatus,
  type ChatMessage,
  type TriageCase,
  type TriageResult,
} from "@/lib/types";

const APPLIANCE_GUIDANCE: Record<
  Exclude<TriageResult["applianceType"], "なし">,
  { label: string; hint: string }
> = {
  エアコン: {
    label: "エアコンの型式・室外機の設置場所",
    hint: "型式番号はエアコン本体の底面に「RAS〜」から始まる形で記載されています。",
  },
  温水便座: {
    label: "温水便座の型式",
    hint: "型式番号は便座の蓋の座る側（裏面）に記載されています。",
  },
};

const OUTDOOR_UNIT_LOCATIONS = [
  "ベランダ設置",
  "ベランダ天吊り",
  "1階地上設置",
] as const;

function toCsvField(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

function exportCasesAsCsv(cases: TriageCase[]) {
  const header = [
    "判定日時",
    "受付経路",
    "対応状況",
    "緊急度",
    "カテゴリ",
    "相談内容",
    "判定理由",
    "推奨アクション",
    "対象機器",
    "型式",
    "室外機設置場所",
    "写真添付",
    "訪問・工事予定日",
  ];
  const rows = cases.map((c) => [
    new Date(c.judgedAt).toLocaleString("ja-JP"),
    c.origin === "chat" ? "チャット" : "電話",
    c.status,
    c.urgency,
    c.category,
    c.text,
    c.reason,
    c.action,
    c.applianceType === "なし" ? "" : c.applianceType,
    c.modelNumber ?? "",
    c.outdoorUnitLocation ?? "",
    c.hasPhoto ? "あり" : "",
    c.scheduledDate ?? "",
  ]);
  const csv = [header, ...rows]
    .map((row) => row.map(toCsvField).join(","))
    .join("\r\n");
  // Excelでの文字化けを避けるためBOMを付与する。
  const blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `triagedesk-history-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

const URGENCY_STYLES: Record<
  TriageResult["urgency"],
  { badge: string; card: string }
> = {
  緊急: {
    badge: "bg-red-600 text-white",
    card: "border-red-300 bg-red-50 dark:border-red-900 dark:bg-red-950",
  },
  要対応: {
    badge: "bg-yellow-500 text-white",
    card: "border-yellow-300 bg-yellow-50 dark:border-yellow-900 dark:bg-yellow-950",
  },
  通常: {
    badge: "bg-green-600 text-white",
    card: "border-green-300 bg-green-50 dark:border-green-900 dark:bg-green-950",
  },
};

function ResultCard({ result }: { result: TriageResult }) {
  return (
    <div
      className={`flex flex-col gap-3 rounded-lg border p-5 ${URGENCY_STYLES[result.urgency].card}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span
          className={`rounded-full px-3 py-1 text-xs font-semibold ${URGENCY_STYLES[result.urgency].badge}`}
        >
          {result.urgency}
        </span>
        <span className="rounded-full bg-zinc-200 px-3 py-1 text-xs font-medium text-zinc-800 dark:bg-zinc-800 dark:text-zinc-200">
          {result.category}
        </span>
      </div>

      <div>
        <p className="text-xs font-semibold text-zinc-500 dark:text-zinc-400">
          判定理由
        </p>
        <p className="mt-0.5 text-sm text-zinc-800 dark:text-zinc-200">
          {result.reason}
        </p>
      </div>

      <div>
        <p className="text-xs font-semibold text-zinc-500 dark:text-zinc-400">
          推奨アクション
        </p>
        <p className="mt-0.5 text-sm text-zinc-800 dark:text-zinc-200">
          {result.action}
        </p>
      </div>
    </div>
  );
}

const CASES_POLL_INTERVAL_MS = 6000;
const CHAT_POLL_INTERVAL_MS = 4000;
const REPLY_DRAFT_SAVE_DEBOUNCE_MS = 800;

export default function Home() {
  const [text, setText] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [result, setResult] = useState<TriageResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [modelNumber, setModelNumber] = useState("");
  const [outdoorUnitLocation, setOutdoorUnitLocation] = useState("");
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [isRegistering, setIsRegistering] = useState(false);
  const [registerError, setRegisterError] = useState<string | null>(null);

  // null は「サーバーからの初回取得前」を表す。
  const [cases, setCases] = useState<TriageCase[] | null>(null);
  const [fetchError, setFetchError] = useState<string | null>(null);

  const [generatingReplyId, setGeneratingReplyId] = useState<string | null>(
    null
  );
  const [replyError, setReplyError] = useState<string | null>(null);
  const replyDraftSaveTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>(
    {}
  );

  const [expandedChatCaseId, setExpandedChatCaseId] = useState<string | null>(
    null
  );
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [chatLoadError, setChatLoadError] = useState<string | null>(null);
  const [chatSendError, setChatSendError] = useState<string | null>(null);
  const [chatSending, setChatSending] = useState(false);
  const [chatFinalizing, setChatFinalizing] = useState(false);

  const loadCases = async () => {
    try {
      const res = await fetch("/api/staff/cases");
      const data = await res.json();
      if (!res.ok) {
        setFetchError(data.error ?? "案件の取得に失敗しました");
        return;
      }
      setCases(data.cases);
      setFetchError(null);
    } catch {
      setFetchError("通信エラーが発生しました");
    }
  };

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- サーバーからの初回取得であり、setState自体が目的
    loadCases();
    const interval = setInterval(loadCases, CASES_POLL_INTERVAL_MS);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    if (expandedChatCaseId === null) return;

    let cancelled = false;
    const poll = async () => {
      try {
        const res = await fetch(
          `/api/staff/cases/${expandedChatCaseId}/messages`
        );
        const data = await res.json();
        if (cancelled) return;
        if (!res.ok) {
          setChatLoadError(data.error ?? "読み込みに失敗しました");
          return;
        }
        setChatMessages(data.messages);
        setChatLoadError(null);
      } catch {
        if (!cancelled) setChatLoadError("通信エラーが発生しました");
      }
    };

    poll();
    const interval = setInterval(poll, CHAT_POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [expandedChatCaseId]);

  const handleSubmit = async () => {
    setIsLoading(true);
    setError(null);
    setResult(null);
    setRegisterError(null);

    try {
      const res = await fetch("/api/triage", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });

      const data = await res.json();

      if (!res.ok) {
        setError(data.error ?? "判定に失敗しました");
        return;
      }

      setResult(data as TriageResult);
      setModelNumber("");
      setOutdoorUnitLocation("");
      setPhotoFile(null);
    } catch {
      setError("通信エラーが発生しました");
    } finally {
      setIsLoading(false);
    }
  };

  const handleRegister = async () => {
    if (result === null) return;
    setIsRegistering(true);
    setRegisterError(null);
    try {
      const res = await fetch("/api/staff/cases", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text,
          ...result,
          modelNumber: modelNumber.trim() || undefined,
          outdoorUnitLocation: outdoorUnitLocation || undefined,
          hasPhoto: photoFile !== null,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setRegisterError(data.error ?? "登録に失敗しました");
        return;
      }
      setCases((prev) => [data.case, ...(prev ?? [])]);
      setResult(null);
      setText("");
      setModelNumber("");
      setOutdoorUnitLocation("");
      setPhotoFile(null);
    } catch {
      setRegisterError("通信エラーが発生しました");
    } finally {
      setIsRegistering(false);
    }
  };

  const patchCase = async (id: string, patch: Record<string, unknown>) => {
    try {
      const res = await fetch(`/api/staff/cases/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (res.ok) {
        setCases(
          (prev) => prev?.map((c) => (c.id === id ? data.case : c)) ?? prev
        );
      }
    } catch {
      // 通信エラー時は次回のポーリングで自然に整合するため、ここでは静かに無視する。
    }
  };

  const updateStatus = (id: string, status: CaseStatus) => {
    setCases(
      (prev) => prev?.map((c) => (c.id === id ? { ...c, status } : c)) ?? prev
    );
    patchCase(id, { status });
  };

  const updateScheduledDate = (id: string, scheduledDate: string) => {
    setCases(
      (prev) =>
        prev?.map((c) =>
          c.id === id ? { ...c, scheduledDate: scheduledDate || undefined } : c
        ) ?? prev
    );
    patchCase(id, { scheduledDate });
  };

  const updateReplyDraft = (id: string, replyDraft: string) => {
    setCases(
      (prev) =>
        prev?.map((c) =>
          c.id === id ? { ...c, replyDraft: replyDraft || undefined } : c
        ) ?? prev
    );
    // 1文字ごとにPATCHするとサーバー負荷・ポーリングとの競合が起きるため、
    // 入力が落ち着いてからまとめて保存する。
    clearTimeout(replyDraftSaveTimers.current[id]);
    replyDraftSaveTimers.current[id] = setTimeout(() => {
      patchCase(id, { replyDraft });
    }, REPLY_DRAFT_SAVE_DEBOUNCE_MS);
  };

  const generateReply = async (c: TriageCase) => {
    setGeneratingReplyId(c.id);
    setReplyError(null);
    try {
      const res = await fetch("/api/reply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: c.text,
          category: c.category,
          reason: c.reason,
          action: c.action,
          applianceType: c.applianceType,
          modelNumber: c.modelNumber,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setReplyError(data.error ?? "返信文の生成に失敗しました");
        return;
      }
      setCases(
        (prev) =>
          prev?.map((item) =>
            item.id === c.id ? { ...item, replyDraft: data.reply } : item
          ) ?? prev
      );
      await patchCase(c.id, { replyDraft: data.reply });
    } catch {
      setReplyError("通信エラーが発生しました");
    } finally {
      setGeneratingReplyId(null);
    }
  };

  const toggleChat = (id: string) => {
    setChatLoadError(null);
    setChatSendError(null);
    if (expandedChatCaseId === id) {
      setExpandedChatCaseId(null);
      setChatMessages([]);
    } else {
      setChatMessages([]);
      setExpandedChatCaseId(id);
    }
  };

  const handleStaffSend = async (text: string) => {
    if (expandedChatCaseId === null) return;
    setChatSending(true);
    setChatSendError(null);
    try {
      const res = await fetch(
        `/api/staff/cases/${expandedChatCaseId}/messages`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text }),
        }
      );
      const data = await res.json();
      if (!res.ok) {
        setChatSendError(data.error ?? "送信に失敗しました");
        return;
      }
      setChatMessages((prev) => [...prev, data.message]);
      setCases(
        (prev) =>
          prev?.map((c) => (c.id === expandedChatCaseId ? data.case : c)) ??
          prev
      );
    } catch {
      setChatSendError("通信エラーが発生しました");
    } finally {
      setChatSending(false);
    }
  };

  const handleFinalizeSchedule = async (date: string, text: string) => {
    if (expandedChatCaseId === null) return;
    setChatFinalizing(true);
    setChatSendError(null);
    try {
      const res = await fetch(
        `/api/staff/cases/${expandedChatCaseId}/messages`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text, scheduledDate: date }),
        }
      );
      const data = await res.json();
      if (!res.ok) {
        setChatSendError(data.error ?? "確定に失敗しました");
        return;
      }
      setChatMessages((prev) => [...prev, data.message]);
      setCases(
        (prev) =>
          prev?.map((c) => (c.id === expandedChatCaseId ? data.case : c)) ??
          prev
      );
    } catch {
      setChatSendError("通信エラーが発生しました");
    } finally {
      setChatFinalizing(false);
    }
  };

  const caseList = cases ?? [];
  const sortedCases = [...caseList].sort(
    (a, b) =>
      STATUS_ORDER[a.status] - STATUS_ORDER[b.status] ||
      URGENCY_ORDER[a.urgency] - URGENCY_ORDER[b.urgency]
  );
  const urgentCount = caseList.filter(
    (c) => c.urgency === "緊急" && c.status !== "対応済み"
  ).length;
  const pendingEscalationCount = caseList.filter(
    (c) => c.hasPendingEscalation
  ).length;

  return (
    <div className="flex min-h-screen flex-col items-center bg-zinc-50 px-4 py-16 font-sans dark:bg-black">
      <main className="flex w-full max-w-2xl flex-col gap-6">
        <div>
          <h1 className="text-2xl font-semibold text-zinc-900 dark:text-zinc-50">
            TriageDesk
          </h1>
          <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
            不動産の現場に届く問い合わせ・トラブル連絡文をAIがカテゴリ分類・緊急度判定します。入居者はチャットからも直接相談できます。
          </p>
          <Link
            href="/chat/new"
            className="mt-2 inline-block text-xs text-blue-600 underline-offset-2 hover:underline dark:text-blue-400"
          >
            入居者用チャット画面を開く（/chat/new）
          </Link>
        </div>

        <div className="flex flex-col gap-3 rounded-lg border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
          <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">
            導入効果の試算
          </p>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                人力での仕分け
              </p>
              <p className="text-lg font-semibold text-zinc-900 dark:text-zinc-50">
                1件あたり約5分
              </p>
            </div>
            <div>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                AIによる判定
              </p>
              <p className="text-lg font-semibold text-zinc-900 dark:text-zinc-50">
                1件あたり数秒
              </p>
            </div>
            <div>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                月間300件と仮定した場合
              </p>
              <p className="text-lg font-semibold text-zinc-900 dark:text-zinc-50">
                約25時間／月 削減
              </p>
            </div>
          </div>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            ※「1件あたり5分」「月間300件」は一般的な目安として置いた仮定値であり、実測値ではありません。均一な基準で毎回判定するため、繁忙時の人的な見落としのばらつきを抑える効果も見込めますが、こちらも未検証です。
          </p>
        </div>

        <div className="flex flex-col gap-3 rounded-lg border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
          <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">
            電話受付（スタッフ代理入力）
          </p>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            電話で聞き取った内容を貼り付けて判定し、内容を確認してから案件として登録します。
          </p>

          <div className="flex flex-col gap-2">
            <p className="text-xs font-semibold text-zinc-500 dark:text-zinc-400">
              サンプル案件を試す
            </p>
            <div className="flex flex-wrap gap-2">
              {SAMPLE_CASES.map((sample) => (
                <button
                  key={sample.label}
                  type="button"
                  onClick={() => setText(sample.text)}
                  className="rounded-full border border-zinc-300 px-3 py-1 text-xs text-zinc-700 transition-colors hover:border-zinc-500 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-900"
                >
                  {sample.label}
                </button>
              ))}
            </div>
          </div>

          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={2000}
            rows={6}
            placeholder="例：夜中に上階から水が漏れてきて天井にシミができています。至急見てもらえますか。"
            className="w-full resize-none rounded-lg border border-zinc-300 bg-white p-4 text-sm text-zinc-900 outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-50"
          />

          <div className="flex items-center justify-between">
            <span className="text-xs text-zinc-500 dark:text-zinc-400">
              {text.length} / 2000
            </span>
            <button
              onClick={handleSubmit}
              disabled={isLoading || text.trim().length === 0}
              className="rounded-full bg-zinc-900 px-6 py-2 text-sm font-medium text-white transition-colors hover:bg-zinc-700 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-zinc-50 dark:text-zinc-900 dark:hover:bg-zinc-300"
            >
              {isLoading ? "判定中..." : "判定する"}
            </button>
          </div>

          {error && (
            <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">
              {error}
            </p>
          )}

          {result !== null && (
            <div className="flex flex-col gap-3">
              <ResultCard result={result} />

              {result.applianceType !== "なし" && (
                <div className="flex flex-col gap-3 rounded-lg border border-zinc-200 bg-zinc-50 p-4 dark:border-zinc-800 dark:bg-zinc-950">
                  <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">
                    業者手配に向けた追加情報：
                    {APPLIANCE_GUIDANCE[result.applianceType].label}
                  </p>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    {APPLIANCE_GUIDANCE[result.applianceType].hint}
                    写真を添付するか、型式を直接ご入力ください。
                  </p>

                  <div className="flex flex-col gap-1">
                    <label className="text-xs font-semibold text-zinc-500 dark:text-zinc-400">
                      型式が確認できる写真（任意）
                    </label>
                    <div className="flex flex-wrap items-center gap-2">
                      <label className="cursor-pointer rounded-full bg-blue-600 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-blue-500">
                        写真を添付する
                        <input
                          type="file"
                          accept="image/*"
                          onChange={(e) => {
                            const file = e.target.files?.[0] ?? null;
                            setPhotoFile(file);
                            if (file) setModelNumber("");
                          }}
                          className="hidden"
                        />
                      </label>
                      {photoFile && (
                        <>
                          <span className="text-xs text-zinc-600 dark:text-zinc-300">
                            選択中：{photoFile.name}
                          </span>
                          <button
                            type="button"
                            onClick={() => setPhotoFile(null)}
                            className="text-xs text-zinc-400 underline-offset-2 hover:text-zinc-600 hover:underline dark:hover:text-zinc-200"
                          >
                            取り消す
                          </button>
                        </>
                      )}
                    </div>
                    {photoFile && (
                      <p className="text-xs text-zinc-500 dark:text-zinc-400">
                        プレビュー・保存はされません。添付有無のみ記録されます。
                      </p>
                    )}
                  </div>

                  {photoFile === null && (
                    <div className="flex flex-col gap-1">
                      <label className="text-xs font-semibold text-zinc-500 dark:text-zinc-400">
                        型式番号
                      </label>
                      <input
                        type="text"
                        value={modelNumber}
                        onChange={(e) => setModelNumber(e.target.value)}
                        placeholder={
                          result.applianceType === "エアコン"
                            ? "例：RAS-XXXX"
                            : "型式番号"
                        }
                        className="w-full rounded-lg border border-zinc-300 bg-white p-2.5 text-sm text-zinc-900 outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-50"
                      />
                    </div>
                  )}

                  {result.applianceType === "エアコン" && (
                    <div className="flex flex-col gap-1">
                      <label className="text-xs font-semibold text-zinc-500 dark:text-zinc-400">
                        室外機の設置場所
                      </label>
                      <select
                        value={outdoorUnitLocation}
                        onChange={(e) => setOutdoorUnitLocation(e.target.value)}
                        className="w-full rounded-lg border border-zinc-300 bg-white p-2.5 text-sm text-zinc-900 outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-50"
                      >
                        <option value="">選択してください</option>
                        {OUTDOOR_UNIT_LOCATIONS.map((loc) => (
                          <option key={loc} value={loc}>
                            {loc}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>
              )}

              {registerError && (
                <p className="text-xs text-red-600 dark:text-red-400">
                  {registerError}
                </p>
              )}

              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={handleRegister}
                  disabled={isRegistering}
                  className="rounded-full bg-zinc-900 px-5 py-2 text-xs font-medium text-white hover:bg-zinc-700 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-zinc-50 dark:text-zinc-900 dark:hover:bg-zinc-300"
                >
                  {isRegistering ? "登録中..." : "案件として登録"}
                </button>
              </div>
            </div>
          )}
        </div>

        {fetchError && (
          <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">
            {fetchError}
          </p>
        )}

        {caseList.length > 0 && (
          <div className="flex flex-col gap-3 border-t border-zinc-200 pt-6 dark:border-zinc-800">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">
                案件ダッシュボード
              </h2>
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`rounded-full px-3 py-1 text-xs font-semibold ${
                    urgentCount > 0
                      ? "bg-red-600 text-white"
                      : "bg-zinc-200 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
                  }`}
                >
                  未対応の緊急案件：{urgentCount}件
                </span>
                {pendingEscalationCount > 0 && (
                  <span className="rounded-full bg-amber-500 px-3 py-1 text-xs font-semibold text-white">
                    要対応（チャット）：{pendingEscalationCount}件
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => exportCasesAsCsv(sortedCases)}
                  className="text-xs text-zinc-400 underline-offset-2 hover:text-zinc-600 hover:underline dark:hover:text-zinc-200"
                >
                  CSVエクスポート
                </button>
              </div>
            </div>

            {replyError && (
              <p className="text-xs text-red-600 dark:text-red-400">
                {replyError}
              </p>
            )}

            <ul className="flex flex-col gap-2">
              {sortedCases.map((c) => (
                <li
                  key={c.id}
                  className={`flex flex-col gap-1 rounded-lg border p-3 ${
                    c.status === "対応済み"
                      ? "border-zinc-200 bg-zinc-100 opacity-60 dark:border-zinc-800 dark:bg-zinc-900"
                      : URGENCY_STYLES[c.urgency].card
                  }`}
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${URGENCY_STYLES[c.urgency].badge}`}
                    >
                      {c.urgency}
                    </span>
                    <span className="rounded-full bg-zinc-200 px-2.5 py-0.5 text-xs font-medium text-zinc-800 dark:bg-zinc-800 dark:text-zinc-200">
                      {c.category}
                    </span>
                    <span className="rounded-full bg-zinc-100 px-2.5 py-0.5 text-xs text-zinc-500 dark:bg-zinc-900 dark:text-zinc-400">
                      {c.origin === "chat" ? "チャット" : "電話"}
                    </span>
                    {c.hasPendingEscalation && (
                      <span className="rounded-full bg-amber-500 px-2.5 py-0.5 text-xs font-semibold text-white">
                        要対応
                      </span>
                    )}
                    <span className="text-xs text-zinc-500 dark:text-zinc-400">
                      {new Date(c.judgedAt).toLocaleString("ja-JP")}
                    </span>
                    <select
                      value={c.status}
                      onChange={(e) =>
                        updateStatus(c.id, e.target.value as CaseStatus)
                      }
                      className="ml-auto rounded-full border border-zinc-300 bg-white px-2.5 py-1 text-xs text-zinc-700 outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200"
                    >
                      {CASE_STATUSES.map((s) => (
                        <option key={s} value={s}>
                          {s}
                        </option>
                      ))}
                    </select>
                  </div>
                  {c.tenantProfile && (
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">
                      {c.tenantProfile.propertyName} {c.tenantProfile.roomNumber}
                      号室／{c.tenantProfile.tenantName}様／
                      {c.tenantProfile.contactInfo}
                    </p>
                  )}
                  <p className="truncate text-sm text-zinc-700 dark:text-zinc-300">
                    {c.text}
                  </p>
                  {(c.modelNumber || c.outdoorUnitLocation || c.hasPhoto) && (
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">
                      {c.modelNumber && `型式：${c.modelNumber}`}
                      {c.outdoorUnitLocation &&
                        `　室外機：${c.outdoorUnitLocation}`}
                      {c.hasPhoto && "　写真添付あり"}
                    </p>
                  )}
                  {c.status === "対応中" && (
                    <label className="mt-1 flex items-center gap-2 text-xs text-zinc-600 dark:text-zinc-300">
                      訪問・工事予定日（任意・入居者と調整後に記入）
                      <input
                        type="date"
                        value={c.scheduledDate ?? ""}
                        onChange={(e) =>
                          updateScheduledDate(c.id, e.target.value)
                        }
                        className="rounded-md border border-zinc-300 bg-white px-2 py-1 text-xs text-zinc-900 outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-50"
                      />
                    </label>
                  )}
                  {c.status !== "対応中" && c.scheduledDate && (
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">
                      訪問・工事予定日：{c.scheduledDate}
                    </p>
                  )}
                  {c.status === "対応中" && (
                    <div className="mt-1 flex flex-col gap-1.5 border-t border-zinc-200 pt-2 dark:border-zinc-800">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => generateReply(c)}
                          disabled={generatingReplyId === c.id}
                          className="rounded-full bg-blue-600 px-3 py-1 text-xs font-medium text-white transition-colors hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {generatingReplyId === c.id
                            ? "生成中..."
                            : c.replyDraft
                              ? "候補日確認の返信文を再生成"
                              : "候補日確認の返信文を生成"}
                        </button>
                      </div>
                      {c.replyDraft !== undefined && (
                        <>
                          <textarea
                            value={c.replyDraft}
                            onChange={(e) =>
                              updateReplyDraft(c.id, e.target.value)
                            }
                            rows={4}
                            className="w-full resize-none rounded-lg border border-zinc-300 bg-white p-2.5 text-xs text-zinc-900 outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-50"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              navigator.clipboard.writeText(c.replyDraft ?? "")
                            }
                            className="self-end text-xs text-zinc-400 underline-offset-2 hover:text-zinc-600 hover:underline dark:hover:text-zinc-200"
                          >
                            コピー
                          </button>
                        </>
                      )}
                    </div>
                  )}
                  {c.origin === "chat" && (
                    <div className="mt-1 border-t border-zinc-200 pt-2 dark:border-zinc-800">
                      <button
                        type="button"
                        onClick={() => toggleChat(c.id)}
                        className="text-xs text-blue-600 underline-offset-2 hover:underline dark:text-blue-400"
                      >
                        {expandedChatCaseId === c.id
                          ? "チャットを閉じる"
                          : "チャットを開く"}
                      </button>
                      {expandedChatCaseId === c.id && (
                        <div className="mt-2">
                          {chatLoadError && (
                            <p className="mb-2 text-xs text-red-600 dark:text-red-400">
                              {chatLoadError}
                            </p>
                          )}
                          <CaseChatThread
                            messages={chatMessages}
                            viewer="staff"
                            onSend={handleStaffSend}
                            sending={chatSending}
                            error={chatSendError}
                            onFinalizeSchedule={handleFinalizeSchedule}
                            finalizingSchedule={chatFinalizing}
                          />
                        </div>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
      </main>
    </div>
  );
}
