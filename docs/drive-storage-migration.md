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
- 現在の新規移行は仕訳の `fiscal_years.name` を使用し、`akmic/fy2025/...` の形式で保存する。

## 事業年度ごとの保存フォルダへの統一（既移行13件）

2026-12-03時点で既存の13件すべてが、仕訳上 `2025年度` に属することを読み取り専用SQLで確認済み。

- 今後のDrive→Storage新規移行は `akmic/fyYYYY/<旧証憑ID>/<SHA256>.<拡張子>` 形式。
- 既移行分は `scripts/rehome-storage-receipts-by-fiscal-year.mjs` を実行する。
- デフォルトはDRY RUN。書き込みには明示的な `--execute` が必要。
- 再配置では旧パスから画像をダウンロードし、既登録SHA-256を検証してから新パスに**非上書きコピー**する。コピー先も再ダウンロードし、SHA-256とバイト数を照合する。
- `accounting.receipts` はappend-onlyのためUPDATEできない。再配置時は**新しい証憑レコード**（`source_system=storage_fiscal_year_rehome`）を作成し、`supersedes_receipt_id` で元の移行済み証憑に連結する。既存仕訳のIDは変えず、`journal_receipts` だけ同一DBトランザクションで新証憑へ移し替える。監査ログ `storage_receipt_fiscal_year_rehome` も記録する。
- 古いStorageオブジェクトは安全のため削除しない。新しいDB参照へ切り替わるのでアプリ上の再配置は完了する。重複ファイルの削除は別途、全件検証と明示的な許可を得てから。
- エラー発生時は次の実行で未更新の証憑だけ候補となり、既にコピー済みの新パスはSHA-256検証後に再利用する。

```powershell
git switch fix/drive-storage-migration-safety
git pull --ff-only origin fix/drive-storage-migration-safety

# 先に13件の再配置候補だけ確認（書き込みなし）
node --env-file=.env.local scripts/rehome-storage-receipts-by-fiscal-year.mjs --limit 20

# SQL・Storageのバックアップ確認後のみ実行
node --env-file=.env.local scripts/rehome-storage-receipts-by-fiscal-year.mjs --execute --limit 20

# 残件確認（DRY RUNで candidates=0 が期待）
node --env-file=.env.local scripts/rehome-storage-receipts-by-fiscal-year.mjs --limit 20

# 残り48件の新規移行もDRY RUNを先に行う
node --env-file=.env.local scripts/migrate-drive-receipts.mjs --limit 48
```

確認SQL:

```sql
select
  source_system,
  count(*) as receipts,
  count(*) filter (where storage_path like 'akmic/fy2025/%') as fiscal_year_paths,
  count(jr.journal_id) as active_links
from accounting.receipts r
left join accounting.journal_receipts jr on jr.receipt_id = r.id
where r.company_id = '3cb6f6ef-3c74-47d9-8266-2ceafcdb2b73'::uuid
  and r.source_system in (
    'storage_migrated_from_google_drive',
    'storage_fiscal_year_rehome'
  )
group by source_system order by source_system;
```

期待: 13件の再配置完了後は `storage_fiscal_year_rehome` が13件、`fiscal_year_paths` が13件、`active_links` が13件。従来の13件は履歴として残り、リンクは0件になる。旧フォルダのファイルもrollback用に残る。


## HTTP 400対応（2026-12-03）

- 既存13件の再配置時、StorageへのPOSTがHTTP 400となり、少なくとも2件で再配置に失敗した。DB照合時は13件すべて旧パスのままであることを確認した。
- 原因はHTTP 400のみでは確定できないが、日本語パスの扱いによる問題を避けるため保存先をASCII文字だけの `akmic/fy2025/...` に変更した。
- Storageエラー時にレスポンス本文の一部を表示するよう改善。エラー本文に秘密情報を含む可能性があれば共有する前に伏せる。
- 既存のオブジェクトは**移動（削除）せずコピー**し、コピー先のSHA-256とサイズを検証してからDBの `storage_path` を更新する。元ファイルは残す。
- `GOOGLE_DRIVE_ACCESS_TOKEN` は再配置スクリプトでは不要。

### まず1件で試す

```powershell
git switch fix/drive-storage-migration-safety
git pull --ff-only origin fix/drive-storage-migration-safety
node --env-file=.env.local scripts/rehome-storage-receipts-by-fiscal-year.mjs --limit 1
node --env-file=.env.local scripts/rehome-storage-receipts-by-fiscal-year.mjs --execute --limit 1
node --env-file=.env.local scripts/rehome-storage-receipts-by-fiscal-year.mjs --limit 20
```

1件成功を検証してから残り12件を実行する。HTTP 400が再発した場合は原因を示すログを確認してから対応し、連続実行しない。

## 2026-12-03: append-only制約に対応

- 初回のコピー先オブジェクトは既に存在したため `KeyAlreadyExists` が返った。既存コピー先はハッシュ再検証後に再利用できるようにした。
- 次の試験で `receipts records are append-only` が発生。DB上の `receipts_append_only` トリガーがUPDATE/DELETEを禁止していることを確認した。
- トリガーは変更しない。再配置は `receipts` に別レコードをINSERTし、`journal_receipts` を一つのDBトランザクション内で移し替え、監査ログを残す。従来の証憑レコード・Storageオブジェクトは維持する。
- **再試験は1件のみ**。成功ログとDBのリンク移行を検証してから12件へ進む。既存キーやトークンをログへ出さない。
