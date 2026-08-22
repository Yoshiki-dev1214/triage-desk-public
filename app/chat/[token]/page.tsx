"use client";

import { use, useEffect, useState } from "react";
import { CaseChatThread } from "../CaseChatThread";
import type { ChatMessage, TriageCase } from "@/lib/types";

const POLL_INTERVAL_MS = 4000;

export default function TenantChatPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = use(params);
  const [triageCase, setTriageCase] = useState<TriageCase | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    let cancelled = false;

    const poll = async () => {
      try {
        const res = await fetch(`/api/chat/${token}`);
        const data = await res.json();
        if (cancelled) return;
        if (!res.ok) {
          setLoadError(data.error ?? "読み込みに失敗しました");
          return;
        }
        setTriageCase(data.case);
        setMessages(data.messages);
        setLoadError(null);
      } catch {
        if (!cancelled) setLoadError("通信エラーが発生しました");
      }
    };

    poll();
    const interval = setInterval(poll, POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [token]);

  const handleSend = async (text: string, photoFile?: File | null) => {
    setSending(true);
    setSendError(null);
    try {
      let photoUrl: string | undefined;
      if (photoFile) {
        const uploadForm = new FormData();
        uploadForm.append("file", photoFile);
        const uploadRes = await fetch(`/api/chat/${token}/photo`, {
          method: "POST",
          body: uploadForm,
        });
        const uploadData = await uploadRes.json();
        if (!uploadRes.ok) {
          setSendError(uploadData.error ?? "写真のアップロードに失敗しました");
          return;
        }
        photoUrl = uploadData.url;
      }

      const res = await fetch(`/api/chat/${token}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, photoUrl }),
      });
      const data = await res.json();
      if (!res.ok) {
        setSendError(data.error ?? "送信に失敗しました");
        return;
      }
      setMessages((prev) => [
        ...prev,
        data.tenantMessage,
        ...(data.aiMessage ? [data.aiMessage] : []),
      ]);
    } catch {
      setSendError("通信エラーが発生しました");
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col items-center bg-zinc-50 px-4 py-16 font-sans dark:bg-black">
      <main className="flex w-full max-w-2xl flex-col gap-6">
        <div>
          <h1 className="text-2xl font-semibold text-zinc-900 dark:text-zinc-50">
            TriageDesk チャット
          </h1>
          {triageCase?.tenantProfile && (
            <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
              {triageCase.tenantProfile.propertyName}{" "}
              {triageCase.tenantProfile.roomNumber} 号室 /{" "}
              {triageCase.tenantProfile.tenantName} 様
            </p>
          )}
        </div>

        {loadError && (
          <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">
            {loadError}
          </p>
        )}

        {triageCase?.scheduledDate && (
          <p className="rounded-lg bg-green-50 p-3 text-sm text-green-700 dark:bg-green-950 dark:text-green-300">
            訪問・工事予定日：{triageCase.scheduledDate}
          </p>
        )}

        <CaseChatThread
          messages={messages}
          viewer="tenant"
          onSend={handleSend}
          sending={sending}
          error={sendError}
          allowPhotoAttachment
        />

        <p className="text-xs text-zinc-400 dark:text-zinc-500">
          このページのURLをブックマークすると、後からやり取りを再開できます。
        </p>
      </main>
    </div>
  );
}
