# 進捗ログ・報告・集計

対象: 進捗タブ、報告タブ、進捗レポート、変更履歴、メンション、リマインド。
仕様を変えたら、このメモも同じ変更で直す。

- 「報告なし」は、担当（主・副）の進捗ログもメモの更新もない、進行中・開始日を過ぎた未着手のタスク。報告タブ（`ReportView.tsx` の `buildRow`、選んだ期間）とサーバー（`listUnreportedTodos`、直近7日。チームタブと報告のリマインド）で同じ条件にする
- 進捗レポート（`ProgressReportModal`）は「やった人」で数える。タスク別レポートには集計したメンバー（`digest.users`）が書いた進捗ログ・返信だけを載せる（副担当など他の人のログを自分の報告に混ぜない。デスクトップ版は絞らない）。サーバー版の完了タスクは完了にした人（`completed_at` と同じ時刻の `TodoChangeLogs` の status → done の操作者。アーカイブからの復元は完了日時を変えないので数えない）、追加サブタスクは `SubTasks.created_by` で数え、記録がない古いデータだけ主担当で数える。サブタスクに合わせて親の期限を延ばした変更も、サブタスクを操作した人の変更として記録する
- 報告タブの「期間中の変化」は変更履歴から計算する。タスクは `TodoChangeLogs`（`updateTodo` で記録）、サブタスクは `SubTaskChangeLogs`（`updateSubTask` で progress / due_date が変わったときだけ記録）。`todoChangeGetByRange` が両方を返し、`subtask_id` で区別する
- 進捗タブの「新着」は、前回タブを見た時刻（`progressTimeline.lastSeenAt:<userId>`、`lib/progressActivity.ts`）より後にほかの人が書いた投稿・返信。タブを開いた時点と離れる時点で `serverNow()` を書き込む。上部タブの件数は `useProgressUnseenCount`（サーバー版のみ、`onDataChanged('progress')` で取り直す）
- 「@名前」の判定はサーバーの `server/src/mention.ts` と画面の `lib/progressActivity.ts`（`mentionsUser`・`MENTION_BEFORE`）で同じ規則にする（片方だけ直さない）。入力欄の候補は `MentionTextarea`
- 報告のリマインド（サーバー版だけ）は、設定 `reportMeetingWeekday`（管理者が設定画面で選ぶ。未設定なら出さない）の前日17時以降に、直近7日に進捗ログもメモの更新もない担当タスクがある人へ1日1回 `report_reminder` の通知を出す（`server/src/db/notifications.ts` の `ensureReportReminder`。1分ごとの点検と通知の取得時に確かめる）
- 進捗ログ・返信のリアクションは `ReactionBar`（`LikeButton.tsx`）。👍 は常に出し、🎉 👀 🙏 は「☺＋」から。サーバー・デスクトップの DB は任意の絵文字を受け付ける
- 報告タブの並びは「気になる順」「担当者順」「カテゴリ順」（`report.groupMode`。選んだことがない人は気になる順、個人用は担当者順なし）。気になる順の区分は `lib/reportAttention.ts` で決め、1件は最初に当たった1つの区分だけに入れる（相談 → 期限超過 → 遅れ → 報告なし → 保留中 → 順調 → これから → 完了 → 日付なし・ToDoリスト）
- 要約の「確かめたいタスク」は1件1回、件数のボタンは当てはまる数なので、合計は一致しない
- 1行表示（`ReportAttentionRow`）で開いた行は、閉じるまで開いたときの区分に留める。書いている途中に行が動いてカードが作り直されると、入力が消えるため
- 定例モード・Markdown・CSV は、気になる順で見ていても担当者順のまとまり（`groups`）を使う
- 担当者順・カテゴリ順でも、期間中に進捗ログも期限の変更もない「完了」「これから」「日付なし」のタスクは1行で出し、押すと開く
