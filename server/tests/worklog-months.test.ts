import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

test('作業時間の月別の集計を両モード共通のシナリオで検証する', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-months-'))
  process.env.TODO_DATA_DIR = dir
  const connection = await import('../src/db/connection')
  const categories = await import('../src/db/categories')
  const todos = await import('../src/db/todos')
  const worklogs = await import('../src/db/worklogs')
  connection.initDb()
  try {
    const now = new Date().toISOString()
    const addUser = connection.getDb().prepare(`INSERT INTO Users
      (id, username, display_name, password_hash, role, color, is_active, created_at, updated_at)
      VALUES (?, ?, ?, 'hash', ?, '#3b82f6', 1, ?, ?)`)
    addUser.run('u1', 'u1', 'u1', 'member', now, now)
    addUser.run('u2', 'u2', 'u2', 'admin', now, now)
    require('../../tests/worklog-months-scenarios.cjs')({
      ...connection, ...categories,
      createTodo: (data: Parameters<typeof todos.createTodo>[0]) => todos.createTodo(data, 'u1'),
      updateTodo: (id: string, data: Parameters<typeof todos.updateTodo>[1]) => todos.updateTodo(id, data, 'u1'),
      months: (from: string, to: string, user = 'u1') => worklogs.getWorkLogsMonthly(user, from, to),
      summary: (days: number) => worklogs.getWorkLogsSummary('u1', days)
    }, { team: true })
  } finally {
    connection.getDb().close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
