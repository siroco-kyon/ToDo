import { installWorkLogVersion, changeWorkLog, type WorkLogChange } from '../../server/src/shared/worklog-edit'
import { checkCategoryName } from '../../server/src/shared/category-name'
import { deleteCategoryIn, restoreCategoryIn } from '../../server/src/shared/category-delete'
import { deleteSubTaskIn, restoreSubTaskIn } from '../../server/src/shared/subtask-delete'
import { promoteSubTaskIn, undoPromoteIn } from '../../server/src/shared/subtask-promote'
import { updateCategoryIn, type UpdateCategoryInput } from '../../server/src/shared/category-update'
import { normalizeTimeKey, shiftTimeKey } from '../../server/src/shared/plan-time'
import { insertProgressNote, type ProgressPostOptions } from '../../server/src/shared/progress-create'
import { recurrenceDates, recurrenceOffDays, recurringCopyExists } from '../../server/src/shared/recurrence-copy'
import { runBatch, type BatchRequest, type BatchPreview, type BatchUndo } from '../../server/src/shared/batch'
import { resetRecurringSteps, applyStepDecision, copyUncheckedSteps, installSteps } from '../../server/src/shared/steps'
import { completesSubTask, installSubTaskStatus, saveSubTaskState, type SubTaskStatus } from '../../server/src/shared/subtask-status'
import { installTweets } from '../../server/src/shared/tweets'
import { installReminders } from '../../server/src/shared/reminders'
import { nextReady, readySuccessors, type NextReady } from '../../server/src/shared/ready-successors'
import { installCompanyDays } from '../../server/src/shared/company-days'
export interface DesktopDownloadStat {
  version: string
  downloadCount: number
}

import Database from 'better-sqlite3'
import fs from 'fs'
import path from 'path'
import HolidayJp from '@holiday-jp/holiday_jp'
import { getDataDir } from './config'
import { assertDateInputs, normalizeDateKey } from '../../server/src/shared/date-key'
import { assertExpectedValues, assertListDestination } from '../../server/src/shared/todo-update-guard'
import { checkTodoInput } from '../../server/src/shared/todo-input'
import { dueFromChildren, moveChildren, needsCascade, saveSchedule } from '../../server/src/shared/save-schedule'
import { rememberSchedule } from '../../server/src/shared/gantt-undo'
import { editedSchedule } from '../../server/src/shared/schedule-restore'
import { restoredCompletedAt, assertStillArchived, statusBeforeArchive, stopNoteOf } from '../../server/src/shared/completion'
import type { ScheduleImpact } from '../../server/src/shared/schedule-impact'
import { CHANGES_BY_RANGE_SQL, migrateChangeHistory } from '../../server/src/shared/change-history'
import { isCheckStale, isItemRecurrence, normalizeRecurrenceDay, periodStartOf, periodsOverlapping, toLocalDateKey, type ItemRecurrence } from '../../server/src/shared/recurring-period'
import { installTodoRecurrenceConstraint, isTodoRecurrence, normalizeTodoRecurrence, type TodoRecurrence } from '../../server/src/shared/todo-recurrence'
import { activeRecurrenceRule, recurrenceRuleLabel, recurrenceRuleToSave } from '../../server/src/shared/recurrence-rule'

let db: Database.Database

export function getDb(): Database.Database {
  return db
}

export function initDb(): void {
  switchDatabase(getDataDir())
}

/** Keep the old connection usable until the new DB and configuration are ready. */
export function switchDatabase(dir: string, commit?: () => void): void {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
  const dbPath = path.join(dir, 'todo.db')
  const previous = db
  const candidate = new Database(dbPath)
  try {
    db = candidate
    db.pragma('journal_mode = WAL')
    db.pragma('foreign_keys = ON')
    createTables()
    migrateDb()
    installWorkLogVersion(db)
    installTodoRecurrenceConstraint(db)
    installSubTaskStatus(db)
    installSteps(db)
    installTweets(db, { users: false })
    installReminders(db, { users: false })
    installCompanyDays(db)
    insertDefaultSettings()
    commit?.()
  } catch (error) {
    db = previous
    candidate.close()
    throw error
  }
  if (previous?.open) previous.close()
}

/** 別のフォルダにある DB を今の版の形にそろえて閉じる。使っている DB は開いたまま変えない */
export function upgradeDatabase(dir: string, finish: () => void): void {
  const previous = db
  // switchDatabase は前の接続を閉じるので、いったん外しておく
  db = undefined as unknown as Database.Database
  try {
    switchDatabase(dir, finish)
    db.close()
  } finally { db = previous }
}

function createTables(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS Categories (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      color TEXT DEFAULT '#6366f1',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS Todos (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT DEFAULT '',
      memo TEXT DEFAULT '',
      category_id TEXT,
      status TEXT NOT NULL DEFAULT 'not_started',
      priority INTEGER DEFAULT 2,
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
      is_personal INTEGER NOT NULL DEFAULT 0,
      legacy_excluded INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      archived_at TEXT,
      on_hold_since TEXT,
      FOREIGN KEY (category_id) REFERENCES Categories(id)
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
      recurrence TEXT DEFAULT NULL,
      recurrence_workdays INTEGER NOT NULL DEFAULT 0,
      recurrence_day INTEGER DEFAULT NULL,
      FOREIGN KEY (todo_id) REFERENCES Todos(id)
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
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      duration_seconds INTEGER NOT NULL,
      note TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      FOREIGN KEY (todo_id) REFERENCES Todos(id)
    );

    CREATE TABLE IF NOT EXISTS RunningState (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      todo_id TEXT NOT NULL,
      start_time TEXT NOT NULL,
      FOREIGN KEY (todo_id) REFERENCES Todos(id)
    );

    CREATE TABLE IF NOT EXISTS DailyPlanItems (
      id TEXT PRIMARY KEY,
      plan_date TEXT NOT NULL,
      todo_id TEXT NOT NULL,
      scheduled_start TEXT,
      estimated_minutes INTEGER,
      lane INTEGER DEFAULT 0,
      sort_order INTEGER DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (todo_id) REFERENCES Todos(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS Settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ProgressNotes (
      id TEXT PRIMARY KEY,
      todo_id TEXT NOT NULL,
      user_id TEXT,
      body TEXT NOT NULL,
      needs_discussion INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (todo_id) REFERENCES Todos(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS TodoChangeLogs (
      id TEXT PRIMARY KEY,
      todo_id TEXT NOT NULL,
      field TEXT NOT NULL,
      old_value TEXT,
      new_value TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (todo_id) REFERENCES Todos(id) ON DELETE CASCADE
    );

    -- サブタスクの進捗率・期限の変更履歴（報告タブの期間中の変化表示に使う）
    CREATE TABLE IF NOT EXISTS SubTaskChangeLogs (
      id TEXT PRIMARY KEY,
      subtask_id TEXT NOT NULL,
      todo_id TEXT NOT NULL,
      field TEXT NOT NULL,
      old_value TEXT,
      new_value TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (subtask_id) REFERENCES SubTasks(id) ON DELETE CASCADE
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
      FOREIGN KEY (todo_id) REFERENCES Todos(id) ON DELETE CASCADE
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
      FOREIGN KEY (parent_comment_id) REFERENCES ProgressNoteComments(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS ProgressNoteReactions (
      id TEXT PRIMARY KEY,
      note_id TEXT NOT NULL,
      user_id TEXT,
      actor_key TEXT NOT NULL,
      emoji TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(note_id, actor_key, emoji),
      FOREIGN KEY (note_id) REFERENCES ProgressNotes(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS ProgressCommentReactions (
      id TEXT PRIMARY KEY,
      comment_id TEXT NOT NULL,
      user_id TEXT,
      actor_key TEXT NOT NULL,
      emoji TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(comment_id, actor_key, emoji),
      FOREIGN KEY (comment_id) REFERENCES ProgressNoteComments(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_progress_notes_todo ON ProgressNotes(todo_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_todo_changes_todo_created ON TodoChangeLogs(todo_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_subtask_changes_created ON SubTaskChangeLogs(created_at);
    CREATE INDEX IF NOT EXISTS idx_subtask_checks_checked ON SubTaskChecks(checked_at);
    CREATE INDEX IF NOT EXISTS idx_progress_comments_note ON ProgressNoteComments(note_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_progress_reactions_note ON ProgressNoteReactions(note_id, emoji);
    CREATE INDEX IF NOT EXISTS idx_comment_reactions_comment ON ProgressCommentReactions(comment_id, emoji);
  `)
}

function migrateDb(): void {
  migrateChangeHistory(db)
  const todoColumns = db.prepare('PRAGMA table_info(Todos)').all() as { name: string }[]
  const subTaskColumns = db.prepare('PRAGMA table_info(SubTasks)').all() as { name: string }[]
  const dailyPlanColumns = db.prepare('PRAGMA table_info(DailyPlanItems)').all() as { name: string }[]
  const dependencyColumns = db.prepare('PRAGMA table_info(TodoDependencies)').all() as { name: string }[]
  const progressNoteColumns = db.prepare('PRAGMA table_info(ProgressNotes)').all() as { name: string }[]
  const progressCommentColumns = db.prepare('PRAGMA table_info(ProgressNoteComments)').all() as { name: string }[]

  // Todos.progress 追加
  if (!todoColumns.some((c) => c.name === 'progress')) {
    db.prepare('ALTER TABLE Todos ADD COLUMN progress INTEGER DEFAULT 0').run()
  }

  // 優先度3段階→5段階マイグレーション
  const priorityMigrated = db.prepare("SELECT value FROM Settings WHERE key = 'priorityMigrated'").get() as { value: string } | undefined
  if (!priorityMigrated) {
    db.prepare(`
      UPDATE Todos SET priority = CASE priority
        WHEN 1 THEN 1
        WHEN 2 THEN 3
        WHEN 3 THEN 5
        ELSE priority
      END
    `).run()
    db.prepare("INSERT OR REPLACE INTO Settings (key, value) VALUES ('priorityMigrated', '1')").run()
  }

  // Categories カラム追加
  const catColumns = db.prepare('PRAGMA table_info(Categories)').all() as { name: string }[]
  if (!catColumns.some((c) => c.name === 'description')) {
    db.prepare("ALTER TABLE Categories ADD COLUMN description TEXT DEFAULT ''").run()
  }
  if (!catColumns.some((c) => c.name === 'sort_order')) {
    db.prepare('ALTER TABLE Categories ADD COLUMN sort_order INTEGER DEFAULT 0').run()
    const cats = db.prepare('SELECT id FROM Categories ORDER BY name ASC').all() as { id: string }[]
    const updCat = db.prepare('UPDATE Categories SET sort_order = ? WHERE id = ?')
    db.transaction(() => { cats.forEach((c, i) => updCat.run(i, c.id)) })()
  }
  if (!catColumns.some((c) => c.name === 'is_private')) {
    db.prepare('ALTER TABLE Categories ADD COLUMN is_private INTEGER NOT NULL DEFAULT 0').run()
  }

  // Todos.sort_order 追加
  if (!todoColumns.some((c) => c.name === 'sort_order')) {
    db.prepare('ALTER TABLE Todos ADD COLUMN sort_order INTEGER DEFAULT 0').run()
    // created_at DESC順でsort_orderを初期化
    const todos = db.prepare('SELECT id FROM Todos ORDER BY created_at DESC').all() as { id: string }[]
    const upd = db.prepare('UPDATE Todos SET sort_order = ? WHERE id = ?')
    const initOrder = db.transaction(() => {
      todos.forEach((t, i) => upd.run(i, t.id))
    })
    initOrder()
  }

  // Todos.recurrence 追加
  if (!todoColumns.some((c) => c.name === 'start_date')) {
    db.prepare('ALTER TABLE Todos ADD COLUMN start_date TEXT').run()
  }

  if (!todoColumns.some((c) => c.name === 'recurrence')) {
    db.prepare('ALTER TABLE Todos ADD COLUMN recurrence TEXT DEFAULT NULL').run()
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
  if (!todoColumns.some((c) => c.name === 'is_personal')) {
    db.transaction(() => {
      db.exec('ALTER TABLE Todos ADD COLUMN is_personal INTEGER NOT NULL DEFAULT 0')
      db.exec(`UPDATE Todos SET is_personal = 1
        WHERE category_id IN (SELECT id FROM Categories WHERE is_private = 1)
          AND NOT EXISTS (SELECT 1 FROM TodoDependencies d WHERE d.predecessor_todo_id = Todos.id OR d.successor_todo_id = Todos.id)`)
    })()
  }
  if (!todoColumns.some((c) => c.name === 'legacy_excluded')) {
    db.transaction(() => {
      db.exec('ALTER TABLE Todos ADD COLUMN legacy_excluded INTEGER NOT NULL DEFAULT 0')
      db.exec(`UPDATE Todos SET legacy_excluded = 1 WHERE is_personal = 0
        AND category_id IN (SELECT id FROM Categories WHERE is_private = 1)`)
    })()
  }
  if (!todoColumns.some((c) => c.name === 'list_mode')) {
    db.prepare('ALTER TABLE Todos ADD COLUMN list_mode INTEGER NOT NULL DEFAULT 0').run()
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
  if (!todoColumns.some((c) => c.name === 'completed_at')) {
    db.prepare('ALTER TABLE Todos ADD COLUMN completed_at TEXT').run()
  }
  db.prepare("UPDATE Todos SET completed_at = updated_at WHERE status = 'done' AND completed_at IS NULL").run()
  db.prepare('CREATE INDEX IF NOT EXISTS idx_todos_completed ON Todos(status, completed_at)').run()

  // SubTasks.description 追加
  if (!subTaskColumns.some((c) => c.name === 'description')) {
    db.prepare("ALTER TABLE SubTasks ADD COLUMN description TEXT DEFAULT ''").run()
  }
  if (!subTaskColumns.some((c) => c.name === 'assignee_id')) {
    db.prepare('ALTER TABLE SubTasks ADD COLUMN assignee_id TEXT').run()
  }
  if (!subTaskColumns.some((c) => c.name === 'start_date')) {
    db.prepare('ALTER TABLE SubTasks ADD COLUMN start_date TEXT').run()
  }
  if (!subTaskColumns.some((c) => c.name === 'due_date')) {
    db.prepare('ALTER TABLE SubTasks ADD COLUMN due_date TEXT').run()
  }
  if (!subTaskColumns.some((c) => c.name === 'completed_at')) {
    db.prepare('ALTER TABLE SubTasks ADD COLUMN completed_at TEXT').run()
  }
  if (!subTaskColumns.some((c) => c.name === 'progress')) {
    db.prepare('ALTER TABLE SubTasks ADD COLUMN progress INTEGER DEFAULT 0').run()
    db.prepare('UPDATE SubTasks SET progress = CASE WHEN done = 1 THEN 100 ELSE 0 END WHERE progress IS NULL OR progress = 0').run()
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

  if (!dailyPlanColumns.some((c) => c.name === 'lane')) {
    db.prepare('ALTER TABLE DailyPlanItems ADD COLUMN lane INTEGER DEFAULT 0').run()
    db.prepare('UPDATE DailyPlanItems SET lane = 0 WHERE lane IS NULL').run()
  }

  // UNIQUE(plan_date, todo_id) を撤去（同じタスクを1日に複数回置けるようにする）。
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
          scheduled_start TEXT,
          estimated_minutes INTEGER,
          lane INTEGER DEFAULT 0,
          sort_order INTEGER DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (todo_id) REFERENCES Todos(id) ON DELETE CASCADE
        );
      `)
      db.exec(`
        INSERT INTO DailyPlanItems_new
          (id, plan_date, todo_id, scheduled_start, estimated_minutes, lane, sort_order, created_at, updated_at)
        SELECT id, plan_date, todo_id, scheduled_start, estimated_minutes, lane, sort_order, created_at, updated_at
        FROM DailyPlanItems
      `)
      db.exec('DROP TABLE DailyPlanItems')
      db.exec('ALTER TABLE DailyPlanItems_new RENAME TO DailyPlanItems')
    })()
    db.pragma('foreign_keys = ON')
  }

  if (!dependencyColumns.some((c) => c.name === 'lag_days')) {
    db.prepare('ALTER TABLE TodoDependencies ADD COLUMN lag_days INTEGER NOT NULL DEFAULT 0').run()
  }

  if (!todoColumns.some((c) => c.name === 'memo')) {
    db.prepare("ALTER TABLE Todos ADD COLUMN memo TEXT DEFAULT ''").run()
  }

  if (!progressNoteColumns.some((c) => c.name === 'updated_at')) {
    db.prepare("ALTER TABLE ProgressNotes ADD COLUMN updated_at TEXT NOT NULL DEFAULT ''").run()
    db.prepare("UPDATE ProgressNotes SET updated_at = created_at WHERE updated_at = ''").run()
  }
  if (!progressNoteColumns.some((c) => c.name === 'needs_discussion')) {
    db.prepare('ALTER TABLE ProgressNotes ADD COLUMN needs_discussion INTEGER NOT NULL DEFAULT 0').run()
  }

  if (!progressCommentColumns.some((c) => c.name === 'parent_comment_id')) {
    db.prepare('ALTER TABLE ProgressNoteComments ADD COLUMN parent_comment_id TEXT').run()
  }
  db.prepare('CREATE INDEX IF NOT EXISTS idx_progress_comments_parent ON ProgressNoteComments(parent_comment_id, created_at)').run()
}

function insertDefaultSettings(): void {
  const stmt = db.prepare(`INSERT OR IGNORE INTO Settings (key, value) VALUES (?, ?)`)
  stmt.run('archiveRetentionDays', '90')
  stmt.run('workLogRetentionDays', '0')
  stmt.run('notifyBeforeDays', '0')
  stmt.run('globalShortcutQuickAdd', 'CommandOrControl+Alt+N')
  stmt.run('globalShortcutExport', 'CommandOrControl+Alt+E')
  stmt.run('globalShortcutFocus', 'CommandOrControl+Alt+T')
  stmt.run('mdHeaderTpl', '# 作業ログ - {{date}}')
  stmt.run('mdTaskTpl', '## {{title}}{{category}}\n\n**合計: {{task_min}}分**')
  stmt.run('mdEntryTpl', '- {{start}} ～ {{end}} ({{min}}分){{note}}')
  stmt.run('mdFooterTpl', '**本日合計: {{total_min}}分**')
}

function getTodayKey(): string {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

function parseDateKey(dateStr: string): Date {
  const [year, month, day] = dateStr.slice(0, 10).split('-').map(Number)
  return new Date(year, month - 1, day)
}

function diffCalendarDays(dateStr: string, baseDateStr: string): number {
  const diffMs = parseDateKey(dateStr).getTime() - parseDateKey(baseDateStr).getTime()
  return Math.round(diffMs / 86400000)
}

function clampDependencyLagDays(value: number | null | undefined): number {
  if (typeof value !== 'number' || Number.isNaN(value)) return 0
  return Math.max(0, Math.min(60, Math.round(value)))
}

function clampProgress(value: number | null | undefined): number {
  if (typeof value !== 'number' || Number.isNaN(value)) return 0
  return Math.max(0, Math.min(100, Math.round(value)))
}

function normalizePlanDuration(value: number | null | undefined): number | null {
  if (value == null) return null
  return Math.max(15, Math.min(480, Math.round(value / 15) * 15))
}

function normalizePlanLane(value: number | null | undefined): number {
  if (value == null) return 0
  return Math.max(0, Math.min(2, value))
}

function clampRunningSeconds(startTime: string, windowStart: Date, now: Date): number {
  const startMs = new Date(startTime).getTime()
  const fromMs = Math.max(startMs, windowStart.getTime())
  const toMs = now.getTime()
  if (toMs <= fromMs) return 0
  return Math.floor((toMs - fromMs) / 1000)
}

function average(values: number[]): number {
  if (values.length === 0) return 0
  return Math.round(values.reduce((sum, value) => sum + value, 0) / values.length)
}

function toMinutes(seconds: number): number {
  return Math.round(seconds / 60)
}

// ─── Categories ───────────────────────────────────────────────

export function getAllCategories(): Category[] {
  return db.prepare('SELECT * FROM Categories ORDER BY sort_order ASC, name ASC').all() as Category[]
}

export function createCategory(name: string, color: string, isPrivate = false): Category {
  checkCategoryName(db, name)
  const id = crypto.randomUUID()
  const now = new Date().toISOString()
  // 新しいカテゴリはいちばん下に並べる
  db.prepare('INSERT INTO Categories (id, name, color, is_private, sort_order, created_at) VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM Categories), ?)').run(
    id,
    name,
    color,
    isPrivate ? 1 : 0,
    now
  )
  return db.prepare('SELECT * FROM Categories WHERE id = ?').get(id) as Category
}

export function deleteCategory(id: string): void {
  deleteCategoryIn(db, id)
}

export function restoreCategory(id: string): void {
  restoreCategoryIn(db, id)
}

export function reorderCategories(orderedIds: string[]): void {
  const upd = db.prepare('UPDATE Categories SET sort_order = ? WHERE id = ?')
  db.transaction(() => { orderedIds.forEach((id, i) => upd.run(i, id)) })()
}

export function updateCategory(id: string, data: UpdateCategoryInput): Category {
  updateCategoryIn(db, id, data)
  return db.prepare('SELECT * FROM Categories WHERE id = ?').get(id) as Category
}

// ─── Todos ────────────────────────────────────────────────────

export function getAllTodos(): Todo[] {
  return db
    .prepare(
      `SELECT t.*, c.name as category_name, c.color as category_color
       FROM Todos t
       LEFT JOIN Categories c ON t.category_id = c.id
       WHERE t.status != 'archived' OR t.archived_at IS NOT NULL
       ORDER BY t.created_at DESC`
    )
    .all() as Todo[]
}

function getTodoById(id: string): Todo {
  return db
    .prepare(
      `SELECT t.*, c.name as category_name, c.color as category_color
       FROM Todos t LEFT JOIN Categories c ON t.category_id = c.id WHERE t.id = ?`
    )
    .get(id) as Todo
}

// 細かい決まりは表記のまま残す（決まりを知らない版の履歴でも読めるように）
function changedRecurrence(todo: Todo): string | null {
  const rule = activeRecurrenceRule(todo)
  return rule ? recurrenceRuleLabel(rule) : todo.recurrence
}

function todoChangeSnapshot(todo: Todo): Record<string, string | null> {
  return {
    title: todo.title,
    description: todo.description,
    memo: todo.memo,
    category: todo.category_name,
    assignee: todo.assignee_name,
    status: todo.status,
    priority: String(todo.priority),
    progress: String(todo.progress),
    start_date: todo.start_date,
    due_date: todo.due_date,
    recurrence: changedRecurrence(todo),
    recurrence_copy_subtasks: todo.recurrence_copy_subtasks ? '1' : '0',
    list_mode: todo.list_mode ? '1' : '0',
    is_personal: todo.is_personal ? '1' : '0',
    co_assignees: (todo.co_assignees ?? []).map((assignee) => assignee.display_name).sort().join('、')
  }
}

function recordTodoChanges(
  before: Todo, after: Todo, createdAt: string,
  operationId: string = crypto.randomUUID(), reason: 'direct' | 'dependency' | 'subtask' = 'direct'
): void {
  const beforeValues = todoChangeSnapshot(before)
  const afterValues = todoChangeSnapshot(after)
  const insert = db.prepare(
    `INSERT INTO TodoChangeLogs (id, todo_id, field, old_value, new_value, created_at, operation_id, change_reason)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  )
  for (const field of Object.keys(afterValues)) {
    if (beforeValues[field] === afterValues[field]) continue
    insert.run(crypto.randomUUID(), after.id, field, beforeValues[field], afterValues[field], createdAt, operationId, reason)
  }
}

function applyTodoUpdate(id: string, data: UpdateTodoInput, updatedAt: string): void {
  const fields: string[] = ['updated_at = ?']
  const values: unknown[] = [updatedAt]

  if (data.title !== undefined) { fields.push('title = ?'); values.push(data.title) }
  if (data.is_personal !== undefined) { fields.push('is_personal = ?', 'legacy_excluded = 0'); values.push(data.is_personal ? 1 : 0) }
  if (data.description !== undefined) { fields.push('description = ?'); values.push(data.description) }
  if (data.memo !== undefined) { fields.push('memo = ?'); values.push(data.memo) }
  if (data.category_id !== undefined) { fields.push('category_id = ?'); values.push(data.category_id) }
  if (data.status !== undefined) {
    fields.push('status = ?')
    values.push(data.status)
    // アーカイブの日時は状態とそろえる（ないとどの一覧にも出ず、戻したのに残っていると定例で取りやめに見える）
    if (data.status === 'archived') { fields.push("archived_at = CASE WHEN status = 'archived' THEN COALESCE(archived_at, ?) ELSE ? END"); values.push(updatedAt, updatedAt) }
    else fields.push('archived_at = NULL')
    if (data.status === 'on_hold') {
      fields.push("on_hold_since = CASE WHEN status = 'on_hold' THEN on_hold_since ELSE COALESCE(on_hold_since, ?) END")
      values.push(restoredCompletedAt(data.restore_on_hold_since, updatedAt) ?? updatedAt)
    } else if (data.status !== 'archived') {
      fields.push('on_hold_since = NULL')
    }
    if (data.status === 'done') {
      fields.push('completed_at = COALESCE(completed_at, ?)')
      values.push(restoredCompletedAt(data.restore_completed_at, updatedAt) ?? updatedAt)
    } else if (data.status !== 'archived') {
      fields.push('completed_at = NULL')
    }
  }
  if (data.priority !== undefined) { fields.push('priority = ?'); values.push(data.priority) }
  if (data.progress !== undefined) {
    fields.push('progress = ?'); values.push(data.progress)
    // 進捗100%で自動完了（status を明示指定しておらず、保留中・アーカイブではない時のみ）。
    // updateTodo 側が done 遷移を検知して繰り返し次回分も生成する。
    if (data.status === undefined && data.progress >= 100 && !['on_hold', 'archived'].includes(getTodoById(id).status)) {
      fields.push('status = ?'); values.push('done')
      fields.push('completed_at = COALESCE(completed_at, ?)'); values.push(updatedAt)
    } else if (data.status === undefined && data.progress > 0 && getTodoById(id).status === 'not_started') {
      // 進めたのに「未着手」のまま残らないよう、0% より上にしたら進行中にする
      fields.push('status = ?'); values.push('active')
    }
  }
  // ToDoリストは繰り返し（次回分の作成）を持たない。SQL 側でも止める。
  // 期限は持てる（なしでもよい）。依存関係の再計算で期限のないリストに期限が入らないよう、shiftTodoToStart で開始日だけずらす
  const listModeAfter = data.list_mode !== undefined ? (data.list_mode ? 1 : 0) : undefined
  const unlessListMode = (column: string): string => listModeAfter === undefined
    ? `${column} = CASE WHEN list_mode = 1 THEN NULL ELSE ? END`
    : `${column} = ?`
  if (listModeAfter !== undefined) { fields.push('list_mode = ?'); values.push(listModeAfter) }
  if (data.start_date !== undefined) { fields.push('start_date = ?'); values.push(normalizeDateKey(data.start_date)) }
  if (data.due_date !== undefined) { fields.push('due_date = ?'); values.push(normalizeDateKey(data.due_date)) }
  if (data.recurrence !== undefined) { fields.push(unlessListMode('recurrence')); values.push(listModeAfter === 1 ? null : normalizeTodoRecurrence(data.recurrence)) }
  if (data.recurrence !== undefined || data.recurrence_rule !== undefined) {
    const current = getTodoById(id)
    const recurrence = data.recurrence !== undefined ? normalizeTodoRecurrence(data.recurrence) : current.recurrence
    fields.push(unlessListMode('recurrence_rule'))
    values.push(listModeAfter === 1 ? null : recurrenceRuleToSave(recurrence, data.recurrence_rule, current.recurrence_rule))
  }
  if (data.recurrence_copy_subtasks !== undefined) { fields.push('recurrence_copy_subtasks = ?'); values.push(data.recurrence_copy_subtasks ? 1 : 0) }
  if (data.recurrence_skip_weekends !== undefined) { fields.push('recurrence_skip_weekends = ?'); values.push(data.recurrence_skip_weekends ? 1 : 0) }
  if (data.recurrence_skip_holidays !== undefined) { fields.push('recurrence_skip_holidays = ?'); values.push(data.recurrence_skip_holidays ? 1 : 0) }

  values.push(id)
  db.prepare(`UPDATE Todos SET ${fields.join(', ')} WHERE id = ?`).run(...values)
}

function getMaxSubTaskDueDate(todoId: string): string | null {
  const row = db.prepare(
    'SELECT MAX(due_date) AS max_due_date FROM SubTasks WHERE todo_id = ? AND due_date IS NOT NULL'
  ).get(todoId) as { max_due_date: string | null }
  return normalizeDateKey(row.max_due_date)
}

function keepTodoDueDateAfterSubTasks(before: Todo, data: UpdateTodoInput, listMode: boolean): UpdateTodoInput {
  const { id, start_date: startDate } = before
  // ToDoリストは項目より前の期限も持てる。タスクに変えるときは、ここでそろえる（あとで子の名前を直しただけのときに、日程が動かないように）
  if (data.due_date === undefined && before.list_mode && !listMode) data = { ...data, due_date: before.due_date }
  if (data.due_date === undefined || listMode) return data
  const maxSubTaskDueDate = getMaxSubTaskDueDate(id)
  const requestedDueDate = normalizeDateKey(data.due_date)
  if (!maxSubTaskDueDate || (requestedDueDate && requestedDueDate >= maxSubTaskDueDate)) return data
  const start = data.start_date !== undefined ? data.start_date : startDate
  return { ...data, due_date: requestedDueDate ? maxSubTaskDueDate : dueFromChildren(maxSubTaskDueDate, start) }
}

function resolveDependencyCascade(todoId: string, updatedAt: string, editOperationId?: string, drag?: UpdateTodoInput, saved?: Todo): ScheduleImpact {
  const operationId = editOperationId ?? crypto.randomUUID()
  const start_date = normalizeDateKey(drag?.start_date)
  const due_date = normalizeDateKey(drag?.due_date)
  if (drag && (!drag.gantt_schedule || typeof drag.gantt_schedule.move !== 'boolean' || (!start_date && !due_date))) {
    throw new Error('ガントの日程が不正です')
  }
  return saveSchedule(db, todoId, getTodoById, getMaxSubTaskDueDate, (before, dates) => {
    applyTodoUpdate(before.id, dates, updatedAt)
    // 通常の編集では起点の履歴を updateTodo で記録する。
    if (editOperationId && before.id === todoId) return
    recordTodoChanges(before, getTodoById(before.id), updatedAt, operationId, drag && before.id === todoId ? 'direct' : 'dependency')
  }, operationId, updatedAt, undefined, drag?.gantt_schedule && { ...drag.gantt_schedule, start_date, due_date }, saved)
}

/** 「元に戻す」で、控えておいた日付を後続・サブタスクまでそのまま書く（連鎖は計算し直さない） */
export function restoreSchedule(impact: ScheduleImpact): void {
  const now = new Date().toISOString()
  const operationId = crypto.randomUUID()
  for (const [index, { id, after }] of impact.tasks.entries()) {
    const before = getTodoById(id)
    applyTodoUpdate(id, after, now)
    recordTodoChanges(before, getTodoById(id), now, operationId, index === 0 ? 'direct' : 'dependency')
  }
  moveChildren(db, impact, operationId, now)
}

function dependencyCreatesCycle(predecessorTodoId: string, successorTodoId: string): boolean {
  const queue = [successorTodoId]
  const visited = new Set<string>()

  while (queue.length > 0) {
    const current = queue.shift()!
    if (current === predecessorTodoId) return true
    if (visited.has(current)) continue
    visited.add(current)

    const nextRows = db
      .prepare('SELECT successor_todo_id FROM TodoDependencies WHERE predecessor_todo_id = ?')
      .all(current) as Array<{ successor_todo_id: string }>
    for (const row of nextRows) queue.push(row.successor_todo_id)
  }

  return false
}

export function createTodo(data: CreateTodoInput): Todo {
  return db.transaction(() => {
    const todo = insertTodo(checkTodoInput(data, true))
    // 完了で作ったときも、完了にしたときと同じく次回分を作る
    const nextId = todo.status === 'done' ? spawnNextRecurrence(todo) : undefined
    return nextId ? { ...todo, recurrence_created_id: nextId } : todo
  })()
}

function insertTodo(data: CreateTodoInput): Todo {
  assertDateInputs(data)
  const id = crypto.randomUUID()
  const now = new Date().toISOString()
  const status = data.status ?? 'not_started'
  const listMode = data.list_mode ? 1 : 0
  const startDate = normalizeDateKey(data.start_date)
  // ToDoリストは繰り返し（次回分の作成）を持たない。期限はなしでもよい
  const dueDate = normalizeDateKey(data.due_date)
  // 新規タスクはsort_orderを最小値-1にして先頭に表示
  const minOrder = (db.prepare('SELECT COALESCE(MIN(sort_order), 0) as m FROM Todos').get() as { m: number }).m
  db.prepare(
    `INSERT INTO Todos (recurrence_basis, id, title, description, memo, category_id, status, priority, progress, start_date, due_date, sort_order, recurrence, recurrence_rule, recurrence_copy_subtasks, recurrence_skip_weekends, recurrence_skip_holidays, list_mode, created_at, updated_at, completed_at, on_hold_since, is_personal)
     VALUES ('{}', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    data.title,
    data.description ?? '',
    data.memo ?? '',
    data.category_id ?? null,
    status,
    data.priority ?? 3,
    data.progress ?? 0,
    startDate,
    dueDate,
    minOrder - 1,
    listMode ? null : normalizeTodoRecurrence(data.recurrence),
    listMode ? null : recurrenceRuleToSave(normalizeTodoRecurrence(data.recurrence), data.recurrence_rule),
    data.recurrence_copy_subtasks ? 1 : 0,
    data.recurrence_skip_weekends ? 1 : 0,
    data.recurrence_skip_holidays ? 1 : 0,
    listMode,
    now,
    now,
    status === 'done' ? now : null,
    status === 'on_hold' ? now : null,
    data.is_personal ? 1 : 0
  )
  return db
    .prepare(
      `SELECT t.*, c.name as category_name, c.color as category_color
       FROM Todos t LEFT JOIN Categories c ON t.category_id = c.id WHERE t.id = ?`
    )
    .get(id) as Todo
}

export function reorderTodos(orderedIds: string[]): void {
  const upd = db.prepare('UPDATE Todos SET sort_order = ? WHERE id = ?')
  const run = db.transaction(() => {
    orderedIds.forEach((id, i) => upd.run(i, id))
  })
  run()
}

// ─── Recurrence ───────────────────────────────────────────────

// 作成元との対応と、休日・月末の補正前の基準も同じトランザクションで残す。
function spawnNextRecurrence(source: Todo): string | undefined {
  const recurrence = source.recurrence
  if (!isTodoRecurrence(recurrence)) return
  const calculate = recurrenceDates(source, recurrence, recurrenceOffDays(db))
  const dates = calculate(source)
  if (recurringCopyExists(db, false, source, recurrence, dates)) return

  const next = insertTodo({
    title: source.title,
    description: source.description,
    memo: source.memo,
    category_id: source.category_id,
    is_personal: source.is_personal,
    priority: source.priority,
    start_date: dates.start_date,
    due_date: dates.due_date,
    recurrence,
    recurrence_rule: activeRecurrenceRule(source) ? source.recurrence_rule : null,
    recurrence_copy_subtasks: source.recurrence_copy_subtasks,
    recurrence_skip_weekends: source.recurrence_skip_weekends,
    recurrence_skip_holidays: source.recurrence_skip_holidays
  })

  db.prepare('UPDATE Todos SET recurrence_source_id = ?, recurrence_basis = ? WHERE id = ?')
    .run(source.id, dates.recurrence_basis, next.id)
  if (source.legacy_excluded) db.prepare('UPDATE Todos SET legacy_excluded = 1 WHERE id = ?').run(next.id)

  if (source.recurrence_copy_subtasks) {
    const children = new Map<string, string>()
    const now = new Date().toISOString()
    const insert = db.prepare(
      'INSERT INTO SubTasks (recurrence_basis, id, todo_id, title, description, assignee_id, start_date, due_date, progress, done, completed_at, sort_order, created_at, recurrence, recurrence_workdays, recurrence_day) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, NULL, ?, ?, ?, ?, ?)'
    )
    for (const sub of getSubTasksByTodo(source.id)) {
      const copy = calculate(sub)
      const childId = crypto.randomUUID()
      children.set(sub.id, childId)
      insert.run(
        copy.recurrence_basis,
        childId,
        next.id,
        sub.title,
        sub.description ?? '',
        sub.assignee_id,
        copy.start_date,
        copy.due_date,
        sub.sort_order,
        now,
        sub.recurrence ?? null,
        sub.recurrence_workdays ? 1 : 0,
        sub.recurrence_day ?? null
      )
    }
    copyUncheckedSteps(db, source.id, next.id, children)
  }
  return next.id
}

export function updateTodo(id: string, data: UpdateTodoInput, subTaskOperationId?: string): Todo {
  data = checkTodoInput(data)
  assertDateInputs(data)
  const now = new Date().toISOString()
  let stoppedSeconds: number | undefined
  let scheduleUndoId: string | undefined
  let scheduleMovedCount: number | undefined
  const before = getTodoById(id)
  const createdId = db.transaction(() => {
    if (!before) throw new Error('タスクが見つかりません。再読み込みしてください')
    assertExpectedValues(before, data)
    if(data.stepDecision && (data.status==='done' || data.progress===100)) applyStepDecision(db,'local',id,null,data.stepDecision,{create:createSubTask,update:updateSubTask,remove:deleteSubTask})
    if (data.gantt_schedule !== undefined) {
      scheduleUndoId = rememberSchedule(db, 'local', resolveDependencyCascade(id, now, undefined, data))
      return
    }
    if (data.is_personal && !before.is_personal && db.prepare('SELECT 1 FROM TodoDependencies WHERE predecessor_todo_id = ? OR successor_todo_id = ?').get(id, id)) {
      throw new Error('依存関係があるため、自分だけに変更できません')
    }
    const listMode = data.list_mode !== undefined ? Boolean(data.list_mode) : Boolean(before.list_mode)
    // ToDoリストにするときは、繰り返し（次回分の作成）を外す。期限はそのまま（なしにするかは画面で選ぶ）
    const listModeData: UpdateTodoInput = data.list_mode && !before.list_mode ? { ...data, recurrence: null, recurrence_rule: null } : data
    const constrainedData = keepTodoDueDateAfterSubTasks(before, listModeData, listMode)
    applyTodoUpdate(id, constrainedData, now)
    if (constrainedData.status === 'on_hold' && getRunningState()?.todo_id === id) {
      stopTimer(stopNoteOf(data) || 'タスクを保留しました')
    }
    // ToDoリストの項目は、済みかどうかだけを持つ
    if (data.list_mode && !before.list_mode) db.prepare('UPDATE SubTasks SET work_state = NULL WHERE todo_id = ?').run(id)
    if (before.list_mode && data.list_mode !== undefined && !data.list_mode) {
      // 前の版は、繰り返しの項目のチェックを外すと 99% にしていた
      db.prepare('UPDATE SubTasks SET progress = 0 WHERE todo_id = ? AND recurrence IS NOT NULL AND done = 0 AND progress = 99').run(id)
      db.prepare('UPDATE SubTasks SET recurrence = NULL, recurrence_workdays = 0, recurrence_day = NULL WHERE todo_id = ?').run(id)
    }
    const operationId = subTaskOperationId ?? crypto.randomUUID()
    const cascade: ScheduleImpact = needsCascade(before, getTodoById(id))
      ? resolveDependencyCascade(id, now, operationId, undefined, before)
      : { tasks: [], children: [] }
    const updated = getTodoById(id)
    if (!subTaskOperationId) {
      const moved = editedSchedule(before, updated, cascade)
      scheduleUndoId = rememberSchedule(db, 'local', moved)
      // 日付を送っていないのに動いたとき（完了の取り消しなど）だけ、件数を知らせる
      // （ToDoリストをタスクに変えて、項目に合わせて延びた本人の期限は数えない）
      if (data.start_date === undefined && data.due_date === undefined) scheduleMovedCount = moved.tasks.filter((row) => row.id !== id || !before.list_mode || listMode).length
    }
    recordTodoChanges(before, updated, now, operationId, subTaskOperationId ? 'subtask' : 'direct')
    if (before.status !== 'done' && updated.status === 'done') {
      if (getRunningState()?.todo_id === id) {
        stoppedSeconds = stopTimer(stopNoteOf(data)).duration_seconds
      }
      if (updated.recurrence && !updated.list_mode && !restoredCompletedAt(data.restore_completed_at, now)) return spawnNextRecurrence(updated)
    }
    return undefined
  })()
  const result = getTodoById(id)
  if (createdId) result.recurrence_created_id = createdId
  if (stoppedSeconds !== undefined) result.stopped_timer_seconds = stoppedSeconds
  if (scheduleUndoId) result.gantt_undo_id = scheduleUndoId
  if (scheduleMovedCount) result.schedule_moved_count = scheduleMovedCount
  const next = before.status !== 'done' && result.status === 'done' ? nextReady(readySuccessors(db, id)) : undefined
  if (next) result.next_ready = next
  return result
}

function syncTodoDueDateWithSubTasks(todoId: string, operationId: string = crypto.randomUUID()): string | null {
  const maxSubTaskDueDate = getMaxSubTaskDueDate(todoId)
  if (!maxSubTaskDueDate) return null

  const todo = getTodoById(todoId)
  // ToDoリストの期限はリストそのものの期限なので、項目の期限に合わせて延ばさない
  if (todo.list_mode) return null
  const normalizedTodoDueDate = normalizeDateKey(todo.due_date)
  if (normalizedTodoDueDate && normalizedTodoDueDate >= maxSubTaskDueDate) return null
  const dueDate = normalizedTodoDueDate ? maxSubTaskDueDate : dueFromChildren(maxSubTaskDueDate, todo.start_date)

  updateTodo(todoId, { due_date: dueDate }, operationId)
  return dueDate
}

export function archiveTodo(id: string): Pick<Todo, 'stopped_timer_seconds'> {
  const result: Pick<Todo, 'stopped_timer_seconds'> = {}
  const now = new Date().toISOString()
  const before = getTodoById(id)
  if (!before) throw new Error('タスクが見つかりません。再読み込みしてください')
  db.transaction(() => {
    db.prepare(`UPDATE Todos SET status = 'archived', archived_at = ?, updated_at = ? WHERE id = ?`).run(now, now, id)
    recordTodoChanges(before, getTodoById(id), now)
    // 完了にしたときと同じく、計測を止めて作業ログに残す
    if (getRunningState()?.todo_id === id) result.stopped_timer_seconds = stopTimer().duration_seconds
  })()
  return result
}

/** 状態を渡さなければ、アーカイブする前の状態に戻す */
export function unarchiveTodo(id: string, status?: 'not_started' | 'active' | 'on_hold' | 'done'): void {
  const now = new Date().toISOString()
  const before = getTodoById(id)
  assertStillArchived(before)
  const restoreStatus = status ?? statusBeforeArchive(db, before)
  db.transaction(() => {
    db.prepare(`UPDATE Todos SET status = ?, archived_at = NULL, completed_at = CASE WHEN ? = 'done' THEN completed_at ELSE NULL END, on_hold_since = CASE WHEN ? = 'on_hold' THEN COALESCE(on_hold_since, ?) ELSE NULL END, updated_at = ? WHERE id = ?`).run(restoreStatus, restoreStatus, restoreStatus, now, now, id)
    recordTodoChanges(before, getTodoById(id), now)
  })()
}

export function deleteTodo(id: string): void {
  db.transaction(() => {
    db.prepare('DELETE FROM TodoDependencies WHERE predecessor_todo_id = ? OR successor_todo_id = ?').run(id, id)
    db.prepare('DELETE FROM WorkLogs WHERE todo_id = ?').run(id)
    db.prepare('DELETE FROM RunningState WHERE todo_id = ?').run(id)
    db.prepare('DELETE FROM SubTasks WHERE todo_id = ?').run(id)
    db.prepare('DELETE FROM Todos WHERE id = ?').run(id)
  })()
}

export function getAllTodoDependencies(): TodoDependency[] {
  return db
    .prepare('SELECT * FROM TodoDependencies ORDER BY created_at ASC')
    .all() as TodoDependency[]
}

export function createTodoDependency(predecessorTodoId: string, successorTodoId: string, lagDays = 0): TodoDependency {
  if (db.prepare('SELECT 1 FROM Todos WHERE id IN (?, ?) AND is_personal = 1').get(predecessorTodoId, successorTodoId)) {
    throw new Error('自分だけのタスクには依存関係を付けられません')
  }
  if (predecessorTodoId === successorTodoId) {
    throw new Error('同じタスク同士は依存関係にできません')
  }

  const predecessorExists = db.prepare('SELECT 1 FROM Todos WHERE id = ?').get(predecessorTodoId)
  const successorExists = db.prepare('SELECT 1 FROM Todos WHERE id = ?').get(successorTodoId)
  if (!predecessorExists || !successorExists) {
    throw new Error('依存関係の対象タスクが見つかりません')
  }

  const existing = db
    .prepare('SELECT id FROM TodoDependencies WHERE predecessor_todo_id = ? AND successor_todo_id = ?')
    .get(predecessorTodoId, successorTodoId) as { id: string } | undefined
  if (existing) {
    throw new Error('その依存関係はすでに存在します')
  }

  if (dependencyCreatesCycle(predecessorTodoId, successorTodoId)) {
    throw new Error('循環する依存関係は作成できません')
  }

  const id = crypto.randomUUID()
  const now = new Date().toISOString()
  const normalizedLagDays = clampDependencyLagDays(lagDays)

  db.transaction(() => {
    db.prepare(
      `INSERT INTO TodoDependencies (id, predecessor_todo_id, successor_todo_id, type, lag_days, created_at)
       VALUES (?, ?, ?, 'finish_to_start', ?, ?)`
    ).run(id, predecessorTodoId, successorTodoId, normalizedLagDays, now)
    resolveDependencyCascade(successorTodoId, now)
  })()

  return db.prepare('SELECT * FROM TodoDependencies WHERE id = ?').get(id) as TodoDependency
}

export function updateTodoDependency(id: string, lagDays: number): TodoDependency {
  const current = db.prepare('SELECT * FROM TodoDependencies WHERE id = ?').get(id) as TodoDependency | undefined
  if (!current) {
    throw new Error('依存関係が見つかりません')
  }

  const now = new Date().toISOString()
  const normalizedLagDays = clampDependencyLagDays(lagDays)
  db.transaction(() => {
    db.prepare('UPDATE TodoDependencies SET lag_days = ? WHERE id = ?').run(normalizedLagDays, id)
    resolveDependencyCascade(current.successor_todo_id, now)
  })()

  return db.prepare('SELECT * FROM TodoDependencies WHERE id = ?').get(id) as TodoDependency
}

export function deleteTodoDependency(id: string): void {
  const current = db.prepare('SELECT * FROM TodoDependencies WHERE id = ?').get(id) as TodoDependency | undefined
  if (!current) return

  const now = new Date().toISOString()
  db.transaction(() => {
    db.prepare('DELETE FROM TodoDependencies WHERE id = ?').run(id)
    resolveDependencyCascade(current.successor_todo_id, now)
  })()
}

// ─── SubTasks ─────────────────────────────────────────────────

export function getDailyPlanItems(planDate: string): DailyPlanItem[] {
  return db.prepare(
    `SELECT
        dpi.*,
        t.title,
        t.description,
        t.category_id,
        t.status,
        t.priority,
        t.progress,
        t.start_date,
        t.due_date,
        c.name AS category_name,
        c.color AS category_color
     FROM DailyPlanItems dpi
     JOIN Todos t ON dpi.todo_id = t.id
     LEFT JOIN Categories c ON t.category_id = c.id
     WHERE dpi.plan_date = ?
     ORDER BY
       CASE WHEN dpi.scheduled_start IS NULL OR dpi.scheduled_start = '' THEN 1 ELSE 0 END ASC,
       dpi.scheduled_start ASC,
       dpi.lane ASC,
       dpi.sort_order ASC,
       dpi.created_at ASC`
  ).all(planDate) as DailyPlanItem[]
}

export function addDailyPlanItem(planDate: string, todoId: string, options?: AddDailyPlanItemOptions): DailyPlanItem {
  if (!options?.allowDuplicate) {
    const existing = db.prepare(
      `SELECT
          dpi.*,
          t.title,
          t.description,
          t.category_id,
          t.status,
          t.priority,
          t.progress,
          t.start_date,
          t.due_date,
          c.name AS category_name,
          c.color AS category_color
       FROM DailyPlanItems dpi
       JOIN Todos t ON dpi.todo_id = t.id
       LEFT JOIN Categories c ON t.category_id = c.id
       WHERE dpi.plan_date = ? AND dpi.todo_id = ?`
    ).get(planDate, todoId) as DailyPlanItem | undefined

    if (existing) return existing
  }

  const id = crypto.randomUUID()
  const now = new Date().toISOString()
  const maxOrder = (
    db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM DailyPlanItems WHERE plan_date = ?').get(planDate) as { m: number }
  ).m

  db.prepare(
    `INSERT INTO DailyPlanItems (id, plan_date, todo_id, scheduled_start, estimated_minutes, lane, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    planDate,
    todoId,
    normalizeTimeKey(options?.scheduled_start ?? null),
    normalizePlanDuration(options?.estimated_minutes === undefined ? 60 : options.estimated_minutes),
    normalizePlanLane(options?.lane ?? 0),
    maxOrder + 1,
    now,
    now
  )

  return db.prepare(
    `SELECT
        dpi.*,
        t.title,
        t.description,
        t.category_id,
        t.status,
        t.priority,
        t.progress,
        t.start_date,
        t.due_date,
        c.name AS category_name,
        c.color AS category_color
     FROM DailyPlanItems dpi
     JOIN Todos t ON dpi.todo_id = t.id
     LEFT JOIN Categories c ON t.category_id = c.id
     WHERE dpi.id = ?`
  ).get(id) as DailyPlanItem
}

export function updateDailyPlanItem(id: string, data: UpdateDailyPlanItemInput): DailyPlanItem {
  const now = new Date().toISOString()
  const fields: string[] = ['updated_at = ?']
  const values: unknown[] = [now]

  if (data.scheduled_start !== undefined) {
    fields.push('scheduled_start = ?')
    values.push(normalizeTimeKey(data.scheduled_start))
  }
  if (data.estimated_minutes !== undefined) {
    fields.push('estimated_minutes = ?')
    values.push(normalizePlanDuration(data.estimated_minutes))
  }
  if (data.lane !== undefined) {
    fields.push('lane = ?')
    values.push(normalizePlanLane(data.lane))
  }

  values.push(id)
  if (db.prepare(`UPDATE DailyPlanItems SET ${fields.join(', ')} WHERE id = ?`).run(...values).changes === 0) {
    throw new Error('予定が見つかりません。別の画面で外した可能性があります')
  }

  return db.prepare(
    `SELECT
        dpi.*,
        t.title,
        t.description,
        t.category_id,
        t.status,
        t.priority,
        t.progress,
        t.start_date,
        t.due_date,
        c.name AS category_name,
        c.color AS category_color
     FROM DailyPlanItems dpi
     JOIN Todos t ON dpi.todo_id = t.id
     LEFT JOIN Categories c ON t.category_id = c.id
     WHERE dpi.id = ?`
  ).get(id) as DailyPlanItem
}

export function shiftDailyPlanItem(id: string, deltaMinutes: number): DailyPlanItem {
  const current = db.prepare('SELECT scheduled_start FROM DailyPlanItems WHERE id = ?').get(id) as { scheduled_start: string | null } | undefined
  const nextTime = current?.scheduled_start ? shiftTimeKey(current.scheduled_start, deltaMinutes) : null
  return updateDailyPlanItem(id, { scheduled_start: nextTime })
}

export function deleteDailyPlanItem(id: string): void {
  db.prepare('DELETE FROM DailyPlanItems WHERE id = ?').run(id)
}

export function reorderDailyPlanItems(planDate: string, orderedIds: string[]): void {
  const update = db.prepare('UPDATE DailyPlanItems SET sort_order = ?, updated_at = ? WHERE id = ? AND plan_date = ?')
  const now = new Date().toISOString()
  db.transaction(() => {
    orderedIds.forEach((id, index) => update.run(index, now, id, planDate))
  })()
}

const isHoliday = (date: Date): boolean => HolidayJp.isHoliday(date)

function normalizeItemRecurrence(value: unknown): ItemRecurrence | null {
  return isItemRecurrence(value) ? value : null
}

/** 項目の繰り返しは ToDoリストだけで使う（ふつうのタスクの項目には付けない） */
function isListTodoId(todoId: string): boolean {
  const row = db.prepare('SELECT list_mode FROM Todos WHERE id = ?').get(todoId) as { list_mode: number } | undefined
  return Boolean(row?.list_mode)
}

/**
 * ToDoリストの繰り返しの項目のうち、前の周期にチェックしたままのものを未チェックに戻す。戻した件数を返す。
 * 日付が変わったときの点検と、サブタスクの読み書きの前に呼ぶ。チェックの記録（SubTaskChecks）は残す。
 */
export function resetRecurringSubTasks(now: Date = new Date()): number {
  resetRecurringSteps(db, now)
  const rows = db.prepare(
    // 終えた（完了・アーカイブ）ToDoリストの項目はそのままにしておく
    `SELECT st.id, st.recurrence, st.recurrence_workdays, st.recurrence_day, st.completed_at
     FROM SubTasks st JOIN Todos t ON t.id = st.todo_id
     WHERE st.recurrence IS NOT NULL AND st.done = 1 AND t.list_mode = 1 AND t.status NOT IN ('done', 'archived')`
  ).all() as Array<{ id: string; recurrence: string; recurrence_workdays: number; recurrence_day: number | null; completed_at: string | null }>
  const stale = rows.filter((row) => isItemRecurrence(row.recurrence)
    && isCheckStale(row.recurrence, Boolean(row.recurrence_workdays), row.completed_at, now, isHoliday, row.recurrence_day))
  if (stale.length === 0) return 0
  const reset = db.prepare('UPDATE SubTasks SET done = 0, progress = 0, completed_at = NULL WHERE id = ?')
  db.transaction(() => { for (const row of stale) reset.run(row.id) })()
  return stale.length
}

/**
 * チェックした日が、いまの決まり（毎日・毎週など）のどの周期に入るか。
 * 記録の period_key は付けたときの決まりのものなので、数えるときは使わない（決まりを変えても記録を書き換えず、戻せば元の数に戻る）
 */
function periodOfCheck(item: { recurrence?: string | null; recurrence_workdays?: number; recurrence_day?: number | null }, checkedAt: string): string {
  return periodStartOf(item.recurrence as ItemRecurrence, Boolean(item.recurrence_workdays), toLocalDateKey(new Date(checkedAt)), isHoliday, item.recurrence_day)
}

/** 繰り返しの項目のチェックを、いまの周期の記録として残す（外したときは消す） */
function recordRecurringCheck(subTask: SubTask, checked: boolean, now: Date = new Date()): void {
  if (!normalizeItemRecurrence(subTask.recurrence)) return
  const periodKey = periodOfCheck(subTask, now.toISOString())
  const checks = db.prepare('SELECT id, period_key, checked_at FROM SubTaskChecks WHERE subtask_id = ?').all(subTask.id) as Array<{ id: string; period_key: string; checked_at: string }>
  const inPeriod = checks.filter((check) => periodOfCheck(subTask, check.checked_at) === periodKey)
  if (checked && inPeriod.length === 0) {
    // 決まりを変える前の記録が同じ period_key を使っていたら、時刻まで入れて分ける（重なると残らない。数えるのは checked_at）
    const key = checks.some((check) => check.period_key === periodKey) ? now.toISOString() : periodKey
    db.prepare(
      'INSERT OR IGNORE INTO SubTaskChecks (id, subtask_id, todo_id, period_key, user_id, checked_at) VALUES (?, ?, ?, ?, NULL, ?)'
    ).run(crypto.randomUUID(), subTask.id, subTask.todo_id, key, now.toISOString())
  } else if (!checked) {
    const remove = db.prepare('DELETE FROM SubTaskChecks WHERE id = ?')
    for (const check of inPeriod) remove.run(check.id)
  }
}

/** ToDoリストの繰り返しの項目ごとに、期間に重なる周期の数とチェックした数を返す（報告タブの実施状況） */
export function getSubTaskCheckSummaries(from: string, to: string): SubTaskCheckSummary[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) {
    throw new Error('実施状況の期間が不正です')
  }
  const items = db.prepare(
    `SELECT st.id, st.todo_id, st.recurrence, st.recurrence_workdays, st.recurrence_day, st.created_at
     FROM SubTasks st JOIN Todos t ON t.id = st.todo_id
     WHERE st.recurrence IS NOT NULL AND t.list_mode = 1`
  ).all() as Array<{ id: string; todo_id: string; recurrence: string; recurrence_workdays: number; recurrence_day: number | null; created_at: string }>
  if (items.length === 0) return []
  // 周期の始まりは期間の開始より前のこともある（毎月なら最大で約1か月前）
  const lookbackDays = items.some((item) => item.recurrence === 'yearly') ? 366 : 40
  const earliest = new Date(Number(from.slice(0, 4)), Number(from.slice(5, 7)) - 1, Number(from.slice(8, 10)) - lookbackDays)
  const checks = db.prepare(
    'SELECT subtask_id, checked_at FROM SubTaskChecks WHERE checked_at >= ?'
  ).all(earliest.toISOString()) as Array<{ subtask_id: string; checked_at: string }>
  const checksByItem = new Map<string, typeof checks>()
  for (const check of checks) {
    const list = checksByItem.get(check.subtask_id)
    if (list) list.push(check)
    else checksByItem.set(check.subtask_id, [check])
  }
  const today = toLocalDateKey(new Date())
  return items.flatMap((item) => {
    if (!isItemRecurrence(item.recurrence)) return []
    const created = toLocalDateKey(new Date(item.created_at))
    const start = created > from ? created : from
    const end = today < to ? today : to
    const periods = new Set(start <= end ? periodsOverlapping(item.recurrence, Boolean(item.recurrence_workdays), start, end, isHoliday, item.recurrence_day) : [])
    const itemChecks = checksByItem.get(item.id) ?? []
    const checkedKeys = [...new Set(itemChecks.map((check) => periodOfCheck(item, check.checked_at)))].filter((key) => periods.has(key)).sort()
    const currentKey = periodStartOf(item.recurrence, Boolean(item.recurrence_workdays), today, isHoliday, item.recurrence_day)
    return [{
      subtask_id: item.id,
      todo_id: item.todo_id,
      periods: periods.size,
      checked: checkedKeys.length,
      checked_in_range: itemChecks.filter((check) => {
        const day = toLocalDateKey(new Date(check.checked_at))
        return from <= day && day <= to
      }).length,
      period_keys: [...periods].sort(),
      checked_keys: checkedKeys,
      current_key: periods.has(currentKey) ? currentKey : null
    }]
  })
}

export function getSubTasksByTodo(todoId: string): SubTask[] {
  resetRecurringSubTasks()
  return db.prepare('SELECT st.*, NULL AS assignee_name, NULL AS assignee_color FROM SubTasks st WHERE st.todo_id = ? ORDER BY st.sort_order ASC, st.created_at ASC').all(todoId) as SubTask[]
}

export function getAllSubTasks(): SubTask[] {
  resetRecurringSubTasks()
  return db.prepare('SELECT st.*, NULL AS assignee_name, NULL AS assignee_color FROM SubTasks st ORDER BY st.todo_id ASC, st.sort_order ASC, st.created_at ASC').all() as SubTask[]
}

export function getSubTasksForCalendar(): CalendarSubTask[] {
  resetRecurringSubTasks()
  return db.prepare(
    `SELECT st.*, NULL AS assignee_name, NULL AS assignee_color, t.title AS todo_title, t.status AS todo_status, c.color AS category_color
     FROM SubTasks st
     JOIN Todos t ON st.todo_id = t.id
     LEFT JOIN Categories c ON t.category_id = c.id
     WHERE st.due_date IS NOT NULL AND t.status != 'archived'
     ORDER BY st.due_date ASC, st.sort_order ASC, st.created_at ASC`
  ).all() as CalendarSubTask[]
}

export function reorderSubTasks(todoId: string, orderedIds: string[]): void {
  const currentIds = (db.prepare(
    'SELECT id FROM SubTasks WHERE todo_id = ? ORDER BY sort_order ASC, created_at ASC'
  ).all(todoId) as Array<{ id: string }>).map((row) => row.id)
  const uniqueIds = new Set(orderedIds)

  if (
    orderedIds.length !== currentIds.length
    || uniqueIds.size !== orderedIds.length
    || currentIds.some((id) => !uniqueIds.has(id))
  ) {
    throw new Error('サブタスクの並び順が最新ではありません。再読み込みしてからやり直してください')
  }

  const update = db.prepare('UPDATE SubTasks SET sort_order = ? WHERE id = ? AND todo_id = ?')
  db.transaction(() => {
    orderedIds.forEach((id, index) => update.run(index, id, todoId))
  })()
}

export function createSubTask(todoId: string, data: CreateSubTaskInput): SubTask {
  assertDateInputs(data)
  if (!getTodoById(todoId)) throw new Error('タスクが見つかりません。再読み込みしてください')
  return db.transaction(() => {
    if (data.expected_list_personal !== undefined) assertListDestination(getTodoById(todoId), data.expected_list_personal)
    const id = crypto.randomUUID()
    const now = new Date().toISOString()
    const maxOrder = (db.prepare('SELECT COALESCE(MAX(sort_order), -1) as m FROM SubTasks WHERE todo_id = ?').get(todoId) as { m: number }).m
    const startDate = normalizeDateKey(data.start_date)
    const dueDate = normalizeDateKey(data.due_date)
    const progress = clampProgress(data.progress)
    const done = progress >= 100 ? 1 : 0
    const completedAt = restoredCompletedAt(data.restore_completed_at, now) ?? now
    const recurrence = isListTodoId(todoId) ? normalizeItemRecurrence(data.recurrence) : null
    db.prepare(
      'INSERT INTO SubTasks (id, todo_id, title, description, assignee_id, start_date, due_date, progress, done, completed_at, sort_order, created_at, recurrence, recurrence_workdays, recurrence_day) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(id, todoId, data.title, data.description ?? '', data.assignee_id ?? null, startDate, dueDate, progress, done, done ? completedAt : null, maxOrder + 1, now, recurrence, recurrence && data.recurrence_workdays ? 1 : 0, normalizeRecurrenceDay(recurrence, data.recurrence_day))
    if (data.status !== undefined) saveSubTaskState(db, { id, todo_id: todoId, progress, done, completed_at: done ? completedAt : null }, { status: data.status, restore_completed_at: data.restore_completed_at })
    const created = db.prepare('SELECT st.*, NULL AS assignee_name, NULL AS assignee_color FROM SubTasks st WHERE st.id = ?').get(id) as SubTask
    if (created.done) recordRecurringCheck(created, true)
    const extendedTo = syncTodoDueDateWithSubTasks(todoId)
    return { ...created, parent_due_date_extended_to: extendedTo }
  })()
}

export function updateSubTask(id: string, data: UpdateSubTaskInput): SubTask {
  assertDateInputs(data)
  return db.transaction(() => {
    // 前の周期のチェックが残ったまま操作しないよう、先に戻しておく
    resetRecurringSubTasks()
    const current = db.prepare('SELECT * FROM SubTasks WHERE id = ?').get(id) as SubTask | undefined
    if (!current) throw new Error('サブタスクが見つかりません。再読み込みしてください')
    assertExpectedValues(current, data, 'subtask')
    if(data.stepDecision && completesSubTask(data)) applyStepDecision(db,'local',current.todo_id,id,data.stepDecision,{create:createSubTask,update:updateSubTask,remove:deleteSubTask})

    if (data.title !== undefined) {
      db.prepare('UPDATE SubTasks SET title = ? WHERE id = ?').run(data.title, id)
    }
    if (data.description !== undefined) {
      db.prepare('UPDATE SubTasks SET description = ? WHERE id = ?').run(data.description, id)
    }
    if (data.assignee_id !== undefined) {
      db.prepare('UPDATE SubTasks SET assignee_id = ? WHERE id = ?').run(data.assignee_id, id)
    }
    if (data.start_date !== undefined) {
      db.prepare('UPDATE SubTasks SET start_date = ? WHERE id = ?').run(normalizeDateKey(data.start_date), id)
    }
    if (data.due_date !== undefined) {
      db.prepare('UPDATE SubTasks SET due_date = ? WHERE id = ?').run(normalizeDateKey(data.due_date), id)
    }
    if (data.recurrence !== undefined) {
      db.prepare('UPDATE SubTasks SET recurrence = ? WHERE id = ?').run(isListTodoId(current.todo_id) ? normalizeItemRecurrence(data.recurrence) : null, id)
    }
    if (data.recurrence_workdays !== undefined) {
      db.prepare('UPDATE SubTasks SET recurrence_workdays = ? WHERE id = ?').run(data.recurrence_workdays ? 1 : 0, id)
    }
    // 戻る曜日・日付は、変更後の周期に合わせて整える（周期だけ変えたときは既定に戻す）
    if (data.recurrence !== undefined || data.recurrence_day !== undefined) {
      const recurrenceAfter = normalizeItemRecurrence((db.prepare('SELECT recurrence FROM SubTasks WHERE id = ?').get(id) as { recurrence: string | null }).recurrence)
      const requestedDay = data.recurrence_day !== undefined
        ? data.recurrence_day
        : recurrenceAfter === (current.recurrence ?? null) ? current.recurrence_day : null
      db.prepare('UPDATE SubTasks SET recurrence_day = ? WHERE id = ?').run(normalizeRecurrenceDay(recurrenceAfter, requestedDay), id)
    }
    saveSubTaskState(db, current, data)
    const updated = db.prepare('SELECT st.*, NULL AS assignee_name, NULL AS assignee_color FROM SubTasks st WHERE st.id = ?').get(id) as SubTask
    if (Boolean(current.done) !== Boolean(updated.done)) recordRecurringCheck(updated, Boolean(updated.done))
    // 済みの項目を繰り返しにしたら、画面では済みのままなので、チェックした日の記録も残す
    else if (updated.done && !current.recurrence && isItemRecurrence(updated.recurrence) && updated.completed_at
      && !isCheckStale(updated.recurrence, Boolean(updated.recurrence_workdays), updated.completed_at, new Date(), isHoliday, updated.recurrence_day)) {
      recordRecurringCheck(updated, true, new Date(updated.completed_at))
    }
    const operationId = crypto.randomUUID()
    recordSubTaskChanges(current, updated, operationId)
    const extendedTo = syncTodoDueDateWithSubTasks(updated.todo_id, operationId)
    return { ...updated, parent_due_date_extended_to: extendedTo }
  })()
}

/**
 * 進捗率・期限が変わったときだけ SubTaskChangeLogs に残す（報告タブの期間中の変化表示用）。
 * 繰り返しの項目のチェックは SubTaskChecks に残すので、進捗の変化としては数えない（毎回 0%→100% と出てしまうため）
 */
function recordSubTaskChanges(before: { progress: number; due_date: string | null }, after: SubTask, operationId: string): void {
  const now = new Date().toISOString()
  const insert = db.prepare(
    'INSERT INTO SubTaskChangeLogs (id, subtask_id, todo_id, field, old_value, new_value, created_at, operation_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  )
  if (before.progress !== after.progress && !after.recurrence) {
    insert.run(crypto.randomUUID(), after.id, after.todo_id, 'progress', String(before.progress), String(after.progress), now, operationId)
  }
  if ((before.due_date ?? null) !== (after.due_date ?? null)) {
    insert.run(crypto.randomUUID(), after.id, after.todo_id, 'due_date', before.due_date, after.due_date, now, operationId)
  }
}

export function deleteSubTask(id: string): void {
  deleteSubTaskIn(db, id)
}

/** 消したサブタスクを、実施の記録・変更履歴ごと同じ行に戻す。控えがなければ null */
export function restoreSubTask(id: string): SubTask | null {
  return db.transaction(() => {
    if (!restoreSubTaskIn(db, id)) return null
    const restored = db.prepare('SELECT st.*, NULL AS assignee_name, NULL AS assignee_color FROM SubTasks st WHERE st.id = ?').get(id) as SubTask
    const extendedTo = syncTodoDueDateWithSubTasks(restored.todo_id)
    return { ...restored, parent_due_date_extended_to: extendedTo }
  })()
}

/** サブタスクを1つのタスクに変える。もう変わっていれば、そのタスクを返す */
export function promoteSubTask(id: string): Todo {
  promoteSubTaskIn(db, id, null)
  return getTodoById(id)
}

/** 1つのタスクに変えたのを取り消す */
export function undoPromoteSubTask(id: string): SubTask {
  return undoPromoteIn(db, id, () => restoreSubTask(id))
}

// ─── Timer ────────────────────────────────────────────────────

export function startTimer(todoId: string): RunningState {
  return db.transaction(() => {
    // 切替先を先に検証し、旧タイマーの停止だけが確定する部分更新を防ぐ。
    const target = db.prepare('SELECT id, status FROM Todos WHERE id = ?').get(todoId) as { id: string; status: string } | undefined
    if (!target) throw new Error('開始するタスクが見つかりません')
    if (target.status === 'on_hold') throw new Error('保留中のタスクは、進行中に戻してから計測を開始してください')

    // 実行中のタイマーがあれば自動停止（WorkLog 記録）してから開始する。
    // 同じタスクを再度開始した場合は計測中のものを維持する（リセットしない）。
    const existing = db.prepare('SELECT * FROM RunningState WHERE id = 1').get() as RunningState | undefined
    if (existing) {
      if (existing.todo_id === todoId) return { todo_id: existing.todo_id, start_time: existing.start_time }
      stopTimer()
    }
    const now = new Date().toISOString()
    db.prepare('INSERT INTO RunningState (id, todo_id, start_time) VALUES (1, ?, ?)').run(todoId, now)
    return { todo_id: todoId, start_time: now }
  })()
}

export function stopTimer(note?: string, until = new Date()): WorkLog {
  return db.transaction(() => {
    const running = db.prepare('SELECT * FROM RunningState WHERE id = 1').get() as RunningState | undefined
    if (!running) {
      throw new Error('実行中のタイマーがありません')
    }
    const endTime = until.toISOString()
    const startMs = new Date(running.start_time).getTime()
    const endMs = new Date(endTime).getTime()
    const durationSeconds = Math.floor((endMs - startMs) / 1000)

    const id = crypto.randomUUID()
    const now = new Date().toISOString()
    db.prepare(
      `INSERT INTO WorkLogs (id, todo_id, start_time, end_time, duration_seconds, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(id, running.todo_id, running.start_time, endTime, durationSeconds, note ?? '', now)

    db.prepare('DELETE FROM RunningState WHERE id = 1').run()

    return db.prepare('SELECT * FROM WorkLogs WHERE id = ?').get(id) as WorkLog
  })()
}

export function getRunningState(): RunningState | undefined {
  return db.prepare('SELECT * FROM RunningState WHERE id = 1').get() as RunningState | undefined
}

// ─── WorkLogs ─────────────────────────────────────────────────

export function editWorkLog(change: WorkLogChange): { token: string | null } {
  return changeWorkLog(db, null, change)
}

export function getWorkLogsByTodo(todoId: string): WorkLog[] {
  return db
    .prepare('SELECT * FROM WorkLogs WHERE todo_id = ? ORDER BY start_time DESC')
    .all(todoId) as WorkLog[]
}

export function getTodayWorkLogs(): TodayWorkLog[] {
  const todayStart = new Date()
  todayStart.setHours(0, 0, 0, 0)
  const todayEnd = new Date()
  todayEnd.setHours(23, 59, 59, 999)

  return db
    .prepare(
      `SELECT wl.*, t.title, c.name as category
       FROM WorkLogs wl
       JOIN Todos t ON wl.todo_id = t.id
       LEFT JOIN Categories c ON t.category_id = c.id
       WHERE wl.start_time >= ? AND wl.start_time <= ?
       ORDER BY t.id, wl.start_time`
    )
    .all(todayStart.toISOString(), todayEnd.toISOString()) as TodayWorkLog[]
}

export function getAllWorkLogRows(): WorkLogSummaryRow[] {
  return db
    .prepare(
      `SELECT wl.id, wl.todo_id, t.title,
              c.name as category_name, c.color as category_color,
              wl.start_time, wl.end_time, wl.duration_seconds, wl.note, wl.edit_version
       FROM WorkLogs wl
       JOIN Todos t ON wl.todo_id = t.id
       LEFT JOIN Categories c ON t.category_id = c.id
       ORDER BY wl.start_time ASC`
    )
    .all() as WorkLogSummaryRow[]
}

export function getWorkLogsByDate(dateStr: string): WorkLogSummaryRow[] {
  return db
    .prepare(
      `SELECT wl.id, wl.todo_id, t.title,
              c.name as category_name, c.color as category_color,
              wl.start_time, wl.end_time, wl.duration_seconds, wl.note, wl.edit_version
       FROM WorkLogs wl
       JOIN Todos t ON wl.todo_id = t.id
       LEFT JOIN Categories c ON t.category_id = c.id
       WHERE date(wl.start_time, 'localtime') = ?
       ORDER BY wl.start_time ASC`
    )
    .all(dateStr) as WorkLogSummaryRow[]
}

export function getWorkLogsSummary(days: number): WorkLogSummaryRow[] {
  const from = new Date()
  from.setDate(from.getDate() - (days - 1))
  from.setHours(0, 0, 0, 0)

  return db
    .prepare(
      `SELECT wl.id, wl.todo_id, t.title,
              c.name as category_name, c.color as category_color,
              wl.start_time, wl.end_time, wl.duration_seconds, wl.note, wl.edit_version
       FROM WorkLogs wl
       JOIN Todos t ON wl.todo_id = t.id
       LEFT JOIN Categories c ON t.category_id = c.id
       WHERE wl.start_time >= ?
       ORDER BY wl.start_time DESC`
    )
    .all(from.toISOString()) as WorkLogSummaryRow[]
}

interface OverviewSubTaskRollup {
  total: number
  done: number
}

function getCurrentWeekStart(): Date {
  const start = new Date()
  const day = start.getDay()
  const diff = day === 0 ? -6 : 1 - day
  start.setDate(start.getDate() + diff)
  start.setHours(0, 0, 0, 0)
  return start
}

function buildOverviewTask(
  todo: Todo,
  reason: OverviewTaskReason,
  subTaskRollups: Map<string, OverviewSubTaskRollup>
): OverviewTaskItem {
  const subTask = subTaskRollups.get(todo.id) ?? { total: 0, done: 0 }
  return {
    todoId: todo.id,
    title: todo.title,
    categoryName: todo.category_name,
    categoryColor: todo.category_color,
    priority: todo.priority,
    progress: todo.status === 'done' ? 100 : todo.progress,
    dueDate: todo.due_date,
    updatedAt: todo.updated_at,
    reason,
    subTaskDone: subTask.done,
    subTaskTotal: subTask.total,
    assigneeId: todo.assignee_id,
    assigneeName: todo.assignee_name,
    assigneeColor: todo.assignee_color,
    coAssignees: todo.co_assignees ?? []
  }
}

function formatOverviewLocalDate(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function sumDesktopOverviewWorkSeconds(windowStart: Date, includePrivate: boolean): number {
  const rows = db.prepare(`
    SELECT wl.duration_seconds, COALESCE(c.is_private, 0) AS is_private
    FROM WorkLogs wl
    JOIN Todos t ON wl.todo_id = t.id
    LEFT JOIN Categories c ON t.category_id = c.id
    WHERE wl.start_time >= ? AND t.is_personal = 0 AND t.legacy_excluded = 0
  `).all(windowStart.toISOString()) as Array<{ duration_seconds: number; is_private: number }>
  return rows.reduce((sum, row) => !includePrivate && row.is_private === 1 ? sum : sum + row.duration_seconds, 0)
}

export function getOverviewData(query: OverviewQuery = {}): OverviewData {
  const categories = getAllCategories()
  const includePrivate = query.includePrivate !== false
  const privateCategoryIds = new Set(categories.filter((category) => category.is_private === 1).map((category) => category.id))
  // Electron版は単一ユーザーなので「未割り当て」は全タスク、任意のWebユーザーIDは0件になる。
  const todos = getAllTodos().filter((todo) =>
    todo.status !== 'archived' && !todo.is_personal && !todo.legacy_excluded
    && (includePrivate || todo.category_id == null || !privateCategoryIds.has(todo.category_id))
    && (query.assigneeId == null || query.assigneeId === '')
  )
  const todayKey = getTodayKey()
  const currentWeekStart = getCurrentWeekStart()
  const activeTodos = todos.filter((todo) => todo.status !== 'done')
  const doneTodos = todos.filter((todo) => todo.status === 'done')

  const subTaskRows = db.prepare(`
    SELECT
      todo_id,
      COUNT(*) AS total,
      COALESCE(SUM(CASE WHEN done = 1 THEN 1 ELSE 0 END), 0) AS done
    FROM SubTasks
    GROUP BY todo_id
  `).all() as { todo_id: string; total: number; done: number }[]

  const subTaskRollups = new Map<string, OverviewSubTaskRollup>()
  subTaskRows.forEach((row) => {
    subTaskRollups.set(row.todo_id, { total: row.total, done: row.done })
  })

  const overdueTodos = activeTodos.filter((todo) => todo.due_date && diffCalendarDays(todo.due_date, todayKey) < 0)
  const dueSoonTodos = activeTodos.filter((todo) => {
    if (!todo.due_date) return false
    const diffDays = diffCalendarDays(todo.due_date, todayKey)
    return diffDays >= 0 && diffDays <= 3
  })

  const dueToday = activeTodos
    .filter((todo) => todo.due_date === todayKey)
    .sort((a, b) => b.priority - a.priority || a.title.localeCompare(b.title, 'ja'))
    .slice(0, 6)
    .map((todo) => buildOverviewTask(todo, 'dueToday', subTaskRollups))

  const highPriority = activeTodos
    .filter((todo) => todo.priority >= 4 && todo.progress < 100)
    .sort((a, b) => {
      if (b.priority !== a.priority) return b.priority - a.priority
      if (a.due_date && b.due_date) return a.due_date.localeCompare(b.due_date)
      if (a.due_date) return -1
      if (b.due_date) return 1
      return a.progress - b.progress
    })
    .slice(0, 6)
    .map((todo) => buildOverviewTask(todo, 'highPriority', subTaskRollups))

  const nearlyDone = activeTodos
    .filter((todo) => todo.progress >= 75 && todo.progress < 100)
    .sort((a, b) => b.progress - a.progress || b.priority - a.priority)
    .slice(0, 6)
    .map((todo) => buildOverviewTask(todo, 'nearlyDone', subTaskRollups))

  const staleThresholdMs = 7 * 86400000
  const stale = activeTodos
    .filter((todo) => Date.now() - new Date(todo.updated_at).getTime() >= staleThresholdMs)
    .sort((a, b) => a.updated_at.localeCompare(b.updated_at))
    .slice(0, 6)
    .map((todo) => buildOverviewTask(todo, 'stale', subTaskRollups))

  const riskCandidates = [
    ...overdueTodos
      .sort((a, b) => (a.due_date ?? '').localeCompare(b.due_date ?? '') || b.priority - a.priority)
      .map((todo) => buildOverviewTask(todo, 'overdue', subTaskRollups)),
    ...dueSoonTodos
      .sort((a, b) => (a.due_date ?? '').localeCompare(b.due_date ?? '') || b.priority - a.priority)
      .map((todo) => buildOverviewTask(todo, 'dueSoon', subTaskRollups)),
    ...activeTodos
      .filter((todo) => todo.priority >= 4 && todo.progress <= 40)
      .sort((a, b) => b.priority - a.priority || a.progress - b.progress)
      .map((todo) => buildOverviewTask(todo, 'highPriority', subTaskRollups)),
    ...activeTodos
      .filter((todo) => Date.now() - new Date(todo.updated_at).getTime() >= staleThresholdMs)
      .sort((a, b) => a.updated_at.localeCompare(b.updated_at))
      .map((todo) => buildOverviewTask(todo, 'stale', subTaskRollups))
  ]

  const riskMap = new Map<string, OverviewTaskItem>()
  riskCandidates.forEach((item) => {
    if (!riskMap.has(item.todoId)) {
      riskMap.set(item.todoId, item)
    }
  })
  const risks = [...riskMap.values()].slice(0, 8)

  const categoryBuckets = new Map<string, OverviewCategoryStat>()
  categories.forEach((category) => {
    categoryBuckets.set(category.id, {
      categoryId: category.id,
      categoryName: category.name,
      categoryColor: category.color,
      totalTasks: 0,
      activeTasks: 0,
      doneTasks: 0,
      overdueTasks: 0,
      completionRate: 0,
      completionScore: 0,
      avgActiveProgress: 0
    })
  })

  todos.forEach((todo) => {
    const bucketKey = todo.category_id ?? '__uncategorized__'
    if (!categoryBuckets.has(bucketKey)) {
      categoryBuckets.set(bucketKey, {
        categoryId: null,
        categoryName: '未分類',
        categoryColor: '#64748b',
        totalTasks: 0,
        activeTasks: 0,
        doneTasks: 0,
        overdueTasks: 0,
        completionRate: 0,
        completionScore: 0,
        avgActiveProgress: 0
      })
    }

    const bucket = categoryBuckets.get(bucketKey)!
    bucket.totalTasks += 1
    if (todo.status === 'done') bucket.doneTasks += 1
    else bucket.activeTasks += 1
    if (todo.status !== 'done' && todo.due_date && diffCalendarDays(todo.due_date, todayKey) < 0) {
      bucket.overdueTasks += 1
    }
    bucket.completionScore += todo.status === 'done' ? 100 : todo.progress
    if (todo.status !== 'done') {
      bucket.avgActiveProgress += todo.progress
    }
  })

  const overviewCategories = [...categoryBuckets.values()]
    .filter((bucket) => bucket.totalTasks > 0)
    .map((bucket) => ({
      ...bucket,
      completionRate: Math.round((bucket.doneTasks / bucket.totalTasks) * 100),
      completionScore: Math.round(bucket.completionScore / bucket.totalTasks),
      avgActiveProgress: bucket.activeTasks > 0
        ? Math.round(bucket.avgActiveProgress / bucket.activeTasks)
        : 100
    }))
    .sort((a, b) => b.overdueTasks - a.overdueTasks || a.completionScore - b.completionScore || b.totalTasks - a.totalTasks)

  const todayStart = new Date()
  todayStart.setHours(0, 0, 0, 0)
  const weekStart = new Date()
  weekStart.setDate(weekStart.getDate() - 6)
  weekStart.setHours(0, 0, 0, 0)

  const running = getRunningState()
  const now = new Date()
  const runningTodo = running ? todos.find((todo) => todo.id === running.todo_id) : null
  const runningToday = running && runningTodo ? clampRunningSeconds(running.start_time, todayStart, now) : 0
  const runningWeek = running && runningTodo ? clampRunningSeconds(running.start_time, weekStart, now) : 0
  const eligibleTodoIds = new Set(todos.map((todo) => todo.id))
  const todoById = new Map(todos.map((todo) => [todo.id, todo] as const))
  const completedSubTasks = (db.prepare(
    `SELECT
        st.id,
        st.todo_id,
        st.title,
        st.completed_at,
        NULL AS assignee_id,
        NULL AS assignee_name,
        NULL AS assignee_color,
        t.title AS todo_title,
        c.name AS category_name,
        c.color AS category_color
     FROM SubTasks st
     JOIN Todos t ON st.todo_id = t.id
     LEFT JOIN Categories c ON t.category_id = c.id
     WHERE st.done = 1
       AND st.completed_at IS NOT NULL
       AND st.completed_at >= ?
       AND t.status != 'archived'
     ORDER BY st.completed_at DESC`
  ).all(currentWeekStart.toISOString()) as Array<Omit<OverviewCompletedSubTaskItem,
    'parent_assignee_id' | 'parent_assignee_name' | 'parent_assignee_color' | 'parent_co_assignees'>>)
    .filter((item) => eligibleTodoIds.has(item.todo_id))
    .map((item) => {
      const parent = todoById.get(item.todo_id)!
      return {
        ...item,
        parent_assignee_id: parent.assignee_id,
        parent_assignee_name: parent.assignee_name,
        parent_assignee_color: parent.assignee_color,
        parent_co_assignees: parent.co_assignees ?? []
      }
    })

  const activityTo = formatOverviewLocalDate(now)
  const activityFromDate = new Date(now)
  activityFromDate.setDate(activityFromDate.getDate() - 6)
  const activityFrom = formatOverviewLocalDate(activityFromDate)
  const memberActivity = query.assigneeId == null
    ? getProgressDigest({ from: activityFrom, to: activityTo, includePrivate }).users
    : []

  const summary: OverviewSummary = {
    totalTasks: todos.length,
    activeTasks: activeTodos.length,
    doneTasks: doneTodos.length,
    completionRate: todos.length > 0 ? Math.round((doneTodos.length / todos.length) * 100) : 0,
    completionScore: todos.length > 0
      ? Math.round(todos.reduce((sum, todo) => sum + (todo.status === 'done' ? 100 : todo.progress), 0) / todos.length)
      : 0,
    avgActiveProgress: average(activeTodos.map((todo) => todo.progress)),
    overdueTasks: overdueTodos.length,
    dueSoonTasks: dueSoonTodos.length,
    todayMinutes: toMinutes(sumDesktopOverviewWorkSeconds(todayStart, includePrivate) + runningToday),
    weekMinutes: toMinutes(sumDesktopOverviewWorkSeconds(weekStart, includePrivate) + runningWeek),
    completedSubTasksThisWeek: completedSubTasks.length
  }

  return {
    summary,
    categories: overviewCategories,
    risks,
    dueToday,
    highPriority,
    nearlyDone,
    stale,
    completedSubTasks: completedSubTasks.slice(0, 10),
    activityFrom,
    activityTo,
    memberActivity
  }
}

// ─── Settings ─────────────────────────────────────────────────

export function getSetting(key: string): string | undefined {
  if (!db) return undefined

  const row = db.prepare('SELECT value FROM Settings WHERE key = ?').get(key) as
    | { value: string }
    | undefined
  return row?.value
}

export function setSetting(key: string, value: string): void {
  if (!db) return
  db.prepare('INSERT OR REPLACE INTO Settings (key, value) VALUES (?, ?)').run(key, value)
}

// ─── Progress notes ───────────────────────────────────────────
// Desktop is single-user: notes carry no author (user_id stays NULL) and the
// digest collapses to one bucket. Kept here so the shared UI works in both modes.

const PROGRESS_NOTE_SELECT = `SELECT pn.id, pn.todo_id, pn.user_id, pn.body, pn.needs_discussion,
              (SELECT responder FROM DiscussionState WHERE note=pn.id) AS responder,
              (SELECT resolved_at FROM DiscussionState WHERE note=pn.id) AS resolved_at, pn.created_at, pn.updated_at,
              t.title AS todo_title, c.name AS category_name, c.color AS category_color,
              NULL AS author_name, NULL AS author_color,
              COUNT(pnc.id) AS comment_count,
              MAX(pnc.created_at) AS last_reply_at,
              MAX(pn.created_at, COALESCE(MAX(pnc.created_at), pn.created_at)) AS last_activity_at
       FROM ProgressNotes pn
       JOIN Todos t ON pn.todo_id = t.id
       LEFT JOIN Categories c ON t.category_id = c.id
       LEFT JOIN ProgressNoteComments pnc ON pnc.note_id = pn.id`

const PROGRESS_COMMENT_SELECT = `SELECT id, note_id, parent_comment_id, user_id, NULL AS author_name, NULL AS author_color,
              body, created_at, updated_at
       FROM ProgressNoteComments`

function hydrateProgressNotes(notes: ProgressNote[]): ProgressNote[] {
  if (notes.length === 0) return []

  const noteIds = notes.map((note) => note.id)
  const placeholders = noteIds.map(() => '?').join(', ')
  const commentRows = db
    .prepare(`${PROGRESS_COMMENT_SELECT} WHERE note_id IN (${placeholders}) ORDER BY created_at ASC`)
    .all(...noteIds) as Array<Omit<ProgressNoteComment, 'replies' | 'reactions'>>
  const reactionRows = db
    .prepare(
      `SELECT note_id, emoji, COUNT(*) AS count,
              SUM(CASE WHEN actor_key = 'desktop' THEN 1 ELSE 0 END) AS reacted_by_me
       FROM ProgressNoteReactions
       WHERE note_id IN (${placeholders})
       GROUP BY note_id, emoji
       ORDER BY emoji ASC`
    )
    .all(...noteIds) as Array<ProgressNoteReaction & { note_id: string }>

  const commentIds = commentRows.map((row) => row.id)
  const commentReactionRows = commentIds.length === 0 ? [] : db
    .prepare(
      `SELECT comment_id, emoji, COUNT(*) AS count,
              SUM(CASE WHEN actor_key = 'desktop' THEN 1 ELSE 0 END) AS reacted_by_me
       FROM ProgressCommentReactions
       WHERE comment_id IN (${commentIds.map(() => '?').join(', ')})
       GROUP BY comment_id, emoji
       ORDER BY emoji ASC`
    )
    .all(...commentIds) as Array<ProgressNoteReaction & { comment_id: string }>

  const commentReactionsByComment = new Map<string, ProgressNoteReaction[]>()
  for (const row of commentReactionRows) {
    const reaction: ProgressNoteReaction = {
      emoji: row.emoji,
      count: Number(row.count),
      reacted_by_me: Boolean(row.reacted_by_me),
      reactors: Number(row.count) > 0 ? [{ user_id: null, display_name: '自分', color: null }] : []
    }
    const list = commentReactionsByComment.get(row.comment_id)
    if (list) list.push(reaction)
    else commentReactionsByComment.set(row.comment_id, [reaction])
  }

  const commentById = new Map<string, ProgressNoteComment>()
  for (const row of commentRows) {
    commentById.set(row.id, { ...row, replies: [], reactions: commentReactionsByComment.get(row.id) ?? [] })
  }

  const commentsByNote = new Map<string, ProgressNoteComment[]>()
  for (const comment of commentById.values()) {
    if (comment.parent_comment_id && commentById.has(comment.parent_comment_id)) {
      commentById.get(comment.parent_comment_id)!.replies.push(comment)
      continue
    }

    const list = commentsByNote.get(comment.note_id)
    if (list) list.push(comment)
    else commentsByNote.set(comment.note_id, [comment])
  }

  const reactionsByNote = new Map<string, ProgressNoteReaction[]>()
  for (const row of reactionRows) {
    const reaction: ProgressNoteReaction = {
      emoji: row.emoji,
      count: Number(row.count),
      reacted_by_me: Boolean(row.reacted_by_me),
      reactors: Number(row.count) > 0 ? [{ user_id: null, display_name: '自分', color: null }] : []
    }
    const list = reactionsByNote.get(row.note_id)
    if (list) list.push(reaction)
    else reactionsByNote.set(row.note_id, [reaction])
  }

  return notes.map((note) => ({
    ...note,
    comment_count: Number(note.comment_count),
    comments: commentsByNote.get(note.id) ?? [],
    reactions: reactionsByNote.get(note.id) ?? []
  }))
}

export function getProgressNotesByTodo(todoId: string): ProgressNote[] {
  const notes = db
    .prepare(`${PROGRESS_NOTE_SELECT} WHERE pn.todo_id = ? GROUP BY pn.id ORDER BY pn.created_at DESC`)
    .all(todoId) as ProgressNote[]
  return hydrateProgressNotes(notes)
}

export function getProgressNotesByDate(dateStr: string): ProgressNote[] {
  return getProgressNotesByRange(dateStr, dateStr)
}

export function getProgressNotesByRange(from: string, to: string): ProgressNote[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) {
    throw new Error('進捗タイムラインの期間が不正です')
  }
  const notes = db
    .prepare(`${PROGRESS_NOTE_SELECT} WHERE date(pn.created_at, 'localtime') BETWEEN ? AND ? GROUP BY pn.id ORDER BY pn.created_at DESC`)
    .all(from, to) as ProgressNote[]
  return hydrateProgressNotes(notes)
}

/** 進捗タブ専用。最新の投稿・返信日時で期間を絞る（報告用の投稿期間とは別）。 */
export function getProgressTimeline(from: string, to: string): ProgressNote[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) {
    throw new Error('進捗タイムラインの期間が不正です')
  }
  const notes = getDb()
    .prepare(`${PROGRESS_NOTE_SELECT} GROUP BY pn.id
      HAVING date(last_activity_at, 'localtime') BETWEEN ? AND ?
      ORDER BY last_activity_at DESC, pn.created_at DESC, pn.id ASC`)
    .all(from, to) as ProgressNote[]
  return hydrateProgressNotes(notes)
}

/** 未解決の「要相談」進捗ログ（期間に関係なく全件、新しい順） */
export function getOpenDiscussionNotes(): ProgressNote[] {
  const notes = db
    .prepare(`${PROGRESS_NOTE_SELECT} WHERE pn.needs_discussion = 1 GROUP BY pn.id ORDER BY pn.created_at DESC`)
    .all() as ProgressNote[]
  return hydrateProgressNotes(notes)
}

export function setProgressNoteNeedsDiscussion(id: string, value: boolean): ProgressNote {
  db.prepare('UPDATE ProgressNotes SET needs_discussion = ? WHERE id = ?').run(value ? 1 : 0, id)
  const note = getProgressNote(id)
  if (!note) throw new Error('進捗ログが見つかりません')
  return note
}

/** 期間内（ローカル日付）のタスク・サブタスクの進捗率・期限の変更履歴。古い順 */
// タスク詳細の変更履歴（新しい順）。説明・メモは長い本文になるので値を返さない
export function getTodoChangeHistory(todoId: string, options: { limit?: number; offset?: number } = {}): TodoHistoryEntry[] {
  const limit = Math.min(Math.max(Math.floor(options.limit ?? 20), 1), 200)
  const offset = Math.max(Math.floor(options.offset ?? 0), 0)
  return db
    .prepare(
      `SELECT id, field,
              CASE WHEN field IN ('description', 'memo') THEN NULL ELSE old_value END AS old_value,
              CASE WHEN field IN ('description', 'memo') THEN NULL ELSE new_value END AS new_value,
              created_at, operation_id, change_reason, reason_text, NULL AS user_name
       FROM TodoChangeLogs
       WHERE todo_id = ?
       ORDER BY created_at DESC, rowid DESC
       LIMIT ? OFFSET ?`
    )
    .all(todoId, limit, offset) as TodoHistoryEntry[]
}

export function getTodoChangesByRange(from: string, to: string): TodoChangeEntry[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) {
    throw new Error('変更履歴の期間が不正です')
  }
  return db
    .prepare(CHANGES_BY_RANGE_SQL)
    .all(from, to, from, to) as TodoChangeEntry[]
}

/** 全タスクの最終報告日時（進捗ログの最新投稿・メモの最終変更）。報告のないタスクは両方 null */
export function getTodoReportActivity(): TodoReportActivity[] {
  return db
    .prepare(
      `SELECT t.id AS todo_id,
              (SELECT MAX(pn.created_at) FROM ProgressNotes pn WHERE pn.todo_id = t.id) AS last_note_at,
              (SELECT MAX(tcl.created_at) FROM TodoChangeLogs tcl WHERE tcl.todo_id = t.id AND tcl.field = 'memo') AS last_memo_at
       FROM Todos t`
    )
    .all() as TodoReportActivity[]
}

export function getProgressNote(id: string): ProgressNote | undefined {
  const note = db.prepare(`${PROGRESS_NOTE_SELECT} WHERE pn.id = ? GROUP BY pn.id`).get(id) as ProgressNote | undefined
  return note ? hydrateProgressNotes([note])[0] : undefined
}

export function createProgressNote(todoId: string, body: string, options?: ProgressPostOptions): ProgressNote {
  const { id } = insertProgressNote(db, todoId, null, body, options)
  return getProgressNote(id) as ProgressNote
}

export function updateProgressNote(id: string, body: string): ProgressNote {
  const trimmed = body.trim()
  if (!trimmed) throw new Error('進捗ログの内容を入力してください')
  // 別の窓で消した投稿を「保存できた」ことにすると、書いた文がなくなる
  if (!db.prepare('UPDATE ProgressNotes SET body = ?, updated_at = ? WHERE id = ?').run(trimmed, new Date().toISOString(), id).changes) {
    throw new Error('進捗ログが見つかりません。削除された可能性があります')
  }
  return getProgressNote(id) as ProgressNote
}

export function deleteProgressNote(id: string): void {
  db.prepare('DELETE FROM ProgressNotes WHERE id = ?').run(id)
}

export function getProgressNoteComment(id: string): ProgressNoteComment | undefined {
  return db.prepare(`${PROGRESS_COMMENT_SELECT} WHERE id = ?`).get(id) as ProgressNoteComment | undefined
}

export function createProgressNoteComment(noteId: string, body: string, parentCommentId?: string | null): ProgressNote {
  const trimmed = body.trim()
  if (!trimmed) throw new Error('コメントを入力してください')
  const parentId = parentCommentId || null
  if (parentId) {
    const parent = getProgressNoteComment(parentId)
    if (!parent || parent.note_id !== noteId) throw new Error('返信先の投稿は削除されています')
  }
  const id = crypto.randomUUID()
  const now = new Date().toISOString()
  db.prepare('INSERT INTO ProgressNoteComments (id, note_id, parent_comment_id, user_id, body, created_at, updated_at) VALUES (?, ?, ?, NULL, ?, ?, ?)').run(
    id,
    noteId,
    parentId,
    trimmed,
    now,
    now
  )
  return getProgressNote(noteId) as ProgressNote
}

export function updateProgressNoteComment(id: string, body: string): ProgressNote {
  const comment = getProgressNoteComment(id)
  if (!comment) throw new Error('コメントが見つかりません')
  const trimmed = body.trim()
  if (!trimmed) throw new Error('コメントを入力してください')
  db.prepare('UPDATE ProgressNoteComments SET body = ?, updated_at = ? WHERE id = ?').run(trimmed, new Date().toISOString(), id)
  return getProgressNote(comment.note_id) as ProgressNote
}

export function deleteProgressNoteComment(id: string): ProgressNote {
  const comment = getProgressNoteComment(id)
  if (!comment) throw new Error('コメントが見つかりません')
  db.prepare(
    `WITH RECURSIVE comment_tree(id) AS (
       SELECT id FROM ProgressNoteComments WHERE id = ?
       UNION ALL
       SELECT c.id FROM ProgressNoteComments c
       JOIN comment_tree ct ON c.parent_comment_id = ct.id
     )
     DELETE FROM ProgressNoteComments WHERE id IN (SELECT id FROM comment_tree)`
  ).run(id)
  return getProgressNote(comment.note_id) as ProgressNote
}

export function toggleProgressNoteReaction(noteId: string, emoji: string): ProgressNote {
  const normalizedEmoji = emoji.trim()
  if (!normalizedEmoji) throw new Error('リアクションを選択してください')
  const existing = db
    .prepare("SELECT id FROM ProgressNoteReactions WHERE note_id = ? AND actor_key = 'desktop' AND emoji = ?")
    .get(noteId, normalizedEmoji) as { id: string } | undefined
  if (existing) {
    db.prepare('DELETE FROM ProgressNoteReactions WHERE id = ?').run(existing.id)
  } else {
    db.prepare('INSERT INTO ProgressNoteReactions (id, note_id, user_id, actor_key, emoji, created_at) VALUES (?, ?, NULL, ?, ?, ?)')
      .run(crypto.randomUUID(), noteId, 'desktop', normalizedEmoji, new Date().toISOString())
  }
  return getProgressNote(noteId) as ProgressNote
}

export function toggleProgressNoteCommentReaction(commentId: string, emoji: string): ProgressNote {
  const normalizedEmoji = emoji.trim()
  if (!normalizedEmoji) throw new Error('リアクションを選択してください')
  const comment = getProgressNoteComment(commentId)
  if (!comment) throw new Error('コメントが見つかりません')
  const existing = db
    .prepare("SELECT id FROM ProgressCommentReactions WHERE comment_id = ? AND actor_key = 'desktop' AND emoji = ?")
    .get(commentId, normalizedEmoji) as { id: string } | undefined
  if (existing) {
    db.prepare('DELETE FROM ProgressCommentReactions WHERE id = ?').run(existing.id)
  } else {
    db.prepare('INSERT INTO ProgressCommentReactions (id, comment_id, user_id, actor_key, emoji, created_at) VALUES (?, ?, NULL, ?, ?, ?)')
      .run(crypto.randomUUID(), commentId, 'desktop', normalizedEmoji, new Date().toISOString())
  }
  return getProgressNote(comment.note_id) as ProgressNote
}

export function getProgressDigest(query: ProgressDigestQuery): ProgressDigest {
  const { from, to } = query
  // 全体レンズ時はプライベートカテゴリのタスク由来の集計を除外する
  const includePrivate = query.includePrivate !== false
  const catJoin = includePrivate ? '' : 'LEFT JOIN Categories c ON t.category_id = c.id'
  const catClause = (query.personalTaskScope === 'own' ? '' : 'AND t.is_personal = 0 ') + 'AND t.legacy_excluded = 0' + (includePrivate ? '' : ' AND COALESCE(c.is_private, 0) = 0')

  const addedTodos = db
    .prepare(
      `SELECT t.id, t.title, t.status, t.progress, t.memo,
              c.name AS category_name, c.color AS category_color, t.created_at
       FROM Todos t LEFT JOIN Categories c ON t.category_id = c.id
       WHERE date(t.created_at, 'localtime') BETWEEN ? AND ? ${catClause}
       ORDER BY t.created_at ASC`
    )
    .all(from, to) as ProgressDigestTodo[]

  const completedTodos = db
    .prepare(
      `SELECT t.id, t.title, t.status, t.progress, t.memo,
              c.name AS category_name, c.color AS category_color, t.completed_at
       FROM Todos t LEFT JOIN Categories c ON t.category_id = c.id
       WHERE t.status IN ('done', 'archived') AND t.completed_at IS NOT NULL
         AND date(t.completed_at, 'localtime') BETWEEN ? AND ? ${catClause}
       ORDER BY t.completed_at ASC`
    )
    .all(from, to) as ProgressDigestCompletedTodo[]

  const addedSubTasks = db
    .prepare(
      `SELECT st.id, st.title, st.todo_id, t.title AS todo_title, st.done, st.created_at
       FROM SubTasks st JOIN Todos t ON st.todo_id = t.id ${catJoin}
       WHERE date(st.created_at, 'localtime') BETWEEN ? AND ? ${catClause}
       ORDER BY st.created_at ASC`
    )
    .all(from, to) as ProgressDigestSubTask[]

  const notes = db
    .prepare(
      `SELECT pn.id, pn.todo_id, t.title AS todo_title, pn.body, pn.created_at
       FROM ProgressNotes pn JOIN Todos t ON pn.todo_id = t.id ${catJoin}
       WHERE date(pn.created_at, 'localtime') BETWEEN ? AND ? ${catClause}
       ORDER BY pn.created_at ASC`
    )
    .all(from, to) as ProgressDigestNote[]

  const taskChanges = db
    .prepare(
      `SELECT tcl.id, tcl.todo_id, t.title AS todo_title,
              c.name AS category_name, c.color AS category_color,
              tcl.field, tcl.old_value, tcl.new_value, tcl.created_at
       FROM TodoChangeLogs tcl
       JOIN Todos t ON tcl.todo_id = t.id
       LEFT JOIN Categories c ON t.category_id = c.id
       WHERE date(tcl.created_at, 'localtime') BETWEEN ? AND ?
       AND (tcl.change_reason IS NULL OR tcl.change_reason <> 'dependency') ${catClause}
       ORDER BY tcl.created_at ASC`
    )
    .all(from, to) as ProgressDigestTaskChange[]

  const comments = db
    .prepare(
      `SELECT pnc.id, pnc.note_id, pn.todo_id, t.title AS todo_title,
              pnc.parent_comment_id, pnc.body, pnc.created_at
       FROM ProgressNoteComments pnc
       JOIN ProgressNotes pn ON pnc.note_id = pn.id
       JOIN Todos t ON pn.todo_id = t.id ${catJoin}
       WHERE date(pnc.created_at, 'localtime') BETWEEN ? AND ? ${catClause}
       ORDER BY pnc.created_at ASC`
    )
    .all(from, to) as ProgressDigestComment[]

  const work = db
    .prepare(
      `SELECT COALESCE(SUM(wl.duration_seconds), 0) AS seconds, COUNT(*) AS cnt
       FROM WorkLogs wl
       JOIN Todos t ON wl.todo_id = t.id ${catJoin}
       WHERE date(wl.start_time, 'localtime') BETWEEN ? AND ? ${catClause}`
    )
    .get(from, to) as { seconds: number; cnt: number }

  return {
    from,
    to,
    users: [
      {
        user_id: null,
        display_name: '自分',
        color: '#6366f1',
        added_todos: addedTodos,
        completed_todos: completedTodos,
        added_subtasks: addedSubTasks,
        task_changes: taskChanges,
        notes,
        comments,
        work_minutes: Math.round(work.seconds / 60),
        work_log_count: work.cnt
      }
    ]
  }
}

// ─── Types ────────────────────────────────────────────────────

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
export type { SubTaskStatus }

export type UserRole = 'admin' | 'member'

/** A user as exposed to clients (never includes the password hash). Web-only; the Electron build returns an empty user list. */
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

/** User-specific notification shown in the server build. Desktop returns none. */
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
  next_ready?: NextReady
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
  done: number  // SQLite INTEGER (0 or 1)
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
  /** 既存のToDoリストへのクイック追加時のみ、選択した時点の公開範囲を渡す */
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

export interface TodayWorkLog extends WorkLog {
  title: string
  category: string | null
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
  assigneeId?: string | null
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

export function batchTodos(req:BatchRequest|BatchUndo): BatchPreview {
  return runBatch(getDb(),req,getTodoById,(before,patch,op,now,direct)=>{
    applyTodoUpdate(before.id,patch,now)
    recordTodoChanges(before,getTodoById(before.id),now,op,direct?'direct':'dependency')
  })
}
