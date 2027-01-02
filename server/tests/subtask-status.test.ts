import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import Database from 'better-sqlite3'
import { installSubTaskStatus } from '../src/shared/subtask-status'

test('サブタスクの状態を両モード共通のシナリオで検証する', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subtask-status-'))
  process.env.TODO_DATA_DIR = dir
  const connection = await import('../src/db/connection')
  const todos = await import('../src/db/todos')
  const subtasks = await import('../src/db/subtasks')
  connection.initDb()
  try {
    connection.getDb().prepare(`INSERT INTO Users
      (id, username, display_name, password_hash, role, color, is_active, created_at, updated_at)
      VALUES ('u1', 'u1', 'u1', 'hash', 'member', '#3b82f6', 1, ?, ?)`).run(new Date().toISOString(), new Date().toISOString())
    require('../../tests/subtask-status-scenarios.cjs')({
      ...connection, ...todos, ...subtasks,
      createTodo: (data: Parameters<typeof todos.createTodo>[0]) => todos.createTodo(data, 'u1'),
      createSubTask: (todoId: string, data: Parameters<typeof subtasks.createSubTask>[1]) => subtasks.createSubTask(todoId, data, 'u1'),
      updateSubTask: (id: string, data: Parameters<typeof subtasks.updateSubTask>[1]) => subtasks.updateSubTask(id, data, 'u1'),
      updateTodo: (id: string, data: Parameters<typeof todos.updateTodo>[1]) => todos.updateTodo(id, data, 'u1')
    })
  } finally {
    connection.getDb().close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('前の版のDBに状態の列を足し、前の版が書いた値でも食い違わない', () => {
  const db = new Database(':memory:')
  db.exec(`CREATE TABLE Todos (id TEXT PRIMARY KEY, list_mode INTEGER);
    CREATE TABLE SubTasks (id TEXT PRIMARY KEY, todo_id TEXT, title TEXT, progress INTEGER DEFAULT 0, done INTEGER DEFAULT 0, completed_at TEXT);
    INSERT INTO SubTasks (id, progress, done) VALUES ('a', 0, 0), ('b', 30, 0), ('c', 100, 1), ('d', NULL, 1), ('e', NULL, NULL)`)
  installSubTaskStatus(db)
  installSubTaskStatus(db)
  const statuses = () => db.prepare('SELECT status FROM SubTasks ORDER BY id').pluck().all()
  assert.deepEqual(statuses(), ['not_started', 'active', 'done', 'done', 'not_started'])
  // 前の版は進捗と完了だけを書く。選んだ状態が残っていても、完了が優先される
  db.prepare("UPDATE SubTasks SET work_state = 'on_hold' WHERE id = 'b'").run()
  db.prepare("UPDATE SubTasks SET progress = 100, done = 1 WHERE id = 'b'").run()
  assert.equal(statuses()[1], 'done')
  db.close()
})
