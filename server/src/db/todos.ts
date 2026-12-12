import { assertAssignableUser } from './users'
import crypto from 'crypto'
import { assertCanMakePersonal, isPersonalTodo } from './todo-access'
import { stopTimer } from './timer'
import HolidayJp from '@holiday-jp/holiday_jp'
import { getDb } from './connection'
import { assertExpectedValues } from '../shared/todo-update-guard'
import { dependencyCascadeOrder } from '../shared/dependency-order'
import { isTodoRecurrence, nextRecurrenceDateKey, normalizeTodoRecurrence, type TodoRecurrence } from '../shared/todo-recurrence'
import {
  addDays,
  clampDependencyLagDays,
  getNormalizedTodoBar,
  getTodoDurationDays,
  normalizeDateKey,
  parseDateKey
} from './helpers'
import type { CreateTodoInput, Todo, TodoCoAssignee, TodoDependency, UpdateTodoInput } from './types'

const TODO_SELECT = `
  SELECT t.*, (t.personal_owner_id IS NOT NULL) AS is_personal,
         c.name AS category_name, c.color AS category_color,
         u.display_name AS assignee_name, u.color AS assignee_color
  FROM Todos t
  LEFT JOIN Categories c ON t.category_id = c.id
  LEFT JOIN Users u ON t.assignee_id = u.id
`

// サブ担当を todo にぶら下げる。一覧は全件分を一括で引いて JS 側でグループ化する
function attachCoAssignees(todos: Todo[]): Todo[] {
  if (todos.length === 0) return todos
  const rows = getDb()
    .prepare(
      `SELECT ca.todo_id, ca.user_id, u.display_name, u.color
       FROM TodoCoAssignees ca
       JOIN Users u ON ca.user_id = u.id
       ORDER BY u.display_name ASC`
    )
    .all() as Array<TodoCoAssignee & { todo_id: string }>

  const byTodo = new Map<string, TodoCoAssignee[]>()
  for (const { todo_id, ...coAssignee } of rows) {
    const list = byTodo.get(todo_id)
    if (list) list.push(coAssignee)
    else byTodo.set(todo_id, [coAssignee])
  }
  for (const todo of todos) todo.co_assignees = byTodo.get(todo.id) ?? []
  return todos
}

export function getAllTodos(): Todo[] {
  return attachCoAssignees(
    getDb()
      .prepare(`${TODO_SELECT} WHERE t.status != 'archived' OR t.archived_at IS NOT NULL ORDER BY t.created_at DESC`)
      .all() as Todo[]
  )
}

export function getTodoById(id: string): Todo {
  const todo = getDb().prepare(`${TODO_SELECT} WHERE t.id = ?`).get(id) as Todo
  if (todo) {
    todo.co_assignees = getDb()
      .prepare(
        `SELECT ca.user_id, u.display_name, u.color
         FROM TodoCoAssignees ca
         JOIN Users u ON ca.user_id = u.id
         WHERE ca.todo_id = ?
         ORDER BY u.display_name ASC`
      )
      .all(id) as TodoCoAssignee[]
  }
  return todo
}

function replaceCoAssignees(todoId: string, userIds: string[], now: string): void {
  for (const id of userIds) assertAssignableUser(id)
  const db = getDb()
  db.prepare('DELETE FROM TodoCoAssignees WHERE todo_id = ?').run(todoId)
  const insert = db.prepare(
    'INSERT OR IGNORE INTO TodoCoAssignees (todo_id, user_id, created_at) VALUES (?, ?, ?)'
  )
  for (const userId of userIds) {
    if (userId) insert.run(todoId, userId, now)
  }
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
    recurrence: todo.recurrence,
    recurrence_copy_subtasks: todo.recurrence_copy_subtasks ? '1' : '0',
    list_mode: todo.list_mode ? '1' : '0',
    is_personal: todo.is_personal ? '1' : '0',
    co_assignees: (todo.co_assignees ?? []).map((assignee) => assignee.display_name).sort().join('、')
  }
}

function recordTodoChanges(
  before: Todo, after: Todo, userId: string | null, createdAt: string,
  operationId: string = crypto.randomUUID(), reason: 'direct' | 'dependency' | 'subtask' = 'direct'
): void {
  const beforeValues = todoChangeSnapshot(before)
  const afterValues = todoChangeSnapshot(after)
  const insert = getDb().prepare(
    `INSERT INTO TodoChangeLogs (id, todo_id, user_id, field, old_value, new_value, created_at, operation_id, change_reason)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
  for (const field of Object.keys(afterValues)) {
    if (beforeValues[field] === afterValues[field]) continue
    insert.run(crypto.randomUUID(), after.id, userId, field, beforeValues[field], afterValues[field], createdAt, operationId, reason)
  }
}

function applyTodoUpdate(id: string, data: UpdateTodoInput, updatedAt: string): void {
  const fields: string[] = ['updated_at = ?']
  const values: unknown[] = [updatedAt]

  if (data.title !== undefined) { fields.push('title = ?'); values.push(data.title) }
  if (data.description !== undefined) { fields.push('description = ?'); values.push(data.description) }
  if (data.memo !== undefined) { fields.push('memo = ?'); values.push(data.memo) }
  if (data.category_id !== undefined) { fields.push('category_id = ?'); values.push(data.category_id) }
  if (data.assignee_id !== undefined) { fields.push('assignee_id = ?'); values.push(data.assignee_id) }
  if (data.status !== undefined) {
    fields.push('status = ?')
    values.push(data.status)
    if (data.status === 'on_hold') {
      fields.push("on_hold_since = CASE WHEN status = 'on_hold' THEN on_hold_since ELSE COALESCE(on_hold_since, ?) END")
      values.push(updatedAt)
    } else if (data.status !== 'archived') {
      fields.push('on_hold_since = NULL')
    }
    if (data.status === 'done') {
      fields.push('completed_at = COALESCE(completed_at, ?)')
      values.push(updatedAt)
    } else {
      fields.push('completed_at = NULL')
    }
  }
  if (data.priority !== undefined) { fields.push('priority = ?'); values.push(data.priority) }
  if (data.progress !== undefined) {
    fields.push('progress = ?'); values.push(data.progress)
    // 進捗100%で自動完了（status を明示指定しておらず、保留中ではない時のみ）。
    // updateTodo 側が done 遷移を検知して繰り返し次回分も生成する。
    if (data.status === undefined && data.progress >= 100 && getTodoById(id).status !== 'on_hold') {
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
  if (data.recurrence_copy_subtasks !== undefined) { fields.push('recurrence_copy_subtasks = ?'); values.push(data.recurrence_copy_subtasks ? 1 : 0) }
  if (data.recurrence_skip_weekends !== undefined) { fields.push('recurrence_skip_weekends = ?'); values.push(data.recurrence_skip_weekends ? 1 : 0) }
  if (data.recurrence_skip_holidays !== undefined) { fields.push('recurrence_skip_holidays = ?'); values.push(data.recurrence_skip_holidays ? 1 : 0) }

  values.push(id)
  getDb().prepare(`UPDATE Todos SET ${fields.join(', ')} WHERE id = ?`).run(...values)
}

function getMaxSubTaskDueDate(todoId: string): string | null {
  const row = getDb().prepare(
    'SELECT MAX(due_date) AS max_due_date FROM SubTasks WHERE todo_id = ? AND due_date IS NOT NULL'
  ).get(todoId) as { max_due_date: string | null }
  return normalizeDateKey(row.max_due_date)
}

function keepTodoDueDateAfterSubTasks(id: string, data: UpdateTodoInput, listMode: boolean): UpdateTodoInput {
  if (data.due_date === undefined || listMode) return data
  const maxSubTaskDueDate = getMaxSubTaskDueDate(id)
  const requestedDueDate = normalizeDateKey(data.due_date)
  if (!maxSubTaskDueDate || (requestedDueDate && requestedDueDate >= maxSubTaskDueDate)) return data
  return { ...data, due_date: maxSubTaskDueDate }
}

// 日程が動いたときだけ変更前のタスクを返し、連動した変更の記録に使う。
function shiftTodoToStart(todoId: string, nextStartDate: string, updatedAt: string): Todo | null {
  const current = getTodoById(todoId)
  if (current.list_mode) return shiftListToStart(current, nextStartDate, updatedAt)
  const currentBar = getNormalizedTodoBar(current)

  if (!currentBar) {
    const maxSubTaskDueDate = getMaxSubTaskDueDate(todoId)
    const nextEndDate = maxSubTaskDueDate && maxSubTaskDueDate > nextStartDate ? maxSubTaskDueDate : nextStartDate
    applyTodoUpdate(todoId, { start_date: nextStartDate, due_date: nextEndDate }, updatedAt)
    return current
  }

  if (currentBar.startDate === nextStartDate) return null

  const durationDays = getTodoDurationDays(current)
  const calculatedEndDate = addDays(nextStartDate, durationDays)
  const maxSubTaskDueDate = getMaxSubTaskDueDate(todoId)
  const nextEndDate = maxSubTaskDueDate && maxSubTaskDueDate > calculatedEndDate ? maxSubTaskDueDate : calculatedEndDate
  applyTodoUpdate(todoId, { start_date: nextStartDate, due_date: nextEndDate }, updatedAt)
  return current
}

/**
 * ToDoリストの依存関係の再計算。期限のないリストは開始日だけずらし、期限を入れない。
 * 期限のあるリストは期間を保ってずらす（項目の期限に合わせて延ばしはしない）
 */
function shiftListToStart(current: Todo, nextStartDate: string, updatedAt: string): Todo | null {
  const currentBar = getNormalizedTodoBar(current)
  if (!normalizeDateKey(current.due_date)) {
    if (normalizeDateKey(current.start_date) === nextStartDate) return null
    applyTodoUpdate(current.id, { start_date: nextStartDate }, updatedAt)
    return current
  }
  if (currentBar && currentBar.startDate === nextStartDate) return null
  const nextEndDate = addDays(nextStartDate, getTodoDurationDays(current))
  applyTodoUpdate(current.id, { start_date: nextStartDate, due_date: nextEndDate }, updatedAt)
  return current
}

function enforcePredecessorConstraints(todoId: string, updatedAt: string): Todo | null {
  const predecessorRows = getDb()
    .prepare('SELECT predecessor_todo_id, lag_days FROM TodoDependencies WHERE successor_todo_id = ? ORDER BY created_at ASC')
    .all(todoId) as Array<{ predecessor_todo_id: string; lag_days: number }>

  let requiredStart: string | null = null
  for (const row of predecessorRows) {
    const predecessorBar = getNormalizedTodoBar(getTodoById(row.predecessor_todo_id))
    if (!predecessorBar) continue
    const candidate = addDays(predecessorBar.endDate, 1 + clampDependencyLagDays(row.lag_days))
    if (!requiredStart || candidate > requiredStart) requiredStart = candidate
  }

  if (!requiredStart) return null
  return shiftTodoToStart(todoId, requiredStart, updatedAt)
}

function resolveDependencyCascade(todoId: string, updatedAt: string, userId: string | null, editOperationId?: string): void {
  const operationId = editOperationId ?? crypto.randomUUID()
  const edges = getDb().prepare('SELECT predecessor_todo_id, successor_todo_id FROM TodoDependencies ORDER BY created_at ASC')
    .all() as Array<{ predecessor_todo_id: string; successor_todo_id: string }>
  for (const id of dependencyCascadeOrder(todoId, edges)) {
    const before = enforcePredecessorConstraints(id, updatedAt)
    // 直接編集した起点は updateTodo で補正後の最終値との差だけを記録する。
    // 依存関係を編集したときは、最初の後続も連動の対象。
    if (before && !(editOperationId && id === todoId)) {
      recordTodoChanges(before, getTodoById(id), userId, updatedAt, operationId, 'dependency')
    }
  }
}

function dependencyCreatesCycle(predecessorTodoId: string, successorTodoId: string): boolean {
  const queue = [successorTodoId]
  const visited = new Set<string>()

  while (queue.length > 0) {
    const current = queue.shift()!
    if (current === predecessorTodoId) return true
    if (visited.has(current)) continue
    visited.add(current)

    const nextRows = getDb()
      .prepare('SELECT successor_todo_id FROM TodoDependencies WHERE predecessor_todo_id = ?')
      .all(current) as Array<{ successor_todo_id: string }>
    for (const row of nextRows) queue.push(row.successor_todo_id)
  }

  return false
}

export function createTodo(data: CreateTodoInput, createdByUserId: string | null = null): Todo {
  const owner = data.is_personal ? createdByUserId : null
  if (data.is_personal && !owner) throw new Error('自分だけのタスクには持ち主が必要です')
  assertAssignableUser(owner ?? data.assignee_id)
  const db = getDb()
  const id = crypto.randomUUID()
  const now = new Date().toISOString()
  const status = data.status ?? 'not_started'
  const listMode = data.list_mode ? 1 : 0
  const startDate = normalizeDateKey(data.start_date)
  // ToDoリストは繰り返し（次回分の作成）を持たない。期限はなしでもよい
  const dueDate = normalizeDateKey(data.due_date)
  const minOrder = (db.prepare('SELECT COALESCE(MIN(sort_order), 0) AS m FROM Todos').get() as { m: number }).m
  db.prepare(
    `INSERT INTO Todos (id, title, description, memo, category_id, assignee_id, created_by, status, priority, progress, start_date, due_date, sort_order, recurrence, recurrence_copy_subtasks, recurrence_skip_weekends, recurrence_skip_holidays, list_mode, created_at, updated_at, completed_at, on_hold_since, personal_owner_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    data.title,
    data.description ?? '',
    data.memo ?? '',
    data.category_id ?? null,
    owner ?? data.assignee_id ?? null,
    createdByUserId,
    status,
    data.priority ?? 3,
    data.progress ?? 0,
    startDate,
    dueDate,
    minOrder - 1,
    listMode ? null : normalizeTodoRecurrence(data.recurrence),
    data.recurrence_copy_subtasks ? 1 : 0,
    data.recurrence_skip_weekends ? 1 : 0,
    data.recurrence_skip_holidays ? 1 : 0,
    listMode,
    now,
    now,
    status === 'done' ? now : null,
    status === 'on_hold' ? now : null,
    owner
  )
  return getTodoById(id)
}

export function reorderTodos(orderedIds: string[]): void {
  const db = getDb()
  const upd = db.prepare('UPDATE Todos SET sort_order = ? WHERE id = ?')
  db.transaction(() => { orderedIds.forEach((id, i) => upd.run(i, id)) })()
}

// ─── Recurrence ───────────────────────────────────────────────

// 毎月・毎年はその月にない日を末日に丸める（1/31 の次を 3/3 にしない、2/29 の次の年は 2/28）
function shiftRecurrenceDate(value: string | null, recurrence: TodoRecurrence): string | null {
  const dateKey = normalizeDateKey(value)
  return dateKey ? nextRecurrenceDateKey(dateKey, recurrence) : null
}

// 土日・祝日をスキップする設定に応じて、候補日が有効な日になるまで1日ずつ進める
function applySkipRules(
  dateKey: string | null,
  skipWeekends: boolean,
  skipHolidays: boolean
): string | null {
  if (!dateKey) return null
  if (!skipWeekends && !skipHolidays) return dateKey

  let result = dateKey
  while (true) {
    const day = parseDateKey(result).getDay()
    const isWeekend = day === 0 || day === 6
    const isHoliday = skipHolidays && HolidayJp.isHoliday(parseDateKey(result))
    if (!(skipWeekends && isWeekend) && !isHoliday) break
    result = addDays(result, 1)
  }
  return result
}

// 完了した繰り返しタスクの次回分を作成する。recurrence_copy_subtasks が
// 立っていればサブタスクも未完了状態・日付シフトつきで複製する。
function spawnNextRecurrence(source: Todo): void {
  const recurrence = source.recurrence
  // 知らない値（新しい版で増えた選択肢など）の次回分は作らない
  if (!isTodoRecurrence(recurrence)) return

  const skipWeekends = !!source.recurrence_skip_weekends
  const skipHolidays = !!source.recurrence_skip_holidays
  const shiftAndSkip = (value: string | null): string | null =>
    applySkipRules(shiftRecurrenceDate(value, recurrence), skipWeekends, skipHolidays)
  const nextStartDate = shiftAndSkip(source.start_date)
  const nextDueDate = shiftAndSkip(source.due_date)

  // 完了を取り消してもう一度完了にしたときなどに、同じ次回分を重ねて作らない。
  // 次回分は元のタスクより後に追加され（rowid が大きい）、名前・繰り返し・日程が同じ（日程がなければ名前と繰り返しで見る）
  const alreadySpawned = getDb().prepare(
    `SELECT 1 FROM Todos
     WHERE rowid > (SELECT rowid FROM Todos WHERE id = ?) AND title = ? AND recurrence = ?
       AND COALESCE(substr(start_date, 1, 10), '') = ? AND COALESCE(substr(due_date, 1, 10), '') = ?
       AND personal_owner_id IS ?
     LIMIT 1`
  ).get(source.id, source.title, recurrence, nextStartDate ?? '', nextDueDate ?? '', source.personal_owner_id ?? null)
  if (alreadySpawned) return

  const next = createTodo(
    {
      title: source.title,
      description: source.description,
      memo: source.memo,
      category_id: source.category_id,
      assignee_id: source.assignee_id,
      is_personal: source.is_personal,
      priority: source.priority,
      start_date: nextStartDate,
      due_date: nextDueDate,
      recurrence,
      recurrence_copy_subtasks: source.recurrence_copy_subtasks,
      recurrence_skip_weekends: source.recurrence_skip_weekends,
      recurrence_skip_holidays: source.recurrence_skip_holidays
    },
    source.personal_owner_id ?? source.created_by
  )

  if (source.legacy_excluded) {
    getDb().prepare('UPDATE Todos SET legacy_excluded = 1 WHERE id = ?').run(next.id)
  }

  // サブ担当も次回分へ引き継ぐ
  const coAssignees = source.co_assignees ?? []
  if (coAssignees.length > 0) {
    replaceCoAssignees(next.id, coAssignees.map((c) => c.user_id), new Date().toISOString())
  }

  if (source.recurrence_copy_subtasks) {
    const db = getDb()
    const now = new Date().toISOString()
    // 追加した人はタスク本体（created_by）と同じく元のサブタスクから引き継ぐ
    const insert = db.prepare(
      'INSERT INTO SubTasks (id, todo_id, title, description, assignee_id, start_date, due_date, progress, done, completed_at, sort_order, created_at, created_by, recurrence, recurrence_workdays, recurrence_day) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, NULL, ?, ?, ?, ?, ?, ?)'
    )
    const subTasks = db
      .prepare('SELECT * FROM SubTasks WHERE todo_id = ? ORDER BY sort_order ASC, created_at ASC')
      .all(source.id) as Array<{ title: string; description: string | null; assignee_id: string | null; start_date: string | null; due_date: string | null; sort_order: number; created_by: string | null; recurrence: string | null; recurrence_workdays: number; recurrence_day: number | null }>
    for (const sub of subTasks) {
      insert.run(
        crypto.randomUUID(),
        next.id,
        sub.title,
        sub.description ?? '',
        sub.assignee_id,
        shiftAndSkip(sub.start_date),
        shiftAndSkip(sub.due_date),
        sub.sort_order,
        now,
        sub.created_by ?? null,
        sub.recurrence ?? null,
        sub.recurrence_workdays ? 1 : 0,
        sub.recurrence_day ?? null
      )
    }
  }
}

export function updateTodo(id: string, data: UpdateTodoInput, changedByUserId: string | null = null, subTaskOperationId?: string): Todo {
  assertAssignableUser(data.assignee_id)
  const db = getDb()
  const now = new Date().toISOString()
  db.transaction(() => {
    const before = getTodoById(id)
    if (!before) throw new Error('タスクが見つかりません。再読み込みしてください')
    assertExpectedValues(before, data)
    const owner = data.is_personal === undefined ? before.personal_owner_id : data.is_personal ? before.personal_owner_id ?? changedByUserId : null
    if (data.is_personal && !owner) throw new Error('自分だけのタスクには持ち主が必要です')
    if (owner) {
      if (!before.personal_owner_id) {
        if (before.assignee_id && before.assignee_id !== owner) throw new Error('他のメンバーの担当タスクは自分だけに変更できません')
        assertCanMakePersonal(id, owner)
        db.prepare('DELETE FROM TodoSubscriptions WHERE todo_id = ? AND user_id <> ?').run(id, owner)
        db.prepare('DELETE FROM Notifications WHERE todo_id = ? AND user_id <> ?').run(id, owner)
      }
      if (data.co_assignee_ids?.length || (data.assignee_id && data.assignee_id !== owner)) throw new Error('自分だけのタスクには他の担当者を付けられません')
      data = { ...data, assignee_id: owner }
    }
    if (data.is_personal !== undefined) db.prepare('UPDATE Todos SET personal_owner_id = ?, legacy_excluded = 0 WHERE id = ?').run(owner ?? null, id)
    const listMode = data.list_mode !== undefined ? Boolean(data.list_mode) : Boolean(before.list_mode)
    // ToDoリストにするときは、繰り返し（次回分の作成）を外す。期限はそのまま（なしにするかは画面で選ぶ）
    const listModeData: UpdateTodoInput = data.list_mode && !before.list_mode ? { ...data, recurrence: null } : data
    const constrainedData = keepTodoDueDateAfterSubTasks(id, listModeData, listMode)
    applyTodoUpdate(id, constrainedData, now)
    if (constrainedData.status === 'on_hold') {
      const running = db.prepare('SELECT user_id FROM RunningState WHERE todo_id = ?').all(id) as Array<{ user_id: string }>
      for (const row of running) stopTimer(row.user_id, 'タスクを保留しました')
    }
    if (constrainedData.co_assignee_ids !== undefined) {
      replaceCoAssignees(id, constrainedData.co_assignee_ids, now)
    }
    if (before.list_mode && data.list_mode !== undefined && !data.list_mode) {
      db.prepare('UPDATE SubTasks SET recurrence = NULL, recurrence_workdays = 0, recurrence_day = NULL WHERE todo_id = ?').run(id)
    }
    const operationId = subTaskOperationId ?? crypto.randomUUID()
    resolveDependencyCascade(id, now, changedByUserId, operationId)
    const updated = getTodoById(id)
    recordTodoChanges(before, updated, changedByUserId, now, operationId, subTaskOperationId ? 'subtask' : 'direct')
    if (before.status !== 'done' && updated.status === 'done' && updated.recurrence && !updated.list_mode) {
      spawnNextRecurrence(updated)
    }
  })()
  return getTodoById(id)
}

/** サブタスクの期限に合わせて親タスクの期限を延ばす。変更履歴はサブタスクを操作した人の変更として残す */
export function syncTodoDueDateWithSubTasks(todoId: string, changedByUserId: string | null = null, operationId: string = crypto.randomUUID()): string | null {
  const maxSubTaskDueDate = getMaxSubTaskDueDate(todoId)
  if (!maxSubTaskDueDate) return null

  const todo = getTodoById(todoId)
  // ToDoリストの期限はリストそのものの期限なので、項目の期限に合わせて延ばさない
  if (todo.list_mode) return null
  const normalizedTodoDueDate = normalizeDateKey(todo.due_date)
  if (normalizedTodoDueDate && normalizedTodoDueDate >= maxSubTaskDueDate) return null

  updateTodo(todoId, { due_date: maxSubTaskDueDate }, changedByUserId, operationId)
  return maxSubTaskDueDate
}

export function archiveTodo(id: string, changedByUserId: string | null = null): void {
  const db = getDb()
  const now = new Date().toISOString()
  const before = getTodoById(id)
  db.transaction(() => {
    db.prepare("UPDATE Todos SET status = 'archived', archived_at = ?, updated_at = ? WHERE id = ?").run(now, now, id)
    recordTodoChanges(before, getTodoById(id), changedByUserId, now)
  })()
}

export function unarchiveTodo(id: string, changedByUserId: string | null = null, restoreStatus: 'not_started' | 'active' | 'on_hold' | 'done' = 'active'): void {
  const db = getDb()
  const now = new Date().toISOString()
  const before = getTodoById(id)
  db.transaction(() => {
    db.prepare("UPDATE Todos SET status = ?, archived_at = NULL, completed_at = CASE WHEN ? = 'done' THEN completed_at ELSE NULL END, on_hold_since = CASE WHEN ? = 'on_hold' THEN COALESCE(on_hold_since, ?) ELSE NULL END, updated_at = ? WHERE id = ?").run(restoreStatus, restoreStatus, restoreStatus, now, now, id)
    recordTodoChanges(before, getTodoById(id), changedByUserId, now)
  })()
}

export function deleteTodo(id: string): void {
  const db = getDb()
  db.transaction(() => {
    db.prepare('DELETE FROM TodoDependencies WHERE predecessor_todo_id = ? OR successor_todo_id = ?').run(id, id)
    db.prepare('DELETE FROM WorkLogs WHERE todo_id = ?').run(id)
    db.prepare('DELETE FROM RunningState WHERE todo_id = ?').run(id)
    db.prepare('DELETE FROM SubTasks WHERE todo_id = ?').run(id)
    db.prepare('DELETE FROM TodoCoAssignees WHERE todo_id = ?').run(id)
    db.prepare('DELETE FROM Todos WHERE id = ?').run(id)
  })()
}

// ─── Dependencies ─────────────────────────────────────────────

export function getAllTodoDependencies(): TodoDependency[] {
  return getDb()
    .prepare('SELECT * FROM TodoDependencies ORDER BY created_at ASC')
    .all() as TodoDependency[]
}

export function createTodoDependency(predecessorTodoId: string, successorTodoId: string, lagDays = 0, userId: string | null = null): TodoDependency {
  if (isPersonalTodo(predecessorTodoId) || isPersonalTodo(successorTodoId)) throw new Error('自分だけのタスクには依存関係を付けられません')
  const db = getDb()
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
    resolveDependencyCascade(successorTodoId, now, userId)
  })()

  return db.prepare('SELECT * FROM TodoDependencies WHERE id = ?').get(id) as TodoDependency
}

export function updateTodoDependency(id: string, lagDays: number, userId: string | null = null): TodoDependency {
  const db = getDb()
  const current = db.prepare('SELECT * FROM TodoDependencies WHERE id = ?').get(id) as TodoDependency | undefined
  if (!current) {
    throw new Error('依存関係が見つかりません')
  }

  const now = new Date().toISOString()
  const normalizedLagDays = clampDependencyLagDays(lagDays)
  db.transaction(() => {
    db.prepare('UPDATE TodoDependencies SET lag_days = ? WHERE id = ?').run(normalizedLagDays, id)
    resolveDependencyCascade(current.successor_todo_id, now, userId)
  })()

  return db.prepare('SELECT * FROM TodoDependencies WHERE id = ?').get(id) as TodoDependency
}

export function deleteTodoDependency(id: string, userId: string | null = null): void {
  const db = getDb()
  const current = db.prepare('SELECT * FROM TodoDependencies WHERE id = ?').get(id) as TodoDependency | undefined
  if (!current) return

  const now = new Date().toISOString()
  db.transaction(() => {
    db.prepare('DELETE FROM TodoDependencies WHERE id = ?').run(id)
    resolveDependencyCascade(current.successor_todo_id, now, userId)
  })()
}
