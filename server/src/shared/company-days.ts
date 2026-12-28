import type Database from 'better-sqlite3'
import crypto from 'node:crypto'
import { normalizeDateKey } from './date-key'

// 会社の休業日と行事（年末年始・全停電・監査など）。サーバー版と個人用デスクトップ版で共通。
// 画面の塗り・遅れの日数・営業日で動かす一括変更にだけ使い、登録しても今ある日程と後続の自動の日程は動かさない。

/** closed は休業日（土日・祝日と同じ扱い）、event は行事（日付に印を付けるだけ） */
export type CompanyDayKind = 'closed' | 'event'

export interface CompanyDay {
  id: string
  kind: CompanyDayKind
  name: string
  start_date: string
  /** 1日だけのときは start_date と同じ */
  end_date: string
}

/** id があれば変更、なければ登録 */
export type CompanyDayInput = Omit<CompanyDay, 'id' | 'end_date'> & { id?: string; end_date?: string | null }

const NAME_LENGTH = 40
/** 年を打ち間違えた長い期間を、そのまま全部休みにしない */
const MAX_DAYS = 366

export function installCompanyDays(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS CompanyDays (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      name TEXT NOT NULL,
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `)
}

export function listCompanyDays(db: Database.Database): CompanyDay[] {
  return db.prepare('SELECT id, kind, name, start_date, end_date FROM CompanyDays ORDER BY start_date, end_date, rowid').all() as CompanyDay[]
}

function dateOf(value: unknown): string {
  const key = typeof value === 'string' && value.length === 10 ? normalizeDateKey(value) : null
  if (!key || key < '2000-01-01' || key > '2099-12-31') throw new Error('日付が正しくありません。2000年から2099年までの日付を入力してください')
  return key
}

export function saveCompanyDay(db: Database.Database, input: CompanyDayInput): CompanyDay {
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  if (!name) throw new Error('名前を入力してください')
  if (name.length > NAME_LENGTH) throw new Error(`名前は${NAME_LENGTH}文字以内で入力してください`)
  if (input.kind !== 'closed' && input.kind !== 'event') throw new Error('休業日か行事かを選んでください')
  const start = dateOf(input.start_date)
  const end = input.end_date ? dateOf(input.end_date) : start
  if (end < start) throw new Error('終わりの日は、始まりの日以降にしてください')
  if ((Date.parse(end) - Date.parse(start)) / 86400000 >= MAX_DAYS) throw new Error('期間は1年以内で入力してください')
  const now = new Date().toISOString()
  const id = input.id ?? crypto.randomUUID()
  if (input.id === undefined) {
    db.prepare('INSERT INTO CompanyDays (id, kind, name, start_date, end_date, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, input.kind, name, start, end, now, now)
  } else if (db.prepare('UPDATE CompanyDays SET kind = ?, name = ?, start_date = ?, end_date = ?, updated_at = ? WHERE id = ?')
    .run(input.kind, name, start, end, now, id).changes === 0) {
    throw new Error('この登録は、すでに削除されています')
  }
  return { id, kind: input.kind, name, start_date: start, end_date: end }
}

export function deleteCompanyDay(db: Database.Database, id: string): void {
  db.prepare('DELETE FROM CompanyDays WHERE id = ?').run(id)
}
