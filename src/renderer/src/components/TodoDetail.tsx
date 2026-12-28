import { LineIcon } from './LineIcon'
import { useUnloadGuard } from '../hooks/useUnloadGuard'
import { Responder } from './GanttFocus'
import { withSteps } from '../lib/stepCompletion'
import { StepButton, useSteps } from './WorkSteps'
import { LinkedText, TextLinks } from './LinkedText'
import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { Category, CreateSubTaskInput, DailyPlanItem, ProgressNote, PublicUser, SubTask, Todo, TodoDependency, TodoHistoryEntry, UpdateSubTaskInput, UpdateTodoInput, WorkLog } from '../types'
import { RunningTimerDisplay, TimerDisplay } from './TimerDisplay'
import { useAutosaveText, type AutosaveText } from '../hooks/useAutosaveText'
import { keepTyping, useComposerFocus } from '../hooks/useComposerFocus'
import { DraftGuardContext, useDraftGuard } from '../hooks/useDraftGuard'
import { useEditorFocus } from '../hooks/useEditorFocus'
import { useElapsedSeconds } from '../hooks/useElapsedSeconds'
import { AssigneeChip, AssigneePicker } from './AssigneePicker'
import { diffDaysFromToday, formatShortDate, getDueDateColor, toDateKey } from '../lib/dueDate'
import { announceProgressDraftChanges, subscribeProgressDraftChanges } from '../lib/legacyProgressDrafts'
import { restAfterSent } from '../lib/draftText'
import { isProgressDraftSending, lockProgressDrafts } from '../lib/progressDraftLock'
import { WorkLogEditor } from './WorkLogEditor'
import { timerStopNotice, workLogRange } from '../lib/workLog'
import { SaveTemplateDialog } from './SaveTemplateDialog'
import { mergeText } from '../lib/mergeText'
import { buildEditPatch } from '../lib/editChanges'
import { ProgressSlider } from './ProgressSlider'
import { NoteMenu, ProgressNoteThread } from './ProgressNoteThread'
import { MentionTextarea } from './MentionTextarea'
import { ProgressNoteHelpers, cleanProgressNote } from './ProgressNoteHelpers'
import { TodoChecklist } from './TodoChecklist'
import { DateInput, stopAtUnfinishedDate } from './DateInput'
import { DuePicker } from './DatePresets'
import { HoldReviewDate } from './HoldReview'
import { isListTodo } from '../lib/todoList'
import { autoScrollNearEdge, dropTargetAt, moveIdBy, moveIdTo, scrollParentOf, type DropPosition } from '../lib/reorder'
import { createSubtaskQueue, useSubtaskQueue } from '../hooks/useSubtaskQueue'
import { FailedAdds } from './FailedAdds'
import { collapseOnBlur, goToAddBar, revealAboveAddBar } from '../lib/addBar'
import { copyTextToClipboard } from '../lib/clipboard'
import { taskLinkFor } from '../lib/urlState'
import { dataInk, textOnFill } from '../lib/theme'
import { changeFieldLabel } from '../lib/changeFields'
import { FOCUS_TASK_DETAIL_EVENT, consumeTaskDetailFocus } from '../lib/appEvents'
import { dependencyCandidates } from '../lib/dependencyCandidates'
import { DependencyPicker } from './DependencyPicker'
import { TODO_RECURRENCE_OPTIONS, nextRecurrenceDue, recurrenceDoneMessage, recurrenceKindLabel, recurrenceReopenMessage, todoRecurrenceLabel } from '../lib/recurrence'
import { notifyReopenedRecurrence } from '../lib/recurrenceUndo'
import { confirmAction } from '../lib/confirm'
import { mainButtonStyle, plainButtonStyle } from '../lib/buttonStyles'

interface Props {
  todo: Todo | null
  allTodos: Todo[]
  categories: Category[]
  users?: PublicUser[]
  currentUser?: PublicUser | null
  textScale?: number
  todayPlanItems: DailyPlanItem[]
  runningTodoId: string | null
  /** 計測を始めた時刻（計測中でなければ null） */
  timerStartTime: string | null
  onUpdate: (id: string, data: UpdateTodoInput) => Promise<Todo>
  onStartTimer: (todoId: string) => Promise<void>
  onStopTimer: (note?: string) => Promise<void>
  onAddToTodayPlan: (todoId: string) => Promise<DailyPlanItem>
  onShowToast: (message: string, type?: 'success' | 'error', action?: { label?: string; run?: () => void; key?: string }) => void
  /** この詳細から離れる前に呼ぶ関数を入れる。説明・メモの書きかけを保存し終え、未保存なら破棄を確定するための関数を返す */
  leaveGuardRef?: React.MutableRefObject<(() => Promise<(() => void) | null>) | null>
  /** 「⋯」から片付ける（一覧から外す。あとで戻せる。完全な削除はアーカイブの中から） */
  onArchive?: (id: string) => Promise<void>
  /** アーカイブしたタスクを完全に消す（「⋯」から。確かめてから） */
  onDelete?: (id: string) => Promise<void>
  /** アーカイブから戻す（アーカイブしたタスクの詳細の上に出す） */
  onUnarchive?: (id: string) => Promise<void>
  /** ほかの画面（チーム・報告など）から開いたとき、その画面へ戻るボタン */
  returnTo?: { label: string; onReturn: () => void } | null
  /** タスクを選んでいないときに「タスク一覧を開く」を出す（一覧を閉じているときだけ渡す） */
  onShowTaskList?: () => void
}

interface EditableSubTask {
  id: string
  title: string
  description: string
  assignee_id: string | null
  start_date: string | null
  due_date: string | null
  progress: number
  done: boolean
}

const inputStyle: React.CSSProperties = {
  width: '100%',
  padding: '8px 10px',
  background: 'var(--slate-900)',
  border: '1px solid var(--slate-700)',
  borderRadius: 6,
  color: 'var(--slate-200)',
  fontSize: 'var(--font-control)',
  outline: 'none',
  boxSizing: 'border-box'
}

/** 画面には出さず、読み上げにだけ伝える文の置き場 */
// fixed にする（absolute だと、位置の基準のない所では文書の下へ置かれてページ全体が伸び、上部のタブが押し上げられた）
const visuallyHiddenStyle: React.CSSProperties = {
  position: 'fixed',
  top: 0,
  left: 0,
  width: 1,
  height: 1,
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap'
}

/** サブタスクの行の小さい操作（✎・削除）。押せる範囲は 26px 以上 */
const subTaskIconButtonStyle: React.CSSProperties = {
  background: 'none',
  border: 'none',
  color: 'var(--slate-400)',
  cursor: 'pointer',
  minWidth: 26,
  minHeight: 26,
  padding: '2px 4px',
  borderRadius: 6
}

/** 進捗の欄から、下の方にある入力欄へ移るボタン */
const jumpButtonStyle: React.CSSProperties = {
  padding: '4px 10px',
  borderRadius: 999,
  border: '1px solid var(--indigo-700)',
  background: 'transparent',
  color: 'var(--indigo-300)',
  cursor: 'pointer',
  fontSize: 'var(--font-caption)',
  fontWeight: 700,
  whiteSpace: 'nowrap',
  flexShrink: 0
}

/** サブタスクの名前・担当・日付。文字のまま押せて、その値を直す欄を開く */
const subTaskTextButtonStyle: React.CSSProperties = {
  background: 'none',
  border: 'none',
  padding: 0,
  color: 'inherit',
  font: 'inherit',
  textAlign: 'left',
  cursor: 'pointer'
}

const fieldErrorStyle: React.CSSProperties = {
  marginTop: 4,
  fontSize: 'var(--font-control)',
  color: 'var(--red-300)',
  fontWeight: 600
}

/** 離れる前の保存を待つ時間の上限。これを過ぎたら、保存できていないものとして確かめる */
const LEAVE_SAVE_LIMIT_MS = 5000

/** 詳細の欄がこの幅以上あれば2列にする（左: 説明・メモ・サブタスク・進捗ログ、右: 状態などの欄・計測・進捗・依存関係・記録） */
const TWO_COLUMN_MIN_WIDTH = 880
/** 上のボタンがすべて1段に並ぶ幅（100% の文字のとき） */
const NARROW_HEADER_WIDTH = 600

// 欄の見出し（h3。読み上げで欄ごとに飛べるように見出しにし、見た目は小さい灰色の文字のまま）
const sectionTitleStyle: React.CSSProperties = {
  margin: 0,
  fontWeight: 400,
  fontSize: 'var(--font-control)',
  color: 'var(--slate-400)',
  marginBottom: 8,
  textTransform: 'uppercase',
  letterSpacing: '0.05em'
}

// 欄の見出し。何を書く欄かを短く添え、詳しい説明は ⓘ（マウスを乗せる・キーボードで選ぶ）で出す。
// 以前は欄の上に毎回長い説明文を出していたが、慣れた人には縦の場所を取るだけだった
function SectionHeading({ title, summary, detail, action }: { action?: React.ReactNode; title: React.ReactNode; summary?: string; detail?: string }): React.JSX.Element {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
      <h3 style={{ ...sectionTitleStyle, marginBottom: 0 }}>{title}</h3>
      {summary && <span style={{ fontSize: 'var(--font-control)', color: 'var(--slate-400)' }}>{summary}</span>}
      {detail && <InfoTip text={detail} />}
      {action && <div style={{ marginLeft: 'auto' }}>{action}</div>}
    </div>
  )
}

// ⓘ にマウスを乗せたとき・キーボードで選んだときに出す吹き出し（title のヒントはマウスでしか出ないため）
function InfoTip({ text }: { text: string }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const tipId = useId()
  return (
    <span style={{ position: 'relative', display: 'inline-flex' }}>
      <span
        tabIndex={0}
        aria-label="説明"
        aria-describedby={tipId}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={() => setOpen(false)}
        onKeyDown={(event) => { if (event.key === 'Escape') setOpen(false) }}
        style={{ fontSize: 'var(--font-control)', color: open ? 'var(--slate-200)' : 'var(--slate-400)', cursor: 'help', lineHeight: 1 }}
      >
        ⓘ
      </span>
      <span
        id={tipId}
        role="tooltip"
        hidden={!open}
        style={{ position: 'absolute', top: 'calc(100% + 6px)', left: -8, zIndex: 20, width: 280, padding: '8px 10px', borderRadius: 8, border: '1px solid var(--slate-700)', background: 'var(--slate-900)', color: 'var(--slate-200)', fontSize: 'var(--font-control)', lineHeight: 1.6, boxShadow: '0 10px 24px color-mix(in srgb, var(--slate-950) 50%, transparent)', textTransform: 'none', letterSpacing: 0 }}
      >
        {text}
      </span>
    </span>
  )
}

const labelStyle: React.CSSProperties = {
  display: 'block',
  fontSize: 'var(--font-control)',
  color: 'var(--text-subtle)',
  marginBottom: 4
}

export function TodoDetail({
  todo,
  allTodos,
  categories,
  users = [],
  currentUser = null,
  textScale = 1,
  todayPlanItems,
  runningTodoId,
  timerStartTime,
  onUpdate,
  onStartTimer,
  onStopTimer,
  onAddToTodayPlan,
  onShowToast,
  leaveGuardRef,
  onArchive,
  onDelete,
  onUnarchive,
  returnTo = null,
  onShowTaskList
}: Props): React.JSX.Element {
  const [logs, setLogs] = useState<WorkLog[]>([])
  const [editingLog, setEditingLog] = useState<WorkLog | null>(null)
  const [subTasks, setSubTasks] = useState<SubTask[]>([])
  const [dependencies, setDependencies] = useState<TodoDependency[]>([])
  const [progressNotes, setProgressNotes] = useState<ProgressNote[]>([])
  const [noteDraft, setNoteDraft] = useState('')
  const [noteSaving, setNoteSaving] = useState(false)
  const noteComposer = useComposerFocus()
  const [editing, setEditing] = useState(false)
  const duplicatingRef = useRef(false)
  const [templateOpen, setTemplateOpen] = useState(false)
  // 説明の自動保存が終わったときに、全体の編集を始めていたかを見る（保存の途中で「編集」を押すことがある）
  const editingRef = useRef(false)
  editingRef.current = editing
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  const [saveError, setSaveError] = useState('')
  // 保存できない入力は、知らせだけでなく欄の下にも出し、その欄へフォーカスを移す
  const [fieldError, setFieldError] = useState<{ field: 'title' | 'dates'; message: string } | null>(null)
  const [subTaskAnnouncement, setSubTaskAnnouncement] = useState('')
  const editStartDateInputRef = useRef<HTMLInputElement>(null)
  useEffect(() => { if (!editing) setFieldError(null) }, [editing])
  const editBaseRef = useRef<UpdateTodoInput>({})
  const subTaskBasesRef = useRef(new Map<string, EditableSubTask>())
  const [editData, setEditData] = useState<UpdateTodoInput>({})
  const [editableSubTasks, setEditableSubTasks] = useState<EditableSubTask[]>([])
  const [subTaskReorderPending, setSubTaskReorderPending] = useState(false)
  // サブタスクをドラッグで並べ替えている間の、動かしている項目と落とす位置
  const [draggingSubTaskId, setDraggingSubTaskId] = useState<string | null>(null)
  const [subTaskDropTarget, setSubTaskDropTarget] = useState<{ id: string; position: DropPosition } | null>(null)
  const subTaskListRef = useRef<HTMLDivElement>(null)
  // サブタスクを追加する欄と、その名前の欄（ToDoリストでは、項目を追加する名前の欄）
  const subTaskBarRef = useRef<HTMLFormElement>(null)
  const subTaskInputRef = useRef<HTMLTextAreaElement>(null)
  /** 追加の欄に担当や期限も出しているか。ふだんは名前の1行だけにして、書き始めたら開く */
  const [subTaskBarOpen, setSubTaskBarOpen] = useState(false)
  const [addedSubTaskId, setAddedSubTaskId] = useState<string | null>(null)
  const [subscribed, setSubscribed] = useState(false)
  const [subscriptionPending, setSubscriptionPending] = useState(false)
  const subscriptionPendingRef = useRef(false)
  // 中の入力欄（返信・サブタスク・日程など）のうち、書きかけがあるもの
  const openDraftsRef = useRef(new Set<string>())
  const reportDraft = useCallback((id: string, dirty: boolean): void => {
    if (dirty) openDraftsRef.current.add(id)
    else openDraftsRef.current.delete(id)
  }, [])
  const [sectionLoadError, setSectionLoadError] = useState<string | null>(null)
  // 説明・メモは自動で保存する（入力が止まって1.5秒後・欄から離れたとき・Ctrl+Enter・この詳細から離れる前）
  const [editConflict, setEditConflict] = useState<string | null>(null)
  const readConflict = async (field: 'description' | 'memo', base: string): Promise<string | undefined> => {
    // 通知より先に保存の失敗が届くことがある。実際に保存されている文を選択肢にする。
    const rows = await window.api.todoGetAll().catch(() => [])
    const latest = rows.find((row) => row.id === todoId)
    return latest && (latest[field] ?? '') !== base ? latest[field] ?? '' : undefined
  }
  const saveText = async (field: 'description' | 'memo', draft: string, base: string): Promise<string | void> => {
    try {
      await onUpdate(todoId!, { [field]: draft, expected_values: { [field]: base } })
    } catch (error) {
      const remote = await readConflict(field, base)
      if (remote !== undefined) return remote
      onShowToast(error instanceof Error ? error.message : `${field === 'memo' ? 'メモ' : '説明'}を保存できませんでした`, 'error')
      throw error
    }
  }
  const description = useAutosaveText(Boolean(todo) && !editing, async (draft, base) => {
    const remote = await saveText('description', draft, base)
    if (typeof remote === 'string' && remote !== draft) return remote
    if (editingRef.current) {
      // 保存の途中で全体の編集を始めていたら、編集中の内容は上書きしない。
      // 変更前の値（基準）だけを保存した値に合わせ、あとで全体を保存したときにぶつからないようにする
      if (editBaseRef.current.description === base) editBaseRef.current = { ...editBaseRef.current, description: draft }
    } else {
      setEditData((previous) => ({ ...previous, description: draft }))
    }
    return undefined
  })
  const memo = useAutosaveText(Boolean(todo) && !editing, (draft, base) => saveText('memo', draft, base))
  const { load: loadDescription, sync: syncDescription } = description
  const { load: loadMemo, sync: syncMemo } = memo
  // 詳細の欄の幅。広いときは2列にする
  const [detailBodyWidth, setDetailBodyWidth] = useState(0)
  const bodyObserverRef = useRef<ResizeObserver | null>(null)
  const detailBodyRef = useCallback((node: HTMLDivElement | null) => {
    bodyObserverRef.current?.disconnect()
    bodyObserverRef.current = null
    if (!node) return
    setDetailBodyWidth(node.clientWidth)
    const observer = new ResizeObserver((entries) => setDetailBodyWidth(entries[0]?.contentRect.width ?? 0))
    observer.observe(node)
    bodyObserverRef.current = observer
  }, [])
  const [stopNote, setStopNote] = useState('')
  const [timerStopping, setTimerStopping] = useState(false)
  const timerStoppingRef = useRef(false)
  const [newSubTask, setNewSubTask] = useState<CreateSubTaskInput>({
    title: '',
    description: '',
    // 担当の初期値は親タスクの主担当（報告タブのサブタスク追加と同じ）
    assignee_id: todo?.assignee_id ?? null,
    start_date: toDateKey(new Date()),
    due_date: null,
    progress: 0
  })
  const [showSubTaskDetails, setShowSubTaskDetails] = useState(false)
  const [addingDependency, setAddingDependency] = useState(false)
  const dependencyPending = useRef(false)
  const [linking, setLinking] = useState(false)
  const [dependencyDraft, setDependencyDraft] = useState<{
    mode: 'predecessor' | 'successor'
    relatedTodoId: string
    lagDays: string
  }>({
    mode: 'predecessor',
    relatedTodoId: '',
    lagDays: '0'
  })
  const initializedTodoIdRef = useRef<string | undefined>(undefined)

  const todoId = todo?.id
  const stepStore = useSteps(todoId)
  // 「編集」を開いたらタスク名の欄へ、保存・やめたら「編集」ボタンへフォーカスを移す（キーボードで迷子にならないように）
  const editTitleInputRef = useRef<HTMLInputElement>(null)
  const editButtonRef = useRef<HTMLButtonElement>(null)
  const wasEditingRef = useRef(false)
  useEffect(() => {
    if (editing) editTitleInputRef.current?.focus()
    else if (wasEditingRef.current) editButtonRef.current?.focus()
    wasEditingRef.current = editing
  }, [editing])
  // 進捗バーの横の「進捗ログを書く」から、下の方にある入力欄へ移る
  const progressLogInputId = useId()
  const focusProgressLogInput = (): void => {
    const input = document.getElementById(progressLogInputId)
    if (!input) return
    input.scrollIntoView({ block: 'center', behavior: 'smooth' })
    input.focus({ preventScroll: true })
  }
  // Ctrl+K でタスクを開いたときは題名へ（続けて Tab で詳細の中を進める）、「進捗ログを書く」では入力欄へフォーカスを移す
  const titleHeadingRef = useRef<HTMLHeadingElement>(null)
  const takeFocusRef = useRef<() => void>(() => undefined)
  takeFocusRef.current = () => {
    if (!titleHeadingRef.current) return
    const target = consumeTaskDetailFocus()
    if (target === 'progressLog') focusProgressLogInput()
    else if (target === 'add') goToAddBar(subTaskInputRef.current)
    else if (target === 'title') titleHeadingRef.current.focus()
  }
  useEffect(() => {
    const handle = (): void => takeFocusRef.current()
    window.addEventListener(FOCUS_TASK_DETAIL_EVENT, handle)
    return () => window.removeEventListener(FOCUS_TASK_DETAIL_EVENT, handle)
  }, [])
  // 合図を受けたときにまだ描かれていなかった（開いたばかりのタスク）ときは、題名が出たときに移す
  const headingShown = Boolean(todo)
  useEffect(() => { if (headingShown) takeFocusRef.current() }, [headingShown])
  const liveTodoIdRef = useRef(todoId)
  liveTodoIdRef.current = todoId
  const mountedRef = useRef(true)
  const sectionRequestsRef = useRef<Record<string, number>>({})
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      for (const section of Object.keys(sectionRequestsRef.current)) sectionRequestsRef.current[section]++
    }
  }, [])
  const progressDraftKey = currentUser?.id ? `progress-note-draft:${currentUser.id}:${todoId}` : `progress-note-draft:${todoId}`

  // 隣の「まとめて報告」が、この下書きを送っているところ
  const [noteSentElsewhere, setNoteSentElsewhere] = useState(false)
  const notePostingRef = useRef(false)
  useEffect(() => {
    const read = (): void => {
      setNoteDraft(todoId ? window.localStorage.getItem(progressDraftKey) ?? '' : '')
      setNoteSentElsewhere(isProgressDraftSending(progressDraftKey) && !notePostingRef.current)
    }
    read()
    return subscribeProgressDraftChanges(progressDraftKey, read)
  }, [progressDraftKey, todoId])
  // 書きかけは端末に残す。同じ下書きを使う「まとめて報告」が隣に見えていることがあるので、変わったことも知らせる
  const changeNoteDraft = (value: string): void => {
    setNoteDraft(value)
    if (!todoId) return
    if (value) window.localStorage.setItem(progressDraftKey, value)
    else window.localStorage.removeItem(progressDraftKey)
    announceProgressDraftChanges([progressDraftKey])
  }

  const createEditData = useCallback((source: Todo): UpdateTodoInput => ({
    title: source.title,
    description: source.description,
    category_id: source.category_id,
    status: source.status,
    priority: source.priority,
    progress: source.progress,
    start_date: source.start_date ?? undefined,
    due_date: source.due_date ?? undefined,
    recurrence: source.recurrence ?? undefined,
    recurrence_copy_subtasks: source.recurrence_copy_subtasks ?? 0,
    recurrence_skip_weekends: source.recurrence_skip_weekends ?? 0,
    recurrence_skip_holidays: source.recurrence_skip_holidays ?? 0,
    list_mode: source.list_mode ?? 0,
    is_personal: source.is_personal ?? 0,
    assignee_id: source.assignee_id,
    co_assignee_ids: (source.co_assignees ?? []).map((coAssignee) => coAssignee.user_id)
  }), [])

  const createEditableSubTasks = useCallback((items: SubTask[]): EditableSubTask[] => (
    items.map((item) => ({
      id: item.id,
      title: item.title,
      description: item.description ?? '',
      assignee_id: item.assignee_id ?? null,
      start_date: item.start_date ?? null,
      due_date: item.due_date ?? null,
      progress: Boolean(item.done) ? 100 : clampProgress(item.progress ?? 0),
      done: Boolean(item.done)
    }))
  ), [])

  const startEdited = useRef(false)
  const [addQueue] = useState(createSubtaskQueue)
  const { enqueue, pending, failures, dismissFailure } = useSubtaskQueue(todoId ?? '', (created) => {
    setSubTasks((previous) => previous.some((item) => item.id === created.id) ? previous : [...previous, created])
    setAddedSubTaskId(created.id)
    if (editingRef.current) {
      const base = createEditableSubTasks([created])[0]
      subTaskBasesRef.current.set(created.id, base)
      setEditableSubTasks((previous) => previous.some((item) => item.id === created.id) ? previous : [...previous, base])
    }
    setSubTaskAnnouncement(`サブタスク「${created.title}」を追加しました`)
    if (created.parent_due_date_extended_to) onShowToast(`サブタスクに合わせて親タスクの期限を${created.parent_due_date_extended_to}まで延長しました`)
  }, onShowToast, addQueue)

  const editFormChanged = (): boolean => Object.keys(buildEditPatch(editBaseRef.current, editData)).length > 0
    || editableSubTasks.some((draft) => {
      const base = subTaskBasesRef.current.get(draft.id)
      return base ? Object.keys(buildEditPatch(base, draft)).length > 0 : false
    })
  const hasUnsavedEdits = (): boolean => Boolean(todo) && ((editing && editFormChanged()) || openDraftsRef.current.size > 0
    || addQueue.snapshot().failures.length > 0 || description.hasUnsaved() || memo.hasUnsaved() || Boolean(newSubTask.title || newSubTask.description)
    // 停止メモは、計測中だけ欄が出る
    || (runningTodoId === todoId && Boolean(stopNote.trim())))
  useUnloadGuard(() => hasUnsavedEdits() || addQueue.snapshot().pending || Boolean(noteDraft.trim()))
  const hasUnsavedEditsRef = useRef(hasUnsavedEdits)
  hasUnsavedEditsRef.current = hasUnsavedEdits
  const { settle: settleDescription, discard: discardDescription } = description
  const { settle: settleMemo, discard: discardMemo } = memo
  useEffect(() => {
    if (!leaveGuardRef) return undefined
    const guard = async (): Promise<(() => void) | null> => {
      // 全体の編集中は自動保存を止めている。編集をまとめて捨てるかを聞くので、先に保存しない
      if (!editingRef.current) {
        await Promise.race([
          Promise.all([settleDescription(), settleMemo()]),
          new Promise((resolve) => { window.setTimeout(resolve, LEAVE_SAVE_LIMIT_MS) })
        ])
      }
      // 送信済みの追加が残っているだけなら、完了を待つ。失敗した分は破棄を確認する。
      await addQueue.waitForAdds()
      if (!hasUnsavedEditsRef.current()) return null
      return () => { discardDescription(); discardMemo() }
    }
    leaveGuardRef.current = guard
    return () => { if (leaveGuardRef.current === guard) leaveGuardRef.current = null }
  }, [addQueue, leaveGuardRef, settleDescription, settleMemo, discardDescription, discardMemo])

  const loadSection = useCallback(async <T,>(section: string, id: string, get: () => Promise<T>, apply: (value: T) => void, failure: string): Promise<void> => {
    const request = (sectionRequestsRef.current[section] ?? 0) + 1
    sectionRequestsRef.current[section] = request
    const current = (): boolean => mountedRef.current && liveTodoIdRef.current === id && sectionRequestsRef.current[section] === request
    try {
      const value = await get()
      if (current()) apply(value)
    } catch (error) {
      if (current()) { console.error(failure, error); setSectionLoadError(failure) }
    }
  }, [])
  const loadSubTasks = useCallback((id: string) => loadSection('subtasks', id, () => window.api.subtaskGetByTodo(id), (rows) => setSubTasks(rows.filter((row) => row.todo_id === id)), 'サブタスクを読み込めませんでした'), [loadSection])
  const loadDependencies = useCallback((id: string) => loadSection('dependencies', id, () => window.api.todoDependencyGetAll(), (rows) => setDependencies(rows.filter((row) => row.predecessor_todo_id === id || row.successor_todo_id === id)), '依存関係を読み込めませんでした'), [loadSection])
  const loadProgressNotes = useCallback((id: string) => loadSection('progress', id, () => window.api.progressNoteGetByTodo(id), (rows) => setProgressNotes(rows.filter((row) => row.todo_id === id)), '進捗ログを読み込めませんでした'), [loadSection])
  const loadWorkLogs = useCallback((id: string) => loadSection('logs', id, () => window.api.worklogGetByTodo(id), (rows) => setLogs(rows.filter((row) => row.todo_id === id)), '作業ログを読み込めませんでした'), [loadSection])

  useEffect(() => {
    if (!todoId) {
      setLogs([])
      setSubTasks([])
      setDependencies([])
      setProgressNotes([])
      setNoteDraft('')
      loadDescription('')
      loadMemo('')
      return
    }

    setEditingLog(null)
    void loadWorkLogs(todoId)
    setSectionLoadError(null)
    void loadSubTasks(todoId)
    void loadDependencies(todoId)
    void loadProgressNotes(todoId)
  }, [loadDependencies, loadDescription, loadMemo, loadProgressNotes, loadSubTasks, loadWorkLogs, todoId])

  useEffect(() => {
    if (!todoId || !todo) {
      initializedTodoIdRef.current = undefined
      setEditing(false)
      setEditData({})
      loadDescription('')
      loadMemo('')
      return
    }

    const selectedTodoChanged = initializedTodoIdRef.current !== todoId
    initializedTodoIdRef.current = todoId

    if (selectedTodoChanged) {
      setAddingDependency(false)
      setDependencyDraft({ mode: 'predecessor', relatedTodoId: '', lagDays: '0' })
      setEditing(false)
      setSaveError('')
      setEditData(createEditData(todo))
      loadDescription(todo.description ?? '')
      loadMemo(todo.memo ?? '')
      setNoteDraft(window.localStorage.getItem(progressDraftKey) ?? '')
      return
    }

    // 「編集」を押した直後（描き直す前）に届いた読み直しで、編集中の内容を戻さない
    if (!editingRef.current) setEditData(createEditData(todo))
  }, [createEditData, editing, loadDescription, loadMemo, progressDraftKey, todo, todoId])

  // 読み直した説明・メモを欄に入れる。書きかけが無くなったとき（元の文に戻したときなど）にも、もう一度確かめる
  const savedDescription = todo?.description ?? ''
  const savedMemo = todo?.memo ?? ''
  useEffect(() => { if (!editingRef.current && description.theirs === null) syncDescription(savedDescription) }, [description.base, description.draft, description.theirs, editing, savedDescription, syncDescription])
  useEffect(() => { if (!editingRef.current && memo.theirs === null) syncMemo(savedMemo) }, [editing, memo.base, memo.draft, memo.theirs, savedMemo, syncMemo])

  useEffect(() => {
    if (!editing) setEditableSubTasks(createEditableSubTasks(subTasks))
  }, [createEditableSubTasks, editing, subTasks])

  useEffect(() => {
    if (!todoId) return

    const unsubscribe = window.api.onDataChanged((scope) => {
      if (scope === 'subtask') void loadSubTasks(todoId)
      if (scope === 'progress') void loadProgressNotes(todoId)
      if (scope === 'todo') {
        void loadWorkLogs(todoId)
        void loadDependencies(todoId)
      }
    })

    return () => unsubscribe()
  }, [loadDependencies, loadProgressNotes, loadSubTasks, loadWorkLogs, todoId])

  useEffect(() => {
    if (!todoId || !currentUser) { setSubscribed(false); return }
    void loadSection('subscription', todoId, () => window.api.todoSubscriptionGet(todoId), (result) => setSubscribed(result.subscribed), '更新通知の設定を読み込めませんでした')
    return () => { sectionRequestsRef.current.subscription = (sectionRequestsRef.current.subscription ?? 0) + 1 }
  }, [currentUser, loadSection, todoId])

  const toggleSubscription = async (): Promise<void> => {
    if (!todoId || subscriptionPendingRef.current) return
    subscriptionPendingRef.current = true
    setSubscriptionPending(true)
    // A GET started before the local toggle must not replace its newer result.
    sectionRequestsRef.current.subscription = (sectionRequestsRef.current.subscription ?? 0) + 1
    try {
      const result = await window.api.todoSubscriptionSet(todoId, !subscribed)
      if (mountedRef.current && liveTodoIdRef.current === todoId) {
        setSubscribed(result.subscribed)
        onShowToast(result.subscribed ? 'このタスクの更新通知を受け取ります' : '更新通知をオフにしました')
      }
    } catch (error) {
      if (mountedRef.current) onShowToast(error instanceof Error ? error.message : '更新通知を変更できませんでした', 'error')
    } finally {
      subscriptionPendingRef.current = false
      if (mountedRef.current) setSubscriptionPending(false)
    }
  }

  // 進捗バーは報告タブと同じスライダー（ドラッグ・←→キー）。離したときに1回だけ保存する
  // 進捗の保存は順番に送る。続けて操作したとき、前の保存が画面に反映される前の値を「変更前」として送ると、
  // 自分の変更をほかの人の変更と取り違えて弾かれるため、直前に保存した値を「変更前」に使う
  const progressSaveChainRef = useRef<Promise<void>>(Promise.resolve())
  // 同じ表示値から連続操作したときだけ直前の保存を引き継ぐ。保存完了より先に再読込が届く場合もある。
  const progressSource = useMemo(() => ({
    todoId: todo?.id, progress: todo?.progress ?? 0, status: todo?.status ?? 'not_started'
  }), [todo?.id, todo?.progress, todo?.status])
  const lastSavedProgressRef = useRef<{ source: typeof progressSource; progress: number; status: Todo['status'] } | null>(null)
  // サブタスクをチェックする前の進捗（チェックを外したときに戻す）
  const progressBeforeDoneRef = useRef(new Map<string, number>())
  // 続けて進捗を変えたときは、知らせを1枚にまとめ、「元に戻す」で最初の値まで戻す
  const progressUndoBaseRef = useRef<{ todoId: string; progress: number; status: Todo['status']; at: number; after: number; afterStatus: Todo['status'] } | null>(null)
  const handleProgressCommit = (progress: number): Promise<void> => {
    const run = progressSaveChainRef.current.then(() => commitProgress(progress))
    progressSaveChainRef.current = run.catch(() => undefined)
    return run
  }
  const commitProgress = async (progress: number): Promise<void> => {
    if (!todoId) return
    const saved = lastSavedProgressRef.current
    const previous = saved?.source === progressSource ? saved : progressSource
    if (progress === previous.progress) return
    try {
      const updated = await onUpdate(todoId, { progress, expected_values: { progress: previous.progress } })
      const afterStatus = progress >= 100 && previous.status !== 'on_hold' ? 'done' : previous.status === 'not_started' && progress > 0 ? 'active' : previous.status
      lastSavedProgressRef.current = { source: progressSource, progress, status: afterStatus }
      // バーを押し間違えたときにすぐ戻せるようにする（状態が自動で変わった分も戻す）。
      // 12秒以内に続けて変えたときは、最初に変える前の値へ戻す
      const recentBase = progressUndoBaseRef.current
      const base = recentBase && recentBase.todoId === todoId && recentBase.after === previous.progress && recentBase.afterStatus === previous.status && Date.now() - recentBase.at < 12000
        ? recentBase
        : { todoId, progress: previous.progress, status: previous.status, at: 0 }
      progressUndoBaseRef.current = { ...base, after: progress, afterStatus, at: Date.now() }
      const undo = {
        label: '元に戻す',
        key: `progress:${todoId}`,
        run: () => {
          progressUndoBaseRef.current = null
          void onUpdate(todoId, { progress: base.progress, status: base.status, expected_values: { progress, status: afterStatus } }).then(
            () => {
              lastSavedProgressRef.current = null
              if (todo && afterStatus === 'done' && base.status !== 'done' && recurrenceKindLabel(todo.recurrence)) {
                void notifyReopenedRecurrence(todo, updated.recurrence_created_id, onShowToast, () => undefined)
              } else {
                onShowToast(`進捗を${base.progress}%に戻しました`)
              }
            },
            (error: unknown) => onShowToast(error instanceof Error ? error.message : '元に戻せませんでした', 'error')
          )
        }
      }
      onShowToast(updated.status === 'done' && previous.status !== 'done'
        ? `「${updated.title}」を完了にしました` + timerStopNotice(updated)
        : `進捗を${progress}%にしました${base.progress !== previous.progress ? `（${base.progress}%から）` : ''}`, 'success', undo)
    } catch (error) {
      lastSavedProgressRef.current = null
      onShowToast(error instanceof Error ? error.message : '進捗を更新できませんでした', 'error')
    }
  }

  // 完了・完了の取り消し（タスク一覧の丸と同じ動き）
  const toggleDone = async (): Promise<void> => {
    if (!todo) return
    const nextStatus: Todo['status'] = todo.status === 'done'
      ? (todo.progress > 0 ? 'active' : 'not_started')
      : 'done'
    const previousStatus = todo.status
    const todoId = todo.id
    let saved: Todo
    const source = todo
    // 一覧で完了にしたときと同じく、知らせから元に戻せるようにする。繰り返しの完了を戻したときは、作られた次回分も片付けられるようにする
    const undo = {
      label: '元に戻す',
      // 完了と取り消しを続けたとき、前の知らせ（古い「元に戻す」）を置き換える
      key: `status:${todoId}`,
      run: () => {
        void onUpdate(todoId, { status: previousStatus }).then(
          () => nextStatus === 'done' && recurrenceKindLabel(source.recurrence)
            ? void notifyReopenedRecurrence(source, saved.recurrence_created_id, onShowToast, () => undefined)
            : onShowToast('元に戻しました'),
          (error: unknown) => onShowToast(error instanceof Error ? error.message : '元に戻せませんでした', 'error')
        )
      }
    }
    try {
      saved = await onUpdate(todo.id, { status: nextStatus })
      if (nextStatus === 'done') {
        const recurrenceMessage = recurrenceDoneMessage(saved)
        // サブタスクが残ったまま完了にしたときは件数を書き添える（一覧で完了にしたときと同じ）
        const openSubTaskCount = todo.list_mode ? 0 : subTasks.filter((subTask) => subTask.progress < 100).length
        const doneMessage = `「${saved.title}」を完了にしました` + (openSubTaskCount > 0 ? `（未完了のサブタスクが${openSubTaskCount}件あります）` : '')
        onShowToast(doneMessage + timerStopNotice(saved) + (recurrenceMessage ? `。${recurrenceMessage}` : ''), 'success', undo)
      } else {
        const reopenMessage = recurrenceReopenMessage(todo)
        onShowToast(reopenMessage ? `完了を取り消しました。${reopenMessage}` : '完了を取り消しました', 'success', undo)
      }
    } catch (error) {
      onShowToast(error instanceof Error ? error.message : '状態を変更できませんでした', 'error')
    }
  }

  // 元に戻すたびに新しいIDになる。連続して押しても作成と並べ替えを1件ずつ行う。
  const restoreChain = useRef(Promise.resolve())
  const restoredPositions = useRef(new Map<string, number>())
  const handleDeleteSubTask = async (subTaskId: string): Promise<void> => {
    const target = subTasks.find((item) => item.id === subTaskId)
    const hasSteps = stepStore.byTodo.get(todoId ?? '')?.some(item=>item.subtask_id===subTaskId)
    if (!(await confirmAction(`${todo?.list_mode ? '項目' : 'サブタスク'}「${target?.title ?? ''}」を削除しますか？` + (hasSteps?'\nチェック項目は親の直下に残ります。元に戻す場合も項目は手動で移動してください。':''), { confirmLabel: '削除する', danger: true }))) return
    if (!target || !todoId) return
    const following = new Set(subTasks.slice(subTasks.indexOf(target) + 1).map((item) => item.id))
    try {
      await window.api.subtaskDelete(subTaskId)
    } catch (error) {
      // 失敗したら、消えていない理由を知らせる（以前は何も出ず、消えないことだけが残った）
      onShowToast(`サブタスク「${target.title}」を削除できませんでした: ${error instanceof Error ? error.message : '通信に失敗しました'}`, 'error')
      return
    }
    setSubTasks((previous) => previous.filter((item) => item.id !== subTaskId))
    setEditableSubTasks((previous) => previous.filter((item) => item.id !== subTaskId))
    onShowToast(`サブタスク「${target.title}」を削除しました`, 'success', {
      label: '元に戻す',
      run: () => {
        restoreChain.current = restoreChain.current.then(async () => {
          const created = await window.api.subtaskCreate(todoId, {
            title: target.title,
            description: target.description,
            assignee_id: target.assignee_id,
            start_date: target.start_date,
            due_date: target.due_date,
            progress: target.progress,
            recurrence: target.recurrence,
            recurrence_workdays: target.recurrence_workdays,
            recurrence_day: target.recurrence_day
          })
          restoredPositions.current.set(created.id, target.sort_order)
          try {
            if (target.done && !created.done) await window.api.subtaskUpdate(created.id, { done: true })
            const current = (await window.api.subtaskGetByTodo(todoId)).filter((item) => item.id !== created.id)
            const ids = current.map((item) => item.id)
            const next = ids.findIndex((id) => following.has(id) || (restoredPositions.current.get(id) ?? -1) > target.sort_order)
            ids.splice(next < 0 ? ids.length : next, 0, created.id)
            await window.api.subtaskReorder(todoId, ids)
            onShowToast('サブタスクを元の位置へ戻しました')
          } catch (error) {
            onShowToast(`サブタスクは戻りましたが、状態か並び順を復元できませんでした。${error instanceof Error ? error.message : ''}`, 'error')
          }
          await loadSubTasks(todoId)
        }).catch((error: unknown) => onShowToast(`サブタスクを元に戻せませんでした: ${error instanceof Error ? error.message : '通信に失敗しました'}`, 'error'))
      }
    })
  }

  // サブタスクの並びを変えて保存する。すぐ画面に反映し、失敗したら元の並びに戻す
  const applySubTaskOrder = async (orderedIds: string[]): Promise<void> => {
    if (!todo || subTaskReorderPending) return

    const previousSubTasks = subTasks
    const previousEditableSubTasks = editableSubTasks
    const subTaskById = new Map(subTasks.map((item) => [item.id, item]))
    const editableById = new Map(editableSubTasks.map((item) => [item.id, item]))

    setSubTasks(orderedIds.map((id) => subTaskById.get(id)).filter((item): item is SubTask => Boolean(item)))
    setEditableSubTasks(orderedIds.map((id) => editableById.get(id)).filter((item): item is EditableSubTask => Boolean(item)))
    setSubTaskReorderPending(true)
    try {
      await window.api.subtaskReorder(todo.id, orderedIds)
    } catch (error) {
      setSubTasks(previousSubTasks)
      setEditableSubTasks(previousEditableSubTasks)
      onShowToast(error instanceof Error ? error.message : 'サブタスクを並べ替えできませんでした', 'error')
    } finally {
      setSubTaskReorderPending(false)
    }
  }

  // つかみにフォーカスして Alt+↑↓ で1つずつ動かす
  const handleMoveSubTask = (subTaskId: string, direction: -1 | 1): void => {
    const next = moveIdBy(subTasks.map((item) => item.id), subTaskId, direction)
    if (next) void applySubTaskOrder(next)
  }

  // ポインターの位置から、落とす行と前後を決める（行のすき間や最後の行より下でも置ける）
  const subTaskDropAt = (clientY: number): { orderedIds: string[]; target: { id: string; position: DropPosition } } | null => {
    if (!draggingSubTaskId) return null
    const rows = Array.from(subTaskListRef.current?.querySelectorAll<HTMLElement>('[data-subtask-row]') ?? []).map((row) => {
      const rect = row.getBoundingClientRect()
      return { id: row.dataset.subtaskRow ?? '', top: rect.top, height: rect.height }
    })
    const target = dropTargetAt(clientY, rows)
    const orderedIds = target ? moveIdTo(subTasks.map((item) => item.id), draggingSubTaskId, target.id, target.position) : null
    return target && orderedIds ? { orderedIds, target } : null
  }

  const handleSubTaskListDragOver = (event: React.DragEvent<HTMLDivElement>): void => {
    if (!draggingSubTaskId) return
    event.preventDefault()
    const drop = subTaskDropAt(event.clientY)
    event.dataTransfer.dropEffect = drop ? 'move' : 'none'
    setSubTaskDropTarget((previous) => {
      if (!drop) return null
      return previous?.id === drop.target.id && previous.position === drop.target.position ? previous : drop.target
    })
  }

  const handleSubTaskListDrop = (event: React.DragEvent<HTMLDivElement>): void => {
    if (!draggingSubTaskId) return
    event.preventDefault()
    const drop = subTaskDropAt(event.clientY)
    setDraggingSubTaskId(null)
    setSubTaskDropTarget(null)
    if (drop) void applySubTaskOrder(drop.orderedIds)
  }

  // ドラッグ中は、詳細の上下の端に近づけるとスクロールする
  useEffect(() => {
    if (!draggingSubTaskId) return
    const container = scrollParentOf(subTaskListRef.current)
    if (!container) return
    const handleDragOver = (event: DragEvent): void => autoScrollNearEdge(container, event.clientY)
    window.addEventListener('dragover', handleDragOver)
    return () => window.removeEventListener('dragover', handleDragOver)
  }, [draggingSubTaskId])

  const renderSubTaskRow = (subTask: { id: string; title: string }, content: React.ReactNode): React.JSX.Element => (
    <div
      key={subTask.id}
      data-subtask-row={subTask.id}
      style={{ position: 'relative', display: 'flex', alignItems: 'stretch', gap: 6, opacity: draggingSubTaskId === subTask.id ? 0.45 : 1 }}
    >
      {subTaskDropTarget?.id === subTask.id && <div aria-hidden="true" style={subTaskDropLineStyle(subTaskDropTarget.position)} />}
      <SubTaskDragHandle
        title={subTask.title}
        disabled={subTaskReorderPending || saving}
        onDragStart={(event) => {
          const row = event.currentTarget.closest('[data-subtask-row]')
          if (row) event.dataTransfer.setDragImage(row, 16, 20)
          event.dataTransfer.effectAllowed = 'move'
          event.dataTransfer.setData('text/plain', subTask.id)
          setDraggingSubTaskId(subTask.id)
        }}
        onDragEnd={() => {
          setDraggingSubTaskId(null)
          setSubTaskDropTarget(null)
        }}
        onMove={(direction) => handleMoveSubTask(subTask.id, direction)}
      />
      <div style={{ flex: 1, minWidth: 0 }}>{content}</div>
    </div>
  )

  const handleSave = async (): Promise<void> => {
    if (!todo || savingRef.current) return
    if ([editStartDateInputRef.current?.closest('fieldset'), subTaskListRef.current].some((scope) => stopAtUnfinishedDate(scope))) return
    if (!(editData.title ?? '').trim()) {
      setFieldError({ field: 'title', message: 'タスク名を入力してください' })
      onShowToast('タスク名を入力してください', 'error')
      editTitleInputRef.current?.focus()
      return
    }

    if (editableSubTasks.some((subTask) => !subTask.title.trim())) {
      onShowToast('サブタスク名を入力してください', 'error')
      return
    }
    if (editableSubTasks.some((subTask) => subTask.start_date && subTask.due_date && subTask.start_date > subTask.due_date)) {
      onShowToast('サブタスクの日付が不正です', 'error')
      return
    }
    if (editData.start_date && editData.due_date && editData.start_date > editData.due_date) {
      setFieldError({ field: 'dates', message: '開始日は期限以前にしてください' })
      onShowToast('開始日は期限以前にしてください', 'error')
      editStartDateInputRef.current?.focus()
      return
    }
    setFieldError(null)

    const nextEditData = { ...editData, title: editData.title!.trim() }
    if (editConflict !== null || description.theirs !== null) {
      onShowToast('説明で残す内容を選んでください', 'error')
      return
    }
    const taskPatch = buildEditPatch(editBaseRef.current, nextEditData)
    if (todo?.is_personal && taskPatch.is_personal === 0 && currentUser && !(await confirmAction('共有にすると、これまでの進捗ログや作業ログもチームに表示されます。共有しますか？', { confirmLabel: '共有する' }))) return
    const changedSubTasks = editableSubTasks.flatMap((draft) => {
      const base = subTaskBasesRef.current.get(draft.id)
      if (!base) return []
      const normalized = { ...draft, title: draft.title.trim(), description: draft.description === base.description ? draft.description : draft.description.trim(), progress: clampProgress(draft.done ? 100 : draft.progress) }
      const patch = buildEditPatch(base, normalized)
      return Object.keys(patch).length ? [{ draft: normalized, patch }] : []
    })
    savingRef.current = true
    setSaving(true)
    setSaveError('')
    let savedTask: Todo | undefined
    let savedChildren = 0
    let writesComplete = false
    const updatedSubTasks: SubTask[] = []
    try {
      if (Object.keys(taskPatch).length) {
        savedTask = await onUpdate(todo.id, taskPatch)
        if (taskPatch.description !== undefined) {
          description.setDraft(taskPatch.description)
          description.commit(taskPatch.description)
        }
        editBaseRef.current = { ...editBaseRef.current, ...nextEditData }
      }
      // Remember successful parts so a retry only saves the remaining drafts.
      for (const { draft, patch } of changedSubTasks) {
        updatedSubTasks.push(await window.api.subtaskUpdate(draft.id, await withSteps(todo.id,draft.id,patch)))
        subTaskBasesRef.current.set(draft.id, draft)
        savedChildren++
      }
      writesComplete = true
      if (!mountedRef.current) return
      const latest = await window.api.todoGetAll()
      if (!mountedRef.current) return
      const saved = latest.find((item) => item.id === todo.id)
      if (saved) syncDescription(saved.description ?? '')
      await loadSubTasks(todo.id)
      if (!mountedRef.current) return
      setEditing(false)
      const extendedTo = updatedSubTasks.map((item) => item.parent_due_date_extended_to).filter(Boolean).sort().at(-1)
      const completed = savedTask?.status === 'done' && todo.status !== 'done' && (taskPatch.status === 'done' || taskPatch.progress === 100)
      const message = completed ? `「${savedTask?.title ?? todo.title}」を完了にしました` : 'タスクを更新しました'
      const extension = extendedTo ? '。親期限を' + extendedTo + 'まで延長しました' : ''
      onShowToast(message + (savedTask ? timerStopNotice(savedTask) : '') + extension, 'success', completed && savedTask ? {
        label: '元に戻す', key: 'status:' + todo.id,
        run: () => void onUpdate(todo.id, { status: todo.status, progress: todo.progress,
          expected_values: { status: 'done', progress: savedTask?.progress } }).then(
          () => onShowToast('完了を取り消しました'),
          (e: unknown) => onShowToast(e instanceof Error ? e.message : '元に戻せませんでした', 'error')
        )
      } : undefined)
    } catch (error) {
      const failure = error instanceof Error ? error.message : 'タスクを保存できませんでした'
      if (writesComplete) {
        if (mountedRef.current) { setEditing(false); onShowToast(`変更は保存しましたが、表示を更新できませんでした: ${failure}`, 'error') }
        return
      }
      if (!savedTask && taskPatch.description !== undefined) {
        const remote = await readConflict('description', editBaseRef.current.description ?? '')
        if (remote !== undefined && mountedRef.current) {
          setEditConflict(remote)
          setSaveError('説明をほかの人も変更しました。残す内容を選んでから保存してください。')
          return
        }
      }
      const summary = savedTask || savedChildren ? `タスク${savedTask ? 'の変更は保存済み' : 'は未変更'}、サブタスク${savedChildren}件は保存済みです。残りの編集内容は保持しています。` : '編集内容は保持しています。'
      if (mountedRef.current) { setSaveError(`${failure} ${summary}`); onShowToast(`${failure} ${summary}`, 'error') }
    } finally {
      savingRef.current = false
      if (mountedRef.current) setSaving(false)
    }
  }

  const handleAddSubTask = (event: React.FormEvent): void => {
    event.preventDefault()
    if (!todo || savingRef.current) return

    const titles = newSubTask.title.split(/\r?\n/).map((value) => value.trim()).filter(Boolean)
    if (titles.length === 0) return
    const dueDate = newSubTask.due_date ?? null
    let startDate = newSubTask.start_date ?? null
    if (startDate && dueDate && startDate > dueDate) {
      if (startEdited.current || showSubTaskDetails) {
        onShowToast('サブタスクの開始日は期限以前にしてください', 'error')
        return
      }
      // 開始日は初めの値（今日）のままで、欄も出していない。過ぎた日を期限にしたときは、開始日も同じ日にする
      startDate = dueDate
    }

    enqueue(titles.map((title) => ({
      title,
      description: newSubTask.description?.trim() ?? '',
      assignee_id: users.length > 0 ? newSubTask.assignee_id ?? null : null,
      start_date: startDate,
      due_date: dueDate,
      progress: clampProgress(newSubTask.progress ?? 0)
    })))
    startEdited.current = false
    setNewSubTask({ title: '', assignee_id: newSubTask.assignee_id, start_date: toDateKey(new Date()) })
    subTaskInputRef.current?.focus({ preventScroll: true })
  }

  // 続けて足しているあいだは、足した行を追加の欄のすぐ上に見せる
  useEffect(() => {
    if (!addedSubTaskId || !subTaskBarRef.current?.contains(document.activeElement)) return
    revealAboveAddBar(subTaskListRef.current?.querySelector(`[data-subtask-row="${CSS.escape(addedSubTaskId)}"]`), subTaskBarRef.current)
  }, [addedSubTaskId])

  const handleCreateDependency = async (): Promise<void> => {
    if (dependencyPending.current) return
    if (!todoId || !candidates.some((task) => task.id === dependencyDraft.relatedTodoId)) {
      onShowToast('依存先のタスクを選択してください', 'error')
      return
    }

    const lagDays = clampLag(Number(dependencyDraft.lagDays || '0'))
    const predecessorTodoId = dependencyDraft.mode === 'predecessor' ? dependencyDraft.relatedTodoId : todoId
    const successorTodoId = dependencyDraft.mode === 'predecessor' ? todoId : dependencyDraft.relatedTodoId
    dependencyPending.current = true
    setLinking(true)
    try {
      await window.api.todoDependencyCreate(predecessorTodoId, successorTodoId, lagDays)
      await loadDependencies(todoId)
      setDependencyDraft((previous) => previous === dependencyDraft
        ? { ...previous, relatedTodoId: '', lagDays: String(lagDays) } : previous)
      onShowToast('依存関係を追加しました')
    } catch (reason) {
      onShowToast(reason instanceof Error ? reason.message : '依存関係を追加できませんでした', 'error')
    } finally {
      dependencyPending.current = false
      setLinking(false)
    }
  }

  // bodyOverride を渡すと（「予定どおり」）、入力中の文には触らずにその文を投稿する。
  // 知らせの「再試行」は、失敗したあとに書き直した文を送れるように、いま残っている下書きを読む
  const handleAddProgressNote = async (bodyOverride?: string): Promise<void> => {
    if (!todoId || isProgressDraftSending(progressDraftKey)) return
    const readDraft = (): string => window.localStorage.getItem(progressDraftKey) ?? ''
    const written = readDraft()
    const body = cleanProgressNote(bodyOverride ?? written)
    if (!body) {
      if (written.trim()) onShowToast('ひな形の見出しだけでは投稿できません。やったことなどを書いてください', 'error')
      return
    }
    notePostingRef.current = true
    noteComposer.focusForSend()
    const unlock = lockProgressDrafts([progressDraftKey])
    setNoteSaving(true)
    try {
      const created = await window.api.progressNoteCreate(todoId, body)
      setProgressNotes((previous) => [created, ...previous])
      if (bodyOverride === undefined) changeNoteDraft(restAfterSent(readDraft(), written))
      // 報告タブ・進捗タブと同じく、投稿したことを知らせる
      onShowToast('進捗ログを投稿しました')
    } catch (error) {
      onShowToast(error instanceof Error ? error.message : '進捗ログを追加できませんでした', 'error', { label: '再試行', run: () => void handleAddProgressNote(bodyOverride) })
    } finally {
      unlock()
      notePostingRef.current = false
      setNoteSaving(false)
    }
  }

  // 進捗ログの表示は報告タブと同じ（返信・いいね・要相談つき）。操作の結果で1件だけ差し替える
  const patchProgressNote = (updated: ProgressNote): void => {
    setProgressNotes((previous) => previous.map((note) => note.id === updated.id ? updated : note))
  }

  const handleUpdateProgressNote = async (id: string, body: string): Promise<boolean> => {
    const trimmed = body.trim()
    if (!trimmed) return false
    try {
      patchProgressNote(await window.api.progressNoteUpdate(id, trimmed))
      return true
    } catch (error) {
      onShowToast(error instanceof Error ? error.message : '進捗ログを更新できませんでした', 'error')
      return false
    }
  }

  const handleDeleteProgressNote = async (id: string): Promise<void> => {
    if (!(await confirmAction('この進捗ログを削除しますか？\n付いている返信も一緒に削除されます。元に戻せません。', { confirmLabel: '削除する', danger: true }))) return
    try {
      await window.api.progressNoteDelete(id)
      setProgressNotes((previous) => previous.filter((note) => note.id !== id))
    } catch (error) {
      onShowToast(error instanceof Error ? error.message : '進捗ログを削除できませんでした', 'error')
    }
  }

  const pendingNoteActionsRef = useRef<Set<string>>(new Set())
  const runNoteAction = async (key: string, action: () => Promise<ProgressNote>, failure: string, success?: string): Promise<void> => {
    if (pendingNoteActionsRef.current.has(key)) return
    pendingNoteActionsRef.current.add(key)
    try {
      patchProgressNote(await action())
      if (success) onShowToast(success)
    } catch (error) {
      onShowToast(error instanceof Error ? error.message : failure, 'error')
    } finally {
      pendingNoteActionsRef.current.delete(key)
    }
  }

  const handleReplyProgressNote = async (noteId: string, body: string, parentCommentId: string | null): Promise<boolean> => {
    const trimmed = body.trim()
    if (!trimmed) return false
    try {
      patchProgressNote(await window.api.progressNoteCommentCreate(noteId, trimmed, parentCommentId))
      onShowToast('返信しました')
      return true
    } catch (error) {
      onShowToast(error instanceof Error ? error.message : '返信できませんでした', 'error')
      return false
    }
  }

  // 「@」の候補（自分を呼んでも通知は届かないので外す）
  const mentionUsers = users.filter((user) => user.id !== currentUser?.id)

  const canModifyNote = (note: ProgressNote): boolean =>
    currentUser == null || note.user_id === currentUser.id

  if (!todo) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, alignItems: 'center', justifyContent: 'center', height: '100%', color: 'var(--text-subtle)' }}>
        タスクを選択してください
        {onShowTaskList && <button type="button" onClick={onShowTaskList} style={{ padding: '7px 12px', borderRadius: 8, border: '1px solid var(--slate-700)', background: 'var(--slate-900)', color: 'var(--slate-200)', cursor: 'pointer' }}>タスク一覧を開く</button>}
      </div>
    )
  }

  if (todo.personal_owner_id && todo.personal_owner_id !== currentUser?.id) {
    const cleanup = currentUser?.role === 'admin' && todo.personal_owner_deleted === 1
    return <section style={{ padding: 20, display: 'grid', gap: 12, alignContent: 'start' }}>
      <h2>{todo.title}</h2>
      <p><LineIcon name="lock" inline /> {cleanup ? '自分だけ（削除済みのメンバー）' : '自分だけのタスク（閲覧のみ）'}</p>
      {cleanup && <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {onArchive && todo.status !== 'archived' &&
          <button style={plainButtonStyle} onClick={() => void onArchive(todo.id)}>アーカイブする</button>}
        {onDelete && <button style={{ ...plainButtonStyle, color: 'var(--red-400)' }} onClick={() => {
          void confirmAction(`「${todo.title}」と作業ログ・進捗ログを完全に削除しますか？元に戻せません。`, { confirmLabel: '完全に削除する', danger: true })
            .then((ok) => { if (ok) void onDelete(todo.id) })
        }}>完全に削除する</button>}
      </div>}
      {todo.description && <p style={{ whiteSpace: 'pre-wrap' }}>{todo.description}</p>}
      {todo.memo && <p style={{ whiteSpace: 'pre-wrap' }}>{todo.memo}</p>}
      {subTasks.length > 0 && <ul>{subTasks.map((item) => <li key={item.id}>{item.title}</li>)}</ul>}
      {stepStore.byTodo.get(todo.id)?.map(step => (
        <div key={step.id}>
          {step.done ? '☑' : '☐'} {[subTasks.find(child => child.id === step.subtask_id)?.title, step.title].filter(Boolean).join(' › ')}
        </div>
      ))}
      {progressNotes.length > 0 && <section aria-label="進捗ログ">
        {progressNotes.map((note) => <ProgressNoteThread key={note.id} note={note} />)}
      </section>}
    </section>
  }
  const isRunning = runningTodoId === todo.id
  const isInTodayPlan = todayPlanItems.some((item) => item.todo_id === todo.id)
  const loggedSeconds = logs.reduce((sum, log) => sum + log.duration_seconds, 0)
  const isDone = todo.status === 'done'
  const isArchived = todo.status === 'archived'
  const listMode = isListTodo(todo)
  // 編集中は「使い方」の選択に合わせて、期限・繰り返し・進捗の欄を出し分ける
  const editingListMode = Boolean(editData.list_mode)
  const doneCount = subTasks.filter((subTask) => subTask.done).length
  const subTaskProgress = subTasks.length > 0
    ? Math.round(subTasks.reduce((sum, subTask) => sum + clampProgress(Boolean(subTask.done) ? 100 : subTask.progress ?? 0), 0) / subTasks.length)
    : null
  const visibleTodoIds = new Set(allTodos.map((candidate) => candidate.id))
  const predecessorDependencies = dependencies.filter(
    (dependency) => dependency.successor_todo_id === todo.id && visibleTodoIds.has(dependency.predecessor_todo_id)
  )
  const successorDependencies = dependencies.filter(
    (dependency) => dependency.predecessor_todo_id === todo.id && visibleTodoIds.has(dependency.successor_todo_id)
  )
  const candidates = dependencyCandidates(allTodos, dependencies, todo.id)
  const canLink = !linking && candidates.some((candidate) => candidate.id === dependencyDraft.relatedTodoId)

  const startEditing = async (): Promise<void> => {
    if (openDraftsRef.current.size > 0 && !(await confirmAction('書きかけの入力があります。「編集」に切り替えますか？\n切り替えると、保存前のサブタスクなどの変更は消えます。', { confirmLabel: '切り替える', cancelLabel: '書きかけに戻る', danger: true }))) return
    const base = createEditData(todo)
    const childBases = createEditableSubTasks(subTasks)
    editBaseRef.current = description.draft !== description.base ? { ...base, description: description.base } : base
    subTaskBasesRef.current = new Map(childBases.map((item) => [item.id, item]))
    setEditConflict(null)
    setEditData({ ...base, description: description.draft })
    setEditableSubTasks(childBases)
    setSaveError('')
    setEditing(true)
  }

  const cancelEditing = async (): Promise<void> => {
    if (savingRef.current) return
    if (editFormChanged() && !(await confirmAction('未保存の変更があります。編集をやめますか？\n入力した変更は消えます。', { confirmLabel: '変更を捨てる', cancelLabel: '編集を続ける', danger: true }))) return
    setEditConflict(null)
    setEditData(createEditData(todo))
    setEditableSubTasks(createEditableSubTasks(subTasks))
    setEditing(false)
    setSaveError('')
  }

  const editTheirs = editConflict ?? description.theirs
  const addToToday = async (): Promise<void> => {
    try {
      await onAddToTodayPlan(todo.id)
    } catch (error) {
      onShowToast(error instanceof Error ? error.message : '今日の予定に入れられませんでした', 'error')
    }
  }

  const duplicateTodo = async (): Promise<void> => {
    if (duplicatingRef.current) return
    duplicatingRef.current = true
    let copied = false
    try {
      const created = await window.api.todoCreate({
        title: `${todo.title}（コピー）`, description: todo.description, memo: todo.memo,
        category_id: todo.category_id, assignee_id: todo.assignee_id, priority: todo.priority,
        status: 'not_started', progress: 0, start_date: todo.start_date, due_date: todo.due_date,
        list_mode: todo.list_mode,
        is_personal: todo.is_personal
      })
      copied = true
      for (const subTask of subTasks) {
        await window.api.subtaskCreate(created.id, {
          title: subTask.title, description: subTask.description, assignee_id: subTask.assignee_id,
          start_date: subTask.start_date, due_date: subTask.due_date, progress: 0,
          recurrence: subTask.recurrence, recurrence_workdays: subTask.recurrence_workdays, recurrence_day: subTask.recurrence_day
        })
      }
      onShowToast(`「${created.title}」を作成しました`)
    } catch (error) {
      const message = copied ? 'タスクは複製しましたが、サブタスクをすべて追加できませんでした。' : 'タスクを複製できませんでした。'
      onShowToast(message + (error instanceof Error ? error.message : ''), 'error')
    } finally {
      duplicatingRef.current = false
    }
  }

  const copyTaskLink = async (): Promise<void> => {
    if (!todo) return
    try {
      await copyTextToClipboard(taskLinkFor(window.location.origin, window.location.pathname, todo.id))
      onShowToast('タスクのリンクをコピーしました')
    } catch (error) {
      onShowToast(error instanceof Error ? error.message : 'リンクをコピーできませんでした', 'error')
    }
  }

  // 詳細の欄。幅があるときは2列（左: 書く欄、右: 状態などの欄と記録）、狭いときは1列に並べる
  const quickPropsSection = (
    <>
          {!editing && (
            <QuickProperties
              todo={todo}
              categories={categories}
              users={users}
              onUpdate={onUpdate}
              onShowToast={onShowToast}
            />
          )}
    </>
  )

  const checklistSection = (
    <>
          {/* ToDoリストは中の項目を毎日使うので、いちばん上に出す */}
          {listMode && (
            <TodoChecklist
              addQueue={addQueue}
              stepStore={stepStore}
              viewer={currentUser?.id}
              addInputRef={subTaskInputRef}
              todo={todo}
              items={subTasks}
              users={users}
              disabled={saving}
              onItemsChange={setSubTasks}
              onDelete={(id) => void handleDeleteSubTask(id)}
              onShowToast={onShowToast}
            />
          )}
    </>
  )

  const stopTimer = (event: React.FormEvent): void => {
    event.preventDefault()
    if (timerStoppingRef.current) return
    timerStoppingRef.current = true
    setTimerStopping(true)
    void onStopTimer(stopNote || undefined).then(() => {
      if (mountedRef.current) setStopNote('')
    }).catch(() => { /* App displays the error; preserve the memo for retry. */ }).finally(() => {
      timerStoppingRef.current = false
      if (mountedRef.current) setTimerStopping(false)
    })
  }

  const timerSection = (
    <>
          {/* 狭いパネルでは停止メモと停止を下の段へ折り返す（右端で切れないように） */}
          <div style={{ background: 'var(--slate-800)', borderRadius: 10, padding: '12px 16px', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <div>
              <div style={{ fontSize: 'var(--font-control)', color: 'var(--text-subtle)', marginBottom: 4 }}>計測時間</div>
              {isRunning ? <RunningTimerDisplay startTime={timerStartTime} /> : <TimerDisplay elapsedSeconds={0} isRunning={false} />}
              <div style={{ fontSize: 'var(--font-control)', color: 'var(--text-subtle)', marginTop: 2 }}>合計 <TotalMinutes loggedSeconds={loggedSeconds} startTime={isRunning ? timerStartTime : null} />分</div>
            </div>
            <div style={{ marginLeft: 'auto', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end', minWidth: 0 }}>
              {isRunning ? (
                <form onSubmit={stopTimer} style={{ display: 'contents' }}>
                  <input
                    disabled={timerStopping} value={stopNote} onChange={(event) => setStopNote(event.target.value)}
                    placeholder="停止メモ" aria-label="停止メモ" aria-keyshortcuts="Enter" title="Enterで計測を停止"
                    style={{ ...inputStyle, width: 160, maxWidth: '100%', flex: '1 1 120px', fontSize: 'var(--font-control)', padding: '6px 8px' }}
                  />
                  <button type="submit" disabled={timerStopping} style={buttonStyle('var(--red-600)')}>{timerStopping ? '停止中…' : '停止'}</button>
                </form>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6 }}>
                  <button disabled={todo.status === 'on_hold'} aria-describedby={todo.status === 'on_hold' ? `timer-blocked-${todo.id}` : undefined} onClick={() => void onStartTimer(todo.id)} title="このタスクの作業時間を計り始めます（終わったら「停止」）" style={mainButtonStyle(todo.status !== 'on_hold')}>計測開始</button>
                  {todo.status === 'on_hold' && <span id={`timer-blocked-${todo.id}`} style={{ fontSize: 'var(--font-control)', color: 'var(--text-subtle)', maxWidth: '20rem' }}>保留中です。上の「進行中に戻す」から再開すると計測できます。</span>}
                </div>
              )}
            </div>
          </div>
    </>
  )

  const editSection = (
    <>
          {editing && (
            <fieldset disabled={saving} style={{ border: 0, margin: 0, minWidth: 0, background: 'var(--slate-800)', borderRadius: 10, padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div>
                <label style={labelStyle}>種類</label>
                <select
                  value={editingListMode ? 'list' : 'task'}
                  aria-label="種類"
                  onChange={(event) => {
                    const list = event.target.value === 'list'
                    // ToDoリストは繰り返し（次回分の作成）を持たない。期限はそのまま（空にすると期限なし）
                    setEditData((previous) => list ? { ...previous, list_mode: 1, recurrence: null } : { ...previous, list_mode: 0 })
                  }}
                  style={inputStyle}
                >
                  <option value="task">タスク（開始日と期限を決めて進める）</option>
                  <option value="list">ToDoリスト（毎日・毎週のチェックや細かいやることをまとめる）</option>
                </select>
                {editingListMode && !listMode && (
                  <div style={{ marginTop: 4, fontSize: 'var(--font-caption)', color: 'var(--indigo-300)', lineHeight: 1.5 }}>
                    保存すると繰り返し（次回分の作成）を外します。期限はそのままです（期限なしにするときは期限を空にします）。今のサブタスクはそのまま項目になります（繰り返しは項目ごとに設定できます）。
                  </div>
                )}
                {!editingListMode && listMode && (
                  <div style={{ marginTop: 4, fontSize: 'var(--font-caption)', color: 'var(--amber-200)', lineHeight: 1.5 }}>
                    保存すると、項目の繰り返し（毎日・毎週など）を外し、サブタスクに戻します。
                  </div>
                )}
              </div>
              <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input type="checkbox" checked={Boolean(editData.is_personal)} onChange={(event) => {
                  const personal = event.target.checked
                  setEditData((previous) => ({ ...previous, is_personal: personal ? 1 : 0 }))
                }} />
                {currentUser ? '自分だけ（自分と管理者に表示。報告・集計の対象外）' : '自分だけ（報告・集計の対象外）'}
              </label>
              <div><label style={labelStyle}>説明</label><textarea aria-label="説明" value={editData.description ?? ''} onChange={(event) => setEditData((previous) => ({ ...previous, description: event.target.value }))} rows={4} style={{ ...inputStyle, resize: 'vertical' }} />
                {editTheirs !== null && (
                  <TextConflict base={editBaseRef.current.description ?? ''} mine={editData.description ?? ''} theirs={editTheirs}
                    choose={(value) => {
                      editBaseRef.current = { ...editBaseRef.current, description: editTheirs }
                      description.load(editTheirs)
                      setEditData((previous) => ({ ...previous, description: value }))
                      setEditConflict(null)
                      setSaveError('')
                    }} />
                )}
              </div>
              <div style={{ ...dateRowStyle, gap: 10 }}><div><label style={labelStyle}>開始日</label><DateInput draft ref={editStartDateInputRef} aria-label="開始日" aria-invalid={fieldError?.field === 'dates' || undefined} aria-describedby={fieldError?.field === 'dates' ? 'detail-dates-error' : undefined} value={editData.start_date?.slice(0, 10) ?? ''} onDateChange={(value) => { setEditData((previous) => ({ ...previous, start_date: value || null })); if (fieldError?.field === 'dates') setFieldError(null) }} style={fieldError?.field === 'dates' ? { ...inputStyle, borderColor: 'var(--red-500)' } : inputStyle} /></div><div><label style={labelStyle}>{editingListMode ? '期限（空にすると期限なし）' : '期限'}</label><DateInput draft dueFrom={editData.start_date ?? null} aria-label="期限" aria-invalid={fieldError?.field === 'dates' || undefined} aria-describedby={fieldError?.field === 'dates' ? 'detail-dates-error' : undefined} value={editData.due_date?.slice(0, 10) ?? ''} onDateChange={(value) => { setEditData((previous) => ({ ...previous, due_date: value || null })); if (fieldError?.field === 'dates') setFieldError(null) }} style={fieldError?.field === 'dates' ? { ...inputStyle, borderColor: 'var(--red-500)' } : inputStyle} /></div></div>
              {fieldError?.field === 'dates' && <div id="detail-dates-error" role="alert" style={fieldErrorStyle}>{fieldError?.message}</div>}
              <div style={{ display: 'flex', gap: 10 }}><div style={{ flex: 1 }}><label style={labelStyle}>カテゴリ</label><select aria-label="カテゴリ" value={editData.category_id ?? ''} onChange={(event) => setEditData((previous) => ({ ...previous, category_id: event.target.value || null }))} style={inputStyle}><option value="">なし</option>{categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}</select></div><div style={{ flex: 1 }}><label style={labelStyle}>優先度</label><select aria-label="優先度" value={editData.priority ?? 3} onChange={(event) => setEditData((previous) => ({ ...previous, priority: Number(event.target.value) }))} style={inputStyle}><option value={1}>最低</option><option value={2}>低</option><option value={3}>中</option><option value={4}>高</option><option value={5}>最高</option></select></div></div>
              {!editingListMode && (
                <div>
                  <label style={labelStyle}>繰り返し（完了にすると次回分を自動で作ります）</label>
                  <select aria-label="繰り返し" value={editData.recurrence ?? ''} onChange={(event) => setEditData((previous) => ({ ...previous, recurrence: (event.target.value || null) as Todo['recurrence'] }))} style={inputStyle}>
                    <option value="">なし</option>
                    {TODO_RECURRENCE_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                  </select>
                  <RecurrenceHint data={editData} basis={todo.recurrence_basis} />
                </div>
              )}
              {!editingListMode && editData.recurrence && (
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 'var(--font-note)', color: 'var(--slate-300)', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={(editData.recurrence_copy_subtasks ?? 0) === 1}
                    onChange={(event) => setEditData((previous) => ({ ...previous, recurrence_copy_subtasks: event.target.checked ? 1 : 0 }))}
                    style={{ accentColor: 'var(--indigo-500)' }}
                  />
                  サブタスクとチェックリストを未完了で引き継ぐ
                </label>
              )}
              {!editingListMode && editData.recurrence && (
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 'var(--font-note)', color: 'var(--slate-300)', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={(editData.recurrence_skip_weekends ?? 0) === 1}
                    onChange={(event) => setEditData((previous) => ({ ...previous, recurrence_skip_weekends: event.target.checked ? 1 : 0 }))}
                    style={{ accentColor: 'var(--indigo-500)' }}
                  />
                  土日をスキップする
                </label>
              )}
              {!editingListMode && editData.recurrence && (
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 'var(--font-note)', color: 'var(--slate-300)', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={(editData.recurrence_skip_holidays ?? 0) === 1}
                    onChange={(event) => setEditData((previous) => ({ ...previous, recurrence_skip_holidays: event.target.checked ? 1 : 0 }))}
                    style={{ accentColor: 'var(--indigo-500)' }}
                  />
                  日本の祝日をスキップする
                </label>
              )}
              <div><label style={labelStyle}>状態</label><select aria-label="状態" value={editData.status ?? 'active'} onChange={(event) => setEditData((previous) => ({ ...previous, status: event.target.value as Todo['status'] }))} style={inputStyle}><option value="not_started">未着手</option><option value="active">進行中</option><option value="on_hold">保留中</option><option value="done">完了</option><option value="archived">アーカイブ</option></select></div>
              {users.length > 0 && !editData.is_personal && (
                <div><label style={labelStyle}>担当者</label><AssigneePicker label="担当者" users={users} value={editData.assignee_id ?? null} onChange={(assigneeId) => setEditData((previous) => ({ ...previous, assignee_id: assigneeId, co_assignee_ids: (previous.co_assignee_ids ?? []).filter((id) => id !== assigneeId) }))} selectStyle={inputStyle} /></div>
              )}
              {users.length > 0 && !editData.is_personal && (
                <div>
                  <label style={labelStyle}>サブ担当（複数選択可）</label>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {users.filter((user) => user.is_active === 1 && user.id !== (editData.assignee_id ?? null)).map((user) => {
                      const selected = (editData.co_assignee_ids ?? []).includes(user.id)
                      return (
                        <button
                          key={user.id}
                          onClick={() => setEditData((previous) => {
                            const current = previous.co_assignee_ids ?? []
                            return {
                              ...previous,
                              co_assignee_ids: selected ? current.filter((id) => id !== user.id) : [...current, user.id]
                            }
                          })}
                          style={{
                            display: 'inline-flex', alignItems: 'center', gap: 6,
                            padding: '4px 10px', borderRadius: 99, cursor: 'pointer',
                            border: `1px solid ${selected ? user.color : 'var(--slate-700)'}`,
                            background: selected ? `color-mix(in srgb, ${user.color} 14.9%, transparent)` : 'var(--slate-900)',
                            color: selected ? 'var(--slate-200)' : 'var(--text-subtle)', fontSize: 'var(--font-control)'
                          }}
                        >
                          <span style={{ width: 8, height: 8, borderRadius: '50%', background: user.color, flexShrink: 0 }} />
                          {user.display_name}
                        </button>
                      )
                    })}
                  </div>
                </div>
              )}
              {!editingListMode && <div><label style={labelStyle}>進捗 {editData.progress ?? 0}%</label><input type="range" aria-label="進捗率" min={0} max={100} step={5} value={editData.progress ?? 0} onChange={(event) => setEditData((previous) => ({ ...previous, progress: Number(event.target.value) }))} style={{ width: '100%', accentColor: 'var(--indigo-500)' }} /></div>}
              <button onClick={() => void handleSave()} disabled={saving} style={{ ...buttonStyle('var(--indigo-500)'), alignSelf: 'flex-end' }}>{saving ? '保存中…' : '保存'}</button>
            </fieldset>
          )}
    </>
  )

  const progressSection = (
    <>
          {!editing && !listMode && (
            <div style={{ background: 'var(--slate-800)', borderRadius: 10, padding: '12px 16px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '4px 8px', marginBottom: 2 }}>
                <span style={{ fontSize: 'var(--font-control)', color: 'var(--slate-400)' }}>
                  進捗 {todo.status !== 'done' && <InfoTip text="100%で完了になります" />}
                </span>
                {!isArchived && (
                  // 下の方にある入力欄へ、ここから移れるようにする
                  <span style={{ display: 'flex', gap: 6 }}>
                    <button type="button" onClick={focusProgressLogInput} title="下の進捗ログの入力欄へ移ります（Ctrl+Enter で投稿）" style={jumpButtonStyle}>✎ 進捗ログを書く</button>
                    <button type="button" onClick={() => goToAddBar(subTaskInputRef.current)} title="サブタスクを追加する欄へ移ります" style={jumpButtonStyle}>＋ サブタスク</button>
                  </span>
                )}
              </div>
              {todo.status === 'done' ? (
                <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap', padding: '4px 0' }}>
                  <span style={{ color: 'var(--green-400)', fontSize: 'var(--font-title)', fontWeight: 800 }}>✓ 完了</span>
                  {(todo.progress ?? 0) < 100 && <span style={{ color: 'var(--text-subtle)', fontSize: 'var(--font-caption)' }}>完了にしたときの進捗は {todo.progress ?? 0}% でした（書き直す必要はありません）</span>}
                </div>
              ) : (
                <ProgressSlider
                  value={todo.progress ?? 0}
                  label={`${todo.title}の進捗率`}
                  disabled={isArchived}
                  onCommit={handleProgressCommit}
                />
              )}
              {subTaskProgress !== null && (
                <div style={{ marginTop: 8, fontSize: 'var(--font-caption)', color: 'var(--text-subtle)' }}>
                  サブタスク: {doneCount}/{subTasks.length} 完了
                  <div style={{ height: 4, background: 'var(--slate-900)', borderRadius: 99, marginTop: 4 }}>
                    <div style={{ height: '100%', width: `${subTaskProgress}%`, background: 'var(--indigo-500)', borderRadius: 99 }} />
                  </div>
                </div>
              )}
            </div>
          )}
    </>
  )

  const descriptionSection = (
    <>
          {!editing && (
            <section>
              <SectionHeading title="説明" detail={`あまり変わらない内容を書きます。入力が止まると自動保存します（${description.draft.length}文字）。`} />
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <textarea
                  value={description.draft}
                  onChange={(event) => description.setDraft(event.target.value)}
                  onBlur={() => { if (!description.failed) void description.save() }}
                  onKeyDown={(event) => {
                    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                      event.preventDefault()
                      void description.save()
                    }
                  }}
                  aria-label="説明"
                  placeholder="目的・やること"
                  rows={description.draft ? 4 : 2}
                  style={{ ...inputStyle, lineHeight: 1.6, resize: 'vertical', minHeight: description.draft ? 100 : 56 }}
                />
                <TextLinks text={description.draft} />
                <AutosaveStatus field={description} />
              </div>
            </section>
          )}
    </>
  )

  const memoSection = (
    <>
          {!editing && (
            <section>
              <SectionHeading title="メモ" detail={`上書きのため履歴は残りません。日付つきで残したい内容は進捗ログに書きます。入力が止まると自動保存します（${memo.draft.length}文字）。`} />
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <textarea
                  value={memo.draft}
                  onChange={(event) => memo.setDraft(event.target.value)}
                  onBlur={() => { if (!memo.failed) void memo.save() }}
                  onKeyDown={(event) => { if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); void memo.save() } }}
                  aria-label="メモ"
                  placeholder="今の状況・次にやること"
                  rows={memo.draft ? 5 : 2}
                  style={{ ...inputStyle, lineHeight: 1.6, resize: 'vertical', minHeight: memo.draft ? 120 : 56 }}
                />
                <TextLinks text={memo.draft} />
                <AutosaveStatus field={memo} />
              </div>
            </section>
          )}
    </>
  )

  const canPostNote = noteDraft.trim() !== '' && !noteSaving && !noteSentElsewhere
  const progressLogSection = (
    <>
          {!editing && (
            <section>
              <SectionHeading
                title={<>進捗ログ {progressNotes.length > 0 && `(${progressNotes.length})`}</>}
                summary="日付つきで積み上がる報告"
                detail={`報告タブ・進捗タブに表示され、返信やリアクションが付きます。${users.length > 0 ? '「@名前」で呼ぶと相手に通知が届きます。' : ''}Ctrl+Enter でも投稿できます。`}
              />
              <div ref={noteComposer.boxRef} style={{ background: 'var(--slate-800)', borderRadius: 10, padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
                <MentionTextarea
                  ref={noteComposer.inputRef}
                  value={noteDraft}
                  users={mentionUsers}
                  onValueChange={changeNoteDraft}
                  onKeyDown={(event) => {
                    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                      event.preventDefault()
                      void handleAddProgressNote()
                    }
                  }}
                  id={progressLogInputId}
                  disabled={noteSentElsewhere}
                  aria-label="進捗ログを書く"
                  placeholder="例: 〇〇まで終わった。次は△△。□□で困っている（Ctrl+Enterで投稿）"
                  rows={3}
                  style={{ ...inputStyle, lineHeight: 1.6, resize: 'vertical', minHeight: 72 }}
                />
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
                  <div style={{ marginRight: 'auto' }}>
                    <ProgressNoteHelpers
                      draft={noteDraft}
                      disabled={noteSaving || noteSentElsewhere}
                      inputRef={noteComposer.inputRef}
                      onInsert={changeNoteDraft}
                    />
                  </div>
                  <div role={noteSentElsewhere ? 'status' : undefined} style={{ fontSize: 'var(--font-caption)', color: 'var(--slate-400)' }}>{noteSentElsewhere ? '「まとめて報告」から投稿しています…' : `${noteDraft.length}文字`}</div>
                  <button
                    onMouseDown={keepTyping}
                    onClick={() => void handleAddProgressNote()}
                    data-ripple="" aria-busy={noteSaving}
                    disabled={!canPostNote}
                    style={buttonStyle(canPostNote ? 'var(--indigo-500)' : 'var(--slate-800)', canPostNote ? 'var(--on-fill-white)' : 'var(--slate-500)')}
                  >
                    {noteSaving ? '投稿中...' : '投稿'}
                  </button>
                </div>
                {progressNotes.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {progressNotes.map((note) => (
                      <div key={note.id}>
                      <ProgressNoteThread
                        note={note}
                        onToggleReaction={(noteId, emoji) => void runNoteAction(`reaction:${noteId}:${emoji}`, () => window.api.progressNoteReactionToggle(noteId, emoji), 'リアクションを更新できませんでした')}
                        onToggleCommentReaction={(commentId, emoji) => void runNoteAction(`reaction:${commentId}:${emoji}`, () => window.api.progressNoteCommentReactionToggle(commentId, emoji), 'リアクションを更新できませんでした')}
                        userId={currentUser?.id ?? null}
                        mentionUsers={mentionUsers}
                        onReply={handleReplyProgressNote}
                        onToggleDiscussion={(noteId, value) => void runNoteAction(`discussion:${noteId}`, () => window.api.progressNoteSetNeedsDiscussion(noteId, value), '要相談を切り替えられませんでした', value ? '要相談にしました' : '要相談を外しました')}
                        canModify={canModifyNote(note)}
                        onUpdate={handleUpdateProgressNote}
                        onDelete={(noteId) => void handleDeleteProgressNote(noteId)}
                      />
                      {!todo.is_personal&&!todo.legacy_excluded&&<Responder note={note} users={users}/>}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </section>
          )}
    </>
  )

  const subTaskSection = (
    <>
          {!listMode && (
          <fieldset disabled={saving} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
            {stepStore.error&&<span role="alert">{stepStore.error}</span>}
            <SectionHeading
              title={<>サブタスク {subTasks.length > 0 && `(${doneCount}/${subTasks.length})`}</>}
              action={<StepButton store={stepStore} todo={todo} childrenList={subTasks} viewer={currentUser?.id} />}
            />
            <div role="status" style={visuallyHiddenStyle}>{subTaskAnnouncement}</div>
            <div className="hakobi-add-area">
            <div
              ref={subTaskListRef}
              onDragOver={handleSubTaskListDragOver}
              onDragLeave={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setSubTaskDropTarget(null)
              }}
              onDrop={handleSubTaskListDrop}
              style={{ display: 'flex', flexDirection: 'column', gap: 6 }}
            >
              {editing
                ? editableSubTasks.map((subTask) => renderSubTaskRow(subTask, (
                      <EditableSubTaskItem
                        subTask={subTask}
                        users={users}
                        onChange={(data) => setEditableSubTasks((previous) => previous.map((item) => item.id === subTask.id ? { ...item, ...data } : item))}
                        onDelete={() => void handleDeleteSubTask(subTask.id)}
                      />
                )))
                : subTasks.map((subTask) => renderSubTaskRow(subTask, (
                      <ReadonlySubTaskItem
                        subTask={subTask}
                        users={users}
                        steps={<StepButton store={stepStore} todo={todo} sub={subTask.id} childrenList={subTasks} viewer={currentUser?.id} compact />}
                        onToggle={() => {
                          // チェックを外したときは、チェックする前の進捗に戻す（覚えていないときは、これまでどおり 99%）
                          const nextDone = !subTask.done
                          const restoreProgress = nextDone ? undefined : progressBeforeDoneRef.current.get(subTask.id)
                          if (nextDone) progressBeforeDoneRef.current.set(subTask.id, subTask.progress)
                          else progressBeforeDoneRef.current.delete(subTask.id)
                          void withSteps(todo.id,subTask.id, { done: nextDone, ...(restoreProgress !== undefined ? { progress: restoreProgress } : {}), expected_values: { done: Boolean(subTask.done) } }).then(data=>window.api.subtaskUpdate(subTask.id,data))
                            .then((updated) => setSubTasks((previous) => previous.map((item) => item.id === updated.id ? updated : item)))
                            .catch((error) => onShowToast(error instanceof Error ? error.message : 'サブタスクを更新できませんでした', 'error'))
                        }}
                        onSave={async (data) => {
                          const updated = await window.api.subtaskUpdate(subTask.id, await withSteps(todo.id,subTask.id,data))
                          setSubTasks((previous) => previous.map((item) => item.id === updated.id ? updated : item))
                          if (updated.parent_due_date_extended_to) onShowToast(`親タスクの期限を${updated.parent_due_date_extended_to}まで延長しました`)
                        }}
                        onDelete={() => void handleDeleteSubTask(subTask.id)}
                        onShowToast={onShowToast}
                      />
                )))}
            </div>
            {/* 一覧が長くても下まで送らずに足せるよう、この欄は画面の下の端に留まる。担当や期限の欄は、書き始めたら開く。
                並べ替えのドラッグ中は留めるのをやめ、後ろの行へも落とせるようにする */}
            <form
              ref={subTaskBarRef}
              aria-busy={pending}
              className="hakobi-add-bar"
              data-loose={draggingSubTaskId ? '' : undefined}
              onSubmit={handleAddSubTask}
              onFocus={() => setSubTaskBarOpen(true)}
              onBlur={(event) => collapseOnBlur(event, () => setSubTaskBarOpen(false))}
            >
              <FailedAdds failures={failures} onDismiss={dismissFailure} onRestore={(input) => {
                if (newSubTask.title || newSubTask.description || newSubTask.due_date || startEdited.current || newSubTask.progress) {
                  onShowToast('先に入力中のサブタスクを追加するか、欄を空にしてください', 'error')
                  return false
                }
                setNewSubTask(input)
                startEdited.current = input.start_date !== toDateKey(new Date())
                setShowSubTaskDetails(true)
                subTaskInputRef.current?.focus({ preventScroll: true })
                return true
              }} />
              <div style={{ display: 'flex', gap: 6, alignItems: 'flex-start' }}>
                <textarea
                  ref={subTaskInputRef}
                  value={newSubTask.title}
                  onChange={(event) => setNewSubTask((previous) => ({ ...previous, title: event.target.value }))}
                  onKeyDown={(event) => {
                    // Enter で追加、Shift+Enter で改行（複数行は1行ずつ追加）。日本語変換の確定の Enter では追加しない
                    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
                      event.preventDefault()
                      if (!event.repeat) event.currentTarget.form?.requestSubmit()
                    }
                  }}
                  aria-label="追加するサブタスク名"
                  title="Enterで追加・Shift+Enterで改行（複数行は1行ずつ追加します）"
                  placeholder="＋ サブタスクを追加"
                  rows={subTaskBarOpen && newSubTask.title.includes('\n') ? Math.min(6, newSubTask.title.split('\n').length + 1) : 1}
                  style={{ ...inputStyle, fontSize: 'var(--font-note)', padding: '7px 9px', minWidth: 0, flex: 1 }}
                />
                {subTaskBarOpen && <button type="submit" disabled={!newSubTask.title.trim()} style={buttonStyle(newSubTask.title.trim() ? 'var(--blue-600)' : 'var(--slate-800)', newSubTask.title.trim() ? 'var(--on-fill-white)' : 'var(--slate-500)')}>追加</button>}
              </div>
              {subTaskBarOpen && (
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 'var(--font-caption)', color: 'var(--slate-400)' }}>
                {users.length > 0 && (
                  <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    担当
                    <select
                      value={newSubTask.assignee_id ?? ''}
                      onChange={(event) => setNewSubTask((previous) => ({ ...previous, assignee_id: event.target.value || null }))}
                      aria-label="追加するサブタスクの担当"
                      style={{ ...inputStyle, width: 'auto', fontSize: 'var(--font-control)', padding: '3px 6px' }}
                    >
                      <option value="">担当なし</option>
                      {users.filter((user) => user.is_active === 1 || user.id === newSubTask.assignee_id).map((user) => (
                        <option key={user.id} value={user.id}>{user.display_name}</option>
                      ))}
                    </select>
                  </label>
                )}
                <DuePicker start={newSubTask.start_date ?? null} value={newSubTask.due_date ?? ''} onChange={(value) => setNewSubTask((previous) => ({ ...previous, due_date: value || null }))} label="追加するサブタスクの期限" />
                <button type="button" onClick={() => setShowSubTaskDetails((previous) => !previous)} aria-expanded={showSubTaskDetails} style={{ background: 'none', border: 'none', padding: 0, color: 'var(--blue-300)', cursor: 'pointer', fontSize: 'var(--font-caption)', fontWeight: 700 }}>
                  {showSubTaskDetails ? '▾ 閉じる' : '▸ 開始日・メモ・進捗'}
                </button>
              </div>
              )}
              {subTaskBarOpen && showSubTaskDetails && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <label style={labelStyle}>開始日<DateInput draft value={newSubTask.start_date ?? ''} onDateChange={(value) => { startEdited.current = value !== toDateKey(new Date()); setNewSubTask((previous) => ({ ...previous, start_date: value || null })) }} style={{ ...inputStyle, fontSize: 'var(--font-control)', padding: '6px 8px' }} /></label>
                  <textarea value={newSubTask.description ?? ''} onChange={(event) => setNewSubTask((previous) => ({ ...previous, description: event.target.value }))} placeholder="メモ..." aria-label="追加するサブタスクのメモ" rows={2} style={{ ...inputStyle, fontSize: 'var(--font-control)', padding: '6px 8px', resize: 'vertical', minHeight: 56 }} />
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 'var(--font-caption)', color: 'var(--slate-400)' }}>
                    <span>進捗 {clampProgress(newSubTask.progress ?? 0)}%</span>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={5}
                      value={clampProgress(newSubTask.progress ?? 0)}
                      onChange={(event) => setNewSubTask((previous) => ({ ...previous, progress: clampProgress(Number(event.target.value)) }))}
                      style={{ width: '100%', accentColor: progressColor(clampProgress(newSubTask.progress ?? 0)) }}
                    />
                  </label>
                </div>
              )}
            </form>
            </div>
          </fieldset>
          )}
    </>
  )

  const dependencySection = (
    <>
          {/* ToDoリストは日程を持たないので、依存関係はすでにあるときだけ出す */}
          {(!listMode || dependencies.length > 0) && (
          <section>
            <SectionHeading title="依存関係" detail="先行タスクが終わってから、このタスクを始めます。待機日数を増やすと、先行タスクの完了後に間を空けられます。"
              action={
                <button type="button" aria-expanded={addingDependency} aria-label={addingDependency ? '依存関係の追加欄を閉じる' : '依存関係を追加'}
                  title={addingDependency ? '追加欄を閉じる' : '依存関係を追加'} onClick={() => setAddingDependency(!addingDependency)}
                  style={{ ...plainButtonStyle, padding: 5 }}>
                  <LineIcon name={addingDependency ? 'close' : 'plus'} />
                </button>
              }
            />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {addingDependency && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  <select aria-label="依存の向き" value={dependencyDraft.mode} onChange={(event) => setDependencyDraft((previous) => ({ ...previous, mode: event.target.value as 'predecessor' | 'successor', relatedTodoId: '' }))} style={{ ...inputStyle, flex: '0 0 auto', width: 'auto', maxWidth: '100%' }}>
                    <option value="predecessor">先行タスク</option>
                    <option value="successor">後続タスク</option>
                  </select>
                  <DependencyPicker label="依存させるタスク" tasks={candidates} value={dependencyDraft.relatedTodoId}
                    onChange={(relatedTodoId) => setDependencyDraft((previous) => ({ ...previous, relatedTodoId }))} />
                  <input type="number" min={0} max={60} value={dependencyDraft.lagDays} onChange={(event) => setDependencyDraft((previous) => ({ ...previous, lagDays: event.target.value }))} placeholder="待機日数" aria-label="待機日数" title="先行タスクの完了から、何日空けて始めるか" style={{ ...inputStyle, flex: '0 0 88px', width: 88 }} />
                  <button disabled={!canLink} onClick={() => void handleCreateDependency()} style={mainButtonStyle(canLink)}>追加</button>
                </div>
              )}
              <DependencyList title="先行タスク" items={predecessorDependencies} getTodoId={(item) => item.predecessor_todo_id} getTitle={(item) => allTodos.find((candidate) => candidate.id === item.predecessor_todo_id)?.title ?? '不明なタスク'} reload={() => todoId ? loadDependencies(todoId) : Promise.resolve()} onShowToast={onShowToast} />
              <DependencyList title="後続タスク" items={successorDependencies} getTodoId={(item) => item.successor_todo_id} getTitle={(item) => allTodos.find((candidate) => candidate.id === item.successor_todo_id)?.title ?? '不明なタスク'} reload={() => todoId ? loadDependencies(todoId) : Promise.resolve()} onShowToast={onShowToast} />
            </div>
          </section>
          )}
    </>
  )

  const workLogSection = (
    <>
          <section>
            <h3 style={sectionTitleStyle}>作業ログ</h3>
            {editingLog?.todo_id === todo.id && <WorkLogEditor log={editingLog} title={todo.title} tasks={allTodos} close={() => setEditingLog(null)} showToast={onShowToast} />}
            {logs.length === 0 ? (
              <div style={{ color: 'var(--slate-400)', fontSize: 'var(--font-control)' }}>ログはまだありません</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {logs.map((log) => (
                  <div key={log.id} style={{ background: 'var(--slate-800)', borderRadius: 6, padding: '8px 12px', fontSize: 'var(--font-note)', color: 'var(--slate-400)' }}>
                    <span style={{ color: 'var(--slate-200)' }}>{workLogRange(log, true)}</span>
                    <span style={{ marginLeft: 8, color: 'var(--green-400)' }}>{Math.round(log.duration_seconds / 60)}分</span>
                    {(log.user_id ?? null) === (currentUser?.id ?? null) && <button type="button" className="flow-chip" style={{ marginLeft: 8 }} onClick={() => setEditingLog(log)}>直す</button>}
                    {log.note && <span style={{ marginLeft: 8 }}>メモ: {log.note}</span>}
                  </div>
                ))}
              </div>
            )}
          </section>
    </>
  )

  const historySection = (
    <>
          {!editing && <TodoHistory notes={progressNotes} logs={logs} todoId={todo.id} refreshKey={todo.updated_at} />}
    </>
  )
  const twoColumns = !editing && detailBodyWidth / Math.max(1, textScale) >= TWO_COLUMN_MIN_WIDTH
  // 右のパネルのように狭いときは、上のボタンが3段になるので、たまに使うものを「⋯」に入れる
  const narrowHeader = detailBodyWidth > 0 && detailBodyWidth / Math.max(1, textScale) < NARROW_HEADER_WIDTH

  return (
    <DraftGuardContext.Provider value={reportDraft}>
    <div onKeyDown={(event) => {
      const dateField = event.target instanceof HTMLInputElement && event.target.type === 'date' && !event.target.form
      if (editing && (dateField || event.ctrlKey || event.metaKey) && event.key === 'Enter' && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229 && !event.defaultPrevented) {
        event.preventDefault()
        void handleSave()
      }
      // 編集中の Esc は編集をやめる（変更があれば確かめる）。開いている小窓やメニューの Esc は、そちらが先に受け取る
      if (editing && event.key === 'Escape' && !event.nativeEvent.isComposing && !event.defaultPrevented) {
        event.preventDefault()
        void cancelEditing()
      }
    }} style={{ height: '100%', overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
      <div
        style={{
          position: 'sticky',
          top: 0,
          zIndex: 2,
          padding: '20px 20px 12px',
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          borderBottom: '1px solid var(--slate-800)',
          background: 'var(--c-0b1220)'
        }}
      >
        <div style={{ width: '100%', minWidth: 0 }}>
          {returnTo && !editing && (
            <button
              type="button"
              onClick={returnTo.onReturn}
              style={{ marginBottom: 4, padding: '2px 0', border: 'none', background: 'transparent', color: 'var(--blue-300)', cursor: 'pointer', fontSize: 'var(--font-control)', fontWeight: 700 }}
            >
              ← {returnTo.label}へ戻る
            </button>
          )}
          {editing ? (
            <>
              <input
                ref={editTitleInputRef}
                disabled={saving}
                aria-label="タスク名"
                aria-invalid={fieldError?.field === 'title' || undefined}
                aria-describedby={fieldError?.field === 'title' ? 'detail-title-error' : undefined}
                value={editData.title ?? ''}
                onChange={(event) => {
                  const title = event.target.value
                  setEditData((previous) => ({ ...previous, title }))
                  if (fieldError?.field === 'title' && title.trim()) setFieldError(null)
                }}
                style={fieldError?.field === 'title' ? { ...inputStyle, borderColor: 'var(--red-500)' } : inputStyle}
              />
              {fieldError?.field === 'title' && <div id="detail-title-error" role="alert" style={fieldErrorStyle}>{fieldError.message}</div>}
            </>
          ) : (
            <h2 ref={titleHeadingRef} tabIndex={-1} style={{ fontSize: 'var(--font-heading)', color: 'var(--slate-200)', lineHeight: 1.4, margin: 0, overflowWrap: 'anywhere' }}>{todo.title}</h2>
          )}
        </div>
        <div style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {!editing && !isArchived && (
            <button
              onClick={() => void toggleDone()}
              title={isDone ? '完了を取り消して、未完了に戻します' : listMode ? 'このToDoリストを使い終えたときに押します（中の項目のチェックとは別です）' : 'このタスクを完了にします'}
              style={isDone || listMode ? plainButtonStyle : { ...plainButtonStyle, borderColor: 'var(--green-600)', color: 'var(--green-300)' }}
            >
              {isDone ? '完了を取り消す' : listMode ? 'リストを終える' : '✓ 完了にする'}
            </button>
          )}
          {!editing && todo.status === 'on_hold' && <Badge color="var(--purple-400)">保留中</Badge>}
          {!editing && !isDone && !isArchived && (
            <button
              onClick={() => void onUpdate(todo.id, { status: todo.status === 'on_hold' ? 'active' : 'on_hold' }).then(() => onShowToast(todo.status === 'on_hold' ? '進行中に戻しました' : 'タスクを保留しました')).catch(() => onShowToast('状態を変更できませんでした', 'error'))}
              title={todo.status === 'on_hold' ? '保留をやめて、進行中に戻します' : '待ち状態などで作業を止めるときに使います。保留中は報告タブでも分かるように表示されます'}
              style={plainButtonStyle}
            >
              {todo.status === 'on_hold' ? '進行中に戻す' : '保留する'}
            </button>
          )}
          {!editing && !isDone && !isArchived && !narrowHeader && (
            <button onClick={() => void addToToday()} disabled={isInTodayPlan} title="今日の予定に入れます" style={isInTodayPlan ? { ...plainButtonStyle, color: 'var(--slate-500)' } : plainButtonStyle}>
              {isInTodayPlan ? '今日の予定に入っています' : '今日の予定に入れる'}
            </button>
          )}
          {editing && <button onClick={() => void handleSave()} disabled={saving} title="変更を保存します（Ctrl+Enter）" aria-keyshortcuts="Control+Enter Meta+Enter" style={mainButtonStyle()}>{saving ? '保存中…' : '変更を保存'}</button>}
          <button ref={editButtonRef} onClick={() => void (editing ? cancelEditing() : startEditing())} disabled={saving} title={editing ? undefined : 'タスク名・説明・繰り返し・サブ担当などをまとめて編集します'} style={plainButtonStyle}>
            {editing ? '編集をやめる' : '編集'}
          </button>
          {editing && <span style={{ fontSize: 'var(--font-control)', color: 'var(--text-subtle)' }}>編集中・Ctrl+Enter で保存</span>}
          {!editing && currentUser && !narrowHeader && (
            <button
              disabled={subscriptionPending}
              onClick={() => void toggleSubscription()}
              title={subscribed ? 'このタスクに進捗ログや返信が付くと通知が届きます。押すとオフにします' : 'このタスクに進捗ログや返信が付いたら通知を受け取ります'}
              aria-pressed={subscribed}
              style={{ ...plainButtonStyle, display: 'inline-flex', alignItems: 'center', gap: 5 }}
            >
              <LineIcon name={subscribed ? 'bell' : 'bellOff'} />{subscribed ? '更新通知: オン' : '更新通知: オフ'}
            </button>
          )}
          {!editing && (
            <NoteMenu
              items={[
                ...(narrowHeader && !isDone && !isArchived && !isInTodayPlan ? [{ label: '今日の予定に入れる', onSelect: () => void addToToday() }] : []),
                ...(narrowHeader && currentUser ? [{ icon: subscribed ? 'bell' as const : 'bellOff' as const, label: subscribed ? '更新通知をオフにする' : '更新通知をオンにする', onSelect: () => void toggleSubscription() }] : []),
                // サーバー版だけ。チャットなどに貼ると、このタスクの詳細を開ける（個人用のデスクトップ版はファイルの URL なので出さない）
                ...(users.length > 0 ? [{ label: 'リンクをコピー', onSelect: () => void copyTaskLink() }] : []),
                { label: '複製する（サブタスクも一緒に）', onSelect: () => void duplicateTodo() },
                { label: 'テンプレートとして保存', onSelect: () => setTemplateOpen(true) },
                ...(onArchive && todo.status !== 'archived' ? [{ label: 'アーカイブする（一覧から片付ける。あとで戻せます。完全に消すのはアーカイブのあと）', onSelect: () => void onArchive(todo.id) }] : []),
                ...(onDelete && todo.status === 'archived' ? [{
                  label: '完全に削除する…',
                  onSelect: () => {
                    void confirmAction(`「${todo.title}」を完全に削除しますか？
チェック項目・サブタスク・進捗ログ・作業ログも消え、元に戻せません。`, { confirmLabel: '完全に削除する', danger: true })
                      .then((ok) => { if (ok) void onDelete(todo.id) })
                  }
                }] : [])
              ]}
            />
          )}
        </div>
      </div>

      {/* 下の余白は箱に付けず、最後の空の要素で取る（箱に付けると、下の端に留める追加の欄が余白の分だけ浮き、すき間から一覧が見える） */}
      <div ref={detailBodyRef} style={{ flex: 1, overflowY: 'auto', padding: '12px 20px 0', display: 'flex', flexDirection: 'column', gap: 16 }}>
      {!editing && todo.status === 'on_hold' && (
        <HoldReviewDate todo={todo} currentUserId={currentUser?.id ?? (users.length ? undefined : null)} />
      )}
      {saveError && <div role="alert" style={{ padding: 10, color: 'var(--red-200)', border: '1px solid var(--red-500)', borderRadius: 8 }}>{saveError}</div>}
      {todo.status === 'archived' && (
        // アーカイブしたタスクは、何ができる状態かを先に書き、戻す操作をここに置く（知らせの「元に戻す」を逃しても戻せるように）
        <div role="note" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '10px 12px', borderRadius: 8, border: '1px solid var(--slate-600)', background: 'var(--slate-800)', color: 'var(--slate-200)', fontSize: 'var(--font-control)' }}>
          <span style={{ flex: '1 1 240px' }}>📦 このタスクはアーカイブしています。一覧やガントには出ません。戻すと、元の状態で一覧に戻ります。</span>
          {onUnarchive && <button onClick={() => void onUnarchive(todo.id)} style={buttonStyle('var(--blue-700)')}>アーカイブから戻す</button>}
        </div>
      )}
      {sectionLoadError && <div role="alert" style={{ padding: 10, borderRadius: 8, border: '1px solid var(--red-500)', background: 'var(--red-950)', color: 'var(--red-200)', fontSize: 'var(--font-control)' }}>{sectionLoadError}<button onClick={() => { setSectionLoadError(null); void Promise.all([loadWorkLogs(todo.id), loadSubTasks(todo.id), loadDependencies(todo.id), loadProgressNotes(todo.id)]) }} style={{ marginLeft: 10, padding: '4px 8px', borderRadius: 6, border: '1px solid var(--red-500)', background: 'var(--red-900)', color: 'var(--white)' }}>再試行</button></div>}
      <div data-detail-columns={twoColumns ? '2' : undefined} style={twoColumns ? { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(18.75rem, 22.5rem)', gap: 20, alignItems: 'start' } : { display: 'contents' }}>
        <div style={twoColumns ? detailColumnStyle : { display: 'contents' }}>
          {!twoColumns && quickPropsSection}
          {checklistSection}
          {!twoColumns && timerSection}
          {editSection}
          {!twoColumns && progressSection}
          {descriptionSection}
          {memoSection}
          {subTaskSection}
          {progressLogSection}
        </div>
        <div style={twoColumns ? detailColumnStyle : { display: 'contents' }}>
          {twoColumns && quickPropsSection}
          {twoColumns && timerSection}
          {twoColumns && progressSection}
          {dependencySection}
          {workLogSection}
          {historySection}
        </div>
      </div>
      <div aria-hidden="true" style={{ height: 4, flexShrink: 0 }} />
    </div>
    </div>
    {templateOpen && (
      <SaveTemplateDialog
        userId={currentUser?.id ?? null}
        todoId={todo.id}
        todo={{ ...createEditData(todo), title: todo.title, memo: todo.memo, status: 'not_started', progress: 0 }}
        onClose={() => setTemplateOpen(false)}
        onSaved={(name) => { setTemplateOpen(false); onShowToast(`テンプレート「${name}」を保存しました`) }}
      />
    )}
    </DraftGuardContext.Provider>
  )
}

/** 開始日と期限。日付の欄は縮められないので、狭いパネルや大きい文字では縦に並べる */
const dateRowStyle: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 9.5rem), 1fr))', gap: 6 }

const detailColumnStyle: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 }

function TextConflict({ base, mine, theirs, choose }: {
  base: string
  mine: string
  theirs: string
  choose: (value: string) => void
}): React.JSX.Element {
  return (
    <div role="alert" style={{ padding: 10, marginTop: 6, border: '1px solid var(--amber-400)', borderRadius: 8, fontSize: 'var(--font-control)' }}>
      <strong>ほかの人も変更しました。残す内容を選んでください。</strong>
      <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: '12em', overflow: 'auto', margin: '8px 0' }}>
        相手の内容　{theirs || '（空欄）'}
      </div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <button type="button" style={buttonStyle('var(--blue-600)')} onClick={() => choose(mergeText(base, theirs, mine))}>両方を残す</button>
        <button type="button" style={buttonStyle('var(--slate-700)')} onClick={() => choose(theirs)}>相手の内容</button>
        <button type="button" style={buttonStyle('var(--slate-700)')} onClick={() => choose(mine)}>自分の内容</button>
      </div>
    </div>
  )
}

// 説明・メモの下に出す保存の状態
function AutosaveStatus({ field }: { field: AutosaveText }): React.JSX.Element | null {
  const { draft, saving, failed } = field
  if (field.theirs !== null) return <TextConflict base={field.base} mine={draft} theirs={field.theirs} choose={field.resolve} />
  if (!saving && !failed) return null
  return (
    <div role="status" style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 'var(--font-control)', color: failed ? 'var(--red-300)' : 'var(--blue-300)' }}>
      {saving ? '保存中…' : '保存できませんでした'}
      {failed && !saving && (
        <button type="button" onClick={() => void field.save()} style={{ padding: '2px 8px', borderRadius: 6, border: '1px solid var(--red-500)', background: 'var(--red-950)', color: 'var(--red-200)', cursor: 'pointer', fontSize: 'var(--font-control)' }}>再試行</button>
      )}
    </div>
  )
}

const HISTORY_PAGE_SIZE = 20
const HISTORY_STATUS_LABELS: Record<string, string> = { not_started: '未着手', active: '進行中', on_hold: '保留中', done: '完了', archived: 'アーカイブ' }

function historyValue(field: string, value: string | null): string {
  if (value == null || value === '') return 'なし'
  if (field === 'status') return HISTORY_STATUS_LABELS[value] ?? value
  if (field === 'priority') return PRIORITY_OPTIONS.find((option) => String(option.value) === value)?.label ?? value
  if (field === 'progress') return `${value}%`
  if (field === 'start_date' || field === 'due_date') return formatShortDate(value.slice(0, 10))
  if (field === 'recurrence') return recurrenceKindLabel(value) ?? value
  if (field === 'recurrence_copy_subtasks') return value === '1' ? 'する' : 'しない'
  if (field === 'list_mode') return value === '1' ? 'ToDoリスト' : 'タスク'
  if (field === 'is_personal') return value === '1' ? '自分だけ' : '共有'
  return value
}

function historyText(entry: TodoHistoryEntry): string {
  const label = changeFieldLabel(entry.field)
  // 説明・メモは本文を返さないので、変えたことだけを出す
  if (entry.field === 'description' || entry.field === 'memo') return `${label}を変更`
  return `${label}: ${historyValue(entry.field, entry.old_value)} → ${historyValue(entry.field, entry.new_value)}`
}

function formatHistoryTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return `${date.getMonth() + 1}/${date.getDate()} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

// このタスクの変更履歴（いつ・誰が・何を変えたか）。新しい順に20件ずつ
function TodoHistory({ todoId, refreshKey,notes,logs }: { todoId: string; refreshKey: string;notes:ProgressNote[];logs:WorkLog[] }): React.JSX.Element {
  const [combined,setCombined]=useState(false)
  const [entries, setEntries] = useState<TodoHistoryEntry[]>([])
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const requestRef = useRef(0)

  const load = useCallback(async (offset: number): Promise<void> => {
    const request = ++requestRef.current
    setLoading(true)
    setError(null)
    try {
      const page = await window.api.todoChangeGetByTodo(todoId, { limit: HISTORY_PAGE_SIZE, offset })
      if (request !== requestRef.current) return
      setEntries((previous) => offset === 0 ? page : [...previous, ...page])
      setHasMore(page.length === HISTORY_PAGE_SIZE)
    } catch (loadError) {
      if (request === requestRef.current) setError(loadError instanceof Error ? loadError.message : '変更履歴を読み込めませんでした')
    } finally {
      if (request === requestRef.current) setLoading(false)
    }
  }, [todoId])

  // タスクが変わったら最初の20件を取り直す
  useEffect(() => {
    void load(0)
  }, [load, refreshKey])

  const events=entries.map(e=>({id:e.id,at:e.created_at,author:e.user_name,text:historyText(e)+(e.change_reason==='dependency'?'（依存関係で連動）':e.change_reason==='subtask'?'（サブタスクに合わせて延長）':'')+(e.reason_text?' ／ '+e.reason_text:'')}))
  if(combined){
    const replies=(list:ProgressNote['comments']):void=>{
      for(const reply of list){
        events.push({id:reply.id,at:reply.created_at,author:reply.author_name,text:'返信　'+reply.body})
        replies(reply.replies)
      }
    }
    for(const note of notes){
      events.push({id:note.id,at:note.created_at,author:note.author_name,text:'進捗ログ　'+note.body})
      if(note.resolved_at)events.push({id:note.id+'-resolved',at:note.resolved_at,author:null,text:'相談を解決　'+note.body})
      replies(note.comments)
    }
    for(const log of logs)events.push({id:log.id,at:log.end_time,author:null,text:'作業 '+Math.round(log.duration_seconds/60)+'分　'+(log.note||'')})
    events.sort((a,b)=>Date.parse(b.at)-Date.parse(a.at))
  }
  return (
    <section>
      <button className="flow-chip" aria-pressed={combined} onClick={()=>setCombined(v=>!v)}>経過（進捗ログ・返信・作業ログを含む）</button>
      <SectionHeading title="変更履歴" summary="いつ・誰が変えたか" />
      {error ? (
        <div role="alert" style={{ fontSize: 'var(--font-control)', color: 'var(--red-300)' }}>
          {error}
          <button type="button" onClick={() => void load(0)} style={{ marginLeft: 8, padding: '2px 8px', borderRadius: 6, border: '1px solid var(--red-500)', background: 'var(--red-950)', color: 'var(--red-200)', cursor: 'pointer', fontSize: 'var(--font-control)' }}>再試行</button>
        </div>
      ) : events.length === 0 ? (
        <div style={{ color: 'var(--slate-400)', fontSize: 'var(--font-control)' }}>{loading ? '読み込み中…' : '変更はまだありません'}</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          {events.map((entry) => (
            <div key={entry.id} style={{ background: 'var(--slate-800)', borderRadius: 6, padding: '6px 10px', fontSize: 'var(--font-control)', color: 'var(--slate-200)', lineHeight: 1.5 }}>
              <span style={{ color: 'var(--slate-400)', marginRight: 8, whiteSpace: 'nowrap' }}>{formatHistoryTime(entry.at)}{entry.author ? `　${entry.author}` : ''}</span>
              <span style={{ overflowWrap: 'anywhere' }}>{entry.text}</span>
            </div>
          ))}
          {hasMore && (
            <button type="button" disabled={loading} onClick={() => void load(entries.length)} style={{ alignSelf: 'flex-start', marginTop: 2, padding: '4px 10px', borderRadius: 6, border: '1px solid var(--slate-700)', background: 'transparent', color: 'var(--slate-300)', cursor: loading ? 'default' : 'pointer', fontSize: 'var(--font-control)' }}>
              {loading ? '読み込み中…' : 'もっと見る'}
            </button>
          )}
        </div>
      )}
    </section>
  )
}

function DependencyList({ title, items, getTodoId, getTitle, reload, onShowToast }: { title: string; items: TodoDependency[]; getTodoId: (item: TodoDependency) => string; getTitle: (item: TodoDependency) => string; reload: () => Promise<void>; onShowToast: Props['onShowToast'] }): React.JSX.Element | null {
  if (!items.length) return null
  // 待機日数を変える・依存関係を外すと、後続のタスクの日程が自動で動く。何件動いたかを知らせ、元に戻せるようにする
  // （期限の変更と同じ。黙って動くと、ほかの人のタスクの日程が変わったことに気付けない）
  const scheduleKey = (todo: Todo): string => `${todo.start_date?.slice(0, 10) ?? ''}/${todo.due_date?.slice(0, 10) ?? ''}`
  const movedTodosAfter = async (change: () => Promise<string | null>) => {
    const before = new Map((await window.api.todoGetAll()).map((todo) => [todo.id, scheduleKey(todo)]))
    const id = await change()
    await reload()
    const moved = (await window.api.todoGetAll()).filter((todo) => before.has(todo.id) && before.get(todo.id) !== scheduleKey(todo))
    return { id, moved }
  }
  const movedText = (moved: Todo[]): string => moved.length === 0 ? '' : `。後続の${moved.length}件（「${moved[0].title}」${moved.length > 1 ? 'ほか' : ''}）の日程も動きました`
  const changeLag = async (item: TodoDependency, nextLag: number): Promise<void> => {
    if (nextLag === item.lag_days) return
    try {
      const { moved, id } = await movedTodosAfter(() => window.api.ganttChange({ kind: 'lag', id: item.id, previous: item.lag_days, lag: nextLag }))
      onShowToast(`「${getTitle(item)}」との待機を${nextLag}日にしました${movedText(moved)}`, 'success', {
        label: '元に戻す',
        run: () => {
          if (!id) return
          void window.api.ganttChange({ kind: 'undo', id }).then(() => reload()).then(
            () => onShowToast('待機日数を元に戻しました'),
            (error: unknown) => onShowToast(error instanceof Error ? error.message : '元に戻せませんでした', 'error')
          )
        }
      })
    } catch (error) {
      onShowToast(error instanceof Error ? error.message : '待機日数を変えられませんでした', 'error')
    }
  }
  const removeDependency = async (item: TodoDependency): Promise<void> => {
    try {
      const { moved, id } = await movedTodosAfter(() => window.api.ganttChange({ kind: 'remove', id: item.id, previous: item.lag_days }))
      onShowToast(`「${getTitle(item)}」との依存関係を外しました${movedText(moved)}`, 'success', {
        label: '元に戻す',
        run: () => {
          if (!id) return
          void window.api.ganttChange({ kind: 'undo', id }).then(() => reload()).then(
            () => onShowToast('依存関係を元に戻しました'),
            (error: unknown) => onShowToast(error instanceof Error ? error.message : '元に戻せませんでした', 'error')
          )
        }
      })
    } catch (error) {
      onShowToast(error instanceof Error ? error.message : '依存関係を外せませんでした', 'error')
    }
  }
  return (
    <div>
      <div style={{ fontSize: 'var(--font-caption)', color: 'var(--slate-400)', marginBottom: 6 }}>{title}</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {items.map((item) => (
          <div key={item.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', borderRadius: 8, background: 'var(--slate-900)', flexWrap: 'wrap' }}>
            <button onClick={() => void window.api.windowOpenTodo(getTodoId(item))} style={{ background: 'none', border: 'none', padding: 0, color: 'var(--slate-200)', cursor: 'pointer', fontSize: 'var(--font-note)', fontWeight: 700 }}>{getTitle(item)}</button>
            <span style={{ fontSize: 'var(--font-caption)', color: 'var(--slate-400)' }}>待機 {item.lag_days}日</span>
            <div style={{ marginLeft: 'auto', display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {/* 期限の「+1日」と見分けられるよう「待機」と書く */}
              <button onClick={() => void changeLag(item, clampLag(item.lag_days - 1))} aria-label={`「${getTitle(item)}」との待機を1日減らす`} title="待機日数を1日減らします（後続の日程も動きます）" style={buttonStyle('var(--slate-700)')}>待機 -1日</button>
              <button onClick={() => void changeLag(item, clampLag(item.lag_days + 1))} aria-label={`「${getTitle(item)}」との待機を1日増やす`} title="待機日数を1日増やします（後続の日程も動きます）" style={buttonStyle('var(--slate-700)')}>待機 +1日</button>
              <button onClick={() => void removeDependency(item)} aria-label={`「${getTitle(item)}」との依存関係を外す`} style={buttonStyle('var(--red-900)')}>外す</button>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

// サブタスクを並べ替えるつかみ。ドラッグで好きな位置へ、フォーカスして Alt+↑↓ で1つずつ動かす。
// 行の中には進捗バーのドラッグや入力欄があるので、行全体ではなくつかみだけをドラッグできるようにする
function SubTaskDragHandle({ title, disabled, onDragStart, onDragEnd, onMove }: {
  title: string
  disabled: boolean
  onDragStart: (event: React.DragEvent<HTMLDivElement>) => void
  onDragEnd: () => void
  onMove: (direction: -1 | 1) => void
}): React.JSX.Element {
  const [hovered, setHovered] = useState(false)
  return (
    <div
      role="button"
      tabIndex={disabled ? -1 : 0}
      aria-disabled={disabled}
      aria-label={`「${title}」を並べ替え`}
      aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
      title="ドラッグして並べ替え（Alt+↑↓ でも動かせます）"
      draggable={!disabled}
      onDragStart={(event) => {
        if (disabled) {
          event.preventDefault()
          return
        }
        onDragStart(event)
      }}
      onDragEnd={onDragEnd}
      onKeyDown={(event) => {
        if (disabled || !event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return
        event.preventDefault()
        onMove(event.key === 'ArrowUp' ? -1 : 1)
      }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        width: 20,
        flexShrink: 0,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: 6,
        background: hovered && !disabled ? 'var(--slate-800)' : 'transparent',
        color: disabled ? 'var(--slate-700)' : hovered ? 'var(--slate-300)' : 'var(--text-subtle)',
        cursor: disabled ? 'default' : 'grab',
        fontSize: 'var(--font-title)',
        userSelect: 'none'
      }}
    >
      ⠿
    </div>
  )
}

// 落とす位置を示す線。行のすき間（6px）の真ん中に引く
function subTaskDropLineStyle(position: DropPosition): React.CSSProperties {
  return {
    position: 'absolute',
    left: 0,
    right: 0,
    [position === 'before' ? 'top' : 'bottom']: -4,
    height: 2,
    borderRadius: 2,
    background: 'var(--sky-400)',
    boxShadow: '0 0 0 1px color-mix(in srgb, var(--sky-400) 25%, transparent)',
    pointerEvents: 'none',
    zIndex: 2
  }
}

function SubTaskAssigneeSelect({ users, value, onChange, disabled = false }: { users: PublicUser[]; value: string | null; onChange: (value: string | null) => void; disabled?: boolean }): React.JSX.Element {
  return (
    <select
      value={value ?? ''}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value || null)}
      aria-label="サブタスクの担当"
      data-field="assignee"
      style={{ ...inputStyle, fontSize: 'var(--font-control)', padding: '6px 8px' }}
    >
      <option value="">担当なし</option>
      {users.filter((user) => user.is_active === 1 || user.id === value).map((user) => (
        <option key={user.id} value={user.id}>{user.display_name}{user.is_active === 1 ? '' : '（無効）'}</option>
      ))}
    </select>
  )
}

function EditableSubTaskItem({ subTask, users, onChange, onDelete }: { subTask: EditableSubTask; users: PublicUser[]; onChange: (data: Partial<EditableSubTask>) => void; onDelete: () => void }): React.JSX.Element {
  const progress = clampProgress(subTask.done ? 100 : subTask.progress)

  return (
    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: '8px 10px', borderRadius: 8, background: 'var(--slate-800)' }}>
      <button onClick={() => onChange({ done: !subTask.done, progress: subTask.done ? Math.min(progress, 99) : 100 })} style={{ width: 16, height: 16, borderRadius: 3, marginTop: 8, border: `2px solid ${subTask.done ? 'var(--green-400)' : 'var(--slate-600)'}`, background: subTask.done ? 'var(--green-400)' : 'transparent', cursor: 'pointer' }} />
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
        <input value={subTask.title} onChange={(event) => onChange({ title: event.target.value })} placeholder="サブタスク名" style={{ ...inputStyle, fontSize: 'var(--font-note)', padding: '6px 8px' }} />
        <textarea value={subTask.description} onChange={(event) => onChange({ description: event.target.value })} placeholder="メモ..." rows={2} style={{ ...inputStyle, fontSize: 'var(--font-control)', padding: '6px 8px', resize: 'vertical', minHeight: 56 }} />
        {users.length > 0 && <SubTaskAssigneeSelect users={users} value={subTask.assignee_id} onChange={(assigneeId) => onChange({ assignee_id: assigneeId })} />}
        <div style={dateRowStyle}>
          <DateInput draft aria-label="開始日" title="開始日" value={subTask.start_date ?? ''} onDateChange={(value) => onChange({ start_date: value || null })} style={{ ...inputStyle, fontSize: 'var(--font-control)', padding: '6px 8px' }} />
          <DateInput draft dueFrom={subTask.start_date ?? null} aria-label="期限" title="期限" value={subTask.due_date ?? ''} onDateChange={(value) => onChange({ due_date: value || null })} style={{ ...inputStyle, fontSize: 'var(--font-control)', padding: '6px 8px' }} />
        </div>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 'var(--font-caption)', color: 'var(--slate-400)' }}>
          <span>進捗 {progress}%</span>
          <input
            type="range"
            min={0}
            max={100}
            step={5}
            value={progress}
            onChange={(event) => {
              const nextProgress = clampProgress(Number(event.target.value))
              onChange({ progress: nextProgress, done: nextProgress >= 100 })
            }}
            style={{ width: '100%', accentColor: progressColor(progress) }}
          />
        </label>
      </div>
      <button onClick={onDelete} aria-label={`${subTask.title || 'サブタスク'}を削除`} style={{ background: 'none', border: 'none', color: 'var(--slate-400)', cursor: 'pointer' }}>削除</button>
    </div>
  )
}

interface SubTaskDraft {
  title: string
  description: string
  assignee_id: string | null
  start_date: string | null
  due_date: string | null
  progress: number
}

// 閲覧モードでもサブタスク単体をその場で編集できる項目。
// ✎ でフォームに切り替わり、保存するとそのサブタスクだけ即時更新される。
function ReadonlySubTaskItem({ subTask, users, steps, onToggle, onSave, onDelete, onShowToast }: {
  subTask: SubTask
  users: PublicUser[]
  /** チェックリスト（☑）の印。まだ手順がないときは、行にマウスを乗せると出る */
  steps: React.ReactNode
  onToggle: () => void
  onSave: (data: UpdateSubTaskInput) => Promise<void>
  onDelete: () => void
  onShowToast: (message: string, type?: 'success' | 'error') => void
}): React.JSX.Element {
  // 開いている編集の欄と、初めにフォーカスする所（押した所の値をすぐ直せるように）
  const [editing, setEditing] = useState<false | 'title' | 'assignee' | 'due'>(false)
  const [draft, setDraft] = useState<SubTaskDraft>({ title: '', description: '', assignee_id: null, start_date: null, due_date: null, progress: 0 })
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  const baseRef = useRef<SubTaskDraft>({ title: '', description: '', assignee_id: null, start_date: null, due_date: null, progress: 0 })
  const [saveError, setSaveError] = useState('')
  const changed = editing !== false && Object.keys(buildEditPatch(baseRef.current, draft)).length > 0
  useDraftGuard(changed)
  const editorRef = useRef<HTMLFieldSetElement>(null)
  const titleRef = useRef<HTMLButtonElement>(null)
  // 開いたら押した所の欄へ、閉じたら名前へフォーカスを移す
  const wasEditingRef = useRef(false)
  useEffect(() => {
    if (editing) {
      const field = editorRef.current?.querySelector<HTMLElement>(`[data-field="${editing}"]`)
      field?.focus()
      if (editing === 'due' && field instanceof HTMLInputElement) try { field.showPicker() } catch { /* 開けないときは、欄から選ぶ */ }
    } else if (wasEditingRef.current) titleRef.current?.focus()
    wasEditingRef.current = editing !== false
  }, [editing])
  const progress = clampProgress(Boolean(subTask.done) ? 100 : subTask.progress ?? 0)

  const startEditing = (field: 'title' | 'assignee' | 'due' = 'title'): void => {
    const original = {
      title: subTask.title,
      description: subTask.description ?? '',
      assignee_id: subTask.assignee_id ?? null,
      start_date: subTask.start_date ?? null,
      due_date: subTask.due_date ?? null,
      progress: Boolean(subTask.done) ? 100 : clampProgress(subTask.progress ?? 0)
    }
    baseRef.current = original
    setDraft(original)
    setSaveError('')
    setEditing(field)
  }

  // Ctrl+Enter（1行の欄では Enter）で保存、Esc でやめる
  const handleEditorKeyDown = (event: React.KeyboardEvent<HTMLElement>): void => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey || event.target instanceof HTMLInputElement)) {
      event.preventDefault()
      event.stopPropagation()
      void handleSave()
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      void (async () => {
        if (savingRef.current) return
        if (changed && !(await confirmAction('未保存の変更があります。編集をやめますか？\n入力した変更は消えます。', { confirmLabel: '変更を捨てる', cancelLabel: '編集を続ける', danger: true }))) return
        setEditing(false)
      })()
    }
  }

  const handleSave = async (): Promise<void> => {
    if (savingRef.current || stopAtUnfinishedDate(editorRef.current)) return
    if (!draft.title.trim()) {
      onShowToast('サブタスク名を入力してください', 'error')
      return
    }
    if (draft.start_date && draft.due_date && draft.start_date > draft.due_date) {
      onShowToast('サブタスクの日付が不正です', 'error')
      return
    }
    savingRef.current = true
    setSaveError('')
    try {
      setSaving(true)
      const patch = buildEditPatch(baseRef.current, { ...draft, title: draft.title.trim() })
      if (Object.keys(patch).length) await onSave(patch)
      setEditing(false)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'サブタスクを更新できませんでした'
      setSaveError(message)
      onShowToast(message, 'error')
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  // 進捗はタスク本体と同じスライダー。離したときに1回だけ保存する
  const handleProgressCommit = async (nextProgress: number): Promise<void> => {
    if (savingRef.current) return
    savingRef.current = true
    setSaving(true)
    try {
      await onSave({ progress: nextProgress, expected_values: { progress: subTask.progress ?? 0 } })
    } catch (error) {
      onShowToast(error instanceof Error ? error.message : 'サブタスクの進捗を更新できませんでした', 'error')
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  const assigneeName = subTask.assignee_name ?? (subTask.assignee_id ? users.find((user) => user.id === subTask.assignee_id)?.display_name ?? null : null)

  if (editing) {
    return (
      <fieldset ref={editorRef} disabled={saving} onKeyDown={handleEditorKeyDown} style={{ margin: 0, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 6, padding: '8px 10px', borderRadius: 8, background: 'var(--slate-800)', border: '1px solid var(--indigo-500)' }}>
        {saveError && <div role="alert" style={{ color: 'var(--red-200)', fontSize: 'var(--font-control)' }}>{saveError}</div>}
        <input
          data-field="title"
          value={draft.title}
          onChange={(event) => setDraft((previous) => ({ ...previous, title: event.target.value }))}
          placeholder="サブタスク名"
          aria-label="サブタスク名"
          style={{ ...inputStyle, fontSize: 'var(--font-note)', padding: '6px 8px' }}
        />
        <textarea value={draft.description} onChange={(event) => setDraft((previous) => ({ ...previous, description: event.target.value }))} placeholder="メモ..." rows={2} style={{ ...inputStyle, fontSize: 'var(--font-control)', padding: '6px 8px', resize: 'vertical', minHeight: 56 }} />
        {users.length > 0 && <SubTaskAssigneeSelect users={users} value={draft.assignee_id} onChange={(assigneeId) => setDraft((previous) => ({ ...previous, assignee_id: assigneeId }))} />}
        <div style={dateRowStyle}>
          <label style={{ ...labelStyle, marginBottom: 0 }}>開始日<DateInput draft value={draft.start_date ?? ''} onDateChange={(value) => setDraft((previous) => ({ ...previous, start_date: value || null }))} style={{ ...inputStyle, fontSize: 'var(--font-control)', padding: '6px 8px' }} /></label>
          <label style={{ ...labelStyle, marginBottom: 0 }}>期限<DateInput draft dueFrom={draft.start_date ?? null} data-field="due" value={draft.due_date ?? ''} onDateChange={(value) => setDraft((previous) => ({ ...previous, due_date: value || null }))} style={{ ...inputStyle, fontSize: 'var(--font-control)', padding: '6px 8px' }} /></label>
        </div>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 'var(--font-caption)', color: 'var(--slate-400)' }}>
          <span>進捗 {draft.progress}%</span>
          <input
            type="range"
            min={0}
            max={100}
            step={5}
            value={draft.progress}
            onChange={(event) => setDraft((previous) => ({ ...previous, progress: clampProgress(Number(event.target.value)) }))}
            style={{ width: '100%', accentColor: progressColor(draft.progress) }}
          />
        </label>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
          <button onClick={() => setEditing(false)} style={buttonStyle('var(--slate-700)')}>キャンセル</button>
          <button onClick={() => void handleSave()} disabled={saving} style={buttonStyle('var(--indigo-500)')}>{saving ? '保存中...' : '保存'}</button>
        </div>
      </fieldset>
    )
  }

  const done = Boolean(subTask.done)
  const dates = [subTask.start_date ? formatShortDate(subTask.start_date) : '', subTask.due_date ? `期限 ${formatShortDate(subTask.due_date)}` : ''].filter(Boolean).join(' → ')
  return (
    <div style={{ padding: '4px 8px', borderRadius: 6, background: 'var(--slate-800)' }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
        {/* 見た目の四角は 16px のまま、押せる範囲を 26px に広げる */}
        <button
          onClick={onToggle}
          title={done ? '未完了に戻す' : '完了にする'}
          aria-label={done ? `${subTask.title}を未完了に戻す` : `${subTask.title}を完了にする`}
          style={{ width: 26, height: 26, margin: '0 -5px', flexShrink: 0, border: 'none', background: 'transparent', cursor: 'pointer', padding: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
        >
          <span aria-hidden="true" style={{ width: 16, height: 16, borderRadius: 3, boxSizing: 'border-box', border: `2px solid ${done ? 'var(--green-400)' : 'var(--slate-600)'}`, background: done ? 'var(--green-400)' : 'transparent' }} />
        </button>
        <button ref={titleRef} type="button" onClick={() => startEditing()} title="押すと編集できます" style={{ ...subTaskTextButtonStyle, flex: 1, minWidth: 0, padding: '3px 0', fontSize: 'var(--font-control)', lineHeight: 1.5, color: done ? 'var(--slate-500)' : 'var(--slate-200)', textDecoration: done ? 'line-through' : 'none', overflowWrap: 'anywhere' }}>{subTask.title}</button>
        {steps}
        <button onClick={() => startEditing()} title="編集" aria-label={`${subTask.title}を編集`} style={subTaskIconButtonStyle}>✎</button>
        <button onClick={onDelete} title="サブタスクを削除" aria-label={`${subTask.title}を削除`} style={subTaskIconButtonStyle}>削除</button>
      </div>
      {/* 担当・日付・進捗は1段に並べる（狭いパネルでは進捗のバーだけ下へ折り返す）。終えたものはバーを出さない */}
      {(assigneeName || dates || !done) && (
        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '2px 10px', paddingLeft: 24, fontSize: 'var(--font-caption)', color: 'var(--slate-400)' }}>
          {assigneeName && (
            <button type="button" onClick={() => startEditing('assignee')} title={`担当: ${assigneeName}（押すと変えられます）`} style={subTaskTextButtonStyle}>
              <AssigneeChip name={assigneeName} color={subTask.assignee_color ?? null} />
            </button>
          )}
          {dates && (
            <button type="button" onClick={() => startEditing('due')} title="押すと期限を変えられます" style={{ ...subTaskTextButtonStyle, color: done ? 'var(--slate-400)' : getDueDateColor(subTask.due_date) || 'var(--slate-400)' }}>{dates}</button>
          )}
          {!done && (
            <div style={{ flex: '1 1 100px', minWidth: 0, display: 'flex' }}>
              <ProgressSlider
                value={progress}
                height={6}
                valueMinWidth={34}
                disabled={saving}
                label={`${subTask.title}の進捗率`}
                onCommit={handleProgressCommit}
              />
            </div>
          )}
        </div>
      )}
      {subTask.description && <div style={{ padding: '2px 0 2px 24px', fontSize: 'var(--font-control)', color: done ? 'var(--slate-500)' : 'var(--text-subtle)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}><LinkedText text={subTask.description} /></div>}
    </div>
  )
}

const STATUS_OPTIONS: Array<{ value: Todo['status']; label: string; color: string }> = [
  { value: 'not_started', label: '未着手', color: 'var(--slate-400)' },
  { value: 'active', label: '進行中', color: 'var(--blue-400)' },
  { value: 'on_hold', label: '保留中', color: 'var(--purple-400)' },
  { value: 'done', label: '完了', color: 'var(--green-400)' }
]

const PRIORITY_OPTIONS = [
  { value: 1, label: '最低' },
  { value: 2, label: '低' },
  { value: 3, label: '中' },
  { value: 4, label: '高' },
  { value: 5, label: '最高' }
]

function dueRemainingLabel(dueDate: string): string {
  const diff = diffDaysFromToday(dueDate)
  if (diff < 0) return `${Math.abs(diff)}日超過`
  if (diff === 0) return '今日まで'
  return `あと${diff}日`
}

function scheduleOf(todo: Todo) {
  return {
    start_date: todo.start_date?.slice(0, 10) ?? null,
    due_date: todo.due_date?.slice(0, 10) ?? null,
    recurrence: todo.recurrence ?? null
  }
}

// 「編集」を押さなくても、よく変える項目（状態・優先度・カテゴリ・担当・日程）をその場で変えられる欄。
// 選択肢はその場で保存する。日付は年の入力途中で保存すると依存関係の再計算が走るので、「変更」→「保存」の明示操作にする。
function QuickProperties({ todo, categories, users, onUpdate, onShowToast }: {
  todo: Todo
  categories: Category[]
  users: PublicUser[]
  onUpdate: (id: string, data: UpdateTodoInput) => Promise<Todo>
  onShowToast: (message: string, type?: 'success' | 'error', action?: { label?: string; run?: () => void; key?: string }) => void
}): React.JSX.Element {
  const [saving, setSaving] = useState(false)
  const [editingSchedule, setEditingSchedule] = useState(false)
  const [startDraft, setStartDraft] = useState('')
  const [dueDraft, setDueDraft] = useState('')
  const [recurrenceDraft, setRecurrenceDraft] = useState<Todo['recurrence']>(null)
  const [scheduleBase, setScheduleBase] = useState(() => scheduleOf(todo))
  const listMode = isListTodo(todo)
  const scheduleDraft = {
    start_date: startDraft || null, due_date: dueDraft || null,
    recurrence: listMode ? scheduleBase.recurrence : recurrenceDraft
  }
  const schedulePatch = buildEditPatch(scheduleBase, scheduleDraft)
  useDraftGuard(editingSchedule && Boolean(schedulePatch.expected_values))
  const isArchived = todo.status === 'archived'
  const scheduleErrorId = useId()
  const { inputRef: startInputRef, buttonRef: scheduleButtonRef } = useEditorFocus(editingSchedule)
  const statusTone = STATUS_OPTIONS.find((option) => option.value === todo.status)?.color ?? 'var(--slate-400)'
  const dueColor = todo.status === 'done' ? '' : getDueDateColor(todo.due_date)
  const recurrenceLabel = listMode ? null : todoRecurrenceLabel(todo)

  const save = async (data: UpdateTodoInput, message: string, undo?: UpdateTodoInput): Promise<boolean> => {
    setSaving(true)
    try {
      const saved = await onUpdate(todo.id, data)
      // 日程などは、知らせから元に戻せるようにする（依存関係の後続も元の日程で計算し直される）。
      // 戻したら、後続が動いた知らせを「元に戻しました」で置き換える（古い知らせが残って、戻ったか分からなくならないように）
      onShowToast(message + timerStopNotice(saved), 'success', undo ? {
        label: '元に戻す',
        run: () => {
          void onUpdate(todo.id, undo).then(
            () => onShowToast('元に戻しました', 'success', { key: 'schedule-change' }),
            (error: unknown) => onShowToast(error instanceof Error ? error.message : '元に戻せませんでした', 'error')
          )
        }
      } : undefined)
      return true
    } catch (error) {
      onShowToast(error instanceof Error ? error.message : '変更できませんでした', 'error')
      return false
    } finally {
      setSaving(false)
    }
  }

  const openScheduleEditor = (): void => {
    setScheduleBase(scheduleOf(todo))
    setStartDraft(todo.start_date?.slice(0, 10) ?? '')
    setDueDraft(todo.due_date?.slice(0, 10) ?? '')
    setRecurrenceDraft(todo.recurrence ?? null)
    setEditingSchedule(true)
  }

  // 開始日が期限より後なら、その場で知らせて保存させない
  const start = schedulePatch.start_date === undefined ? todo.start_date : schedulePatch.start_date
  const due = schedulePatch.due_date === undefined ? todo.due_date : schedulePatch.due_date
  const scheduleInvalid = Boolean(start && due && start > due)

  const saveSchedule = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault()
    if (scheduleInvalid || saving) return
    // 開いたときから自分が変えた欄だけを送る。元に戻すときも、送った値を照合する。
    const data = schedulePatch
    const undo = buildEditPatch(scheduleDraft, scheduleBase)
    if (!data.expected_values) {
      setEditingSchedule(false)
      return
    }
    const message = data.due_date !== undefined && data.due_date
      ? `期限を${formatShortDate(data.due_date)}にしました`
      : data.recurrence !== undefined && Object.keys(data.expected_values).length === 1
        ? `繰り返しを「${recurrenceKindLabel(data.recurrence) ?? 'なし'}」にしました`
        : '日程を変更しました'
    if (await save(data, message, undo)) setEditingSchedule(false)
  }

  // 期限を延ばす近道（今の期限、なければ今日から）。押すと期限の欄に入る。保存は「保存」で
  const shiftDueDraft = (days: number): void => {
    const base = dueDraft || toDateKey(new Date())
    const date = new Date(`${base}T00:00:00`)
    date.setDate(date.getDate() + days)
    setDueDraft(toDateKey(date))
  }
  const nextFridayDraft = (): void => {
    const date = new Date()
    date.setHours(0, 0, 0, 0)
    // 来週の金曜（今日が何曜日でも、次の週の金曜）
    date.setDate(date.getDate() + ((5 - date.getDay() + 7) % 7) + 7)
    setDueDraft(toDateKey(date))
  }

  const fieldLabelStyle: React.CSSProperties = { fontSize: 'var(--font-caption)', color: 'var(--text-subtle)', marginBottom: 3 }
  const compactSelectStyle: React.CSSProperties = { ...inputStyle, padding: '5px 8px', fontSize: 'var(--font-control)' }
  const dueShortcutStyle: React.CSSProperties = { padding: '4px 10px', borderRadius: 999, border: '1px solid var(--slate-600)', background: 'transparent', color: 'var(--slate-300)', cursor: 'pointer', fontSize: 'var(--font-caption)', fontWeight: 600, minHeight: 26 }

  return (
    <div style={{ background: 'var(--c-162033)', border: '1px solid var(--slate-800)', borderRadius: 10, padding: '10px 12px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 8rem), 1fr))', gap: '10px 12px' }}>
      <div>
        <div style={fieldLabelStyle}>状態</div>
        {isArchived ? (
          <div style={{ fontSize: 'var(--font-control)', color: 'var(--slate-400)', padding: '5px 0' }}>アーカイブ</div>
        ) : (
          <select
            value={todo.status}
            disabled={saving}
            aria-label="状態"
            onChange={(event) => {
              const status = event.target.value as Todo['status']
              const label = STATUS_OPTIONS.find((option) => option.value === status)?.label ?? status
              // 状態・優先度・カテゴリ・担当も、知らせから元に戻せる（押し間違えたときに元の値を覚えていなくてよい）
              void save({ status }, `状態を「${label}」にしました`, { status: todo.status })
            }}
            style={{ ...compactSelectStyle, color: statusTone, fontWeight: 700 }}
          >
            {STATUS_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        )}
      </div>
      <div>
        <div style={fieldLabelStyle}>優先度</div>
        <select
          value={todo.priority}
          disabled={saving || isArchived}
          aria-label="優先度"
          onChange={(event) => {
            const priority = Number(event.target.value)
            void save({ priority }, `優先度を「${PRIORITY_OPTIONS.find((option) => option.value === priority)?.label ?? priority}」にしました`, { priority: todo.priority })
          }}
          style={compactSelectStyle}
        >
          {PRIORITY_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      </div>
      <div>
        <div style={fieldLabelStyle}>カテゴリ</div>
        <select
          value={todo.category_id ?? ''}
          disabled={saving || isArchived}
          aria-label="カテゴリ"
          onChange={(event) => {
            const categoryId = event.target.value || null
            void save({ category_id: categoryId }, `カテゴリを「${categories.find((category) => category.id === categoryId)?.name ?? 'なし'}」にしました`, { category_id: todo.category_id ?? null })
          }}
          style={{ ...compactSelectStyle, color: dataInk(todo.category_color ?? 'var(--slate-200)') }}
        >
          <option value="">なし</option>
          {categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
        </select>
      </div>
      {users.length > 0 && (
        <div>
          <div style={fieldLabelStyle}>担当</div>
          <AssigneePicker
            users={users.filter((user) => user.is_active === 1 || user.id === todo.assignee_id)}
            value={todo.assignee_id}
            onChange={(assigneeId) => {
              if (assigneeId === todo.assignee_id) return
              void save({
                assignee_id: assigneeId,
                // 主担当にした人はサブ担当から外す（編集画面と同じ）
                co_assignee_ids: (todo.co_assignees ?? []).map((item) => item.user_id).filter((id) => id !== assigneeId)
              }, `担当を「${users.find((user) => user.id === assigneeId)?.display_name ?? '未割り当て'}」にしました`, {
                assignee_id: todo.assignee_id ?? null,
                co_assignee_ids: (todo.co_assignees ?? []).map((item) => item.user_id)
              })
            }}
            selectStyle={compactSelectStyle}
          />
          {(todo.co_assignees ?? []).length > 0 && (
            <div style={{ marginTop: 3, fontSize: 'var(--font-caption)', color: 'var(--slate-400)' }} title="サブ担当は「編集」で変えられます">
              副: {(todo.co_assignees ?? []).map((item) => item.display_name).join('、')}
            </div>
          )}
        </div>
      )}
      <div style={{ gridColumn: '1 / -1' }}>
        <div style={fieldLabelStyle}>日程</div>
        {editingSchedule ? (
          <form
            onSubmit={(event) => void saveSchedule(event)}
            onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); setEditingSchedule(false) } }}
            style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 'var(--font-control)', color: 'var(--slate-400)' }}
          >
            <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              開始
              <DateInput draft ref={startInputRef} value={startDraft} onDateChange={setStartDraft} aria-label="開始日" style={{ ...compactSelectStyle, width: 'auto' }} />
            </label>
            <span>→</span>
            <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              期限
              <DateInput
                draft
                dueFrom={startDraft}
                value={dueDraft}
                onDateChange={setDueDraft}
                aria-invalid={scheduleInvalid}
                aria-describedby={scheduleInvalid ? scheduleErrorId : undefined}
                aria-label="期限"
                style={{ ...compactSelectStyle, width: 'auto' }}
              />
            </label>
            {listMode && dueDraft && (
              <button type="button" onClick={() => setDueDraft('')} title="期限を外して、期限なしのリストにします" style={{ ...buttonStyle('var(--slate-700)'), padding: '3px 10px', fontSize: 'var(--font-caption)' }}>期限なし</button>
            )}
            <span role="group" aria-label="期限を延ばす" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap', width: '100%' }}>
              <span aria-hidden="true" style={{ fontSize: 'var(--font-caption)', color: 'var(--text-subtle)' }}>期限を</span>
              {[{ label: '+1日', days: 1 }, { label: '+3日', days: 3 }, { label: '+1週', days: 7 }].map((option) => (
                <button
                  key={option.label}
                  type="button"
                  onMouseDown={keepTyping}
                  onClick={() => shiftDueDraft(option.days)}
                  title={`期限を${option.days}日後ろにします（${dueDraft ? '今の期限' : '今日'}から）`}
                  style={dueShortcutStyle}
                >
                  {option.label}
                </button>
              ))}
              <button type="button" onMouseDown={keepTyping} onClick={nextFridayDraft} title="期限を来週の金曜にします" style={dueShortcutStyle}>来週金曜</button>
            </span>
            {!listMode && (
              <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                繰り返し
                <select value={recurrenceDraft ?? ''} onChange={(event) => setRecurrenceDraft((event.target.value || null) as Todo['recurrence'])} aria-label="繰り返し" title="完了にすると次回分を自動で作ります" style={{ ...compactSelectStyle, width: 'auto' }}>
                  <option value="">なし</option>
                  {TODO_RECURRENCE_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
              </label>
            )}
            {scheduleInvalid && (
              <span id={scheduleErrorId} role="alert" style={{ width: '100%', fontSize: 'var(--font-caption)', color: 'var(--red-300)', fontWeight: 700 }}>
                開始日が期限より後になっています。期限か開始日を直してください
              </span>
            )}
            <button type="button" onClick={() => setEditingSchedule(false)} style={buttonStyle('var(--slate-700)')}>取消</button>
            <button type="submit" disabled={saving || scheduleInvalid} style={buttonStyle(scheduleInvalid ? 'var(--slate-800)' : 'var(--blue-600)', scheduleInvalid ? 'var(--text-subtle)' : undefined)}>{saving ? '保存中…' : '保存'}</button>
            <span style={{ width: '100%', fontSize: 'var(--font-caption)', color: 'var(--text-subtle)' }}>依存関係のある後続タスクも自動で再計算されます</span>
          </form>
        ) : (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 'var(--font-note)' }}>
            <span style={{ color: 'var(--slate-300)' }}>開始 {todo.start_date ? formatShortDate(todo.start_date) : '未設定'}</span>
            {listMode && !todo.due_date ? (
              <span style={{ color: 'var(--indigo-300)' }} title="期限を決めるときは「変更」から入れます。使い終えたら「リストを終える」を押します">→ 期限なし</span>
            ) : (
              <>
                <span style={{ color: 'var(--text-subtle)' }}>→</span>
                <span style={{ color: dueColor || 'var(--slate-300)', fontWeight: dueColor ? 700 : 400 }}>期限 {todo.due_date ? formatShortDate(todo.due_date) : '未設定'}</span>
                {todo.due_date && todo.status !== 'done' && <span style={{ fontSize: 'var(--font-caption)', color: dueColor || 'var(--text-subtle)' }}>（{dueRemainingLabel(todo.due_date)}）</span>}
              </>
            )}
            {!isArchived && (
              <button ref={scheduleButtonRef} onClick={openScheduleEditor} aria-label="日程を変更" style={{ ...buttonStyle('var(--slate-700)'), padding: '3px 10px', fontSize: 'var(--font-caption)' }}>変更</button>
            )}
            {recurrenceLabel && (
              <span title="完了にすると次回分を自動で作ります。変えるときは「編集」から" style={{ fontSize: 'var(--font-caption)', color: 'var(--indigo-300)', border: '1px solid var(--indigo-700)', borderRadius: 99, padding: '1px 8px', whiteSpace: 'nowrap' }}>
                <LineIcon name="repeat" inline /> {recurrenceLabel}
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

/** 編集欄の繰り返しの下に、次回分の日付を出す（毎年は基準の月日も） */
function RecurrenceHint({ data, basis }: { data: UpdateTodoInput; basis?: string | null }): React.JSX.Element | null {
  const recurrence = data.recurrence ?? null
  if (!recurrence) return null
  const source = {
    recurrence_basis: basis,
    recurrence,
    start_date: data.start_date ?? null,
    due_date: data.due_date ?? null,
    recurrence_skip_weekends: data.recurrence_skip_weekends ?? 0,
    recurrence_skip_holidays: data.recurrence_skip_holidays ?? 0
  }
  const next = nextRecurrenceDue(source)
  const label = todoRecurrenceLabel(source)
  const text = next
    ? `${label}。完了にすると、次回分を${next.kind} ${formatShortDate(next.dateKey)}${next.holidayMayShift ? '（祝日ならその後ろ）' : ''}で作ります`
    : `${label}。日付がないので、次回分も日付なしで作ります`
  return <div style={{ marginTop: 4, fontSize: 'var(--font-caption)', color: 'var(--slate-400)', lineHeight: 1.5 }}>{text}</div>
}

function Badge({ children, color }: { children: React.ReactNode; color: string }): React.JSX.Element {
  return <div style={{ display: 'inline-flex', alignItems: 'center', padding: '4px 10px', borderRadius: 999, background: 'var(--slate-900)', color, fontSize: 'var(--font-caption)', fontWeight: 600 }}>{children}</div>
}

function buttonStyle(background: string, color = textOnFill(background)): React.CSSProperties {
  return { padding: '6px 12px', background, border: 'none', borderRadius: 6, color, cursor: 'pointer', fontSize: 'var(--font-control)', fontWeight: 'bold', whiteSpace: 'nowrap' }
}

function progressColor(progress: number): string {
  if (progress >= 100) return 'var(--green-400)'
  if (progress >= 70) return 'var(--indigo-500)'
  if (progress >= 30) return 'var(--indigo-400)'
  return 'var(--slate-600)'
}

function clampProgress(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(100, Math.max(0, Math.round(value)))
}

function clampLag(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(60, Math.max(0, Math.round(value)))
}

// 記録済みの時間＋計測中の時間（分）。計測中は毎秒描き直すが、詳細の全体は描き直さない
function TotalMinutes({ loggedSeconds, startTime }: { loggedSeconds: number; startTime: string | null }): React.JSX.Element {
  const runningSeconds = useElapsedSeconds(startTime)
  return <>{Math.round((loggedSeconds + runningSeconds) / 60)}</>
}
