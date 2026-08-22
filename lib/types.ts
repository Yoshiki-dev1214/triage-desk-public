export type ApplianceType = "エアコン" | "温水便座" | "なし";

export type TriageResult = {
  category: string;
  urgency: "緊急" | "要対応" | "通常";
  reason: string;
  action: string;
  applianceType: ApplianceType;
};

export type CaseStatus = "受付" | "対応中" | "対応済み";

export const CASE_STATUSES: readonly CaseStatus[] = ["受付", "対応中", "対応済み"];

export const STATUS_ORDER: Record<CaseStatus, number> = {
  受付: 0,
  対応中: 1,
  対応済み: 2,
};

export const URGENCY_ORDER: Record<TriageResult["urgency"], number> = {
  緊急: 0,
  要対応: 1,
  通常: 2,
};

export type TenantProfile = {
  propertyName: string;
  roomNumber: string;
  tenantName: string;
  contactInfo: string;
};

export type TriageCase = TriageResult & {
  id: string;
  text: string;
  judgedAt: number;
  status: CaseStatus;
  modelNumber?: string;
  outdoorUnitLocation?: string;
  hasPhoto?: boolean;
  // 工事・訪問対応など入居者との日程調整が必要な案件向けの予定日（任意・YYYY-MM-DD）。
  scheduledDate?: string;
  // AIが生成した日程調整用の返信文下書き（編集可能）。
  replyDraft?: string;
  // 案件の発生経路。chatは入居者チャットからの新規相談、phoneは従来通りスタッフの電話代入力。
  origin: "chat" | "phone";
  // origin === "chat" の案件にのみ存在する、入居者が入力したプロフィール情報。
  tenantProfile?: TenantProfile;
  // origin === "chat" の案件にのみ存在する、入居者がチャットに再訪問するためのトークン。
  returnToken?: string;
  // チャット内で人間対応が必要と判定されたメッセージが未対応のまま残っているかどうか。
  // ダッシュボードでのバッジ表示用に、案件更新のたびにサーバー側で再計算して保存する。
  hasPendingEscalation?: boolean;
};

export type ChatSender = "tenant" | "ai" | "staff";

export type ChatMessageTier = "ai_complete" | "scheduling" | "escalate";

export type ChatMessage = {
  id: string;
  caseId: string;
  sender: ChatSender;
  text: string;
  sentAt: number;
  // sender === "tenant" のメッセージにのみ付与される、AIによる分類結果。
  classification?: {
    tier: ChatMessageTier;
    requiresHuman: boolean;
    escalationReason?: string;
    keywordHit?: string;
  };
  // sender === "ai" のメッセージが自動返信であることを示す。
  isAutoReply?: boolean;
  // sender === "staff" のメッセージが訪問・工事予定日の確定連絡であることを示す。
  isScheduleFinalization?: boolean;
  // 入居者が添付した現地写真のURL（Vercel Blob）。
  photoUrl?: string;
};
