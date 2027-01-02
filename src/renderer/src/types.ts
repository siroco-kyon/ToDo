export interface DesktopDownloadStat {
  version: string
  downloadCount: number
}

/** タスクの繰り返し（完了にすると次回分を作る）。server/src/shared/todo-recurrence.ts と同じ選択肢 */
export type TodoRecurrence = 'daily' | 'weekly' | 'monthly' | 'yearly'

export interface Category {
  id: string
  name: string
  color: string
  description: string
  sort_order: number
  /** 1 のとき全体の集計（概要/チーム/進捗レポート）から除外する */
  is_private: number
  created_at: string
}

export type TodoStatus = 'not_started' | 'active' | 'on_hold' | 'done' | 'archived'
/** サブタスクはアーカイブしない */
export type SubTaskStatus = Exclude<TodoStatus, 'archived'>

export type UserRole = 'admin' | 'member'

/** A user as exposed to clients. Web-only; the Electron build returns an empty user list. */
export interface UserDeletePreview {
  user: PublicUser
  taskCount: number
  personalTaskCount?: number
  subtaskCount: number
  coAssignedTaskCount: number
}

/** サーバーのバックアップの状態（サーバー版の管理者だけ） */
export interface AdminBackupInfo {
  /** 今の DB をダウンロードする URL */
  downloadUrl: string
  /** 自動バックアップの置き場所（サーバーのパス） */
  directory: string
  /** 自動バックアップを残す数。0 なら自動バックアップをしない */
  keep: number
  count: number
  latestName: string | null
  latestAt: string | null
}

/** 個人用の自動バックアップ1つ */
export interface LocalBackupFile {
  name: string
  /** daily: 1日1回の自動の分。before_restore: 戻す直前のデータ */
  kind: 'daily' | 'before_restore'
  /** 取った日時（ISO）。時刻が分からなければ日付だけ（YYYY-MM-DD） */
  takenAt: string
  bytes: number
}

/** 個人用の自動バックアップの状態 */
export interface LocalBackupInfo {
  directory: string
  /** 自動の分を残す数 */
  keep: number
  /** 新しい順 */
  files: LocalBackupFile[]
  /** 直近の自動バックアップを取れなかったとき */
  failure: { at: string; reason: string } | null
}

export interface PublicUser {
  id: string
  username: string
  display_name: string
  role: UserRole
  color: string
  is_active: number
  created_at: string
  updated_at: string
}

/** Fields accepted when an admin creates a user. Web-only. */
export interface CreateUserInput {
  username: string
  display_name: string
  password: string
  role?: UserRole
  color?: string
}

/** Fields an admin may change on an existing user. Web-only. */
export interface UpdateUserInput {
  display_name?: string
  role?: UserRole
  color?: string
  is_active?: boolean
}

export type NotificationType = 'progress_reply' | 'task_assigned' | 'progress_reaction' | 'task_due' | 'mention' | 'report_reminder' | 'tweet' | 'task_ready' | 'request_done' | 'request_delayed' | 'reminder'
/** 通知の受け取り方。off=受け取らない、list=一覧だけ、popup=デスクトップ版のポップアップも */
export type NotificationLevel = 'off' | 'list' | 'popup'

export interface UserNotification {
  id: string
  user_id: string
  type: NotificationType
  actor_user_id: string | null
  actor_name: string | null
  actor_color: string | null
  todo_id: string | null
  todo_title: string | null
  progress_note_id: string | null
  progress_comment_id: string | null
  /** つぶやき、またはつぶやきへの返信 */
  tweet_id: string | null
  title: string
  body: string
  /** 書かれた文の冒頭（メンション・返信・つぶやき）。今の投稿から読み、見られない投稿と、文のない通知では null */
  excerpt: string | null
  created_at: string
  read_at: string | null
  /** この種類をポップアップでも受け取るか */
  popup: boolean
}

export interface Todo {
  recurrence_source_id?: string | null
  recurrence_basis?: string | null
  /** この更新で次回分を作ったときだけ更新結果に付く。 */
  recurrence_created_id?: string
  /** 日程を変えたときだけ。ganttChange の undo に渡すと、後続・サブタスクまで変える前の日付に戻る */
  gantt_undo_id?: string
  stopped_timer_seconds?: number
  /** 日付を送っていない保存（完了の取り消しなど）で、依存関係に合わせて日程が動いたタスクの数。gantt_undo_id で戻せる */
  schedule_moved_count?: number
  /** この更新で終えて、次に始められるようになったタスク（チーム用では自分の担当だけ） */
  next_ready?: { title: string; from: string | null; count: number }
  id: string
  title: string
  description: string
  memo: string
  category_id: string | null
  category_name: string | null
  category_color: string | null
  assignee_id: string | null
  assignee_name: string | null
  assignee_color: string | null
  /** 作った人（チーム用だけ） */
  created_by?: string | null
  status: TodoStatus
  priority: number
  progress: number
  start_date: string | null
  due_date: string | null
  sort_order: number
  /** 繰り返し（完了にすると次回分を作る）。null は繰り返さない */
  recurrence: TodoRecurrence | null
  /** 繰り返しの細かい決まり（2週ごと・第2水曜など）。recurrence は毎週か毎月のまま。形は server/src/shared/recurrence-rule.ts */
  recurrence_rule?: string | null
  /** 1 のとき、繰り返しの次回分にサブタスクとチェックリストを未完了で複製する */
  recurrence_copy_subtasks: number
  /** 1 のとき、繰り返しの次回分が土日に当たる場合は平日にずらす */
  recurrence_skip_weekends: number
  /** 1 のとき、繰り返しの次回分が日本の祝日に当たる場合はずらす */
  recurrence_skip_holidays: number
  /** 1 のとき「ToDoリスト」。期限を持たずに続き、中の項目（サブタスク）を周期ごとにチェックし直して使う */
  list_mode: number
  is_personal?: number
  personal_owner_id?: string | null
  personal_owner_deleted?: number
  legacy_excluded?: number
  /** サブ担当（サーバー版のみ。デスクトップ版では常に未設定） */
  co_assignees?: TodoCoAssignee[]
  created_at: string
  updated_at: string
  completed_at: string | null
  archived_at: string | null
  /** 現在の保留を開始した日時。再開でクリアし、保留中の編集では保持する */
  on_hold_since: string | null
}

export interface TodoCoAssignee {
  user_id: string
  display_name: string
  color: string
}

export interface TodoDependency {
  id: string
  predecessor_todo_id: string
  successor_todo_id: string
  type: 'finish_to_start'
  lag_days: number
  created_at: string
}

export interface SubTask {
  recurrence_basis?: string | null
  id: string
  todo_id: string
  title: string
  description: string
  assignee_id: string | null
  assignee_name: string | null
  assignee_color: string | null
  start_date: string | null
  due_date: string | null
  progress: number
  done: number  // 0 or 1
  /** 完了・選んだ状態・進捗率から、読み出すときに決まる（食い違わない。server/src/shared/subtask-status.ts） */
  status: SubTaskStatus
  completed_at: string | null
  sort_order: number
  created_at: string
  /** ToDoリストの繰り返しの項目。周期が変わると未チェックに戻る（毎週は月曜、毎月は1日） */
  recurrence: 'daily' | 'weekly' | 'monthly' | 'yearly' | null
  /** 1 のとき、毎日の項目を平日だけにする（土日・祝日は前の平日の分が続く） */
  recurrence_workdays: number
  /** 戻る曜日（毎週: 0=日〜6=土）・日付（毎月: 1〜31、ない月は末日）。null は既定（月曜・1日） */
  recurrence_day: number | null
  parent_due_date_extended_to?: string | null
  gantt_undo_id?: string
}

export interface CalendarSubTask extends SubTask {
  todo_title: string
  todo_status: TodoStatus
  category_color: string | null
}

export interface CreateSubTaskInput {
  expected_list_personal?: boolean
  title: string
  description?: string
  assignee_id?: string | null
  start_date?: string | null
  due_date?: string | null
  /** 初めの状態。省略すると進捗率から決まる */
  status?: SubTaskStatus
  /** 削除を「元に戻す」で作り直すときの、前に完了した日時 */
  restore_completed_at?: string
  progress?: number
  recurrence?: 'daily' | 'weekly' | 'monthly' | 'yearly' | null
  recurrence_workdays?: number
  recurrence_day?: number | null
}

export interface UpdateSubTaskInput {
  gantt_move?: boolean
  stepDecision?: { expected: string; finish: boolean }
  expected_values?: Record<string, unknown>
  title?: string
  description?: string
  assignee_id?: string | null
  start_date?: string | null
  due_date?: string | null
  progress?: number
  recurrence?: 'daily' | 'weekly' | 'monthly' | 'yearly' | null
  recurrence_workdays?: number
  recurrence_day?: number | null
  /** 完了・進捗率と一緒に送ったときは、状態を優先する */
  status?: SubTaskStatus
  /** 「元に戻す」で完了に戻すときの、前に完了した日時 */
  restore_completed_at?: string
  done?: boolean
}

/** ToDoリストの繰り返しの項目をチェックした記録（周期ごとに1件。チェックを外すと消える） */
export interface SubTaskCheck {
  id: string
  subtask_id: string
  todo_id: string
  /** 周期の始まりの日付（毎日はその日、毎週は月曜、毎月は1日） */
  period_key: string
  user_id: string | null
  checked_at: string
}

/** ToDoリストの繰り返しの項目の、期間中の実施状況（報告タブ用） */
export interface SubTaskCheckSummary {
  subtask_id: string
  todo_id: string
  /** 期間に重なる周期の数（項目を作った日から今日までに限る） */
  periods: number
  /** そのうちチェックした周期の数 */
  checked: number
  /** 期間中にチェックした回数（「期間中に動きがあったもの」の判定用） */
  checked_in_range: number
  /** 期間に重なる周期の始まりの日付（毎日の項目なら日ごと。報告タブの日ごとのマスに使う） */
  period_keys: string[]
  /** そのうちチェックした周期 */
  checked_keys: string[]
  /**
   * 今日を含む周期の始まり（期間に重なるときだけ。重ならなければ null）。
   * この周期はまだ途中なので、報告タブでは実施の回数に入れず「今日 1/5」のように別に出す
   */
  current_key: string | null
}

export interface CreateTodoInput {
  title: string
  description?: string
  memo?: string
  category_id?: string | null
  co_assignee_ids?: string[]
  assignee_id?: string | null
  /** 省略時は 'not_started'。カンバンの列からの追加でその列のステータスを指定する */
  status?: 'not_started' | 'active' | 'on_hold' | 'done'
  priority?: number
  progress?: number
  start_date?: string | null
  due_date?: string | null
  recurrence?: TodoRecurrence | null
  recurrence_rule?: string | null
  recurrence_copy_subtasks?: number
  recurrence_skip_weekends?: number
  recurrence_skip_holidays?: number
  /** 1 で「ToDoリスト」にする。期限と繰り返し（次回分の作成）は使わない */
  list_mode?: number
  is_personal?: number
}

export interface UpdateTodoInput {
  stepDecision?: { expected: string; finish: boolean }
  gantt_schedule?: { move: boolean; expected: string }
  expected_values?: Record<string, unknown>
  /** 完了・保留で自分の計測が止まるときに、その記録へ残す停止メモ */
  stop_note?: string
  /** 「元に戻す」で完了に戻すとき、前に完了した日時 */
  restore_completed_at?: string
  /** 日程を先に控え（gantt_undo_id）で戻してから保存する。片方だけ戻ることがないように、まとめて行う */
  undo_schedule?: string
  /** 保留に戻すとき、前に保留にした日時も戻す（再確認日を失わない） */
  restore_on_hold_since?: string
  title?: string
  description?: string
  memo?: string
  category_id?: string | null
  assignee_id?: string | null
  status?: TodoStatus
  priority?: number
  progress?: number
  start_date?: string | null
  due_date?: string | null
  recurrence?: TodoRecurrence | null
  recurrence_rule?: string | null
  recurrence_copy_subtasks?: number
  recurrence_skip_weekends?: number
  recurrence_skip_holidays?: number
  /** 1 で「ToDoリスト」にする。期限と繰り返し（次回分の作成）は使わない */
  list_mode?: number
  is_personal?: number
  /** 指定された場合、サブ担当をこのユーザーID群で置き換える（サーバー版のみ有効） */
  co_assignee_ids?: string[]
}

export interface WorkLog {
  id: string
  edit_version: string | null
  user_id?: string
  /** 計測した人の名前。タスクの記録を読んだときだけ付く（サーバー版） */
  user_name?: string | null
  todo_id: string
  start_time: string
  end_time: string
  duration_seconds: number
  note: string
  created_at: string
}

export interface RunningState {
  todo_id: string
  start_time: string
}

export interface WorkLogSummaryRow {
  id: string
  edit_version: string | null
  todo_id: string
  title: string
  category_name: string | null
  category_color: string | null
  start_time: string
  end_time: string
  duration_seconds: number
  note: string
}

export interface DailyPlanItem {
  id: string
  plan_date: string
  todo_id: string
  scheduled_start: string | null
  estimated_minutes: number | null
  lane: number
  sort_order: number
  created_at: string
  updated_at: string
  title: string
  description: string
  category_id: string | null
  category_name: string | null
  category_color: string | null
  status: TodoStatus
  priority: number
  progress: number
  start_date: string | null
  due_date: string | null
}

export interface UpdateDailyPlanItemInput {
  scheduled_start?: string | null
  estimated_minutes?: number | null
  lane?: number
}

/**
 * 計画への追加オプション。
 * allowDuplicate を指定しない限り、同じ日・同じタスクの既存行を返す（従来の挙動）。
 */
export interface AddDailyPlanItemOptions {
  allowDuplicate?: boolean
  scheduled_start?: string | null
  estimated_minutes?: number | null
  lane?: number
}

export type OverviewTaskReason = 'overdue' | 'dueSoon' | 'highPriority' | 'stale' | 'dueToday' | 'nearlyDone'

export interface OverviewQuery {
  /** undefined/null: 全員、空文字: 未割り当て、その他: 主担当またはサブ担当のユーザーID */
  assigneeId?: string | null
  /** false のときプライベートカテゴリを集計から除外する */
  includePrivate?: boolean
}

export interface OverviewSummary {
  totalTasks: number
  activeTasks: number
  doneTasks: number
  completionRate: number
  completionScore: number
  avgActiveProgress: number
  overdueTasks: number
  dueSoonTasks: number
  todayMinutes: number
  weekMinutes: number
  completedSubTasksThisWeek: number
}

export interface OverviewCategoryStat {
  categoryId: string | null
  categoryName: string
  categoryColor: string | null
  totalTasks: number
  activeTasks: number
  doneTasks: number
  overdueTasks: number
  completionRate: number
  completionScore: number
  avgActiveProgress: number
}

export interface OverviewTaskItem {
  todoId: string
  title: string
  categoryName: string | null
  categoryColor: string | null
  priority: number
  progress: number
  dueDate: string | null
  updatedAt: string
  reason: OverviewTaskReason
  subTaskDone: number
  subTaskTotal: number
  assigneeId: string | null
  assigneeName: string | null
  assigneeColor: string | null
  coAssignees: TodoCoAssignee[]
}

export interface OverviewCompletedSubTaskItem {
  id: string
  todo_id: string
  title: string
  completed_at: string
  todo_title: string
  category_name: string | null
  category_color: string | null
  assignee_id: string | null
  assignee_name: string | null
  assignee_color: string | null
  parent_assignee_id: string | null
  parent_assignee_name: string | null
  parent_assignee_color: string | null
  parent_co_assignees: TodoCoAssignee[]
}

export interface OverviewData {
  summary: OverviewSummary
  categories: OverviewCategoryStat[]
  risks: OverviewTaskItem[]
  dueToday: OverviewTaskItem[]
  highPriority: OverviewTaskItem[]
  nearlyDone: OverviewTaskItem[]
  stale: OverviewTaskItem[]
  completedSubTasks: OverviewCompletedSubTaskItem[]
  activityFrom: string
  activityTo: string
  memberActivity: ProgressDigestUser[]
}

// ─── Team dashboard ───────────────────────────────────────────

/** A teammate currently running a timer — "who is doing what right now". */
export interface TeamNowItem {
  user_id: string
  display_name: string
  user_color: string
  todo_id: string | null
  todo_title: string
  category_name: string | null
  category_color: string | null
  start_time: string
  elapsed_seconds: number
}

export interface TeamDeadlineItem {
  todo_id: string
  title: string
  due_date: string
  status: TodoStatus
  priority: number
  progress: number
  category_name: string | null
  category_color: string | null
  assignee_id: string | null
  assignee_name: string | null
  assignee_color: string | null
  days_until_due: number
}

export interface TeamMemberWorkload {
  user_id: string
  display_name: string
  user_color: string
  active_tasks: number
  on_hold_tasks: number
  overdue_tasks: number
  /** 直近7日に進捗ログもメモの更新もない、始まっている担当タスクの数（サーバー版だけ。古いサーバーは送らない） */
  unreported_tasks?: number
  today_minutes: number
}

export interface TeamDashboard {
  now: TeamNowItem[]
  overdue: TeamDeadlineItem[]
  dueSoon: TeamDeadlineItem[]
  workloads: TeamMemberWorkload[]
}

// ─── Progress notes & digest ──────────────────────────────────

/** タスク・サブタスクの変更履歴（報告タブの期間中の進捗差分・期限変更の表示用。progress と due_date のみ） */
export interface TodoChangeEntry {
  operation_id: string | null
  change_reason: 'direct' | 'dependency' | 'subtask' | null
  id: string
  todo_id: string
  /** サブタスクの変更のときそのID。タスク自体の変更は null */
  subtask_id: string | null
  /** memo はタスク自体のメモの更新。期間中に更新があったかだけに使い、値（本文）は null */
  field: 'progress' | 'start_date' | 'due_date' | 'memo'
  old_value: string | null
  new_value: string | null
  created_at: string
}

/**
 * タスク詳細の「変更履歴」の1件（タスク自体の変更。新しい順）。
 * user_name はサーバー版で変えた人（デスクトップ版・記録のない古い変更は null）。説明・メモは本文を返さず、変えたことだけを出す
 */
export interface TodoHistoryEntry {
  reason_text?: string | null
  operation_id: string | null
  change_reason: 'direct' | 'dependency' | 'subtask' | null
  id: string
  field: string
  old_value: string | null
  new_value: string | null
  created_at: string
  user_name: string | null
}

/** タスクごとの最終報告日時（報告タブの鮮度判定用）。進捗ログの最新投稿とメモの最終変更 */
export interface TodoReportActivity {
  todo_id: string
  last_note_at: string | null
  last_memo_at: string | null
}

/** A timestamped, authored progress note attached to a task. On desktop the author fields are null. */
export interface ProgressNote {
  id: string
  todo_id: string
  todo_title: string
  category_name: string | null
  category_color: string | null
  user_id: string | null
  author_name: string | null
  author_color: string | null
  body: string
  created_at: string
  updated_at: string
  /** 投稿日時と全返信の作成日時の最大値（編集やいいねは含めない） */
  last_activity_at: string
  last_reply_at: string | null
  /** 1 のとき「要相談」。報告タブで担当者ごとの先頭に集める */
  responder?: string | null
  resolved_at?: string | null
  needs_discussion: number
  comment_count: number
  comments: ProgressNoteComment[]
  reactions: ProgressNoteReaction[]
}

export interface ProgressNoteComment {
  id: string
  note_id: string
  parent_comment_id: string | null
  user_id: string | null
  author_name: string | null
  author_color: string | null
  body: string
  created_at: string
  updated_at: string
  replies: ProgressNoteComment[]
  reactions: ProgressNoteReaction[]
}

export interface ProgressNoteReaction {
  emoji: string
  count: number
  reacted_by_me: boolean
  reactors: ProgressNoteReactionActor[]
}

export interface ProgressNoteReactionActor {
  user_id: string | null
  display_name: string
  color: string | null
}

export interface ProgressDigestTodo {
  id: string
  title: string
  status: TodoStatus
  progress: number
  memo: string
  category_name: string | null
  category_color: string | null
  created_at: string
}

export interface ProgressDigestCompletedTodo {
  id: string
  title: string
  status: TodoStatus
  progress: number
  memo: string
  category_name: string | null
  category_color: string | null
  completed_at: string
}

export interface ProgressDigestSubTask {
  id: string
  title: string
  todo_id: string
  todo_title: string
  done: number
  created_at: string
}

export interface ProgressDigestNote {
  id: string
  todo_id: string
  todo_title: string
  body: string
  created_at: string
}

export interface ProgressDigestTaskChange {
  id: string
  todo_id: string
  todo_title: string
  category_name: string | null
  category_color: string | null
  field: string
  old_value: string | null
  new_value: string | null
  created_at: string
}

export interface ProgressDigestComment {
  id: string
  note_id: string
  todo_id: string
  todo_title: string
  parent_comment_id: string | null
  body: string
  created_at: string
}

/** One member's activity within the requested period. Desktop returns a single bucket. */
export interface ProgressDigestUser {
  user_id: string | null
  display_name: string
  color: string
  added_todos: ProgressDigestTodo[]
  completed_todos: ProgressDigestCompletedTodo[]
  added_subtasks: ProgressDigestSubTask[]
  task_changes: ProgressDigestTaskChange[]
  notes: ProgressDigestNote[]
  comments: ProgressDigestComment[]
  work_minutes: number
  work_log_count: number
}

export interface ProgressDigest {
  from: string
  to: string
  users: ProgressDigestUser[]
}

/** Period (inclusive YYYY-MM-DD) + optional member filter for the admin report. Web-only filter. */
export interface ProgressDigestQuery {
  personalTaskScope?: 'own' | 'team'
  from: string
  to: string
  userIds?: string[]
  /** false のときプライベートカテゴリのタスク由来の集計を除外する（既定は含める） */
  includePrivate?: boolean
}

/** デスクトップ版 todo.db をサーバー版へ取り込んだ結果の件数（サーバー版のみ） */
export interface DesktopImportResult {
  categories: number
  todos: number
  subTasks: number
  dependencies: number
  workLogs: number
  planItems: number
  progressNotes: number
  progressComments: number
  progressReactions: number
  todoChanges: number
  subTaskChanges: number
  categoryConflicts: string[]
  skippedOrphans: number
  /** 取り込まずに残したもの。古いサーバーは返さない */
  notImported?: { tweets: number; reminders: number; companyDays: number }
  dryRun: boolean
}
