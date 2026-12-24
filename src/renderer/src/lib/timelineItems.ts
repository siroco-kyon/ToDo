import type { ProgressNote } from '../types'
import type { Tweet } from '../../../../server/src/shared/tweets'

// 進捗タブの一覧に、進捗ログとつぶやきを同じ形で並べるための変換と、種類ごとの API の呼び分け。

/** 一覧の1件。つぶやきはタスクに付かないので、todo_id と todo_title が null */
export type TimelineItem = Omit<ProgressNote, 'todo_id' | 'todo_title'> & { todo_id: string | null; todo_title: string | null }

export const isTweet = (item: Pick<TimelineItem, 'todo_id'>): boolean => item.todo_id === null

export function fromTweet(tweet: Tweet): TimelineItem {
  return { ...tweet, todo_id: null, todo_title: null, category_name: null, category_color: null, needs_discussion: 0 }
}

export async function loadTimeline(from: string, to: string, withTweets: boolean): Promise<TimelineItem[]> {
  const [notes, tweets] = await Promise.all([
    window.api.progressNoteGetTimeline(from, to),
    withTweets ? window.api.tweetGetTimeline(from, to) : []
  ])
  return [...notes, ...tweets.map(fromTweet)]
}

/** 投稿・返信への操作。どれも、更新後の投稿を返信ごと返す */
export const timelineApi = {
  update: async (item: TimelineItem, body: string): Promise<TimelineItem> =>
    isTweet(item) ? fromTweet(await window.api.tweetUpdate(item.id, body)) : window.api.progressNoteUpdate(item.id, body),
  remove: async (item: TimelineItem): Promise<void> => {
    if (isTweet(item)) await window.api.tweetDelete(item.id)
    else await window.api.progressNoteDelete(item.id)
  },
  reply: async (item: TimelineItem, body: string, parentCommentId: string | null): Promise<TimelineItem> =>
    isTweet(item)
      ? fromTweet(await window.api.tweetCreate(body, parentCommentId ?? item.id))
      : window.api.progressNoteCommentCreate(item.id, body, parentCommentId),
  updateReply: async (item: TimelineItem, commentId: string, body: string): Promise<TimelineItem> =>
    isTweet(item) ? fromTweet(await window.api.tweetUpdate(commentId, body)) : window.api.progressNoteCommentUpdate(commentId, body),
  removeReply: async (item: TimelineItem, commentId: string): Promise<TimelineItem> => {
    if (!isTweet(item)) return window.api.progressNoteCommentDelete(commentId)
    const tweet = await window.api.tweetDelete(commentId)
    // 返信を消した直後に、元のつぶやきも消されていたとき
    if (!tweet) throw new Error('このつぶやきは削除されています')
    return fromTweet(tweet)
  },
  /** id は投稿か返信の ID */
  react: async (item: TimelineItem, id: string, emoji: string): Promise<TimelineItem> => {
    if (isTweet(item)) return fromTweet(await window.api.tweetReactionToggle(id, emoji))
    return id === item.id ? window.api.progressNoteReactionToggle(id, emoji) : window.api.progressNoteCommentReactionToggle(id, emoji)
  }
}

const showTweetsKey = (userId: string | null): string => `progressTimeline.showTweets${userId ? `:${userId}` : ''}`

/** 「つぶやきも表示」（人ごと。既定は表示する）。隠している人には、つぶやく欄も新着の件数も出さない */
export function readShowTweets(userId: string | null): boolean {
  try {
    return window.localStorage.getItem(showTweetsKey(userId)) !== '0'
  } catch {
    return true
  }
}

export function writeShowTweets(userId: string | null, value: boolean): void {
  try {
    window.localStorage.setItem(showTweetsKey(userId), value ? '1' : '0')
  } catch {
    // 覚えられなくても、この画面を開いている間は切り替えが効く
  }
}
