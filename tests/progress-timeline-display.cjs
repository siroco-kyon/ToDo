const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { buildSync } = require('esbuild')

const root = path.resolve(__dirname, '..')
const dir = fs.mkdtempSync(path.join(root, 'node_modules', '.progress-sort-test-'))
try {
  const sourcePath = path.join(root, 'src/renderer/src/components/ProgressTimeline.tsx')
  const output = path.join(dir, 'timeline.cjs')
  buildSync({
    stdin: {
      contents: fs.readFileSync(sourcePath, 'utf8') + '\nexport { sortNotes, isUnseen, noteHasUnseen }; export { countUnseenActivity } from "../lib/progressActivity";',
      resolveDir: path.dirname(sourcePath), loader: 'tsx', sourcefile: sourcePath
    },
    outfile: output, bundle: true, platform: 'node', format: 'cjs', packages: 'external'
  })
  const { sortNotes, isUnseen, noteHasUnseen, countUnseenActivity } = require(output)
  const seen = { since: '2026-10-01T00:00:00.000Z', items: new Map() }
  const other = { id: 'p1', todo_id: 'task1', user_id: 'peer', created_at: '2026-10-02T10:00:00.000Z' }
  const reply = { ...other, id: 'reply' }
  const thread = { ...other, comments: [reply, { ...other, id: 'self', user_id: 'me' }] }
  const filtered = { ...other, id: 'p2', todo_id: 'task2' }
  const count = (hidden = []) => countUnseenActivity([thread, filtered], 'me', seen, new Set(hidden))
  assert.equal(count(), 3)
  seen.items.set(other.id, other.created_at)
  assert.equal(isUnseen(other, 'me', seen), false)
  assert.equal(noteHasUnseen(thread, 'me', seen), true, '見えていない返信は未読のまま')
  assert.equal(count(['task2']), 1)
  seen.items.set(reply.id, reply.created_at)
  assert.equal(count(), 1, '同じ時刻でも、絞り込んでいた投稿を既読にしない')
  assert.equal(noteHasUnseen(thread, 'me', seen), false)
  const rows = [
    { id: 'new', created_at: '2026-10-05T03:00:00.000Z', last_activity_at: '2026-10-05T03:00:00.000Z' },
    { id: 'old', created_at: '2026-10-01T03:00:00.000Z', last_activity_at: '2026-10-06T03:00:00.000Z' }
  ].map((note) => ({ ...note, todo_title: '同じタスク', category_name: '同じカテゴリ', author_name: '同じ投稿者' }))
  for (const mode of ['newest', 'todo', 'category', 'author']) {
    assert.deepEqual(sortNotes(rows, mode).map((note) => note.id), ['old', 'new'])
  }
  assert.deepEqual(sortNotes(rows, 'oldest').map((note) => note.id), ['new', 'old'])
  assert.deepEqual(rows.map((note) => note.id), ['new', 'old'], '元の配列を変更しない')
  const deletedReply = { ...rows[1], last_activity_at: rows[1].created_at }
  assert.deepEqual(sortNotes([rows[0], deletedReply], 'newest').map((note) => note.id), ['new', 'old'])
  const held = new Map([['old', rows[1].created_at]])
  for (const mode of ['newest', 'todo', 'category', 'author']) {
    assert.deepEqual(sortNotes(rows, mode, held).map((note) => note.id), ['new', 'old'], '自分の返信では投稿を移さない')
  }
  assert.deepEqual(sortNotes(rows, 'newest').map((note) => note.id), ['old', 'new'], '更新後は直近の動きで並べる')
  const ties = [{ ...rows[0], id: 'b' }, { ...rows[0], id: 'a' }]
  assert.deepEqual(sortNotes(ties, 'newest').map((note) => note.id), ['a', 'b'])
  const groups = [{ ...rows[0], todo_title: 'A' }, { ...rows[1], todo_title: 'B' }]
  assert.deepEqual(sortNotes(groups, 'todo').map((note) => note.id), ['new', 'old'])
  // つぶやき（タスクなし）は、時間の順では進捗ログと混ぜ、タスク別・カテゴリ別では最後にまとめる
  const tweet = { ...rows[0], id: 'tweet', todo_id: null, todo_title: null, category_name: null, last_activity_at: '2026-10-07T03:00:00.000Z' }
  const order = (mode) => sortNotes([tweet, ...rows], mode).map((note) => note.id)
  assert.deepEqual(order('newest'), ['tweet', 'old', 'new'])
  for (const mode of ['todo', 'category']) assert.deepEqual(order(mode), ['old', 'new', 'tweet'])
  console.log('Progress timeline display order checks passed')
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
}
