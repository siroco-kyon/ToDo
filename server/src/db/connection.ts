import { installSteps } from '../shared/steps'
import { installSubTaskStatus } from '../shared/subtask-status'
import { installTweets } from '../shared/tweets'
import { installReminders } from '../shared/reminders'
import { installCompanyDays } from '../shared/company-days'
import Database from 'better-sqlite3'
import { DB_PATH, ensureDataDir } from '../config'
import { createSchema, runMigrations, insertDefaultSettings } from './schema'
import { installTodoRecurrenceConstraint } from '../shared/todo-recurrence'

let db: Database.Database | null = null

export function getDb(): Database.Database {
  if (!db) throw new Error('Database not initialized — call initDb() first')
  return db
}

export function initDb(): void {
  ensureDataDir()
  db = new Database(DB_PATH)
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  createSchema(db)
  // 通知の表が参照するので、列を足す移行より先に作る
  installTweets(db, { users: true })
  runMigrations(db)
  installTodoRecurrenceConstraint(db)
  installSubTaskStatus(db)
  installSteps(db)
  installReminders(db, { users: true })
  installCompanyDays(db)
  insertDefaultSettings(db)
}
