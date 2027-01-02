const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { build, buildSync } = require('esbuild')

// 「あとで知らせる」と「次は「B」」の、日時の候補・文と、個人用デスクトップ版のDBと通知
const root = path.resolve(__dirname, '..')
function load(file) {
  const bundle = buildSync({ entryPoints: [path.join(root, 'src/renderer/src/lib', file)], bundle: true, write: false, format: 'cjs', platform: 'node' }).outputFiles[0].text
  const loaded = { exports: {} }
  new Function('module', 'exports', bundle)(loaded, loaded.exports)
  return loaded.exports
}

{
  const { reminderChoices, reminderTime } = load('reminder.ts')
  const labels = (...now) => reminderChoices(new Date(...now)).map((choice) => choice.label)
  assert.deepEqual(labels(2026, 11, 28, 9, 5, 30), ['1時間後（10:05）', '今日の夕方（17:00）', '明日の朝（12/29 9:00）'])
  assert.deepEqual(labels(2026, 11, 28, 17, 0), ['1時間後（18:00）', '明日の朝（12/29 9:00）'], '過ぎた夕方は出さない')
  assert.deepEqual(reminderChoices(new Date(2026, 11, 28, 23, 30)).map((choice) => choice.at.getTime()), [new Date(2026, 11, 29, 0, 30).getTime(), new Date(2026, 11, 29, 9).getTime()])
  assert.match(reminderTime(new Date(new Date().getFullYear(), 11, 29, 9, 0).toISOString()), /^12\/29 9:00$/)

  const { timerStopNotice } = load('workLog.ts')
  const year = new Date().getFullYear()
  assert.equal(timerStopNotice({}), '')
  assert.equal(timerStopNotice({ next_ready: { title: '製造', from: null, count: 1 } }), '。次は「製造」')
  assert.equal(timerStopNotice({ stopped_timer_seconds: 120, next_ready: { title: '製造', from: `${year}-12-30`, count: 3 } }), '。計測も止めました（2分）。次は「製造」ほか2件（12/30から）')
}

async function main() {
  const dir = fs.mkdtempSync(path.join(root, 'node_modules', '.task-notifications-test-'))
  try {
    await build({
      stdin: { contents: "export * from './db'; export { showDueReminders, startDueNotifications } from './notifications'; export { getReminder, setReminder } from '../../server/src/shared/reminders'", resolveDir: path.join(root, 'src/main'), loader: 'ts' },
      outfile: path.join(dir, 'main.cjs'), platform: 'node', format: 'cjs', bundle: true, packages: 'external',
      plugins: [{ name: 'fixture', setup(builder) {
        builder.onResolve({ filter: /^(electron|\.\/config)$/ }, (args) => ({ path: args.path, namespace: 'fixture' }))
        builder.onLoad({ filter: /.*/, namespace: 'fixture' }, (args) => ({ loader: 'js', contents: args.path === 'electron'
          ? 'export class Notification { constructor(options) { this.options = options; this.on = (name, run) => { this[name] = run }; this.show = () => globalThis.shown.push(this) } }'
          : `export const getDataDir = () => ${JSON.stringify(path.join(dir, 'data'))}` }))
      } }]
    })
    const runner = path.join(dir, 'run.cjs')
    fs.writeFileSync(runner, `
      const assert = require('node:assert/strict')
      const app = require('./main.cjs')
      globalThis.shown = []
      app.initDb()
      const db = app.getDb()
      try {
        const task = (title) => app.createTodo({ title }).id
        const [a, a2, b] = ['設計', '調査', '製造'].map(task)
        app.createTodoDependency(a, b, 0)
        app.createTodoDependency(a2, b, 0)
        assert.equal(app.updateTodo(a, { status: 'done' }).next_ready, undefined, '先行が残っているうちは出さない')
        assert.deepEqual(app.updateTodo(a2, { progress: 100 }).next_ready, { title: '製造', from: null, count: 1 })
        app.archiveTodo(a2)
        assert.equal(app.updateTodo(a2, { status: 'done' }).next_ready, undefined, 'アーカイブも終わった扱いなので、完了に戻しても出し直さない')

        const hour = new Date(Date.now() + 3600000).toISOString()
        assert.equal(app.setReminder(db, b, null, hour), hour)
        assert.equal(app.setReminder(db, a, null, hour), hour)
        db.close(); app.initDb()
        assert.equal(app.getReminder(app.getDb(), b, null), hour, '開き直しても残る')
        const opened = []
        assert.equal(app.showDueReminders((id) => opened.push(id)), false)
        app.getDb().prepare('UPDATE TodoReminders SET remind_at = ?').run('2026-01-01T00:00:00.000Z')
        assert.equal(app.showDueReminders((id) => opened.push(id)), true)
        assert.deepEqual(shown.map((item) => item.options.body), ['「製造」'], '完了したタスクの分は出さない')
        shown[0].click()
        assert.deepEqual(opened, [b])
        assert.equal(app.showDueReminders(() => {}), false, '1回だけ')
        app.setReminder(app.getDb(), b, null, hour)
        app.deleteTodo(b)
        assert.equal(app.getReminder(app.getDb(), b, null), null)

        // 期限の通知。押すと、出したタスクを渡す（1件ならそのタスク、2件以上なら今日の予定を開く）。2回始めても確認は1つ
        const now = new Date()
        const today = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-')
        const hourly = []
        const original = globalThis.setInterval
        globalThis.setInterval = (run, ms) => { hourly.push({ run, ms }); return original(() => {}, 1 << 30).unref() }
        try {
          shown.length = 0
          const due = app.createTodo({ title: '今日まで', due_date: today }).id
          const pressed = []
          app.startDueNotifications((ids) => pressed.push(ids))
          app.startDueNotifications(() => assert.fail('2つ目は動かない'))
          assert.deepEqual(hourly.map((item) => item.ms), [3600000])
          assert.equal(shown.length, 1)
          shown[0].click()
          const second = app.createTodo({ title: 'これも今日まで', due_date: today }).id
          hourly[0].run()
          assert.equal(shown.length, 2)
          shown[1].click()
          assert.deepEqual(pressed.map((ids) => [...ids].sort()), [[due], [due, second].sort()])
          // 「2日前から」なら、今日から2日後までの期限を全部、近い順に出す
          const later = (days) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days).toLocaleDateString('sv-SE')
          for (const [title, days] of [['あさって', 2], ['あした', 1], ['3日後', 3], ['過ぎた', -1]]) app.createTodo({ title, due_date: later(days) })
          app.setSetting('notifyBeforeDays', '2')
          hourly[0].run()
          assert.equal(shown[2].options.title, '📋 期限が近いタスク (4件)')
          assert.deepEqual(shown[2].options.body.split('\\n').map((line) => line.replace('これも', '')), ['• 今日：今日まで', '• 今日：今日まで', '• 明日：あした', '• 2日後：あさって'])
        } finally { globalThis.setInterval = original }
        console.log('task-notifications-desktop: ok')
      } finally { app.getDb().close() }
    `)
    // Electron用のbetter-sqlite3を、実際のElectron ABIで検証する。
    const result = spawnSync(require('electron'), [runner], { cwd: root, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8' })
    process.stdout.write(result.stdout ?? '')
    process.stderr.write(result.stderr ?? '')
    if (result.error) throw result.error
    process.exitCode = result.status ?? 1
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1 })
