# AGENTS.md

このリポジトリを扱うエージェント（Claude Code・Codex など）向けの共通の指示です。

## 作業の進め方

- 変更した箇所に関係するテストを1回実行し、全体のテスト（下の「回帰確認」）は最後に1回だけ実行する。頼まれていないベンチマーク、新旧の比較、通ったテストの再実行はしない
- 再現しにくい不具合や、DB の移行のような危険の大きい変更では、必要なだけ確認してよい
- 頼まれたことだけを行う。ほかに気づいた点は直さず、最後に列挙する
- サブエージェントやほかのエージェントの報告はうのみにせず、自分で確かめて判断する
- 指示はこのファイルに書く。`CLAUDE.md` はこのファイルを読み込むだけなので、書き足さない

## コマンド

```bash
# デスクトップ版（Electron）
npm install
npm run dev
npm run build
npm run dist

# チーム向けサーバー版（マルチユーザー Web）
npm --prefix server install   # サーバー依存（独立パッケージ）
npm run dev:server            # サーバー（ポート 4577）
npm run dev:web               # Web フロント（ポート 5273、/api と /ws を 4577 へプロキシ）
npm run build:web             # Web ビルド → dist-web/
npm run start:server          # dist-web/ を配信しつつサーバー起動
npm run publish:desktop       # npm run dist の後、dist/ のインストーラーをサーバーの配布フォルダへ公開
```

Web 版の型チェックは `npx tsc --noEmit -p web/tsconfig.json`。ルートに `typecheck` スクリプトは無い。

回帰確認は、両ビルド（`npm run build`・`npm run build:web`）の後に `npm run test:quality`（`test:flow` を含む）と `npm run test:gantt-scroll`。機能ごとのテストは `package.json` の `test:*`。

## アプリの方向性

- 現在はガントチャート中心のアプリ
- `カレンダー` と `概要` はメイン導線から外している
- 依存関係は Finish to Start を採用
- 詳細で依存関係を足した・待機日数を変えた・外したときは、後続が何件動いたかを「元に戻す」付きで知らせる（`DependencyList`）。依存関係で後続が自動で動いたことは、後続の変更履歴に「（依存関係で連動）」と付いて残る
- 依存関係はガント画面とタスク詳細画面の両方から編集できる
- データの動作モードは 2 つ。個人用（Electron・ローカル DB）と、チーム用（社内 LAN・サーバー DB）。チーム用はブラウザと HAKOBI デスクトップ版の両方から利用できる
- チーム接続の機能: 担当者割り当て、チームダッシュボード（今/期限）、管理者によるアカウント発行、リアルタイム同期。ブラウザとデスクトップ版で共通
- **デスクトップ版（`src/`）を壊さないこと。** 両モードは同じ React 画面を共有する

## 技術構成

- main process
  Electron + better-sqlite3
- renderer
  React + TypeScript（デスクトップ版・サーバー版で共通）
- renderer から DB を直接触らず、`window.api` 経由でアクセスする
  - 個人用デスクトップ版: Electron IPC（`src/preload/index.ts`）
  - チーム接続（ブラウザ・デスクトップ版）: HTTP/WebSocket（`web/lib/client.ts`）。デスクトップ版はサーバーで配信する Web 画面を読み込む
- server
  Express + ws + better-sqlite3（`tsx` で TypeScript を直接実行、ポート 4577）。`server/` は自前の `node_modules` を持つ独立パッケージ（Electron ABI と Node ABI の競合回避）

## 重要ファイル

```text
src/main/index.ts          Electron 起動とウィンドウ管理
src/main/db.ts             SQLite アクセスと依存関係の連鎖処理
src/main/ipc.ts            IPC ハンドラ
src/main/config.ts         データ保存先
src/main/local-data.ts     個人用のデータを開く（開けない・見つからないときの案内）
src/main/main-window-bounds.ts メイン画面の大きさ・位置・最大化を覚える（個人用・チーム接続で共通）
src/main/shortcuts.ts      グローバルショートカット（キーの決まりは src/shared/accelerator.ts。チーム接続と共通）
src/main/desktop-controller.ts チーム接続のウィンドウ・タイマー・トレイ・OS 通知・タスクバー
src/main/desktop-config.ts 接続先・デスクトップ設定
src/main/away.ts           計測したまま操作がなかった時間の検出（チーム接続だけ。質問の画面は web/desktop/AwayQuestion.tsx）
src/main/login-item.ts     PC の起動時に始める設定（Windows のスタートアップへの登録）
src/main/desktop-glyphs.ts 未読バッジ・トレイの赤丸・タスクバーのボタン画像を生成（DB に依存しない icon-pixels.ts を使う）

src/preload/index.ts       renderer に公開する API（Api 契約の定義元）
src/preload/desktop.ts     チーム画面に公開するデスクトップ機能

src/renderer/src/App.tsx                       レイアウトと画面切り替え
src/renderer/src/components/GanttView.tsx     ガント本体
src/renderer/src/components/GanttSharePanel.tsx ガントの「共有用に書き出す」（載せるものを選ぶのは lib/ganttShare.ts、閲覧専用の HTML にするのは lib/ganttShareHtml.ts）
src/renderer/src/components/TodoDetail.tsx    タスク詳細
src/renderer/src/components/TaskSidePanel.tsx どの画面でも右側にタスクの詳細を開くパネル
src/renderer/src/components/ViewHeader.tsx    本文の上の1段（絞り込み・期間・表示設定などの並び）。段から開く小さな枠は HeaderPopover.tsx
src/renderer/src/components/TaskFilterBar.tsx 担当・カテゴリ・検索の絞り込み（タスク一覧・ガント・カンバンで共通。概要は担当だけ。担当の選択は AssigneeFilterPicker.tsx）
src/renderer/src/components/KanbanView.tsx    カンバン（カードは KanbanCard.tsx、カテゴリごと・タスクごとの段は KanbanLanes.tsx と lib/kanbanLanes.ts）
src/renderer/src/lib/textSearch.ts            検索の決まり（一覧の検索と Ctrl+K で共通）
server/src/shared/record-search.ts            過去の記録の検索（Ctrl+K の「記録」。サーバー版・デスクトップ版で共通）
src/renderer/src/lib/lazyView.ts              分けて読み込む画面。つながらずに読めなかったら、つながったあとに読み直す（ViewBoundary.tsx と組）
src/renderer/src/lib/taskOpener.ts            開いているタスクの目印・フォーカスの戻し先・押した行の位置（data-open-task を付けたボタンやカードが対象）
src/renderer/src/components/TaskLink.tsx      文の中に貼ったタスクのリンクを、タスク名の札で出す（見えるタスクだけ。リンクの形の判定は lib/urlState.ts）
src/renderer/src/components/DateInput.tsx     日付の欄と期間の欄（打ちかけの扱い。打った文字の読み方は lib/typedDate.ts、保存する側の検査は server/src/shared/date-key.ts）
src/renderer/src/hooks/useWritingHold.ts      書いている途中のカードを、ほかの人の変更で消さない・動かさない（進捗タブ・報告タブ・詳細・まとめて報告で共通）
src/renderer/src/hooks/useSaveQueue.ts        変えた順に1つずつ保存する待ち行列（ガントの表のセル）。画面を移る前に、残りを送り終える
src/renderer/src/components/RootErrorBoundary.tsx 画面全体を描けなかったときの表示と、個人用で受け止めていない失敗の知らせ（両方の入口で共通）
src/renderer/src/lib/saveTodo.ts              App のタスクの保存（完了にする前に、残ったチェック項目の確認と、書きかけの日程の保存をする）
src/renderer/src/hooks/useAutosaveText.ts     詳細の説明・メモの自動保存（離れる前に保存を終える。文の持ち方は useTextDraft.ts、保存前の入力の知らせは useDraftGuard.ts）
src/renderer/src/components/PlanView.tsx      計画（その日の一覧と時間割）
src/renderer/src/components/PlanAgenda.tsx    計画の左の一覧（並びの決まりは lib/planAgenda.ts、「空き」の計算は lib/workHours.ts）
src/renderer/src/components/WorkLogSummary.tsx 作業ログ（「月別」の表は WorkLogMonthly.tsx、組み立てと CSV は lib/workLogMonths.ts、両版共通の集計は server/src/shared/worklog-months.ts）
src/renderer/src/components/ReportView.tsx    報告タブ（定例用。担当者別に進捗ログを返信まで全文表示・鮮度判定）
src/renderer/src/components/ReportAttentionRow.tsx 報告タブの1行表示（並びの区分は lib/reportAttention.ts）
src/renderer/src/components/BatchReport.tsx    まとめて報告（計算と1件ずつの送信は lib/batchReport.ts）
src/renderer/src/components/ReportSettingsPanel.tsx 報告タブの表示設定（カテゴリ・状態・対象・サブタスク・小見出し・隠したタスク）
src/renderer/src/lib/reportViewSettings.ts     報告タブの表示設定の型と保存（見ている人ごと。キーにユーザーID）
src/renderer/src/components/MeetingMode.tsx    報告タブの定例モードの枠（前回から → 1人ずつ → まとめ・持ち時間・キー操作）
src/renderer/src/components/ReportMeeting.tsx  定例モードの中身（チーム用はサーバーに記録、個人用は端末に残す。メモの保存は lib/meetingNotes.ts）
src/renderer/src/components/ProgressTimeline.tsx 進捗タブ（進捗ログ・つぶやき・返信の時系列。両方を同じ形にそろえるのは lib/timelineItems.ts）
src/renderer/src/lib/progressTargets.ts         進捗タブで進捗ログを書くタスクの候補と並び（選ぶ欄は DependencyPicker.tsx を依存関係・作業時間と共通で使う）
src/renderer/src/components/TweetComposer.tsx  進捗タブの投稿欄の「つぶやき」の側（進捗ログとの切り替えは ProgressTimeline.tsx）
src/renderer/src/components/MoveToNoteDialog.tsx つぶやきを進捗ログに移すときに、タスクを選ぶ小窓
src/renderer/src/components/ProgressNoteHelpers.tsx 進捗ログの投稿欄の「ひな形」「予定どおり」（詳細・報告タブ・進捗タブで共通）
src/renderer/src/components/ProgressNoteThread.tsx 進捗ログ＋返信スレッドの表示（報告タブ・概要で共通。コールバックを渡すと、いいね・編集・削除が有効になる）
src/renderer/src/components/LikeButton.tsx    いいねボタンと押した人のツールチップ（進捗タブ・報告タブ・概要で共通）
src/renderer/src/components/ProgressSlider.tsx ドラッグ・キー操作で進捗率を変えるバー（離したときに1回だけ保存）
src/renderer/src/styles/theme.css    色のトークン（ダーク・ライトの値）
src/renderer/src/lib/theme.ts                利用者が選んだ色を文字に使うときの dataInk()
src/renderer/src/lib/dueDate.ts               日付のみ文字列のローカル解釈と期限色分けの共通ヘルパー
src/renderer/src/components/TodoChecklist.tsx ToDoリスト（中の項目をチェックして使うタスク）の項目の表示・チェック・追加・編集
src/renderer/src/lib/todoList.ts              ToDoリストの項目の繰り返しの選択肢と「今回 3/5・残り2」の集計
src/renderer/src/lib/todoListReport.ts        報告タブの ToDoリストの実施状況（終わった回と今の回を分けて数える。React 非依存）
server/src/shared/recurring-period.ts         ToDoリストの項目の周期の計算（サーバー版・デスクトップ版で共通）
server/src/shared/recurrence-skip.ts          繰り返しのタスクの「今回は飛ばす」と、その取り消し（両版共通。画面は TodoDetail.tsx と App.tsx）
server/src/shared/recurrence-rule.ts          タスクの繰り返しの細かい決まり（N週ごと・第○曜日・最終営業日）。欄は RecurrencePicker.tsx
server/src/db/meetings.ts                     定例の記録（メモ・決まったタスク・前回の宿題。チーム用だけ）
server/src/shared/tweets.ts                   つぶやき（タスクに付かない投稿）の保存（サーバー版・デスクトップ版で共通。報告・集計には入れない）
server/src/shared/move-post.ts                投稿をつぶやきと進捗ログの間で移す（両版共通。知らせの付け替えは server/src/db/notifications.ts）
server/src/shared/post-delete.ts              投稿・返信の削除と、返信・リアクション・相談・知らせごとの「元に戻す」（両版共通。画面は src/renderer/src/lib/restorePost.ts）
server/src/shared/subtask-status.ts           サブタスクの状態（進捗・完了と食い違わない決め方。両版共通）
server/src/shared/subtask-delete.ts           サブタスクの削除と、記録ごとの「元に戻す」（両版共通。画面は src/renderer/src/lib/restoreSubTask.ts）
server/src/shared/company-days.ts             会社の休業日・行事の保存（サーバー版・デスクトップ版で共通）
src/renderer/src/hooks/useOffDays.ts          祝日・休業日・行事の読み込み（画面全体で1回。計算は lib/companyDays.ts、登録の画面は CompanyDaysSettings.tsx）
src/renderer/src/lib/desktopRelease.ts        配布中のデスクトップ版の取得・検証とバージョン比較（React 非依存）
src/renderer/src/components/NotificationSettings.tsx 通知の受け取り方（種類ごとの3段階と、ポップアップを出さないとき。条件の判定は lib/popupRules.ts）
src/renderer/src/components/UserManagementModal.tsx 管理者用ユーザー管理（サーバー版）

web/main.tsx               window.api を HTTP/WS 実装で差し替える Web エントリ
web/lib/client.ts          Api 契約の HTTP/WebSocket 実装
web/auth/                  ログイン画面・認証ゲート・セッション
web/desktop/DesktopCompanion.tsx 非表示のメイン画面で動き、トレイの状態・OS 通知・トレイからの計測操作を担当
web/desktop/desktopFeed.ts OS 通知に出す新着の判定と、トレイ・タスクバーに出すタスクの選定
web/desktop/DesktopUpdateNotice.tsx 新しい版のお知らせ（デスクトップ版のメイン画面だけ。左下のカード）
web/download/DesktopDownloadPage.tsx ログイン不要のダウンロードページ（/download）

server/src/index.ts        サーバー起動・静的配信・ルートのマウント
server/src/config.ts       ポート・データ保存先・管理者・セッション設定
server/src/auth.ts         bcrypt 認証・セッション・管理者シード
server/src/realtime.ts     WebSocket リアルタイム同期
server/src/db/             マルチユーザー対応の SQLite アクセス層
server/src/db/task-events.ts 先行のタスク・頼んだタスクが終わったときの通知（始められる後続の計算は server/src/shared/ready-successors.ts で両版共通）
server/src/shared/schedule-restore.ts 日程の「元に戻す」（控えた日付を後続・サブタスクまでそのまま書く。両版共通。画面は src/renderer/src/lib/undoTodo.ts）
server/src/shared/reminders.ts 「あとで知らせる」の保存と、時刻になった分の取り出し（両版共通。画面は ReminderDialog.tsx）
server/src/routes/         auth / data / users の REST ルート
server/src/desktopRelease.ts latest.yml の解析とインストーラーの検証（サイズ・sha512）、結果のキャッシュ
server/src/routes/desktopRelease.ts /api/desktop-release（ログイン不要。配布中の版の情報とダウンロード）
server/src/backup.ts       DB のバックアップ（1日1回の自動バックアップと古いものの削除、管理者のダウンロード用のスナップショット）
server/scripts/publish-desktop.ts npm run publish:desktop の本体（dist/ を検証して配布フォルダへ公開）
```

## 実装メモ

### 分野ごとのメモ（触る前に読む）

次の部分を変えるときは、先に該当するメモを読む。関係のない作業では読まなくてよい。

- [docs/dev-notes/gantt.md](docs/dev-notes/gantt.md): ガントの表示・操作、遅れ判定、一括日程変更
- [docs/dev-notes/progress-report.md](docs/dev-notes/progress-report.md): 進捗タブ、報告タブ、定例モード、進捗レポート、変更履歴、メンション、リマインド
- [docs/dev-notes/todo-list.md](docs/dev-notes/todo-list.md): ToDoリスト（`list_mode`）、項目の繰り返しと実施状況、通常タスクの手順（WorkSteps）
- [docs/dev-notes/desktop-and-server.md](docs/dev-notes/desktop-and-server.md): OS 通知・トレイ、`DesktopBridge`、`/api/desktop-release`、`/download`、更新のお知らせ、自動バックアップ
- [docs/dev-notes/ui.md](docs/dev-notes/ui.md): 絞り込み、タスク追加、設定画面、知らせ（Toast）、フォーカス、色とテーマ、遅延読み込みと再描画

### 全体に関わる決まり

- タスク日付変更時は `db.ts` 側で依存関係の連鎖を再計算する
- 依存関係の追加、待機日数変更、削除でも後続タスクを再計算する
- **`Api` 契約 = `typeof api`（`src/preload/index.ts`）。** メソッドを 1 つ足すと、`web/lib/client.ts` も実装しないとコンパイルが通らない（左右対称が型で強制される）。`src/main/ipc.ts` のハンドラも対で要る
- 型定義は二重管理: `src/main/db.ts`（Api 契約の元）と `src/renderer/src/types.ts`（renderer 用の独立コピー）。両者を同一構造に保つ
- 現在ユーザーの取得は `window.api.authGetCurrentUser()` を使う（個人用では `null`、チーム接続では認証済みユーザーを返す）。`web/auth` の `useCurrentUser()` は Web エントリ専用なので共通の `App.tsx` からは使わない
- マルチユーザー判定は `users.length > 0`、管理者判定は `currentUser?.role === 'admin'`。個人用ではどちらも false、デスクトップ版のチーム接続ではブラウザと同じ判定を使う
- 依存連鎖ロジックはサーバー版 `server/src/db/todos.ts` に同じものを移植している（両方を直す）
- タスクの「自分だけ」は、チーム接続では持ち主と管理者だけが閲覧できる。管理者は閲覧のみ。持ち主のアカウントが削除済みの場合だけ、管理者によるアーカイブと削除も許可する。チームの報告・集計から既定で除く。ほかの人が作ったタスクと、定例で決まったタスクは「自分だけ」にできない（作った人の一覧から黙って消えるため）。進捗レポートでは、本人は自分の分、管理者はチームの分を明示的に含めて集計できる。旧カテゴリに元からあったタスクは移行の判断が済むまで報告・集計から除外する。画面の「自分だけのタスクを隠す」でも非表示になる
- 旧「集計外」のサーバーDBを移行するときは、新しいスキーマで起動後に `npm --prefix server run migrate:personal-todos` で候補を確認する。確認したDBに適用するときだけ `npm --prefix server run migrate:personal-todos -- --apply` を実行する。共有・集計対象に戻すタスクは `--keep-shared タスクID` を指定する
- 用語は「期限」（締切と書かない）、「進捗ログ」（進捗メモと書かない）に揃える。説明＝目的、メモ＝今の状況（上書き）、進捗ログ＝日付つきで積み上がる報告
- 色は直書きせず、`src/renderer/src/styles/theme.css` のトークンを使う（詳細は `docs/dev-notes/ui.md`）

## 注意点

- `better-sqlite3` を使うので、依存インストール後にネイティブ再ビルドが必要
- 文字化けした日本語が残っていたら、README と UI 文言の両方を確認する
- ドキュメント更新時は、ガント中心の仕様と依存関係機能の説明を優先する
- UI 文言はすべて日本語
- サーバー版は社内 LAN 前提（インターネット公開は想定外、セキュリティは軽め）。アカウントは管理者が発行（自己登録なし）、パスワードは bcrypt、セッションは Cookie
- 個人用デスクトップ版（`src/`）を壊さない。共通の `App.tsx` などに手を入れるときは、チーム用機能をフラグ（`multiUser` / `isAdmin`）でガードする
