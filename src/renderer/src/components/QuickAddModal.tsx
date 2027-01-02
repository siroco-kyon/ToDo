import { useUnloadGuard } from '../hooks/useUnloadGuard'
import { useTodayKey } from '../hooks/useTodayKey'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { useBackdropClose } from '../hooks/useBackdropClose'
import { useDialogFocus } from '../hooks/useDialogFocus'
import type { Category, CreateTodoInput, PublicUser, SubTask, Todo } from '../types'
import { addChildren } from '../lib/duplicateTask'
import { taskEditorStorageKey, readTodoTemplates, startTemplate, templateContents, type TodoTemplate } from '../lib/taskEditorStorage'
import { canAppend, listTarget, mailDescription, makeMailDraft, pinnedListKey, splitTitles, validMailLink, type MailDraft } from '../lib/quickAdd'
import { confirmAction, dismissConfirm } from '../lib/confirm'
import { AssigneePicker } from './AssigneePicker'
import { CategorySelect } from './CategorySelect'
import { DateInput } from './DateInput'
import { PasteTableForm } from './PasteTableForm'
import { SimilarTasks } from './SimilarTasks'
import { TemplateOrganizer } from './TemplateOrganizer'
import { filledButtonStyle, mainButtonStyle, plainButtonStyle } from '../lib/buttonStyles'
import { formatShortDate, toDateKey } from '../lib/dueDate'
import { openOptionsOnKey } from '../lib/selectKeys'
import { readPastedTable, type PastedTable } from '../lib/pasteTable'
import { RecurrencePicker, type RecurrenceValue } from './RecurrencePicker'

interface Props {
  categories: Category[]
  userId: string | null
  users?: PublicUser[]
  /** 開いた時点のカテゴリ（左で選んでいるカテゴリなど）。null はカテゴリなし */
  defaultCategoryId?: string | null
  /** 開いた時点の担当（サーバー版は自分）。null は未割り当て */
  defaultAssigneeId?: string | null
  /** 「ToDoリスト」の画面から開いたときは、最初から ToDoリストを選んでおく */
  defaultListMode?: boolean
  lists: Todo[]
  /** 似た名前を探すタスク（見てよいものだけ） */
  todos: Todo[]
  /** 似たタスクを見ているあいだ、書きかけのまま隠す */
  away: boolean
  onOpenSimilar: (id: string) => void
  teamView: boolean
  usePinnedList: boolean
  initialEntry?: 'listItem' | 'mail'
  onListItemAdded: (item: SubTask) => void
  onListAdded: (list: Todo, count: number) => void
  onAdd: (data: CreateTodoInput) => Promise<Todo>
  /** 追加がすべて終わったときに、作ったタスクを渡す */
  onAdded?: (created: Todo[]) => void
  /** 表の1行を追加する（一覧の読み直しは onTableAdded でまとめて行う） */
  onAddRow: (data: CreateTodoInput) => Promise<Todo>
  onTableAdded: (created: Todo[]) => void
  /** 「追加して計測」で作ったタスクの計測を始める */
  onStartTimer: (todoId: string) => Promise<void>
  onClose: () => void
  onShowToast: (message: string, type?: 'success' | 'error', action?: { about?: string }) => void
}

type Kind = 'task' | 'list' | 'item'

const selectStyle: React.CSSProperties = {
  width: '100%',
  padding: '8px 12px',
  background: 'var(--slate-900)',
  border: '1px solid var(--slate-700)',
  borderRadius: 8,
  color: 'var(--slate-200)',
  fontSize: 'var(--font-control)',
  boxSizing: 'border-box'
}

const labelStyle: React.CSSProperties = {
  display: 'block',
  marginBottom: 4,
  fontSize: 'var(--font-caption)',
  color: 'var(--slate-400)'
}

const errorStyle: React.CSSProperties = {
  marginTop: 8, padding: '10px 12px', borderRadius: 8, border: '1px solid var(--red-500)',
  background: 'var(--red-950)', color: 'var(--red-200)', fontSize: 'var(--font-control)', lineHeight: 1.6,
  overflowWrap: 'anywhere'
}

/** 選んだテンプレート（日程を今日からに直したもの）。source は保存してあった中身 */
type PickedTemplate = TodoTemplate & { source: TodoTemplate }
/** 選んだときの中身のまま、いまも保存してあるか。同じ名前でも、削除したあとに名前を変えて重なった別のものは含めない */
const isStored = (templates: TodoTemplate[], { source }: PickedTemplate): boolean => {
  const picked = JSON.stringify(source)
  return templates.some((entry) => JSON.stringify(entry) === picked)
}
/** 削除したか中身を変えたテンプレートを、選択欄で表す値。名前は前後の空白を除いて保存するので、重ならない */
const GONE = ' '

/** テンプレートの文が入る欄 */
const TEXT_FIELDS = ['title', 'description', 'memo'] as const
type TextField = typeof TEXT_FIELDS[number]

/** 続けて入力するときの1回分。names は追加できた分から抜けていく */
interface Sending {
  names: string[]
  count: number
  /** 下書きに残してよいか（項目・表の貼り付け・共有中の「自分だけ」は残さない） */
  kept: boolean
  settings: Settings
  run: () => Promise<void>
  /** 追加できなかった理由 */
  failed?: string
}

/** 名前のほかに、追加するときの設定。失敗したら、この設定ごと入力欄に戻す（「自分だけ」のタスクを、あとから変えた共有の設定で作らない） */
interface Settings {
  kind: Kind
  target: string
  captureStart: string
  description: string
  memo: string
  categoryId: string
  assigneeId: string | null
  status: NonNullable<CreateTodoInput['status']>
  priority: number
  repeat: RecurrenceValue
  startDate: string
  dueDate: string
  personal: boolean
  personalByHand: boolean
  template: PickedTemplate | null
  pasted: boolean
}

/** 次に開いたときに戻す下書き */
interface Draft {
  title: string
  description: string
  memo: string
  personal: boolean
  personalByHand: boolean
}
const EMPTY_DRAFT: Draft = { title: '', description: '', memo: '', personal: false, personalByHand: false }

const joinLines = (lines: string[]): string => lines.filter(Boolean).join('\n')

/** 追加に失敗したときの文。done は追加できた件数、rest はまだの件数 */
function failureText(error: unknown, done: number, rest: number): string {
  const detail = error instanceof Error ? error.message : '追加できませんでした'
  if (done === 0) return detail
  return rest > 0
    ? `${done}件は追加済みです。未追加の名前だけ残しています。${detail}`
    : `タスクは追加済みですが、テンプレートの項目をすべて追加できませんでした。詳細画面で項目を確認してください。${detail}`
}

function addDays(base: Date, days: number): Date {
  const next = new Date(base)
  next.setDate(next.getDate() + days)
  return next
}

function shortDate(dateKey: string): string {
  const [, m, d] = dateKey.split('-')
  return `${Number(m)}/${Number(d)}`
}

/** 期限のよく使う選択肢。日付も一緒に見せて、曜日の数え方で迷わないようにする */
function buildDuePresets(): Array<{ label: string; value: string }> {
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const daysUntilFriday = (5 - today.getDay() + 7) % 7
  const friday = toDateKey(addDays(today, daysUntilFriday))
  const presets = [
    { label: '今日', value: toDateKey(today) },
    { label: '明日', value: toDateKey(addDays(today, 1)) }
  ]
  // 金曜が今日・明日と重なるときは出さない
  if (daysUntilFriday > 1) presets.push({ label: `金曜 ${shortDate(friday)}`, value: friday })
  const weekLater = toDateKey(addDays(today, 7))
  presets.push({ label: `1週間後 ${shortDate(weekLater)}`, value: weekLater })
  return presets
}

export function QuickAddModal({
  categories,
  userId,
  users = [],
  defaultCategoryId = null,
  defaultAssigneeId = null,
  defaultListMode = false,
  lists,
  todos,
  away,
  onOpenSimilar,
  teamView,
  usePinnedList,
  initialEntry,
  onListItemAdded,
  onListAdded,
  onAdd,
  onAdded,
  onAddRow,
  onTableAdded,
  onStartTimer,
  onClose,
  onShowToast
}: Props): React.JSX.Element {
  const dialogRef = useRef<HTMLDivElement>(null)
  useDialogFocus(dialogRef, !away)
  const backdrop = useBackdropClose(() => void requestClose())
  // 画面共有中は個人表示の下書き・自分だけのテンプレートを復元しない。
  const draftKey = taskEditorStorageKey('quick-add-draft', userId) + (teamView ? ':team' : '')
  const [templateRevision, setTemplateRevision] = useState(0)
  const templates = useMemo(() => readTodoTemplates(userId).filter((entry) => !teamView || !entry.todo.is_personal), [userId, teamView, templateRevision])
  const [template, setTemplate] = useState<PickedTemplate | null>(null)
  const templateGone = useMemo(() => Boolean(template && !isStored(templates, template)), [templates, template])
  const [organizing, setOrganizing] = useState(false)
  const readDraft = (): string | null => {
    try { return window.localStorage.getItem(draftKey) } catch { return null }
  }
  // この窓が、開いたときに読んだか最後に書いた下書き。別の窓が書いた下書きは消さない
  const ownDraft = useRef<string | null>(null)
  const savedDraft = useMemo<Partial<Draft>>(() => {
    ownDraft.current = readDraft()
    try {
      const parsed = JSON.parse(ownDraft.current ?? '{}') as unknown
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
    } catch { return {} }
  }, [draftKey])
  const [taskTitle, setTaskTitle] = useState(savedDraft.title ?? '')
  // 前回の書きかけを戻したか（戻したときは、そう知らせる。古い下書きをうっかり追加しないように）
  const [restoredDraft, setRestoredDraft] = useState(() => Boolean(savedDraft.title?.trim() || savedDraft.description?.trim() || savedDraft.memo?.trim()))
  const [description, setDescription] = useState(savedDraft.description ?? '')
  const [memo, setMemo] = useState(savedDraft.memo ?? '')
  const [categoryId, setCategoryId] = useState(() => (
    defaultCategoryId && categories.some((category) => category.id === defaultCategoryId) ? defaultCategoryId : ''
  ))
  const [assigneeId, setAssigneeId] = useState<string | null>(() => (
    defaultAssigneeId && users.some((user) => user.id === defaultAssigneeId) ? defaultAssigneeId : null
  ))
  // 選んでいたカテゴリ・担当が、開いている間やテンプレートを保存したあとに消されたり無効になったりしたら、空に戻して知らせる（選んだままだと追加できない）
  const [cleared, setCleared] = useState('')
  const activeUsers = users.filter((user) => user.is_active)
  const known = useRef({ categories, users: activeUsers })
  useEffect(() => {
    const removed = (before: Array<{ id: string }>, now: Array<{ id: string }>, id: string | null): boolean =>
      Boolean(id) && before.some((item) => item.id === id) && !now.some((item) => item.id === id)
    const category = removed(known.current.categories, categories, categoryId)
    const assignee = removed(known.current.users, activeUsers, assigneeId)
    known.current = { categories, users: activeUsers }
    if (category) setCategoryId('')
    if (assignee) setAssigneeId(null)
    if (category || assignee) setCleared([category && 'カテゴリ', assignee && '担当者'].filter(Boolean).join('と'))
  }, [categories, users])
  const [status, setStatus] = useState<NonNullable<CreateTodoInput['status']>>('not_started')
  const [priority, setPriority] = useState(3)
  // 繰り返し（完了にすると次回分を作る）。ToDoリストには付けない
  const [repeat, setRepeat] = useState<RecurrenceValue>({ recurrence: null, recurrence_rule: null })
  // 開始日を入れておくと、ガントに今日から1日のバーとして出る（日付なしだと下の「未配置」に回る）
  const [startDate, setStartDate] = useState(() => toDateKey(new Date()))
  const [dueDate, setDueDate] = useState('')
  // 開いたまま日付が変わったら、初めの値のままの開始日も今日に進める（テンプレートの日程と、もう過ぎた期限に合わせた日程は動かさない）
  const today = useTodayKey()
  const openedOn = useRef(today)
  useEffect(() => {
    if (startDate === openedOn.current && !template && (!dueDate || dueDate >= today)) setStartDate(today)
    openedOn.current = today
  }, [today])
  // ToDoリスト（中の項目を毎日・毎週などでチェックし直すタスク）として作る。期限は「なし」のままでも決めてもよい
  const [personal, setPersonal] = useState(savedDraft.personal === true)
  // 「自分だけ」を自分で付けたか（以前の版の下書きにはこの印がないので、自分で付けたとみなす）
  const [personalByHand, setPersonalByHand] = useState(savedDraft.personal === true && savedDraft.personalByHand !== false)
  /** 「自分だけ」でないままテンプレートを選んだときの文。これと違う文は、そのあと「自分だけ」のあいだに書いたもの */
  const openTexts = useRef<Record<TextField, string>>(EMPTY_DRAFT)
  const coAssignees = personal ? [] : activeUsers.filter((user) =>
    user.id !== assigneeId && template?.todo.co_assignee_ids?.includes(user.id))
  const options = lists.filter((list) => canAppend(list, userId, teamView))
  const pinKey = pinnedListKey(userId)
  const [pinned, setPinned] = useState(() => {
    try { return window.localStorage.getItem(pinKey) ?? '' } catch { return '' }
  })
  const [target, setTarget] = useState(() => pinned || (options.length === 1 ? listTarget(options[0]) : ''))
  const [kind, setKind] = useState<Kind>(() => {
    if (initialEntry === 'mail') return 'task'
    if (initialEntry === 'listItem') return 'item'
    if (defaultListMode) return 'list'
    return usePinnedList && pinned ? 'item' : 'task'
  })
  const listMode = kind === 'list'
  const appending = kind === 'item'
  const destination = options.find((list) => listTarget(list) === target)
  const currentOptions = useRef(options)
  currentOptions.current = options
  const [itemTitle, setItemTitle] = useState('')
  const [captureStart, setCaptureStart] = useState('')
  const [mail, setMail] = useState<MailDraft | null>(() => initialEntry === 'mail' ? makeMailDraft('', teamView) : null)
  const [mailPersonal, setMailPersonal] = useState(true)
  const [mailAssignee, setMailAssignee] = useState(userId)
  const [mailDue, setMailDue] = useState('')
  // 貼り付けた複数行は、1件にまとめる前にも下書きに書かない。
  const [pasted, setPasted] = useState(false)
  // Excel などの表を貼ったら、行ごとに確かめる画面に切り替える
  const [table, setTable] = useState<{ text: string; read: PastedTable } | null>(null)
  const title = mail ? mail.title : appending ? itemTitle : taskTitle
  const nameLabel = appending ? '項目名' : 'タスク名'
  const temporary = Boolean(table || mail || appending || pasted || (personal && teamView))
  const modes: Array<{ kind: Kind; label: string; hint: string }> = [
    { kind: 'task', label: 'タスク', hint: '開始日・期限・進捗で管理する仕事を作ります' },
    ...(!mail ? [{ kind: 'list' as const, label: 'ToDoリスト', hint: '毎日・毎週の確認事項などをまとめるリストを作ります' }] : []),
    ...(appending || options.length || pinned ? [{ kind: 'item' as const, label: 'リストに追加', hint: '既存のToDoリストに項目を追加します' }] : [])
  ]
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])
  const closeOnce = (): void => {
    if (!mountedRef.current) return
    mountedRef.current = false
    // 「待たずに閉じますか」を出しているあいだに応答が来たときは、確かめも閉じる（確かめだけが残らないように）
    dismissConfirm()
    onClose()
  }
  const submittingRef = useRef(false)
  // 「追加後も続けて入力する」は、続けて何件も入れる人のために端末に覚える
  const [keepOpen, setKeepOpen] = useState(() => {
    try { return window.localStorage.getItem('quick-add-keep-open') === '1' } catch { return false }
  })
  const [showDetails, setShowDetails] = useState(() => Boolean(savedDraft.description?.trim() || savedDraft.memo?.trim()))
  // 続けて入力するあいだは、追加の応答を待たずに次の名前を打てる（待つあいだ欄を止めると、打った文字が捨てられる）。
  // 押した順に1つずつ送る。メールは中身を確かめながら1件ずつ追加するので、応答を待つ
  // 送っている途中で「続けて入力」を外したときも、同じ順番に並べて送り、終わったら閉じる
  const [sending, setSending] = useState(false)
  const streaming = !mail && (keepOpen || sending)
  const jobs = useRef<Sending[]>([])
  const sendingRef = useRef(false)
  const failed = jobs.current.filter((job) => job.failed)
  const failedNames = failed.flatMap((job) => job.names)
  const [progress, setProgress] = useState(0)
  /** 追加できた・できなかったことを、画面と下書きに出す。下書きは描き直しを待たずに直す（小窓を閉じたあとや、読み直しの直前でも、追加済みの名前を残さない） */
  const showProgress = (): void => {
    if (readDraft() === ownDraft.current) writeDraft()
    if (mountedRef.current) setProgress((count) => count + 1)
  }
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const duePresets = useMemo(buildDuePresets, [today])
  const [duePicks, setDuePicks] = useState(0)
  const pickDue = (value: string): void => {
    setDueDate(value)
    setDuePicks((count) => count + 1)
  }

  const isDateRangeInvalid = !appending && (mail
    ? Boolean(captureStart && mailDue && captureStart > mailDue)
    : Boolean(startDate && dueDate && startDate > dueDate))
  const linkInvalid = Boolean(mail && !validMailLink(mail.link))
  const titles = mail ? [mail.title.trim()].filter(Boolean) : splitTitles(title)
  const blocked = isDateRangeInvalid || submitting || linkInvalid || (appending && !destination)
  const canSubmit = titles.length > 0 && !blocked
  // 計測できるのは1件だけなので、何行か書いたときは出さない
  const canTime = kind === 'task' && titles.length <= 1 && (Boolean(mail) || (status !== 'done' && status !== 'on_hold'))
  // テンプレートから入っただけの説明とメモは、書きかけとして扱わない（名前を打つか、書き直したら残す）
  const unwritten = Boolean(template) && !taskTitle.trim() && description === (template?.todo.description ?? '') && memo === (template?.todo.memo ?? '')
  const written = unwritten ? '' : description.trim() + memo.trim()
  useUnloadGuard(() => Boolean(submitting || sending || failed.length || table || taskTitle.trim() || itemTitle.trim() || written
    || mail?.title || mail?.text || mail?.link || captureStart || dueDate || mailDue || repeat.recurrence))
  const [titleRequiredShown, setTitleRequiredShown] = useState(false)
  const titleMissing = titleRequiredShown && titles.length === 0

  useEffect(() => {
    if (!away) inputRef.current?.focus()
  }, [away])

  // 下書きに残す欄の文。貼り付けた複数行は書かず、その前に打った文のままにする。画面共有中に「自分だけ」を付けたら、付ける前に打った文も残さない（次に開いたとき、印のない文として戻さない）
  const typed = useRef<Draft>(EMPTY_DRAFT)
  typed.current = teamView && personal ? EMPTY_DRAFT : {
    ...(pasted ? typed.current : { title: taskTitle, description: unwritten ? '' : description, memo: unwritten ? '' : memo }),
    personal, personalByHand
  }
  /** 欄の文に、まだ追加できていない分を合わせる */
  const makeDraft = (): string | null => {
    const unsent = jobs.current.filter((job) => job.kept)
    // 同じテンプレートで続けて追加した分は、説明とメモが同じ文なので、1回だけ残す
    const once = (field: 'description' | 'memo'): string => joinLines([...new Set([...unsent.map((job) => job.settings[field]), typed.current[field]])])
    const draft: Draft = {
      title: joinLines([...unsent.flatMap((job) => job.names), typed.current.title]),
      description: once('description'),
      memo: once('memo'),
      personal: typed.current.personal || unsent.some((job) => job.settings.personal),
      personalByHand: typed.current.personalByHand || unsent.some((job) => job.settings.personalByHand)
    }
    return draft.title || draft.description || draft.memo ? JSON.stringify(draft) : null
  }
  const writeDraft = (): void => {
    const draft = makeDraft()
    try {
      if (draft) window.localStorage.setItem(draftKey, draft)
      else if (readDraft() === ownDraft.current) window.localStorage.removeItem(draftKey)
      ownDraft.current = draft
    } catch { /* 保存できない環境でも入力と追加は使える */ }
  }
  useEffect(writeDraft, [draftKey, makeDraft()])

  /** 追加できた名前を欄と下書きから外す。remaining は、まだ追加できていない名前 */
  const finishDraft = (remaining: string): void => {
    const next = { ...(remaining ? { title: remaining, description, memo } : EMPTY_DRAFT), personal, personalByHand }
    if (mountedRef.current) {
      setTaskTitle(next.title)
      setDescription(next.description)
      setMemo(next.memo)
    }
    // このあとすぐ閉じることがあるので、下書きは描き直しを待たずに直す
    typed.current = temporary ? EMPTY_DRAFT : next
    if (!remaining) openTexts.current = EMPTY_DRAFT
    if (readDraft() === ownDraft.current) writeDraft()
  }

  const changeKind = (next: Kind): void => {
    if (next !== kind && mail) setMail({ ...mail, includeText: false })
    setKind(next)
    setTitleRequiredShown(false)
    setSubmitError(null)
  }

  const pin = (value: string): void => {
    try {
      if (value) window.localStorage.setItem(pinKey, value)
      else window.localStorage.removeItem(pinKey)
      setPinned(value)
    } catch { onShowToast('この端末に追加先を保存できませんでした', 'error') }
  }

  const toggleMail = (text = ''): void => {
    if (listMode) changeKind('task')
    setMail(mail ? null : makeMailDraft(text, teamView))
    setMailPersonal(true)
    setMailAssignee(userId)
    setMailDue('')
    setTitleRequiredShown(false)
    setSubmitError(null)
    inputRef.current?.focus()
  }

  // 追加の応答が遅いとき（不安定な LAN）は、待たずに閉じられるようにする。閉じても書いた内容は下書きに残る
  const [slowSubmit, setSlowSubmit] = useState(false)
  useEffect(() => {
    setSlowSubmit(false)
    if (!submitting && !sending) return
    const timer = window.setTimeout(() => setSlowSubmit(true), 8000)
    return () => window.clearTimeout(timer)
  }, [submitting, sending, progress])

  // 送っている途中で閉じようとしたら、追加し終えてから閉じる。追加できなかった分があれば、それを見せるために閉じない
  // 「続けて入力」を外して追加したときも同じ。ただし、そのあと続ける様子（次を書いた・「続けて入力」に戻した・メールを開いた）があれば、聞かずに開いたままにする
  const closeWhenSent = useRef<'' | 'asked' | 'added'>('')
  useEffect(() => {
    if (submitting || sending || !closeWhenSent.current) return
    const asked = closeWhenSent.current === 'asked'
    closeWhenSent.current = ''
    if (!submitError && !jobs.current.length && (asked || !(isDirty() || keepOpen || mail))) void requestClose()
  }, [submitting, sending])
  // 種類を切り替えて隠れている欄の、リストの項目の文も見る（下書きに残らないので、黙って閉じると消える）
  const isDirty = (): boolean => Boolean(table || jobs.current.length || title.trim() || itemTitle.trim() || mail?.text || mail?.link || (!appending && !mail && written))
  const requestClose = async (): Promise<void> => {
    const lost = temporary || Boolean(itemTitle.trim()) || jobs.current.some((job) => !job.kept)
    if (submittingRef.current || sendingRef.current) {
      if (slowSubmit) { if (await confirmAction('追加の応答を待たずに閉じますか？\n追加されたかどうかは、一覧で確かめてください。' + (lost ? 'この入力は下書きに残りません。' : '書いた内容は下書きに残ります。'), { confirmLabel: '待たずに閉じる', cancelLabel: '待つ' })) closeOnce() }
      else if (!submittingRef.current) closeWhenSent.current = 'asked'
      return
    }
    if (isDirty() && !(await confirmAction((jobs.current.length ? 'まだ追加できていない名前があります。' : '入力中の内容があります。') + '閉じますか？\n' + (lost ? 'この入力は下書きに残りません。' : 'タスク名・説明・メモは次回まで残ります（期限や担当などは残りません）。'), { confirmLabel: '閉じる', cancelLabel: '入力を続ける' }))) return
    closeOnce()
  }

  useEffect(() => {
    if (away) return
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.isComposing) return
      event.preventDefault()
      void requestClose()
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [description, memo, onClose, title, slowSubmit, temporary, mail, appending, away, table, progress, streaming, template])

  /** 控えてあったカテゴリと担当を選ぶ。もう無いものは空にして知らせる */
  const pickKnown = (savedCategory: string | null | undefined, savedAssignee: string | null | undefined): void => {
    const category = categories.some((item) => item.id === savedCategory) ? savedCategory! : ''
    const assignee = activeUsers.some((user) => user.id === savedAssignee) ? savedAssignee! : null
    setCategoryId(category)
    setAssigneeId(assignee)
    setCleared([savedCategory && !category && 'カテゴリ', users.length > 0 && savedAssignee && !assignee && '担当者'].filter(Boolean).join('と'))
  }

  const applyTemplate = (name: string): void => {
    const source = templates.find((item) => item.name === name)
    const next = source ? { ...startTemplate(source, toDateKey(new Date())), source } : null
    // 自分で書いた文は残し、空の欄と、テンプレートの文のままの欄だけを入れ替える。下書きから戻したままの文は、どのテンプレートのものか分からないので、全部と比べる
    const texts = { title: taskTitle, description, memo }
    const isOwn = (field: TextField): boolean => Boolean(texts[field].trim()) &&
      ![template, ...(restoredDraft && texts[field] === savedDraft[field] ? templates : [])].some((entry) => entry?.todo[field] === texts[field])
    const fill = (field: TextField): string => isOwn(field) ? texts[field] : next?.todo[field] ?? ''
    // テンプレートが付けた「自分だけ」は、共有のテンプレートを選んだら外す。自分で付けたときと、付いているあいだに書いた文が残るときは外さない（知らないうちに、ほかの人に見えるタスクにしない）
    const keepPersonal = personal && (personalByHand || TEXT_FIELDS.some((field) => isOwn(field) && texts[field] !== openTexts.current[field]))
    if (!personal) openTexts.current = texts
    const nextTitle = fill('title')
    if (nextTitle !== taskTitle) setPasted(false)
    setTaskTitle(nextTitle)
    setDescription(fill('description'))
    setMemo(fill('memo'))
    setTemplate(next)
    if (!next) {
      // すべて削除してあると、選択欄ごと消える
      if (!templates.length) inputRef.current?.focus()
      return
    }
    const { todo } = next
    pickKnown(todo.category_id, todo.assignee_id)
    setStatus('not_started')
    setRepeat({ recurrence: todo.recurrence ?? null, recurrence_rule: todo.recurrence_rule ?? null })
    setPriority(todo.priority ?? 3)
    setStartDate(todo.start_date ?? '')
    setDueDate(todo.due_date ?? '')
    changeKind(todo.list_mode ? 'list' : 'task')
    setPersonal(keepPersonal || Boolean(todo.is_personal))
    if (todo.description || todo.memo || (todo.priority ?? 3) !== 3 || todo.recurrence_rule) setShowDetails(true)
  }

  // テンプレートから一緒に作る子。いなくなった人の担当は外し、「自分だけ」では自分の担当にする
  const templateChildren = (template?.subTasks ?? []).map((child) => ({
    ...child,
    assignee_id: !child.assignee_id ? null : personal ? userId : activeUsers.some((user) => user.id === child.assignee_id) ? child.assignee_id : null
  }))
  const templateNote = template ? templateContents({ ...template, todo: { ...template.todo, list_mode: listMode ? 1 : 0 } }) : ''

  /** 名前を1件ずつ、押したときの欄の設定で追加する。追加できた名前は names から抜く */
  const addTasks = async (names: string[], created: Todo[]): Promise<void> => {
    // 次回分は、完了にした時点のサブタスクとチェック項目を写して作る。一緒に作る子があるときは、足し終えてから完了にする
    const doneLater = status === 'done' && !listMode && Boolean(repeat.recurrence && template?.todo.recurrence_copy_subtasks
      && (template.steps?.length || templateChildren.length))
    while (names.length) {
      const todo = await onAdd({
        title: names[0],
        description: description.trim(),
        memo: memo.trim(),
        category_id: categoryId || null,
        assignee_id: personal ? userId : assigneeId,
        co_assignee_ids: coAssignees.map((user) => user.id),
        // テンプレートからの作成はリストでも未着手から始める。
        status: doneLater ? 'not_started' : !template && listMode && status === 'not_started' ? 'active' : status,
        progress: 0,
        priority,
        start_date: startDate || null,
        due_date: dueDate || null,
        recurrence: listMode ? null : repeat.recurrence,
        recurrence_rule: listMode ? null : repeat.recurrence_rule,
        recurrence_copy_subtasks: listMode ? 0 : template?.todo.recurrence_copy_subtasks,
        recurrence_skip_weekends: listMode ? 0 : template?.todo.recurrence_skip_weekends,
        recurrence_skip_holidays: listMode ? 0 : template?.todo.recurrence_skip_holidays,
        list_mode: listMode ? 1 : 0,
        is_personal: personal ? 1 : 0
      })
      created.push(todo)
      names.shift()
      // タスクはできているので、子を作れなくても追加の失敗にはしない（押し直すと2つできる）
      let missing = template && await addChildren(window.api, { id: todo.id, list_mode: listMode ? 1 : 0 }, template.steps ?? [], templateChildren)
      if (missing && doneLater) missing = missing.replace(/。$/, '') + '。完了にはしていません'
      else if (doneLater) {
        try { created[created.length - 1] = await window.api.todoUpdate(todo.id, { status: 'done' }) }
        catch (error) { missing = `完了にできませんでした。一覧で状態を確かめてください。${error instanceof Error ? error.message : ''}` }
      }
      // about を付けないと、すぐあとの「追加しました」で消える
      if (missing) onShowToast(`「${todo.title}」を追加しましたが、${missing}`, 'error', { about: 'children:' + todo.id })
      showProgress()
    }
  }

  /** 名前を1件ずつ、選んだToDoリストに足す。途中で小窓を閉じたら止めて false を返す */
  const addItems = async (names: string[], onOne = (): void => undefined): Promise<boolean> => {
    if (!destination) return false
    const count = names.length
    while (names.length) {
      if (!mountedRef.current) return false
      if (!currentOptions.current.some((list) => listTarget(list) === target)) {
        throw new Error('追加先の状態が変わりました。リストを選び直してください。')
      }
      const item = await window.api.subtaskCreate(destination.id, {
        title: names[0],
        description: mail ? mailDescription(mail) : '',
        assignee_id: userId,
        start_date: captureStart || null,
        due_date: null,
        expected_list_personal: Boolean(destination.is_personal)
      })
      names.shift()
      onOne()
      showProgress()
      onListItemAdded(item)
    }
    onListAdded(destination, count)
    return true
  }

  /** 続けて入力する: 名前の欄をすぐ空けて、押した順に送る */
  const submitNext = (timed: boolean): void => {
    const names = [...titles]
    const created: Todo[] = []
    jobs.current.push({
      names, count: names.length, kept: !temporary,
      settings: {
        kind, target, captureStart, description: appending ? '' : description, memo: appending ? '' : memo, categoryId, assigneeId,
        status, priority, repeat, startDate, dueDate, personal: !appending && personal, personalByHand: !appending && personalByHand, template, pasted
      },
      run: async () => {
        if (appending) {
          await addItems(names)
          return
        }
        await addTasks(names, created)
        onAdded?.(created)
        if (timed) void onStartTimer(created[0].id)
      }
    })
    if (appending) setItemTitle('')
    else {
      setTaskTitle('')
      setDescription(template?.todo.description ?? '')
      setMemo(template?.todo.memo ?? '')
      setPasted(false)
      setRestoredDraft(false)
      // 「自分だけ」の印を付ける前や、貼り付ける前に打った文も、下書きに残さない
      typed.current = EMPTY_DRAFT
      openTexts.current = EMPTY_DRAFT
    }
    setTitleRequiredShown(false)
    setSubmitError(null)
    if (!keepOpen) closeWhenSent.current = 'added'
    inputRef.current?.focus()
    void sendJobs()
  }

  /** まだの分を順に送る。追加できなかった分は設定ごと残し、打っている名前とは混ぜない */
  const sendJobs = async (): Promise<void> => {
    if (sendingRef.current) return
    sendingRef.current = true
    setSending(true)
    let job: Sending | undefined
    while (mountedRef.current && (job = jobs.current.find((item) => !item.failed))) {
      let problem = ''
      try { await job.run() } catch (error) { problem = failureText(error, job.count - job.names.length, job.names.length) }
      if (job.names.length) job.failed = problem || '追加できませんでした'
      else jobs.current = jobs.current.filter((item) => item !== job)
      showProgress()
      if (problem && !mountedRef.current) onShowToast(`タスクの追加を完了できませんでした: ${problem}`, 'error')
      else if (problem && !job.names.length) setSubmitError(problem)
    }
    sendingRef.current = false
    if (mountedRef.current) setSending(false)
  }

  const retryFailed = (): void => {
    for (const job of jobs.current) job.failed = undefined
    if (!keepOpen) closeWhenSent.current = 'added'
    showProgress()
    inputRef.current?.focus()
    void sendJobs()
  }
  /** 追加できなかった分を、押したときの設定ごと入力欄に戻す。同じ設定の分はまとめて戻す */
  const restoreFailed = (): void => {
    const from = failed[0].settings
    const shown = title + (mail ? mail.text + mail.link : appending ? '' : written)
    const replaced = from.kind === 'item' ? itemTitle : taskTitle + written
    if (shown.trim() || replaced.trim()) {
      // 戻す先の欄が今は隠れていることもあるので、書きかけを出して見せる
      if (!shown.trim()) {
        changeKind(from.kind)
        setMail(null)
      }
      if (description.trim() || memo.trim()) setShowDetails(true)
      onShowToast('先に入力中の内容を追加するか、欄を空にしてください', 'error')
      window.setTimeout(() => inputRef.current?.focus(), 0)
      return
    }
    const same = failed.filter((job) => JSON.stringify(job.settings) === JSON.stringify(from))
    const names = same.flatMap((job) => job.names).join('\n')
    jobs.current = jobs.current.filter((job) => !same.includes(job))
    changeKind(from.kind)
    setMail(null)
    if (from.kind === 'item') {
      setTarget(from.target)
      setCaptureStart(from.captureStart)
      setItemTitle(names)
    } else {
      setTaskTitle(names)
      setPasted(from.pasted)
      setDescription(from.description)
      setMemo(from.memo)
      if (from.description || from.memo) setShowDetails(true)
      pickKnown(from.categoryId, from.assigneeId)
      setStatus(from.status)
      setPriority(from.priority)
      setRepeat(from.repeat)
      setStartDate(from.startDate)
      setDueDate(from.dueDate)
      setPersonal(from.personal)
      setPersonalByHand(from.personalByHand)
      openTexts.current = EMPTY_DRAFT
      setTemplate(from.template)
    }
    inputRef.current?.focus()
  }
  const discardFailed = async (): Promise<void> => {
    if (!(await confirmAction(`追加できなかった${failedNames.length}件を破棄しますか？`, { confirmLabel: '破棄する', danger: true }))) return
    jobs.current = jobs.current.filter((job) => !failed.includes(job))
    showProgress()
    inputRef.current?.focus()
  }

  const submit = async (timed: boolean): Promise<void> => {
    // 名前が空のまま追加しようとしたら、黙って何もしないのではなく、欄の下に理由を出してフォーカスを戻す
    if (titles.length === 0 && !submitting && !sending) {
      if (failed.length) { retryFailed(); return }
      setTitleRequiredShown(true)
      inputRef.current?.focus()
      return
    }
    if (!canSubmit || submittingRef.current) return
    if (streaming) { submitNext(timed); return }

    submittingRef.current = true
    setSubmitting(true)
    setSubmitError(null)
    const remainingTitles = [...titles]
    const created: Todo[] = []
    try {
      if (appending && destination) {
        if (!(await addItems(remainingTitles, () => { if (!mail && mountedRef.current) setItemTitle(remainingTitles.join('\n')) }))) return
      } else if (mail) {
        // 通常のタスクで編集中の下書き、担当の絞り込み、テンプレートを持ち込まない。
        const todo = await onAdd({
          title: titles[0],
          description: mailDescription(mail),
          assignee_id: mailPersonal ? userId : mailAssignee,
          is_personal: mailPersonal ? 1 : 0,
          start_date: captureStart || null,
          due_date: mailDue || null
        })
        onAdded?.([todo])
        if (timed) void onStartTimer(todo.id)
      } else {
        await addTasks(remainingTitles, created)
        finishDraft('')
        if (mountedRef.current) {
          setPasted(false)
          setRestoredDraft(false)
        }
        onAdded?.(created)
        if (timed) void onStartTimer(created[0].id)
      }
      if (!mountedRef.current) return
      if (mail) {
        setMail(makeMailDraft('', teamView))
        setMailPersonal(true)
        setMailAssignee(userId)
        setMailDue('')
        setCaptureStart('')
      }
      setTitleRequiredShown(false)
      if (keepOpen) window.setTimeout(() => inputRef.current?.focus(), 0)
      else closeUnlessFailed()
    } catch (error) {
      if (created.length) finishDraft(remainingTitles.join('\n'))
      const message = failureText(error, titles.length - remainingTitles.length, remainingTitles.length)
      if (mountedRef.current) setSubmitError(message)
      else onShowToast(`タスクの追加を完了できませんでした: ${message}`, 'error')
      // 送信中は欄を無効にしていてフォーカスが外れるので、無効を解いたあとで名前の欄へ戻す（そのまま Enter で再試行できる）
      window.setTimeout(() => inputRef.current?.focus(), 0)
    } finally {
      submittingRef.current = false
      if (mountedRef.current) setSubmitting(false)
    }
  }

  /** 追加し終えたら閉じる。続けて入力した分がまだ残っていれば、入力欄に戻って見せる */
  const closeUnlessFailed = (): void => {
    if (!jobs.current.length) { closeOnce(); return }
    if (sendingRef.current) closeWhenSent.current = 'added'
    setTable(null)
    window.setTimeout(() => inputRef.current?.focus(), 0)
  }

  const formRef = useRef<HTMLFormElement>(null)
  const timedRef = useRef(false)
  const handleSubmit = (event: React.FormEvent): void => {
    event.preventDefault()
    void submit(timedRef.current)
  }
  /** 追加して、そのまま計測を始める。打ちかけの日付などは、ふつうの追加と同じに確かめる */
  const submitTimed = (): void => {
    timedRef.current = canTime
    formRef.current?.requestSubmit()
    timedRef.current = false
  }

  const slowNotice = slowSubmit && (
    <div role="status" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 'var(--font-control)', color: 'var(--amber-200)' }}>
      応答がまだありません。待っても終わらないときは、閉じて一覧で追加されたかを確かめてください。
      <button type="button" onClick={() => void requestClose()} style={{ padding: '4px 10px', borderRadius: 6, border: '1px solid var(--slate-600)', background: 'transparent', color: 'var(--slate-200)', cursor: 'pointer' }}>待たずに閉じる</button>
    </div>
  )

  const failedNotice = failed.length > 0 && (
    <div id="quick-add-failed" role="alert" style={errorStyle}>
      <strong>「{failedNames[0]}」{failedNames.length > 1 ? `ほか${failedNames.length - 1}件` : ''}を追加できませんでした。</strong> {failed[0].failed}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
        <button type="button" onClick={retryFailed} style={presetButtonStyle(false)}>もう一度追加</button>
        {!table && <button type="button" onClick={restoreFailed} style={presetButtonStyle(false)}>入力欄に戻す</button>}
        <button type="button" onClick={() => void discardFailed()} style={presetButtonStyle(false)}>破棄</button>
      </div>
    </div>
  )

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: 'var(--backdrop)',
        display: away ? 'none' : 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 1000,
        padding: 12,
        boxSizing: 'border-box'
      }}
      {...backdrop}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal={away ? undefined : 'true'}
        aria-labelledby="quick-add-title"
        style={{
          background: 'var(--surface-overlay)',
          borderRadius: 12,
          padding: 20,
          width: table ? '72rem' : '36rem',
          maxWidth: '100%',
          maxHeight: '100%',
          overflowY: 'auto',
          boxSizing: 'border-box',
          boxShadow: 'var(--shadow-overlay)',
          border: '1px solid var(--slate-700)'
        }}
      >
        <h2 id="quick-add-title" style={{ margin: '0 0 14px', fontSize: 'var(--font-title)', color: 'var(--slate-200)' }}>
          {table ? '表からタスクを追加' : mail ? 'メールや選択文から1件追加' : appending ? 'ToDoリストに追加' : 'タスクを追加'}
        </h2>

        {table && failedNotice}
        {table ? (
          <PasteTableForm
            pasted={table.read}
            users={users}
            categories={categories}
            userId={userId}
            defaultAssigneeId={assigneeId}
            defaultCategoryId={categoryId}
            defaultPersonal={personal}
            onCreate={onAddRow}
            onCreated={onTableAdded}
            onBusy={(busy) => { submittingRef.current = busy; if (mountedRef.current) setSubmitting(busy) }}
            onLateError={(message) => onShowToast(message, 'error')}
            onPlainText={() => {
              setPasted(true)
              setTaskTitle((previous) => previous + table.text)
              setTable(null)
              window.setTimeout(() => inputRef.current?.focus(), 0)
            }}
            onCancel={() => void requestClose()}
            onDone={closeUnlessFailed}
            slowNotice={slowNotice}
          />
        ) : <form ref={formRef} onSubmit={handleSubmit} onKeyDown={(event) => {
          // どの欄からでも Ctrl+Enter で追加して計測する
          if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.nativeEvent.isComposing) return
          event.preventDefault()
          if (!event.repeat) submitTimed()
        }} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {/* 続けて入力した分を送っているだけなら、メールの欄も止めない（止めると、打った文字が捨てられる） */}
          <fieldset disabled={submitting} style={{ border: 0, minWidth: 0, margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <div role="radiogroup" aria-label="種類" onKeyDown={(event) => {
              if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
              event.preventDefault()
              const index = modes.findIndex((mode) => mode.kind === kind)
              const step = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1
              const next = event.key === 'Home' ? 0 : event.key === 'End' ? modes.length - 1 : (index + step + modes.length) % modes.length
              changeKind(modes[next].kind)
              event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus()
            }} style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {modes.map((mode) => (
                <button key={mode.kind} type="button" role="radio" tabIndex={kind === mode.kind ? 0 : -1} aria-checked={kind === mode.kind}
                  onClick={() => { changeKind(mode.kind); inputRef.current?.focus() }} style={presetButtonStyle(kind === mode.kind)} title={mode.hint}>
                  {mode.label}
                </button>
              ))}
            </div>
            <button type="button" onClick={() => toggleMail()} style={{ ...presetButtonStyle(Boolean(mail)), marginLeft: 'auto' }}>
              {mail ? '通常入力に戻る' : 'メールから1件'}
            </button>
          </div>
          {appending && (
            <div>
              <label htmlFor="quick-add-list" style={labelStyle}>追加先のToDoリスト</label>
              <select id="quick-add-list" aria-label="追加先のToDoリスト" style={selectStyle} value={destination ? target : ''} onKeyDown={openOptionsOnKey}
                onChange={(event) => { setTarget(event.target.value); if (mail) setMail({ ...mail, includeText: false }); setSubmitError(null); inputRef.current?.focus() }}>
                <option value="" disabled>リストを選択</option>
                {options.map((list) => (
                  <option key={list.id} value={listTarget(list)}>
                    {list.title}{list.category_name ? ' ／ ' + list.category_name : ''}{list.is_personal ? '（自分だけ）' : userId ? '（チーム共有）' : ''}
                  </option>
                ))}
              </select>
              {destination ? (
                <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginTop: 6, fontSize: 'var(--font-control)' }}>
                  <span style={{ color: 'var(--slate-300)' }}>{destination.is_personal ? userId ? '自分と管理者に表示' : '報告・集計の対象外' : userId ? 'チーム全員に表示' : '個人用'}</span>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 4, marginLeft: 'auto' }}>
                    <input type="checkbox" checked={pinned === target} onChange={(event) => pin(event.target.checked ? target : '')} />
                    次回もここへ
                  </label>
                </div>
              ) : (target || !options.length) && (
                <div role="alert" style={{ marginTop: 6, color: 'var(--amber-300)', fontSize: 'var(--font-control)' }}>
                  選択していたリストに追加できません。追加先を選び直してください。
                  {pinned && <button type="button" style={presetButtonStyle(false)} onClick={() => { pin(''); setTarget('') }}>固定を解除</button>}
                </div>
              )}
            </div>
          )}
          {!appending && !mail && (templates.length > 0 || template) && (
            <div>
              <label htmlFor="quick-add-template" style={labelStyle}>テンプレート</label>
              <div style={{ display: 'flex', gap: 6 }}>
                <select id="quick-add-template" value={templateGone ? GONE : template?.name ?? ''} onChange={(event) => applyTemplate(event.target.value)} aria-describedby={templateNote ? 'quick-add-template-note' : undefined} style={selectStyle}>
                  <option value="">使わない</option>
                  {templates.map((entry) => <option key={entry.name} value={entry.name}>{entry.name}</option>)}
                  {templateGone && <option value={GONE}>{template?.name}{templates.some((entry) => entry.name === template?.name) ? '（変更前の内容）' : '（削除済み）'}</option>}
                </select>
                <button type="button" aria-label="テンプレートの整理" title="名前の変更・削除" onClick={() => { setTemplateRevision((count) => count + 1); setOrganizing(true) }} style={{ ...presetButtonStyle(false), flexShrink: 0 }}>整理</button>
              </div>
              {templateNote && <div id="quick-add-template-note" style={{ marginTop: 4, fontSize: 'var(--font-control)', color: 'var(--slate-400)' }}>{templateNote}も一緒に作ります</div>}
            </div>
          )}

          <div>
            <label htmlFor="quick-add-input" style={labelStyle}>{nameLabel} <span style={{ color: 'var(--text-subtle)', fontWeight: 400 }}>
              {mail ? '（貼り付けた件名または先頭行を編集できます）' : appending ? '（必須）' : '（必須。ほかの欄は空でも追加できます）'}
            </span></label>
            <textarea
              id="quick-add-input"
              ref={inputRef}
              value={title}
              onPaste={(event) => {
                const text = event.clipboardData.getData('text/plain')
                if (mail) {
                  event.preventDefault()
                  setMail(makeMailDraft(text, teamView))
                } else if (kind === 'task') {
                  const read = readPastedTable(text, { users, categories, today: toDateKey(new Date()) })
                  if (read) {
                    event.preventDefault()
                    setTable({ text, read })
                  } else if (/[\r\n]/.test(text)) setPasted(true)
                } else if (!appending && /[\r\n]/.test(text)) setPasted(true)
              }}
              onChange={(event) => {
                const value = event.target.value
                if (mail) setMail({ ...mail, title: value.replace(/[\r\n]+/g, ' ') })
                else if (appending) setItemTitle(value)
                else {
                  if (!value) setPasted(false)
                  setTaskTitle(value)
                }
              }}
              onKeyDown={(event) => {
                // Enter で追加、Shift+Enter で改行。日本語変換の確定の Enter では追加しない
                if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
                  event.preventDefault()
                  if (!event.repeat) event.currentTarget.form?.requestSubmit()
                }
              }}
              placeholder={mail ? 'メールや選択文をここに貼り付け' : appending ? '例: 型番を聞く' : '例: 見積書を作る'}
              aria-required="true"
              aria-invalid={titleMissing || undefined}
              aria-describedby={[titleMissing ? 'quick-add-title-error' : '', submitError ? 'quick-add-submit-error' : '', failed.length ? 'quick-add-failed' : ''].filter(Boolean).join(' ') || undefined}
              rows={titles.length > 1 ? Math.min(6, titles.length + 1) : 2}
              style={{ ...selectStyle, fontSize: 'var(--font-title)', resize: 'vertical', lineHeight: 1.5 }}
            />
            {titleMissing && <div id="quick-add-title-error" role="alert" style={{ marginTop: 4, fontSize: 'var(--font-control)', color: 'var(--red-300)', fontWeight: 600 }}>{nameLabel}を入力してください</div>}
            {!appending && titles.length === 1 && <SimilarTasks title={titles[0]} todos={todos} onOpen={onOpenSimilar} />}
            {failedNotice}
            {submitError && <div id="quick-add-submit-error" role="alert" style={errorStyle}>
              <strong>追加を完了できませんでした。</strong> {submitError}
              {title.trim() && <div>入力は残っています。追加先で保存状況を確認してから「追加」で再試行できます。</div>}
            </div>}
            {!appending && !mail && restoredDraft && (
              <div role="status" style={{ marginTop: 4, display: 'flex', alignItems: 'center', gap: 8, fontSize: 'var(--font-caption)', color: 'var(--amber-300)' }}>
                前回の書きかけを戻しました
                <button
                  type="button"
                  onClick={() => {
                    setTaskTitle('')
                    setPasted(false)
                    // 選んであるテンプレートの文は残す
                    setDescription(template?.todo.description ?? '')
                    setMemo(template?.todo.memo ?? '')
                    setRestoredDraft(false)
                    setPersonal(Boolean(template?.todo.is_personal))
                    setPersonalByHand(false)
                    openTexts.current = EMPTY_DRAFT
                    try { window.localStorage.removeItem(draftKey) } catch { /* 消せなくても入力欄は空にする */ }
                    inputRef.current?.focus()
                  }}
                  style={{ ...presetButtonStyle(false), padding: '2px 8px', fontSize: 'var(--font-caption)' }}
                >
                  消して新しく書く
                </button>
              </div>
            )}
            <div style={{ marginTop: 4, fontSize: 'var(--font-caption)', color: 'var(--text-subtle)' }}>
              {mail ? 'Enter で1件追加。貼り付けた内容は下書きに残りません。' : `Enter で追加・${canTime ? 'Ctrl+Enter で追加して計測・' : ''}Shift+Enter で改行。複数行は1行ずつ追加し、Excel の表も貼れます。`}
              {titles.length > 1 && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6 }}>
                  <strong style={{ color: 'var(--blue-300)' }}>行ごとに{titles.length}件</strong>
                  <button type="button" onClick={() => toggleMail(title)} style={presetButtonStyle(false)}>1件にまとめる</button>
                </div>
              )}
            </div>
          </div>

          {(appending || mail) ? (
            <>
              {mail && <>
                {!appending && <>
                  <label>
                    <input type="checkbox" checked={mailPersonal} onChange={(event) => { setMailPersonal(event.target.checked); setMail({ ...mail, includeText: false }) }} />
                    {users.length ? ' 自分だけ（自分と管理者に表示）' : ' 自分だけ（報告・集計の対象外）'}
                  </label>
                  {users.length > 0 && !mailPersonal && (
                    <div>
                      <span style={labelStyle}>チーム全員に表示・担当者</span>
                      <AssigneePicker label="担当者" users={users} value={mailAssignee} onChange={setMailAssignee} />
                    </div>
                  )}
                </>}
                {!teamView && (mail.text || mail.includeText) && <>
                  <label>
                    <input type="checkbox" checked={mail.includeText} onChange={(event) => setMail({ ...mail, includeText: event.target.checked })} />
                    貼り付けた原文も説明に含める
                  </label>
                  {mail.includeText && <textarea aria-label="説明に含める原文" rows={4} style={selectStyle}
                    value={mail.text} onChange={(event) => setMail({ ...mail, text: event.target.value })} />}
                </>}
                <label style={labelStyle}>元メールのリンク（任意）
                  <input type="url" value={mail.link} style={selectStyle} placeholder="https://…"
                    aria-invalid={linkInvalid} onChange={(event) => setMail({ ...mail, link: event.target.value })} />
                </label>
                {linkInvalid && <span role="alert">http または https のリンクを入力してください。</span>}
                {users.length > 0 && (appending ? destination && !destination.is_personal : !mailPersonal) && (
                  <span role="status" style={{ color: 'var(--amber-300)' }}>件名や説明、リンクをチームに共有してよいか確認してください。</span>
                )}
              </>}
              <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                <label style={labelStyle}>開始日（任意）
                  <DateInput draft value={captureStart} onDateChange={setCaptureStart} style={selectStyle} />
                </label>
                <button type="button" style={{ ...presetButtonStyle(Boolean(captureStart)), alignSelf: 'end' }} onClick={() => setCaptureStart(captureStart ? '' : toDateKey(new Date()))}>{captureStart ? '日付なし' : '今日から'}</button>
                {!appending && <label style={labelStyle}>期限（任意）
                  <DateInput draft dueFrom={captureStart} value={mailDue} onDateChange={setMailDue} style={selectStyle} />
                </label>}
              </div>
              {appending && !captureStart && <span style={{ color: 'var(--text-subtle)', fontSize: 'var(--font-control)' }}>日付なしでリストに保存します。「予定」の「今日のToDo」には表示されません。</span>}
              {isDateRangeInvalid && <span role="alert">期限が開始日より前になっています。</span>}
            </>
          ) : <>
          <div>
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 'var(--font-control)' }}>
              <input type="checkbox" checked={personal} onChange={(event) => { setPersonal(event.target.checked); setPersonalByHand(event.target.checked) }} />
              <span>自分だけ<span style={{ fontSize: 'var(--font-caption)', color: 'var(--text-subtle)' }}>{users.length > 0 ? '（自分と管理者に表示。報告・集計の対象外）' : '（報告・集計の対象外）'}</span></span>
            </label>
            {listMode && (
              <div style={{ marginTop: 4, fontSize: 'var(--font-caption)', color: 'var(--indigo-300)', lineHeight: 1.5 }}>
                毎日・毎週のチェックや細かいやることをまとめるリストです。期限は「なし」のままでも、決めても使えます。作ったあと、詳細か「ToDoリスト」の画面で項目を追加します。項目ごとに「毎日・平日・毎週・毎月・毎年」を選ぶと、決めた日が来るたびに未チェックに戻ります。
              </div>
            )}
          </div>

          <div>
            <span style={labelStyle}>期限</span>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              {duePresets.map((preset) => (
                <button key={preset.label} type="button" aria-pressed={dueDate === preset.value} onClick={() => pickDue(preset.value)} style={presetButtonStyle(dueDate === preset.value)}>
                  {preset.label}
                </button>
              ))}
              <button type="button" aria-pressed={dueDate === ''} onClick={() => pickDue('')} style={presetButtonStyle(dueDate === '')}>なし</button>
              <DateInput
                draft
                dueFrom={startDate}
                aria-label="期限"
                value={dueDate}
                resetKey={duePicks}
                onDateChange={setDueDate}
                style={{ ...selectStyle, width: 'auto', flex: '1 1 140px', padding: '6px 10px', fontSize: 'var(--font-note)' }}
              />
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: users.length > 0 ? '1fr 1fr' : '1fr', gap: 10 }}>
            {users.length > 0 && (
              <div>
                <label style={labelStyle}>担当者</label>
                {personal ? <span>自分</span> : <AssigneePicker label="担当者" users={users} value={assigneeId} onChange={(id) => { setAssigneeId(id); setCleared('') }} />}
                {coAssignees.length > 0 && <div style={labelStyle}>サブ担当　{coAssignees.map((user) => user.display_name).join('、')}</div>}
              </div>
            )}
            <div>
              <label htmlFor="quick-add-category" style={labelStyle}>カテゴリ</label>
              <CategorySelect id="quick-add-category" categories={categories} emptyLabel="カテゴリなし" value={categoryId} onChange={(id) => { setCategoryId(id ?? ''); setCleared('') }} style={selectStyle} />
            </div>
          </div>
          {cleared && <div role="status" style={{ fontSize: 'var(--font-control)', color: 'var(--amber-300)' }}>選んでいた{cleared}は今は使えないため、空に戻しました。</div>}

          <div>
            <label htmlFor="quick-add-start" style={labelStyle}>開始日</label>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <DateInput
                draft
                id="quick-add-start"
                value={startDate}
                onDateChange={setStartDate}
                style={{ ...selectStyle, flex: 1 }}
              />
              {startDate && (
                <button type="button" onClick={() => setStartDate('')} style={presetButtonStyle(false)}>なし</button>
              )}
            </div>
            {!startDate && !dueDate && !listMode && (
              <div style={{ marginTop: 4, fontSize: 'var(--font-caption)', color: 'var(--amber-400)' }}>
                開始日も期限もないタスクは、ガントでは下の「未配置タスク」に表示されます。
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => setShowDetails((previous) => !previous)}
            aria-expanded={showDetails}
            style={{ alignSelf: 'flex-start', background: 'none', border: 'none', padding: 0, color: 'var(--blue-300)', cursor: 'pointer', fontSize: 'var(--font-note)', fontWeight: 700 }}
          >
            {showDetails ? '▾ 詳しい設定を閉じる' : '▸ 詳しく設定（説明・メモ・状態・優先度・繰り返し）'}
          </button>

          {showDetails && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 12, borderRadius: 10, background: 'var(--c-162033)', border: '1px solid var(--slate-700)' }}>
              <div>
                <label htmlFor="quick-add-description" style={labelStyle}>説明（目的・やること）</label>
                <textarea
                  id="quick-add-description"
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                  placeholder="このタスクでやること"
                  rows={3}
                  style={{ ...selectStyle, resize: 'vertical', minHeight: 72, lineHeight: 1.5 }}
                />
              </div>

              <div>
                <label htmlFor="quick-add-memo" style={labelStyle}>メモ（現状・引き継ぎなど）</label>
                <textarea
                  id="quick-add-memo"
                  value={memo}
                  onChange={(event) => setMemo(event.target.value)}
                  placeholder="補足メモ"
                  rows={2}
                  style={{ ...selectStyle, resize: 'vertical', minHeight: 56, lineHeight: 1.5 }}
                />
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label htmlFor="quick-add-status" style={labelStyle}>状態</label>
                  <select
                    id="quick-add-status"
                    value={status}
                    onChange={(event) => setStatus(event.target.value as NonNullable<CreateTodoInput['status']>)}
                    style={selectStyle}
                  >
                    <option value="not_started">未着手</option>
                    <option value="active">進行中</option>
                    <option value="on_hold">保留中</option>
                    <option value="done">完了</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="quick-add-priority" style={labelStyle}>優先度</label>
                  <select id="quick-add-priority" value={priority} onChange={(event) => setPriority(Number(event.target.value))} style={selectStyle}>
                    <option value={1}>最低</option>
                    <option value={2}>低</option>
                    <option value={3}>中</option>
                    <option value={4}>高</option>
                    <option value={5}>最高</option>
                  </select>
                </div>
              </div>
              {!listMode && (
                <div>
                  <label htmlFor="quick-add-recurrence" style={labelStyle}>繰り返し（完了にすると次回分を自動で作ります）</label>
                  <RecurrencePicker
                    id="quick-add-recurrence"
                    todo={{ ...repeat, start_date: startDate, due_date: dueDate, recurrence_skip_weekends: template?.todo.recurrence_skip_weekends, recurrence_skip_holidays: template?.todo.recurrence_skip_holidays }}
                    onChange={setRepeat}
                    onDueChange={setDueDate}
                    selectStyle={selectStyle}
                  />
                </div>
              )}
            </div>
          )}

          {isDateRangeInvalid && (
            <div role="alert" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 'var(--font-caption)', color: 'var(--red-300)' }}>
              <span>期限 {formatShortDate(dueDate)} が、開始日 {formatShortDate(startDate)} より前になっています。</span>
              <button type="button" onClick={() => setStartDate(dueDate)} style={presetButtonStyle(false)}>開始日を期限と同じ日にする</button>
            </div>
          )}
          {!isDateRangeInvalid && dueDate && dueDate < toDateKey(new Date()) && (
            <div role="status" style={{ fontSize: 'var(--font-caption)', color: 'var(--amber-300)' }}>
              期限 {formatShortDate(dueDate)} は過ぎた日付です（このまま追加すると「期限超過」になります）
            </div>
          )}

          </>}
          {/* 「詳しく設定」を開いて小窓が長くなっても、追加・キャンセルは下に見えたままにする */}
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', alignItems: 'center', marginTop: 2, flexWrap: 'wrap', position: 'sticky', bottom: -20, margin: '2px -20px -20px', padding: '10px 20px 16px', background: 'var(--surface-overlay)', borderTop: '1px solid var(--slate-700)', borderRadius: '0 0 12px 12px', zIndex: 1 }}>
            <label style={{ marginRight: 'auto', display: 'flex', alignItems: 'center', gap: 6, color: 'var(--slate-400)', fontSize: 'var(--font-caption)', cursor: 'pointer' }}>
              <input type="checkbox" checked={keepOpen} onChange={(event) => {
                setKeepOpen(event.target.checked)
                try { window.localStorage.setItem('quick-add-keep-open', event.target.checked ? '1' : '0') } catch { /* 覚えられなくてもよい */ }
              }} />
              追加後も続けて入力する
            </label>
            <button
              type="button"
              onClick={() => void requestClose()}
              style={{ ...plainButtonStyle, padding: '8px 14px' }}
            >
              キャンセル
            </button>
            {canTime && (
              <button type="button" disabled={blocked} onClick={submitTimed} title="追加して、すぐに作業時間の計測を始めます（Ctrl+Enter）" aria-keyshortcuts="Control+Enter" style={{ ...mainButtonStyle(canSubmit), padding: '8px 14px' }}>
                追加して計測
              </button>
            )}
            <button
              type="submit"
              data-ripple="" aria-busy={submitting}
              disabled={blocked}
              aria-disabled={!canSubmit || undefined}
              style={{
                ...filledButtonStyle,
                padding: '8px 16px',
                ...(canSubmit ? {} : { background: 'var(--slate-700)', borderColor: 'transparent', color: 'var(--slate-500)', cursor: 'not-allowed' })
              }}
            >
              {submitting ? '追加中...' : titles.length > 1 ? `${titles.length}件を追加` : '追加'}
            </button>
          </div>
          </fieldset>
          {slowNotice}
        </form>}
      </div>
      {organizing && (
        <TemplateOrganizer
          userId={userId}
          templates={templates}
          onChange={(name, next) => {
            setTemplateRevision((count) => count + 1)
            // 選んであるものと、追加できずに残っている分は、名前だけ合わせる。削除しても、選び直すまではそのまま使える
            const follow = (entry: PickedTemplate | null): PickedTemplate | null =>
              entry && next && entry.name === name && isStored(templates, entry) ? { ...entry, name: next, source: { ...entry.source, name: next } } : entry
            setTemplate(follow)
            for (const job of jobs.current) job.settings.template = follow(job.settings.template)
          }}
          onClose={() => {
            setOrganizing(false)
            // すべて削除すると「整理」のボタンも消える
            if (!templates.length && !template) window.setTimeout(() => inputRef.current?.focus(), 0)
          }}
        />
      )}
    </div>
  )
}

function presetButtonStyle(active: boolean): React.CSSProperties {
  return {
    padding: '5px 10px',
    borderRadius: 999,
    border: `1px solid ${active ? 'var(--blue-500)' : 'var(--slate-700)'}`,
    background: active ? 'var(--blue-900)' : 'var(--slate-900)',
    color: active ? 'var(--blue-100)' : 'var(--slate-400)',
    cursor: 'pointer',
    fontSize: 'var(--font-caption)',
    fontWeight: 700,
    whiteSpace: 'nowrap'
  }
}
