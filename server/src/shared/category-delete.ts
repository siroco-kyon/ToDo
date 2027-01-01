import type Database from 'better-sqlite3'

interface Category {
  id: string; name: string; color: string; description: string | null
  sort_order: number | null; is_private: number; created_at: string
}

// 「元に戻す」のための控え。アプリ（サーバー）が動いているあいだだけ持つ
const deleted = new Map<string, { category: Category; todoIds: string[] }>()

/** カテゴリを消し、付いていたタスクを未分類にする */
export function deleteCategoryIn(db: Database.Database, id: string): void {
  db.transaction(() => {
    const category = db.prepare('SELECT * FROM Categories WHERE id = ?').get(id) as Category | undefined
    if (!category) return
    const todos = db.prepare('SELECT id FROM Todos WHERE category_id = ?').all(id) as Array<{ id: string }>
    db.prepare('UPDATE Todos SET category_id = NULL WHERE category_id = ?').run(id)
    db.prepare('DELETE FROM Categories WHERE id = ?').run(id)
    deleted.set(id, { category, todoIds: todos.map((todo) => todo.id) })
  })()
}

/** 消したカテゴリを同じ ID・並びで作り直し、まだ未分類のタスクに付け直す（消したあとで選び直したタスクは、そのままにする） */
export function restoreCategoryIn(db: Database.Database, id: string): void {
  // 「元に戻す」を二度押したときなど、もう戻っていれば何もしない
  if (db.prepare('SELECT 1 FROM Categories WHERE id = ?').get(id)) return
  const entry = deleted.get(id)
  if (!entry) throw new Error('元に戻せませんでした。カテゴリを作り直してください')
  const { category, todoIds } = entry
  db.transaction(() => {
    if (db.prepare('SELECT 1 FROM Categories WHERE name = ?').get(category.name)) {
      throw new Error(`「${category.name}」という名前のカテゴリが新しく作られているため、元に戻せません`)
    }
    db.prepare('INSERT INTO Categories (id, name, color, description, sort_order, is_private, created_at) VALUES (@id, @name, @color, @description, @sort_order, @is_private, @created_at)').run(category)
    const attach = db.prepare('UPDATE Todos SET category_id = ? WHERE id = ? AND category_id IS NULL')
    for (const todoId of todoIds) attach.run(id, todoId)
  })()
  deleted.delete(id)
}
