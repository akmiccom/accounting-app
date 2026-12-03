# Google Drive → Supabase Storage 証憑移行

## 運用方針
- Google Drive `01_領収書受付` は一時受付場所
- Supabase Storage の非公開バケット `accounting-receipts` が正式保管場所
- Supabase `accounting.receipts` が証憑台帳、`accounting.journal_receipts` が仕訳との関連付け
- 原本と既存の証憑レコードは削除・上書きしない
- `accounting.receipts` は追記専用なので、新しいレコードを作って `supersedes_receipt_id` で元の証憑を示す
- 元のGoogle Drive URLとファイルID、SHA-256、保存先を記録
- 同じ証憑が複数の確定仕訳に紐付く場合は、それらの関連付けを保持
- 正式保管と原本削除は別工程。原本削除はこのスクリプトでは行わない

## 対象
2025年度の確定仕訳に紐付いたGoogle Drive画像です。MIMEタイプが `image/%` の証憑を対象とします。PDF、原本メール、MFクラウドBoxは別工程です。

## 準備
プロジェクトルートの `package.json` にある `postgres` を使用します。Node.js 20以上を推奨します。
実行者にはGoogle Drive OAuthの読み取り権限、Supabase Storageへのアップロード権限、PostgreSQL更新権限が必要です。

PowerShell例（実値は安全な保管場所から設定してください。鍵をGitHubにコミットしないでください）：

```powershell
$env:DATABASE_URL = '<server-side PostgreSQL connection string>'
$env:SUPABASE_URL = 'https://ammkeymttjfmtembpcnt.supabase.co'
$env:SUPABASE_SERVICE_ROLE_KEY = '<server-only secret>'
$env:GOOGLE_DRIVE_ACCESS_TOKEN = '<OAuth token with drive.readonly scope>'
npm install
node .\scripts\migrate-drive-receipts.mjs --limit 10
node .\scripts\migrate-drive-receipts.mjs --execute --limit 3
node .\scripts\migrate-drive-receipts.mjs --execute --limit 1000
```

最初は確認モード、次に3件など少数のテスト、本番全件の順に実行してください。`--execute` を指定しない限りStorageやDBは変更しません。

## 登録結果の検証
```sql
select r.id, r.receipt_code, r.storage_bucket, r.storage_path,
       r.sha256, r.supersedes_receipt_id, count(jr.journal_id) as journal_links
from accounting.receipts r
left join accounting.journal_receipts jr on jr.receipt_id = r.id
where r.storage_bucket = 'accounting-receipts'
group by r.id
order by r.created_at desc;
```

```sql
select count(*) from storage.objects where bucket_id='accounting-receipts';
```

DB登録に失敗した場合はStorageにファイルだけが残る可能性があります。再実行前にStorageの該当パスとDB登録状況を照合してください。二重登録を避けるため`supersedes_receipt_id`を確認していますが、並列起動しないでください。

## 現状と未実装事項
- このリポジトリへの追加は**スクリプト配備**であり、実際の画像のコピーではありません。
- Google DriveのOAuthアクセストークンとSupabaseのサーバー側接続情報の設定が必要です。
- 画像のアップロード完了・DB登録の確認は実装済みですが、Storageからの再ダウンロードによるSHA-256再照合は別途実施してください。
- 自動スケジュール、Driveのファイル移動・削除、PDF対応、法定保存要件の検証は今後の課題です。
- 受付フォルダへ新規追加されたファイルは、仕訳と紐付けた後にこの移行を実行します。
