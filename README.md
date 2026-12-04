# Accounting App

akmic合同会社の会計処理を、Money Forward クラウド依存から段階的に自社管理へ移行するためのリポジトリです。

## 目的

- 仕訳・証憑・銀行明細・カード明細を追跡可能な形で管理する
- 確定仕訳は直接書き換えず、修正仕訳で履歴を残す
- 会計専用Supabaseプロジェクトを作成し、そのPostgreSQLを会計データの正本、Storageを証憑本体・取込原本の保存先とする
- Google Sheets は確認・照合・集計用の画面として使い、正本にはしない
- MFクラウドの2025年度データを使って自前集計を検証し、決算・申告・最終バックアップ後に解約できる状態を作る
- 電子帳簿保存法の真実性・可視性・検索性を意識した証憑管理を行う

## 対象年度と移行方針

### 2021年度～2024年度

- MFクラウドから過年度仕訳をSupabaseへ移行済み
- 2024年度を基準年度として、総勘定元帳・試算表・月次PL/BSを手動照合済み
- 年次PL/BSをSupabase Viewで再現
- 過年度は原則として参照・検証用とし、posted仕訳は直接変更しない

### 提出済み年度の訂正方針

- 税務申告・決算書の提出が完了した年度は、**提出時点の帳簿・PL・BSを確定スナップショットとして固定する**
- 後日、過年度の誤謬・計上漏れ・科目誤り等が判明しても、提出済み年度の確定数値を直接上書きしない
- 過年度訂正は、元年度、発見日、訂正理由、対象仕訳、訂正前後金額、根拠資料、税務上の対応を**訂正履歴として別管理**する
- 会計上、翌年度へ引き継ぐ必要がある残高差額は、翌年度の期首で利益剰余金と該当BS科目を用いるなど、当年度PLへの二重計上を避ける形で調整する
- 複数の提出済み年度にまたがる訂正がある場合は、各閉鎖年度を再度動かさず、**最初の未確定年度の期首に累積差額を一括して引き継ぐ**
- 金額的重要性や適用する会計方針により当年度損益で処理する場合も、過年度訂正であることを識別できる情報を残す
- 修正申告・更正の請求等を行った場合も、**当初提出値を消さず**、当初申告と訂正後申告を版管理して追跡できるようにする
- 会計DB上の目的は、「その時点で実際に提出した決算・申告内容の再現」と「後日判明した訂正内容の追跡」を両立させることである

### 2025年度: 2025-11-01 ～ 2026-10-31

- MFクラウドを正式な会計処理の基準として継続する
- MF仕訳CSVをSupabaseへ追加取り込みし、自前集計と照合する
- GMO銀行CSV・SMBCカードCSVをSupabaseへ取り込み、MF仕訳と再照合する
- 同じCSVを再投入しても二重登録しない冪等インポートを前提とする
- 決算・申告完了後に最終バックアップを取得してからMFクラウド解約を判断する
- 年度末まではMF側で追加された仕訳を再取得し、未照合を解消する

### 2026年度: 2026-11-01 ～ 2027-10-31

- Supabaseを会計DB＋証憑本体の保存基盤として運用する
- GMOあおぞらネット銀行はAPI自動取込を基本とし、CSVはバックアップ・検証用とする
- 法人カードは当面CSV取込を基本とする
- Google Sheetsで未照合・仕訳候補・月次集計・帳票を確認する
- 自動仕訳は候補生成までとし、当面は人が確認してpostedにする
- 法人経費はGMOあおぞらネット銀行のデビットカードを基本決済手段とする

## 現在の到達点

### MF仕訳

- FY2021～FY2024: Supabaseへ移行済み
- FY2024: 総勘定元帳・試算表・月次PL/BSまで基準資料と一致確認済み
- FY2025: 425仕訳 / 861明細を取り込み済み
- FY2025取込範囲: 2025-11-01 ～ 2026-10-14
- FY2025仕訳は425件すべてposted
- MF仕訳CSVインポータは再投入時に既存仕訳をduplicate判定し、二重登録しない
- 2026-09-01～2026-10-16抽出CSVでは、初回追加22件・既存35件、再投入時57件すべてduplicateを確認済み

### 証憑

- MF CloudBoxファイル一覧: 918件をインデックス化済み
- FY2025証憑: 218件を仕訳218件へリンク済み
- 日付不明34件は推測せず `transaction_date = NULL` のまま要確認として保持する
- 証憑・取込原本のStorage実体保存は、未完了分を今後補完する

### カード照合

FY2025対象SMBCカード明細は354件。

- `direct`: 318件
- `group`: 2件
- `review`: 0件
- `unmatched`: 34件

同日・同額で1対1対応を安全に決められない場合は、無理に `matched_journal_id` を設定せず、
`reconciliation_groups` を使って集合として照合する。

現在の `group` 2件は 2026-04-11 / 150円 × 2件で、カード2件と仕訳2件を2対2のグループとして照合済み。

`unmatched` は主に、カードCSV側には存在するが対応MF仕訳がまだ未取込、または対象期間外・照合条件未成立の明細。
MF仕訳追加取込後は `npm run reconcile:preview` / `npm run reconcile:run` で安全な1対1候補だけ再照合する。

### 銀行照合

FY2025対象GMOあおぞらネット銀行明細は39件。

- `direct`: 39件
- `pending_journal`: 0件
- `review`: 0件
- `unmatched`: 0件

2026-09-28 三井住友カード引落 45,700円、2026-10-01 普通預金利息 279円、
および2026-10-10以降のVisaデビット明細を、追加取得したMF仕訳と再照合済み。

## Supabaseプロジェクト方針

- 会計用は専用Supabaseプロジェクトとして運用する
- スロット分析用SupabaseプロジェクトとはDB・Storage・Auth・APIキーを完全分離する
- 会計プロジェクト内では `accounting` schema とprivate Storage bucketで会計データを整理する
- project ref、URL、APIキー、接続情報、service role keyはリポジトリへコミットしない
- 本番DDL・データ更新は原則migrationで管理し、`npx supabase db push` で適用する
- 読み取り確認はSELECTで行い、監査可能な変更経路を保つ

## 基本構成

```text
MFクラウド（2025年度の基準）
GMOあおぞらネット銀行 CSV
法人カード CSV
Google Drive / AI証憑入力
        |
        v
会計専用 Supabase Project
├─ accounting schema
│  ├─ companies / fiscal_years
│  ├─ accounts / sub_accounts
│  ├─ journals / journal_lines
│  ├─ receipts / journal_receipts
│  ├─ import_files
│  ├─ bank_transactions
│  ├─ card_transactions
│  ├─ reconciliation_groups
│  ├─ reconciliation_group_card_transactions
│  ├─ reconciliation_group_journals
│  └─ audit_logs
│
├─ accounting Views
│  ├─ general_ledger_v
│  ├─ trial_balance_v
│  ├─ monthly_profit_loss_v
│  ├─ monthly_balance_sheet_v
│  ├─ annual_profit_loss_v
│  ├─ annual_balance_sheet_v
│  ├─ card_transaction_reconciliation_v
│  └─ bank_transaction_reconciliation_v
│
└─ Storage (private)
   ├─ accounting-receipts
   └─ accounting-imports
        |
        v
Google Sheets
├─ 確認
├─ 証憑照合
├─ 未処理一覧
├─ 月次集計
├─ 試算表
├─ PL
└─ BS
```

## CSV取込・照合・仕訳ワークフロー

現在、GMO銀行・SMBCカード・MFクラウドの3系統のCSVを同じ会計DBへ取り込み、照合して仕訳へつなげる運用が可能。

### 1. GMO銀行CSV

プレビュー:

```powershell
npm run bank:preview:gmo:csv -- "path\to\gmo.csv"
```

本取込:

```powershell
npm run bank:import:gmo:csv -- "path\to\gmo.csv"
```

取込先は `accounting.bank_transactions`。同一明細はハッシュ・source IDで重複登録しない。

### 2. SMBCカードCSV

プレビュー:

```powershell
npm run card:preview:smbc:csv -- "path\to\smbc.csv"
```

本取込:

```powershell
npm run card:import:smbc:csv -- "path\to\smbc.csv"
```

取込先は `accounting.card_transactions`。同一明細は再投入しても重複登録しない。

### 3. MFクラウド仕訳CSV

プレビュー:

```powershell
npm run journal:preview:mf:csv -- "path\to\moneyforward.csv"
```

本取込:

```powershell
npm run journal:import:mf:csv -- "path\to\moneyforward.csv"
```

MF仕訳CSVは、取引No単位で借方・貸方を解決して `journals / journal_lines` へ取り込む。
既存仕訳と会計本体が一致する場合は `duplicate`、posted済み仕訳と内容が異なる場合は `conflict` として止める。
新規MF仕訳は元データが確定仕訳であるため `posted` として登録する。

### 4. 銀行・カード明細とMF仕訳の再照合

候補確認:

```powershell
npm run reconcile:preview
```

反映:

```powershell
npm run reconcile:run
```

再照合は、MF CSVインポータで追加された仕訳を対象に、日付・金額が1対1で一意に対応する場合だけ
`matched_journal_id` を設定する。曖昧な候補は自動では結び付けない。

### 5. 領収書と仕訳の再照合

候補確認:

```powershell
npm run receipt:reconcile:preview
```

反映:

```powershell
npm run receipt:reconcile:run
```

未リンクの `receipts` を対象に、日付・金額が一致し、店舗名がある場合は仕訳摘要またはメモとも整合するものを候補にする。
領収書側・仕訳側とも未リンクで、候補が1対1に確定できる場合だけ `journal_receipts` へ
`relation_type='evidence'` でリンクする。日付や金額が欠ける証憑、候補が複数ある証憑、店舗名が一致しない証憑は自動リンクしない。

FY2025の既存証憑218件はすべてリンク済みのため、現在このコマンドは主に今後追加する領収書向け。

### 6. MFを使わないFY2026以降の仕訳候補

銀行・カード明細から自前仕訳候補を作成する場合:

```powershell
npm run journal:candidates:preview
npm run journal:candidates:generate
```

`accounting_rules` を優先し、ルールがない場合は過去の照合済み仕訳履歴から分類候補を作る。
現在は purchaseルール13件、bankルール3件を登録済み。

**重要:** GMO/SMBC CSVを取り込んだだけでは確定仕訳を自動postedしない。
自動生成するのは `draft` の仕訳候補までで、人が確認してpostedへ進める。
これはFY2026本運用開始時の誤仕訳防止のための安全設計。

### 現在できること

```text
GMO CSV ─────┐
             ├─> bank/card transactions ─┐
SMBC CSV ────┘                            │
                                          ├─> 照合
MF仕訳CSV ─────> posted journals ─────────┘
                                          │
                                          └─> PL / BS / 総勘定元帳等

FY2026以降:
GMO / SMBC明細
    ↓
accounting_rules / 過去履歴
    ↓
draft仕訳候補
    ↓
人が確認
    ↓
posted
```

## 閲覧専用MVPの年度選択と仕訳帳検索

- 対象年度は `accounting.fiscal_years` から取得する（11月開始・翌10月終了）。初期表示は日本時間の当年度。
- 会計年度の選択はサイドバーの1か所に集約し、ダッシュボード、仕訳帳、残高試算表、PL/BS、照合一覧のすべてへ適用する。各ページの年度選択欄は置かない。
- 選択年度はブラウザの `akmic_fiscal_year` Cookie（SameSite=Lax）に保存し、ページ移動や再読み込みをしても維持する。保存値が未指定またはDBにない場合は日本時間の当年度を初期値にする。
- 年度変更時には仕訳帳の検索条件（日付・勘定科目・補助科目・摘要・金額）をリセットし、新年度の期首日〜現在日（過年度は期末日）を初期表示する。従来の `?year=...` クエリは年度判定に使わない。
- 仕訳帳では摘要/伝票番号、借方・貸方勘定科目、借方・貸方補助科目、取引日範囲、金額下限・上限で検索できる。
- 金額条件は借方・貸方の明細金額に適用する。検索に一致する最大300伝票を選び、**該当伝票の全明細**を表示する。複合仕訳の非該当行を消さず、取引日・伝票番号・証憑件数・状態は伝票単位で1回だけ表示する。伝票合計の追加行は表示しない。
- 勘定科目を変更すると補助科目の選択肢がその科目に属するものだけに絞られ、既存の補助科目選択はクリアされる。
- 仕訳帳の背景色は伝票単位で白／薄グレーを交互に付ける。複合仕訳の全明細は同一色。
- 仕訳状態フィルターは「確定のみ」（初期値）、「すべて」、「取消済みのみ」、「下書きのみ」。表示上は `posted=確定`、`reversed=取消済み`、`draft=下書き`。取消済みはグレー系で区別し、削除しない。
- 仕訳検索フォームは関連ペア（勘定科目＋補助科目、開始日＋終了日、金額以上＋金額以下）が一緒に折り返される。補助科目の選択肢の長さで入力幅を変えない。
- 日付入力は選択した年度内に限定する。開始日は期首、終了日は当年度なら日本時間の本日、過年度なら年度末（未来年度なら期首）を初期値とし、サーバー側でも年度外の日付を範囲内に丸める。
- 証憑欄は通常「あり／なし」を表示する。サーバー環境変数 `RECEIPT_VIEW_ENABLED=true` かつサイト全体が認証保護されている環境では、非公開Supabase Storageに保存された証憑について「画像を開く」リンクを表示する。URLは60秒の署名付きURLをクリック時に発行し、永続公開URLは保存しない。
- PL/BSの月番号は11月を1月目、翌10月を12月目とする。年度はサイドバー設定から取得し、表示範囲・月はタブ切替でも保持する。
- ダッシュボードの年間収益・費用・損益は年次PLビュー（決算整理後）と同じ集計を使用する。2025年度の月次通常額との費用差33,584円は、福利厚生費の決算整理仕訳 `MF2025-503`（貸方33,584円）による。
- BS/PL画面ではBS→PLの順に統一し、期間選択は「年度全体／11月〜翌10月」の単一セレクトとする。検索UIは仕訳帳と同じ38px高さのコントロールで1行表示。
- 残高試算表の「区分」は資産・負債・純資産（PL側は収益・費用）ごとに1度だけ表示し、勘定科目名欄を狭くして金額列の幅を確保する。
- 照合一覧は「カード／銀行」と「表示対象：未処理のみ／すべて」を同じ行に置き、選択状態をタブで示す。
- サイドバーの会計年度セレクトは紺色背景に統一する。
- ダッシュボードの年次費用集計は `annual_profit_loss_readable_v.年間金額` を使用（誤って `通常金額` を参照するとPostgreSQLエラーになるため）。
- 仕訳帳は検索条件に一致した伝票を100件ごとにページ分割し、借方・貸方が別レコードで返る1対1仕訳は画面で左右に並べて1行に表示する。複合仕訳は各側の明細を省略しない。
- 残高試算表（BS/PL）は補助科目を「表示／非表示」で切り替え、科目計上額やサマリーは変えない。切替状態はBS/PLタブ間で保持する。
- サイドバーメニューは `BS / PL` 表記、損益の画面タイトルは「損益計算書」。BS/PLタブ・表示期間・表示ボタンは同じ行に配置する。
- 仕訳帳の説明は「会計年度（該当伝票の全明細を表示）」とし、ページ表示は検索条件に一致する伝票を数えて「1/5ページ目表示」の形式にする。1ページ100伝票。
- 残高試算表のBS/PL切替と補助科目の表示／非表示は同じ行に配置する。
- BS/PLレポートのタブ・表示期間・表示ボタンは高さ38pxで横一列に揃え、表示期間のラベルはセレクトの左側に配置する。
- これらは閲覧専用。検索や年度切替によって会計DBを更新しない。

## GMOあおぞらネット銀行 API

sunabarで、法人APIの以下の疎通を確認済みです。

- 口座一覧照会
- 残高照会
- 入出金明細照会

API明細は `scripts/sync-gmo-bank.mjs` で `accounting.bank_transactions` へ取り込みます。

`itemKey` は口座IDごとの明細キーなので、DB側では `accountId:itemKey` を `source_record_id` として保持します。入出コードは `1=入金`、`2=出金` として、DBの `amount` は入金を正、出金を負に正規化します。

実行例:

```powershell
npm run bank:sync:gmo -- --from=2026-10-01 --to=2026-10-15
```

DBへ書き込まずAPIレスポンスだけ確認する場合（npmの `--dry-run` と衝突しないよう `--preview` を使用）:

```powershell
npm run bank:sync:gmo -- --from=2026-10-01 --to=2026-10-15 --preview
```

認証情報は `.env.local` にのみ保存し、Gitへコミットしません。

## 照合ステータス

### カード

- `direct`: 1対1で仕訳と直接照合
- `group`: 同日・同額などで個別対応を確定できないが、集合として照合済み
- `review`: 候補はあるが人の確認が必要
- `unmatched`: 対応候補なし

### 銀行

- `direct`: 仕訳と直接照合
- `pending_journal`: 銀行実績はあるが対応仕訳がまだ未取込
- `review`: 候補はあるが人の確認が必要
- `unmatched`: 対応候補なし

## 重要ルール

- 1仕訳内で借方合計 = 貸方合計とし、draftからpostedへの遷移時に検証する
- posted仕訳は直接更新・削除せず、反対仕訳または調整仕訳で修正する
- 当初作成中のdraftは一時的に借貸不一致を許容する
- 証憑本体は原則上書きしない
- 証憑のハッシュ（SHA-256）、保存先、登録日時、原本ファイル名を記録する
- 証憑の日付・金額・店舗等が不明な場合は推測せず、要確認として残す
- Supabase Storageの証憑bucketはprivateを前提とする
- Google Sheetsに正本を置かない
- service role / secret keyをブラウザや公開リポジトリに置かない
- 自動照合で一意に決められないものを無理に1対1へ結び付けない
- 元CSV・元証憑・MF取得原本は再現性確認のため保持する

## 直近の次作業

2026-12-01時点では、FY2026の領収書処理を優先する。過年度の未照合証憑を一括で「不備」と見なさず、証憑が必要な仕訳のみ抽出して扱う。

1. Google Driveから新規領収書の検出・取得・解析・冪等登録までの実装場所と動作を確認し、定期自動取込を完成させる
2. 原本保存の正本を決め、Drive上の原本への参照とSupabase Storage保存の要否・保存方法を確定する
3. `npm run receipt:reconcile:preview` で既存の1対1照合ロジックを検証し、誤照合を防いでから `receipt:reconcile:run` を運用する
4. 未照合・日付不明・金額不明・要確認を一覧化し、人による確認対象のみを残す
5. FY2026のGMO銀行取込から証憑照合・draft仕訳候補・確認・postedまでの一連の流れを実地検証する
6. 別途、FY2025最終仕訳・銀行/カード再照合・帳票・バックアップの完了状況を実データで確認する（過去のREADMEの未完了項目を無条件に完了扱いしない）
7. MFクラウド解約は最終バックアップ・申告・照合を確認してから判断する

## ドキュメント

- [ドキュメント一覧](docs/README.md)
- [要件・スコープ](docs/product/requirements.md)
- [アーキテクチャ](docs/architecture/architecture.md)
- [データモデル](docs/architecture/data-model.md)
- [DDL草案](docs/architecture/ddl.md)
- [DDL SQL](docs/architecture/ddl.sql)
- [MFクラウド移行計画](docs/migration/mf-migration.md)
- [電子帳簿保存法を意識した証憑管理](docs/operations/electronic-bookkeeping.md)
- [API概要](docs/api/api-overview.md)
- [API詳細設計](docs/api/api-detail.md)
- [画面構成案](docs/product/ui-structure.md)
- [運用ルール](docs/operations/operations.md)
- [楽天証券CSV取込](docs/integrations/rakuten-securities-import.md)
- [楽天証券 VTI 配当金の会計処理方針](docs/accounting/rakuten-dividend-policy.md)

## 実装状況

> 最終確認: 2026-12-01。GitHub `develop` のREADME・package.jsonと、Supabase `akmic-accounting` の参照専用SQLで確認。チェック済みは「機能・テーブルまたは登録実績を確認」を意味し、定期運用の動作保証とは区別する。ローカル未コミットの実装・実行ジョブは未確認。

### 会計・取込基盤

- [x] Supabase会計専用プロジェクトと `accounting` スキーマを構築
- [x] FY2021～FY2024 MF仕訳インポート（従来の実績）
- [x] FY2024 基準資料との詳細照合（従来の実績）
- [x] FY2025 MF仕訳の増分・冪等インポータ実装
- [x] GMOあおぞら銀行CSV取込と明細重複防止の実装
- [x] GMO銀行API照会・同期スクリプト実装（本番APIの定期実行は別途確認）
- [x] 法人カードCSV取込、カード直接/グループ照合、銀行照合ステータス管理
- [x] GMO / SMBC / MF CSV間の再照合コマンド
- [x] `accounting_rules` によるdraft仕訳候補生成（登録ルール16件）
- [ ] FY2026の全件自動実行・仕訳確定までのエンドツーエンド運用検証
- [ ] FY2025末のMF最終取込・銀行/カード最終照合・最終帳票一致の再検証（未確認）

### 領収書・証憑（現在の開発優先対象）

- [x] `accounting.receipts` / `journal_receipts` / `receipt_review_v` を構築
- [x] MF CloudBox証憑918件のインデックス登録
- [x] Google Drive由来データの一部登録（AI 9件、JSON 6件、仕訳メモ74件、手動1件）
- [x] 日付・金額・店舗名を条件とする領収書⇔仕訳の再照合コマンド実装（`receipt:reconcile:preview` / `receipt:reconcile:run`）
- [x] 仕訳と証憑の関連付けレコード登録実績あり
- [ ] Google Drive→解析→DBの新規証憑自動取込・定期実行の動作確認と完成
- [ ] 領収書再照合コマンドの現行データでのプレビュー検証・安全な定期運用
- [ ] 原本保存方針を確定し、未保存分を補完する（`accounting-receipts` のStorage実ファイル0件）
- [ ] 未照合や日付/金額欠落を人が確認する例外処理フロー・画面
- [ ] 電子帳簿保存法に必要な原本保全・検索・訂正削除履歴の運用確認

### 2026-12-01 DB照会スナップショット（全年度合計）

| 項目 | 件数・状況 |
| --- | ---: |
| `receipts` | 1,066 |
| `journal_receipts` 関連付け行 | 352 |
| 関連付いたユニーク仕訳 | 351 |
| `journals` | 1,951 |
| `bank_transactions` | 58（照合ステータス `direct` 58） |
| `card_transactions` | 394 |
| `accounting_rules` | 16 |
| `receipts.external_url` 設定済 | 1,051 |
| `receipts.storage_path` 設定済 | 0 |
| 領収書の日付不明 / 金額不明 | 34 / 50 |
| `storage.objects` | `accounting-receipts`: 0、`accounting-imports`: 1 |

証憑の取込元内訳: MF CloudBox 918、Drive仕訳メモ74、旧JSON58、Drive AI9、Drive JSON6、Drive手動1。登録日ベースでは2026年10月に集中し、11月以降に新規登録された証憑は今回の集計では確認できなかった。これはDrive上に未処理の証憑が存在しないことを意味しない。

### 表示・運用

- [x] Next.js閲覧専用MVP（コード実装実績）
- [ ] 現行デプロイでのBS/PL・仕訳・証憑画面の確認
- [ ] Google Sheets確認・集計画面の完成確認
- [ ] 最終バックアップ・復元確認
- [ ] MFクラウド解約
- [ ] FY2026の完全な本運用検証


## 2026年度証憑（試験運用）

- Driveフォルダの構造化ファイル名（`YYYY-MM-DD_金額_店舗名.jpg` 等）から確認可能な項目だけ使い、2026年度の**唯一一致するposted経費仕訳**に自動紐付けする保守的な取込を試作。保管先は `accounting-receipts/akmic/fy2026/...`。
- `npm run receipt:fy2026:preview -- --limit=100` で読み取り専用の事前確認、明示的な `npm run receipt:fy2026:import -- --limit=100` で登録する。必要なDrive folder IDや認証の設定は `docs/integrations/fy2026-receipt-import-spec.md` を参照。
- 一般的な領収書画像のOCR/AI自動解析・Google OAuth更新・定時実行はまだ実装していないため、本番完全自動運用ではない。自動確定は1件対1件の厳密一致だけ。複雑な照合を自動処理しない。
- 仕訳帳からの画像閲覧はサーバーの `RECEIPT_VIEW_ENABLED` を明示して有効化する。**利用者認証のない公開URLでは有効化しないこと。**
