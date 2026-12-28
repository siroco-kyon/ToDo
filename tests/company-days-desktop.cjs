const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { buildSync } = require('esbuild')

// 個人用の DB でも、休業日・行事を保存でき、「営業日で数える」一括変更が休業日を飛ばすことを確かめる
const root = path.resolve(__dirname, '..')
const dir = fs.mkdtempSync(path.join(root, 'node_modules', '.company-days-test-'))
try {
  const source = fs.readFileSync(path.join(root, 'src/main/db.ts'), 'utf8')
  const configImport = "import { getDataDir } from './config'"
  if (!source.includes(configImport)) throw new Error('テスト用の保存先を設定できません')
  buildSync({
    stdin: {
      contents: `${source.replace(configImport, `const getDataDir = () => ${JSON.stringify(path.join(dir, 'data'))}`)}
export * from '../../server/src/shared/company-days'`,
      resolveDir: path.join(root, 'src/main'), loader: 'ts', sourcefile: 'db.ts'
    },
    outfile: path.join(dir, 'db.cjs'), platform: 'node', format: 'cjs', bundle: true, packages: 'external'
  })
  const runner = path.join(dir, 'run.cjs')
  fs.writeFileSync(runner, `
    const assert = require('node:assert/strict')
    const db = require('./db.cjs')
    db.initDb()
    try {
      const todo = db.createTodo({ title: '1営業日ずらす', status: 'active', start_date: '2026-12-29', due_date: '2026-12-29' })
      const shift = { ids: [todo.id], kind: 'shift', days: 1, business: true }
      assert.match(db.batchTodos(shift).changes[0].after, /^2026-12-30/)
      const day = db.saveCompanyDay(db.getDb(), { kind: 'closed', name: '冬季休業', start_date: '2026-12-30', end_date: '2027-01-05' })
      db.saveCompanyDay(db.getDb(), { kind: 'event', name: '全停電', start_date: '2027-01-06' })
      assert.match(db.batchTodos(shift).changes[0].after, /^2027-01-06/, '休業日だけを飛ばし、行事は飛ばさない')
      assert.equal(db.getAllTodos().find((item) => item.id === todo.id).start_date, '2026-12-29', '登録しても日程は動かない')
      const nextDue = (data) => {
        const made = db.createTodo({ title: '繰り返し', status: 'active', ...data })
        db.updateTodo(made.id, { status: 'done' })
        return db.getAllTodos().find((item) => item.recurrence_source_id === made.id).due_date.slice(0, 10)
      }
      assert.equal(nextDue({ due_date: '2026-11-30', recurrence: 'monthly', recurrence_rule: 'last-workday' }), '2026-12-29', '最終営業日は休業日を除く')
      assert.equal(nextDue({ due_date: '2026-12-24', recurrence: 'weekly', recurrence_skip_holidays: 1 }), '2027-01-06', '祝日のスキップは休業日も飛ばす')
      assert.equal(nextDue({ due_date: '2026-12-24', recurrence: 'weekly' }), '2026-12-31', 'スキップしない繰り返しは変わらない')
      db.getDb().close()
      db.initDb()
      assert.deepEqual(db.listCompanyDays(db.getDb()).map((item) => item.name), ['冬季休業', '全停電'], '開き直しても残る')
      db.deleteCompanyDay(db.getDb(), day.id)
      assert.deepEqual(db.listCompanyDays(db.getDb()).map((item) => item.name), ['全停電'])
      console.log('Desktop company days checks passed')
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
