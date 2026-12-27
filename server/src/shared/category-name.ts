import type Database from 'better-sqlite3'

export function checkCategoryName(db: Database.Database, name: string, editingId: string | null = null): void {
  if (db.prepare('SELECT 1 FROM Categories WHERE name = ? AND id IS NOT ?').get(name, editingId)) {
    throw new Error('同じ名前のカテゴリがあります。別の名前を入力してください')
  }
}
