import { ProgressText } from './MentionText'
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type { DailyPlanItem, ProgressNoteComment, PublicUser, Todo } from '../types'
import { ReactionBar, countReactions } from './LikeButton'
import { LineIcon } from './LineIcon'
import { MentionTextarea } from './MentionTextarea'
import { TweetComposer, useSendLock } from './TweetComposer'
import { ProgressNoteHelpers, cleanProgressNote } from './ProgressNoteHelpers'
import { DependencyPicker } from './DependencyPicker'
import { keepTyping, useComposerFocus } from '../hooks/useComposerFocus'
import { isAddressedToUser, isUnseen, noteHasUnseen, markProgressSeen, readProgressSeen } from '../lib/progressActivity'
import { useTodayKey } from '../hooks/useTodayKey'
import { useRecentNoteTasks } from '../hooks/useRecentNoteTasks'
import { pinHeld, useWritingHold } from '../hooks/useWritingHold'
import { progressTargetOptions, progressTargets } from '../lib/progressTargets'
import { isDialogOpen } from '../lib/openDialog'
import { MoveToNoteDialog } from './MoveToNoteDialog'
import { ProgressTargetChips } from './ProgressTargetChips'
import { NoteMenu, discussionBadgeStyle } from './ProgressNoteThread'
import { findPost, fromTweet, isTweet, loadTimeline, readShowTweets, timelineApi, writeShowTweets, type TimelineItem } from '../lib/timelineItems'
import { ProgressEditor } from './ProgressEditor'
import { changeReplyDraft, replyDraftKey, replyStorageKey, readStoredDrafts, tweetDraftKey, useStoredDrafts } from '../hooks/useStoredDrafts'
import { dataInk, inkOnData } from '../lib/theme'
import { keepInPlace } from '../lib/taskOpener'
import { AssigneeFilterPicker } from './AssigneeFilterPicker'
import { HeaderPopover } from './HeaderPopover'
import { PeriodPicker } from './PeriodPicker'
import { ViewHeader } from './ViewHeader'

import { confirmAction } from '../lib/confirm'
import { mainButtonStyle } from '../lib/buttonStyles'
import './post-composer.css'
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
  onShowToast: (message: string, type?: 'success' | 'error', action?: { label?: string; run?: () => void; key?: string; about?: string }) => void
  /** 全体レンズ時に隠す（プライベートカテゴリの）タスクID。既定は空＝全部表示 */
  hiddenTodoIds?: Set<string>
  /** ほかの人が「自分だけ」にしていて、投稿できないタスク */
  lockedTodoIds?: Set<string>
  /** 自分だけのタスクを隠しているか */
  hidePersonal?: boolean
  /** 計測中のタスク */
  runningTodoId?: string | null
  /** 今日の予定（計測中のタスクと合わせて、投稿先の候補に出す） */
  todayPlanItems?: DailyPlanItem[]
}

const NO_HIDDEN_TODOS = new Set<string>()
const NO_PLAN_ITEMS: DailyPlanItem[] = []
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

/** 同じ投稿を移した・戻した知らせは1枚にして、古い「元に戻す」を残さない */
const moveToastKey = (id: string): string => `move-post:${id}`

const kindLabel = (note: TimelineItem): string => isTweet(note) ? 'つぶやき' : '進捗ログ'

function sortNotes(notes: TimelineItem[], mode: SortMode, held?: ReadonlyMap<string, string>): TimelineItem[] {
  const time = (item: TimelineItem): string => held?.get(item.id) ?? item.last_activity_at
  const compareNewest = (a: TimelineItem, b: TimelineItem): number =>
    time(b).localeCompare(time(a)) || b.created_at.localeCompare(a.created_at) || a.id.localeCompare(b.id)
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

function getWeekRange(today: string): TimelineRange {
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

function getAuthorName(authorName: string | null, fallback = '自分'): string {
  return authorName?.trim() || fallback
}

function getInitial(name: string): string {
  return name.trim().slice(0, 1).toUpperCase() || 'D'
}

function noteElementId(id: string): string {
  return `progress-note-${id}`
}

const ARRIVED_MS = 5000

/** 色は面だけに薄く付け、時間がたったらゆっくり消す */
function arrivedStyle(arrived: boolean): React.CSSProperties {
  return { transition: 'background-color 600ms ease', ...(arrived ? { background: 'var(--blue-950)' } : {}) }
}

function commentElementId(id: string): string {
  return `progress-comment-${id}`
}

export function ProgressTimeline({ todos, users = [], currentUser = null, focusTarget = null, onSelectTodo, onShowToast, hiddenTodoIds = NO_HIDDEN_TODOS, lockedTodoIds = NO_HIDDEN_TODOS, hidePersonal = false, runningTodoId = null, todayPlanItems = NO_PLAN_ITEMS }: Props): React.JSX.Element {
  const today = useTodayKey()
  // 返信や編集を書いている途中の投稿は、反応が付いて条件から外れても、日付が変わっても、フォーカスが外へ移るまで今の場所に留める
  const [writing, listedRef] = useWritingHold<TimelineItem>('data-hold')
  const withTargetRef = useRef<TimelineItem>()
  const dayRef = useRef(today)
  if (!writing) dayRef.current = today
  const day = dayRef.current
  const [period, setPeriod] = useState<'today' | 'week' | TimelineRange>('week')
  const range = useMemo(() => period === 'today' ? { from: day, to: day }
    : period === 'week' ? getWeekRange(day) : period, [day, period])
  const [notes, setNotes] = useState<TimelineItem[]>([])
  const [sortMode, setSortMode] = useState<SortMode>(loadSortMode)
  const [selectedAuthorId, setSelectedAuthorId] = useState('')
  const [loading, setLoading] = useState(false)
  /** 選んでいる期間を、一度も読み込めていない */
  const [loadFailed, setLoadFailed] = useState(false)
  const loadedRef = useRef(false)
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
  /** 通知から開いた投稿の要素。どれを開いたか分かるよう、しばらく色を付ける */
  const [arrivedId, setArrivedId] = useState<string | null>(null)
  useEffect(() => {
    if (!arrivedId) return
    const timer = window.setTimeout(() => setArrivedId(null), ARRIVED_MS)
    return () => window.clearTimeout(timer)
  }, [arrivedId])
  const [timelineFilter, setTimelineFilter] = useState<TimelineFilter>('all')
  // 表示中は新着の印を固定する。新着に絞って読んでいる途中で行が消えないようにする
  const userId = currentUser?.id ?? null
  const seenBefore = useMemo(() => userId ? readProgressSeen(userId) : null, [userId])
  const [showTweets, setShowTweets] = useState(() => readShowTweets(userId))
  useEffect(() => { setShowTweets(readShowTweets(userId)) }, [userId])
  const draftSuffix = currentUser?.id ? `:${currentUser.id}` : ''
  const noteDraftsKey = `progress-timeline-note-drafts${draftSuffix}`
  const [noteDrafts, setNoteDrafts] = useStoredDrafts(noteDraftsKey)
  const [composerOpen, setComposerOpen] = useState<boolean | null>(null)
  /** 投稿欄で書くもの。つぶやきのつもりのない文が報告から漏れないよう、いつも進捗ログから始める */
  const [postKind, setPostKind] = useState<'note' | 'tweet'>('note')
  const postBoxRef = useRef<HTMLDivElement>(null)
  const [tweetDrafts, setTweetDrafts] = useStoredDrafts(tweetDraftKey(userId))
  const tweetLock = useSendLock()
  /** 進捗ログに移す先を選んでいるつぶやき */
  const [movingTweet, setMovingTweet] = useState<TimelineItem | null>(null)
  const mountedRef = useRef(true)
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false } }, [])
  /** 書きかけがあって開いていた欄を、投稿して空になっても閉じない */
  const holdComposerOpen = (): void => setComposerOpen((open) => open ?? true)
  // 送っているタスク。応答を待つあいだも、次のタスクを選んで書ける
  const [savingNoteTo, setSavingNoteTo] = useState<string | null>(null)
  const savingNote = savingNoteTo !== null
  const noteComposer = useComposerFocus()
  const savingNoteRef = useRef(false)
  const pendingRepliesRef = useRef(new Set<string>())
  const [pendingReplies, setPendingReplies] = useState(new Set<string>())
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null)
  const [commentDrafts, setCommentDrafts] = useStoredDrafts(replyStorageKey(userId))
  // 自分の返信で読んでいる投稿が先頭へ動かないよう、更新・並べ替えまでは返信前の時刻で並べる
  const [replyOrder, setReplyOrder] = useState<ReadonlyMap<string, string>>(() => new Map())
  useEffect(() => { setReplyOrder(new Map()) }, [sortMode, selectedAuthorId, range.from, range.to, timelineFilter, userId])
  /** 並べるときに使う時刻 */
  const placedAt = (note: TimelineItem): string => replyOrder.get(note.id) ?? (writing?.item.id === note.id ? writing.item : note).last_activity_at
  const [commentingOnNoteId, setCommentingOnNoteId] = useState<string | null>(null)
  const [replyingToCommentId, setReplyingToCommentId] = useState<string | null>(null)
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null)
  const noteDraft = selectedTodoId ? noteDrafts[selectedTodoId] ?? '' : ''
  const setNoteDraft = (value: string, todoId = selectedTodoId): void => {
    if (!todoId) return
    setNoteDrafts((previous) => {
      // 最後に書いた文をいちばん後ろに置く（タブを移って戻ったとき、その続きから始める）
      const { [todoId]: _written, ...next } = previous
      if (value) next[todoId] = value
      return next
    })
  }

  const taskOptions = useMemo(
    () => progressTargetOptions(todos.filter((todo) => !hiddenTodoIds.has(todo.id) && !lockedTodoIds.has(todo.id)), userId),
    [hiddenTodoIds, lockedTodoIds, todos, userId]
  )
  const [recentNoteTasks, addedNoteTasks, rememberNoteTask] = useRecentNoteTasks(userId, today)
  const targets = useMemo(() => progressTargets({
    options: taskOptions, runningTodoId, recentIds: recentNoteTasks, addedIds: addedNoteTasks,
    planIds: todayPlanItems.filter((item) => item.plan_date === today).map((item) => item.todo_id)
  }), [addedNoteTasks, recentNoteTasks, runningTodoId, taskOptions, today, todayPlanItems])

  // 書いている途中に、選んだタスクへ投稿できなくなったら（アーカイブ・削除・ほかの人の「自分だけ」）、書いた文を残して選び直してもらう。
  // ほかに出す所がないので、通知を開いても、タブを移って戻っても、別のタスクを選ぶまで出しておく。自分で隠しているタスクの文は出さない
  const postable = new Set(taskOptions.map((todo) => todo.id))
  // ひな形を入れただけの文は、どのタスクでも同じに見えるので、書きかけに数えない
  const isWritten = (id: string, drafts = noteDrafts): boolean => Boolean(cleanProgressNote(drafts[id] ?? ''))
  const isGoneDraft = (id: string, drafts = noteDrafts): boolean => postable.size > 0 && !postable.has(id) && isWritten(id, drafts)
    && (!hiddenTodoIds.has(id) || lockedTodoIds.has(id))
  // 一覧から消えたタスクは、「自分だけ」だったかが分からない。隠しているあいだは、押すまで文を出さない（画面共有中に見えると困る）
  const sharedIds = useRef(new Set<string>())
  for (const todo of todos) if (!todo.is_personal) sharedIds.current.add(todo.id)
  const [showsUnknown, setShowsUnknown] = useState(false)
  const mayBePersonal = (id: string): boolean => hidePersonal && !showsUnknown && !sharedIds.current.has(id) && !lockedTodoIds.has(id)
  const isLostDraft = (id: string, drafts = noteDrafts): boolean => isGoneDraft(id, drafts) && !mayBePersonal(id)
  // いま欄に出していない分。「自分だけ」かもしれないものは、そう断って隠しておく
  const otherGoneDraft = Object.keys(noteDrafts).find((id) => id !== selectedTodoId && isGoneDraft(id))
  const isLostDraftRef = useRef(isLostDraft)
  isLostDraftRef.current = isLostDraft
  const taskGone = Boolean(selectedTodoId) && postable.size > 0 && !postable.has(selectedTodoId)
  const keepGoneDraft = isLostDraft(selectedTodoId)
  const tasksLoaded = postable.size > 0
  const hasDraft = (id: string, drafts = noteDrafts): boolean => postable.has(id) && isWritten(id, drafts)
  const hasDraftRef = useRef(hasDraft)
  hasDraftRef.current = hasDraft
  const startedKeyRef = useRef<string>()
  useEffect(() => {
    // タスクと利用者のどちらが先に届いても、その人の書きかけから始める
    if (!tasksLoaded || startedKeyRef.current === noteDraftsKey) return
    startedKeyRef.current = noteDraftsKey
    // 前回投稿したタスクから始めると、ほかのタスクに書いていた文が消えたように見える
    const drafts = readStoredDrafts(noteDraftsKey)
    const ids = Object.keys(drafts)
    const resume = ids.find((id) => isLostDraft(id, drafts)) ?? ids.filter((id) => hasDraft(id, drafts)).at(-1)
    if (resume) setSelectedTodoId(resume)
  }, [noteDraftsKey, tasksLoaded])
  const dropGoneTask = (): void => {
    // 文を消して書き直しているあいだは、欄を止めない（欄を離れたら、選び直してもらう）
    if (!taskGone || keepGoneDraft || (!isWritten(selectedTodoId) && document.activeElement === noteComposer.inputRef.current)) return
    // 始まりの選び直しで、もう書きかけのあるタスクを選んでいたら、そちらを残す
    setSelectedTodoId((current) => current === selectedTodoId ? '' : current)
  }
  useEffect(dropGoneTask, [keepGoneDraft, taskGone, noteDraft])
  /** 選んだら、そのまま書けるように入力欄へ移る。書きかけは文の終わりから続ける */
  const writeNote = (): void => {
    const input = noteComposer.inputRef.current
    input?.focus({ preventScroll: true })
    input?.setSelectionRange(input.value.length, input.value.length)
  }
  // 投稿できなくなった文を移した先。打たずに選び直したら、文も次の先へ移す
  const carriedRef = useRef<{ id: string; before?: string; text: string; joined: string } | null>(null)
  const pickTask = (id: string): void => {
    const carried = carriedRef.current
    const moving = !keepGoneDraft && carried?.id === selectedTodoId && noteDrafts[carried.id] === carried.joined ? carried : null
    // 送っている文は移さない（投稿できたあとも移した先に残り、二重に投稿してしまう）
    const text = savingNoteTo === selectedTodoId ? undefined : keepGoneDraft ? noteDrafts[selectedTodoId] : moving?.text
    // 入力欄はタスクを選ぶまで使えないので、移る前に描き直す
    flushSync(() => {
      if (text && id !== selectedTodoId) {
        const before = noteDrafts[id]
        const joined = [before, text].filter((part) => part?.trim()).join('\n')
        carriedRef.current = { id, before, text, joined }
        setNoteDrafts((previous) => {
          const { [id]: _before, [selectedTodoId]: _moved, ...next } = previous
          if (moving?.before) next[selectedTodoId] = moving.before
          return { ...next, [id]: joined }
        })
      }
      setSelectedTodoId(id)
      // 書きかけがあって開いていた欄が、書きかけのないタスクに替えたときに閉じないようにする
      setComposerOpen(true)
    })
  }

  const writingTweet = showTweets && postKind === 'tweet'
  const noteOpen = composerOpen ?? Boolean(noteDraft.trim())
  const tweetDraft = tweetDrafts.body ?? ''
  /** 切り替えたら、そのまま書けるように入力欄（タスクがまだなら選ぶボタン）へ移る。書きかけは、それぞれ元の欄に残る */
  const openComposer = (kind: 'note' | 'tweet'): void => {
    flushSync(() => { setPostKind(kind); if (kind === 'note') setComposerOpen(true) })
    const box = postBoxRef.current
    const input = box?.querySelector<HTMLTextAreaElement>('textarea:not(:disabled)')
    if (input) {
      input.focus({ preventScroll: true })
      input.setSelectionRange(input.value.length, input.value.length)
    } else box?.querySelector<HTMLElement>('.dependency-picker > button')?.focus({ preventScroll: true })
  }
  /** 種類を間違えて書いた文を、書き直さずにもう一方の欄へ移す。先に文があれば、その下に足す */
  const carryDraft = (): void => {
    const join = (head: string, tail: string): string => head.trim() ? `${head.trimEnd()}\n${tail}` : tail
    if (writingTweet) {
      setTweetDrafts({ body: join(tweetDraft, noteDraft) })
      setNoteDraft('')
    } else {
      setNoteDraft(join(noteDraft, tweetDraft))
      setTweetDrafts({})
    }
    openComposer(postKind)
  }
  const carried = writingTweet ? noteDraft : tweetDraft

  useEffect(() => {
    try {
      window.localStorage.setItem(SORT_STORAGE_KEY, sortMode)
    } catch {
      // 並び替え自体は継続する
    }
  }, [sortMode])

  // リロードの世代番号。古いレスポンスが新しい表示を上書きしないようにする
  const loadSeqRef = useRef(0)
  const feedRef = useRef<HTMLDivElement>(null)
  // ほかの人の投稿が上に入っても、書いている欄の高さを変えない（いちばん上を見ているときは、ブラウザの位置合わせが働かない）
  const heldFieldRef = useRef<{ field: HTMLElement; top: number } | null>(null)
  useLayoutEffect(() => {
    const held = heldFieldRef.current
    heldFieldRef.current = null
    if (held?.field.isConnected) keepInPlace(held.field, held.top)
  }, [notes])

  // mode: 'initial' は期間変更などリスト全体を作り直す時だけ使う。
  // 'refresh' はリストを表示したまま裏で差し替える(スクロール位置を保つため)
  const load = useCallback(async (mode: 'initial' | 'refresh' = 'refresh'): Promise<void> => {
    const seq = ++loadSeqRef.current
    if (mode === 'initial') {
      loadedRef.current = false
      setLoading(true)
    }
    try {
      const loaded = await loadTimeline(range.from, range.to, showTweets)
      if (seq !== loadSeqRef.current) return
      const field = document.activeElement
      heldFieldRef.current = field instanceof HTMLElement && field.matches('textarea') && feedRef.current?.contains(field)
        ? { field, top: field.getBoundingClientRect().top } : null
      setNotes(loaded.map(normalizeNote))
      loadedRef.current = true
      setLoadFailed(false)
    } catch (error) {
      if (seq !== loadSeqRef.current) return
      onShowToast(error instanceof Error ? error.message : '進捗を読み込めませんでした', 'error')
      if (loadedRef.current) return
      setLoadFailed(true)
      // 前に読み込めていた投稿は残す（隠すことにしたつぶやきは除く）
      if (!showTweets) setNotes((previous) => previous.filter((note) => !isTweet(note)))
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
      let tweet = Boolean(focusTarget.tweetId)
      if (focusTarget.tweetId || (focusTarget.todoId && focusTarget.noteId)) {
        noteId = focusTarget.tweetId ?? noteId
        try {
          const post = await findPost(focusTarget, getTodayKey())
          if (cancelled) return
          if (post) {
            tweet = isTweet(post)
            date = getDateKeyFromIso(post.last_activity_at)
            if (focusTarget.tweetId) commentId = post.id === focusTarget.tweetId ? null : focusTarget.tweetId
            noteId = post.id
          } else if (tweet) {
            onShowToast('このつぶやきは削除されています', 'error')
            return
          }
        } catch {
          // 取得できない場合は通知の日時で開く。
        }
        // つぶやきを隠している人にも、通知から開いたときは出す（隠す設定は変えない）
        if (tweet && !cancelled) setShowTweets(true)
      }
      if (cancelled) return
      if (date) setPeriod({ from: date, to: date })
      if (focusTarget.todoId) setSelectedTodoId((current) => isLostDraftRef.current(current) || hasDraftRef.current(current) ? current : focusTarget.todoId!)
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
      setArrivedId(targetId)
      if (!isDialogOpen()) element.focus({ preventScroll: true })
      // フォーカスは一度だけ。クリアしないと notes 更新のたびに再スクロールする
      setFocusedNoteId(null)
      setFocusedCommentId(null)
    }, 80)
    return () => window.clearTimeout(timer)
  }, [focusedCommentId, focusedNoteId, loading, notes])

  useEffect(() => {
    const unsubscribe = window.api.onDataChanged((scope) => {
      // 'todo' と 'category' は、タスク名やカテゴリの変更をノート表示に反映するために必要
      if (scope === 'progress' || scope === 'todo' || scope === 'category') void load()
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
    if (!todoId || savingNoteRef.current || (taskGone && todoId === selectedTodoId)) return
    const written = readStoredDrafts(noteDraftsKey)[todoId] ?? ''
    const body = cleanProgressNote(bodyOverride ?? written)
    if (!body) {
      if (written.trim()) onShowToast('ひな形の見出しだけでは投稿できません。やったことなどを書いてください', 'error')
      return
    }

    noteComposer.focusForSend()
    holdComposerOpen()
    // 送った文は、投稿できなくても送った先に残す（次に選んだタスクへ移すと、「再試行」で送れない）
    if (bodyOverride === undefined && carriedRef.current?.id === todoId) carriedRef.current = null
    const about = `progress-note:${todoId}`
    try {
      savingNoteRef.current = true
      setSavingNoteTo(todoId)
      const created = await window.api.progressNoteCreate(todoId, body)
      if (bodyOverride === undefined && readStoredDrafts(noteDraftsKey)[todoId] === written) setNoteDraft('', todoId)
      try { window.localStorage.setItem(lastTodoKey, todoId) } catch { /* 記憶できなくても投稿は済んでいる */ }
      rememberNoteTask(todoId)
      if (isInRange(getDateKeyFromIso(created.created_at), range)) {
        setNotes((previous) => [normalizeNote(created), ...previous.filter((note) => note.id !== created.id)])
      }
      onShowToast('進捗ログを投稿しました', 'success', { key: 'progress-note-posted', about })
    } catch (error) {
      // 次のタスクを書いているあいだに届くので、どのタスクの分かを書く。ほかのタスクに投稿できても消さない
      const title = todos.find((todo) => todo.id === todoId)?.title
      onShowToast(`${title ? `「${title}」に` : ''}進捗ログを投稿できませんでした。${error instanceof Error ? error.message : ''}`, 'error',
        { label: '再試行', run: () => void handleCreateNote(bodyOverride, todoId), about })
    } finally {
      savingNoteRef.current = false
      setSavingNoteTo(null)
    }
  }

  const handleUpdateNote = async (note: TimelineItem, body: string): Promise<boolean> => {
    try {
      const updated = await timelineApi.update(note, body)
      setNotes((previous) => patchNote(previous, updated))
      return true
    } catch (error) {
      onShowToast(error instanceof Error ? error.message : `${kindLabel(note)}を更新できませんでした`, 'error')
      return false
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

  /** 書く場所を間違えた投稿を移す。undo は、知らせの「元に戻す」から戻すとき */
  const handleMoveToNote = async (item: TimelineItem, todo: Pick<Todo, 'id' | 'title'>, undo = false): Promise<boolean> => {
    try {
      const moved = await timelineApi.moveToNote(item, todo.id).catch(async (error: unknown) => {
        // 移せたのに応答だけが途切れたときは、もう進捗ログになっている
        const post = await findPost({ tweetId: item.id, date: getDateKeyFromIso(item.created_at) }, getTodayKey()).catch(() => null)
        if (!post || isTweet(post)) throw error
        return post
      })
      // つぶやきを隠していると一覧にないので、入れ直す
      setNotes((previous) => previous.some((note) => note.id === moved.id) ? patchNote(previous, moved) : [...previous, normalizeNote(moved)])
      rememberNoteTask(moved.todo_id ?? todo.id)
      if (undo) onShowToast('進捗ログに戻しました', 'success', { key: moveToastKey(moved.id) })
      else onShowToast(`「${moved.todo_title ?? todo.title}」の進捗ログに移しました`, 'success', { label: '元に戻す', run: () => void handleMoveToTweet(moved, true), key: moveToastKey(moved.id) })
      return true
    } catch (error) {
      onShowToast(error instanceof Error ? error.message : '進捗ログに移せませんでした', 'error')
      return false
    }
  }

  const handleMoveToTweet = async (item: TimelineItem, undo = false): Promise<void> => {
    const todo = { id: item.todo_id!, title: item.todo_title ?? '' }
    if (!undo && users.length > 0 && todos.find((row) => row.id === todo.id)?.personal_owner_id
      && !(await confirmAction('「自分だけ」のタスクの進捗ログを、つぶやきに移しますか？\nチームの全員に見えるようになります。', { confirmLabel: 'つぶやきに移す' }))) return
    try {
      const moved = await timelineApi.moveToTweet(item)
      setNotes((previous) => showTweets ? patchNote(previous, moved) : previous.filter((note) => note.id !== moved.id))
      if (undo) onShowToast('つぶやきに戻しました', 'success', { key: moveToastKey(moved.id) })
      else onShowToast(`つぶやきに移しました。報告には入りません${showTweets ? '' : '（いまはつぶやきを表示していません）'}`, 'success', { label: '元に戻す', run: () => void handleMoveToNote(moved, todo, true), key: moveToastKey(moved.id) })
    } catch (error) {
      onShowToast(error instanceof Error ? error.message : 'つぶやきに移せませんでした', 'error')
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
    const key = replyDraftKey(note.id, parentCommentId)
    const body = (commentDrafts[key] ?? '').trim()
    if (!body || pendingRepliesRef.current.has(key)) return

    const editor = document.getElementById('reply-editor-' + key)
    editor?.querySelector('textarea')?.focus({ preventScroll: true })
    setReplyOrder((order) => order.has(note.id) ? order : new Map(order).set(note.id, placedAt(note)))
    pendingRepliesRef.current.add(key)
    setPendingReplies(new Set(pendingRepliesRef.current))
    try {
      const updated = await timelineApi.reply(note, body, parentCommentId)
      setNotes((previous) => patchNote(previous, updated))
      setCommentDrafts((previous) => changeReplyDraft(previous, key, '', commentDrafts[key]))
      // 送信を待つ間にほかの欄へ移っていたら、入力先を変えない
      if (editor?.contains(document.activeElement)) {
        const target = parentCommentId ? 'reply-to-' + parentCommentId : noteReplyButtonId(note.id)
        document.getElementById(target)?.focus({ preventScroll: true })
      }
      if (parentCommentId) setReplyingToCommentId((id) => id === parentCommentId ? null : id)
      else setCommentingOnNoteId((id) => id === note.id ? null : id)
      onShowToast('返信を送信しました')
    } catch (error) {
      if (!replyOrder.has(note.id)) setReplyOrder((order) => {
        const next = new Map(order)
        next.delete(note.id)
        return next
      })
      onShowToast(error instanceof Error ? error.message : '返信を追加できませんでした', 'error')
    } finally {
      pendingRepliesRef.current.delete(key)
      setPendingReplies(new Set(pendingRepliesRef.current))
    }
  }

  const handleUpdateComment = async (note: TimelineItem, commentId: string, body: string): Promise<boolean> => {
    try {
      const updated = await timelineApi.updateReply(note, commentId, body)
      setNotes((previous) => patchNote(previous, updated))
      return true
    } catch (error) {
      onShowToast(error instanceof Error ? error.message : '返信を更新できませんでした', 'error')
      return false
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
      sortMode, replyOrder
    ),
    [notes, hiddenTodoIds, selectedAuthorId, sortMode, range, replyOrder]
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
      case 'mine': return currentUser != null && isAddressedToUser(note, currentUser, users)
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
      { value: 'unseen' as const, label: '新着', title: 'ほかの人が書いた投稿・返信で、このタブを開くまでにまだ見ていなかったもの', color: 'var(--blue-300)' },
      { value: 'mine' as const, label: '自分宛て', title: '自分の投稿・返信への返信、または「@自分」でメンションされたもの', color: 'var(--pink-300)' },
      { value: 'myTasks' as const, label: '自分の担当タスク', title: '自分が主担当・サブ担当のタスクへの投稿', color: 'var(--green-300)' }
    ] : []),
    ...(showTweets ? [{ value: 'tweets' as const, label: 'つぶやき', title: 'タスクを選ばずに書いた投稿。報告には入りません', color: 'var(--slate-300)' }] : []),
    { value: 'discussion', label: '要相談', title: '「要相談」が付いた投稿', color: 'var(--c-d6b38a)' },
    ...(userId ? [{ value: 'noReaction' as const, label: 'まだ反応なし', title: 'ほかの人の投稿で、まだ返信もリアクションもないもの。ひとこと反応してみましょう', color: 'var(--amber-200)' }] : [])
  ]
  const effectiveFilter: TimelineFilter = filterChips.some((chip) => chip.value === timelineFilter) ? timelineFilter : 'all'
  const matchedNotes = visibleNotes.filter((note) => matchesTimelineFilter(note, effectiveFilter))
  listedRef.current = matchedNotes
  // 書いている相手の投稿や返信が消されたときも、書き終えるまでは消される前の中身を出す（文ごと黙って消えないように。送ると理由が出る）
  const writingNow = writing ? notes.find((note) => note.id === writing.item.id) : undefined
  const holdsTarget = (note: TimelineItem | undefined): boolean => replyingToCommentId != null
    && flattenReplies(note?.comments).some((comment) => comment.id === replyingToCommentId)
  // 返信している相手の返信がまだあったときの中身（書き始めたあとに付いた返信へ書いていることもある）
  if (writingNow && holdsTarget(writingNow)) withTargetRef.current = writingNow
  const withTarget = withTargetRef.current?.id === writing?.item.id && holdsTarget(withTargetRef.current) ? withTargetRef.current : undefined
  const shownNotes = pinHeld(matchedNotes, writing, withTarget ?? writingNow)
  // 並び順に合わせた区切りの見出し（時間順なら日付、それ以外はタスク・カテゴリ・投稿者）
  const groupHeadingOf = (note: TimelineItem): string => {
    if (sortMode === 'newest' || sortMode === 'oldest') return dayHeading(getDateKeyFromIso(placedAt(note)))
    if (sortMode === 'todo') return note.todo_title ?? 'つぶやき'
    if (sortMode === 'category') return isTweet(note) ? 'つぶやき' : note.category_name ?? '未分類'
    return getAuthorName(note.author_name)
  }
  // 本文と返信を個別に見る。記事全体を監視すると、下に隠れている返信まで既読になってしまう
  useEffect(() => {
    if (!userId || loading || !feedRef.current) return
    const targets = feedRef.current.querySelectorAll<HTMLElement>('[data-unread]')
    if (!targets.length) return
    let covered = false
    const observer = new IntersectionObserver((entries) => {
      if (document.hidden || !document.hasFocus()) return
      if (isDialogOpen()) { covered = true; return }
      const visible: Array<{ id: string; created_at: string }> = []
      for (const entry of entries) {
        const el = entry.target as HTMLElement
        if (!el.isConnected || !entry.isIntersecting || entry.intersectionRect.height < Math.min(12, entry.boundingClientRect.height / 2)) continue
        visible.push({ id: el.dataset.unread!, created_at: el.dataset.posted! })
        observer.unobserve(el)
      }
      if (visible.length) markProgressSeen(userId, visible)
    }, { threshold: [0, 0.01, 0.1, 0.5, 1] })
    const onFocus = (): void => { if (covered && !isDialogOpen()) observe() }
    const observe = (): void => {
      covered = false
      observer.disconnect()
      if (!document.hidden) targets.forEach((target) => observer.observe(target))
    }
    observe()
    document.addEventListener('focusin', onFocus)
    window.addEventListener('focus', observe)
    document.addEventListener('visibilitychange', observe)
    return () => {
      observer.disconnect()
      document.removeEventListener('focusin', onFocus)
      window.removeEventListener('focus', observe)
      document.removeEventListener('visibilitychange', observe)
    }
  }, [userId, loading, visibleNotes, effectiveFilter, myTaskIds, currentUser])
  const currentAuthorName = currentUser?.display_name ?? '自分'
  const currentAuthorColor = currentUser?.color ?? 'var(--indigo-500)'

  const renderComposer = (note: TimelineItem, parentComment: ProgressNoteComment | null, onCancel?: () => void): React.JSX.Element => {
    const key = replyDraftKey(note.id, parentComment?.id ?? null)
    const value = commentDrafts[key] ?? ''
    const sending = pendingReplies.has(key)
    const placeholder = parentComment
      ? `${getAuthorName(parentComment.author_name)} に返信`
      : 'この投稿に返信を書く'

    return (
      <div id={'reply-editor-' + key} style={composerRowStyle(parentComment ? 1 : 0)}>
        <Avatar name={currentAuthorName} color={currentAuthorColor} size={30} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <MentionTextarea
            value={value}
            readOnly={sending}
            onValueChange={(next) => setCommentDrafts((previous) => changeReplyDraft(previous, key, next))}
            users={users} userId={userId}
            onKeyDown={(event) => {
              if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                event.preventDefault()
                void handleCreateComment(note, parentComment?.id ?? null)
              } else if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                onCancel?.()
                document.getElementById(parentComment ? 'reply-to-' + parentComment.id : noteReplyButtonId(note.id))?.focus({ preventScroll: true })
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
                閉じる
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
        tabIndex={-1}
        style={{ ...commentThreadStyle, marginLeft: displayDepth * 18, borderRadius: 8, ...arrivedStyle(arrivedId === commentElementId(comment.id)) }}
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

          {editingThisComment && canModifyComment(comment) ? (
            <ProgressEditor
              userId={userId} kind={isTweet(note) ? 'tweet-reply' : 'comment'} id={comment.id}
              original={comment.body} users={users} label="返信を編集"
              onSave={(body) => handleUpdateComment(note, comment.id, body)}
              onClose={() => setEditingCommentId((id) => id === comment.id ? null : id)}
            />
          ) : (
            <div data-unread={userId && isUnseen(comment, userId, seenBefore) ? comment.id : undefined} data-posted={comment.created_at} style={commentBodyStyle}><ProgressText item={comment} users={users} userId={userId} /></div>
          )}

          {!editingThisComment && (
            <div style={commentActionRowStyle}>
              <ReactionBar reactions={comment.reactions} onToggle={(emoji) => void handleToggleReaction(note, comment.id, emoji)} />
              <button id={'reply-to-' + comment.id} onClick={() => setReplyingToCommentId(comment.id)} aria-label={`${authorName}さんの返信に返信する`} style={inlineActionStyle}>返信</button>
              {replies.length > 0 && <span style={actionMetaStyle}>返信 {countComments(replies)}件</span>}
              {canModifyComment(comment) && (
                <>
                  <button onClick={() => setEditingCommentId(comment.id)} style={inlineActionStyle}>編集</button>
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
      <ViewHeader name="進捗" end={<button type="button" className="hakobi-head-button" onClick={() => { setReplyOrder(new Map()); void load() }}>更新</button>}>
        {users.length > 0 && (
          <AssigneeFilterPicker
            caption="投稿者"
            title="投稿した人で絞り込みます。この画面だけの絞り込みで、タスクの担当とは別です"
            value={selectedAuthorId ? [selectedAuthorId] : null}
            users={users}
            currentUserId={userId}
            onChange={(value) => setSelectedAuthorId(value?.[0] ?? '')}
            single
            peopleOnly
          />
        )}
        <PeriodPicker
          name="表示期間"
          presets={[{ value: 'today', label: '今日' }, { value: 'week', label: '1週間', title: '今日を含む7日間' }]}
          selected={typeof period === 'string' ? period : null}
          range={range}
          onSelect={(value) => setPeriod(value === 'today' ? 'today' : 'week')}
          onRangeChange={setPeriod}
        />
        <HeaderPopover name="表示設定" label="表示設定" title="並び順と、つぶやきを出すかを選びます" width={18}>
          {() => (
            <div className="hakobi-filter-fields">
              <section>
                <h2>並び</h2>
                <div role="group" aria-label="並び" className="hakobi-filter-chips">
                  {SORT_OPTIONS.map((option) => (
                    <button key={option.value} type="button" aria-pressed={sortMode === option.value} onClick={() => setSortMode(option.value)}>{option.label}</button>
                  ))}
                </div>
              </section>
              <label title="タスクを選ばずに書いた投稿。オフにすると、つぶやく欄とタブの新着の件数からも外れます">
                <input type="checkbox" checked={showTweets} onChange={(event) => { setShowTweets(event.target.checked); writeShowTweets(userId, event.target.checked) }} /> つぶやきも表示する
              </label>
            </div>
          )}
        </HeaderPopover>
        <span className="hakobi-head-text">{loadFailed ? 'この期間の件数は未取得です' : `投稿 ${visibleNotes.length}件・返信 ${totalComments}件`}</span>
      </ViewHeader>
      <div role="group" aria-label="件数で絞り込み" style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', flexShrink: 0, padding: '8px 16px', borderBottom: '1px solid var(--slate-800)' }}>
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
              {active && <span aria-hidden="true">✓ </span>}{chip.label} <span style={{ fontVariantNumeric: 'tabular-nums' }}>{loadFailed ? '…' : count}</span>
            </button>
          )
        })}
      </div>

      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
        <div ref={feedRef} style={feedStyle}>
          {otherGoneDraft && (
            <div role="status" className="post-gone">
              <span>投稿できなくなったタスクに、書きかけの文があります{mayBePersonal(otherGoneDraft) && '。「自分だけ」のタスクかもしれないので、隠しています'}</span>
              <button type="button" className="hakobi-head-button" onClick={() => {
                if (mayBePersonal(otherGoneDraft)) setShowsUnknown(true)
                setPostKind('note')
                setComposerOpen(true)
                setSelectedTodoId(otherGoneDraft)
              }}>表示する</button>
            </div>
          )}
          <div ref={postBoxRef} className="post-composer">
            <Avatar name={currentAuthorName} color={currentAuthorColor} size={42} />
            <div>
              {(showTweets || noteOpen) && (
                <div className="post-kind">
                  {showTweets && (
                    <div role="group" aria-label="書くもの" className="hakobi-head-segment">
                      <button type="button" aria-pressed={!writingTweet} onClick={() => openComposer('note')}>進捗ログ{noteDraft.trim() && (writingTweet || !noteOpen) ? '（書きかけ）' : ''}</button>
                      <button type="button" aria-pressed={writingTweet} onClick={() => openComposer('tweet')}>つぶやき{tweetDraft.trim() && !writingTweet ? '（書きかけ）' : ''}</button>
                    </div>
                  )}
                  <span className="post-kind-text">{writingTweet ? 'タスクを選ばずに書きます。報告には入りません' : 'タスクを選んで書きます。報告に入ります'}</span>
                  {(writingTweet || noteOpen) && (
                    <button type="button" className="hakobi-detail-link" onClick={() => {
                      flushSync(() => { setPostKind('note'); setComposerOpen(false) })
                      postBoxRef.current?.querySelector<HTMLElement>('.post-start')?.focus({ preventScroll: true })
                    }}>閉じる</button>
                  )}
                </div>
              )}
              {showTweets && carried.trim() && (writingTweet || noteOpen) && (
                <div className="post-carry">
                  <span>{writingTweet ? '進捗ログ' : 'つぶやき'}の書きかけ：{carried.trim()}</span>
                  <button
                    type="button" className="hakobi-head-button" onClick={carryDraft}
                    disabled={savingNote || tweetLock.sending || (!writingTweet && (!selectedTodoId || taskGone))}
                    title={!writingTweet && (!selectedTodoId || taskGone) ? '先に下でタスクを選んでください' : undefined}
                  >
                    この欄へ移す
                  </button>
                </div>
              )}
              {writingTweet ? (
                <TweetComposer
                  users={users} userId={userId}
                  draftKey={tweetDraftKey(userId)} lock={tweetLock}
                  onPosted={(tweet) => {
                    const item = normalizeNote(fromTweet(tweet))
                    const shown = isInRange(getDateKeyFromIso(tweet.created_at), range)
                    // 知らせ（onDataChanged）の読み直しが先に済んでいても、2つ並べない
                    if (shown) setNotes((previous) => [item, ...previous.filter((note) => note.id !== tweet.id)])
                    onShowToast('つぶやきました', 'success', {
                      label: '進捗ログに移す', key: moveToastKey(item.id),
                      // ほかの画面へ移ったあとに押したときは、選ぶ小窓を出せない
                      run: () => mountedRef.current ? setMovingTweet(item) : onShowToast('「進捗」タブの、この投稿の「⋯」から移せます')
                    })
                    // 次の進捗を、切り替え忘れてつぶやきに書かないように、投稿したら進捗ログへ戻す
                    const focused = document.activeElement
                    flushSync(() => setPostKind('note'))
                    // 書いていた欄が消えたときだけ移す（待つ間にほかの欄へ移っていたら、そのままにする）
                    if (focused && !focused.isConnected) postBoxRef.current?.querySelector<HTMLElement>('.post-kind button')?.focus({ preventScroll: true })
                  }}
                  onError={(message) => onShowToast(message, 'error')}
                />
              ) : !noteOpen ? (
                <button type="button" className="post-start" onClick={() => openComposer('note')}>進捗ログを書く{noteDraft.trim() ? '（書きかけがあります）' : ''}</button>
              ) : (
                <div ref={noteComposer.boxRef} onFocus={holdComposerOpen}>
                  <ProgressTargetChips targets={targets} value={selectedTodoId} onPick={(id) => { pickTask(id); writeNote() }} />
                  <DependencyPicker
                    label="進捗を書くタスク"
                    placeholder={taskOptions.length === 0 ? 'タスクがありません' : keepGoneDraft ? '別のタスクを選ぶ・検索する' : '進捗を書くタスクを選ぶ・検索する'}
                    tasks={taskOptions} value={selectedTodoId} onChange={pickTask} afterPick={writeNote}
                    clearable={false} oldDoneOnSearch disabled={taskOptions.length === 0}
                  />
                  {keepGoneDraft && (
                    <div id="progress-task-gone" role="alert" style={{ margin: '0 0 8px', color: 'var(--amber-300)', fontSize: 'var(--font-control)' }}>
                      書いていたタスクには、投稿できなくなりました（アーカイブ・削除されたか、「自分だけ」に変わりました）。別のタスクを選ぶと、書いた文をそのまま投稿できます。要らない文なら、消してください。
                    </div>
                  )}
                  <MentionTextarea
                    ref={noteComposer.inputRef}
                    aria-label="進捗ログ"
                    aria-describedby={keepGoneDraft ? 'progress-task-gone' : undefined}
                    value={noteDraft}
                    disabled={!selectedTodoId}
                    readOnly={savingNoteTo === selectedTodoId}
                    onValueChange={(value) => { setComposerOpen(true); setNoteDraft(value) }}
                    onBlur={dropGoneTask}
                    users={users} userId={userId}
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
                        disabled={!selectedTodoId || taskGone || savingNote}
                        inputRef={noteComposer.inputRef}
                        onInsert={(value) => { setComposerOpen(true); setNoteDraft(value) }}
                      />
                      <span style={{ color: 'var(--slate-400)', fontSize: 'var(--font-caption)' }}>{noteDraft.length}文字</span>
                    </span>
                    <button onMouseDown={keepTyping} onClick={() => void handleCreateNote()} disabled={!selectedTodoId || taskGone || !noteDraft.trim() || savingNote} style={primaryPostButtonStyle(Boolean(selectedTodoId && !taskGone && noteDraft.trim() && !savingNote))}>
                      {savingNote ? '投稿中' : '進捗ログを投稿'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>

          {loading && <div style={emptyStyle}>読み込み中...</div>}
          {!loading && loadFailed && (
            <div role="alert" style={emptyStyle}>
              読み込めませんでした。{visibleNotes.length > 0 && '前に読み込んだ分だけを表示しています。'}
              <button onClick={() => void load('initial')} style={{ ...inlineActionStyle, marginLeft: 8 }}>再読み込み</button>
            </div>
          )}
          {!loading && !loadFailed && visibleNotes.length === 0 && shownNotes.length === 0 && <div style={emptyStyle}>選択した期間・投稿者の投稿はまだありません。</div>}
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
              <article id={noteElementId(note.id)} data-hold={note.id} tabIndex={-1} style={{ ...postStyle, boxShadow: noteIsNew || hasNewReply ? 'inset 3px 0 0 var(--blue-500)' : undefined, ...arrivedStyle(arrivedId === noteElementId(note.id)) }}>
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
                      : <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0, maxWidth: '100%' }}>
                          <button data-open-task={note.todo_id} onClick={() => onSelectTodo(note.todo_id!)} title={note.todo_title ?? undefined}
                            style={{ ...taskLinkStyle, color: dataInk(note.category_color ?? 'var(--blue-300)') }}>{note.todo_title}</button>
                          {note.category_name && (
                            <span title={note.category_name} style={{ ...categoryPillStyle, color: dataInk(note.category_color ?? 'var(--indigo-300)') }}>{note.category_name}</span>
                          )}
                        </span>}
                  </div>

                  {editingNote && canModifyNote(note) ? (
                    <ProgressEditor
                      userId={userId} kind={isTweet(note) ? 'tweet' : 'note'} id={note.id}
                      original={note.body} users={users} label={kindLabel(note) + 'を編集'}
                      onSave={(body) => handleUpdateNote(note, body)}
                      onClose={() => setEditingNoteId((id) => id === note.id ? null : id)}
                    />
                  ) : (
                    <div data-unread={noteIsNew ? note.id : undefined} data-posted={note.created_at} style={postBodyStyle}><ProgressText item={note} users={users} userId={userId} /></div>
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
                                { label: '編集', onSelect: () => setEditingNoteId(note.id) },
                                isTweet(note)
                                  ? { label: '進捗ログに移す…', onSelect: () => setMovingTweet(note) }
                                  : { label: 'つぶやきに移す', onSelect: () => void handleMoveToTweet(note) },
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
      {movingTweet && (
        <MoveToNoteDialog
          body={movingTweet.body} targets={targets} options={taskOptions} team={users.length > 0}
          onMove={(todo) => handleMoveToNote(movingTweet, todo)}
          onClose={() => setMovingTweet(null)}
        />
      )}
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
        color: inkOnData(color),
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

const feedStyle: React.CSSProperties = {
  width: 'min(820px, 100%)',
  margin: '0 auto',
  borderLeft: '1px solid var(--slate-800)',
  borderRight: '1px solid var(--slate-800)',
  minHeight: '100%',
  background: 'var(--c-0b1220)'
}

const postStyle: React.CSSProperties = {
  display: 'flex',
  gap: 8,
  padding: '10px 12px',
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
  marginTop: 5,
  whiteSpace: 'pre-wrap',
  lineHeight: 1.65,
  color: 'var(--slate-200)',
  fontSize: 'var(--font-control)',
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
  minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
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
  flexShrink: 0, maxWidth: '12rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
  padding: '1px 6px',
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
