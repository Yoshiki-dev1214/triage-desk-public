# TriageDesk（トリアージデスク）

不動産の現場（賃貸・売買・管理）に届く問い合わせ・トラブル連絡文をAIが読み取り、**カテゴリ分類**と**緊急度判定**を自動で行い、対応の優先順位づけと見落とし防止を実現するWebツールです。

## Demo

https://triage-desk-gamma.vercel.app/

※スタッフ画面（`/`）はBasic認証が必要です。入居者向けチャット（`/chat/new`）は認証不要で試せます。

## Tech

Next.js（App Router）/ TypeScript / Claude API / Redis / Vercel Blob / Vitest / GitHub Actions

## Key Points

- 不動産実務の判断基準をAIのトリアージ・エスカレーション判定基準へ反映
- Claude Tool Use（forced tool call）+ runtime validationで構造化出力を安定化
- Human-in-the-loop：危険ワードのバックストップを併用し、判定が割れたら安全側（人間対応）へ
- Staff / Tenant / Cronでセキュリティ制御を分離（Basic認証 / returnToken・Same-Origin / CRON_SECRET）
- 45件の自動テスト + GitHub Actions CI（lint → typecheck → test → build）

![トップ画面](public/screenshots/01-top.png)

![AIによる判定結果](public/screenshots/02-result.png)

![案件ダッシュボード](public/screenshots/03-dashboard.png)

![入居者チャットのAI自動応答](public/screenshots/04-chat.png)

## 課題

不動産業務では、入居者・顧客からの多様な連絡（設備トラブル、契約・物件に関する問い合わせ、緊急案件など）が日々大量に届きます。その中に紛れた緊急案件——水漏れ、ガス臭、鍵の閉め出し、エレベーター停止など人命・財産に直結するもの——を、人力で仕分けているのが現状です。この見落としがトラブルの重大化・クレーム化・機会損失に直結します。

賃貸仲介・売買仲介・賃貸管理を一貫して経験した実務者として、現場に届く連絡の質・緊急度を見分ける肌感覚があります。TriageDeskは、その実務知識をAIの判定基準として設計したツールです。カテゴリ・サンプル案件は「賃貸管理」だけでなく賃貸仲介・売買仲介の文脈もカバーしており、不動産取引・管理プロセス全般に届く連絡のトリアージを想定しています。

## 解決

トラブル連絡文（自由記述テキスト）を入力すると、AI（Claude API）が以下を自動で返します。

- **カテゴリ**（水回り／電気・ガス／鍵・防犯／空調／騒音・近隣／設備故障／契約・手続き／物件問い合わせ／その他）
- **緊急度**（緊急〔即時対応〕／要対応〔当日〜翌日〕／通常〔数日内〕）
- **判定理由**（なぜその緊急度と判断したか）
- **推奨アクション**（次に取るべき対応）

判定結果はRedisに永続化され、緊急度順に並ぶスタッフ用ダッシュボードとして表示されます。「未対応の緊急案件：N件」を常に上部に表示することで、繁忙時でも緊急案件を見落とさない状態を作ります。

分類・緊急度判定に加えて、以下も実装しています。

- **入居者チャット**：入居者はトークン付きURLから、電話を介さずに直接AIとチャットで相談できる。入居者の発言はメッセージ単位でAIが分類し、「AIのみで完結」「日程調整が必要」「人間対応が必要（エスカレーション）」の3段階（tier）に振り分ける。
- **AI自動応答 + Human-in-the-loop**：AIのみで完結できる相談にはAIが自動返信する一方、危険ワードのキーワードバックストップも併用し、`requiresHuman`が立った時点でAIは返信を止めてスタッフの人間判断に委ねる（AI判定の誤りを前提にした二重の安全弁）。
- **写真添付**：入居者はチャットから現地写真をアップロードでき（Vercel Blob）、スタッフはダッシュボードから確認できる。
- **スタッフ返信・日程確定**：スタッフはダッシュボードから通常返信や訪問・工事予定日の確定連絡を送信できる。
- **Rate Limit・コスト制御**：Redis上の共有カウンタによるサーバーレスインスタンス横断のレート制限、AI呼び出しの日次上限を実装（詳細は下記「設計判断」）。

## 使い方

1. サンプル案件ボタン（賃貸・売買・管理の6パターン）を押すか、トラブル連絡文を直接入力する
2. 「判定する」ボタンを押す
3. カテゴリ・緊急度・判定理由・推奨アクションが表示される
4. 「案件として登録」でダッシュボードに永続化される。入居者チャット経由の相談も同じダッシュボードに並ぶ

公開URLのトップページ（スタッフ画面）はBasic認証が必要です。認証境界の詳細は下記「セキュリティ・運用上の制限」を参照してください。

## 技術構成

- **フレームワーク**：Next.js（App Router）+ TypeScript
- **スタイル**：Tailwind CSS
- **AI**：Claude API（`@anthropic-ai/sdk`）、モデルは `claude-haiku-4-5`
- **データストア**：Redis（`ioredis`、Vercel Marketplace経由のUpstash for Redisを想定）— 案件・チャットメッセージ・入居者用returnTokenを永続化
- **ファイルストレージ**：Vercel Blob — 入居者チャットの写真添付
- **ホスティング**：Vercel（Cronによる添付写真の定期削除ジョブを含む）

### 設計判断

- **Next.js（Viteではなく）を選んだ理由**：APIキーをサーバー側で隠す必要があるため。Route Handler（`app/api/triage/route.ts`）でAPIキーをフロントに露出させずにClaude APIを呼び出せる。
- **tool use（forced tool call）で構造化出力を安定化**：`record_triage` というツールを1つ定義し、`tool_choice` で呼び出しを強制。JSON文字列をパースする方式より壊れにくいが、これはAPIレベルでの保証ではないため、受け取った出力はアプリケーション側でruntime validation（型・enum値のチェック）を行った上で使用している。「LLM出力を構造化はするが信用し切らない」設計。
- **分類には Haiku を採用**：分類・トリアージのような軽量タスクでは上位モデルの追加コストが精度に寄与しにくいため、最も安価で高速な `claude-haiku-4-5` を選択。判定がぶれる場合のみ Sonnet 系への切り替えを検討する。
- **緊急度基準の設計思想**：賃貸管理では「水漏れ・ガス臭・鍵の閉め出し」が、賃貸仲介では「審査など期限のある手続き」が、売買仲介では「ローン関連の一般的な問い合わせ」が、それぞれ異なる意味で緊急度を持つ。この「文脈によって緊急の定義が変わる」という実務上の暗黙知をシステムプロンプトの判定基準として明文化した点が、本アプリの核心。入居者チャットの分類でも同じ判定基準を踏襲している。
- **AI判定を最終権威にしない設計**：チャット分類は`requiresHuman`をAIに判定させつつ、危険度の高いキーワード（水漏れ・ガス臭等）はキーワードバックストップとして別途強制的にエスカレーション扱いにする。AIが安全側に倒すよう、判定が割れた場合は人間対応を優先する。
- **公開URLゆえの悪用・コスト対策**：入力文字数の上限（2000字）、全endpointでインスタンス横断のRedis共有レート制限、Claude APIを呼ぶ機能（トリアージ判定／チャット応答分類／返信文生成）ごとに独立した日次呼び出し上限、Anthropicコンソールでのスペンド上限設定を実施している。日次上限はendpoint単位でリスクベースに設計しており、詳細は`docs/RATE_LIMIT_AUDIT.md`を参照。

## 開発プロセス

本プロジェクトはAnthropicのagentic coding CLIである**Claude Code**を使って設計・実装しました。業務要件・判定基準の設計は開発者自身が行い、実装はClaude Codeと協働しています。

品質担保のため、開発者自身のレビューに加えて**GPT-5.5 Codexによる独立した第三者レビュー**を2回実施しました。1回目のレビューでStaff APIの全公開などP0を検出・修正し、2回目のレビューで残っていた「`/api/triage`・`/api/reply`がStaff認証の対象外」というP1を最終的に解消しています。現時点でP0・P1は0件です。

## セキュリティ・運用上の制限

ポートフォリオ公開デモとしての現在の状態を正直に書きます。認証・オリジン検証・レート制限・日次予算はそれぞれ独立したSecurity Controlであり、いずれか1つで他を代替しているわけではありません。

- **Staff領域（`/`、`/api/staff/*`、`/api/triage`、`/api/reply`）**：Basic認証（`STAFF_USERNAME`/`STAFF_PASSWORD`、未設定時fail-closed）で保護。スタッフダッシュボード専用機能はすべてこの対象に含まれます。
- **Tenant領域（`/chat/*`、`/api/chat/*`）**：Staff Basic認証の対象外。returnToken（発行制の個別URL、TTL 30日）、Same-Origin検証、Redis共有レート制限で保護します。Same-Originはクロスサイトからの呼び出しを防ぐものであり、認証（本人確認）そのものではありません。
- **System領域（`/api/cron/*`）**：`CRON_SECRET`によるトークン認証で保護。
- **その他の実装済み対策**：写真添付Blobの定期削除cron（30日保持）、全Claude呼び出しendpointでのRedis共有レート制限＋機能ごとの日次呼び出し上限、依存パッケージの脆弱性監査（`npm audit`）と該当バージョンへの追従
- **未実装・既知の制限**：
  - Staff認証はユーザー単位のロール管理ではなく単一のBasic認証（本番の複数スタッフ運用にはユーザー管理・監査ログが必要）
  - API/Redisデータのruntime validationはzod等のスキーマライブラリではなく手書きの型チェックに依存
  - Prompt injection対策は限定的（区切り・キーワードバックストップ止まり）

これらは実運用移行時に優先して対応する項目として認識しています。

## テスト

Vitestによるユニットテストを45件整備しています（`npm test`、全PASS）。Claude API呼び出しはモックし、実際の課金・ネットワークアクセスなしで検証します。

- `lib/apiGuard.test.ts`：Same-Origin検証、インメモリ／KV共有レート制限
- `lib/triage.test.ts`：AI判定結果のruntime validation、enum外出力時のエラー処理、日次呼び出し上限
- `lib/chatClassifier.test.ts`：禁止ワードによる即時エスカレーション、AI判定とrequiresHumanが矛盾した場合に安全側（エスカレーション）へ強制する層3のロジック
- `proxy.test.ts`：スタッフ画面・API（`/`、`/api/staff/*`、`/api/triage`、`/api/reply`）のBasic認証（未設定時のフェイルクローズ、認証成功/失敗）と、Tenant（`/chat/*`、`/api/chat/*`）・Cron（`/api/cron/*`）がBasic認証対象に含まれないことの境界確認

```bash
npm test
```

## CI

GitHub Actions（`.github/workflows/ci.yml`）で、push・Pull Request時に以下を自動実行します。

```
npm ci → npm run lint → npm run typecheck → npm test → npm run build
```

Claude API・Redis・Vercel Blobへの実通信は発生しません（テストはモック、`npm run build`はNext.jsのビルドのみで実行時アクセスを行わないため）。CI用のGitHub Secretsは不要です。

## 導入効果の試算（Before/After）

- 人力での仕分け：1件あたり平均5分と仮定
- AIによる判定：1件あたり数秒
- 月間300件受付と仮定した場合：**約25時間／月の削減**

※上記は前提付きの試算であり、実測値ではありません。均一な基準で毎回判定するため、繁忙時の人的な見落としのばらつきを抑える効果も見込めますが、こちらも未検証です（アプリ内の「導入効果の試算」パネルにも同じ内容を表示）。

## セットアップ

```bash
npm install
cp .env.local.example .env.local  # ANTHROPIC_API_KEY・REDIS_URL・BLOB_READ_WRITE_TOKEN・STAFF_USERNAME・STAFF_PASSWORD を設定
npm run dev
```

`http://localhost:3000` で起動します（`STAFF_USERNAME`/`STAFF_PASSWORD`が未設定の場合、スタッフ画面はアクセス不能になります）。各環境変数の詳細は`.env.local.example`のコメントを参照してください。

## 今後の展望

- 報告書フォーマットへの変換
- 過去案件のナレッジ検索
- 賃料査定・物件マッチングへのAI応用（不動産テックの査定・マッチング領域への転用）
