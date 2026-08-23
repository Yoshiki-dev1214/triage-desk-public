# API Rate Limit / Cost Control 監査

写真添付・入居者チャット・スタッフ案件管理の追加に伴い、全Route Handlerを対象に
Rate LimitとAI Cost Controlを監査し、リスクベースで対策を統一した記録。

## 監査結果

| Endpoint | Method | 区分 | Auth | Same-Origin | Rate Limit | Claude呼び出し | Redis R/W | Blob R/W | 課金リスク | データ増加リスク |
|---|---|---|---|---|---|---|---|---|---|---|
| `/api/triage` | POST | Staff | Basic認証（proxy.ts） | ○ | KV `triage` 5/60s・IP単位 | ○ | - | - | あり | なし |
| `/api/chat/start` | POST | Public | なし | ○ | KV `chat-start` 5/60s・IP単位 | ○（triageと日次予算共有） | W | - | あり | あり |
| `/api/chat/[token]` | GET | Public(token) | トークン所持前提 | ○ | KV `chat-poll` 30/60s・ip+token | なし | R | - | なし | なし |
| `/api/chat/[token]/messages` | POST | Public(token) | トークン所持前提 | ○ | KV `chat-message` 5/60s・token単位 | ○ | R/W | - | あり | あり |
| `/api/chat/[token]/photo` | POST | Public(token) | トークン所持前提 | ○ | KV `chat-photo` 10/60s・token単位 | なし | R | W | なし | あり（Blob） |
| `/api/reply` | POST | Staff | Basic認証（proxy.ts） | ○ | KV `reply` 5/60s・IP単位 | ○ | - | - | あり | なし |
| `/api/staff/cases` | GET | Staff | Basic認証 | ○ | なし | なし | R | - | なし | なし |
| `/api/staff/cases` | POST | Staff | Basic認証 | ○ | KV `staff-cases` 20/60s・IP単位 | なし | W | - | なし | あり |
| `/api/staff/cases/[id]` | PATCH | Staff | Basic認証 | ○ | KV `staff-case-patch` 30/60s | なし | W | - | なし | なし |
| `/api/staff/cases/[id]/messages` | GET | Staff | Basic認証 | ○ | なし | なし | R | - | なし | なし |
| `/api/staff/cases/[id]/messages` | POST | Staff | Basic認証 | ○ | KV `staff-case-messages` 30/60s | なし | W | - | なし | あり |
| `/api/cron/cleanup-photos` | GET | Cron | `CRON_SECRET` | 対象外（Cron呼び出し） | なし | なし | - | R/削除 | なし | なし（削除のみ） |

監査時点で見つかった問題：

- `/api/chat/[token]/messages`：token単位のレート制限はあるが、AI呼び出しの日次予算がなかった。有効な1トークンを制限値いっぱいで回し続けると、triage側の日次上限とは無関係に無制限に近いAI呼び出しが可能だった。
- `/api/reply`：レート制限がインメモリ実装（サーバーレスインスタンスごとに独立し、複数インスタンス起動時に実効上限が緩む）で、かつ日次予算が一切なかった。加えて当時はStaff認証の対象外で実質public（その後`proxy.ts`のmatcherに`/api/triage`・`/api/reply`を追加し、両endpointともStaff Basic認証の対象として解消済み）。

## リスクベース分類と対応

**A（Rate Limit/Cost Control必須・要修正 → 対応済み）**
- `/api/chat/[token]/messages`：チャット分類専用の日次予算（`chat-classify-daily`、デフォルト500/日）を追加
- `/api/reply`：レート制限をKV版（インスタンス横断で共有）に統一し、専用の日次予算（`reply-daily`、デフォルト200/日）を追加

**A（必須・既に充足、変更不要）**
- `/api/triage`、`/api/chat/start`：KV共有レート制限＋日次予算（`classify-daily`、デフォルト300/日、両者で共有）で既にカバー

**C（不要・現状で十分、変更なし）**
- `/api/chat/[token]`（poll）、`/api/chat/[token]/photo`：Claude課金なし。既存のレート制限・サイズ上限（8MB）・MIME allowlist・Blob 30日retention cronで十分
- `/api/staff/*`：Basic認証で保護済み、Claude課金なし。POST/PATCHは既にKVレート制限あり。GET（一覧・メッセージ取得）はレート制限がないが読み取り専用でコスト/DoSリスクが低いため対象外（過剰設計を避けるため見送り）
- `/api/cron/cleanup-photos`：`CRON_SECRET`で保護され非公開のため不要

## 日次予算の設計根拠

Claude APIを呼ぶ3系統の機能ごとに、独立した日次呼び出し上限を設定した（`lib/apiGuard.ts`の`createDailyBudgetLimiter`で共通実装、`kvIncr`/`kvPExpire`による日付キー・固定ウィンドウ方式）。

| 機能 | 環境変数 | デフォルト | 理由 |
|---|---|---|---|
| トリアージ判定（`/api/triage`・`/api/chat/start`） | `TRIAGE_DAILY_CALL_LIMIT` | 300 | 既存の値を踏襲（変更なし） |
| チャット応答分類（`/api/chat/[token]/messages`） | `CHAT_DAILY_CALL_LIMIT` | 500 | 1案件のトリアージに対し会話は複数メッセージ往復する前提のため、トリアージよりやや高めに設定 |
| 返信文生成（`/api/reply`） | `REPLY_DAILY_CALL_LIMIT` | 200 | スタッフがダッシュボードから案件ごとに手動で使う想定の機能で、呼び出し頻度はトリアージより低いため控えめに設定 |

## Rate Limit実装の確認事項

- **インスタンス横断で共有されるか**：Claude APIを呼ぶ全endpoint（`/api/triage`・`/api/chat/start`・`/api/chat/[token]/messages`・`/api/reply`）はすべてKV（Redis）版の`createKvRateLimiter`を使用。サーバーレス関数のインスタンスをまたいで共有される
- **キーの分離**：`ratelimit:{routeName}:{key}`の形式でendpointごとに名前空間を分離しており、endpoint間で衝突しない（`lib/apiGuard.test.ts`・`app/api/reply/route.test.ts`で検証）
- **IP/token単位の妥当性**：IP単位（`/api/triage`・`/api/chat/start`・`/api/reply`）とtoken単位（`/api/chat/[token]/messages`・`/api/chat/[token]/photo`）を使い分けている。チャット系はtoken単位（同一集合住宅の共有IPで他入居者を巻き込まないため）、それ以外はIP単位
- **`x-forwarded-for`の信頼性**：先頭値を無条件に採用する既存実装のまま変更していない。Vercel環境ではこのヘッダはプラットフォームが設定するため、外部から偽装できない前提
- **TTL**：レート制限は固定ウィンドウ幅（60秒）、日次予算は24時間で`kvPExpire`により自動失効する
- **Redis障害時の挙動**：`kvIncr`が例外を投げるとリクエスト全体が失敗する（fail-closed）。Rate Limit/Cost Control目的においては、Redis障害時にAPIが素通りしてしまうより安全な挙動として意図的に許容している
- **429レスポンス**：レート制限超過・日次予算超過のいずれもJSONエラーボディ付きの`429 Too Many Requests`を返す

## AI Cost Control の状態（Claude呼び出し4endpoint共通）

| 項目 | `/api/triage`・`/api/chat/start` | `/api/chat/[token]/messages` | `/api/reply` |
|---|---|---|---|
| Rate Limit | KV・IP単位 5/60s | KV・token単位 5/60s | KV・IP単位 5/60s |
| 入力文字数制限 | 2000字 | 2000字 | 2000字（切り詰め） |
| `max_tokens` | 1024 | 1024 | 1024 |
| 日次上限 | 300（共有） | 500 | 200 |
| timeout/retry | Anthropic SDKデフォルト（明示設定なし、3endpoint共通） | 同左 | 同左 |

timeout/retryは3endpointとも既存のSDKデフォルト挙動のままで統一されており、今回変更していない。
