const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { buildSync } = require('esbuild')

const root = path.resolve(__dirname, '..')
const dir = fs.mkdtempSync(path.join(root, 'node_modules', '.progress-report-authors-test-'))
try {
  const sourcePath = path.join(root, 'src/renderer/src/components/ProgressReportModal.tsx')
  const output = path.join(dir, 'report.cjs')
  buildSync({
    stdin: {
      contents: fs.readFileSync(sourcePath, 'utf8') + '\nexport { filterNotesByAuthors, digestToMarkdown };',
      resolveDir: path.dirname(sourcePath), loader: 'tsx', sourcefile: sourcePath
    },
    outfile: output, bundle: true, platform: 'node', format: 'cjs', packages: 'external'
  })
  const { filterNotesByAuthors, digestToMarkdown, TaskReportCard } = require(output)

  const comment = (id, userId, replies = []) => ({ id, user_id: userId, body: id, replies })
  const notes = [
    {
      id: 'mine', todo_id: 't1', user_id: 'me', body: '自分の進捗',
      comments: [
        comment('my-reply', 'me', [comment('co-under-mine', 'co')]),
        comment('co-reply', 'co', [comment('my-answer-to-co', 'me')])
      ]
    },
    { id: 'co-note', todo_id: 't1', user_id: 'co', body: '副担当の進捗', comments: [comment('my-reply-on-co', 'me')] },
    { id: 'unknown', todo_id: 't1', user_id: null, body: '投稿者不明', comments: [] }
  ]

  const mineOnly = filterNotesByAuthors(notes, new Set(['me']))
  assert.deepEqual(mineOnly.map((note) => note.id), ['mine'], '他の人の進捗ログは載せない')
  assert.deepEqual(mineOnly[0].comments.map((c) => c.id), ['my-reply'], '他の人の返信はその下の返信ごと外す')
  assert.deepEqual(mineOnly[0].comments[0].replies, [], '自分の返信に付いた他の人の返信も外す')

  const both = filterNotesByAuthors(notes, new Set(['me', 'co']))
  assert.deepEqual(both.map((note) => note.id), ['mine', 'co-note'])
  assert.equal(both[0].comments[1].replies[0].id, 'my-answer-to-co')

  assert.equal(filterNotesByAuthors(notes, new Set()), notes, 'デスクトップ版（対象IDなし）は絞らない')
  assert.equal(notes[0].comments.length, 2, '元のデータを変更しない')

  // 個人用では書いた人の名前を出さない。チーム用で投稿者が分からないときは「不明」のまま
  const at = '2026-12-28T00:00:00.000Z'
  const row = {
    todo: { id: 't1', title: '設計', progress: 40, priority: 3, due_date: null, memo: '', category_id: null, assignee_name: null },
    subTasks: [],
    notes: [{ id: 'n1', created_at: at, author_name: null, body: '進めた', comments: [{ id: 'c1', author_name: null, body: '補足', replies: [] }] }]
  }
  const digest = { from: '2026-12-28', to: '2026-12-28', users: [] }
  const { createElement } = require('react')
  const { renderToStaticMarkup } = require('react-dom/server')
  const outputs = (team) => [digestToMarkdown(digest, [row], team), renderToStaticMarkup(createElement(TaskReportCard, { row, team }))]
  for (const text of outputs(false)) {
    assert.doesNotMatch(text, /不明/)
    assert.match(text, /進めた/)
    assert.match(text, /補足/)
  }
  assert.match(outputs(false)[0], /^- [^ ]+ [^ ]+: 進めた\n {2}- ↳ 補足$/m)
  for (const text of outputs(true)) assert.match(text, /不明/)

  // 期限を過ぎて終わったタスクの期限は、赤くしない
  const dueCard = (status) => renderToStaticMarkup(createElement(TaskReportCard, { row: { ...row, todo: { ...row.todo, status, due_date: '2026-01-05' } }, team: true }))
  assert.match(dueCard('active'), /--red-500/)
  assert.doesNotMatch(dueCard('done'), /--red-500/)

  // 本文は切らずに、2行目から字下げして載せる。切るのは変更履歴の値だけ
  const long = `${'あ'.repeat(130)}\n- 2行目\n最後の行`
  const [first, ...rest] = long.split('\n')
  const todo = { ...row.todo, status: 'done', progress: 60 }
  const sub = (id, patch) => ({ id, title: id, due_date: null, done: 0, progress: 40, status: 'active', ...patch })
  const full = digestToMarkdown({
    ...digest,
    users: [{
      user_id: null, display_name: '自分', color: '#000', work_minutes: 0, work_log_count: 0, added_subtasks: [],
      added_todos: [{ ...todo, created_at: at }], completed_todos: [{ ...todo, status: 'archived', completed_at: at }],
      task_changes: [{ id: 'x', todo_id: 't1', todo_title: '設計', field: 'memo', old_value: null, new_value: long, created_at: at }],
      notes: [{ id: 'n1', todo_id: 't1', todo_title: '設計', body: long, created_at: at }],
      comments: [{ id: 'c1', todo_title: '設計', parent_comment_id: null, body: long, created_at: at }]
    }]
  }, [{ todo, subTasks: [sub('保留の子', { status: 'on_hold' }), sub('進行の子')], notes: [{ ...row.notes[0], body: long, comments: [{ id: 'c1', author_name: null, body: long, replies: [] }] }] }], false)
  assert.equal(full.split(first).length - 1, 4, '進捗ログ・返信・活動ログ・コメントの本文を全部載せる')
  assert.equal(full.split(`\n${rest.map((line) => `  ${line}`).join('\n')}`).length - 1, 3)
  assert.ok(full.includes(`  - ↳ ${first}\n${rest.map((line) => `    ${line}`).join('\n')}`), '返信は1段深く字下げする')
  assert.match(full, /メモ: 未設定 → あ{117}…/)
  // 完了したものは100%。保留中のサブタスクが分かる
  assert.doesNotMatch(full, /60%/)
  assert.match(full, /保留の子（40%・保留中）/)
  assert.match(full, /進行の子（40%）/)
  const card = renderToStaticMarkup(createElement(TaskReportCard, { row: { todo, subTasks: [sub('保留の子', { status: 'on_hold' })], notes: [] }, team: false }))
  assert.match(card, /100%/)
  assert.match(card, /保留中/)
  const stored = (completed_at) => digestToMarkdown({ ...digest, users: [] }, [{ todo: { ...todo, status: 'archived', completed_at }, subTasks: [], notes: [] }], false)
  assert.match(stored(at), /100%/, '完了してからアーカイブしたものも100%')
  assert.match(stored(null), /60%/)
  console.log('Progress report author filter checks passed')
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
}
