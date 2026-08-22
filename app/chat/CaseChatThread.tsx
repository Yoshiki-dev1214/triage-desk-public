"use client";

import { useState } from "react";
import type { ChatMessage, ChatSender } from "@/lib/types";

type Viewer = "tenant" | "staff";

// 表示側から見て「自分自身の発言」を判定する。tenant画面ではtenant発言、
// staff画面ではstaff発言を右寄せにする。
function isOwnMessage(sender: ChatSender, viewer: Viewer): boolean {
  return (viewer === "tenant" && sender === "tenant") ||
    (viewer === "staff" && sender === "staff");
}

// エスカレーション済み（人間対応が必要）のメッセージのうち、それより後にスタッフの
// 発言が無いものだけを「未対応」として扱う。別フラグを持たず発言順から推論する。
function isPendingEscalation(messages: ChatMessage[], index: number): boolean {
  const target = messages[index];
  if (!target.classification?.requiresHuman) return false;
  return !messages
    .slice(index + 1)
    .some((m) => m.sender === "staff");
}

const SENDER_LABEL: Record<ChatSender, string> = {
  tenant: "入居者",
  ai: "AI",
  staff: "スタッフ",
};

function MessageBubble({
  message,
  viewer,
  pending,
}: {
  message: ChatMessage;
  viewer: Viewer;
  pending: boolean;
}) {
  const own = isOwnMessage(message.sender, viewer);
  return (
    <div className={`flex flex-col ${own ? "items-end" : "items-start"}`}>
      <div className="mb-1 flex items-center gap-1.5 text-xs text-zinc-500 dark:text-zinc-400">
        <span>{SENDER_LABEL[message.sender]}</span>
        {message.isAutoReply && (
          <span className="rounded-full bg-blue-100 px-2 py-0.5 text-[10px] font-medium text-blue-700 dark:bg-blue-950 dark:text-blue-300">
            AI自動応答
          </span>
        )}
        {message.isScheduleFinalization && (
          <span className="rounded-full bg-green-100 px-2 py-0.5 text-[10px] font-medium text-green-700 dark:bg-green-950 dark:text-green-300">
            予定日確定
          </span>
        )}
      </div>
      <div
        className={`flex max-w-[85%] flex-col gap-2 rounded-lg px-3 py-2 text-sm whitespace-pre-wrap ${
          own
            ? "bg-zinc-900 text-white dark:bg-zinc-50 dark:text-zinc-900"
            : message.sender === "ai"
              ? "bg-blue-50 text-zinc-900 dark:bg-blue-950 dark:text-zinc-100"
              : "bg-zinc-100 text-zinc-900 dark:bg-zinc-800 dark:text-zinc-100"
        }`}
      >
        {message.photoUrl && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={message.photoUrl}
            alt="入居者が添付した現地写真"
            className="max-h-64 max-w-full rounded-md object-contain"
          />
        )}
        {message.text}
      </div>
      {pending && (
        <p className="mt-1 text-[11px] font-medium text-amber-600 dark:text-amber-400">
          担当者が確認中です
          {message.classification?.escalationReason &&
            `（${message.classification.escalationReason}）`}
        </p>
      )}
    </div>
  );
}

export function CaseChatThread({
  messages,
  viewer,
  onSend,
  sending,
  error,
  onFinalizeSchedule,
  finalizingSchedule,
  allowPhotoAttachment,
}: {
  messages: ChatMessage[];
  viewer: Viewer;
  onSend: (text: string, photoFile?: File | null) => void;
  sending: boolean;
  error?: string | null;
  onFinalizeSchedule?: (date: string, text: string) => void;
  finalizingSchedule?: boolean;
  allowPhotoAttachment?: boolean;
}) {
  const [text, setText] = useState("");
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [scheduleDate, setScheduleDate] = useState("");
  const [scheduleText, setScheduleText] = useState("");

  const handleSend = () => {
    if (text.trim().length === 0) return;
    onSend(text, photoFile);
    setText("");
    setPhotoFile(null);
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex max-h-96 flex-col gap-3 overflow-y-auto rounded-lg border border-zinc-200 bg-white p-3 dark:border-zinc-800 dark:bg-zinc-950">
        {messages.length === 0 && (
          <p className="text-xs text-zinc-400 dark:text-zinc-500">
            まだメッセージがありません。
          </p>
        )}
        {messages.map((m, i) => (
          <MessageBubble
            key={m.id}
            message={m}
            viewer={viewer}
            pending={isPendingEscalation(messages, i)}
          />
        ))}
      </div>

      {error && (
        <p className="text-xs text-red-600 dark:text-red-400">{error}</p>
      )}

      {allowPhotoAttachment && (
        <div className="flex flex-wrap items-center gap-2">
          <label className="cursor-pointer rounded-full border border-zinc-300 px-3 py-1 text-xs text-zinc-700 transition-colors hover:border-zinc-500 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-900">
            写真を添付する
            <input
              type="file"
              accept="image/*"
              onChange={(e) => setPhotoFile(e.target.files?.[0] ?? null)}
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
      )}

      <div className="flex gap-2">
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={2000}
          rows={2}
          placeholder="メッセージを入力"
          className="w-full resize-none rounded-lg border border-zinc-300 bg-white p-2.5 text-sm text-zinc-900 outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-50"
        />
        <button
          type="button"
          onClick={handleSend}
          disabled={sending || text.trim().length === 0}
          className="shrink-0 self-end rounded-full bg-zinc-900 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-zinc-700 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-zinc-50 dark:text-zinc-900 dark:hover:bg-zinc-300"
        >
          {sending ? "送信中..." : "送信"}
        </button>
      </div>

      {viewer === "staff" && onFinalizeSchedule && (
        <div className="flex flex-col gap-1.5 rounded-lg border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-zinc-900">
          <p className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">
            訪問・工事予定日を確定して連絡
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="date"
              value={scheduleDate}
              onChange={(e) => setScheduleDate(e.target.value)}
              className="rounded-md border border-zinc-300 bg-white px-2 py-1 text-xs text-zinc-900 outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-50"
            />
            <input
              type="text"
              value={scheduleText}
              onChange={(e) => setScheduleText(e.target.value)}
              placeholder="添える一言（任意）"
              className="min-w-[10rem] flex-1 rounded-md border border-zinc-300 bg-white px-2 py-1 text-xs text-zinc-900 outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-50"
            />
            <button
              type="button"
              onClick={() => {
                if (!scheduleDate) return;
                onFinalizeSchedule(scheduleDate, scheduleText);
                setScheduleDate("");
                setScheduleText("");
              }}
              disabled={finalizingSchedule || !scheduleDate}
              className="rounded-full bg-green-600 px-3 py-1 text-xs font-medium text-white transition-colors hover:bg-green-500 disabled:cursor-not-allowed disabled:opacity-50"
            >
              確定して連絡
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
