import { installWorkLogVersion } from '../shared/worklog-edit'
import type Database from 'better-sqlite3'
import { migrateChangeHistory } from '../shared/change-history'

export function createSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS DesktopDownloadCounts (
      version TEXT NOT NULL,
      download_date TEXT NOT NULL,
      download_count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (version, download_date)
    );

    CREATE TABLE IF NOT EXISTS Users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'member',
      color TEXT NOT NULL DEFAULT '#6366f1',
      is_active INTEGER NOT NULL DEFAULT 1,
      deleted_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS Sessions (
      token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES Users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS DesktopRequests (
      user_id TEXT NOT NULL,
      request_id TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      response_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (user_id, request_id),
      FOREIGN KEY (user_id) REFERENCES Users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS Categories (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      color TEXT DEFAULT '#6366f1',
      description TEXT DEFAULT '',
      sort_order INTEGER DEFAULT 0,
      is_private INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS Todos (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT DEFAULT '',
      memo TEXT DEFAULT '',
      category_id TEXT,
      assignee_id TEXT,
      created_by TEXT,
      status TEXT NOT NULL DEFAULT 'not_started',
      priority INTEGER DEFAULT 3,
      progress INTEGER DEFAULT 0,
      start_date TEXT,
      due_date TEXT,
      sort_order INTEGER DEFAULT 0,
      recurrence TEXT DEFAULT NULL,
      recurrence_copy_subtasks INTEGER DEFAULT 0,
      recurrence_skip_weekends INTEGER DEFAULT 0,
      recurrence_skip_holidays INTEGER DEFAULT 0,
      recurrence_rule TEXT DEFAULT NULL,
      list_mode INTEGER NOT NULL DEFAULT 0,
      personal_owner_id TEXT DEFAULT NULL,
      legacy_excluded INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT,
      archived_at TEXT,
      on_hold_since TEXT,
      FOREIGN KEY (category_id) REFERENCES Categories(id),
      FOREIGN KEY (assignee_id) REFERENCES Users(id),
      FOREIGN KEY (created_by) REFERENCES Users(id)
    );

    CREATE TABLE IF NOT EXISTS SubTasks (
      id TEXT PRIMARY KEY,
      todo_id TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT DEFAULT '',
      assignee_id TEXT,
      start_date TEXT,
      due_date TEXT,
      progress INTEGER DEFAULT 0,
      done INTEGER DEFAULT 0,
      completed_at TEXT,
      sort_order INTEGER DEFAULT 0,
      created_at TEXT NOT NULL,
      created_by TEXT,
      recurrence TEXT DEFAULT NULL,
      recurrence_workdays INTEGER NOT NULL DEFAULT 0,
      recurrence_day INTEGER DEFAULT NULL,
      FOREIGN KEY (todo_id) REFERENCES Todos(id),
      FOREIGN KEY (assignee_id) REFERENCES Users(id),
      FOREIGN KEY (created_by) REFERENCES Users(id)
    );

    CREATE TABLE IF NOT EXISTS TodoDependencies (
      id TEXT PRIMARY KEY,
      predecessor_todo_id TEXT NOT NULL,
      successor_todo_id TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'finish_to_start',
      lag_days INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      UNIQUE(predecessor_todo_id, successor_todo_id),
      FOREIGN KEY (predecessor_todo_id) REFERENCES Todos(id) ON DELETE CASCADE,
      FOREIGN KEY (successor_todo_id) REFERENCES Todos(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS WorkLogs (
      id TEXT PRIMARY KEY,
      todo_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      duration_seconds INTEGER NOT NULL,
      note TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      FOREIGN KEY (todo_id) REFERENCES Todos(id),
      FOREIGN KEY (user_id) REFERENCES Users(id)
    );

    CREATE TABLE IF NOT EXISTS RunningState (
      user_id TEXT PRIMARY KEY,
      todo_id TEXT NOT NULL,
      start_time TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES Users(id) ON DELETE CASCADE,
      FOREIGN KEY (todo_id) REFERENCES Todos(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS DailyPlanItems (
      id TEXT PRIMARY KEY,
      plan_date TEXT NOT NULL,
      todo_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      scheduled_start TEXT,
      estimated_minutes INTEGER,
      lane INTEGER DEFAULT 0,
      sort_order INTEGER DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (todo_id) REFERENCES Todos(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES Users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS Settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS UserSettings (
      user_id TEXT NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      PRIMARY KEY (user_id, key),
      FOREIGN KEY (user_id) REFERENCES Users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS TodoCoAssignees (
      todo_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (todo_id, user_id),
      FOREIGN KEY (todo_id) REFERENCES Todos(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES Users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS TodoChangeLogs (
      id TEXT PRIMARY KEY,
      todo_id TEXT NOT NULL,
      user_id TEXT,
      field TEXT NOT NULL,
      old_value TEXT,
      new_value TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (todo_id) REFERENCES Todos(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES Users(id) ON DELETE SET NULL
    );

    -- サブタスクの進捗率・期限の変更履歴（報告タブの期間中の変化表示に使う）
    CREATE TABLE IF NOT EXISTS SubTaskChangeLogs (
      id TEXT PRIMARY KEY,
      subtask_id TEXT NOT NULL,
      todo_id TEXT NOT NULL,
      user_id TEXT,
      field TEXT NOT NULL,
      old_value TEXT,
      new_value TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (subtask_id) REFERENCES SubTasks(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES Users(id) ON DELETE SET NULL
    );

    -- ToDoリストの繰り返しの項目をチェックした記録（周期ごとに1件。報告タブの実施状況に使う）
    CREATE TABLE IF NOT EXISTS SubTaskChecks (
      id TEXT PRIMARY KEY,
      subtask_id TEXT NOT NULL,
      todo_id TEXT NOT NULL,
      period_key TEXT NOT NULL,
      user_id TEXT,
      checked_at TEXT NOT NULL,
      UNIQUE(subtask_id, period_key),
      FOREIGN KEY (subtask_id) REFERENCES SubTasks(id) ON DELETE CASCADE,
      FOREIGN KEY (todo_id) REFERENCES Todos(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES Users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS ProgressNotes (
      id TEXT PRIMARY KEY,
      todo_id TEXT NOT NULL,
      user_id TEXT,
      body TEXT NOT NULL,
      needs_discussion INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (todo_id) REFERENCES Todos(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES Users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS ProgressNoteComments (
      id TEXT PRIMARY KEY,
      note_id TEXT NOT NULL,
      parent_comment_id TEXT,
      user_id TEXT,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (note_id) REFERENCES ProgressNotes(id) ON DELETE CASCADE,
      FOREIGN KEY (parent_comment_id) REFERENCES ProgressNoteComments(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES Users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS ProgressNoteReactions (
      id TEXT PRIMARY KEY,
      note_id TEXT NOT NULL,
      user_id TEXT,
      actor_key TEXT NOT NULL,
      emoji TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(note_id, actor_key, emoji),
      FOREIGN KEY (note_id) REFERENCES ProgressNotes(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES Users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS ProgressCommentReactions (
      id TEXT PRIMARY KEY,
      comment_id TEXT NOT NULL,
      user_id TEXT,
      actor_key TEXT NOT NULL,
      emoji TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(comment_id, actor_key, emoji),
      FOREIGN KEY (comment_id) REFERENCES ProgressNoteComments(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES Users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS Notifications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      type TEXT NOT NULL,
      actor_user_id TEXT,
      todo_id TEXT,
      progress_note_id TEXT,
      progress_comment_id TEXT,
      tweet_id TEXT,
      cause_todo_id TEXT,
      delayed_tasks TEXT,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL,
      read_at TEXT,
      FOREIGN KEY (user_id) REFERENCES Users(id) ON DELETE CASCADE,
      FOREIGN KEY (actor_user_id) REFERENCES Users(id) ON DELETE SET NULL,
      FOREIGN KEY (todo_id) REFERENCES Todos(id) ON DELETE CASCADE,
      FOREIGN KEY (progress_note_id) REFERENCES ProgressNotes(id) ON DELETE CASCADE,
      FOREIGN KEY (progress_comment_id) REFERENCES ProgressNoteComments(id) ON DELETE CASCADE,
      FOREIGN KEY (tweet_id) REFERENCES Tweets(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS TodoSubscriptions (
      user_id TEXT NOT NULL,
      todo_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (user_id, todo_id),
      FOREIGN KEY (user_id) REFERENCES Users(id) ON DELETE CASCADE,
      FOREIGN KEY (todo_id) REFERENCES Todos(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS NotificationPreferences (
      user_id TEXT NOT NULL,
      type TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      popup INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (user_id, type),
      FOREIGN KEY (user_id) REFERENCES Users(id) ON DELETE CASCADE
    );

    -- discarded: 何も書かれないまま終わり、記録に出さないもの（あとから文が届いたら 0 に戻す）
    CREATE TABLE IF NOT EXISTS Meetings (
      id TEXT PRIMARY KEY,
      started_at TEXT NOT NULL,
      ended_at TEXT,
      started_by TEXT,
      ended_by TEXT,
      discarded INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (started_by) REFERENCES Users(id) ON DELETE SET NULL,
      FOREIGN KEY (ended_by) REFERENCES Users(id) ON DELETE SET NULL
    );

    -- member_id: ユーザーの ID。'' は未割り当て、'*' は定例全体
    CREATE TABLE IF NOT EXISTS MeetingNotes (
      meeting_id TEXT NOT NULL,
      member_id TEXT NOT NULL,
      body TEXT NOT NULL,
      version INTEGER NOT NULL,
      updated_by TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (meeting_id, member_id),
      FOREIGN KEY (meeting_id) REFERENCES Meetings(id) ON DELETE CASCADE,
      FOREIGN KEY (updated_by) REFERENCES Users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS MeetingTodos (
      meeting_id TEXT NOT NULL,
      todo_id TEXT NOT NULL,
      member_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (meeting_id, todo_id),
      FOREIGN KEY (meeting_id) REFERENCES Meetings(id) ON DELETE CASCADE,
      FOREIGN KEY (todo_id) REFERENCES Todos(id) ON DELETE CASCADE
    );

    -- 進行中の定例は1つだけ
    CREATE UNIQUE INDEX IF NOT EXISTS idx_meetings_current ON Meetings(ended_at IS NULL) WHERE ended_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_meeting_todos_todo ON MeetingTodos(todo_id);
    CREATE INDEX IF NOT EXISTS idx_todos_assignee ON Todos(assignee_id);
    CREATE INDEX IF NOT EXISTS idx_todos_status ON Todos(status);
    CREATE INDEX IF NOT EXISTS idx_worklogs_user ON WorkLogs(user_id);
    CREATE INDEX IF NOT EXISTS idx_worklogs_todo ON WorkLogs(todo_id);
    CREATE INDEX IF NOT EXISTS idx_subtasks_todo ON SubTasks(todo_id);
    CREATE INDEX IF NOT EXISTS idx_plan_date_user ON DailyPlanItems(plan_date, user_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON Sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_co_assignees_user ON TodoCoAssignees(user_id);
    CREATE INDEX IF NOT EXISTS idx_todo_changes_todo_created ON TodoChangeLogs(todo_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_todo_changes_user_created ON TodoChangeLogs(user_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_subtask_changes_created ON SubTaskChangeLogs(created_at);
    CREATE INDEX IF NOT EXISTS idx_subtask_checks_checked ON SubTaskChecks(checked_at);
    CREATE INDEX IF NOT EXISTS idx_progress_notes_todo ON ProgressNotes(todo_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_progress_notes_user ON ProgressNotes(user_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_progress_comments_note ON ProgressNoteComments(note_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_progress_reactions_note ON ProgressNoteReactions(note_id, emoji);
    CREATE INDEX IF NOT EXISTS idx_comment_reactions_comment ON ProgressCommentReactions(comment_id, emoji);
    CREATE INDEX IF NOT EXISTS idx_notifications_user_created ON Notifications(user_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_notifications_user_read ON Notifications(user_id, read_at, created_at);
  `)
}

/**
 * Idempotent column additions for forward compatibility across server
 * versions. Safe to run on every boot.
 */
export function runMigrations(db: Database.Database): void {
  installWorkLogVersion(db)
  migrateChangeHistory(db)
  const userColumns = db.prepare('PRAGMA table_info(Users)').all() as { name: string }[]
  if (!userColumns.some((c) => c.name === 'deleted_at')) {
    db.prepare('ALTER TABLE Users ADD COLUMN deleted_at TEXT').run()
  }
  const todoColumns = db.prepare('PRAGMA table_info(Todos)').all() as { name: string }[]
  if (!todoColumns.some((c) => c.name === 'assignee_id')) {
    db.prepare('ALTER TABLE Todos ADD COLUMN assignee_id TEXT').run()
  }
  if (!todoColumns.some((c) => c.name === 'created_by')) {
    db.prepare('ALTER TABLE Todos ADD COLUMN created_by TEXT').run()
  }
  if (!todoColumns.some((c) => c.name === 'recurrence_source_id')) {
    db.prepare('ALTER TABLE Todos ADD COLUMN recurrence_source_id TEXT').run()
  }
  if (!todoColumns.some((c) => c.name === 'recurrence_basis')) {
    db.prepare('ALTER TABLE Todos ADD COLUMN recurrence_basis TEXT').run()
  }
  if (!todoColumns.some((c) => c.name === 'recurrence_copy_subtasks')) {
    db.prepare('ALTER TABLE Todos ADD COLUMN recurrence_copy_subtasks INTEGER DEFAULT 0').run()
  }
  if (!todoColumns.some((c) => c.name === 'recurrence_skip_weekends')) {
    db.prepare('ALTER TABLE Todos ADD COLUMN recurrence_skip_weekends INTEGER DEFAULT 0').run()
  }
  if (!todoColumns.some((c) => c.name === 'recurrence_skip_holidays')) {
    db.prepare('ALTER TABLE Todos ADD COLUMN recurrence_skip_holidays INTEGER DEFAULT 0').run()
  }
  if (!todoColumns.some((c) => c.name === 'recurrence_rule')) {
    db.prepare('ALTER TABLE Todos ADD COLUMN recurrence_rule TEXT DEFAULT NULL').run()
  }
  if (!todoColumns.some((c) => c.name === 'on_hold_since')) {
    db.prepare('ALTER TABLE Todos ADD COLUMN on_hold_since TEXT').run()
    // 最後の保留開始を履歴から復元する。アーカイブの取り消しは開始日時を変えない。
    // 履歴がない場合は推測せずNULLにし、報告画面で開始日時不明と表示する。
    db.prepare(`UPDATE Todos SET on_hold_since = (
      SELECT MAX(created_at) FROM TodoChangeLogs
      WHERE todo_id = Todos.id AND field = 'status' AND new_value = 'on_hold'
        AND old_value NOT IN ('on_hold', 'archived')
    ) WHERE status = 'on_hold' OR (status = 'archived' AND (
      SELECT old_value FROM TodoChangeLogs
      WHERE todo_id = Todos.id AND field = 'status'
      ORDER BY created_at DESC, rowid DESC LIMIT 1
    ) = 'on_hold')`).run()
  }
  if (!todoColumns.some((c) => c.name === 'list_mode')) {
    db.prepare('ALTER TABLE Todos ADD COLUMN list_mode INTEGER NOT NULL DEFAULT 0').run()
  }
  if (!todoColumns.some((c) => c.name === 'personal_owner_id')) {
    db.exec('ALTER TABLE Todos ADD COLUMN personal_owner_id TEXT DEFAULT NULL')
  }
  if (!todoColumns.some((c) => c.name === 'completed_at')) {
    db.prepare('ALTER TABLE Todos ADD COLUMN completed_at TEXT').run()
  }
  db.prepare("UPDATE Todos SET completed_at = updated_at WHERE status = 'done' AND completed_at IS NULL").run()
  db.prepare('CREATE INDEX IF NOT EXISTS idx_todos_completed ON Todos(assignee_id, status, completed_at)').run()

  const subTaskColumns = db.prepare('PRAGMA table_info(SubTasks)').all() as { name: string }[]
  if (!subTaskColumns.some((c) => c.name === 'assignee_id')) {
    db.prepare('ALTER TABLE SubTasks ADD COLUMN assignee_id TEXT').run()
  }
  if (!subTaskColumns.some((c) => c.name === 'progress')) {
    db.prepare('ALTER TABLE SubTasks ADD COLUMN progress INTEGER DEFAULT 0').run()
    db.prepare('UPDATE SubTasks SET progress = CASE WHEN done = 1 THEN 100 ELSE 0 END WHERE progress IS NULL OR progress = 0').run()
  }
  // 追加した人。既存のサブタスクは不明なので NULL のまま（進捗レポートでは親タスクの主担当として数える）
  if (!subTaskColumns.some((c) => c.name === 'created_by')) {
    db.prepare('ALTER TABLE SubTasks ADD COLUMN created_by TEXT').run()
  }
  // ToDoリストの繰り返しの項目
  if (!subTaskColumns.some((c) => c.name === 'recurrence_basis')) {
    db.prepare('ALTER TABLE SubTasks ADD COLUMN recurrence_basis TEXT').run()
  }
  if (!subTaskColumns.some((c) => c.name === 'recurrence')) {
    db.prepare('ALTER TABLE SubTasks ADD COLUMN recurrence TEXT DEFAULT NULL').run()
  }
  if (!subTaskColumns.some((c) => c.name === 'recurrence_workdays')) {
    db.prepare('ALTER TABLE SubTasks ADD COLUMN recurrence_workdays INTEGER NOT NULL DEFAULT 0').run()
  }
  // 戻る曜日（毎週: 0=日〜6=土）・日付（毎月: 1〜31）。NULL は既定（月曜・1日）
  if (!subTaskColumns.some((c) => c.name === 'recurrence_day')) {
    db.prepare('ALTER TABLE SubTasks ADD COLUMN recurrence_day INTEGER DEFAULT NULL').run()
  }
  db.prepare('CREATE INDEX IF NOT EXISTS idx_subtasks_assignee ON SubTasks(assignee_id)').run()

  const progressNoteColumns = db.prepare('PRAGMA table_info(ProgressNotes)').all() as { name: string }[]
  if (!progressNoteColumns.some((c) => c.name === 'updated_at')) {
    db.prepare("ALTER TABLE ProgressNotes ADD COLUMN updated_at TEXT NOT NULL DEFAULT ''").run()
    db.prepare("UPDATE ProgressNotes SET updated_at = created_at WHERE updated_at = ''").run()
  }
  if (!progressNoteColumns.some((c) => c.name === 'needs_discussion')) {
    db.prepare('ALTER TABLE ProgressNotes ADD COLUMN needs_discussion INTEGER NOT NULL DEFAULT 0').run()
  }

  const progressCommentColumns = db.prepare('PRAGMA table_info(ProgressNoteComments)').all() as { name: string }[]
  if (!progressCommentColumns.some((c) => c.name === 'parent_comment_id')) {
    db.prepare('ALTER TABLE ProgressNoteComments ADD COLUMN parent_comment_id TEXT').run()
  }
  db.prepare('CREATE INDEX IF NOT EXISTS idx_progress_comments_parent ON ProgressNoteComments(parent_comment_id, created_at)').run()

  // つぶやき・つぶやきへの返信の通知。消したつぶやきの通知も一緒に消える
  const notificationColumns = db.prepare('PRAGMA table_info(Notifications)').all() as { name: string }[]
  if (!notificationColumns.some((c) => c.name === 'tweet_id')) {
    db.prepare('ALTER TABLE Notifications ADD COLUMN tweet_id TEXT REFERENCES Tweets(id) ON DELETE CASCADE').run()
  }
  // 「始められます」「頼んだタスクが終わりました」の、もとになった終わったタスク
  if (!notificationColumns.some((c) => c.name === 'cause_todo_id')) {
    db.prepare('ALTER TABLE Notifications ADD COLUMN cause_todo_id TEXT').run()
  }
  // 「頼んだタスクの期限が延びました」に入っているタスクと、延びる前の期限（delay-notices.ts）
  if (!notificationColumns.some((c) => c.name === 'delayed_tasks')) {
    db.prepare('ALTER TABLE Notifications ADD COLUMN delayed_tasks TEXT').run()
  }
  const preferenceColumns = db.prepare('PRAGMA table_info(NotificationPreferences)').all() as { name: string }[]
  if (!preferenceColumns.some((c) => c.name === 'popup')) {
    db.prepare('ALTER TABLE NotificationPreferences ADD COLUMN popup INTEGER NOT NULL DEFAULT 1').run()
  }

  const categoryColumns = db.prepare('PRAGMA table_info(Categories)').all() as { name: string }[]
  if (!categoryColumns.some((c) => c.name === 'is_private')) {
    db.prepare('ALTER TABLE Categories ADD COLUMN is_private INTEGER NOT NULL DEFAULT 0').run()
  }

  if (!todoColumns.some((c) => c.name === 'legacy_excluded')) {
    db.transaction(() => {
      db.exec('ALTER TABLE Todos ADD COLUMN legacy_excluded INTEGER NOT NULL DEFAULT 0')
      db.exec(`UPDATE Todos SET legacy_excluded = 1 WHERE personal_owner_id IS NULL
        AND category_id IN (SELECT id FROM Categories WHERE is_private = 1)`)
    })()
  }

  // UNIQUE(plan_date, todo_id, user_id) を撤去（同じタスクを1日に複数回置けるようにする）。
  // SQLite は制約由来の暗黙インデックスを DROP できないのでテーブルごと作り直す。
  const dailyPlanIndexes = db.prepare('PRAGMA index_list(DailyPlanItems)').all() as { unique: number; origin: string }[]
  if (dailyPlanIndexes.some((idx) => idx.unique === 1 && idx.origin === 'u')) {
    db.pragma('foreign_keys = OFF')
    db.transaction(() => {
      db.exec(`
        CREATE TABLE DailyPlanItems_new (
          id TEXT PRIMARY KEY,
          plan_date TEXT NOT NULL,
          todo_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          scheduled_start TEXT,
          estimated_minutes INTEGER,
          lane INTEGER DEFAULT 0,
          sort_order INTEGER DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (todo_id) REFERENCES Todos(id) ON DELETE CASCADE,
          FOREIGN KEY (user_id) REFERENCES Users(id) ON DELETE CASCADE
        );
      `)
      db.exec(`
        INSERT INTO DailyPlanItems_new
          (id, plan_date, todo_id, user_id, scheduled_start, estimated_minutes, lane, sort_order, created_at, updated_at)
        SELECT id, plan_date, todo_id, user_id, scheduled_start, estimated_minutes, lane, sort_order, created_at, updated_at
        FROM DailyPlanItems
      `)
      db.exec('DROP TABLE DailyPlanItems')
      db.exec('ALTER TABLE DailyPlanItems_new RENAME TO DailyPlanItems')
      db.exec('CREATE INDEX IF NOT EXISTS idx_plan_date_user ON DailyPlanItems(plan_date, user_id)')
    })()
    db.pragma('foreign_keys = ON')
  }
}

export function insertDefaultSettings(db: Database.Database): void {
  const stmt = db.prepare('INSERT OR IGNORE INTO Settings (key, value) VALUES (?, ?)')
  stmt.run('archiveRetentionDays', '90')
  stmt.run('workLogRetentionDays', '0')
  stmt.run('notifyBeforeDays', '0')
  stmt.run('mdHeaderTpl', '# 作業ログ - {{date}}')
  stmt.run('mdTaskTpl', '## {{title}}{{category}}\n\n**合計: {{task_min}}分**')
  stmt.run('mdEntryTpl', '- {{start}} ～ {{end}} ({{min}}分){{note}}')
  stmt.run('mdFooterTpl', '**本日合計: {{total_min}}分**')
}
