const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { buildSync } = require('esbuild')

const root = path.resolve(__dirname, '..')
const dir = fs.mkdtempSync(path.join(root, 'node_modules', '.yearly-recurrence-test-'))
try {
  const dbPath = path.join(dir, 'db.cjs')
  const source = fs.readFileSync(path.join(root, 'src/main/db.ts'), 'utf8')
  const configImport = "import { getDataDir } from './config'"
  if (!source.includes(configImport)) throw new Error('テスト用の保存先を設定できません')
  buildSync({
    stdin: {
      contents: source.replace(
        configImport,
        `const getDataDir = () => ${JSON.stringify(path.join(dir, 'data'))}`
      ),
      resolveDir: path.join(root, 'src/main'), loader: 'ts', sourcefile: 'db.ts'
    }, outfile: dbPath,
    platform: 'node', format: 'cjs', bundle: true, packages: 'external',
  })
  // DB の制約を付け直す関数（テストで一度外したトリガーを戻す）
  buildSync({
    entryPoints: [path.join(root, 'server/src/shared/todo-recurrence.ts')], outfile: path.join(dir, 'todo-recurrence.cjs'),
    platform: 'node', format: 'cjs', bundle: true
  })
  buildSync({
    entryPoints: [path.join(root, 'server/src/shared/reminders.ts')], outfile: path.join(dir, 'reminders.cjs'),
    platform: 'node', format: 'cjs', bundle: true
  })
  const runner = path.join(dir, 'run.cjs')
  fs.writeFileSync(runner, `
    const db = require('./db.cjs')
    db.initDb()
    try {
      require(${JSON.stringify(path.join(__dirname, 'yearly-recurrence-scenarios.cjs'))})({
        ...db,
        installTodoRecurrenceConstraint: require('./todo-recurrence.cjs').installTodoRecurrenceConstraint,
        getTodoById: (id) => db.getAllTodos().find((todo) => todo.id === id)
      })
      const assert = require('node:assert/strict')
      const timed = db.createTodo({title:'夜の予定'})
      const item = db.addDailyPlanItem('2026-12-09', timed.id, {scheduled_start:'23:45'})
      assert.equal(db.shiftDailyPlanItem(item.id,15).scheduled_start,'23:45')
      assert.equal(db.shiftDailyPlanItem(item.id,-15).scheduled_start,'23:30')
      const category = db.createCategory('個人の分類','#123456')
      assert.throws(()=>db.createCategory('個人の分類','#123456'),/同じ名前のカテゴリ/)
      assert.throws(()=>db.updateCategory(category.id,{name:'別分類'}),/同じ名前のカテゴリ/)
      // 変えた欄だけを書き換える
      const described = db.updateCategory(category.id,{description:'説明',expected_values:{description:''}})
      assert.deepEqual([described.name,described.color,described.description],['個人の分類','#123456','説明'])
      // カテゴリを消してから元に戻すと、同じ並び・色に戻り、付いていたタスクにも付く
      const sorted = db.createTodo({ title: '分類したタスク', category_id: category.id })
      const categoriesBefore = db.getAllCategories()
      const categoryOf = () => db.getAllTodos().find(item => item.id === sorted.id).category_id
      db.deleteCategory(category.id)
      assert.deepEqual([db.getAllCategories().length, categoryOf()], [categoriesBefore.length - 1, null])
      db.restoreCategory(category.id)
      db.restoreCategory(category.id)
      assert.deepEqual([db.getAllCategories(), categoryOf()], [categoriesBefore, category.id])
      assert.throws(() => db.restoreCategory('missing'), /カテゴリを作り直して/)
      const kept = db.createTodo({ title: '完了して保管' })
      db.updateTodo(kept.id, { status: 'done' })
      db.archiveTodo(kept.id)
      const pending = db.createTodo({ title: '未完了で保管' })
      db.archiveTodo(pending.id)
      const done = db.getProgressDigest({ from:'2000-01-01', to:'2099-12-31' }).users[0].completed_todos
      require('node:assert/strict').ok(done.some(item => item.id === kept.id) && !done.some(item => item.id === pending.id))
      // 決まりの列がない以前の DB を開くと、列だけが足されて元の繰り返しは残る
      const weekly = db.createTodo({ title: '以前の毎週', recurrence: 'weekly' })
      db.getDb().exec('ALTER TABLE Todos DROP COLUMN recurrence_rule')
      db.getDb().close()
      db.initDb()
      const reopened = db.getAllTodos().find(item => item.id === weekly.id)
      assert.deepEqual([reopened.recurrence, reopened.recurrence_rule], ['weekly', null])
      const { setReminder } = require('./reminders.cjs')
      require(${JSON.stringify(path.join(__dirname, 'recurrence-skip-scenarios.cjs'))})({
        ...db,
        writeNote: (id) => db.createProgressNote(id, '書いた'),
        remind: (id) => setReminder(db.getDb(), id, null, new Date(Date.now() + 3600000).toISOString())
      })
      console.log('Desktop yearly recurrence checks passed')
    } finally { db.getDb().close() }
  `)
  // Electron用のbetter-sqlite3を、実際のElectron ABIで検証する。
  const result = spawnSync(require('electron'), [runner], {
    cwd: root, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8'
  })
  process.stdout.write(result.stdout ?? '')
  process.stderr.write(result.stderr ?? '')
  if (result.error) throw result.error
  process.exitCode = result.status ?? 1
} finally {
  // このテスト自身が作った一時ディレクトリだけを削除する。
  fs.rmSync(dir, { recursive: true, force: true })
}
