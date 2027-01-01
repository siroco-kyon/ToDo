# デスクトップ版の配布・通知とサーバー運用

## 作業ログの修正と完了時の計測

- サーバーの /worklogs/change と個人用の worklog:change は server/src/shared/worklog-edit.ts を共有する。本人の記録だけを対象にし、管理者権限での代行はできない。変更前の日付・時刻と WorkLogs.edit_version（旧行は NULL）を照合してから更新する。
- 変更しなかった側は秒以下も保つ。終了は開始より後かつ現在まで。ほかの記録・計測中と重なるときは相手を表示して断る。入力した端だけが1分未満重なる場合は隣の端にそろえる。本人の取り消しでは再度重なりと更新の有無を確認し、控えの値をそのまま戻す。控えは DB ごとに直近64操作までで、再起動すると消える。
- updateTodo で完了への遷移を確認し、完了を操作した本人がそのタスクを計測中なら同じトランザクションで停止・記録する。保留にしたときは従来どおり全員を止める。進捗100%で完了した場合も同じ。両版の試験は npm run test:on-hold に含む。

対象: OS 通知・トレイ、`DesktopBridge`、`/api/desktop-release`、`/download`、更新のお知らせ、自動バックアップ。
仕様を変えたら、このメモも同じ変更で直す。

- チーム接続のデスクトップ版の OS 通知・未読バッジ・トレイのタスク一覧は、非表示のメイン画面の `DesktopCompanion` が判定して `window.desktop` へ渡す。main 側はサーバー API を呼ばない。新着かどうかは端末の localStorage（`hakobi-desktop-notified:<userId>`）で判定し、初回は既存の通知を出さない
- 通知の受け取り方は、種類ごとに `off`・`list`・`popup` の3段階（`NotificationPreferences` の `enabled` と `popup`。既定は `server/src/db/notifications.ts` の `DEFAULT_LEVELS`）。`off` なら通知そのものを作らない。`list` と `popup` の違いは、一覧で返す `popup` だけで、ポップアップを出すかはデスクトップ版が決める。新しい種類を足すときは、`DEFAULT_LEVELS` と画面の `NotificationSettings` の `KINDS` にも足す。画面は `/api/notification-levels` で読み書きする。`/api/notification-preferences` は、サーバーを更新する前から開いたままの画面のために、オンとオフだけの前の形で残してある
- 通知に出す文（`excerpt`）と、つぶやきの通知の本文の「」の中は、通知を作ったときの文ではなく、一覧で返すたびに元の投稿から読む（`server/src/db/notifications.ts` の `NOTIFICATION_SELECT`）。直した投稿は今の文になり、消した投稿は通知ごと消える。ほかの人の「自分だけ」のタスクの投稿は、管理者にも文を返さない。ポップアップ（`web/desktop/desktopFeed.ts`）も同じ文を使う。文を別に控えたり、画面で絞ったりしない
- 1つの投稿で同じ人に知らせる理由が2つ以上あるとき（返信と「@名前」など）は、`server/src/routes/data.ts` の `sendNotices` が、ポップアップで受け取る種類を先に選んで1件だけ作る
- 先行のタスクが全部終わったら、後続の主担当に `task_ready`、頼んだ人（`created_by` が自分で、主担当がほかの人）に `request_done` を出す（`server/src/db/task-events.ts`）。`updateTodo`・`archiveTodo`・`unarchiveTodo` で「終わった（完了・アーカイブ）」かどうかが変わったときに1回だけ作り、両方に当てはまる人には1件にする。もとのタスクは `Notifications.cause_todo_id` に残し、取り消したら未読の分を消す。待機日数は、期限ではなく実際に終わった日の翌日から数える。未読の件数は、保存が済んでから `run()` が送る。自分で終えて次も自分の担当なら通知は出さず、更新結果の `next_ready` を完了の知らせに「次は「B」」と添える（個人用も同じ）
- 「あとで知らせる」は `TodoReminders`（1つのタスクに1人1つ、`server/src/shared/reminders.ts`）。サーバーの1分ごとの点検と起動時に、過ぎた分を取り出して消してから `reminder` の通知にするので、止まっていた間の分も1回だけ出る。完了・アーカイブしたタスクの分は、時刻が来たときに出さずに消す（それまでに完了を取り消せば届く）。個人用は `src/main/notifications.ts` が OS の通知で出す。画面が前面にあるとポップアップは出ないので、`hooks/useReminderToast.ts` が右下にも出す（ブラウザでは、画面に戻ったときに）。画面を開いたときも、その日の未読の分を出す。1件ずつ「ほか○件」を添えて出し、押すか閉じるまで残す。どちらでも既読になるので、読み直しても出し直さない。デスクトップ版で見ていないあいだに届いた分は、OS のポップアップに任せて重ねない
- 担当を外れた人・作った本人が片付けたタスクの担当の、まだ読んでいない `task_assigned` は消す（`withdrawAssignment`）。消した分はサーバーのメモリーに控え、同じ人が5分以内に担当を戻したときと、片付けたタスクを戻したときに、届いた時刻のまま戻す（`restoreAssignment`）。すぐ戻った人には知らせ直さない。回答者を替えたときも、前の人の未読の依頼を消す
- ポップアップを出さない条件は `src/renderer/src/lib/popupRules.ts` にまとめる。計測中・時間帯は人ごとにサーバーへ（設定 `popupRules`）、「1時間止める」は端末の localStorage（`hakobi-popup-pause:<userId>`）に覚える。出さないあいだは `hakobi-desktop-notified` を進めないので、出せるようになったときにまだ新着として扱われ、2件以上なら1つにまとまる。main 側はメイン画面が前面にあるとポップアップを捨てるので、止めていた分は前面のあいだは出さず、`blur` を待って出す
- 計測したまま操作がなかった時間は、main 側（`src/main/away.ts`）が見つけて、右下のタイマー（`web/desktop/AwayQuestion.tsx`）が聞く。15秒ごとに最後の操作時刻を見て、前に見たときからの空きが `idleMinutes` 以上ならメモリに残す。聞くのは、いまの計測が始まったあとの空きだけ。画面の読み直しやログアウトのあいだは計測が分からなくなるので、そこで空きを捨てない。スリープやロックも同じ空きとして見つかるので、`suspend` などのイベントは使わない。時刻は PC の時計で持ち、サーバーの時刻には画面側が直す。答えは `/api/desktop/timer/cut` で記録する
- 離席の質問は、フォーカスを奪わず（`showInactive`）、別のタスクに切り替えたら取り下げ、答えずに隠したら、その質問だけ「含める」と同じに扱う。質問が2つ以上たまっているあいだは `more` を付け、「除いて止める」を出さない（止めると、あとの空きが作業時間に入るため）。計測中だけ、最後の操作時刻を `userData/hakobi-activity.json` に残し、次に起動したときに空きを調べる。HAKOBI が動いていないあいだに PC を使っていたかは分からないので、この空きには `closed` を付けて文を変える
- サーバーが配信する画面とインストール済みのデスクトップ版は別々に更新される。`DesktopBridge` に足したメソッドは任意（`notify?`）にして存在を確かめてから呼び、`DesktopState` に足した項目は古い画面が送らない前提で扱う。画面が対応していないと困る動き（離席の質問 `away`、トレイからの一時停止 `pause-popups`、つぶやき `tweet`）は、`DesktopState.features` にその名前があるときだけ行う
- トレイの「ポップアップを1時間止める」は、main 側では何も覚えず、`pause-popups` で画面に頼む。画面が通知一覧の「止める」と同じ localStorage に書き、止めている時刻を `popupsPausedUntil` で返すので、トレイの文はそれに合わせる
- すぐ書く小さな画面は、「進捗を書く」「つぶやく」を選んで開いたときだけ、行き先に `write` を付ける。`Ctrl+Alt+P` は付けないので、書きかけのつぶやきがあれば、そのままの側で開く
- この画面の「進捗」と「つぶやき」は `ProgressWindow` で取得したメンバー一覧を共有し、`MentionTextarea` で宛先を色分けする。送信結果が未確認の進捗は、宛先を含めた本文を読み取り専用に保って再送する。
- 小さな窓（タイマー・すぐ書く画面）の見た目は `web/desktop/desktop.css`。色は `theme.css` のトークンを使い、この窓だけの色は作らない。ボタンの土台は `:where(.hakobi-desktop) button` で弱く書く（強く書くと、切り替えやアイコンだけのボタンの見た目まで上書きする）
- PC の起動時に始める設定は、Windows の Run キーに `--hakobi-login` 付きで登録する（`src/main/login-item.ts`）。タスクマネージャーからも変えられるので、設定ファイルには持たず、いつも Windows の値を読む。Electron 29 はパスを引用符で囲まず、空白で切れてほかのアプリの登録と区別できなくなるので、こちらで囲んで渡す。個人用の設定にはこの項目がないので、個人用に切り替えたら登録を外す。始め直すとき（`restart()`）は、`--hakobi-` で始まる引数を引き継がない。`--hakobi-login` で始まったら、利用者が何か開くまで（`quiet`）メイン画面と接続画面を出さず、つながるまで1分ごとに試す。通知とトレイはメイン画面の `DesktopCompanion` が動かすので、メイン画面は隠したまま読み込む。登録は `build/hakobi-installer.nsh` の `customUnInstall` で消す（更新のときは古い版のアンインストーラーも動くので、`isUpdated` なら残す）
- `dist-web/` だけを差し替えて `server/` が古いままのこともある。新しい API が要る動きは、画面側で `/api/health` の `desktopProtocol` を確かめてから `features` に入れる（2 から `/desktop/timer/cut` があり、`/tweets` も必ずある）
- 右下のタイマーを前へ出すときは `raiseTimer()` を使う。`showInactive()` だけでは重なり順が変わらず、「最前面に固定」を切っているとほかの画面の後ろに出る。`moveTop()` は隠れている窓も見せるので、読み込み中には呼ばない
- デスクトップ版の配布（`/api/desktop-release`）はログイン不要。`server/src/index.ts` で `/api/health` の直後、`/api/auth`・`/api/users`・`dataRouter`（`/api` 以下はすべて認証必須）と SPA のフォールバックより前にマウントする。配布できない理由（配布フォルダのパスを含む）は管理者にだけ返す
- 配信するのは、検証済みの `latest.yml` に書かれた exe 1つだけ（ファイル名のパターン・サイズ・sha512 を確認）。リクエストのパスからファイル名を作らない。`latest.yml` やインストーラーが差し替わると、サーバーを再起動せずに読み直す
- 公開は `npm run publish:desktop`（`server/scripts/publish-desktop.ts`）だけで行う。インストーラーを先に置き、`latest.yml` を最後に差し替える。古いインストーラーは消さない。`electron-builder.yml` の `publish:` は `dist/latest.yml` を出力させるために残す（自動更新はしない）
- `DesktopContext.appVersion`（`src/shared/desktop.ts`）は任意。1.0.4 以前のアプリは送らないので、無いときは 1.0.4 以前として扱う（`LAST_VERSION_WITHOUT_APP_VERSION`）
- `/download` はログイン不要のページ。`web/main.tsx` で `AuthGate` より前に分岐して描画する
- 更新のお知らせ（`DesktopUpdateNotice`）はデスクトップ版のメイン画面（`isDesktopMain`）だけで出し、`App.tsx` には入れない。「後で」で閉じた版は localStorage の `hakobi-desktop-update-dismissed` に保存する
- 自動バックアップは `TODO_BACKUP_DIR`（既定はデータフォルダの backups）に1日1つ `hakobi-YYYY-MM-DD.db`。`TODO_BACKUP_KEEP`（既定14、0で止める）を超えたら古いものから消す。管理者は設定の「チーム管理」から今の DB をダウンロードできる（`/api/admin/backup`）。画面からは戻さない（手順は docs/HAKOBI.md）
- タスク作成の `CreateTodoInput.co_assignee_ids` は任意。チームではサブ担当の検査と親の作成を同じトランザクションで行い、自分だけのタスクにサブ担当は付けない。個人用は利用者一覧が空でサブ担当を持たない。DBの列は変えない。

## メイン画面と個人用の起動

- メイン画面の大きさ・位置・最大化は `hakobi-desktop.json` の `mainWindow` に、個人用とチーム接続で同じ値として持つ（`src/main/main-window-bounds.ts`）。最大化中は `getNormalBounds()` を使い、隠れている・最小化しているあいだの値は使わない。開くときは、重なりの大きい画面の作業領域に収める。読み込めない値は無視する
- 個人用の起動は `openLocalData()`（`src/main/local-data.ts`）を通す。`config.json` があるのに、読めない・保存先に `todo.db` がない・開けないときは、空のデータを作らずに案内（もう一度試す・別のフォルダを選ぶ・終了）を出す。`config.json` がないときだけを初めての利用とみなす。選んだフォルダは、開けたときだけ保存先にする
- 期限の通知（`startDueNotifications`）は、起動時か初めての設定が終わったときに始める。押すと、1件ならそのタスク、2件以上なら「今日」の予定（`navigation:openPlan`）を開く
- 個人用の `timer:start`・`timer:stop` も、サーバー版と同じく `todo` の `data:changed` を出す

## ログインと接続の回復

- ログインIDは、大文字と小文字・全角と半角・前後の空白の違いを打ち間違いとして同じ人とみなす（`findLoginUser`）。ぴったり同じIDがあればそれを使い、大文字と小文字だけが違う人が2人以上いて決められないときは通さない。新しく作るときは、大文字と小文字だけが違うIDを断る（`isUsernameTaken`）
- セッションは有効期間の半分を切った HTTP 通信で DB と Cookie を同時に延長する。期限切れや無効化されたアカウントは延長しない。
- 通信の 401 と WebSocket の 4401 で認証中の画面を残したまま再ログインを求める。接続時の 1006 は利用者情報を確認する。再開には同じ利用者 ID が必要。別のタブでアカウントが変わっても、元の画面の X-Hakobi-User と一致しない操作は通さない。書き込みは自動で再送しない。
- hello に heartbeat が付くサーバーは 25 秒おきにセッションを点検して合図を送る。60 秒間合図がなければ再接続する。以前のサーバーにはこの監視をかけない。
- 読み直しでメインフレームの読み込みに失敗したら、中断（-3）を除き、同じ窓で接続先の /api/health を確かめて復旧後に再試行する。初回の補助窓のエラー案内は従来どおり。
- 終了時はトレイを残して全窓の未保存を調べる。破棄を選んだら will-prevent-unload で画面の引き止めを解除する。トレイを破棄するのは will-quit。ログアウトでは otherWindowHasDraft がほかの窓も調べる。終了確認に対応しない旧アプリでは beforeunload で終了不能にしない。

## 個人タスクの整理とデスクトップ版の共通処理

- チーム版の管理者は、持ち主のアカウントを削除した後だけ「自分だけ」のタスクをアーカイブ・削除できる。一時的な無効化では閲覧のみ。API は削除日時を再確認し、編集・復元・子の変更は引き続き拒否する。
- 予定をまとめて動かす dailyPlanMove は日付・変更前後の時刻を渡し、個人用IPCとチーム用の /plan-moves が共通の処理で一括更新する。チーム版は本人の予定か、タスクに書き込めるかも確認する。
- 個人用のIPCエラーではチャンネル名を除き、日本語の理由を表示する。同名カテゴリの登録・変更は両版で案内する。起動時の通信エラーは接続先の確認を促す。Markdown のファイル名は両版とも日本時間の日付を使う。
