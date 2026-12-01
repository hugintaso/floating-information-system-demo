# 隔離した検証環境での準備

初回は架空データを使います。既存の業務用スプレッドシートや公開・共有カレンダーを指定しないでください。このサンプルは自動でトリガーを設定しません。

## まずはNotionにつながずに試す

1. 自分だけが見られる、新しい空のGoogleスプレッドシートを用意します。
2. 「拡張機能 → Apps Script」で `SurfacingCore.gs` と `SurfacingAdapter.gs` を別のスクリプトファイルとして追加して保存します。
3. スプレッドシートを再読み込みし、「関連資料 → 架空のサンプルを用意」を実行します。確認すると、`Task` と `ReferenceIndex` を作成し、架空の作業と資料を入れます。既に入力があるシートは上書きしません。
4. 「関連資料 → 予定への表示をプレビュー」を選ぶと、元の予定メモを残したまま、関連資料2件とその理由が表示されます。NotionトークンもカレンダーIDも入力不要で、外部APIやGoogleカレンダーを呼びません。Apps ScriptがGoogleの権限確認を表示する場合があります。

シート内だけで試す場合の権限設定は [appsscript.preview.example.json](../apps-script/appsscript.preview.example.json) を参照。スクリプトのプロジェクト設定でマニフェストを表示し、この例を `appsscript.json` に設定できます。この設定ではNotion・Calendarの処理に必要な権限を与えません。

## Notionに接続する場合

1. 非共有の新しいGoogleスプレッドシートに `Task` と `ReferenceIndex` のタブを作成。 `ReferenceIndex` は空にするか、A1に `FIS_INDEX_V1`、A2以降に索引のJSONレコードを用意します。項目は `id`、`title`、`url`、`projects`、`keywords`、`purpose`、`kind`、`summary`、`eligible`、`source` です。最初の手順で架空データを作成済みなら、そのタブを再利用できます。
2. `Task` の B1 に作業名、B2にプロジェクト、B3にカンマ区切りのキーワード、B4に元の説明を入力します。前倒しキューがない場合はこの4項目だけで使えます。
3. 拡張機能 → Apps Scriptで、`SurfacingCore.gs` と `SurfacingAdapter.gs` を追加。Notionを使う場合は、読み取り専用の接続を検証用データソースだけに共有し、プロジェクトのスクリプト プロパティに下記を設定します。編集者はスクリプト プロパティを読めるため、スクリプトを共有しないでください。
4. [Notion検証用マニフェスト](../apps-script/appsscript.notion.example.json)で外部通信を許可します。カレンダー権限は追加しません。シートを再読込し、「関連資料 → Notionから索引を更新」を実行します。その後、関連資料 → 予定への表示をプレビューを実行します。

| スクリプト プロパティ | 値 |
| --- | --- |
| `FIS_NOTION_DATA_SOURCE_ID` | 使うNotionデータソースのID。DB IDとは区別 |
| `FIS_NOTION_VERSION` | まずは従来の例 `2025-09-03`。 `2026-03-11` 以降を指定した場合は、対応づけた列名をクエリに明示します。 |
| `FIS_NOTION_TOKEN` | 検証用データソースに限定した接続のトークン。サンプルやGitには書かない |
| `FIS_NOTION_FIELDS` | キーと実際の列名の対応をJSONで設定。titleとstatusは必須 |
| `FIS_READY_STATUSES` | 検索対象に含めてよいステータス。例：`Ready`。複数はカンマ区切り |
| `FIS_MAX_RESULTS` | 1〜6。省略時は6 |

列対応例：`{"title":"Name","projects":"Project","keywords":"Keywords","purpose":"Purpose","kind":"Type","summary":"Summary","status":"Status","url":"URL"}`。プロジェクトとキーワードにはmulti-selectを使います。対応づけない任意項目は設定から外せます。Notion連携の仕様は [Notion公式・Query a data source](https://developers.notion.com/reference/query-a-data-source) を参照。最大5ページ・500件を読み切ってから索引を書き換えます。APIエラー、途中打ち切り、項目不整合では、以前の索引を維持します。HTTP 200でも、Notionが結果不完全と明示した場合は更新しません。

### 最初のNotion検証用データ

新しい非共有データベースに、`Name`（タイトル）、`Project` と `Keywords`（マルチセレクト）、`Status`（ステータスまたはセレクト）を作ります。ここでは任意列を作らず、`FIS_NOTION_FIELDS` に `{"title":"Name","projects":"Project","keywords":"Keywords","status":"Status"}`、`FIS_READY_STATUSES` に `Ready` を設定します。

| Name | Project | Keywords | Status |
| --- | --- | --- | --- |
| 会場の設営手順 | 展示会 | 設営、会場 | Ready |
| 展示スペースの配置図 | 展示会 | 設営 | Ready |
| 請求書テンプレート | 経理 | 請求書 | Ready |
| 設営の未確認メモ | 展示会 | 設営 | Draft |

キーワードが複数あるセルは、Notion上で別々の選択肢にします。架空シートの作業「展示会の設営」で試すと、設営手順と配置図の2件が出ます。同期による反映を確認するには、Notion側の設営手順の名前に「（Notion検証）」を足してから同期し、プレビューにも新しい名前が出ることを確認してください。URL列を割り当てない場合はNotionページのURLが使われます。

## 専用カレンダーで書き込みを試す場合

Calendarへの書込みは既定では無効です。プレビューだけで使えます。反映を試す場合に限り、本人だけが見られる専用カレンダーのIDを `FIS_TEST_CALENDAR_ID`、タイトルが `[FIS TEST] ` から始まる招待者なし・繰り返しなしの検証イベントIDを `FIS_TEST_EVENT_ID` として指定し、`FIS_ENABLE_CALENDAR_WRITE=true` を設定します。メニューから内容を確認・承認した場合だけ、その1件の説明欄を更新します。

[カレンダー検証用マニフェスト](../apps-script/appsscript.calendar.example.json)には、現在の実装に必要な [Google Calendar の読み書き権限](https://developers.google.com/apps-script/reference/calendar/calendar-event) を含めています。この権限自体は検証予定1件に限定されません。操作対象は、コード側で副カレンダーと検証予定のID、予定の所有者・タイトル・招待者なし・繰り返しなしを照合して制限します。Notionの外部通信権限は追加しません。

機能ごとに別々のマニフェストで確認し、検証後はプレビュー用に戻します。テスト中に使ったスクリプトプロパティは、必要がなくなった時点で削除してください。
