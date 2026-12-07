import Database from 'better-sqlite3'
import { DB_PATH } from '../config'
import { assertCanMakePersonal } from '../db/todo-access'

const args = process.argv.slice(2)
const apply = args.includes('--apply')
const keepShared = new Set<string>()
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--apply') continue
  if (args[i] !== '--keep-shared' || !args[i + 1] || args[i + 1].startsWith('--')) {
    throw new Error('使い方: migrate:personal-todos [--apply] [--keep-shared タスクID]')
  }
  keepShared.add(args[++i])
}
const db = new Database(DB_PATH, { readonly: !apply, fileMustExist: true })
const results = db.transaction(() => {
  const candidates = db.prepare(`SELECT t.id, t.title, COALESCE(t.assignee_id, t.created_by) AS owner
    FROM Todos t
    WHERE t.legacy_excluded = 1 AND t.personal_owner_id IS NULL ORDER BY t.id`).all() as Array<{
      id: string; title: string; owner: string | null
    }>
  for (const id of keepShared) {
    if (!candidates.some((candidate) => candidate.id === id)) throw new Error(`移行確認中のタスクが見つかりません: ${id}`)
  }
  return candidates.map((candidate) => {
    const { id, owner } = candidate
    if (keepShared.has(id)) {
      if (apply) db.prepare('UPDATE Todos SET legacy_excluded = 0 WHERE id = ?').run(id)
      return { ...candidate, action: apply ? '共有・集計対象に設定済み' : '共有・集計対象に設定予定' }
    }
    if (!owner || !db.prepare('SELECT 1 FROM Users WHERE id = ? AND is_active = 1').get(owner)) {
      return { ...candidate, action: '共有のまま（集計外を維持）', reason: '持ち主を特定できません' }
    }
    try { assertCanMakePersonal(id, owner, db) }
    catch (error) {
      return { ...candidate, action: '共有のまま（集計外を維持）', reason: error instanceof Error ? error.message : String(error) }
    }
    if (apply) {
      db.prepare('UPDATE Todos SET personal_owner_id = ?, assignee_id = ?, legacy_excluded = 0 WHERE id = ?').run(owner, owner, id)
      db.prepare('DELETE FROM TodoSubscriptions WHERE todo_id = ? AND user_id <> ?').run(id, owner)
      db.prepare('DELETE FROM Notifications WHERE todo_id = ? AND user_id <> ?').run(id, owner)
    }
    return { ...candidate, action: apply ? '移行済み' : '移行予定' }
  })
})()
console.log(JSON.stringify(results, null, 2))
db.close()
