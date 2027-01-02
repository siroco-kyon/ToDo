import type Database from 'better-sqlite3'

// 投稿（進捗ログ・つぶやき・それぞれの返信）の削除と「元に戻す」。サーバー版・デスクトップ版で共通。
// 投稿し直すと、日時・返信・リアクション・相談の記録・届いていた知らせが失われるので、一緒に消えた行をすべて控えて、そのまま入れ直す

type Row = Record<string, unknown>
type PostTable = 'ProgressNotes' | 'ProgressNoteComments' | 'Tweets'
/** rowid も控える。つぶやきは rowid の順に並べて読むため */
interface KeptRow { table: string; rowid: number; row: Row }
interface Entry {
  /** 消した人。戻せるのはこの人だけ（個人用は null） */
  owner: string | null
  /** 1件目が消した投稿。そのあとに、一緒に消えた行 */
  rows: KeptRow[]
  /** 消したときにあった、返信先。戻すときに残っていなければ戻さない */
  parents: Array<{ table: PostTable; id: string }>
  /** 付いていたタスク（つぶやきは null） */
  todoId: string | null
  /** つぶやきの返信を消す前の、並び（rowid の順の ID） */
  order: string[]
}
/** 1件の投稿。返信も、付いている投稿ごと返す。gone は、もう戻せない理由 */
export interface PostRestored<Note, Tweet> { note?: Note; tweet?: Tweet; gone?: string }
export const POST_TASK_GONE = 'タスクが見つからないため、元に戻せません（削除されたか、「自分だけ」になった可能性があります）'

// 「元に戻す」のための控え。アプリ（サーバー）が動いているあいだだけ持つ（subtask-delete.ts と同じ）
const kept = new WeakMap<Database.Database, Map<string, Entry>>()
const KEEP_LIMIT = 200
const TABLES: PostTable[] = ['ProgressNotes', 'ProgressNoteComments', 'Tweets']

const has = (db: Database.Database, table: string, id: unknown): boolean => Boolean(db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id))

/** 元の行を消すと一緒に消える行の結び方。表を足しても直さなくてよいように、DB の外部キーから読む */
function cascades(db: Database.Database): Array<{ child: string; column: string; parent: string }> {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").pluck().all() as string[]
  return [
    ...tables.flatMap((child) => (db.prepare(`PRAGMA foreign_key_list(${child})`).all() as Array<{ table: string; from: string; on_delete: string }>)
      .filter((key) => key.on_delete === 'CASCADE').map((key) => ({ child, column: key.from, parent: key.table }))),
    // 古い DB にあとから足した列で、外部キーが付いていないことがある
    { child: 'ProgressNoteComments', column: 'parent_comment_id', parent: 'ProgressNoteComments' }
  ]
}

export function deletePostIn(db: Database.Database, table: PostTable, id: string, viewer: string | null): void {
  db.transaction(() => {
    const read = (from: string, column: string, value: unknown): KeptRow[] => (db.prepare(`SELECT rowid AS "#", * FROM ${from} WHERE ${column} = ? ORDER BY rowid`).all(value) as Row[])
      .map(({ '#': rowid, ...row }) => ({ table: from, rowid: rowid as number, row }))
    const rows = read(table, 'id', id)
    if (!rows.length) return
    const { row } = rows[0]
    const links = cascades(db)
    const seen = new Set([`${table} ${rows[0].rowid}`])
    // 見つけた行を後ろに足しながら、その行に付いている行もたどる
    for (const item of rows) {
      for (const link of links) {
        if (link.parent !== item.table) continue
        for (const child of read(link.child, link.column, item.row.id)) {
          const key = `${child.table} ${child.rowid}`
          if (!seen.has(key)) { seen.add(key); rows.push(child) }
        }
      }
    }
    const parents = (table === 'Tweets' ? [[table, row.thread_id], [table, row.parent_id]] : table === 'ProgressNoteComments' ? [['ProgressNotes', row.note_id], [table, row.parent_comment_id]] : [])
      .map(([from, key]) => ({ table: from as PostTable, id: key as string })).filter((parent) => parent.id !== id && has(db, parent.table, parent.id))
    const todoId = table === 'Tweets' ? null : (table === 'ProgressNotes' ? row.todo_id : db.prepare('SELECT todo_id FROM ProgressNotes WHERE id = ?').pluck().get(row.note_id)) as string
    const order = table === 'Tweets' ? db.prepare('SELECT id FROM Tweets WHERE thread_id = ? ORDER BY rowid').pluck().all(row.thread_id) as string[] : []
    const remove = db.prepare(`DELETE FROM ${table} WHERE id = ?`)
    for (const item of rows) if (item.table === table) remove.run(item.row.id)
    const entries = kept.get(db) ?? new Map<string, Entry>()
    kept.set(db, entries)
    entries.delete(id)
    entries.set(id, { owner: viewer, rows, parents, todoId, order })
    if (entries.size > KEEP_LIMIT) entries.delete(entries.keys().next().value!)
  })()
}

/** 投稿か返信の ID から、付いている投稿を探す */
export function postRoot(db: Database.Database, id: string): { noteId: string } | { tweetId: string } | null {
  const noteId = db.prepare('SELECT id FROM ProgressNotes WHERE id = @id UNION ALL SELECT note_id FROM ProgressNoteComments WHERE id = @id').pluck().get({ id }) as string | undefined
  if (noteId) return { noteId }
  const tweetId = db.prepare('SELECT thread_id FROM Tweets WHERE id = ?').pluck().get(id) as string | undefined
  return tweetId ? { tweetId } : null
}

/** 消した（または、もう戻っている）投稿のタスク。つぶやきと、控えがないときは null */
export function deletedPostTodo(db: Database.Database, id: string): string | null {
  const entry = kept.get(db)?.get(id)
  const root = postRoot(db, id) ?? (entry?.parents[0] && postRoot(db, entry.parents[0].id))
  if (root) return 'noteId' in root ? db.prepare('SELECT todo_id FROM ProgressNotes WHERE id = ?').pluck().get(root.noteId) as string : null
  return entry?.todoId ?? null
}

/**
 * 消した投稿を、返信・リアクション・相談の記録・届いていた知らせごと、同じ ID と日時で戻す。新しい知らせは出さない。
 * もう戻せないときは、その理由を gone で返す。待てば戻せるとき（返信先がまだ消えているなど）は例外にする。
 * onlyFor は、タスクが「自分だけ」ならその持ち主。readers は、知らせが戻った人
 */
export function restorePostIn(db: Database.Database, id: string, viewer: string | null, onlyFor: string | null = null): { gone?: string; readers: string[] } {
  // 「元に戻す」を二度押したときなど、もう戻っていれば何もしない
  if (postRoot(db, id)) return { readers: [] }
  const entries = kept.get(db)
  const entry = entries?.get(id)
  if (!entry) return { gone: '消してから時間がたったか、アプリかサーバーが再起動したため、元に戻せません', readers: [] }
  if (entry.owner !== viewer) throw new Error('ほかの人が消した投稿は、元に戻せません')
  const todoId = deletedPostTodo(db, id)
  if (todoId && !has(db, 'Todos', todoId)) return { gone: POST_TASK_GONE, readers: [] }
  for (const parent of entry.parents) {
    if (has(db, parent.table, parent.id)) continue
    throw new Error(TABLES.some((table) => has(db, table, parent.id)) ? '返信先の投稿が、進捗ログとつぶやきの間で移されたため、この返信は元に戻せません' : '返信先の投稿が消えているあいだは、この返信を元に戻せません')
  }
  if (onlyFor && entry.rows.some(({ table, row }) => table !== 'Notifications' && 'user_id' in row && row.user_id !== onlyFor)) {
    throw new Error('タスクが「自分だけ」になり、ほかの人の返信やリアクションを戻せないため、元に戻せません')
  }
  const readers = new Set<string>()
  db.transaction(() => {
    // 互いに指し合う行（返信・知らせ）を、入れる順を気にせず戻す。食い違いはトランザクションの終わりに確かめられる
    db.pragma('defer_foreign_keys = ON')
    for (const item of entry.rows) {
      const row = { ...item.row }
      if (item.table === 'Notifications') {
        // 消しているあいだに投稿が別のタスクへ移されていたら、元のタスクを指したままの知らせは戻さない
        if ((onlyFor && row.user_id !== onlyFor) || todoId !== entry.todoId) continue
        readers.add(row.user_id as string)
      }
      // 消しているあいだに削除されたメンバーには、回答を頼んだままにしない（メンバーの削除・「自分だけ」への変更と同じ）
      if (item.table === 'DiscussionState' && row.responder && (onlyFor || !db.prepare('SELECT 1 FROM Users WHERE id = ? AND deleted_at IS NULL').get(row.responder))) row.responder = null
      const free = !db.prepare(`SELECT 1 FROM ${item.table} WHERE rowid = ?`).get(item.rowid)
      const columns = (db.prepare(`PRAGMA table_info(${item.table})`).all() as Array<{ name: string }>).map((column) => column.name).filter((name) => name in row)
      db.prepare(`INSERT INTO ${item.table} (rowid, ${columns.join(', ')}) VALUES (?, ${columns.map(() => '?').join(', ')})`).run(free ? item.rowid : null, ...columns.map((name) => row[name]))
    }
    if (entry.rows[0].table === 'Tweets') placeTweets(db, entry)
  })()
  entries!.delete(id)
  return { readers: [...readers] }
}

/**
 * つぶやきは追加した順（rowid）に並べて読む。消しているあいだに rowid が使われたり、投稿が移されて振り直されたりしていたら、
 * 返信先より後で、同じ返信先の返信どうしが消す前の順になる所へ入れ直す
 */
function placeTweets(db: Database.Database, entry: Entry): void {
  interface Placed { id: string; rowid: number; parent_id: string | null; created_at: string }
  const was = new Map(entry.order.map((id, index) => [id, index]))
  const now = db.prepare('SELECT rowid, id, parent_id, created_at FROM Tweets WHERE thread_id = ? ORDER BY rowid').all(entry.rows[0].row.thread_id) as Placed[]
  const order = [...now]
  const ids = new Set(entry.rows.filter((item) => item.table === 'Tweets').map((item) => item.row.id as string))
  for (const item of now.filter(({ id }) => ids.has(id)).sort((a, b) => was.get(a.id)! - was.get(b.id)!)) {
    const siblings = order.filter((other) => other !== item && other.parent_id === item.parent_id)
    // 消したときに並んでいなかった返信（そのあとに書いた分や、先に消してあった分）とは、書いた時刻で比べる
    const isLater = (other: Placed): boolean => was.has(other.id) ? was.get(other.id)! > was.get(item.id)! : other.created_at > item.created_at
    const before = Math.max(...order.flatMap((other, index) => other.id === item.parent_id || (siblings.includes(other) && !isLater(other)) ? [index] : []), -1)
    // 返信先より前に残っている分は、まだ入れ直していない（このあと順に入れ直す）
    const after = order.findIndex((other, index) => index > before && siblings.includes(other) && isLater(other))
    const at = order.indexOf(item)
    if (at > before && (after < 0 || at < after)) continue
    order.splice(at, 1)
    order.splice(after < 0 ? order.length : after - (at < after ? 1 : 0), 0, item)
  }
  if (order.every((item, index) => item === now[index])) return
  const move = db.prepare('UPDATE Tweets SET rowid = ? WHERE id = ?')
  order.forEach((item, index) => move.run(-1 - index, item.id))
  order.forEach((item, index) => move.run(now[index].rowid, item.id))
}
