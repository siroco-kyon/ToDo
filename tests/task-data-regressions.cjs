const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { spawnSync } = require('node:child_process')
const { buildSync } = require('esbuild')
const root = path.resolve(__dirname, '..')
const ownedParent = path.join(root, 'node_modules')
const dir = fs.mkdtempSync(path.join(ownedParent, '.task-data-test-'))
function run(executable, args, extraEnv) {
  const result = spawnSync(executable, args, { cwd: root, env: { ...process.env, ...extraEnv }, encoding: 'utf8', timeout: 60000 })
  process.stdout.write(result.stdout ?? '')
  process.stderr.write(result.stderr ?? '')
  if (result.error || result.status !== 0) throw result.error ?? new Error(`Task data test failed (${result.status})`)
}
try {
  buildSync({ entryPoints: [path.join(root, 'src/renderer/src/lib/ganttPreview.ts')], outfile: path.join(dir, 'preview.cjs'), platform: 'node', format: 'cjs', bundle: true })
  const source = fs.readFileSync(path.join(root, 'src/main/db.ts'), 'utf8')
  const configImport = "import { getDataDir } from './config'"
  if (!source.includes(configImport)) throw new Error('Missing config import')
  buildSync({ stdin: { contents: source.replace(configImport, `const getDataDir = () => ${JSON.stringify(path.join(dir, 'local'))}`) + "\nexport { changeGantt, moveGanttChild } from '../../server/src/shared/gantt-undo'\n", resolveDir: path.join(root, 'src/main'), loader: 'ts', sourcefile: 'db.ts' }, outfile: path.join(dir, 'db.cjs'), platform: 'node', format: 'cjs', bundle: true, packages: 'external' })
  fs.writeFileSync(path.join(dir, 'local.cjs'), `
    const api={...require('./db.cjs'),...require('./preview.cjs')}; api.initDb();
    try { require(${JSON.stringify(path.join(__dirname, 'task-data-scenarios.cjs'))})({...api,scheduleOwner:'local',getTodoById:(id)=>api.getAllTodos().find(t=>t.id===id)}); console.log('Local task data regressions passed'); }
    finally {api.getDb().close()}
    api.switchDatabase(${JSON.stringify(path.join(dir, 'monthly'))})
    try {
      const jan = api.createTodo({ title: '月末の確認', due_date: '2026-01-31', recurrence: 'monthly', recurrence_copy_subtasks: 1 })
      api.createSubTask(jan.id, { title: '確認項目', due_date: '2026-01-31' })
      const feb = api.updateTodo(jan.id, { status: 'done' }).recurrence_created_id
      api.updateTodo(feb, { title: '2月の確認' })
      const second = api.createTodo({ title: '第2水曜の更新', due_date: '2027-01-13', recurrence: 'monthly', recurrence_rule: 'nth:2:3' })
      api.updateTodo(second.id, { status: 'done' })
      const broken = api.createTodo({ title: '読めない決まり', due_date: '2027-01-13', recurrence: 'monthly' })
      api.getDb().prepare("UPDATE Todos SET recurrence_rule = 'x' WHERE id = ?").run(broken.id)
    } finally { api.getDb().close() }
  `)
  run(require('electron'), [path.join(dir, 'local.cjs')], { ELECTRON_RUN_AS_NODE: '1' })
  const importPath = (relative) => JSON.stringify(pathToFileURL(path.join(root, relative)).href)
  const envFile = path.join(dir, 'server.env'); fs.writeFileSync(envFile, '')
  fs.writeFileSync(path.join(dir, 'server.mts'), `
    import {createRequire} from 'node:module';
    const require=createRequire(import.meta.url);
    const conn=await import(${importPath('server/src/db/connection.ts')});
    const todos=await import(${importPath('server/src/db/todos.ts')});
    const subtasks=await import(${importPath('server/src/db/subtasks.ts')});
    const timer=await import(${importPath('server/src/db/timer.ts')});
    const logs=await import(${importPath('server/src/db/worklogs.ts')});
    const progress=await import(${importPath('server/src/db/progress.ts')});
    const undo=await import(${importPath('server/src/shared/gantt-undo.ts')});
    conn.initDb();
    try {
      const now=new Date().toISOString();
      conn.getDb().prepare('INSERT INTO Users(id,username,display_name,password_hash,created_at,updated_at) VALUES(?,?,?,?,?,?)').run('test-user','test','Test','unused',now,now);
      require(${JSON.stringify(path.join(__dirname, 'task-data-scenarios.cjs'))})({scheduleOwner:'',timerUser:'test-user',...undo,...require('./preview.cjs'),...conn,...todos,...subtasks,...logs,getTodoChangeHistory:progress.getTodoChangeHistory,getTodoChangesByRange:progress.getTodoChangesByRange,startTimer:(id)=>timer.startTimer('test-user',id),stopTimer:()=>timer.stopTimer('test-user')});
      const assert = require('node:assert/strict')
      const { importDesktopDb } = await import(${importPath('server/src/import/import-desktop-db.ts')})
      const importMonthly = () => importDesktopDb({
        webDb: conn.getDb(), sourceDbPath: ${JSON.stringify(path.join(dir, 'monthly', 'todo.db'))}, targetUserId: 'test-user'
      })
      const first = importMonthly()
      assert.deepEqual([first.todos, first.subTasks], [5, 2])
      const again = importMonthly()
      assert.deepEqual([again.todos, again.subTasks], [0, 0])
      const jan = todos.getAllTodos().find(row => row.title === '月末の確認')
      const feb = todos.getAllTodos().find(row => row.title === '2月の確認')
      assert.equal(feb.due_date, '2026-02-28')
      assert.equal(feb.recurrence_source_id, jan.id)
      const before = todos.getAllTodos().length
      todos.updateTodo(jan.id, { status: 'active' }, 'test-user')
      todos.updateTodo(jan.id, { status: 'done' }, 'test-user')
      assert.equal(todos.getAllTodos().length, before, '改名した次回分も二重に作らない')
      const march = todos.updateTodo(feb.id, { status: 'done' }, 'test-user').recurrence_created_id
      assert.equal(todos.getTodoById(march).due_date, '2026-03-31')
      assert.deepEqual(subtasks.getSubTasksByTodo(march).map(row => row.due_date), ['2026-03-31'])
      const secondFeb = todos.getAllTodos().find(row => row.title === '第2水曜の更新' && row.status !== 'done')
      assert.deepEqual([secondFeb.recurrence, secondFeb.recurrence_rule, secondFeb.due_date], ['monthly', 'nth:2:3', '2027-02-10'])
      const secondMar = todos.updateTodo(secondFeb.id, { status: 'done' }, 'test-user').recurrence_created_id
      assert.equal(todos.getTodoById(secondMar).due_date, '2027-03-10', '取り込んだあとも同じ決まりで続く')
      assert.equal(todos.getAllTodos().find(row => row.title === '読めない決まり').recurrence_rule, null)
      console.log('Server task data regressions passed, including desktop recurrence import');
    } finally {conn.getDb().close()}
  `)
  run(process.execPath, ['--import', pathToFileURL(path.join(root, 'server/node_modules/tsx/dist/loader.mjs')).href, path.join(dir, 'server.mts')], { TODO_ENV_FILE: envFile, TODO_DATA_DIR: path.join(dir, 'server') })
} finally {
  if (path.dirname(path.resolve(dir)) !== ownedParent || !path.basename(dir).startsWith('.task-data-test-')) throw new Error('Unsafe cleanup')
  fs.rmSync(dir, { recursive: true, force: true })
}
