// 個人用の自動バックアップと、そこから戻す処理。実際の Electron の SQLite と、使い捨ての保存先だけを使う。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { build } = require('esbuild')

const root = path.resolve(__dirname, '..')
const modules = path.join(root, 'node_modules')
const temporary = fs.mkdtempSync(path.join(modules, '.local-backup-test-'))

async function main() {
  await build({
    stdin: { contents: "export * from './db'; export * from './archive'; export * from './config'; export * from './data-migration'; export * from './local-backup'; export { openLocalData } from './local-data'; export { registerIpcHandlers } from './ipc'; export { getReminder, setReminder } from '../../server/src/shared/reminders'", resolveDir: path.join(root, 'src/main'), loader: 'ts' },
    outfile: path.join(temporary, 'local.cjs'), platform: 'node', format: 'cjs', bundle: true, packages: 'external',
    plugins: [{ name: 'isolated-electron-api', setup(builder) {
      builder.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'fixture' }))
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'module.exports = globalThis.__localBackup', loader: 'js' }))
    } }]
  })
  const runner = path.join(temporary, 'run.cjs')
  fs.writeFileSync(runner, `(${scenarios.toString()})(${JSON.stringify(temporary)}, require)`)
  const result = spawnSync(require('electron'), [runner], { cwd: root, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, encoding: 'utf8', timeout: 60000 })
  process.stdout.write(result.stdout ?? '')
  process.stderr.write(result.stderr ?? '')
  if (result.error) throw result.error
  assert.equal(result.status, 0)
}

// 別のプロセス（Electron の Node）で動くので、外の変数は使わない
async function scenarios(temporary, require) {
  const assert = require('node:assert/strict')
  const fs = require('node:fs')
  const path = require('node:path')
  const Database = require('better-sqlite3')
  const profile = path.join(temporary, 'profile')
  fs.mkdirSync(profile)
  const handlers = new Map()
  const dialogs = []
  const presses = []
  const picks = []
  const opened = []
  globalThis.__localBackup = {
    app: { isPackaged: false, getPath: (name) => name === 'userData' ? profile : path.join(temporary, 'app-data') },
    globalShortcut: { register: () => true, unregister: () => {}, unregisterAll: () => {} },
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    BrowserWindow: { getAllWindows: () => [] },
    shell: { openPath: async (target) => { opened.push(target); return '' } },
    dialog: {
      showMessageBox: async () => ({ response: 0 }),
      showMessageBoxSync: (options) => {
        dialogs.push(options)
        const press = presses.shift()
        const label = typeof press === 'function' ? press() : press
        const index = options.buttons.indexOf(label)
        assert.ok(index >= 0, '予定にない案内が出た: ' + options.message + ' / ' + options.detail + ' / ' + label)
        return index
      },
      showOpenDialogSync: () => { const pick = picks.shift(); return pick ? [pick] : undefined }
    }
  }
  // Windows では、開いているファイルの名前を変えたり消したりできない。Linux でも同じ決まりで確かめる
  if (fs.existsSync('/proc/self/fd')) {
    const openFiles = () => fs.readdirSync('/proc/self/fd').map((fd) => { try { return fs.readlinkSync('/proc/self/fd/' + fd) } catch { return '' } })
    for (const name of ['renameSync', 'rmSync', 'unlinkSync']) {
      const original = fs[name]
      fs[name] = (...args) => {
        for (const target of args.filter((value) => typeof value === 'string' && fs.existsSync(value))) {
          const real = fs.realpathSync(target)
          const used = openFiles().find((file) => file === real || file.startsWith(real + path.sep))
          if (used) throw Object.assign(new Error('開いたままのファイル: ' + used), { code: 'EBUSY' })
        }
        return original(...args)
      }
    }
  }
  const api = require('./local.cjs')
  const errors = []
  const originalError = console.error
  console.error = (...args) => errors.push(args)

  let serial = 0
  const reset = (before) => {
    if (api.getDb()?.open) api.getDb().close()
    const data = path.join(temporary, 'data-' + (++serial))
    before?.(data)
    api.setDataDir(data)
    api.initDb()
    return data
  }
  const backups = (data) => path.join(data, 'backups')
  const names = (data) => fs.readdirSync(backups(data)).sort()
  const titles = () => api.getAllTodos().map((todo) => todo.title).sort()
  const read = (file, run) => {
    const copy = new Database(file, { readonly: true, fileMustExist: true })
    try { return run(copy) } finally { copy.close() }
  }
  const titlesIn = (file) => read(file, (copy) => copy.prepare('SELECT title FROM Todos ORDER BY title').all().map((row) => row.title))
  if (fs.existsSync('/proc/self/fd')) {
    const data = reset()
    assert.throws(() => fs.renameSync(path.join(data, 'todo.db'), path.join(data, 'x')), { code: 'EBUSY' })
  }
  const day = (date, hour = 9) => new Date(2026, 9, date, hour)
  const restore = (name, now) => {
    const prepared = api.prepareRestore(name, now)
    prepared.keepCurrent()
    return prepared.replace()
  }
  /** 一時フォルダ・-wal・書きかけが残っていない */
  const tidy = (data) => {
    assert.deepEqual(fs.readdirSync(data).filter((name) => name.startsWith('.')), [], '一時フォルダが残った')
    assert.deepEqual(names(data).filter((name) => !name.endsWith('.db')), [], '控えの横に余計なファイルができた')
  }
  const patched = (target, name, replacement, run) => {
    const original = target[name]
    target[name] = replacement(original)
    try { return run() } finally { target[name] = original }
  }
  const failing = (code, message = 'injected') => Object.assign(new Error(message), { code })

  try {
    // 1日1つ。WAL に残っている変更も入り、1つのファイルで開ける
    {
      const data = reset()
      api.createTodo({ title: '朝のタスク' })
      api.getDb().pragma('wal_checkpoint(TRUNCATE)')
      api.createTodo({ title: 'WAL にだけあるタスク' })
      assert.ok(fs.statSync(path.join(data, 'todo.db-wal')).size > 0)
      const first = api.runDailyBackup(day(1))
      assert.equal(first, path.join(backups(data), 'hakobi-2026-10-01.db'))
      assert.deepEqual(titlesIn(first), ['WAL にだけあるタスク', '朝のタスク'])
      assert.deepEqual([...fs.readFileSync(first).subarray(18, 20)], [1, 1], 'WAL ではない形')
      api.createTodo({ title: '昼のタスク' })
      const bytes = fs.readFileSync(first)
      assert.equal(api.runDailyBackup(day(1, 15)), null, '同じ日に2つ目は取らない')
      assert.deepEqual(fs.readFileSync(first), bytes)
      assert.ok(api.runDailyBackup(day(2, 0)), '日をまたいだら取る')
      tidy(data)
      console.log('PASS daily: one consistent single-file snapshot per day, including changes still in WAL')
    }

    // 保持期間の整理で消える分も、控えには残る
    {
      const data = reset()
      const { id } = api.createTodo({ title: '古いアーカイブ' })
      api.archiveTodo(id)
      api.getDb().prepare("UPDATE Todos SET archived_at = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(id)
      const index = fs.readFileSync(path.join(process.cwd(), 'src/main/index.ts'), 'utf8')
      assert.ok(index.indexOf('runDailyBackup()') > 0 && index.indexOf('runDailyBackup()') < index.indexOf('cleanupWarning = runArchiveCleanupSafely()'), '起動時は整理より前に取る')
      api.registerIpcHandlers({}, () => {}, () => {}, () => {}, () => {})
      await handlers.get('app:completeSetup')({}, data)
      const [name] = names(data)
      assert.deepEqual(titlesIn(path.join(backups(data), name)), ['古いアーカイブ'])
      assert.deepEqual(titles(), [], '整理は今までどおり行う')
      // 戻した直後にまた消さない。止めるのは7日間だけ
      const now = new Date()
      assert.equal(restore(name, now), null)
      api.runArchiveCleanup()
      assert.deepEqual(titles(), ['古いアーカイブ'])
      assert.match(api.takeRestoreNotice().detail, /自動削除は、.*日まで止めています/)
      assert.equal(api.isCleanupPaused(new Date(now.getTime() + 6 * 86400000)), true)
      assert.equal(api.isCleanupPaused(new Date(now.getTime() + 8 * 86400000)), false)
      assert.equal(api.isCleanupPaused(new Date(now.getTime() - 400 * 86400000)), false, '時計が先に進んでいたときの遠い日付では休まない')
      // 保持期間は、今と戻す時点の長いほう。0 は「消さない」
      for (const [current, expected] of [['0', '0'], ['400', '400'], ['30', '90']]) {
        api.setSetting('archiveRetentionDays', current)
        assert.equal(restore(name, now), null)
        assert.equal(api.getSetting('archiveRetentionDays'), expected, '今が' + current + '日のとき')
      }
      console.log('PASS retention: the snapshot is taken before cleanup, and a restore pauses cleanup for a week')
    }

    // 新しい順に14個。決まった名前のほかは消さない。前回の書きかけは片付ける
    {
      const data = reset()
      const keep = ['メモ.txt', 'hakobi-2026-09-01 - コピー.db', 'hakobi-backup-20260901-0900.db', 'hakobi-2026-13-45.db', 'hakobi-before-restore-2026-09-01-090000.db', 'x.tmp']
      fs.mkdirSync(path.join(backups(data), 'hakobi-2026-08-01.db'), { recursive: true })
      for (const name of keep) fs.writeFileSync(path.join(backups(data), name), '消さない')
      const leftover = '.hakobi-backup-00000000-0000-0000-0000-000000000000.tmp'
      for (const suffix of ['', '-journal']) fs.writeFileSync(path.join(backups(data), leftover + suffix), '書きかけ')
      for (let date = 1; date <= 20; date += 1) assert.ok(api.runDailyBackup(day(date)))
      const daily = Array.from({ length: 14 }, (_, index) => 'hakobi-2026-10-' + String(index + 7).padStart(2, '0') + '.db')
      assert.deepEqual(names(data), [...keep, ...daily, 'hakobi-2026-08-01.db'].sort())
      // 何か月も使わなくても、日数では消さない
      api.runDailyBackup(new Date(2027, 5, 1))
      assert.equal(api.getLocalBackupInfo().files.filter((file) => file.kind === 'daily').length, 14)
      // PC の時計が戻っても、いま取った分は残す
      assert.ok(fs.existsSync(api.runDailyBackup(day(1))))
      console.log('PASS keep: newest 14 by count; other files, folders and names are never removed')
    }

    // 取れないとき: 起動は止めず、古い分も消さない。1時間は繰り返さない
    {
      const data = reset()
      api.createTodo({ title: 'タスク' })
      for (let date = 1; date <= 14; date += 1) api.runDailyBackup(day(date))
      const before = names(data)
      const lowSpace = () => () => ({ bavail: 100, bsize: 1024 * 1024 })
      patched(fs, 'statfsSync', lowSpace, () => assert.equal(api.runDailyBackup(day(15)), null))
      assert.match(api.getLocalBackupInfo().failure.reason, /空きが足りません（あと 1\d\dMB/)
      assert.deepEqual(names(data), before)
      assert.equal(api.runDailyBackup(new Date(day(15).getTime() + 59 * 60000)), null, '1時間は試さない')
      assert.ok(api.runDailyBackup(new Date(day(15).getTime() + 61 * 60000)))
      assert.equal(api.getLocalBackupInfo().failure, null)
      // 空きが分からない場所では、調べずに取る
      patched(fs, 'statfsSync', () => () => { throw failing('ENOSYS') }, () => assert.ok(api.runDailyBackup(day(16))))
      const kept = names(data)
      patched(fs, 'renameSync', () => () => { throw failing('EIO') }, () => assert.equal(api.runDailyBackup(day(17)), null))
      assert.match(api.getLocalBackupInfo().failure.reason, /読み書きできません/)
      assert.deepEqual(names(data), kept, '書きかけを残さず、古い分も消さない')
      // ウイルス対策ソフトなどが少しのあいだ開いていても取れる
      let busy = 3
      patched(fs, 'renameSync', (original) => (from, to) => { if (busy-- > 0) throw failing('EBUSY'); return original(from, to) },
        () => assert.ok(api.runDailyBackup(day(18))))
      // 置き場所を作れない
      const blocked = reset((dir) => { fs.mkdirSync(dir); fs.writeFileSync(path.join(dir, 'backups'), 'フォルダではない') })
      assert.equal(api.runDailyBackup(day(1)), null)
      assert.match(api.getLocalBackupInfo().failure.reason, /書き込めません/)
      assert.equal(fs.readFileSync(path.join(blocked, 'backups'), 'utf8'), 'フォルダではない')
      console.log('PASS failures: low space, rename errors and a blocked folder never stop the app or remove older snapshots')
    }

    // 戻す → 戻し直す
    {
      const data = reset()
      const { id } = api.createTodo({ title: '前からのタスク' })
      api.startTimer(id)
      api.setReminder(api.getDb(), id, null, new Date(Date.now() + 60000).toISOString())
      const other = api.createTodo({ title: '先の予定' })
      api.setReminder(api.getDb(), other.id, null, new Date(Date.now() + 86400000 * 30).toISOString())
      const daily = path.basename(api.runDailyBackup())
      const bytes = fs.readFileSync(path.join(backups(data), daily))
      api.stopTimer('')
      api.createTodo({ title: 'あとのタスク' })
      api.startTimer(id)
      api.getDb().prepare("UPDATE RunningState SET start_time = ?").run(new Date(Date.now() - 600000).toISOString())
      const old = api.getDb()
      assert.equal(restore(daily, new Date(Date.now() + 120000)), null)
      assert.equal(old.open, false)
      assert.deepEqual(titles(), ['先の予定', '前からのタスク'])
      assert.equal(api.getRunningState(), undefined, '計測中の印は消す')
      assert.equal(api.getReminder(api.getDb(), id, null), null, '時刻を過ぎた「あとで知らせる」は消す')
      assert.ok(api.getReminder(api.getDb(), other.id, null), '先の分は残す')
      const notice = api.takeRestoreNotice()
      assert.match(notice.message, /^\d+月\d+日 \d+:\d\dの状態に戻しました$/)
      assert.match(notice.detail, /戻す前のデータ/)
      assert.match(notice.detail, /1件は取り消しました/)
      assert.equal(api.takeRestoreNotice(), null, '知らせは1回だけ')
      assert.deepEqual(fs.readFileSync(path.join(backups(data), daily)), bytes, '控えは書き換えない')
      tidy(data)
      api.createTodo({ title: '戻したあとのタスク' })
      assert.equal(api.runDailyBackup(), null, '今日の分は二重に取らない')

      const before = api.getLocalBackupInfo().files.find((file) => file.kind === 'before_restore')
      assert.match(before.name, /^hakobi-before-restore-\d{4}-\d\d-\d\d-\d{6}\.db$/)
      assert.ok(Math.abs(Date.parse(before.takenAt) - Date.now()) < 20000)
      assert.equal(restore(before.name), null)
      assert.deepEqual(titles(), ['あとのタスク', '先の予定', '前からのタスク'])
      assert.equal(api.getRunningState(), undefined)
      const seconds = api.getWorkLogsByTodo(id).map((log) => log.duration_seconds)
      assert.equal(seconds.length, 2)
      assert.ok(seconds.some((value) => value >= 595 && value < 660), '戻す直前まで計っていた分は、作業記録に残る')
      assert.equal(api.getLocalBackupInfo().files.filter((file) => file.kind === 'before_restore').length, 2)

      // 戻す前のデータは新しい5個。いま選んだものは数を超えても消さない
      for (let hour = 1; hour <= 6; hour += 1) fs.copyFileSync(path.join(backups(data), daily), path.join(backups(data), 'hakobi-before-restore-2026-01-01-0' + hour + '0000.db'))
      assert.equal(restore('hakobi-before-restore-2026-01-01-010000.db'), null)
      const kept = api.getLocalBackupInfo().files.filter((file) => file.kind === 'before_restore').map((file) => file.name)
      assert.equal(kept.length, 6)
      assert.ok(kept.includes('hakobi-before-restore-2026-01-01-010000.db'))
      assert.ok(fs.existsSync(path.join(backups(data), daily)))
      tidy(data)
      console.log('PASS restore: back to the snapshot and forward again, without changing the snapshot files')
    }

    // 使えない控え・変な名前は断り、何も変えない
    {
      const data = reset()
      api.createTodo({ title: 'いまのタスク' })
      const daily = path.basename(api.runDailyBackup())
      fs.copyFileSync(path.join(backups(data), daily), path.join(data, 'hakobi-2026-01-01.db'))
      const write = (name, bytes) => fs.writeFileSync(path.join(backups(data), name), bytes)
      write('hakobi-2026-01-02.db', 'データベースではない'.repeat(500))
      write('hakobi-2026-01-03.db', '')
      const torn = fs.readFileSync(path.join(backups(data), daily))
      torn.fill(0xff, 4096, torn.length - 4096)
      write('hakobi-2026-01-04.db', torn)
      write('hakobi-2026-01-05.db', fs.readFileSync(path.join(backups(data), daily)).subarray(0, 8192))
      const empty = new Database(path.join(backups(data), 'hakobi-2026-01-06.db'))
      empty.exec('CREATE TABLE Other (id)')
      empty.close()
      fs.symlinkSync(path.join(data, 'todo.db'), path.join(backups(data), 'hakobi-2026-01-07.db'))
      fs.writeFileSync(path.join(backups(data), 'ほか.db'), '')
      const live = api.getDb()
      const listed = names(data)
      for (const [name, reason] of [
        ...['..\\hakobi-2026-01-01.db', '../hakobi-2026-01-01.db', '/etc/passwd', path.join(data, 'hakobi-2026-01-01.db'), 'todo.db', 'ほか.db', 'hakobi-2026-01-01.db', 'hakobi-2026-01-07.db',
          daily + '\n', '', null, undefined, 5, [daily], { toString: () => daily }].map((name) => [name, /見つかりません/]),
        ...[2, 3, 4, 5, 6].map((date) => ['hakobi-2026-01-0' + date + '.db', /壊れています/])
      ]) assert.throws(() => api.prepareRestore(name), (error) => reason.test(error.message) && /データは変えていません/.test(error.message), String(name))
      assert.equal(api.getDb(), live)
      assert.equal(live.open, true)
      assert.deepEqual(titles(), ['いまのタスク'])
      assert.deepEqual(names(data), listed, '控えの横に -wal などを作らない')
      assert.equal(api.getLocalBackupInfo().files.some((file) => file.name === 'hakobi-2026-01-07.db'), false)
      tidyStaging(data)
      console.log('PASS refuse: odd names, paths, links and damaged snapshots are refused with nothing changed')
    }

    // 途中で失敗したら、元のデータのまま
    {
      const data = reset()
      api.createTodo({ title: '控えのタスク' })
      const daily = path.basename(api.runDailyBackup())
      api.createTodo({ title: '今のタスク' })
      const live = path.join(data, 'todo.db')
      const both = ['今のタスク', '控えのタスク']
      // 戻す前のデータを残せない → 中止
      let prepared = api.prepareRestore(daily)
      patched(fs, 'statfsSync', () => () => ({ bavail: 0, bsize: 4096 }), () => assert.throws(() => prepared.keepCurrent(), /データは変えていません.*空きが足りません/))
      prepared.cancel()
      patched(fs, 'renameSync', () => () => { throw failing('ENOSPC') }, () => {
        prepared = api.prepareRestore(daily)
        assert.throws(() => prepared.keepCurrent(), /空きが足りません/)
      })
      prepared.cancel()
      assert.deepEqual(titles(), both)
      assert.deepEqual(names(data), [daily])
      // 入れ替えの各段階で失敗
      const isLive = (file) => file === live
      for (const [label, name, replacement] of [
        ['todo.db が使われている', 'renameSync', (original) => (from, to) => { if (isLive(from)) throw failing('EPERM'); return original(from, to) }],
        ['写しを置けない', 'renameSync', (original) => (from, to) => { if (isLive(to) && !from.includes('previous')) throw failing('EIO'); return original(from, to) }]
      ]) {
        prepared = api.prepareRestore(daily)
        prepared.keepCurrent()
        const message = patched(fs, name, replacement, () => prepared.replace())
        assert.match(message, /元のデータに戻しました/, label)
        assert.equal(api.getDb().open, true)
        assert.deepEqual(titles(), both, label)
        tidy(data)
      }
      // 置いたあとに開けない。-wal が残っていても一緒に戻る
      prepared = api.prepareRestore(daily)
      prepared.keepCurrent()
      const staging = fs.readdirSync(data).find((name) => name.startsWith('.hakobi-restore-'))
      fs.writeFileSync(path.join(data, staging, 'todo.db'), '壊れた写し'.repeat(1000))
      const message = patched(Database.prototype, 'close', (original) => function () {
        const closed = original.call(this)
        if (this.name === live && !fs.existsSync(live + '-wal')) fs.writeFileSync(live + '-journal', '')
        return closed
      }, () => prepared.replace())
      assert.match(message, /元のデータに戻しました/)
      assert.deepEqual(titles(), both)
      tidy(data)

      // 元のファイルを戻すことにも失敗したら、次に開いたときに戻す
      prepared = api.prepareRestore(daily)
      prepared.keepCurrent()
      let moved = false
      const stuck = patched(fs, 'renameSync', (original) => (from, to) => {
        if (moved) throw failing('EIO')
        moved = isLive(from)
        return original(from, to)
      }, () => prepared.replace())
      assert.match(stuck, /元のデータは .*previous.* にあります/)
      assert.equal(fs.existsSync(live), false)
      assert.equal(api.openLocalData(), true)
      assert.equal(dialogs.length, 0)
      assert.deepEqual(titles(), both)
      tidy(data)
      console.log('PASS rollback: a failure at any step keeps or recovers the original data')
    }

    // 今のデータに壊れている所があって控えを作れなくても、元のファイルを残して戻せる
    {
      const data = reset()
      for (let index = 0; index < 400; index += 1) api.createTodo({ title: 'タスク' + index, description: 'あ'.repeat(200) })
      const daily = path.basename(api.runDailyBackup())
      const live = path.join(data, 'todo.db')
      api.getDb().close()
      const bytes = fs.readFileSync(live)
      bytes.fill(0xff, bytes.length - 4096 * 30, bytes.length - 4096 * 10)
      fs.writeFileSync(live, bytes)
      api.initDb()
      assert.equal(api.runDailyBackup(new Date(Date.now() + 86400000)), null)
      assert.match(api.getLocalBackupInfo().failure.reason, /壊れている所/)
      assert.equal(restore(daily), null)
      assert.equal(titles().length, 400)
      assert.match(api.takeRestoreNotice().detail, /todo\.db\.broken-/)
      assert.ok(fs.readdirSync(data).some((name) => /^todo\.db\.broken-\d{8}-\d{6}$/.test(name)))
      tidy(data)
      console.log('PASS damaged live data: restoring still works and the damaged file is kept')
    }

    // 古い版の控え（列と表が足りない）も、今の形にそろえて開く
    {
      const data = reset()
      api.createTodo({ title: '今のタスク' })
      fs.mkdirSync(backups(data))
      const file = path.join(backups(data), 'hakobi-2026-01-01.db')
      const old = new Database(file)
      old.exec(`
        CREATE TABLE Categories (id TEXT PRIMARY KEY, name TEXT NOT NULL, color TEXT NOT NULL);
        CREATE TABLE Todos (id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT DEFAULT '', memo TEXT DEFAULT '', category_id TEXT,
          priority INTEGER DEFAULT 2, status TEXT DEFAULT 'active', due_date TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, completed_at TEXT, archived_at TEXT);
        CREATE TABLE SubTasks (id TEXT PRIMARY KEY, todo_id TEXT NOT NULL, title TEXT NOT NULL, done INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0, created_at TEXT NOT NULL);
        CREATE TABLE WorkLogs (id TEXT PRIMARY KEY, todo_id TEXT NOT NULL, start_time TEXT NOT NULL, end_time TEXT, duration_seconds INTEGER, note TEXT DEFAULT '', created_at TEXT NOT NULL);
        CREATE TABLE RunningState (id INTEGER PRIMARY KEY, todo_id TEXT NOT NULL, start_time TEXT NOT NULL);
        CREATE TABLE Settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        INSERT INTO Todos (id, title, created_at, updated_at) VALUES ('old', '昔のタスク', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
        INSERT INTO SubTasks (id, todo_id, title, created_at) VALUES ('sub', 'old', '昔の子', '2026-01-01T00:00:00.000Z');
      `)
      old.close()
      const bytes = fs.readFileSync(file)
      assert.equal(restore('hakobi-2026-01-01.db'), null)
      assert.deepEqual(titles(), ['昔のタスク'])
      assert.equal(api.getSubTasksByTodo('old')[0].title, '昔の子')
      api.updateTodo('old', { title: '昔のタスク（直した）', start_date: '2026-01-05' })
      assert.deepEqual(fs.readFileSync(file), bytes, '控えの版は上げない')
      console.log('PASS old version: a snapshot without newer columns is upgraded in a copy')
    }

    // 保存先の変更: 古い控えは前の場所に残り、新しい場所でその日の分から始まる
    {
      const data = reset()
      api.createTodo({ title: '移すタスク' })
      const daily = path.basename(api.runDailyBackup())
      const next = path.join(temporary, 'moved')
      fs.mkdirSync(path.join(next, 'backups'), { recursive: true })
      assert.deepEqual(api.changeLocalDataDirectory(next), { moved: true })
      assert.deepEqual(names(data), [daily])
      assert.deepEqual(api.getLocalBackupInfo(), { directory: path.join(fs.realpathSync(next), 'backups'), keep: 14, files: [], failure: null })
      assert.ok(api.runDailyBackup())
      assert.deepEqual(names(next), [daily])
      console.log('PASS move: the old location keeps its snapshots and the new one starts the same day')
    }

    // 起動時の案内から戻す
    {
      const RESTORE = 'バックアップから戻す'
      const usual = ['もう一度試す', '別のフォルダを選ぶ', '終了']
      const data = reset()
      const live = path.join(data, 'todo.db')
      const boot = (...buttons) => {
        if (api.getDb()?.open) api.getDb().close()
        dialogs.length = 0
        presses.push(...buttons)
        const result = api.openLocalData()
        assert.deepEqual(presses, [])
        return result
      }
      api.createTodo({ title: 'おととい' })
      api.runDailyBackup(day(1))
      api.createTodo({ title: 'きのう' })
      api.runDailyBackup(day(2))
      fs.writeFileSync(path.join(backups(data), 'hakobi-2026-10-03.db'), '使えない控え')
      // PC の時計が先に進んでいた日の控えがあっても、ふだんの新しい控えを勧める
      fs.copyFileSync(path.join(backups(data), 'hakobi-2026-10-01.db'), path.join(backups(data), 'hakobi-2999-01-01.db'))
      api.getDb().close()
      const good = fs.readFileSync(live)
      fs.writeFileSync(live, '壊れた'.repeat(1000))
      assert.equal(boot(RESTORE, 'やめる', '終了'), false)
      assert.deepEqual(dialogs[0].buttons, [...usual, RESTORE])
      assert.equal(dialogs[0].cancelId, 2)
      assert.match(dialogs[1].message, /10月2日.*のバックアップから戻しますか/)
      assert.equal(fs.readFileSync(live, 'utf8'), '壊れた'.repeat(1000))
      // 途中で失敗したら、壊れたファイルも元の名前のまま
      patched(fs, 'renameSync', (original) => (from, to) => { if (to === live && from.includes('.hakobi-restore-')) throw failing('EIO'); return original(from, to) },
        () => assert.equal(boot(RESTORE, '戻す', '閉じる', '終了'), false))
      assert.match(dialogs[2].message, /戻せませんでした/)
      assert.equal(fs.readFileSync(live, 'utf8'), '壊れた'.repeat(1000))
      assert.deepEqual(fs.readdirSync(data).filter((name) => /broken|restore/.test(name)), [])
      assert.equal(boot(RESTORE, '戻す'), true)
      assert.deepEqual(titles(), ['おととい', 'きのう'])
      const broken = fs.readdirSync(data).filter((name) => name.includes('.broken-'))
      assert.equal(broken.length, 1)
      assert.match(broken[0], /^todo\.db\.broken-\d{8}-\d{6}$/)
      assert.equal(fs.readFileSync(path.join(data, broken[0]), 'utf8'), '壊れた'.repeat(1000))
      assert.ok(api.takeRestoreNotice().detail.includes(broken[0]))

      // todo.db だけなくなった
      api.getDb().close()
      fs.unlinkSync(live)
      fs.writeFileSync(live + '-wal', '取り残された WAL')
      assert.equal(boot(RESTORE, '戻す'), true)
      assert.deepEqual(titles(), ['おととい', 'きのう'])
      const wal = fs.readdirSync(data).find((name) => /^todo\.db\.broken-\d{8}-\d{6}-wal$/.test(name))
      assert.equal(fs.readFileSync(path.join(data, wal), 'utf8'), '取り残された WAL', '別のデータの WAL を、戻したデータに当てない')
      assert.doesNotMatch(dialogs[1].detail, /今のファイル/)
      // 案内を出しているあいだに元のファイルが戻ったら、それを開く
      api.getDb().close()
      fs.unlinkSync(live)
      assert.equal(boot(() => { fs.writeFileSync(live, good); return RESTORE }), true)
      assert.equal(dialogs.length, 1)

      // ほかの理由では勧めない
      api.getDb().close()
      fs.rmSync(live)
      fs.mkdirSync(live)
      assert.equal(boot('終了'), false)
      assert.deepEqual(dialogs[0].buttons, usual, '読めないだけのときは勧めない')
      fs.rmdirSync(live)
      // 使える控えがなければ勧めない
      for (const name of names(data)) fs.writeFileSync(path.join(backups(data), name), '壊れた')
      assert.equal(boot('終了'), false)
      assert.deepEqual(dialogs[0].buttons, usual)
      console.log('PASS startup: a broken or missing todo.db offers the newest usable snapshot and keeps the broken file')
    }

    // 画面から呼ぶ入口
    {
      const data = reset()
      const calls = []
      api.registerIpcHandlers({}, () => {}, () => {}, () => {}, () => {}, () => {}, async (name) => { calls.push(name); return true })
      await assert.rejects(handlers.get('dataBackup:openFolder')({}), /まだありません/)
      api.runDailyBackup()
      await handlers.get('dataBackup:openFolder')({})
      assert.deepEqual(opened, [backups(data)])
      const info = handlers.get('dataBackup:info')({})
      assert.equal(info.files.length, 1)
      assert.equal(info.files[0].takenAt.length, 24)
      assert.equal(await handlers.get('dataBackup:restore')({}, 'x'), true)
      assert.deepEqual(calls, ['x'])
      console.log('PASS ipc: info, folder and restore entry points')
    }
    console.log('Local backup checks passed')
  } catch (error) {
    console.error = originalError
    console.error(errors.slice(-3))
    console.error(error)
    process.exitCode = 1
  } finally {
    console.error = originalError
    if (api.getDb()?.open) api.getDb().close()
  }

  function tidyStaging(data) {
    assert.deepEqual(fs.readdirSync(data).filter((name) => name.startsWith('.')), [], '一時フォルダが残った')
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1 }).finally(() => {
  assert.equal(path.dirname(path.resolve(temporary)), path.resolve(modules))
  assert.ok(path.basename(temporary).startsWith('.local-backup-test-'))
  fs.rmSync(temporary, { recursive: true, force: true })
})
