import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyTemplate } from '../src/shared/markdown-template'

test('作業ログのひな形は、題名やメモに書いた記号をそのまま残す', () => {
  assert.equal(applyTemplate('- {{start}} {{note}}', { start: '09:00', note: "$& と $1 と $' と $$" }), "- 09:00 $& と $1 と $' と $$")
  assert.equal(applyTemplate('## {{title}}{{category}}（{{task_min}}分）', { title: '{{task_min}} を直す', category: ' `{{title}}`', task_min: '30' }), '## {{task_min}} を直す `{{title}}`（30分）')
  assert.equal(applyTemplate('{{title}} {{title}} {{unknown}} {{toString}}', { title: '設計' }), '設計 設計 {{unknown}} {{toString}}')
})
