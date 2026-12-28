// Excel などの表を、タスク追加の名前の欄に貼ったときの読み取り（React に依存しない）
import type { Category, PublicUser } from '../types'
import { shiftDateKey } from './dueDate'
import { normalizeText } from './textSearch'
import { isPeriodDate, readTypedDate } from './typedDate'

export type TableField = 'title' | 'assignee' | 'start' | 'due' | 'category'
/** 貼った列が何の列か。null は取り込まない */
export type ColumnRole = TableField | null

/** 1回に取り込む行の上限 */
export const MAX_TABLE_ROWS = 50

export interface TableContext {
  users: PublicUser[]
  categories: Category[]
  /** YYYY-MM-DD */
  today: string
}

export interface PastedTable {
  /** 空の行を除いた全部の行（列の数はそろえてある） */
  rows: string[][]
  /** 見出しの行の位置。なければ -1 */
  headerAt: number
  roles: ColumnRole[]
}

export interface TableRow {
  title: string
  assigneeId: string | null
  startDate: string
  dueDate: string
  categoryId: string
  /** 読めなかった欄と、その元の文字 */
  unread: Partial<Record<TableField, string>>
}

const HEADERS: Record<TableField, string> = {
  title: 'タスク名 タスク 作業名 作業内容 作業項目 作業 業務名 業務内容 業務 件名 案件名 案件 項目名 項目 内容 実施内容 やること タイトル 用件 todo task title name 名称 名前',
  assignee: '担当 担当者 担当者名 主担当 主担当者 責任者 氏名 assignee owner',
  start: '開始 開始日 開始予定 開始予定日 着手 着手日 着手予定 着手予定日 start startdate from',
  due: '期限 期日 締切 締切日 締め切り 〆切 終了 終了日 終了予定 終了予定日 完了予定 完了予定日 完了期限 納期 due duedate end enddate to',
  category: 'カテゴリ カテゴリー 分類 区分 種別 種類 category'
}
const HEADER_FIELDS = new Map(Object.entries(HEADERS).flatMap(([field, words]) => words.split(' ').map((word) => [word, field as TableField] as const)))

/** 「担当者（主）」「期限※」なども読めるよう、かっこ書きと記号を外す */
const headerWord = (cell: string): string => normalizeText(cell).replace(/\s+/g, '').replace(/\(.*?\)|[※*:]/g, '')

/** タブ区切りの表を行と欄に分ける。改行の入った欄は、Excel が "…" で囲んで写す */
function splitCells(text: string): string[][] {
  const rows: string[][] = [[]]
  const quoted = /"((?:[^"]|"")*)"(?=\t|\r?\n|\r|$)/y
  const plain = /[^\t\r\n]*/y
  let at = 0
  for (;;) {
    quoted.lastIndex = at
    const cell = quoted.exec(text)
    if (cell && /[\t\r\n]|""/.test(cell[1])) {
      rows[rows.length - 1].push(cell[1].replace(/""/g, '"').replace(/\s*[\r\n]+\s*/g, ' ').trim())
      at = quoted.lastIndex
    } else {
      plain.lastIndex = at
      const value = plain.exec(text)![0]
      rows[rows.length - 1].push(value.trim())
      at += value.length
    }
    if (at >= text.length) return rows
    if (text[at] === '\t') { at += 1; continue }
    at += text.startsWith('\r\n', at) ? 2 : 1
    rows.push([])
  }
}

function headerRoles(row: string[], context: TableContext): ColumnRole[] {
  const roles: ColumnRole[] = row.map((cell) => HEADER_FIELDS.get(headerWord(cell)) ?? null)
  // 「タスク｜名前」の名前は人の名前
  if (!roles.includes('assignee') && roles.filter((role) => role === 'title').length > 1) {
    const person = row.findIndex((cell) => headerWord(cell) === '名前')
    if (person >= 0) roles[person] = 'assignee'
  }
  // 個人用には担当がない
  return roles.map((role, index) => role && roles.indexOf(role) === index && (role !== 'assignee' || context.users.length > 0) ? role : null)
}

const filled = (rows: string[][], column: number): string[] => rows.map((row) => row[column]).filter(Boolean)

/** 見出しがない表の列を、中身から推し量る */
export function guessRoles(rows: string[][], context: TableContext): ColumnRole[] {
  const width = rows[0]?.length ?? 0
  const roles: ColumnRole[] = Array.from({ length: width }, () => null)
  const columns = roles.map((_, index) => index)
  const mostly = (column: number, test: (cell: string) => boolean): boolean => {
    const cells = filled(rows, column)
    return cells.length > 0 && cells.filter(test).length >= cells.length * 0.6
  }
  const pick = (role: TableField, test: (cell: string) => boolean): void => {
    const column = columns.find((index) => roles[index] === null && mostly(index, test))
    if (column !== undefined) roles[column] = role
  }
  // 番号（46030）や工数（1.5）は日付に数えない
  const isDate = (cell: string): boolean => !/^\d{1,5}$|^\d{1,2}\.\d{1,2}$/.test(cell) && readTableDate(cell, context.today) !== null
  const dates = columns.filter((index) => mostly(index, isDate))
  if (dates.length > 1) roles[dates[0]] = 'start'
  if (dates.length > 0) roles[dates[Math.min(1, dates.length - 1)]] = 'due'
  pick('assignee', (cell) => findPerson(cell, context.users) !== null)
  pick('category', (cell) => findCategory(cell, context.categories) !== null)
  // 名前の列は、番号でも、同じ言葉が並ぶ列でもないもの
  const words = columns.filter((index) => roles[index] === null && filled(rows, index).length > 0 && !mostly(index, (cell) => /^[\d.,#%-]+$/.test(cell) || isDate(cell)))
  const variety = (index: number): number => new Set(filled(rows, index)).size / filled(rows, index).length
  const title = words.find((index) => variety(index) >= 0.8) ?? words.slice().sort((a, b) => variety(b) - variety(a))[0]
  if (title !== undefined) roles[title] = 'title'
  return roles
}

/** 名前の欄に貼った文が表なら読む。表でなければ null（1行1件の貼り付けのまま） */
export function readPastedTable(text: string, context: TableContext): PastedTable | null {
  if (!text.includes('\t')) return null
  const raw = splitCells(text).filter((row) => row.some(Boolean))
  const cellsIn = (row: string[]): number => row.filter(Boolean).length
  if (!raw.some((row) => cellsIn(row) > 1)) return null
  // 文章の中にたまたまタブがあるだけのものは、表にしない
  if (raw.some((row) => row.length !== raw[0].length) && raw.filter((row) => cellsIn(row) > 1).length < raw.length / 2) return null
  const width = Math.max(...raw.map((row) => row.length))
  const rows = raw.map((row) => [...row, ...Array.from({ length: width - row.length }, () => '')])
  // 表の題が上に付いていることもあるので、見出しは3行目まで探す
  const headerAt = rows.slice(0, 3).findIndex((row) => headerRoles(row, context).filter(Boolean).length > 1)
  return { rows, headerAt, roles: headerAt >= 0 ? headerRoles(rows[headerAt], context) : guessRoles(rows, context) }
}

/** 「1行目は見出し」を付け外ししたとき */
export function withHeader(table: PastedTable, header: boolean, context: TableContext): PastedTable {
  if (!header) return { ...table, headerAt: -1 }
  const roles = headerRoles(table.rows[0], context)
  return { ...table, headerAt: 0, roles: roles.filter(Boolean).length > 1 ? roles : table.roles }
}

const personKey = (value: string): string => normalizeText(value).replace(/\s+/g, '')

/** 表示名かログインID。名字だけでも、1人に決まれば読む */
export function findPerson(text: string, users: PublicUser[]): PublicUser | null {
  const key = personKey(text).replace(/(?:さん|様|氏)$/, '')
  if (!key) return null
  const active = users.filter((user) => user.is_active)
  const exact = active.filter((user) => personKey(user.display_name) === key || personKey(user.username) === key)
  const found = exact.length > 0 ? exact : key.length > 1 ? active.filter((user) => personKey(user.display_name).startsWith(key)) : []
  return found.length === 1 ? found[0] : null
}

export function findCategory(text: string, categories: Category[]): Category | null {
  const key = personKey(text)
  return categories.find((category) => personKey(category.name) === key) ?? null
}

const MONTHS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ')

/**
 * 表の中の日付を読む（2027/1/8・1/8・1月8日・2027年1月8日(金)・8-Jan-27・R9.1.8・日付の通し番号など）。読めなければ null。
 * 年がないとき、開始日は90日前から先で最も近い日にする。期限は、同じ行の開始日の1か月前から先で最も近い日（少し前の日は、
 * 翌年にせず「開始より前」と気づけるようにする）、開始日がなければ今日から先で最も近い日にする
 */
export function readTableDate(text: string, today: string, due?: { start: string | null }): string | null {
  let value = normalizeText(text)
    .replace(/[t\s]+\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?$/, '')
    .replace(/\s+/g, '')
    .replace(/\([日月火水木金土祝・]+\)|[日月火水木金土]曜日?/g, '')
    .replace(/まで$/, '')
  if (/^\d{5}$/.test(value)) {
    const serial = new Date(Date.UTC(1899, 11, 30 + Number(value))).toISOString().slice(0, 10)
    return isPeriodDate(serial) ? serial : null
  }
  value = value.replace(/^(?:令和|r)(元|\d{1,2})[年./-]/, (_, year: string) => `${2018 + (year === '元' ? 1 : Number(year))}/`)
    .replace(/^(\d{2,4})年/, '$1/').replace(/^((?:\d+\/)?\d{1,2})月(\d{1,2})日?$/, '$1/$2')
    .replace(/^(\d{1,2})\/(\d{1,2})\/(20\d{2})$/, '$3/$1/$2')
    .replace(/^(\d{1,2})-([a-z]{3})(?:-(\d{2}|\d{4}))?$/, (all, day: string, name: string, year?: string) => {
      const month = MONTHS.indexOf(name) + 1
      return month ? `${year ? `${year}/` : ''}${month}/${day}` : all
    })
  if (!due) return readTypedDate(value, shiftDateKey(today, 92))
  return due.start ? readTypedDate(value, shiftDateKey(due.start, 152)) : readTypedDate(value, today, { start: null, today })
}

const BLANK = /^(?:[-–—―ー－/／]+|なし|無し|未定|未割り?当て?|n\/a|tbd)$/i

/** 1行を読む。読めないものは空にして、元の文字を unread に残す */
export function readTableRow(cells: string[], roles: ColumnRole[], context: TableContext): TableRow {
  const row: TableRow = { title: '', assigneeId: null, startDate: '', dueDate: '', categoryId: '', unread: {} }
  const read = <T,>(field: TableField, parse: (text: string) => T | null, apply: (value: T) => void): void => {
    const text = cells[roles.indexOf(field)] ?? ''
    if (!text || BLANK.test(text)) return
    const value = parse(text)
    if (value === null) row.unread[field] = text
    else apply(value)
  }
  row.title = cells[roles.indexOf('title')] ?? ''
  read('assignee', (text) => findPerson(text, context.users), (user) => { row.assigneeId = user.id })
  read('start', (text) => readTableDate(text, context.today), (date) => { row.startDate = date })
  read('due', (text) => readTableDate(text, context.today, { start: row.startDate }), (date) => { row.dueDate = date })
  read('category', (text) => findCategory(text, context.categories), (category) => { row.categoryId = category.id })
  return row
}
