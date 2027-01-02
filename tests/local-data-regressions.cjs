// Actual desktop SQLite ABI, isolated bootstrap/userData and copied files only.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { build } = require('esbuild')

const root = path.resolve(__dirname, '..')
const modules = path.join(root, 'node_modules')
const temporary = fs.mkdtempSync(path.join(modules, '.local-data-regressions-'))

async function main() {
  await build({
    stdin: { contents: "export * from './db'; export * from './archive'; export * from './config'; export * from './data-migration'; export { openLocalData } from './local-data'; export { registerIpcHandlers } from './ipc'; export { registerShortcuts } from './shortcuts'", resolveDir: path.join(root, 'src/main'), loader: 'ts' },
    outfile: path.join(temporary, 'local.cjs'), platform: 'node', format: 'cjs', bundle: true, packages: 'external',
    plugins: [{ name: 'isolated-electron-api', setup(builder) {
      builder.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'fixture' }))
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'module.exports = globalThis.__localData.electron', loader: 'js' }))
    } }]
  })
  const runner = path.join(temporary, 'run.cjs')
  fs.writeFileSync(runner, `
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Database = require('better-sqlite3')
const temporary = ${JSON.stringify(temporary)}
const profile = path.join(temporary, 'profile')
const bootstrap = path.join(profile, 'config.json')
fs.mkdirSync(profile)
const handlers = new Map()
const dialogs = []
const sent = []
// PC 全体のショートカット。taken はほかのアプリが使っているキー
const keys = new Map()
const taken = new Set()
// 起動時の案内で押すボタンと、選ぶフォルダ
const presses = []
const picks = []
globalThis.__localData = { electron: {
  app: { isPackaged: false, getPath: (name) => name === 'userData' ? profile : path.join(temporary, 'app-data') },
  globalShortcut: {
    register: (key, run) => {
      if (/Arrow|Process/.test(key)) throw new TypeError('conversion failure')
      if (taken.has(key) || keys.has(key)) return false
      keys.set(key, run)
      return true
    },
    unregister: (key) => keys.delete(key), unregisterAll: () => keys.clear()
  },
  ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
  BrowserWindow: { getAllWindows: () => [{ webContents: { send: (...args) => sent.push(args) } }] },
  dialog: { showMessageBox: async (_window, options) => { dialogs.push(options); return { response: 0 } },
    showMessageBoxSync: (options) => {
      dialogs.push(options)
      const press = presses.shift()
      const label = typeof press === 'function' ? press() : press
      const index = options.buttons.indexOf(label)
      assert.ok(index >= 0, '予定にない案内が出た: ' + options.message + ' / ' + label)
      return index
    },
    showOpenDialogSync: () => { const pick = picks.shift(); return pick ? [pick] : undefined } }
} }
let api = require('./local.cjs')
function reload() {
  if (api.getDb()?.open) api.getDb().close()
  delete require.cache[require.resolve('./local.cjs')]
  api = require('./local.cjs')
}
let serial = 0
function reset() {
  const data = path.join(temporary, 'source-' + (++serial))
  api.setDataDir(data)
  api.initDb()
  api.setSetting('archiveRetentionDays', '90')
  api.setSetting('workLogRetentionDays', '0')
  return data
}
function archived(title, withChild = false) {
  const todo = api.createTodo({ title })
  if (withChild) {
    api.createSubTask(todo.id, { title: 'Child' })
    api.createProgressNote(todo.id, 'Progress history')
    api.addDailyPlanItem('2000-01-03', todo.id)
  }
  api.startTimer(todo.id)
  api.stopTimer('Original work history')
  api.archiveTodo(todo.id)
  api.getDb().prepare("UPDATE Todos SET archived_at = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(todo.id)
  return todo
}
function count(table) { return api.getDb().prepare('SELECT COUNT(*) AS n FROM ' + table).get().n }
function emptyMigrationDestination(directory) {
  assert.deepEqual(fs.existsSync(directory) ? fs.readdirSync(directory) : [], [], 'failure left staged DB, icons or SQLite sidecars')
}
try {
  reset()
  const disabled = archived('Retain indefinitely', true)
  api.setSetting('archiveRetentionDays', '0')
  api.runArchiveCleanup()
  assert.ok(api.getAllTodos().some((todo) => todo.id === disabled.id))
  assert.equal(api.getWorkLogsByTodo(disabled.id).length, 1)
  assert.equal(count('SubTasks'), 1)
  console.log('PASS R1: retention 0 preserves archived tasks and related history')

  api.setSetting('archiveRetentionDays', '90')
  api.runArchiveCleanup()
  for (const table of ['Todos', 'SubTasks', 'WorkLogs', 'DailyPlanItems', 'ProgressNotes', 'TodoChangeLogs']) assert.equal(count(table), 0, table)
  console.log('PASS R2: expired task with subtasks, logs, plan and progress is deleted without FK failure')

  reset()
  const dated = api.createTodo({ title: 'Dated', start_date: '2026-12-26', due_date: '2027-01-08' })
  const datedSub = api.createSubTask(dated.id, { title: 'Dated child', due_date: '2027-01-08' })
  for (const invalid of ['202701-08-26', '0026-12-30', '2027-02-30', '2100-01-01', '2027-01-081', '2027-01-08x']) {
    for (const write of [
      () => api.createTodo({ title: 'Invalid', due_date: invalid }),
      () => api.updateTodo(dated.id, { start_date: invalid }),
      () => api.createSubTask(dated.id, { title: 'Invalid', start_date: invalid }),
      () => api.updateSubTask(datedSub.id, { due_date: invalid })
    ]) assert.throws(write, /日付が正しくありません/)
  }
  assert.deepEqual(api.getAllTodos().map((todo) => [todo.title, todo.start_date, todo.due_date]), [['Dated', '2026-12-26', '2027-01-08']])
  assert.deepEqual(api.getSubTasksByTodo(dated.id).map((item) => [item.title, item.due_date]), [['Dated child', '2027-01-08']])
  assert.equal(api.updateTodo(dated.id, { start_date: null }).start_date, null, 'clearing a date must stay possible')
  console.log('PASS dates: an unreadable date is refused instead of silently clearing the stored one')

  reset()
  const first = archived('First cleanup candidate', true)
  const blocked = archived('Second cleanup candidate', true)
  api.getDb().exec("CREATE TRIGGER reject_cleanup BEFORE DELETE ON Todos WHEN OLD.id = '" + blocked.id + "' BEGIN SELECT RAISE(ABORT, 'injected cleanup failure'); END")
  assert.throws(() => api.runArchiveCleanup(), /injected cleanup failure/)
  assert.equal(count('Todos'), 2)
  assert.equal(count('SubTasks'), 2)
  assert.equal(api.getWorkLogsByTodo(first.id).length, 1)
  assert.equal(api.getWorkLogsByTodo(blocked.id).length, 1)
  const originalError = console.error
  let warning
  try { console.error = () => {}; warning = api.runArchiveCleanupSafely() } finally { console.error = originalError }
  assert.match(warning, /データは変更せず/)
  assert.equal(api.getAllTodos().length, 2)
  assert.equal(count('WorkLogs'), 2)
  api.getDb().exec('DROP TRIGGER reject_cleanup')
  console.log('PASS R2: an injected deletion failure rolls back the whole cleanup and safe startup wrapper remains usable')

  const source = reset()
  api.registerIpcHandlers({}, () => {}, () => {}, () => {}, () => {})
  const task=api.createTodo({title:'手順',start_date:'2026-12-16',due_date:'2026-12-17'})
  const child=api.createSubTask(task.id,{title:'担当工程',due_date:'2026-12-17'})
  const call=(name,...args)=>handlers.get(name)({},...args)
  const edit=action=>call('steps:edit',{todo:task.id,sub:child.id,expected:JSON.stringify(call('steps:get',task.id)),action})
  const entries=edit({kind:'add',titles:['準備','チェック']})
  edit({kind:'auto',enabled:true})
  edit({kind:'check',id:entries[0].id,done:true})
  assert.equal(api.getSubTasksByTodo(task.id)[0].progress,50)
  const batch={ids:[task.id],kind:'shift',days:1,business:false}
  const preview=call('todo:batch',batch)
  assert.equal(preview.changes.length,2)
  call('todo:batch',{...batch,expected:preview.signature})
  assert.equal(api.getSubTasksByTodo(task.id)[0].due_date,'2026-12-18')
  const note=api.createProgressNote(task.id,'相談')
  api.setProgressNoteNeedsDiscussion(note.id,true)
  assert.ok(call('discussion:resolve',note.id,'了承').resolved_at)
  api.deleteTodo(task.id)
  assert.equal(call('steps:get',task.id).length,0)
  api.createTodo({ title: 'Baseline before checkpoint' })
  api.getDb().pragma('wal_checkpoint(TRUNCATE)')
  const walTask = api.createTodo({ title: 'New task still in WAL' })
  const running = api.startTimer(walTask.id)
  api.createProgressNote(walTask.id, 'Recent WAL progress')
  const icons = path.join(source, 'icons')
  fs.mkdirSync(icons)
  const originalIcon = path.join(icons, 'custom.png')
  fs.writeFileSync(originalIcon, Buffer.from([1, 2, 3, 4]))
  api.setSetting('customIconPath', originalIcon)
  assert.ok(fs.statSync(path.join(source, 'todo.db-wal')).size > 0)
  const oldConnection = api.getDb()
  const destination = path.join(temporary, 'destination')
  assert.deepEqual(handlers.get('data:changeDir')({}, destination), { moved: true })
  assert.equal(oldConnection.open, false)
  assert.equal(path.resolve(api.getDb().name), path.join(destination, 'todo.db'))
  assert.equal(api.getAllTodos().length, 2)
  assert.equal(api.getProgressNotesByTodo(walTask.id).length, 1)
  assert.equal(api.getRunningState().start_time, running.start_time)
  assert.equal(api.getSetting('customIconPath'), path.join(destination, 'icons', 'custom.png'))
  assert.deepEqual(fs.readFileSync(api.getSetting('customIconPath')), Buffer.from([1, 2, 3, 4]))
  assert.equal(api.getDataDir(), destination)
  api.createTodo({ title: 'New task immediately after Apply' })
  const oldSnapshot = new Database(path.join(source, 'todo.db'), { readonly: true })
  assert.equal(oldSnapshot.prepare('SELECT COUNT(*) AS n FROM Todos').get().n, 2)
  assert.equal(oldSnapshot.prepare("SELECT value FROM Settings WHERE key = 'customIconPath'").get().value, originalIcon)
  oldSnapshot.close()
  assert.equal(api.getAllTodos().length, 3)
  assert.equal(api.stopTimer('Stopped after live migration').todo_id, walTask.id)
  assert.equal(fs.readdirSync(destination).some((name) => name.startsWith('.hakobi-migration-')), false)
  console.log('PASS R3: WAL task/progress/timer/icon copied consistently; writes after Apply use the live new DB and old snapshot stays intact')

  const live = api.getDb()
  assert.deepEqual(api.changeLocalDataDirectory(path.join(destination, '.')), { moved: false })
  const alias = path.join(temporary, 'destination-alias')
  fs.symlinkSync(destination, alias, process.platform === 'win32' ? 'junction' : 'dir')
  assert.deepEqual(api.changeLocalDataDirectory(alias), { moved: false })
  // 作れない場所は、システムの英語の文ではなく、することが分かる文で断る
  assert.throws(() => handlers.get('data:changeDir')({}, path.join(destination, 'todo.db', 'inside')), /つながっているか確認してください/)
  assert.equal(api.getDb(), live)
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    const occupied = path.join(temporary, 'occupied-' + (suffix || 'db'))
    fs.mkdirSync(occupied)
    const file = path.join(occupied, 'todo.db' + suffix)
    fs.writeFileSync(file, 'Untouched pre-existing data')
    assert.throws(() => api.changeLocalDataDirectory(occupied), /上書きせず/)
    assert.equal(fs.readFileSync(file, 'utf8'), 'Untouched pre-existing data')
    assert.equal(api.getDb(), live)
  }
  const existingIcons = path.join(temporary, 'existing-icons')
  fs.mkdirSync(path.join(existingIcons, 'icons'), { recursive: true })
  fs.writeFileSync(path.join(existingIcons, 'icons', 'keep.png'), 'Keep')
  assert.throws(() => api.changeLocalDataDirectory(existingIcons), /上書きせず/)
  assert.equal(fs.readFileSync(path.join(existingIcons, 'icons', 'keep.png'), 'utf8'), 'Keep')
  console.log('PASS R3: same real directory/junction is unchanged; existing target DB/sidecars/icons are never overwritten')

  const originalBootstrap = fs.readFileSync(bootstrap, 'utf8')
  const configFailureDestination = path.join(temporary, 'config-failure')
  const originalRename = fs.renameSync
  try {
    fs.renameSync = (from, to) => { if (to === bootstrap) throw new Error('injected config commit failure'); return originalRename(from, to) }
    assert.throws(() => api.changeLocalDataDirectory(configFailureDestination), /injected config commit failure/)
  } finally { fs.renameSync = originalRename }
  assert.equal(api.getDb(), live)
  assert.equal(live.open, true)
  assert.equal(fs.readFileSync(bootstrap, 'utf8'), originalBootstrap)
  assert.deepEqual(fs.readdirSync(profile), ['config.json'])
  emptyMigrationDestination(configFailureDestination)
  api.createTodo({ title: 'Write after config rollback' })

  const validationFailureDestination = path.join(temporary, 'candidate-failure')
  live.exec("CREATE TRIGGER reject_candidate BEFORE INSERT ON Settings BEGIN SELECT RAISE(ABORT, 'injected candidate validation failure'); END")
  assert.throws(() => api.changeLocalDataDirectory(validationFailureDestination), /injected candidate validation failure/)
  live.exec('DROP TRIGGER reject_candidate')
  assert.equal(api.getDb(), live)
  assert.equal(live.open, true)
  assert.equal(fs.readFileSync(bootstrap, 'utf8'), originalBootstrap)
  emptyMigrationDestination(validationFailureDestination)

  const copyFailureDestination = path.join(temporary, 'partial-copy-failure')
  const originalRead = fs.readSync
  try {
    fs.readSync = () => { throw new Error('injected partial snapshot copy failure') }
    assert.throws(() => api.changeLocalDataDirectory(copyFailureDestination), /injected partial snapshot copy failure/)
  } finally { fs.readSync = originalRead }
  assert.equal(api.getDb(), live)
  emptyMigrationDestination(copyFailureDestination)

  const transactionFailureDestination = path.join(temporary, 'transaction-failure')
  assert.throws(() => live.transaction(() => api.changeLocalDataDirectory(transactionFailureDestination))(), /transaction/)
  emptyMigrationDestination(transactionFailureDestination)
  assert.equal(api.getDb(), live)
  assert.equal(fs.readFileSync(bootstrap, 'utf8'), originalBootstrap)
  console.log('PASS R3: config/candidate/partial copy/snapshot failures restore original config+live connection and remove owned artifacts')

  const cleanupFailureDestination = path.join(temporary, 'cleanup-failure-after-commit')
  const originalRm = fs.rmSync
  const previousError = console.error
  const cleanupErrors = []
  try {
    fs.rmSync = (target, options) => { if (path.basename(target).startsWith('.hakobi-migration-')) throw new Error('injected staging cleanup failure'); return originalRm(target, options) }
    console.error = (...args) => cleanupErrors.push(args)
    assert.deepEqual(api.changeLocalDataDirectory(cleanupFailureDestination), { moved: true })
  } finally { fs.rmSync = originalRm; console.error = previousError }
  assert.equal(api.getDataDir(), cleanupFailureDestination)
  assert.equal(path.dirname(api.getDb().name), cleanupFailureDestination)
  assert.equal(cleanupErrors.length, 1)
  const retainedStaging = fs.readdirSync(cleanupFailureDestination).filter((name) => name.startsWith('.hakobi-migration-'))
  assert.equal(retainedStaging.length, 1)
  for (const name of retainedStaging) {
    const owned = path.join(cleanupFailureDestination, name)
    assert.equal(path.dirname(path.resolve(owned)), cleanupFailureDestination)
    fs.rmSync(owned, { recursive: true, force: true })
  }
  console.log('PASS R3: cleanup failure after a committed live switch is logged without falsely reporting migration failure')

  const legacy = path.join(temporary, 'app-data', 'ToDo', 'data')
  fs.mkdirSync(legacy, { recursive: true })
  fs.copyFileSync(path.join(source, 'todo.db'), path.join(legacy, 'todo.db'))
  for (const todo of api.getAllTodos()) api.deleteTodo(todo.id)
  assert.equal(api.getAllTodos().length, 0)
  globalThis.__localData.electron.app.isPackaged = true
  assert.equal(api.getDataDir(), cleanupFailureDestination)
  reload()
  api.initDb()
  assert.equal(api.getAllTodos().length, 0, 'a deliberately empty migrated DB must not resurrect a legacy backup on restart')
  assert.equal(JSON.parse(fs.readFileSync(bootstrap, 'utf8')).skipLegacyRecovery, true)
  const retainedOld = new Database(path.join(legacy, 'todo.db'), { readonly: true })
  assert.equal(retainedOld.prepare('SELECT COUNT(*) AS n FROM Todos').get().n, 2)
  retainedOld.close()
  globalThis.__localData.electron.app.isPackaged = false
  console.log('PASS R3: deleting all migrated tasks stays empty across settings reads and restart; old backup is not restored automatically')

  // A crashed empty target retains a WAL from its last deletion. Copying a
  // closed source main file over that target without retiring WAL loses data.
  const legacySource = reset()
  api.createTodo({ title: 'Closed main-only legacy task' })
  assert.equal(path.dirname(path.resolve(legacy)), path.join(temporary, 'app-data', 'ToDo'))
  fs.rmSync(legacy, { recursive: true, force: true })
  const legacyIcons = path.join(legacy, 'icons')
  fs.mkdirSync(legacyIcons, { recursive: true })
  const legacyIcon = path.join(legacyIcons, 'custom.png')
  fs.writeFileSync(legacyIcon, 'Source icon')
  api.setSetting('customIconPath', legacyIcon)
  api.getDb().close()
  fs.copyFileSync(path.join(legacySource, 'todo.db'), path.join(legacy, 'todo.db'))
  const sourceBytes = fs.readFileSync(path.join(legacy, 'todo.db'))
  assert.equal(fs.existsSync(path.join(legacy, 'todo.db-wal')), false)
  const crash = path.join(temporary, 'leave-target-wal.cjs')
  fs.writeFileSync(crash, "const Database=require('better-sqlite3');const db=new Database(process.argv[2]);db.pragma('journal_mode=WAL');db.pragma('wal_autocheckpoint=0');db.prepare('DELETE FROM Todos').run();process.exit(0)")
  function crashedEmptyTarget(name) {
    const directory = path.join(temporary, name)
    fs.mkdirSync(directory)
    fs.mkdirSync(path.join(directory, 'icons'))
    fs.writeFileSync(path.join(directory, 'icons', 'custom.png'), 'Old target icon')
    fs.writeFileSync(path.join(directory, 'icons', 'other.png'), 'Keep other target icon')
    fs.copyFileSync(path.join(legacy, 'todo.db'), path.join(directory, 'todo.db'))
    const crashed = require('node:child_process').spawnSync(process.execPath, [crash, path.join(directory, 'todo.db')], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, encoding: 'utf8', timeout: 10000
    })
    assert.equal(crashed.status, 0, crashed.stderr)
    assert.ok(fs.statSync(path.join(directory, 'todo.db-wal')).size > 0)
    return directory
  }
  function selectUnmarked(directory) {
    fs.writeFileSync(bootstrap, JSON.stringify({ dataDir: directory }))
    globalThis.__localData.electron.app.isPackaged = true
    reload()
  }
  const recoverTarget = crashedEmptyTarget('legacy-recovery-stale-wal')
  selectUnmarked(recoverTarget)
  assert.equal(api.getDataDir(), recoverTarget)
  assert.equal(fs.existsSync(path.join(recoverTarget, 'todo.db-wal')), false)
  assert.equal(fs.existsSync(path.join(recoverTarget, 'todo.db-shm')), false)
  const recovered = new Database(path.join(recoverTarget, 'todo.db'), { readonly: true })
  assert.equal(recovered.prepare('SELECT COUNT(*) AS n FROM Todos').get().n, 1)
  recovered.close()
  assert.deepEqual(fs.readFileSync(path.join(legacy, 'todo.db')), sourceBytes)
  assert.equal(fs.readdirSync(recoverTarget).some((name) => name.startsWith('.hakobi-legacy-')), false)
  api.initDb()
  assert.equal(api.getSetting('customIconPath'), path.join(recoverTarget, 'icons', 'custom.png'))
  assert.equal(fs.readFileSync(api.getSetting('customIconPath'), 'utf8'), 'Source icon')
  assert.equal(fs.readFileSync(path.join(recoverTarget, 'icons', 'other.png'), 'utf8'), 'Keep other target icon')
  for (const todo of api.getAllTodos()) api.deleteTodo(todo.id)
  const recoveredLive = api.getDb()
  for (let i = 0; i < 5; i += 1) assert.equal(api.getDataDir(), recoverTarget)
  assert.equal(api.getDb(), recoveredLive)
  assert.equal(api.getAllTodos().length, 0)
  reload()
  api.initDb()
  assert.equal(api.getAllTodos().length, 0)
  console.log('PASS legacy recovery: main-only source replaces stale target WAL consistently; original source preserved and empty live/restarted DB stays empty')

  for (const phase of ['publish', 'config']) {
    const failedTarget = crashedEmptyTarget('legacy-failure-' + phase)
    selectUnmarked(failedTarget)
    const mainBefore = fs.readFileSync(path.join(failedTarget, 'todo.db'))
    const walBefore = fs.readFileSync(path.join(failedTarget, 'todo.db-wal'))
    const bootstrapBefore = fs.readFileSync(bootstrap)
    const original = fs.renameSync
    try {
      fs.renameSync = (from, to) => {
        if ((phase === 'config' && to === bootstrap) || (phase === 'publish' && to === path.join(failedTarget, 'todo.db') && path.basename(path.dirname(from)).startsWith('.hakobi-legacy-') && path.basename(from) === 'todo.db')) throw new Error('injected legacy ' + phase + ' failure')
        return original(from, to)
      }
      assert.equal(api.getDataDir(), failedTarget)
    } finally { fs.renameSync = original }
    assert.deepEqual(fs.readFileSync(path.join(failedTarget, 'todo.db')), mainBefore)
    assert.deepEqual(fs.readFileSync(path.join(failedTarget, 'todo.db-wal')), walBefore)
    assert.deepEqual(fs.readFileSync(bootstrap), bootstrapBefore)
    assert.equal(fs.readFileSync(path.join(failedTarget, 'icons', 'custom.png'), 'utf8'), 'Old target icon')
    assert.equal(fs.readFileSync(path.join(failedTarget, 'icons', 'other.png'), 'utf8'), 'Keep other target icon')
    const preserved = new Database(path.join(failedTarget, 'todo.db'), { readonly: true })
    assert.equal(preserved.prepare('SELECT COUNT(*) AS n FROM Todos').get().n, 0)
    preserved.close()
    assert.equal(fs.readdirSync(failedTarget).some((name) => name.startsWith('.hakobi-legacy-')), false)
    assert.deepEqual(fs.readFileSync(path.join(legacy, 'todo.db')), sourceBytes)
    assert.equal(fs.readFileSync(legacyIcon, 'utf8'), 'Source icon')
  }
  console.log('PASS legacy recovery: snapshot publication/config failure restores original target DB+WAL and bootstrap without touching source')

  const unmarkedPopulated = path.join(temporary, 'legacy-selected-existing')
  fs.mkdirSync(unmarkedPopulated)
  fs.copyFileSync(path.join(legacy, 'todo.db'), path.join(unmarkedPopulated, 'todo.db'))
  selectUnmarked(unmarkedPopulated)
  api.initDb()
  assert.equal(JSON.parse(fs.readFileSync(bootstrap, 'utf8')).skipLegacyRecovery, true)
  for (const todo of api.getAllTodos()) api.deleteTodo(todo.id)
  const selectedLive = api.getDb()
  assert.equal(api.getDataDir(), unmarkedPopulated)
  assert.equal(api.getDb(), selectedLive)
  assert.equal(api.getAllTodos().length, 0)
  reload()
  api.initDb()
  assert.equal(api.getAllTodos().length, 0)
  globalThis.__localData.electron.app.isPackaged = false
  console.log('PASS legacy selection: existing DB resolution is cached before opening and persisted, so deleting its last task does not restore older data')

  // 計測の開始・停止も、ほかの変更と同じように画面へ知らせる
  {
    reset()
    const { id } = api.createTodo({ title: '計測' })
    api.registerIpcHandlers({}, () => {}, () => {}, () => {}, () => {})
    sent.length = 0
    handlers.get('timer:start')({}, id)
    assert.deepEqual(sent, [['data:changed', 'todo']])
    handlers.get('timer:stop')({}, 'メモ')
    assert.deepEqual(sent, [['data:changed', 'todo'], ['data:changed', 'todo']])
    assert.equal(api.getWorkLogsByTodo(id).length, 1)
    console.log('PASS timer: start and stop notify every window')
  }

  // 別の窓で消した投稿を直しても、保存できたことにしない
  {
    reset()
    const { id } = api.createTodo({ title: '消される投稿' })
    const note = api.createProgressNote(id, '進捗')
    handlers.get('progressNote:delete')({}, note.id)
    assert.throws(() => handlers.get('progressNote:update')({}, note.id, '長い追記'), /進捗ログが見つかりません/)
    console.log('PASS progress: editing a deleted note fails instead of returning nothing')
  }

  // ショートカット: 登録できたときだけ保存し、1つだめでもほかを止めない
  {
    reset()
    handlers.clear()
    api.registerIpcHandlers({}, () => {}, () => {}, () => {}, () => {})
    const window = { ready: [], isDestroyed: () => false, once: (_event, run) => window.ready.push(run) }
    const set = (key, value) => handlers.get('settings:set')({}, key, value)
    api.setSetting('globalShortcutQuickAdd', 'CommandOrControl+Alt+ArrowUp')
    api.setSetting('globalShortcutExport', 'CommandOrControl+Alt+Process')
    api.registerShortcuts(window)
    assert.deepEqual([...keys.keys()], ['CommandOrControl+Alt+Up', 'CommandOrControl+Alt+T'])
    dialogs.length = 0
    window.ready.forEach((run) => run())
    assert.match(dialogs[0].detail, /Markdownコピー/)
    set('globalShortcutExport', 'CommandOrControl+Alt+ArrowLeft')
    assert.equal(api.getSetting('globalShortcutExport'), 'CommandOrControl+Alt+Left')
    taken.add('CommandOrControl+Alt+K')
    for (const [value, reason] of [['CommandOrControl+Alt+K', /使われている/], ['A', /組み合わせて/], ['Shift+A', /組み合わせて/], ['CommandOrControl+Process', /使えません/], ['CommandOrControl+Alt+@', /使えません/]]) {
      assert.throws(() => set('globalShortcutExport', value), reason)
      assert.equal(api.getSetting('globalShortcutExport'), 'CommandOrControl+Alt+Left')
      assert.ok(keys.has('CommandOrControl+Alt+Left') && keys.size === 3, value)
    }
    set('globalShortcutExport', 'F9')
    handlers.get('shortcuts:reregister')({})
    assert.deepEqual([...keys.keys()].sort(), ['CommandOrControl+Alt+T', 'CommandOrControl+Alt+Up', 'F9'])
    console.log('PASS shortcuts: saved only after registration; a bad or occupied key never disables the others')
  }

  // 保存先を開けない・見つからないときは、空の一覧で始めずに案内を出す
  {
    const START = { retry: 'もう一度試す', pick: '別のフォルダを選ぶ', quit: '終了' }
    const boot = () => { reload(); dialogs.length = 0; return api.openLocalData() }
    const titles = () => api.getAllTodos().map((todo) => todo.title)
    const data = reset()
    api.createTodo({ title: '前からあるタスク' })
    assert.equal(boot(), true)
    assert.equal(dialogs.length, 0, '開けるときは何も出さない')
    api.getDb().close()
    const db = path.join(data, 'todo.db')
    const good = fs.readFileSync(db)
    const config = fs.readFileSync(bootstrap)

    for (const [label, bytes] of [['中身が違う', Buffer.from('これはデータベースではありません'.repeat(200))], ['空', Buffer.alloc(0)]]) {
      fs.writeFileSync(db, bytes)
      presses.push(START.retry, START.quit)
      assert.equal(boot(), false, label)
      assert.equal(dialogs.length, 2)
      assert.equal(dialogs[0].message, '保存先 ' + data + ' を開けません')
      assert.match(dialogs[0].detail, /壊れています/)
      assert.deepEqual(fs.readFileSync(db), bytes, '壊れたファイルを書き換えない')
      assert.deepEqual(fs.readFileSync(bootstrap), config)
    }
    // 別のフォルダ: データがないフォルダは確かめてから。元のデータと、開けなかったときの設定は変えない
    const broken = fs.readFileSync(db)
    const other = path.join(temporary, 'picked-new')
    fs.mkdirSync(other)
    presses.push(START.pick, '戻る', START.pick, '新しく始める')
    picks.push(other, other)
    assert.equal(boot(), true)
    assert.deepEqual(titles(), [])
    assert.equal(api.getDataDir(), other)
    assert.deepEqual(fs.readFileSync(db), broken)
    assert.equal(JSON.parse(fs.readFileSync(bootstrap, 'utf8')).dataDir, other)
    api.getDb().close()
    fs.writeFileSync(bootstrap, config)
    const alsoBroken = path.join(temporary, 'picked-broken')
    fs.mkdirSync(alsoBroken)
    fs.writeFileSync(path.join(alsoBroken, 'todo.db'), 'x'.repeat(5000))
    presses.push(START.pick, START.pick, START.quit)
    picks.push(alsoBroken, null)
    assert.equal(boot(), false)
    assert.equal(dialogs[1].message, '保存先 ' + alsoBroken + ' を開けません')
    assert.deepEqual(fs.readFileSync(bootstrap), config, '開けなかったフォルダは保存先にしない')

    // 直してから「もう一度試す」
    presses.push(() => { fs.writeFileSync(db, good); return START.retry })
    assert.equal(boot(), true)
    assert.deepEqual(titles(), ['前からあるタスク'])
    api.getDb().close()

    // 保存先のフォルダがなくなった／ファイルだけなくなった
    const away = data + '-moved'
    fs.renameSync(data, away)
    presses.push(START.quit)
    assert.equal(boot(), false)
    assert.equal(dialogs[0].message, '前の保存先 ' + data + ' が見つかりません')
    assert.equal(fs.existsSync(data), false, '空のデータを作らない')
    fs.mkdirSync(data)
    presses.push(START.pick)
    picks.push(away)
    assert.equal(boot(), true)
    assert.match(dialogs[0].message, /todo\.db.*見つかりません/)
    assert.deepEqual(titles(), ['前からあるタスク'])
    assert.deepEqual(fs.readdirSync(data), [])
    api.getDb().close()

    // 設定ファイルが壊れた。拾えた保存先を案内し、壊れた設定も控えを残す
    for (const [text, expected] of [
      ['{"dataDir": ' + JSON.stringify(away) + ', "skipLegacy', away], ['', null], ['[]', null], ['{"dataDir":5}', null], ['\0\0\0\0', null]
    ]) {
      fs.writeFileSync(bootstrap, text)
      presses.push(START.pick)
      picks.push(away)
      assert.equal(boot(), true)
      assert.equal(dialogs[0].message, '前の保存先が分かりません')
      if (expected) assert.ok(dialogs[0].detail.includes(expected))
      assert.deepEqual(titles(), ['前からあるタスク'])
      assert.equal(fs.readFileSync(bootstrap + '.broken', 'utf8'), text)
      assert.equal(JSON.parse(fs.readFileSync(bootstrap, 'utf8')).dataDir, away)
      fs.unlinkSync(bootstrap + '.broken')
      api.getDb().close()
    }

    // 旧版のデータが残っていても、開けないデータの上に書き戻さない
    globalThis.__localData.electron.app.isPackaged = true
    const unreadable = path.join(temporary, 'legacy-unreadable')
    fs.mkdirSync(unreadable)
    fs.writeFileSync(path.join(unreadable, 'todo.db'), 'y'.repeat(5000))
    selectUnmarked(unreadable)
    presses.push(START.quit)
    assert.equal(api.openLocalData(), false)
    assert.equal(fs.readFileSync(path.join(unreadable, 'todo.db'), 'utf8'), 'y'.repeat(5000))
    globalThis.__localData.electron.app.isPackaged = false
    assert.deepEqual([presses, picks], [[], []])
    console.log('PASS startup: unreadable, missing or unknown data directory asks first and never replaces files')
  }
  console.log('Local data regression checks passed')
} finally { if (api.getDb()?.open) api.getDb().close() }
`)
  const result = spawnSync(require('electron'), [runner], { cwd: root, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, encoding: 'utf8', timeout: 60000 })
  process.stdout.write(result.stdout ?? '')
  process.stderr.write(result.stderr ?? '')
  if (result.error) throw result.error
  assert.equal(result.status, 0)
}

main().catch((error) => { console.error(error); process.exitCode = 1 }).finally(() => {
  assert.equal(path.dirname(path.resolve(temporary)), path.resolve(modules))
  assert.ok(path.basename(temporary).startsWith('.local-data-regressions-'))
  fs.rmSync(temporary, { recursive: true, force: true })
})
