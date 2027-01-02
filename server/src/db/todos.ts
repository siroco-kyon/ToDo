import { recurrenceDates, recurrenceOffDays, recurringCopyExists } from '../shared/recurrence-copy'
import { runBatch, type BatchRequest, type BatchPreview, type BatchUndo } from '../shared/batch'
import { copyUncheckedSteps, applyStepDecision } from '../shared/steps'
import { createSubTask,updateSubTask,deleteSubTask } from './subtasks'
import { assertAssignableUser } from './users'
import { nextReady, type ReadySuccessor } from '../shared/ready-successors'
import { notifyTaskState, touchNotified } from './task-events'
import crypto from 'crypto'
import { assertCanMakePersonal, isPersonalTodo } from './todo-access'
import { getRunningState, stopTimer } from './timer'
import { getDb } from './connection'
import { REQUEST_MISMATCH, requestedId } from '../shared/request-id'
import { assertDateInputs } from '../shared/date-key'
import { assertExpectedValues } from '../shared/todo-update-guard'
import { checkTodoInput } from '../shared/todo-input'
import { dueFromChildren, moveChildren, needsCascade, saveSchedule } from '../shared/save-schedule'
import { rememberSchedule } from '../shared/gantt-undo'
import { editedSchedule } from '../shared/schedule-restore'
import { restoredCompletedAt, assertStillArchived, statusBeforeArchive, stopNoteOf } from '../shared/completion'
import type { ScheduleImpact } from '../shared/schedule-impact'
import { basisBeforeEdit, isTodoRecurrence, normalizeTodoRecurrence } from '../shared/todo-recurrence'
import { activeRecurrenceRule, recurrenceRuleLabel, recurrenceRuleToSave } from '../shared/recurrence-rule'
import {
  clampDependencyLagDays,
  normalizeDateKey
} from './helpers'
import type { CreateTodoInput, Todo, TodoCoAssignee, TodoDependency, UpdateTodoInput } from './types'

const TODO_SELECT = `
  SELECT t.*, (t.personal_owner_id IS NOT NULL) AS is_personal,
         EXISTS(SELECT 1 FROM Users owner WHERE owner.id = t.personal_owner_id AND owner.deleted_at IS NOT NULL) AS personal_owner_deleted,
         c.name AS category_name, c.color AS category_color,
         u.display_name AS assignee_name, u.color AS assignee_color
  FROM Todos t
  LEFT JOIN Categories c ON t.category_id = c.id
  LEFT JOIN Users u ON t.assignee_id = u.id
`

// ガントや一括で主担当にした人がサブ担当にもいたら、二重に見せない（行は残す。担当を元に戻すと、サブ担当にも戻る）
const withoutAssignee = (coAssignees: TodoCoAssignee[], assigneeId: string | null): TodoCoAssignee[] =>
  coAssignees.filter((coAssignee) => coAssignee.user_id !== assigneeId)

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
  for (const todo of todos) todo.co_assignees = withoutAssignee(byTodo.get(todo.id) ?? [], todo.assignee_id)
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
    todo.co_assignees = withoutAssignee(getDb()
      .prepare(
        `SELECT ca.user_id, u.display_name, u.color
         FROM TodoCoAssignees ca
         JOIN Users u ON ca.user_id = u.id
         WHERE ca.todo_id = ?
         ORDER BY u.display_name ASC`
      )
      .all(id) as TodoCoAssignee[], todo.assignee_id)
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
  // まだ読んでいない期限の知らせは、終えた・延ばした・担当を外れたときに既読になる。受け取っていた人の未読の件数を、保存のあとに送り直す
  if (['status', 'due_date', 'assignee', 'co_assignees'].some((field) => beforeValues[field] !== afterValues[field])) {
    const waiting = getDb().prepare("SELECT 1 FROM Notifications WHERE user_id = ? AND read_at IS NULL AND type = 'task_due' AND todo_id = ? LIMIT 1")
    touchNotified([before.assignee_id, ...(before.co_assignees ?? []).map((row) => row.user_id)].filter((id): id is string => Boolean(id && waiting.get(id, after.id))))
  }
}

/** undoing は、前の日付に書き戻すとき（繰り返しの基準を、戻す前の日付で作らない） */
function applyTodoUpdate(id: string, data: UpdateTodoInput, updatedAt: string, undoing = false): void {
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
  if (!undoing && (data.start_date !== undefined || data.due_date !== undefined)) {
    const current = getTodoById(id)
    const basis = current.recurrence_rule ? basisBeforeEdit(current, {
      start_date: data.start_date === undefined ? current.start_date : data.start_date,
      due_date: data.due_date === undefined ? current.due_date : data.due_date
    }, recurrenceOffDays(getDb())) : null
    if (basis) { fields.push('recurrence_basis = ?'); values.push(basis) }
  }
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
  getDb().prepare(`UPDATE Todos SET ${fields.join(', ')} WHERE id = ?`).run(...values)
}

function getMaxSubTaskDueDate(todoId: string): string | null {
  const row = getDb().prepare(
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

function resolveDependencyCascade(todoId: string, updatedAt: string, userId: string | null, editOperationId?: string, drag?: UpdateTodoInput, saved?: Todo & { asked_due?: string | null }): ScheduleImpact {
  const operationId = editOperationId ?? crypto.randomUUID()
  const start_date = normalizeDateKey(drag?.start_date)
  const due_date = normalizeDateKey(drag?.due_date)
  if (drag && (!drag.gantt_schedule || typeof drag.gantt_schedule.move !== 'boolean' || (!start_date && !due_date))) {
    throw new Error('ガントの日程が不正です')
  }
  return saveSchedule(getDb(), todoId, getTodoById, getMaxSubTaskDueDate, (before, dates) => {
    applyTodoUpdate(before.id, dates, updatedAt)
    // 通常の編集では起点の履歴を updateTodo で記録する。
    if (editOperationId && before.id === todoId) return
    recordTodoChanges(before, getTodoById(before.id), userId, updatedAt, operationId, drag && before.id === todoId ? 'direct' : 'dependency')
  }, operationId, updatedAt, userId, drag?.gantt_schedule && { ...drag.gantt_schedule, start_date, due_date }, saved)
}

/** 「元に戻す」で、控えておいた日付を後続・サブタスクまでそのまま書く（連鎖は計算し直さない） */
export function restoreSchedule(impact: ScheduleImpact, userId: string | null): void {
  const now = new Date().toISOString()
  const operationId = crypto.randomUUID()
  for (const [index, { id, after }] of impact.tasks.entries()) {
    const before = getTodoById(id)
    applyTodoUpdate(id, after, now, true)
    recordTodoChanges(before, getTodoById(id), userId, now, operationId, index === 0 ? 'direct' : 'dependency')
  }
  moveChildren(getDb(), impact, operationId, now, userId)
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

/** onCreated は、新しく作ったときだけ呼ぶ（送り直しで前の1件を返したときは、担当に知らせ直さない） */
export function createTodo(data: CreateTodoInput, createdByUserId: string | null = null, onCreated?: (todo: Todo) => void): Todo {
  const id = requestedId(data.requestId)
  // サブ担当を含むテンプレートも一度で作る。担当が無効なら、親だけを残さない。
  const { todo, inserted } = getDb().transaction(() => {
    const posted = getTodoById(id) as Todo | undefined
    if (posted) {
      // そのあと誰かが変えていても、作った本人のものなら今の1件を返す
      if (posted.created_by !== createdByUserId || (posted.personal_owner_id && posted.personal_owner_id !== createdByUserId)) throw new Error(REQUEST_MISMATCH)
      return { todo: posted, inserted: false }
    }
    let todo = insertTodo(id, checkTodoInput(data, true), createdByUserId)
    if (data.co_assignee_ids?.length) {
      if (data.is_personal) throw new Error('自分だけのタスクには他の担当者を付けられません')
      replaceCoAssignees(todo.id, data.co_assignee_ids, todo.created_at)
      todo = getTodoById(todo.id)
    }
    // 完了で作ったときも、完了にしたときと同じく次回分を作る
    const nextId = todo.status === 'done' ? spawnNextRecurrence(todo) : undefined
    return { todo: nextId ? { ...todo, recurrence_created_id: nextId } : todo, inserted: true }
  })()
  if (inserted) onCreated?.(todo)
  return todo
}

function insertTodo(id: string, data: CreateTodoInput, createdByUserId: string | null): Todo {
  const owner = data.is_personal ? createdByUserId : null
  if (data.is_personal && !owner) throw new Error('自分だけのタスクには持ち主が必要です')
  assertAssignableUser(owner ?? data.assignee_id)
  assertDateInputs(data)
  const db = getDb()
  const now = new Date().toISOString()
  const status = data.status ?? 'not_started'
  const listMode = data.list_mode ? 1 : 0
  const startDate = normalizeDateKey(data.start_date)
  // ToDoリストは繰り返し（次回分の作成）を持たない。期限はなしでもよい
  const dueDate = normalizeDateKey(data.due_date)
  const minOrder = (db.prepare('SELECT COALESCE(MIN(sort_order), 0) AS m FROM Todos').get() as { m: number }).m
  db.prepare(
    `INSERT INTO Todos (recurrence_basis, id, title, description, memo, category_id, assignee_id, created_by, status, priority, progress, start_date, due_date, sort_order, recurrence, recurrence_rule, recurrence_copy_subtasks, recurrence_skip_weekends, recurrence_skip_holidays, list_mode, created_at, updated_at, completed_at, on_hold_since, personal_owner_id)
     VALUES ('{}', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
    listMode ? null : recurrenceRuleToSave(normalizeTodoRecurrence(data.recurrence), data.recurrence_rule),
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

// 作成元との対応と、休日・月末の補正前の基準も同じトランザクションで残す。
function spawnNextRecurrence(source: Todo): string | undefined {
  const recurrence = source.recurrence
  if (!isTodoRecurrence(recurrence)) return
  const calculate = recurrenceDates(source, recurrence, recurrenceOffDays(getDb()))
  const dates = calculate(source)
  if (recurringCopyExists(getDb(), true, source, recurrence, dates)) return

  const next = insertTodo(
    crypto.randomUUID(),
    {
      title: source.title,
      description: source.description,
      memo: source.memo,
      category_id: source.category_id,
      assignee_id: source.assignee_id,
      is_personal: source.is_personal,
      priority: source.priority,
      start_date: dates.start_date,
      due_date: dates.due_date,
      recurrence,
      recurrence_rule: activeRecurrenceRule(source) ? source.recurrence_rule : null,
      recurrence_copy_subtasks: source.recurrence_copy_subtasks,
      recurrence_skip_weekends: source.recurrence_skip_weekends,
      recurrence_skip_holidays: source.recurrence_skip_holidays
    },
    source.personal_owner_id ?? source.created_by
  )

  getDb().prepare('UPDATE Todos SET recurrence_source_id = ?, recurrence_basis = ? WHERE id = ?')
    .run(source.id, dates.recurrence_basis, next.id)
  if (source.legacy_excluded) {
    getDb().prepare('UPDATE Todos SET legacy_excluded = 1 WHERE id = ?').run(next.id)
  }

  // サブ担当も次回分へ引き継ぐ
  const coAssignees = source.co_assignees ?? []
  if (coAssignees.length > 0) {
    replaceCoAssignees(next.id, coAssignees.map((c) => c.user_id), new Date().toISOString())
  }

  if (source.recurrence_copy_subtasks) {
    const children = new Map<string, string>()
    const db = getDb()
    const now = new Date().toISOString()
    // 追加した人はタスク本体（created_by）と同じく元のサブタスクから引き継ぐ
    const insert = db.prepare(
      'INSERT INTO SubTasks (recurrence_basis, id, todo_id, title, description, assignee_id, start_date, due_date, progress, done, completed_at, sort_order, created_at, created_by, recurrence, recurrence_workdays, recurrence_day) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, NULL, ?, ?, ?, ?, ?, ?)'
    )
    const subTasks = db
      .prepare('SELECT * FROM SubTasks WHERE todo_id = ? ORDER BY sort_order ASC, created_at ASC')
      .all(source.id) as Array<{ id: string; recurrence_basis: string | null; title: string; description: string | null; assignee_id: string | null; start_date: string | null; due_date: string | null; sort_order: number; created_by: string | null; recurrence: string | null; recurrence_workdays: number; recurrence_day: number | null }>
    for (const sub of subTasks) {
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
        sub.created_by ?? null,
        sub.recurrence ?? null,
        sub.recurrence_workdays ? 1 : 0,
        sub.recurrence_day ?? null
      )
    }
    copyUncheckedSteps(db, source.id, next.id, children)
  }
  return next.id
}

/** 保存は済んでいるので、知らせを作れなくても止めない */
function tellTaskState(before: Todo, after: Todo, userId: string | null): ReadySuccessor[] {
  try {
    return notifyTaskState(before, after, userId)
  } catch (error) {
    console.error('Failed to notify task state', error)
    return []
  }
}

export function updateTodo(id: string, data: UpdateTodoInput, changedByUserId: string | null = null, subTaskOperationId?: string): Todo {
  data = checkTodoInput(data)
  assertAssignableUser(data.assignee_id)
  assertDateInputs(data)
  const db = getDb()
  const now = new Date().toISOString()
  let stoppedSeconds: number | undefined
  let scheduleUndoId: string | undefined
  let scheduleMovedCount: number | undefined
  const before = getTodoById(id)
  const createdId = db.transaction(() => {
    if (!before) throw new Error('タスクが見つかりません。再読み込みしてください')
    assertExpectedValues(before, data)
    if(data.stepDecision && (data.status==='done' || data.progress===100)) applyStepDecision(db,changedByUserId ?? '',id,null,data.stepDecision,{create:createSubTask,update:(key,patch)=>updateSubTask(key,patch,changedByUserId),remove:deleteSubTask})
    if (data.gantt_schedule !== undefined) {
      scheduleUndoId = rememberSchedule(db, changedByUserId ?? '', resolveDependencyCascade(id, now, changedByUserId, undefined, data))
      return
    }
    const owner = data.is_personal === undefined ? before.personal_owner_id : data.is_personal ? before.personal_owner_id ?? changedByUserId : null
    if (data.is_personal && !owner) throw new Error('自分だけのタスクには持ち主が必要です')
    if (owner) {
      if (!before.personal_owner_id) {
        if (before.assignee_id && before.assignee_id !== owner) throw new Error('他のメンバーの担当タスクは自分だけに変更できません')
        assertCanMakePersonal(id, owner)
        // 主担当にもなっている本人のサブ担当の行（画面には出していない）
        db.prepare('DELETE FROM TodoCoAssignees WHERE todo_id = ?').run(id)
        db.prepare('UPDATE DiscussionState SET responder=NULL WHERE note IN (SELECT id FROM ProgressNotes WHERE todo_id=?)').run(id)
        db.prepare('DELETE FROM TodoSubscriptions WHERE todo_id = ? AND user_id <> ?').run(id, owner)
        const gone = db.prepare('DELETE FROM Notifications WHERE (todo_id = ? OR cause_todo_id = ?) AND user_id <> ? RETURNING user_id').all(id, id, owner) as Array<{ user_id: string }>
        touchNotified(gone.map((row) => row.user_id))
      }
      if (data.co_assignee_ids?.length || (data.assignee_id && data.assignee_id !== owner)) throw new Error('自分だけのタスクには他の担当者を付けられません')
      data = { ...data, assignee_id: owner }
    }
    if (data.is_personal !== undefined) db.prepare('UPDATE Todos SET personal_owner_id = ?, legacy_excluded = 0 WHERE id = ?').run(owner ?? null, id)
    const listMode = data.list_mode !== undefined ? Boolean(data.list_mode) : Boolean(before.list_mode)
    // ToDoリストにするときは、繰り返し（次回分の作成）を外す。期限はそのまま（なしにするかは画面で選ぶ）
    const listModeData: UpdateTodoInput = data.list_mode && !before.list_mode ? { ...data, recurrence: null, recurrence_rule: null } : data
    const constrainedData = keepTodoDueDateAfterSubTasks(before, listModeData, listMode)
    applyTodoUpdate(id, constrainedData, now)
    if (constrainedData.status === 'on_hold') {
      const running = db.prepare('SELECT user_id FROM RunningState WHERE todo_id = ?').all(id) as Array<{ user_id: string }>
      for (const row of running) stopTimer(row.user_id, (row.user_id === changedByUserId && stopNoteOf(data)) || 'タスクを保留しました')
    }
    if (constrainedData.co_assignee_ids !== undefined) {
      replaceCoAssignees(id, constrainedData.co_assignee_ids, now)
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
      ? resolveDependencyCascade(id, now, changedByUserId, operationId, undefined, { ...before, asked_due: data.due_date })
      : { tasks: [], children: [] }
    const updated = getTodoById(id)
    if (!subTaskOperationId) {
      const moved = editedSchedule(before, updated, cascade)
      scheduleUndoId = rememberSchedule(db, changedByUserId ?? '', moved)
      // 日付を送っていないのに動いたとき（完了の取り消しなど）だけ、件数を知らせる
      // （ToDoリストをタスクに変えて、項目に合わせて延びた本人の期限は数えない）
      if (data.start_date === undefined && data.due_date === undefined) scheduleMovedCount = moved.tasks.filter((row) => row.id !== id || !before.list_mode || listMode).length
    }
    recordTodoChanges(before, updated, changedByUserId, now, operationId, subTaskOperationId ? 'subtask' : 'direct')
    // アーカイブのボタンと同じく、編集の「状態」で片付けたときも計測を止めて作業ログに残す
    if (before.status !== 'archived' && updated.status === 'archived' && changedByUserId && getRunningState(changedByUserId)?.todo_id === id) {
      stoppedSeconds = stopTimer(changedByUserId, stopNoteOf(data)).duration_seconds
    }
    if (before.status !== 'done' && updated.status === 'done') {
      if (changedByUserId && getRunningState(changedByUserId)?.todo_id === id) {
        stoppedSeconds = stopTimer(changedByUserId, stopNoteOf(data)).duration_seconds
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
  const next = nextReady(tellTaskState(before, result, changedByUserId).filter((task) => changedByUserId && task.assignee_id === changedByUserId))
  if (next && result.status === 'done') result.next_ready = next
  return result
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
  const dueDate = normalizedTodoDueDate ? maxSubTaskDueDate : dueFromChildren(maxSubTaskDueDate, todo.start_date)

  updateTodo(todoId, { due_date: dueDate }, changedByUserId, operationId)
  return dueDate
}

export function archiveTodo(id: string, changedByUserId: string | null = null): Pick<Todo, 'stopped_timer_seconds'> {
  const db = getDb()
  const result: Pick<Todo, 'stopped_timer_seconds'> = {}
  const now = new Date().toISOString()
  const before = getTodoById(id)
  db.transaction(() => {
    db.prepare("UPDATE Todos SET status = 'archived', archived_at = ?, updated_at = ? WHERE id = ?").run(now, now, id)
    recordTodoChanges(before, getTodoById(id), changedByUserId, now)
    // 完了にしたときと同じく、操作した本人の計測だけを止めて作業ログに残す
    if (changedByUserId && getRunningState(changedByUserId)?.todo_id === id) {
      result.stopped_timer_seconds = stopTimer(changedByUserId).duration_seconds
    }
  })()
  tellTaskState(before, getTodoById(id), changedByUserId)
  return result
}

/** 状態を渡さなければ、アーカイブする前の状態に戻す */
export function unarchiveTodo(id: string, changedByUserId: string | null = null, status?: 'not_started' | 'active' | 'on_hold' | 'done'): void {
  const db = getDb()
  const now = new Date().toISOString()
  const before = getTodoById(id)
  assertStillArchived(before)
  const restoreStatus = status ?? statusBeforeArchive(db, before)
  db.transaction(() => {
    db.prepare("UPDATE Todos SET status = ?, archived_at = NULL, completed_at = CASE WHEN ? = 'done' THEN completed_at ELSE NULL END, on_hold_since = CASE WHEN ? = 'on_hold' THEN COALESCE(on_hold_since, ?) ELSE NULL END, updated_at = ? WHERE id = ?").run(restoreStatus, restoreStatus, restoreStatus, now, now, id)
    recordTodoChanges(before, getTodoById(id), changedByUserId, now)
  })()
  tellTaskState(before, getTodoById(id), changedByUserId)
}

export function deleteTodo(id: string): void {
  const db = getDb()
  // タスクと一緒に通知も消えるので、受け取っていた人の未読の件数を送り直す
  const notified = db.prepare('SELECT DISTINCT user_id FROM Notifications WHERE todo_id = ?').all(id) as Array<{ user_id: string }>
  db.transaction(() => {
    db.prepare('DELETE FROM TodoDependencies WHERE predecessor_todo_id = ? OR successor_todo_id = ?').run(id, id)
    db.prepare('DELETE FROM WorkLogs WHERE todo_id = ?').run(id)
    db.prepare('DELETE FROM RunningState WHERE todo_id = ?').run(id)
    db.prepare('DELETE FROM SubTasks WHERE todo_id = ?').run(id)
    db.prepare('DELETE FROM TodoCoAssignees WHERE todo_id = ?').run(id)
    db.prepare('DELETE FROM Todos WHERE id = ?').run(id)
  })()
  touchNotified(notified.map((row) => row.user_id))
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

export function batchTodos(req:BatchRequest|BatchUndo, user:string, access:(id:string)=>void): BatchPreview {
  return runBatch(getDb(),req,id=>{
    access(id)
    return getTodoById(id)
  },(before,patch,op,now,direct)=>{
    applyTodoUpdate(before.id,patch,now,'undo' in req)
    recordTodoChanges(before,getTodoById(before.id),user,now,op,direct?'direct':'dependency')
  },user)
}
