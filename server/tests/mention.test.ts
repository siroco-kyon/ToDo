import assert from 'node:assert/strict'
import test from 'node:test'
import { containsMention, mentionedIds } from '../src/mention'

test('日本語の書き方でも「@名前」をメンションとして拾い、メールアドレスは拾わない', () => {
  assert.equal(containsMention('環境ができました。@管理者 結果を見てください', '管理者'), true)
  assert.equal(containsMention('@佐藤さん お願いします', '佐藤'), true)
  assert.equal(containsMention('@佐藤へ確認しました', '佐藤'), true)
  assert.equal(containsMention('@佐藤', '佐藤'), true)
  assert.equal(containsMention('確認。＠佐藤さん', '佐藤'), true)
  assert.equal(containsMention('＠Sato お願いします', 'sato'), true)
  assert.equal(containsMention('＠佐藤健', '佐藤'), false)
  assert.equal(containsMention('連絡先 foo＠example.com', 'example'), false)
  assert.equal(containsMention('連絡先 ｆｏｏ＠example.com', 'example'), false)
  assert.equal(containsMention('(@sato) thanks', 'sato'), true)
  assert.equal(containsMention('@SATO 確認', 'sato'), true)
  assert.equal(containsMention('@佐藤健 です', '佐藤'), false)
  assert.equal(containsMention('連絡先 sato@example.com', 'example'), false)
  assert.equal(containsMention('foo@sato', 'sato'), false)
  assert.equal(containsMention('名前に記号 @a.b+c です', 'a.b+c'), true)
})

test('1つの記号で1人を選び、続けた名前や助詞も認識する', () => {
  const users = ['佐藤', '佐藤さん', '田中'].map((display_name, i) => ({
    id: String(i), display_name, username: 'name' + i, is_active: 1
  }))
  const ids = (text: string) => [...mentionedIds(text, users)]
  assert.deepEqual(ids('連絡。@佐藤さんから'), ['1'])
  assert.deepEqual(ids('@佐藤@田中'), ['0', '2'])
  assert.deepEqual(ids('@佐藤から＠田中へ @name0'), ['0', '2'])
  assert.deepEqual(ids('foo@name0 @NAME1@name2'), ['1', '2'])
  assert.deepEqual(ids('@佐藤健'), [])
  users[2].display_name = '佐藤'
  assert.deepEqual(ids('@佐藤'), ['0'])
  assert.deepEqual(ids('@name2'), ['2'])
})
