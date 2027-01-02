const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { buildSync } = require('esbuild')

const root = path.resolve(__dirname, '..')
const dir = fs.mkdtempSync(path.join(root, 'node_modules', '.progress-timeline-test-'))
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
      ) + "\nexport { searchRecords } from '../../server/src/shared/record-search'\nexport { createTweet, deleteTweet, getTweet, toggleTweetReaction } from '../../server/src/shared/tweets'\nexport { moveNoteToTweet, moveTweetToNote } from '../../server/src/shared/move-post'\nexport { postRoot, restorePostIn } from '../../server/src/shared/post-delete'\n",
      resolveDir: path.join(root, 'src/main'), loader: 'ts', sourcefile: 'db.ts'
    }, outfile: dbPath,
    platform: 'node', format: 'cjs', bundle: true, packages: 'external',
  })
  const runner = path.join(dir, 'run.cjs')
  fs.writeFileSync(runner, `
    const db = require('./db.cjs')
    db.initDb()
    try {
      require(${JSON.stringify(path.join(__dirname, 'progress-timeline-scenarios.cjs'))})({
        ...db,
        createComment: db.createProgressNoteComment,
        editNote: db.updateProgressNote,
        editComment: db.updateProgressNoteComment,
        react: (id) => db.toggleProgressNoteReaction(id, '👍')
      })
      // Ctrl+K の「記録」。個人用には利用者と定例の表がない
      const assert = require('node:assert/strict')
      const [open, own] = [0, 1].map((is_personal) => db.createTodo({ title: '記録を探すタスク', is_personal }))
      const note = db.createProgressNote(open.id, 'ｽｲｯﾁの設定を控えた')
      db.createProgressNoteComment(note.id, 'スイッチは2台')
      db.createProgressNote(own.id, 'スイッチの個人メモ')
      db.createTweet(db.getDb(), 'スイッチの音が大きい', null, null)
      const kinds = (hidePersonal) => db.searchRecords(db.getDb(), { query: 'スイッチ', limit: 8, hidePersonal }, null).hits.map((hit) => hit.kind).sort()
      assert.deepEqual(kinds(false), ['note', 'note', 'reply', 'tweet'])
      assert.deepEqual(kinds(true), ['note', 'reply', 'tweet'])
      // 書く場所を間違えた投稿は、返信とリアクションごと移して、元に戻せる
      const sql = db.getDb()
      const said = db.createTweet(sql, '電源を入れ直した', null, null).tweet
      const reply = db.createTweet(sql, '直った', said.id, null)
      db.createTweet(sql, 'よかった', reply.id, null)
      db.toggleTweetReaction(sql, said.id, '🎉', null)
      db.toggleTweetReaction(sql, reply.id, '👍', null)
      const before = db.getTweet(sql, said.id, null)
      db.moveTweetToNote(sql, said.id, open.id, null)
      assert.equal(db.getTweet(sql, said.id, null), null)
      const moved = db.getProgressNotesByTodo(open.id).find((row) => row.id === said.id)
      assert.deepEqual([moved.body, moved.created_at, moved.comment_count, moved.comments[0].replies[0].body, moved.reactions[0].emoji, moved.comments[0].reactions[0].reacted_by_me],
        ['電源を入れ直した', before.created_at, 2, 'よかった', '🎉', true])
      db.moveNoteToTweet(sql, said.id, null)
      assert.deepEqual(db.getTweet(sql, said.id, null), before)
      assert.equal(db.getProgressNote(said.id), undefined)
      db.setProgressNoteNeedsDiscussion(note.id, true)
      assert.throws(() => db.moveNoteToTweet(sql, note.id, null), /要相談にしたことのある/)
      // 消した投稿・返信は、一緒に消えた行ごと元に戻せる
      const rows = () => ['ProgressNotes', 'ProgressNoteComments', 'ProgressNoteReactions', 'ProgressCommentReactions', 'DiscussionState', 'Tweets', 'TweetReactions']
        .map((table) => sql.prepare('SELECT rowid AS "#", * FROM ' + table + ' ORDER BY rowid').all())
      const top = db.createProgressNoteComment(note.id, '返信先').comments.at(-1).id
      db.createProgressNoteComment(note.id, '返信先への返信', top)
      db.toggleProgressNoteReaction(note.id, '🎉')
      db.toggleProgressNoteCommentReaction(top, '👍')
      db.updateProgressNote(note.id, '控え直した')
      db.setProgressNoteNeedsDiscussion(note.id, false)
      const all = rows()
      const check = (id, remove) => {
        remove(id)
        assert.equal(db.postRoot(sql, id), null)
        assert.notDeepEqual(rows(), all)
        for (let press = 0; press < 2; press += 1) assert.equal(db.restorePostIn(sql, id, null).gone, undefined)
        assert.deepEqual(rows(), all)
      }
      check(note.id, db.deleteProgressNote)
      check(top, db.deleteProgressNoteComment)
      check(said.id, (id) => db.deleteTweet(sql, id, null))
      check(reply.id, (id) => db.deleteTweet(sql, id, null))
      db.deleteProgressNoteComment(top)
      db.deleteProgressNote(note.id)
      assert.throws(() => db.restorePostIn(sql, top, null), /返信先の投稿が消えているあいだは/)
      db.restorePostIn(sql, note.id, null)
      db.restorePostIn(sql, top, null)
      assert.deepEqual(rows(), all)
      db.deleteProgressNote(note.id)
      db.deleteTodo(open.id)
      assert.match(db.restorePostIn(sql, note.id, null).gone, /タスクが見つからない/)
      assert.match(db.restorePostIn(sql, 'missing', null).gone, /再起動/)
      console.log('Desktop progress timeline checks passed')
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
