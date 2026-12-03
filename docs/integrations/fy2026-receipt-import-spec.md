# 2026年度 領収書取込・仕訳からの原本閲覧

対象: akmic合同会社 / 2026年度（2026-11-01〜2027-10-31）

## 実装状態

- Driveフォルダ→会計DBの**厳格な自動取込処理**は `scripts/import-fy2026-drive-receipts.mjs` に実装。
- 対象は入力情報が明確で、**posted・経費科目・取引日・金額・取引先が一致する唯一の仕訳**がある画像に限定。draft・reversedは対象外。
- AI/OCRで画像を読んで日時・金額・取引先を抽出する処理、定時実行は**未実装**（Google OAuthのアクセストークン自動更新は実装済み）。ただし、別途AIで読取・確認したメタデータJSONを入力する方式に対応。未解析の任意画像を自動取込するものではない。
- 仕訳帳の証憑欄から、紐付いたprivate Storage画像を開く実装を追加。署名付きURLは閲覧時にサーバーが生成し有効期限60秒。画像の永続公開URLは保持しない。
- 既存Next.js MVPにはアプリ単位の認証がないため、閲覧機能は**デフォルトで無効**。Vercel Deployment Protection等でサイト全体を認証保護した環境でのみ有効化する。

## Storage保存パス

`accounting-receipts/akmic/fy2026/drive-<Google Drive ID>/<SHA-256>.<ext>`

旧年度で検証した `fy2025` と同じ方針。表示年度は `accounting.fiscal_years` で管理し、Storageの物理フォルダ名にはASCIIだけを使用する。

## ファイル名の必須形式

`YYYY-MM-DD_整数金額_店舗名.jpg`（jpeg / png / webp 対応）

例: `2026-11-21_1250_セブンイレブン.jpg`

- ファイル名から取引日・JPY金額・店舗名を確定する。**画像の内容は解析していない**ので誤名付けは誤照合リスク。信頼できる前処理で付与すること。
- 決められた形式でないファイルは、解析済みのメタデータJSONがなければ `REVIEW` に出して登録しない。
- 支払手数料や租税公課等はデフォルト対象外。経費科目は検証済みのaccount codeで指定し、必要に応じ `RECEIPT_EXPENSE_ACCOUNT_CODES` に追加する。
- 取引日・金額が仕訳と完全一致、店舗名が摘要またはメモ内に含まれ、かつ唯一の確定仕訳に一致するときだけ取込。仕訳に証憑が既にある場合、または複数候補がある場合は対象外。
- 元Google Drive画像は削除・移動しない。
- Storageには非上書きでアップロードし、再取得してSHA-256・バイト数を検証してからDBへINSERT。
- `accounting.receipts` はappend-only。証憑レコード・`journal_receipts`・監査ログの追加は同じDBトランザクションで実施し、posted仕訳は変更しない。
- Google Drive IDによる取込済み判定とStorage保存パスの重複判定を行う。途中でStorage書込のみ成功した場合は同じハッシュのファイルを検証して再利用する。

## 環境設定

```dotenv
DATABASE_URL=postgresql://...
SUPABASE_URL=https://<accounting-project>.supabase.co
SUPABASE_SECRET_KEY=sb_secret_...
GOOGLE_DRIVE_FOLDER_ID=<FY2026 receipt folder ID>
GOOGLE_OAUTH_CLIENT_ID=<your OAuth client ID>
GOOGLE_OAUTH_CLIENT_SECRET=<your OAuth client secret>
GOOGLE_OAUTH_REFRESH_TOKEN=<your refresh token>
RECEIPT_VIEW_ENABLED=false
# RECEIPT_METADATA_MANIFEST=path/to/verified-receipts.json
```

.env.localにのみ設定しGitへコミットしない。PowerShellに別プロジェクトの`SUPABASE_URL`環境変数がある場合はそちらが優先されるので注意する。

## 実行方法

```powershell
# Driveフォルダをスキャンし、DBの唯一一致候補を確認（変更なし）
npm run receipt:fy2026:preview -- --limit=100

# ファイル名が R-... 等の場合は、確認済み読取データを与える
npm run receipt:fy2026:preview -- --limit=100 --manifest=receipts-reviewed.json

# 承認済みの対象だけ本取込
npm run receipt:fy2026:import -- --limit=100
```

Google OAuthはRefresh Tokenで必要時にアクセストークンを自動発行・再利用する。401の場合は1回だけ強制更新して再試行する。毎回手動で短期トークンを貼る必要はない。定期スケジュール起動は別途実装する。

## 仕訳帳から証憑を開く

1. Next.js閲覧アプリを**認証・アクセス制限付き**の環境で公開する。
2. サーバー側で`SUPABASE_URL`、`SUPABASE_SECRET_KEY`、`RECEIPT_VIEW_ENABLED=true`を設定する（`NEXT_PUBLIC_`を付けない）。
3. `/journals` の証憑欄に「画像を開く」が表示される。複数枚ある場合は「証憑1」等。
4. リンク先の `/api/receipts/{id}` が紐付いた証憑のStorageパスを確認し、private Storage用の60秒署名付きURLへリダイレクトする。
5. Storage実体がない、または閲覧機能が無効の場合は従来どおり「あり」の表示だけ。

**セキュリティ**: APIルート自体はアプリ内の利用者認証をまだ実装していない。URLを知る人にリンクを発行しうるため、サイト全体の外側で認証保護していない状態で `RECEIPT_VIEW_ENABLED=true` にしない。

## 検証と残作業

- 2026-12-03のDB読み取り確認では、2026年度のposted仕訳は1件のみで、経費対象外。
- 現時点でこの取込処理による実データの追加・定期実行設定は行っていない。
- 実際のDriveフォルダID指定、アクセス権限、ファイル命名・AI前処理の設計とテストが必要。
- 画像からのAI/OCR項目抽出、複合仕訳・金額差異・同一ファイル複数仕訳・複数証憑対応の審査、自動スケジュールは未実装。

## AI/OCR読取結果を渡す場合

ファイル名を変更せずに使えるよう、`--manifest=receipts-reviewed.json` で**確認済み**の次のJSON配列を指定できる。未記載ファイルは構造化ファイル名から判定する。

```json
[
  {
    "drive_id": "GOOGLE_DRIVE_FILE_ID",
    "transaction_date": "2026-11-21",
    "amount": 1250,
    "supplier_name": "セブンイレブン"
  }
]
```

JSONはコードや公開GitHubへコミットしない。AI/OCRの実行部分は未実装であり、日付・金額・相手先の内容はレビュー済みである必要がある。候補の絞込条件はこのメタデータと構造化ファイル名とで同じ。重複ID・不正日付・不正金額は実行前にエラーとする。

## 現在のDrive受付フォルダ

- 検索で確認できたフォルダ: [01_領収書受付](https://drive.google.com/drive/folders/1Yjbk4PUBG0SAKeS0VU2kqbDMw-J5X44U)
- `.env.local` の `GOOGLE_DRIVE_FOLDER_ID` に `1Yjbk4PUBG0SAKeS0VU2kqbDMw-J5X44U` を指定すればこのフォルダを走査できる。
- 2026-12-03時点で、このフォルダには `スキャン_20261202-1506.jpg` 等の名称があり、取引日・金額・取引先がファイル名から確定できない。**実運用では解析済みmanifestが必要。**
- この受付フォルダには2025年度に移行した原本画像も存在するため、必ず対象年度・既存ハッシュ・確定仕訳条件でフィルタする。別途FY2026専用の受付サブフォルダを作る運用も有効。

## Google OAuth自動更新の設定（2026-12-03実装）

`scripts/lib/google-drive-oauth.mjs` に、公式Google OAuth token endpoint（`https://oauth2.googleapis.com/token`）で `grant_type=refresh_token` を使いアクセストークンを取得する機能を追加した。期限前にメモリ上で更新し、401では1回だけ再発行・リトライする。ディスク・DBへのアクセストークン保存は行わず、認証失敗時にも秘密値をログに出さない。

### 初回に必要なGoogle Cloud設定

1. [Google Cloud Console](https://console.cloud.google.com/) で会計用途のGoogle Cloudプロジェクトを選択し、Drive APIを有効化。
2. Google Auth Platformの同意画面を準備。OAuthクライアントは**ウェブアプリケーション**として作成し、承認済みリダイレクトURIに `https://developers.google.com/oauthplayground` を設定。
3. [OAuth 2.0 Playground](https://developers.google.com/oauthplayground/) の右上設定で **Use your own OAuth credentials** を有効にし、このOAuth Client IDとClient Secretを入力。
4. `https://www.googleapis.com/auth/drive.readonly` を指定し、**Access type: Offline** で承認。Exchange authorization code for tokensで**Refresh token**を取得。
5. ローカルの `.env.local` に次の3つを追加（値は公開しない）。
   ```dotenv
   GOOGLE_OAUTH_CLIENT_ID=your-client-id
   GOOGLE_OAUTH_CLIENT_SECRET=your-client-secret
   GOOGLE_OAUTH_REFRESH_TOKEN=your-refresh-token
   ```
6. `GOOGLE_DRIVE_ACCESS_TOKEN` は残してもよいが、3つの更新資格情報が揃った場合はそちらが優先される。混乱を避けるため古いアクセストークンは削除推奨。
7. `node --test tests/google-drive-oauth.test.mjs` で機能単体テストし、`npm run receipt:fy2026:preview -- --limit=10` で実際のDrive APIへの接続を確認する。実際の資格情報をチャットやログに貼らない。

**注意:** OAuth同意画面が外部・Testingの状態だと、Drive権限を含むRefresh Tokenは通常**7日で失効**する。継続運用前に同意画面の公開ステータス・Googleの審査要否を確認する。発行済みRefresh Tokenもユーザーがアクセスを取り消した場合等には無効になる。Refresh TokenはSecret扱いであり、Gitにコミットしない。定期実行は別途構成する。

参照: [Google OAuth 2.0](https://developers.google.com/identity/protocols/oauth2/web-server) / [OAuth Playground](https://developers.google.com/oauthplayground/).
