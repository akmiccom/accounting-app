# Google Drive → Supabase Storage 証憑移行

対象: 2025年度に確定した仕訳と紐付くGoogle Drive由来の画像証憑。

## 実行前

- SupabaseとGoogle Driveの原本、DBのバックアップ・復元手順を確認する。
- .env.local はGit管理外に置き、秘密情報を画面やログに貼り付けない。
- DATABASE_URL が必要。書込実行時は SUPABASE_URL、SUPABASE_SECRET_KEY（推奨、`sb_secret_` 形式）、GOOGLE_DRIVE_ACCESS_TOKEN（Drive読み取り権限）も必要。従来の SUPABASE_SERVICE_ROLE_KEY（JWT形式）はフォールバックとして利用可能。
- `SUPABASE_SECRET_KEY` は `apikey` ヘッダーだけに送る。`Authorization: Bearer` に `sb_secret_` キーを送るとJWTとして誤認されるため送らない。旧Service Role JWTは従来のヘッダー形式を維持する。
- `.env.local` に設定した Secret API Key は会計プロジェクト専用を使う（スロット分析プロジェクトのキーとは分離）。
- Node.js 20+ を使用する。スクリプトはデフォルト DRY RUN で、書き込みには明示的な --execute が必要。
- Storageバケット accounting-receipts が非公開であることを確認する。
- DBとStorageは1つのトランザクションにならない。Storageに保存した後DB登録に失敗した場合は、同じ内容をハッシュ照合して再利用する。Google Drive原本も既存receiptsも削除しない。

## STEP 1: DRY RUN

```powershell
node --env-file=.env.local scripts/migrate-drive-receipts.mjs --limit 10
```

出力: mode=DRY RUN candidates=10、PLAN 行、dry_run=true。Driveの実ファイル取得とStorage書き込みは行わない。

## STEP 2: 認証の事前確認

```powershell
node --env-file=.env.local -e "for(const k of ['DATABASE_URL','SUPABASE_URL','SUPABASE_SECRET_KEY','GOOGLE_DRIVE_ACCESS_TOKEN']) console.log(k,process.env[k]?'OK':'未設定')"
```

値やキーをコンソールへ出力しない。DRY RUNはStorage APIの認証を検証しないため、この確認だけでは認証成功とは断言できない。

## STEP 3: 試験移行（コードレビューと準備が完了した後のみ）

```powershell
node --env-file=.env.local scripts/migrate-drive-receipts.mjs --execute --limit 3
```

各証憑につき、Drive画像ダウンロード → SHA-256計算 → Storageへ非上書き保存 → Storageから再取得してSHA-256とバイト数を照合 → 新receipts作成・journal_receiptsリンクの移し替え・監査ログ記録をDBトランザクション内で実行する。

Storageアップロード後にDBが失敗しても、次回は同じオブジェクトが存在することを検知して検証後に再利用する。DB処理に失敗した場合はリンクの移し替えもロールバックする。

## STEP 4: SQL照合（読み取りのみ）

```sql
-- 移行済み証憑数
select count(*) as migrated
from accounting.receipts
where source_system = 'storage_migrated_from_google_drive'
  and storage_bucket = 'accounting-receipts';

-- 旧証憑に付いたままの仕訳リンクは0件であること
select count(*) as old_links_remaining
from accounting.journal_receipts jr
join accounting.receipts newer on newer.supersedes_receipt_id = jr.receipt_id
where newer.source_system = 'storage_migrated_from_google_drive';

-- 新証憑への仕訳リンクが移行分だけ存在すること
select count(*) as new_links
from accounting.journal_receipts jr
join accounting.receipts newer on newer.id = jr.receipt_id
where newer.source_system = 'storage_migrated_from_google_drive';

-- 監査ログ
select created_at, target_id, after_data
from accounting.audit_logs
where action = 'drive_to_supabase_storage_migration'
order by created_at desc limit 10;
```

期待: 試験移行3件成功なら migrated は3件増加、old_links_remaining は0、new_links は3件増加（元のリンク数に依存）。MVP仕訳帳の証憑件数は移行前後で変わらない。

## STEP 5: 残件

3件試験の照合後に件数を段階的に増やす。最後に候補の再DRY RUNを行い、スキップ理由・失敗理由・Storage検証結果を記録する。

**注意**: DRY RUNはGoogle Driveへのアクセス可否を検証しない。書込実行前にアクセストークン・ファイル権限を確認する。

## 2026-12-03 試験移行結果と日付パス修正

- 3件の試験移行が成功し、各新証憑への仕訳リンク移行が1件ずつ確認された。元証憑のリンクは0件（Supabase DB読み取り照合）。
- 試験時のStorageパスは `akmic/Sun /...`、`akmic/Sat /...`、`akmic/Wed /...` と、年月の代わりに曜日になっていた。`postgres` ライブラリがdateをJavaScript Dateとして返し、`String(date).slice(0,4)` が曜日部分を取得したため。
- 以後の新規移行は `transaction_date::text` から4桁の年を取得し、`akmic/2026/...` の形式で保存する。既に移行した3件のStorageオブジェクトとDBパスは変更しない。履歴と現物の整合性を優先するため。
