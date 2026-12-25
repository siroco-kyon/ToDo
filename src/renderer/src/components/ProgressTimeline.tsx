import { LinkedText } from './LinkedText'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ProgressNoteComment, PublicUser, Todo } from '../types'
import { ReactionBar, countReactions } from './LikeButton'
import { LineIcon } from './LineIcon'
import { MentionTextarea } from './MentionTextarea'
import { TweetComposer } from './TweetComposer'
import { ON_TRACK_NOTE, ProgressNoteHelpers, cleanProgressNote, withProgressNoteTemplate } from './ProgressNoteHelpers'
import { isAddressedToUser, isUnseen, noteHasUnseen, readProgressSeenAt, writeProgressSeenAt } from '../lib/progressActivity'
import { serverNow } from '../lib/serverClock'
import { NoteMenu, discussionBadgeStyle } from './ProgressNoteThread'
import { fromTweet, isTweet, loadTimeline, readShowTweets, timelineApi, writeShowTweets, type TimelineItem } from '../lib/timelineItems'
import { readStoredDrafts, tweetDraftKey, useStoredDrafts } from '../hooks/useStoredDrafts'
import { dataInk } from '../lib/theme'
import { taskOptionLabel } from '../lib/taskLabel'

import { confirmAction } from '../lib/confirm'
import { mainButtonStyle } from '../lib/buttonStyles'
export interface ProgressTimelineFocusTarget {
  date?: string | null
  todoId?: string | null
  noteId?: string | null
  commentId?: string | null
  /** つぶやき、またはつぶやきへの返信 */
  tweetId?: string | null
  nonce: number
}

interface Props {
  todos: Todo[]
  users?: PublicUser[]
  currentUser?: PublicUser | null
  focusTarget?: ProgressTimelineFocusTarget | null
  onSelectTodo: (id: string) => void
  onShowToast: (message: string, type?: 'success' | 'error', action?: { label: string; run: () => void }) => void
  /** 全体レンズ時に隠す（プライベートカテゴリの）タスクID。既定は空＝全部表示 */
  hiddenTodoIds?: Set<string>
}

const NO_HIDDEN_TODOS = new Set<string>()
type SortMode = 'newest' | 'oldest' | 'todo' | 'category' | 'author'
/** 件数チップで絞り込む条件 */
type TimelineFilter = 'all' | 'unseen' | 'mine' | 'myTasks' | 'tweets' | 'discussion' | 'noReaction'
interface TimelineRange {
  from: string
  to: string
}

const SORT_OPTIONS: Array<{ value: SortMode; label: string }> = [
  { value: 'newest', label: '更新が新しい順' },
  { value: 'oldest', label: '更新が古い順' },
  { value: 'todo', label: 'タスク別' },
  { value: 'category', label: 'カテゴリ別' },
  { value: 'author', label: '投稿者別' }
]
const SORT_STORAGE_KEY = 'progressTimeline.sortMode'
const LAST_TODO_STORAGE_KEY = 'progressTimeline.lastTodoId'

// 共有PCで次にログインした人へ前の人の投稿先が引き継がれないよう、ユーザーごとに覚える（下書きと同じ）
function lastTodoStorageKey(userId: string | null | undefined): string {
  return userId ? `${LAST_TODO_STORAGE_KEY}:${userId}` : LAST_TODO_STORAGE_KEY
}

function loadLastTodoId(key: string): string {
  try {
    return window.localStorage.getItem(key) ?? ''
  } catch {
    return ''
  }
}

function loadSortMode(): SortMode {
  try {
    const stored = window.localStorage.getItem(SORT_STORAGE_KEY)
    if (SORT_OPTIONS.some((option) => option.value === stored)) return stored as SortMode
  } catch {
    // localStorage が使えない環境では既定値を使う
  }
  return 'newest'
}

function noteReplyButtonId(noteId: string): string {
  return `progress-note-reply-${noteId}`
}

const kindLabel = (note: TimelineItem): string => isTweet(note) ? 'つぶやき' : '進捗ログ'

function compareNewest(a: TimelineItem, b: TimelineItem): number {
  return b.last_activity_at.localeCompare(a.last_activity_at)
    || b.created_at.localeCompare(a.created_at)
    || a.id.localeCompare(b.id)
}

function sortNotes(notes: TimelineItem[], mode: SortMode): TimelineItem[] {
  const sorted = notes.slice()
  // つぶやきはタスクもカテゴリもないので、タスク別・カテゴリ別では最後にまとめる
  const tweetsLast = (a: TimelineItem, b: TimelineItem): number => Number(isTweet(a)) - Number(isTweet(b))
  if (mode === 'oldest') return sorted.sort((a, b) => -compareNewest(a, b))
  if (mode === 'todo') return sorted.sort((a, b) => tweetsLast(a, b) || (a.todo_title ?? '').localeCompare(b.todo_title ?? '', 'ja') || compareNewest(a, b))
  if (mode === 'category') return sorted.sort((a, b) => tweetsLast(a, b) || (a.category_name ?? '').localeCompare(b.category_name ?? '', 'ja') || compareNewest(a, b))
  if (mode === 'author') return sorted.sort((a, b) => getAuthorName(a.author_name).localeCompare(getAuthorName(b.author_name), 'ja') || compareNewest(a, b))
  return sorted.sort(compareNewest)
}

function formatDateKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function getTodayKey(): string {
  return formatDateKey(new Date())
}

function addDays(dateKey: string, amount: number): string {
  const [year, month, day] = dateKey.split('-').map(Number)
  const date = new Date(year, month - 1, day)
  date.setDate(date.getDate() + amount)
  return formatDateKey(date)
}

function getWeekRange(): TimelineRange {
  const today = getTodayKey()
  return { from: addDays(today, -6), to: today }
}

function getDateKeyFromIso(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? iso.slice(0, 10) : formatDateKey(date)
}

const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土']

/** 日付の区切りの見出し（今日・昨日・10/11（土）） */
function dayHeading(dateKey: string): string {
  const [year, month, day] = dateKey.split('-').map(Number)
  const date = new Date(year, month - 1, day)
  const label = `${month}/${day}（${WEEKDAYS[date.getDay()]}）`
  const today = getTodayKey()
  if (dateKey === today) return `今日 ${label}`
  if (dateKey === addDays(today, -1)) return `昨日 ${label}`
  return label
}

function isInRange(dateKey: string, range: TimelineRange): boolean {
  return range.from <= dateKey && dateKey <= range.to
}

function formatTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

function formatDateTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return `${date.getMonth() + 1}/${date.getDate()} ${formatTime(iso)}`
}

function patchNote(notes: TimelineItem[], updated: TimelineItem): TimelineItem[] {
  const normalized = normalizeNote(updated)
  return notes.map((note) => note.id === normalized.id ? normalized : note)
}

function normalizeComment(comment: ProgressNoteComment): ProgressNoteComment {
  return {
    ...comment,
    replies: (comment.replies ?? []).map(normalizeComment),
    reactions: (comment.reactions ?? []).map((reaction) => ({ ...reaction, reactors: reaction.reactors ?? [] }))
  }
}

function normalizeNote(note: TimelineItem): TimelineItem {
  return {
    ...note,
    comments: (note.comments ?? []).map(normalizeComment),
    reactions: (note.reactions ?? []).map((reaction) => ({ ...reaction, reactors: reaction.reactors ?? [] }))
  }
}

function countComments(comments: ProgressNoteComment[] = []): number {
  return comments.reduce((sum, comment) => sum + 1 + countComments(comment.replies ?? []), 0)
}

function flattenReplies(comments: ProgressNoteComment[] = []): ProgressNoteComment[] {
  return comments.flatMap((comment) => [comment, ...flattenReplies(comment.replies ?? [])])
}

function getAuthorName(authorName: string | null, fallback = 'Desktop'): string {
  return authorName?.trim() || fallback
}

function getInitial(name: string): string {
  return name.trim().slice(0, 1).toUpperCase() || 'D'
}

function draftKey(noteId: string, parentCommentId: string | null): string {
  return parentCommentId ? `reply:${parentCommentId}` : `note:${noteId}`
}

function noteElementId(id: string): string {
  return `progress-note-${id}`
}

function commentElementId(id: string): string {
  return `progress-comment-${id}`
}

export function ProgressTimeline({ todos, users = [], currentUser = null, focusTarget = null, onSelectTodo, onShowToast, hiddenTodoIds = NO_HIDDEN_TODOS }: Props): React.JSX.Element {
  const [range, setRange] = useState<TimelineRange>(getWeekRange)
  const [notes, setNotes] = useState<TimelineItem[]>([])
  const [sortMode, setSortMode] = useState<SortMode>(loadSortMode)
  const [selectedAuthorId, setSelectedAuthorId] = useState('')
  const [loading, setLoading] = useState(false)
  // 一覧の先頭を勝手に選ぶと別のタスクに誤投稿しやすいので、前回投稿したタスク（なければ未選択）から始める
  const lastTodoKey = lastTodoStorageKey(currentUser?.id)
  const [selectedTodoId, setSelectedTodoId] = useState(() => loadLastTodoId(lastTodoKey))
  const lastTodoKeyRef = useRef(lastTodoKey)
  useEffect(() => {
    // ログインしている人が変わったら、その人が前回投稿したタスクに選び直す
    if (lastTodoKeyRef.current === lastTodoKey) return
    lastTodoKeyRef.current = lastTodoKey
    setSelectedTodoId(loadLastTodoId(lastTodoKey))
  }, [lastTodoKey])
  const [focusedNoteId, setFocusedNoteId] = useState<string | null>(null)
  const [focusedCommentId, setFocusedCommentId] = useState<string | null>(null)
  const [timelineFilter, setTimelineFilter] = useState<TimelineFilter>('all')
  // 前回このタブを見た時刻。表示中は固定し、それより後にほかの人が書いたものに「新着」を付ける。
  // 開いた時点と離れる時点で今の時刻（サーバーの時計）を覚えるので、次に開いたときは新しい分だけが新着になる
  const userId = currentUser?.id ?? null
  const [seenBefore, setSeenBefore] = useState<string | null>(() => userId ? readProgressSeenAt(userId) : null)
  const [showTweets, setShowTweets] = useState(() => readShowTweets(userId))
  useEffect(() => {
    if (!userId) return undefined
    // 進捗タブで再読み込みしたときは、利用者があとから届く。届いたら、その人の「前回見た時刻」と設定を読む
    setSeenBefore((previous) => previous ?? readProgressSeenAt(userId))
    setShowTweets(readShowTweets(userId))
    const markSeen = (): void => { writeProgressSeenAt(userId, new Date(serverNow()).toISOString()) }
    markSeen()
    return markSeen
  }, [userId])
  const draftSuffix = currentUser?.id ? `:${currentUser.id}` : ''
  const noteDraftsKey = `progress-timeline-note-drafts${draftSuffix}`
  const [noteDrafts, setNoteDrafts] = useStoredDrafts(noteDraftsKey)
  const [composerOpen, setComposerOpen] = useState<boolean | null>(null)
  const [savingNote, setSavingNote] = useState(false)
  const savingNoteRef = useRef(false)
  const pendingRepliesRef = useRef(new Set<string>())
  const [pendingReplies, setPendingReplies] = useState(new Set<string>())
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null)
  const [editingNoteDraft, setEditingNoteDraft] = useState('')
  const [commentDrafts, setCommentDrafts] = useStoredDrafts(`progress-timeline-comment-drafts${draftSuffix}`)
  const [commentingOnNoteId, setCommentingOnNoteId] = useState<string | null>(null)
  const [replyingToCommentId, setReplyingToCommentId] = useState<string | null>(null)
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null)
  const [editingCommentDraft, setEditingCommentDraft] = useState('')
  const noteDraft = selectedTodoId ? noteDrafts[selectedTodoId] ?? '' : ''
  const setNoteDraft = (value: string, todoId = selectedTodoId): void => {
    if (!todoId) return
    setNoteDrafts((previous) => {
      const next = { ...previous }
      if (value) next[todoId] = value
      else delete next[todoId]
      return next
    })
  }

  const taskOptions = useMemo(() => (
    todos
      .filter((todo) => todo.status !== 'archived' && !hiddenTodoIds.has(todo.id))
  ), [hiddenTodoIds, todos])

  // 投稿先の選択肢は「自分の担当（未完了）」「ほかの未完了」「完了」に分けて、自分のタスクを探しやすくする
  const taskOptionGroups = useMemo(() => {
    const isMine = (todo: Todo): boolean => currentUser != null && (
      todo.assignee_id === currentUser.id || (todo.co_assignees ?? []).some((item) => item.user_id === currentUser.id)
    )
    const open = taskOptions.filter((todo) => todo.status !== 'done')
    return [
      { label: '自分の担当', todos: currentUser ? open.filter(isMine) : [] },
      { label: currentUser ? 'ほかのタスク' : '未完了のタスク', todos: currentUser ? open.filter((todo) => !isMine(todo)) : open },
      { label: '完了したタスク', todos: taskOptions.filter((todo) => todo.status === 'done') }
    ].filter((group) => group.todos.length > 0)
  }, [currentUser, taskOptions])

  useEffect(() => {
    if (!selectedTodoId || taskOptions.some((todo) => todo.id === selectedTodoId)) return
    setSelectedTodoId('')
  }, [selectedTodoId, taskOptions])

  useEffect(() => {
    try {
      window.localStorage.setItem(SORT_STORAGE_KEY, sortMode)
    } catch {
      // 並び替え自体は継続する
    }
  }, [sortMode])

  // リロードの世代番号。古いレスポンスが新しい表示を上書きしないようにする
  const loadSeqRef = useRef(0)

  // mode: 'initial' は期間変更などリスト全体を作り直す時だけ使う。
  // 'refresh' はリストを表示したまま裏で差し替える(スクロール位置を保つため)
  const load = useCallback(async (mode: 'initial' | 'refresh' = 'refresh'): Promise<void> => {
    const seq = ++loadSeqRef.current
    if (mode === 'initial') setLoading(true)
    try {
      const loaded = await loadTimeline(range.from, range.to, showTweets)
      if (seq !== loadSeqRef.current) return
      setNotes(loaded.map(normalizeNote))
    } catch (error) {
      if (seq !== loadSeqRef.current) return
      onShowToast(error instanceof Error ? error.message : '進捗タイムラインを読み込めませんでした', 'error')
      if (mode === 'initial') setNotes([])
    } finally {
      if (mode === 'initial') setLoading(false)
    }
  }, [onShowToast, range.from, range.to, showTweets])

  useEffect(() => {
    void load('initial')
  }, [load])

  useEffect(() => {
    if (!focusTarget) return
    let cancelled = false
    const focus = async (): Promise<void> => {
      let date = focusTarget.date
      let noteId = focusTarget.noteId ?? null
      let commentId = focusTarget.commentId ?? null
      if (focusTarget.tweetId) {
        noteId = focusTarget.tweetId
        try {
          const tweet = await window.api.tweetGet(focusTarget.tweetId)
          if (cancelled) return
          if (!tweet) {
            onShowToast('このつぶやきは削除されています', 'error')
            return
          }
          date = getDateKeyFromIso(tweet.last_activity_at)
          noteId = tweet.id
          commentId = tweet.id === focusTarget.tweetId ? null : focusTarget.tweetId
        } catch {
          // 取得できない場合は通知の日時で開く。
        }
        // つぶやきを隠している人にも、通知から開いたときは出す（隠す設定は変えない）
        if (!cancelled) setShowTweets(true)
      } else if (focusTarget.todoId && focusTarget.noteId) {
        try {
          const taskNotes = await window.api.progressNoteGetByTodo(focusTarget.todoId)
          const note = taskNotes.find((item) => item.id === focusTarget.noteId)
          if (note) date = getDateKeyFromIso(note.last_activity_at)
        } catch {
          // 取得できない場合は通知の日時で開く。
        }
      }
      if (cancelled) return
      if (date) setRange({ from: date, to: date })
      if (focusTarget.todoId) setSelectedTodoId(focusTarget.todoId)
      setSelectedAuthorId('')
      // 通知から開いた投稿が件数チップで隠れないようにする
      setTimelineFilter('all')
      setFocusedNoteId(noteId)
      setFocusedCommentId(commentId)
    }
    void focus()
    return () => { cancelled = true }
  }, [focusTarget, onShowToast])

  useEffect(() => {
    if (loading) return
    const targetId = focusedCommentId
      ? commentElementId(focusedCommentId)
      : focusedNoteId
        ? noteElementId(focusedNoteId)
        : null
    if (!targetId) return
    const timer = window.setTimeout(() => {
      const element = document.getElementById(targetId)
      if (!element) return
      element.scrollIntoView({ behavior: 'smooth', block: 'center' })
      // フォーカスは一度だけ。クリアしないと notes 更新のたびに再スクロールする
      setFocusedNoteId(null)
      setFocusedCommentId(null)
    }, 80)
    return () => window.clearTimeout(timer)
  }, [focusedCommentId, focusedNoteId, loading, notes])

  useEffect(() => {
    const unsubscribe = window.api.onDataChanged((scope) => {
      // 'todo' はタスク名やカテゴリの変更をノート表示に反映するために必要
      if (scope === 'progress' || scope === 'todo') void load()
    })
    return () => unsubscribe()
  }, [load])

  const canModifyNote = (note: TimelineItem): boolean =>
    currentUser == null || note.user_id === currentUser.id

  const canModifyComment = (comment: ProgressNoteComment): boolean =>
    currentUser == null || comment.user_id === currentUser.id

  // bodyOverride を渡すと（「予定どおり」）、入力中の文には触らずにその文を投稿する。
  // 知らせの「再試行」は、失敗したあとに書き直した文を送れるように、いま残っている書きかけを読む
  const handleCreateNote = async (bodyOverride?: string, todoId = selectedTodoId): Promise<void> => {
    if (!todoId || savingNoteRef.current) return
    const written = readStoredDrafts(noteDraftsKey)[todoId] ?? ''
    const body = cleanProgressNote(bodyOverride ?? written)
    if (!body) {
      if (written.trim()) onShowToast('ひな形の見出しだけでは投稿できません。やったことなどを書いてください', 'error')
      return
    }

    try {
      savingNoteRef.current = true
      setSavingNote(true)
      const created = await window.api.progressNoteCreate(todoId, body)
      if (bodyOverride === undefined) setNoteDraft('', todoId)
      try { window.localStorage.setItem(lastTodoKey, todoId) } catch { /* 記憶できなくても投稿は済んでいる */ }
      if (isInRange(getDateKeyFromIso(created.created_at), range)) {
        setNotes((previous) => [normalizeNote(created), ...previous])
      }
      onShowToast('進捗ログを投稿しました')
    } catch (error) {
      onShowToast(error instanceof Error ? error.message : '進捗ログを追加できませんでした', 'error', { label: '再試行', run: () => void handleCreateNote(bodyOverride, todoId) })
    } finally {
      savingNoteRef.current = false
      setSavingNote(false)
    }
  }

  const handleUpdateNote = async (note: TimelineItem): Promise<void> => {
    const body = editingNoteDraft.trim()
    if (!body) return
    try {
      const updated = await timelineApi.update(note, body)
      setNotes((previous) => patchNote(previous, updated))
      setEditingNoteId(null)
    } catch (error) {
      onShowToast(error instanceof Error ? error.message : `${kindLabel(note)}を更新できませんでした`, 'error')
    }
  }

  const handleDeleteNote = async (note: TimelineItem): Promise<void> => {
    if (!(await confirmAction(`この${kindLabel(note)}を削除しますか？\n付いている返信も一緒に削除されます。元に戻せません。`, { confirmLabel: '削除する', danger: true }))) return
    try {
      await timelineApi.remove(note)
      setNotes((previous) => previous.filter((item) => item.id !== note.id))
    } catch (error) {
      onShowToast(error instanceof Error ? error.message : `${kindLabel(note)}を削除できませんでした`, 'error')
    }
  }

  // 送信中のリアクション（対象と絵文字）。連打で toggle が交錯しないようガードする
  const pendingReactionsRef = useRef<Set<string>>(new Set())

  /** id は投稿か、その返信 */
  const handleToggleReaction = async (note: TimelineItem, id: string, emoji: string): Promise<void> => {
    const key = `${id}:${emoji}`
    if (pendingReactionsRef.current.has(key)) return
    pendingReactionsRef.current.add(key)
    try {
      const updated = await timelineApi.react(note, id, emoji)
      setNotes((previous) => patchNote(previous, updated))
    } catch (error) {
      onShowToast(error instanceof Error ? error.message : 'リアクションを更新できませんでした', 'error')
    } finally {
      pendingReactionsRef.current.delete(key)
    }
  }

  const handleToggleDiscussion = async (noteId: string, value: boolean): Promise<void> => {
    const key = `discussion:${noteId}`
    if (pendingReactionsRef.current.has(key)) return
    pendingReactionsRef.current.add(key)
    try {
      const updated = await window.api.progressNoteSetNeedsDiscussion(noteId, value)
      setNotes((previous) => patchNote(previous, updated))
      onShowToast(value ? '要相談にしました' : '要相談を外しました')
    } catch (error) {
      onShowToast(error instanceof Error ? error.message : '要相談を切り替えられませんでした', 'error')
    } finally {
      pendingReactionsRef.current.delete(key)
    }
  }

  const handleCreateComment = async (note: TimelineItem, parentCommentId: string | null = null): Promise<void> => {
    const key = draftKey(note.id, parentCommentId)
    const body = (commentDrafts[key] ?? '').trim()
    if (!body || pendingRepliesRef.current.has(key)) return

    pendingRepliesRef.current.add(key)
    setPendingReplies(new Set(pendingRepliesRef.current))
    try {
      const updated = await timelineApi.reply(note, body, parentCommentId)
      setNotes((previous) => patchNote(previous, updated))
      setCommentDrafts((previous) => ({ ...previous, [key]: '' }))
      if (parentCommentId) setReplyingToCommentId(null)
      else setCommentingOnNoteId(null)
      // 新しい順では返信した投稿が先頭へ移るので、見失わないようにその投稿へ移る。
      // フォーカスもその投稿の「返信」へ戻す（入力欄が消えて、ページの先頭へ飛ばないように）
      setFocusedNoteId(note.id)
      onShowToast('返信を送信しました')
      window.setTimeout(() => document.getElementById(noteReplyButtonId(note.id))?.focus({ preventScroll: true }), 0)
    } catch (error) {
      onShowToast(error instanceof Error ? error.message : '返信を追加できませんでした', 'error')
    } finally {
      pendingRepliesRef.current.delete(key)
      setPendingReplies(new Set(pendingRepliesRef.current))
    }
  }

  const handleUpdateComment = async (note: TimelineItem, commentId: string): Promise<void> => {
    const body = editingCommentDraft.trim()
    if (!body) return
    try {
      const updated = await timelineApi.updateReply(note, commentId, body)
      setNotes((previous) => patchNote(previous, updated))
      setEditingCommentId(null)
    } catch (error) {
      onShowToast(error instanceof Error ? error.message : '返信を更新できませんでした', 'error')
    }
  }

  const handleDeleteComment = async (note: TimelineItem, commentId: string): Promise<void> => {
    if (!(await confirmAction('この返信と、その返信への返信を削除しますか？\n元に戻せません。', { confirmLabel: '削除する', danger: true }))) return
    try {
      const updated = await timelineApi.removeReply(note, commentId)
      setNotes((previous) => patchNote(previous, updated))
    } catch (error) {
      onShowToast(error instanceof Error ? error.message : '返信を削除できませんでした', 'error')
    }
  }

  // 表示対象の絞り込みと並び替えは必ずこの配列に集約する。
  // notes を直接描画すると全体レンズまたはユーザー指定ソートが失われる。
  const visibleNotes = useMemo(
    () => sortNotes(
      notes.filter((note) =>
        isInRange(getDateKeyFromIso(note.last_activity_at), range) &&
        (note.todo_id === null || !hiddenTodoIds.has(note.todo_id)) && (!selectedAuthorId || note.user_id === selectedAuthorId)
      ),
      sortMode
    ),
    [notes, hiddenTodoIds, selectedAuthorId, sortMode, range]
  )
  const totalComments = visibleNotes.reduce((sum, note) => sum + countComments(note.comments ?? []), 0)

  // 件数チップ（期間・投稿者で絞った中から、さらに絞る）
  const myTaskIds = useMemo(() => new Set(
    userId == null ? [] : todos
      .filter((todo) => todo.assignee_id === userId || (todo.co_assignees ?? []).some((item) => item.user_id === userId))
      .map((todo) => todo.id)
  ), [todos, userId])
  const matchesTimelineFilter = (note: TimelineItem, filter: TimelineFilter): boolean => {
    switch (filter) {
      case 'all': return true
      case 'unseen': return userId != null && noteHasUnseen(note, userId, seenBefore)
      case 'mine': return currentUser != null && isAddressedToUser(note, currentUser)
      case 'myTasks': return note.todo_id !== null && myTaskIds.has(note.todo_id)
      case 'tweets': return isTweet(note)
      case 'discussion': return note.needs_discussion === 1
      // つぶやきは気軽に書く所なので、反応を促す相手に数えない
      case 'noReaction': return !isTweet(note) && userId != null && note.user_id !== userId && (note.comments ?? []).length === 0 && countReactions(note) === 0
    }
  }
  const filterChips: Array<{ value: TimelineFilter; label: string; title: string; color: string }> = [
    { value: 'all', label: 'すべて', title: '絞り込まずに表示', color: 'var(--slate-300)' },
    ...(userId ? [
      { value: 'unseen' as const, label: '新着', title: '前回このタブを見たあとに、ほかの人が書いた投稿・返信があるもの', color: 'var(--blue-300)' },
      { value: 'mine' as const, label: '自分宛て', title: '自分の投稿・返信への返信、または「@自分」でメンションされたもの', color: 'var(--pink-300)' },
      { value: 'myTasks' as const, label: '自分の担当タスク', title: '自分が主担当・サブ担当のタスクへの投稿', color: 'var(--green-300)' }
    ] : []),
    ...(showTweets ? [{ value: 'tweets' as const, label: 'つぶやき', title: 'タスクを選ばずに書いた投稿。報告には入りません', color: 'var(--slate-300)' }] : []),
    { value: 'discussion', label: '要相談', title: '「要相談」が付いた投稿', color: 'var(--c-d6b38a)' },
    ...(userId ? [{ value: 'noReaction' as const, label: 'まだ反応なし', title: 'ほかの人の投稿で、まだ返信もリアクションもないもの。ひとこと反応してみましょう', color: 'var(--amber-200)' }] : [])
  ]
  const effectiveFilter: TimelineFilter = filterChips.some((chip) => chip.value === timelineFilter) ? timelineFilter : 'all'
  const shownNotes = visibleNotes.filter((note) => matchesTimelineFilter(note, effectiveFilter))
  const unseenCount = userId ? visibleNotes.filter((note) => noteHasUnseen(note, userId, seenBefore)).length : 0
  // 並び順に合わせた区切りの見出し（時間順なら日付、それ以外はタスク・カテゴリ・投稿者）
  const groupHeadingOf = (note: TimelineItem): string => {
    if (sortMode === 'newest' || sortMode === 'oldest') return dayHeading(getDateKeyFromIso(note.last_activity_at))
    if (sortMode === 'todo') return note.todo_title ?? 'つぶやき'
    if (sortMode === 'category') return isTweet(note) ? 'つぶやき' : note.category_name ?? '未分類'
    return getAuthorName(note.author_name)
  }
  const today = getTodayKey()
  const weekRange = getWeekRange()
  const isTodayRange = range.from === today && range.to === today
  const isWeekRange = range.from === weekRange.from && range.to === weekRange.to
  // 「@」の候補（自分を呼んでも通知は届かないので外す）
  const mentionCandidates = useMemo(() => users.filter((user) => user.id !== userId), [userId, users])
  const currentAuthorName = currentUser?.display_name ?? '自分'
  const currentAuthorColor = currentUser?.color ?? 'var(--indigo-500)'

  const renderComposer = (note: TimelineItem, parentComment: ProgressNoteComment | null, onCancel?: () => void): React.JSX.Element => {
    const key = draftKey(note.id, parentComment?.id ?? null)
    const value = commentDrafts[key] ?? ''
    const sending = pendingReplies.has(key)
    const placeholder = parentComment
      ? `${getAuthorName(parentComment.author_name)} に返信`
      : 'この投稿に返信を書く'

    return (
      <div style={composerRowStyle(parentComment ? 1 : 0)}>
        <Avatar name={currentAuthorName} color={currentAuthorColor} size={30} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <MentionTextarea
            value={value}
            disabled={sending}
            onValueChange={(next) => setCommentDrafts((previous) => ({ ...previous, [key]: next }))}
            users={mentionCandidates}
            onKeyDown={(event) => {
              if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                event.preventDefault()
                void handleCreateComment(note, parentComment?.id ?? null)
              }
            }}
            placeholder={placeholder}
            // 「返信」を押して開いたら、そのまま打てるように入力欄へ移る
            autoFocus
            rows={parentComment ? 2 : 1}
            style={{ ...inputStyle, width: '100%', minHeight: parentComment ? 54 : 40, resize: 'vertical', lineHeight: 1.5 }}
          />
          <div style={{ marginTop: 6, display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
            {onCancel && (
              <button disabled={sending} onClick={onCancel} style={ghostButtonStyle}>
                取消
              </button>
            )}
            <button
              onClick={() => void handleCreateComment(note, parentComment?.id ?? null)}
              disabled={sending || !value.trim()}
              style={pillButtonStyle(Boolean(value.trim()) && !sending)}
            >
              {sending ? '送信中…' : parentComment ? '返信' : '送信'}
            </button>
          </div>
        </div>
      </div>
    )
  }

  const renderComment = (note: TimelineItem, comment: ProgressNoteComment, depth = 0): React.JSX.Element => {
    const authorName = getAuthorName(comment.author_name)
    const authorColor = comment.author_color ?? 'var(--slate-500)'
    const editingThisComment = editingCommentId === comment.id
    const displayDepth = depth > 0 ? 1 : 0
    const replies = comment.replies ?? []
    const flattenedReplies = depth === 0 ? flattenReplies(replies) : []

    return (
      <div
        id={commentElementId(comment.id)}
        key={comment.id}
        style={{ ...commentThreadStyle, marginLeft: displayDepth * 18 }}
      >
        <div style={{ position: 'relative', width: 34, display: 'flex', justifyContent: 'center' }}>
          {replies.length > 0 && <div style={verticalLineStyle} />}
          <Avatar name={authorName} color={authorColor} size={30} />
        </div>
        <div style={{ flex: 1, minWidth: 0, paddingBottom: 4 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
            <span style={{ color: 'var(--slate-200)', fontSize: 'var(--font-note)', fontWeight: 800 }}>{authorName}</span>
            <span style={{ color: 'var(--text-subtle)', fontSize: 'var(--font-caption)' }}>{formatDateTime(comment.created_at)}</span>
            {comment.updated_at !== comment.created_at && <span style={editedStyle}>編集済み</span>}
            {userId && isUnseen(comment, userId, seenBefore) && <span style={newBadgeStyle}>新着</span>}
          </div>

          {editingThisComment ? (
            <div style={{ marginTop: 7, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <textarea
                value={editingCommentDraft}
                onChange={(event) => setEditingCommentDraft(event.target.value)}
                rows={3}
                autoFocus
                style={{ ...inputStyle, resize: 'vertical', lineHeight: 1.5 }}
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                <button onClick={() => setEditingCommentId(null)} style={ghostButtonStyle}>キャンセル</button>
                <button onClick={() => void handleUpdateComment(note, comment.id)} disabled={!editingCommentDraft.trim()} style={pillButtonStyle(Boolean(editingCommentDraft.trim()))}>保存</button>
              </div>
            </div>
          ) : (
            <div style={commentBodyStyle}><LinkedText text={comment.body} /></div>
          )}

          {!editingThisComment && (
            <div style={commentActionRowStyle}>
              <ReactionBar reactions={comment.reactions} onToggle={(emoji) => void handleToggleReaction(note, comment.id, emoji)} />
              <button onClick={() => setReplyingToCommentId(comment.id)} aria-label={`${authorName}さんの返信に返信する`} style={inlineActionStyle}>返信</button>
              {replies.length > 0 && <span style={actionMetaStyle}>返信 {countComments(replies)}件</span>}
              {canModifyComment(comment) && (
                <>
                  <button onClick={() => { setEditingCommentId(comment.id); setEditingCommentDraft(comment.body) }} style={inlineActionStyle}>編集</button>
                  <button onClick={() => void handleDeleteComment(note, comment.id)} style={inlineActionStyle}>削除</button>
                </>
              )}
            </div>
          )}

          {replyingToCommentId === comment.id && renderComposer(note, comment, () => setReplyingToCommentId(null))}
          {flattenedReplies.length > 0 && (
            <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 8 }}>
              {flattenedReplies.map((reply) => renderComment(note, reply, 1))}
            </div>
          )}
        </div>
      </div>
    )
  }

  return (
    <div style={{ height: '100%', overflow: 'hidden', display: 'flex', flexDirection: 'column', background: 'var(--slate-900)' }}>
      <div style={headerStyle}>
        <div>
          <div style={{ fontSize: 'var(--font-title)', color: 'var(--slate-50)', fontWeight: 800 }}>進捗タイムライン</div>
          <div style={{ marginTop: 3, color: 'var(--text-subtle)', fontSize: 'var(--font-control)' }}>進捗ログ・つぶやき・返信を時系列で確認します。{users.length > 0 && '投稿者はこの画面で選べます（一覧の担当とは別）。'}</div>
          <div style={{ marginTop: 3, color: 'var(--text-subtle)', fontSize: 'var(--font-control)' }}>
            {range.from === range.to ? range.from : `${range.from} ～ ${range.to}`} ・ 投稿 {visibleNotes.length}件 / 返信 {totalComments}件
            {unseenCount > 0 && <span style={{ color: 'var(--blue-300)', fontWeight: 700 }}> ・ 新着 {unseenCount}件</span>}
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <button onClick={() => setRange({ from: today, to: today })} style={chipStyle(isTodayRange)}>今日</button>
          <button onClick={() => setRange(weekRange)} style={chipStyle(isWeekRange)}>1週間</button>
          <input
            type="date"
            aria-label="表示期間の開始日"
            title="表示期間の開始日"
            value={range.from}
            onChange={(event) => {
              const from = event.target.value || today
              setRange((previous) => ({ from, to: from > previous.to ? from : previous.to }))
            }}
            style={inputStyle}
          />
          <span style={{ color: 'var(--text-subtle)', fontSize: 'var(--font-control)' }}>～</span>
          <input
            type="date"
            aria-label="表示期間の終了日"
            title="表示期間の終了日"
            value={range.to}
            onChange={(event) => {
              const to = event.target.value || today
              setRange((previous) => ({ from: to < previous.from ? to : previous.from, to }))
            }}
            style={inputStyle}
          />
          <select value={sortMode} onChange={(event) => setSortMode(event.target.value as SortMode)} title="並び替え" aria-label="並び替え" style={inputStyle}>
            {SORT_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
          {users.length > 0 && (
            <select
              value={selectedAuthorId}
              onChange={(event) => setSelectedAuthorId(event.target.value)}
              aria-label="投稿者で絞り込み"
              title="投稿者で絞り込み"
              style={inputStyle}
            >
              <option value="">投稿者: 全員</option>
              {users.map((user) => (
                <option key={user.id} value={user.id}>{`投稿者: ${user.display_name}${user.is_active === 1 ? '' : '（無効）'}`}</option>
              ))}
            </select>
          )}
          <label title="タスクを選ばずに書いた投稿。オフにすると、つぶやく欄とタブの新着の件数からも外れます" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: 'var(--slate-300)', fontSize: 'var(--font-control)', cursor: 'pointer', whiteSpace: 'nowrap' }}>
            <input type="checkbox" checked={showTweets} onChange={(event) => { setShowTweets(event.target.checked); writeShowTweets(userId, event.target.checked) }} />
            つぶやきも表示
          </label>
          <button onClick={() => void load()} style={secondaryButtonStyle}>更新</button>
        </div>
        <div role="group" aria-label="件数で絞り込み" style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          {filterChips.map((chip) => {
            const count = chip.value === 'all' ? visibleNotes.length : visibleNotes.filter((note) => matchesTimelineFilter(note, chip.value)).length
            const active = effectiveFilter === chip.value
            const muted = chip.value !== 'all' && count === 0
            return (
              <button
                key={chip.value}
                onClick={() => setTimelineFilter(active && chip.value !== 'all' ? 'all' : chip.value)}
                disabled={muted && !active}
                aria-pressed={active}
                title={muted ? `${chip.label}の投稿はありません` : chip.value === 'all' ? (active ? '絞り込まずに表示しています' : '絞り込みを外して、すべて表示します') : `${chip.title}${active ? '（もう一度押すと解除）' : ''}`}
                style={filterChipStyle(chip.color, active, muted)}
              >
                {active && <span aria-hidden="true">✓ </span>}{chip.label} <span style={{ fontVariantNumeric: 'tabular-nums' }}>{count}</span>
              </button>
            )
          })}
        </div>
      </div>

      <div style={{ flex: 1, overflowY: 'auto' }}>
        <div style={feedStyle}>
          {showTweets && (
            <TweetComposer
              avatar={<Avatar name={currentAuthorName} color={currentAuthorColor} size={42} />}
              users={mentionCandidates}
              draftKey={tweetDraftKey(currentUser?.id)}
              onPosted={(tweet) => {
                // 知らせ（onDataChanged）の読み直しが先に済んでいても、2つ並べない
                if (isInRange(getDateKeyFromIso(tweet.created_at), range)) setNotes((previous) => [normalizeNote(fromTweet(tweet)), ...previous.filter((note) => note.id !== tweet.id)])
                onShowToast('つぶやきました')
              }}
              onError={(message) => onShowToast(message, 'error')}
            />
          )}
          <details open={composerOpen ?? Boolean(noteDraft.trim())} style={{ ...newPostStyle, display: 'block' }}>
          <summary onClick={(event) => {
            event.preventDefault()
            setComposerOpen(!(composerOpen ?? Boolean(noteDraft.trim())))
          }} style={{ cursor: 'pointer', color: 'var(--slate-100)', fontWeight: 700, padding: '4px 0' }}>進捗ログを書く{noteDraft.trim() ? '（書きかけがあります）' : ''}</summary>
          <div style={{ display: 'flex', gap: 12, marginTop: 12 }}>
            <Avatar name={currentAuthorName} color={currentAuthorColor} size={42} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <select
                value={selectedTodoId}
                onChange={(event) => setSelectedTodoId(event.target.value)}
                disabled={savingNote || taskOptions.length === 0}
                aria-label="進捗を書くタスク"
                style={{ ...inputStyle, width: '100%', marginBottom: 8, color: selectedTodoId ? 'var(--slate-200)' : 'var(--slate-400)' }}
              >
                {taskOptions.length === 0 ? (
                  <option value="">タスクがありません</option>
                ) : (
                  <>
                    <option value="">進捗を書くタスクを選んでください</option>
                    {taskOptionGroups.map((group) => (
                      <optgroup key={group.label} label={group.label}>
                        {group.todos.map((todo) => (
                          <option key={todo.id} value={todo.id}>{taskOptionLabel(todo)}</option>
                        ))}
                      </optgroup>
                    ))}
                  </>
                )}
              </select>
              <MentionTextarea
                value={noteDraft}
                disabled={savingNote || !selectedTodoId}
                onValueChange={(value) => { setComposerOpen(true); setNoteDraft(value) }}
                users={mentionCandidates}
                onKeyDown={(event) => {
                  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                    event.preventDefault()
                    void handleCreateNote()
                  }
                }}
                placeholder={selectedTodoId ? `今日の進捗を共有（${users.length > 0 ? '@で名前を呼ぶと通知・' : ''}Ctrl+Enterで投稿）` : '先に上でタスクを選んでください'}
                rows={3}
                style={{ ...postInputStyle, minHeight: 88 }}
              />
              <div style={{ marginTop: 8, display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                  <ProgressNoteHelpers
                    draft={noteDraft}
                    disabled={!selectedTodoId || savingNote}
                    onInsertTemplate={() => setNoteDraft(withProgressNoteTemplate(noteDraft))}
                    onInsertOnTrack={() => setNoteDraft(ON_TRACK_NOTE)}
                  />
                  <span style={{ color: 'var(--slate-400)', fontSize: 'var(--font-caption)' }}>{noteDraft.length}文字</span>
                </span>
                <button onClick={() => void handleCreateNote()} disabled={!selectedTodoId || !noteDraft.trim() || savingNote} style={primaryPostButtonStyle(Boolean(selectedTodoId && noteDraft.trim() && !savingNote))}>
                  {savingNote ? '投稿中' : '投稿'}
                </button>
              </div>
            </div>
          </div>
          </details>

          {loading && <div style={emptyStyle}>読み込み中...</div>}
          {!loading && visibleNotes.length === 0 && <div style={emptyStyle}>選択した期間・投稿者の投稿はまだありません。</div>}
          {!loading && visibleNotes.length > 0 && shownNotes.length === 0 && (
            <div style={emptyStyle}>
              条件に合う投稿はありません。
              <button onClick={() => setTimelineFilter('all')} style={{ ...inlineActionStyle, marginLeft: 8 }}>すべて表示</button>
            </div>
          )}

          {!loading && shownNotes.map((note, index) => {
            const authorName = getAuthorName(note.author_name)
            const authorColor = note.author_color ?? 'var(--slate-500)'
            const editingNote = editingNoteId === note.id
            const comments = note.comments ?? []
            const commentCount = countComments(comments)
            const heading = groupHeadingOf(note)
            const showHeading = index === 0 || groupHeadingOf(shownNotes[index - 1]) !== heading
            const noteIsNew = userId != null && isUnseen(note, userId, seenBefore)
            const hasNewReply = !noteIsNew && userId != null && noteHasUnseen(note, userId, seenBefore)

            return (
              <React.Fragment key={note.id}>
              {showHeading && <div style={groupHeadingStyle}>{heading}</div>}
              <article id={noteElementId(note.id)} style={{ ...postStyle, boxShadow: noteIsNew || hasNewReply ? 'inset 3px 0 0 var(--blue-500)' : undefined }}>
                <div style={{ position: 'relative', width: 52, display: 'flex', justifyContent: 'center' }}>
                  {comments.length > 0 && <div style={{ ...verticalLineStyle, top: 48 }} />}
                  <Avatar name={authorName} color={authorColor} size={42} />
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ color: 'var(--slate-50)', fontSize: 'var(--font-control)', fontWeight: 800 }}>{authorName}</span>
                    <span style={{ color: 'var(--text-subtle)', fontSize: 'var(--font-caption)' }}>{formatDateTime(note.created_at)}</span>
                    {note.last_reply_at && (
                      <span style={{ color: 'var(--slate-400)', fontSize: 'var(--font-caption)' }}>最終返信：{formatDateTime(note.last_reply_at)}</span>
                    )}
                    {note.updated_at !== note.created_at && <span style={editedStyle}>編集済み</span>}
                    {note.needs_discussion === 1 && (
                      <span style={discussionBadgeStyle}>要相談</span>
                    )}
                    {noteIsNew && <span style={newBadgeStyle}>新着</span>}
                    {hasNewReply && <span style={newBadgeStyle}>新しい返信</span>}
                    {note.todo_id === null
                      ? <span style={tweetMarkStyle}><LineIcon name="comment" size="0.875rem" />つぶやき</span>
                      : <button data-open-task={note.todo_id} onClick={() => onSelectTodo(note.todo_id!)} style={{ ...taskLinkStyle, color: dataInk(note.category_color ?? 'var(--blue-300)') }}>{note.todo_title}</button>}
                  </div>
                  {note.category_name && (
                    <div style={{ marginTop: 5 }}>
                      <span style={{ ...categoryPillStyle, color: dataInk(note.category_color ?? 'var(--indigo-300)') }}>{note.category_name}</span>
                    </div>
                  )}

                  {editingNote ? (
                    <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <textarea value={editingNoteDraft} onChange={(event) => setEditingNoteDraft(event.target.value)} rows={4} autoFocus style={{ ...inputStyle, resize: 'vertical', lineHeight: 1.5 }} />
                      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                        <button onClick={() => setEditingNoteId(null)} style={ghostButtonStyle}>キャンセル</button>
                        <button onClick={() => void handleUpdateNote(note)} disabled={!editingNoteDraft.trim()} style={pillButtonStyle(Boolean(editingNoteDraft.trim()))}>保存</button>
                      </div>
                    </div>
                  ) : (
                    <div style={postBodyStyle}><LinkedText text={note.body} /></div>
                  )}

                  {!editingNote && (
                    <div style={postActionRowStyle}>
                      <ReactionBar reactions={note.reactions} onToggle={(emoji) => void handleToggleReaction(note, note.id, emoji)} />
                      {commentCount > 0 && <span style={actionMetaStyle}>返信 {commentCount}件</span>}
                      <button id={noteReplyButtonId(note.id)} onClick={() => setCommentingOnNoteId(note.id)} aria-label={`${authorName}さんの${kindLabel(note)}に返信する`} style={inlineActionStyle}>返信</button>
                      {/* 報告タブと同じく、要相談・編集・削除は ⋯ にまとめる。つぶやきは報告に出ないので、要相談は付けない */}
                      <NoteMenu
                        items={[
                          ...(isTweet(note) ? [] : [{
                            label: note.needs_discussion === 1 ? '要相談を外す' : '要相談にする',
                            onSelect: () => void handleToggleDiscussion(note.id, note.needs_discussion !== 1)
                          }]),
                          ...(canModifyNote(note)
                            ? [
                                { label: '編集', onSelect: () => { setEditingNoteId(note.id); setEditingNoteDraft(note.body) } },
                                { label: '削除', onSelect: () => void handleDeleteNote(note), danger: true }
                              ]
                            : [])
                        ]}
                      />
                    </div>
                  )}

                  <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {comments.map((comment) => renderComment(note, comment))}
                    {commentingOnNoteId === note.id && renderComposer(note, null, () => setCommentingOnNoteId(null))}
                  </div>
                </div>
              </article>
              </React.Fragment>
            )
          })}
        </div>
      </div>
    </div>
  )
}

function Avatar({ name, color, size }: { name: string; color: string; size: number }): React.JSX.Element {
  return (
    <div
      style={{
        width: size,
        height: size,
        borderRadius: '50%',
        background: color,
        color: 'var(--white)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontSize: `${Math.max(size * 0.38, 12)}px`,
        fontWeight: 900,
        flexShrink: 0,
        boxShadow: '0 0 0 3px var(--slate-900)',
        zIndex: 1
      }}
    >
      {getInitial(name)}
    </div>
  )
}

const newBadgeStyle: React.CSSProperties = {
  fontSize: 'var(--font-caption)',
  fontWeight: 800,
  color: 'var(--blue-200)',
  background: 'var(--blue-900)',
  border: '1px solid var(--blue-500)',
  borderRadius: 999,
  padding: '0 7px',
  whiteSpace: 'nowrap'
}

// 日付（またはタスク・カテゴリ・投稿者）の区切り。スクロールしても上に残す
const groupHeadingStyle: React.CSSProperties = {
  position: 'sticky',
  top: 0,
  zIndex: 2,
  padding: '6px 16px',
  background: 'var(--slate-900)',
  borderBottom: '1px solid var(--slate-800)',
  color: 'var(--slate-400)',
  fontSize: 'var(--font-caption)',
  fontWeight: 800,
  letterSpacing: '0.02em'
}

// 選んでいるチップは色で塗って「✓」を付ける（色だけで選んでいるかを示さない）。0件のチップは点線の枠で、文字は読める濃さにする
function filterChipStyle(color: string, active: boolean, muted: boolean): React.CSSProperties {
  return {
    fontSize: 'var(--font-caption)',
    color: muted ? 'var(--text-subtle)' : active ? 'var(--slate-900)' : color,
    background: active ? color : 'var(--gray-900)',
    border: `${active ? 2 : 1}px ${muted && !active ? 'dashed' : 'solid'} ${active ? color : muted ? 'var(--slate-700)' : `color-mix(in srgb, ${color} 33.3%, transparent)`}`,
    borderRadius: 999,
    padding: '3px 10px',
    fontWeight: 700,
    cursor: muted && !active ? 'default' : 'pointer',
    whiteSpace: 'nowrap'
  }
}

const headerStyle: React.CSSProperties = {
  padding: '14px 18px 12px',
  borderBottom: '1px solid var(--slate-800)',
  background: 'var(--c-0b1220)',
  display: 'flex',
  alignItems: 'flex-start',
  justifyContent: 'space-between',
  gap: 12,
  flexWrap: 'wrap',
  flexShrink: 0
}

const feedStyle: React.CSSProperties = {
  width: 'min(820px, 100%)',
  margin: '0 auto',
  borderLeft: '1px solid var(--slate-800)',
  borderRight: '1px solid var(--slate-800)',
  minHeight: '100%',
  background: 'var(--c-0b1220)'
}

const newPostStyle: React.CSSProperties = {
  display: 'flex',
  gap: 12,
  padding: 16,
  borderBottom: '1px solid var(--slate-800)',
  background: 'var(--slate-900)'
}

const postStyle: React.CSSProperties = {
  display: 'flex',
  gap: 12,
  padding: '14px 16px',
  borderBottom: '1px solid var(--slate-800)',
  background: 'var(--c-0b1220)'
}

const inputStyle: React.CSSProperties = {
  padding: '8px 10px',
  background: 'var(--slate-900)',
  border: '1px solid var(--slate-700)',
  borderRadius: 8,
  color: 'var(--slate-200)',
  fontSize: 'var(--font-note)',
  outline: 'none',
  boxSizing: 'border-box'
}

const postInputStyle: React.CSSProperties = {
  ...inputStyle,
  width: '100%',
  border: '1px solid transparent',
  background: 'var(--c-0b1220)',
  resize: 'vertical',
  lineHeight: 1.55,
  fontSize: 'var(--font-title)'
}

function chipStyle(active: boolean): React.CSSProperties {
  return {
    padding: '8px 11px',
    borderRadius: 999,
    border: `1px solid ${active ? 'var(--blue-500)' : 'var(--slate-700)'}`,
    background: active ? 'var(--blue-950)' : 'var(--gray-900)',
    color: active ? 'var(--blue-100)' : 'var(--slate-400)',
    cursor: 'pointer',
    fontSize: 'var(--font-control)',
    fontWeight: 800
  }
}

const secondaryButtonStyle: React.CSSProperties = {
  padding: '8px 11px',
  borderRadius: 999,
  border: '1px solid var(--slate-700)',
  background: 'var(--gray-900)',
  color: 'var(--slate-300)',
  cursor: 'pointer',
  fontSize: 'var(--font-control)',
  fontWeight: 800
}

const primaryPostButtonStyle = mainButtonStyle

function pillButtonStyle(active: boolean): React.CSSProperties {
  return {
    padding: '6px 12px',
    borderRadius: 999,
    border: `1px solid ${active ? 'var(--blue-600)' : 'var(--slate-700)'}`,
    background: active ? 'var(--blue-950)' : 'var(--slate-800)',
    color: active ? 'var(--blue-100)' : 'var(--text-subtle)',
    cursor: active ? 'pointer' : 'not-allowed',
    fontSize: 'var(--font-control)',
    fontWeight: 900
  }
}

const ghostButtonStyle: React.CSSProperties = {
  padding: '6px 10px',
  borderRadius: 999,
  border: '1px solid var(--slate-700)',
  background: 'var(--slate-900)',
  color: 'var(--slate-400)',
  cursor: 'pointer',
  fontSize: 'var(--font-control)',
  fontWeight: 800
}

const postBodyStyle: React.CSSProperties = {
  marginTop: 10,
  whiteSpace: 'pre-wrap',
  lineHeight: 1.65,
  color: 'var(--slate-200)',
  fontSize: 'var(--font-title)',
  wordBreak: 'break-word'
}

const commentBodyStyle: React.CSSProperties = {
  marginTop: 5,
  color: 'var(--slate-300)',
  fontSize: 'var(--font-note)',
  lineHeight: 1.55,
  whiteSpace: 'pre-wrap',
  wordBreak: 'break-word'
}

const postActionRowStyle: React.CSSProperties = {
  marginTop: 12,
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  flexWrap: 'wrap'
}

const commentActionRowStyle: React.CSSProperties = {
  marginTop: 7,
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  flexWrap: 'wrap'
}

// 「返信」などの文字だけのボタン。押せる範囲は文字の周りにも広げる（高さ 1.75rem 以上）
const inlineActionStyle: React.CSSProperties = {
  background: 'transparent',
  border: 'none',
  color: 'var(--slate-400)',
  cursor: 'pointer',
  fontSize: 'var(--font-control)',
  fontWeight: 800,
  padding: '0.25rem 0.4rem',
  margin: '-0.25rem -0.4rem',
  minHeight: '1.75rem'
}

const actionMetaStyle: React.CSSProperties = {
  color: 'var(--text-subtle)',
  fontSize: 'var(--font-caption)',
  fontWeight: 800
}

const taskLinkStyle: React.CSSProperties = {
  background: 'transparent',
  border: 'none',
  padding: 0,
  cursor: 'pointer',
  fontSize: 'var(--font-control)',
  fontWeight: 800,
  textAlign: 'left'
}

const tweetMarkStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  color: 'var(--text-subtle)',
  fontSize: 'var(--font-caption)'
}

const categoryPillStyle: React.CSSProperties = {
  display: 'inline-flex',
  padding: '2px 8px',
  borderRadius: 999,
  background: 'var(--slate-900)',
  border: '1px solid var(--slate-700)',
  fontSize: 'var(--font-caption)',
  fontWeight: 800
}

const editedStyle: React.CSSProperties = {
  color: 'var(--text-subtle)',
  fontSize: 'var(--font-caption)',
  fontWeight: 700
}

const commentThreadStyle: React.CSSProperties = {
  display: 'flex',
  gap: 9,
  position: 'relative'
}

function composerRowStyle(depth: number): React.CSSProperties {
  return {
    display: 'flex',
    gap: 9,
    marginTop: 8,
    marginLeft: depth * 18,
    paddingTop: 2
  }
}

const verticalLineStyle: React.CSSProperties = {
  position: 'absolute',
  top: 34,
  bottom: -8,
  width: 2,
  background: 'var(--slate-800)',
  borderRadius: 99
}

const emptyStyle: React.CSSProperties = {
  padding: 32,
  color: 'var(--text-subtle)',
  fontSize: 'var(--font-control)',
  textAlign: 'center',
  borderBottom: '1px solid var(--slate-800)'
}
