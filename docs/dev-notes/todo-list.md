# ToDoリストと手順

対象: ToDoリスト（`list_mode`）、項目の繰り返しと実施状況、通常タスクの手順（WorkSteps）。
仕様を変えたら、このメモも同じ変更で直す。

- ToDoリスト（`Todos.list_mode = 1`）は繰り返し（次回分の作成）を持たない（`applyTodoUpdate` は SQL 側でも止める）。期限は持てるが、なしでもよい。項目の期限に合わせた親の期限延長はしない。依存関係の再計算では、期限のないリストは開始日だけずらし、期限を入れない（`shiftListToStart`）。タスクを ToDoリストにしても期限は消さない。両 DB に同じ規則がある
- ToDoリストの項目（サブタスク）の `recurrence`（daily / weekly / monthly / yearly、平日だけは `recurrence_workdays`）は、周期が変わると未チェックに戻す。戻すのは `resetRecurringSubTasks`（サブタスクの読み書きの前と、日付が変わったときの1分ごとの点検。点検で戻したら `subtask` の変更を全画面に知らせる）。チェックの記録は `SubTaskChecks`（周期ごとに1件）に残し、`SubTaskChangeLogs` の進捗の変化には数えない
- ToDoリストの繰り返さない項目は開始日と期限を持てる。開始日が来たか、期限が今日か過ぎていれば「今日やること」に出す（`isTodayItem`・`todayItemsOf`）。繰り返しの項目には開始日・期限を持たせない（ガントに毎日のバーが並ぶため。画面で繰り返しにすると両方を空にして保存する）
- 項目の毎年の月日は `recurrence_day` に「月×100＋日」で入れる（10月18日 → 1018、未設定は1月1日、その月にない日は末日）。毎週の曜日・毎月の日付と同じ列を使い、変換は `recurring-period.ts` と `lib/todoList.ts`（`yearlyDayValue`・`splitYearlyDay`）で同じにする。画面で毎年を選ぶと今日の月日から始める
- 報告タブの ToDoリストのカードは、周期（毎日・平日／毎週／毎月／毎年）ごとに「終わった回の実施（昨日まで 18/20回）」と「今の回（今日 1/5）」を分けて出す。数え方は `lib/todoListReport.ts`（画面・Markdown・CSV で共通）。今日を含む回（`subtaskCheckSummaryGetByRange` の `current_key`）はチェックしても実施の回数に入れない（入れると作ったばかりのリストが1件のチェックで 1/1回＝100% になる）。率（%）は終わった回が5回以上のときだけ出す。カード上部に一覧の「今回 3/5」は出さない
- `subtaskCheckSummaryGetByRange` は、期間に重なる周期（項目を作った日から今日まで）と、そのうち `SubTaskChecks` がある周期、今日を含む周期（`current_key`。先週を選んでも今月の分のように続いていれば返す）を返す。両 DB に同じ処理がある
- 通常タスクの手順は `server/src/shared/steps.ts` の WorkSteps に保存。独立した ToDoリスト（list_mode）と分け、ガント行や依存は作らない。StepPins は利用者単位、StepAuto はサブタスク単位。自動計算でも既存の更新・履歴処理を通す
- ToDoリストの項目は、繰り返し・やることの一覧の下の1行から追加する。フォーカスで日付や繰り返しを開き、追加後も担当と繰り返しを保持する。
- 手順の追加欄も長いときは小窓の下端に留める。Enter で続けて追加した分は、直前の保存結果を使って競合を確認する。失敗時は未送信分を次の書きかけの前に残す。
