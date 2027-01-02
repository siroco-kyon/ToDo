import type Database from 'better-sqlite3'
import { checkCategoryName } from './category-name'
import { assertExpectedValues } from './todo-update-guard'

export interface UpdateCategoryInput {
  name?: string
  color?: string
  description?: string
  /** 変えた欄の、編集を始めたときの値。ほかの人が先に同じ欄を変えていたら断る */
  expected_values?: Record<string, unknown>
}

/** 送られた欄だけを書き換える。送られていない欄は今の値のまま（ほかの人の変更を、古い画面の中身に戻さない） */
export function updateCategoryIn(db: Database.Database, id: string, data: UpdateCategoryInput): void {
  db.transaction(() => {
    const current = db.prepare('SELECT * FROM Categories WHERE id = ?').get(id) as object | undefined
    if (!current) throw new Error('このカテゴリは、ほかの人か別の画面で削除されています')
    assertExpectedValues(current, data, 'category')
    if (data.name !== undefined) checkCategoryName(db, data.name, id)
    db.prepare('UPDATE Categories SET name = COALESCE(?, name), color = COALESCE(?, color), description = COALESCE(?, description) WHERE id = ?')
      .run(data.name ?? null, data.color ?? null, data.description ?? null, id)
  })()
}
