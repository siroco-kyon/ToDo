import type Database from 'better-sqlite3'
import { REQUEST_MISMATCH, requestedId } from './request-id'

// つぶやき: タスクに付けない短い投稿（進捗タブ）。進捗ログとは表を分け、報告・定例・進捗レポート・集計の SQL には入らないようにしている。
// 返信も同じ表の1件で、thread_id が元のつぶやき、parent_id がすぐ上のつぶやき（または返信）を指す。
// サーバー版と個人用デスクトップ版で共通。viewer は見ている人の ID で、個人用では null（Users の表がなく、書くのは自分だけ）。

export interface TweetReaction {
  emoji: string
  count: number
  reacted_by_me: boolean
  reactors: Array<{ user_id: string | null; display_name: string; color: string | null }>
}

interface TweetBody {
  id: string
  user_id: string | null
  author_name: string | null
  author_color: string | null
  body: string
  created_at: string
  updated_at: string
  reactions: TweetReaction[]
}

/** 返信。進捗ログの返信（ProgressNoteComment）と同じ形にして、画面の部品を共用する */
export interface TweetReply extends TweetBody {
  /** 元のつぶやき */
  note_id: string
  /** 返信への返信なら、その返信。つぶやきへの返信は null */
  parent_comment_id: string | null
  replies: TweetReply[]
}

export interface Tweet extends TweetBody {
  /** 投稿日時と全返信の投稿日時の最大値（編集やいいねは含めない） */
  last_activity_at: string
  last_reply_at: string | null
  comment_count: number
  comments: TweetReply[]
}

export const MAX_LENGTH = 10000

export function installTweets(db: Database.Database, options: { users: boolean }): void {
  const user = (onDelete: string): string => options.users ? ` REFERENCES Users(id) ON DELETE ${onDelete}` : ''
  db.exec(`
    CREATE TABLE IF NOT EXISTS Tweets (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL REFERENCES Tweets(id) ON DELETE CASCADE,
      parent_id TEXT REFERENCES Tweets(id) ON DELETE CASCADE,
      user_id TEXT${user('SET NULL')},
      body TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_tweets_thread ON Tweets(thread_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_tweets_parent ON Tweets(parent_id);
    CREATE TABLE IF NOT EXISTS TweetReactions (
      tweet_id TEXT NOT NULL REFERENCES Tweets(id) ON DELETE CASCADE,
      actor_key TEXT NOT NULL,
      user_id TEXT${user('CASCADE')},
      emoji TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (tweet_id, actor_key, emoji)
    );
  `)
}

const actorKey = (viewer: string | null): string => viewer ?? 'desktop'

/** threads（元のつぶやきの ID を返す SQL）に当たるつぶやきを、返信といいねごと組み立てる。動きの新しい順 */
function loadThreads(db: Database.Database, threads: string, params: unknown[], viewer: string | null): Tweet[] {
  const users = viewer !== null
  const rows = db.prepare(`
    SELECT w.*, ${users ? 'u.display_name' : 'NULL'} AS author_name, ${users ? 'u.color' : 'NULL'} AS author_color
    FROM Tweets w ${users ? 'LEFT JOIN Users u ON u.id = w.user_id' : ''}
    WHERE w.thread_id IN (${threads}) ORDER BY w.rowid
  `).all(...params) as Array<Omit<TweetBody, 'reactions'> & { thread_id: string; parent_id: string | null }>
  const reactionRows = db.prepare(`
    SELECT r.tweet_id, r.actor_key, r.emoji, r.user_id,
           ${users ? "COALESCE(u.display_name, '不明なユーザー')" : "'自分'"} AS display_name, ${users ? 'u.color' : 'NULL'} AS color
    FROM TweetReactions r JOIN Tweets w ON w.id = r.tweet_id ${users ? 'LEFT JOIN Users u ON u.id = r.user_id' : ''}
    WHERE w.thread_id IN (${threads}) ORDER BY r.emoji, r.created_at
  `).all(...params) as Array<{ tweet_id: string; actor_key: string; emoji: string; user_id: string | null; display_name: string; color: string | null }>

  const reactions = new Map<string, TweetReaction[]>()
  for (const row of reactionRows) {
    const list = reactions.get(row.tweet_id) ?? []
    reactions.set(row.tweet_id, list)
    let reaction = list.find((item) => item.emoji === row.emoji)
    if (!reaction) list.push(reaction = { emoji: row.emoji, count: 0, reacted_by_me: false, reactors: [] })
    reaction.count += 1
    if (row.actor_key === actorKey(viewer)) reaction.reacted_by_me = true
    reaction.reactors.push({ user_id: row.user_id, display_name: row.display_name, color: row.color })
  }

  const tweets = new Map<string, Tweet>()
  const replies = new Map<string, TweetReply>()
  // 追加した順（rowid）に読むので、返信より先に、返信先が必ず入っている
  for (const { thread_id: threadId, parent_id: parentId, ...row } of rows) {
    const body: TweetBody = { ...row, reactions: reactions.get(row.id) ?? [] }
    const tweet = tweets.get(threadId)
    if (!tweet) {
      tweets.set(threadId, { ...body, last_activity_at: row.created_at, last_reply_at: null, comment_count: 0, comments: [] })
      continue
    }
    const parent = parentId ? replies.get(parentId) : undefined
    const reply: TweetReply = { ...body, note_id: threadId, parent_comment_id: parent?.id ?? null, replies: [] }
    replies.set(reply.id, reply)
    ;(parent?.replies ?? tweet.comments).push(reply)
    tweet.comment_count += 1
    if (!tweet.last_reply_at || row.created_at > tweet.last_reply_at) tweet.last_reply_at = row.created_at
    if (row.created_at > tweet.last_activity_at) tweet.last_activity_at = row.created_at
  }
  return [...tweets.values()].sort((a, b) => b.last_activity_at.localeCompare(a.last_activity_at) || a.id.localeCompare(b.id))
}

function cleanBody(body: unknown): string {
  const text = typeof body === 'string' ? body.trim() : ''
  if (!text) throw new Error('内容を入力してください')
  if (text.length > MAX_LENGTH) throw new Error(`${MAX_LENGTH}文字以内で入力してください`)
  return text
}

/** 自分が書いたものだけ編集・削除・移動できる */
export function requireOwn(db: Database.Database, id: string, viewer: string | null, action: string): void {
  const row = db.prepare('SELECT user_id FROM Tweets WHERE id = ?').get(id) as { user_id: string | null } | undefined
  if (!row) throw new Error('このつぶやきは削除されています')
  if (row.user_id !== viewer) throw new Error(`ほかの人のつぶやきは${action}できません`)
}

/** 期間中（ローカル日付）に投稿か返信があったつぶやき */
export function tweetTimeline(db: Database.Database, from: string, to: string, viewer: string | null): Tweet[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) throw new Error('期間が不正です')
  return loadThreads(db, "SELECT thread_id FROM Tweets GROUP BY thread_id HAVING date(MAX(created_at), 'localtime') BETWEEN ? AND ?", [from, to], viewer)
}

/** 1件を返信ごと返す。返信の ID を渡しても、元のつぶやきを返す */
export function getTweet(db: Database.Database, id: string, viewer: string | null): Tweet | null {
  return loadThreads(db, 'SELECT thread_id FROM Tweets WHERE id = ?', [id], viewer)[0] ?? null
}

/** parentId を渡すと、そのつぶやき・返信への返信になる。id は今書いた1件の ID。送り直しで前の1件を返したときは inserted が false */
export function createTweet(db: Database.Database, body: unknown, parentId: string | null, viewer: string | null, requestId?: unknown): { tweet: Tweet; id: string; inserted: boolean } {
  const text = cleanBody(body)
  const id = requestedId(requestId)
  const posted = db.prepare('SELECT user_id, parent_id, body FROM Tweets WHERE id = ?').get(id) as { user_id: string | null; parent_id: string | null; body: string } | undefined
  if (posted) {
    // 届いたあとで直した1件を返すと、いま送った文が残らないまま「投稿した」ことになる
    if (posted.user_id !== viewer || posted.parent_id !== parentId || posted.body !== text) throw new Error(REQUEST_MISMATCH)
    return { tweet: getTweet(db, id, viewer)!, id, inserted: false }
  }
  // 届いたあとで進捗ログに移した投稿の送り直しで、同じ ID を2か所に作らない
  if (requestId && db.prepare('SELECT 1 FROM ProgressNotes WHERE id = @id UNION ALL SELECT 1 FROM ProgressNoteComments WHERE id = @id').get({ id })) throw new Error('このつぶやきはもう投稿されていて、進捗ログに移されています')
  const parent = parentId ? db.prepare('SELECT thread_id FROM Tweets WHERE id = ?').get(parentId) as { thread_id: string } | undefined : undefined
  if (parentId && !parent) throw new Error('返信先のつぶやきは削除されています')
  const now = new Date().toISOString()
  db.prepare('INSERT INTO Tweets (id, thread_id, parent_id, user_id, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, parent?.thread_id ?? id, parentId, viewer, text, now, now)
  return { tweet: getTweet(db, id, viewer)!, id, inserted: true }
}

export function updateTweet(db: Database.Database, id: string, body: unknown, viewer: string | null): Tweet {
  requireOwn(db, id, viewer, '編集')
  db.prepare('UPDATE Tweets SET body = ?, updated_at = ? WHERE id = ?').run(cleanBody(body), new Date().toISOString(), id)
  return getTweet(db, id, viewer)!
}

/** 付いている返信も一緒に消える。返信を消したときは元のつぶやきを、つぶやきを消したときは null を返す */
export function deleteTweet(db: Database.Database, id: string, viewer: string | null): Tweet | null {
  requireOwn(db, id, viewer, '削除')
  const threadId = (db.prepare('SELECT thread_id FROM Tweets WHERE id = ?').get(id) as { thread_id: string }).thread_id
  db.prepare('DELETE FROM Tweets WHERE id = ?').run(id)
  return getTweet(db, threadId, viewer)
}

/** 付いていれば外し、なければ付ける。added は付けたとき true */
export function toggleTweetReaction(db: Database.Database, id: string, emoji: unknown, viewer: string | null): { tweet: Tweet; added: boolean } {
  const mark = typeof emoji === 'string' ? emoji.trim() : ''
  if (!mark || mark.length > 16) throw new Error('リアクションを選択してください')
  if (!db.prepare('SELECT 1 FROM Tweets WHERE id = ?').get(id)) throw new Error('このつぶやきは削除されています')
  const removed = db.prepare('DELETE FROM TweetReactions WHERE tweet_id = ? AND actor_key = ? AND emoji = ?').run(id, actorKey(viewer), mark).changes > 0
  if (!removed) {
    db.prepare('INSERT INTO TweetReactions (tweet_id, actor_key, user_id, emoji, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, actorKey(viewer), viewer, mark, new Date().toISOString())
  }
  return { tweet: getTweet(db, id, viewer)!, added: !removed }
}
