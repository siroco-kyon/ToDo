import React, { useEffect, useId, useRef, useState } from 'react'
import { DuePicker, StartPicker } from './DatePresets'
import { StepButton, type useSteps } from './WorkSteps'
import { isFocusLost } from '../lib/focusKeeper'
import { isStepsCancelled, withSteps } from '../lib/stepCompletion'
import { baseAfterLostReply } from '../lib/editChanges'
import type { CreateSubTaskInput, PublicUser, SubTask, Todo, UpdateSubTaskInput } from '../types'
import { getDueDateColor, toDateKey } from '../lib/dueDate'
import { collapseOnBlur, revealAboveAddBar } from '../lib/addBar'
import { type createSubtaskQueue, useSubtaskQueue } from '../hooks/useSubtaskQueue'
import { FailedAdds } from './FailedAdds'
import { dropPositionOf, moveIdTo, type DropPosition } from '../lib/reorder'
import {
  ITEM_REPEAT_OPTIONS,
  MONTH_DAY_OPTIONS,
  WEEKDAY_OPTIONS,
  MONTH_OPTIONS,
  checklistBadgeText,
  isDueByToday,
  itemPeriodText,
  repeatChoiceOf,
  repeatDayOf,
  repeatFields,
  repeatLabel,
  repeatTitle,
  splitYearlyDay,
  summarizeChecklist,
  yearlyDayOfDate,
  yearlyDayValue,
  type ItemRepeatChoice
} from '../lib/todoList'
import { dataInk, textOnFill } from '../lib/theme'
import { confirmAction } from '../lib/confirm'
import { useDraftGuard } from '../hooks/useDraftGuard'

// ToDoリスト（中の項目をチェックして使うタスク。期限はなしでもよい）の中身。項目＝サブタスク。
// 繰り返しの項目は周期が変わると未チェックに戻り、繰り返さない項目はチェックすると「済み」に移る。

interface Props {
  addQueue?: ReturnType<typeof createSubtaskQueue>
  stepStore: ReturnType<typeof useSteps>
  viewer?: string | null
  todo: Todo
  /** このタスクのサブタスク（並び順どおり） */
  items: SubTask[]
  users: PublicUser[]
  disabled?: boolean
  /** 「ToDoリスト」の画面のように見出しを外に出すときは、見出しと説明を省く */
  compact?: boolean
  /** 項目を追加する名前の欄（詳細の画面が、離れた所からここへ移るときに使う） */
  addInputRef?: React.RefObject<HTMLTextAreaElement>
  onItemsChange: (update: (previous: SubTask[]) => SubTask[]) => void
  /** 削除（元に戻す付き）は詳細画面の処理をそのまま使う。消したら true、やめたときと失敗したときは false */
  onDelete: (id: string) => Promise<boolean>
  onShowToast: (message: string, type?: 'success' | 'error') => void
}

type Group = 'repeat' | 'open' | 'done'

/** 済んだやることは、この日数を過ぎたら「それより前」に畳む */
const RECENT_DONE_DAYS = 7

function groupOf(item: SubTask): Group {
  if (item.recurrence) return 'repeat'
  return item.done ? 'done' : 'open'
}

function formatCheckedAt(iso: string | null): string | null {
  if (!iso) return null
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return null
  return `${date.getMonth() + 1}/${date.getDate()} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

function completedKeyOf(iso: string | null | undefined): string | null {
  if (!iso) return null
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? null : toDateKey(date)
}

/** やることの表示順。期限が過ぎたものを上に（期限の早い順）、ほかは並び順どおり */
function orderOpenItems(items: SubTask[], todayKey: string): SubTask[] {
  const overdue = items
    .filter((item) => item.due_date != null && item.due_date.slice(0, 10) < todayKey)
    .sort((a, b) => (a.due_date ?? '').localeCompare(b.due_date ?? ''))
  const overdueIds = new Set(overdue.map((item) => item.id))
  return [...overdue, ...items.filter((item) => !overdueIds.has(item.id))]
}

/** 期限が過ぎたものは期限の順に並ぶので、期限が違うものとは入れ替えられない（並び順を変えても見た目が動かない） */
function dueBlockOf(item: SubTask, todayKey: string): string {
  const due = item.due_date?.slice(0, 10) ?? ''
  return !item.recurrence && due && due < todayKey ? due : ''
}

export function TodoChecklist({ addQueue, stepStore, viewer, todo, items: savedItems, users, disabled = false, compact = false, addInputRef, onItemsChange, onDelete, onShowToast }: Props): React.JSX.Element {
  const [title, setTitle] = useState('')
  const [repeat, setRepeat] = useState<ItemRepeatChoice>('')
  const [repeatDay, setRepeatDay] = useState<number | null>(null)
  const [startDate, setStartDate] = useState('')
  const [dueDate, setDueDate] = useState('')
  const [assigneeId, setAssigneeId] = useState<string>(todo.assignee_id ?? '')
  const lastSelection = useRef({ repeat, repeatDay, assigneeId })
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editorDirty, setEditorDirty] = useState(false)
  // 編集中の項目を、ほかの人がチェックしたり、繰り返しを変えたり、消したりしても、書いた文が消えないように、閉じるまで元の場所に残す
  const edited = useRef<{ item: SubTask; index: number; group: Group; doneAt: string | null | undefined } | null>(null)
  if (edited.current?.item.id !== editingId) edited.current = null
  const editedIndex = savedItems.findIndex((item) => item.id === editingId)
  if (editedIndex >= 0) {
    const item = savedItems[editedIndex]
    edited.current = { group: groupOf(item), doneAt: item.completed_at, ...edited.current, item, index: editedIndex }
  }
  const latestItems = useRef(savedItems)
  latestItems.current = savedItems
  const removed = editedIndex < 0 ? edited.current : null
  const items = removed ? [...savedItems.slice(0, removed.index), removed.item, ...savedItems.slice(removed.index)] : savedItems
  const shownGroupOf = (item: SubTask): Group => item.id === editingId && edited.current ? edited.current.group : groupOf(item)
  const shownDoneAt = (item: SubTask): string | null | undefined => item.id === editingId && edited.current ? edited.current.doneAt : item.completed_at
  const deletingId = useRef<string | null>(null)
  // 消すのをやめたり失敗したりしたときに、書いた文が残るよう、編集の欄は消し終えてから閉じる
  const deleteEdited = async (id: string): Promise<void> => {
    if (deletingId.current) return
    deletingId.current = id
    try {
      if (removed || await onDelete(id)) setEditingId((current) => current === id ? null : current)
    } finally {
      deletingId.current = null
    }
  }
  useEffect(() => {
    if (removed && deletingId.current !== removed.item.id) onShowToast(`編集中の項目「${removed.item.title}」は、ほかの人が削除しました。入力は、編集を閉じるまで残しています`, 'error')
  }, [Boolean(removed)])
  const sectionRef = useRef<HTMLElement>(null)
  // 行が作り直されたり別のまとまりへ移ったりしたあと、キーの位置を戻す所
  const [returnTo, setReturnTo] = useState<{ id: string; selector: string } | null>(null)
  useEffect(() => {
    if (!returnTo) return
    if (isFocusLost()) sectionRef.current?.querySelector<HTMLElement>(`[data-item-row="${CSS.escape(returnTo.id)}"] ${returnTo.selector}`)?.focus({ preventScroll: true })
    setReturnTo(null)
  }, [returnTo])
  const closeEditor = (id: string): void => {
    setEditingId((current) => current === id ? null : current)
    setReturnTo({ id, selector: 'button' })
  }
  const changeEditor = async (id: string | null): Promise<void> => {
    if (editorDirty && !(await confirmAction('編集中の項目の変更を破棄しますか？', {
      confirmLabel: '破棄する', cancelLabel: '編集を続ける', danger: true
    }))) return
    if (id === null && editingId) closeEditor(editingId)
    else setEditingId(id)
  }
  const [pendingIds, setPendingIds] = useState<Set<string>>(() => new Set())
  const [reordering, setReordering] = useState(false)
  const [dragging, setDragging] = useState<{ id: string; group: Group } | null>(null)
  const [dropTarget, setDropTarget] = useState<{ id: string; position: DropPosition } | null>(null)
  const [showOldDone, setShowOldDone] = useState(false)
  /** 追加の欄に繰り返しや期限も出しているか。ふだんは名前の1行だけにして、書き始めたら開く */
  const [barOpen, setBarOpen] = useState(false)
  const barRef = useRef<HTMLFormElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const ownInputRef = useRef<HTMLTextAreaElement>(null)
  const inputRef = addInputRef ?? ownInputRef
  const [addedId, setAddedId] = useState<string | null>(null)
  const [clearing, setClearing] = useState(false)
  const { enqueue, pending, failures, dismissFailure } = useSubtaskQueue(todo.id, (created) => {
    // 同期の通知で、追加した項目が先に届いていることもある
    onItemsChange((previous) => previous.some((item) => item.id === created.id) ? previous : [...previous, created])
    setAddedId(created.id)
  }, onShowToast, addQueue)
  const hasDraft = Boolean(title.trim() || startDate || dueDate)
    || repeat !== lastSelection.current.repeat || repeatDay !== lastSelection.current.repeatDay || assigneeId !== lastSelection.current.assigneeId
  useDraftGuard(hasDraft || (!addQueue && (pending || failures.length > 0)))
  const activeUsers = users.filter((user) => user.is_active === 1 || user.id === assigneeId)

  const todayKey = toDateKey(new Date())
  const recentLimit = new Date()
  recentLimit.setDate(recentLimit.getDate() - RECENT_DONE_DAYS)
  const recentLimitKey = toDateKey(recentLimit)

  const summary = summarizeChecklist(savedItems, todayKey)
  const repeatItems = items.filter((item) => shownGroupOf(item) === 'repeat')
  const openItems = orderOpenItems(items.filter((item) => shownGroupOf(item) === 'open'), todayKey)
  // 済みは新しく済んだものから。しばらく前に済んだものは畳んでおく
  const doneItems = items.filter((item) => shownGroupOf(item) === 'done')
    .sort((a, b) => (shownDoneAt(b) ?? '').localeCompare(shownDoneAt(a) ?? ''))
  const isRecent = (item: SubTask): boolean => (completedKeyOf(shownDoneAt(item)) ?? '') >= recentLimitKey
  const recentDone = doneItems.filter(isRecent)
  const oldDone = doneItems.filter((item) => !isRecent(item))

  const replaceItem = (updated: SubTask): void => {
    onItemsChange((previous) => previous.map((item) => item.id === updated.id ? updated : item))
  }

  const update = async (item: SubTask, data: UpdateSubTaskInput, failure: string): Promise<boolean> => {
    if (pendingIds.has(item.id)) return false
    setPendingIds((previous) => new Set(previous).add(item.id))
    try {
      replaceItem(await window.api.subtaskUpdate(item.id, await withSteps(todo.id, item.id, data)))
      return true
    } catch (error) {
      if (!isStepsCancelled(error)) onShowToast(error instanceof Error ? error.message : failure, 'error')
      return false
    } finally {
      setPendingIds((previous) => {
        const next = new Set(previous)
        next.delete(item.id)
        return next
      })
    }
  }

  const toggle = async (item: SubTask): Promise<void> => {
    // チェックした項目は「済み」へ移るので、続けてチェックできるように次の項目へ進む
    const group = displayedOf(groupOf(item)).filter((candidate) => candidate.id !== editingId)
    const index = group.findIndex((candidate) => candidate.id === item.id)
    const next = groupOf(item) === 'open' ? group[index + 1] ?? group[index - 1] : undefined
    if (await update(item, { done: !item.done, expected_values: { done: Boolean(item.done) } }, '項目を更新できませんでした')) {
      setReturnTo({ id: (next ?? item).id, selector: 'input[type="checkbox"]' })
    }
  }

  const displayedOf = (group: Group): SubTask[] => group === 'repeat' ? repeatItems : group === 'open' ? openItems : doneItems

  /** あるまとまりの並びを変える。ほかのまとまりの項目の位置はそのまま */
  const reorderGroup = async (groupIds: string[]): Promise<void> => {
    if (reordering) return
    // 編集中で残しているだけの、もう消された項目は送らない
    const byId = new Map(savedItems.map((item) => [item.id, item]))
    const ids = groupIds.filter((id) => byId.has(id))
    const ordered = savedItems.map((item) => item.id)
    const positions = ordered.flatMap((id, index) => ids.includes(id) ? [index] : [])
    positions.forEach((position, index) => { ordered[position] = ids[index] })
    if (ordered.every((id, index) => id === savedItems[index].id)) return
    const previous = savedItems
    onItemsChange(() => ordered.map((id, index) => ({ ...byId.get(id)!, sort_order: index })))
    setReordering(true)
    try {
      await window.api.subtaskReorder(todo.id, ordered)
    } catch (error) {
      onItemsChange(() => previous)
      onShowToast(error instanceof Error ? error.message : '並べ替えできませんでした', 'error')
    } finally {
      setReordering(false)
    }
  }

  const canPlace = (item: SubTask, target: SubTask | undefined): boolean => Boolean(target) && dueBlockOf(item, todayKey) === dueBlockOf(target!, todayKey)

  // 同じまとまりの中で、となりの項目と入れ替える（編集欄の ↑↓）
  const move = (item: SubTask, direction: -1 | 1): void => {
    const ids = displayedOf(groupOf(item)).map((candidate) => candidate.id)
    const from = ids.indexOf(item.id)
    const to = from + direction
    if (from < 0 || to < 0 || to >= ids.length || !canPlace(item, displayedOf(groupOf(item))[to])) return
    ;[ids[from], ids[to]] = [ids[to], ids[from]]
    void reorderGroup(ids)
  }

  // ドラッグした項目を、落とした項目の前か後ろへ動かしたときの並び（同じまとまりの中だけ）。並びが変わらないときは null
  const droppedIds = (target: SubTask, position: DropPosition): string[] | null => {
    if (!dragging || dragging.group !== groupOf(target)) return null
    const shown = displayedOf(dragging.group)
    const ids = moveIdTo(shown.map((item) => item.id), dragging.id, target.id, position)
    const blocks = new Map(shown.map((item) => [item.id, dueBlockOf(item, todayKey)]))
    return ids?.every((id, index) => blocks.get(id) === blocks.get(shown[index].id)) ? ids : null
  }

  const dropOn = (target: SubTask, position: DropPosition): void => {
    const ids = droppedIds(target, position)
    if (ids) void reorderGroup(ids)
  }

  const add = (): void => {
    const titles = title.split(/\r?\n/).map((value) => value.trim()).filter(Boolean)
    if (titles.length === 0 || disabled) return
    if (repeat === '' && startDate && dueDate && startDate > dueDate) {
      onShowToast('開始日は期限以前にしてください', 'error')
      return
    }
    enqueue(titles.map((itemTitle) => ({
      title: itemTitle,
      assignee_id: users.length > 0 ? assigneeId || null : null,
      // 繰り返す項目には日付を持たせない（ガントに毎日のバーが並ぶため）
      start_date: repeat === '' ? startDate || null : null,
      due_date: repeat === '' ? dueDate || null : null,
      ...repeatFields(repeat, repeatDay)
    })))
    // 送った時点で空ける。返事を待つあいだに入力した次の項目を消さない
    lastSelection.current = { repeat, repeatDay, assigneeId }
    setTitle('')
    setStartDate('')
    setDueDate('')
    inputRef.current?.focus({ preventScroll: true })
  }

  const restore = (input: CreateSubTaskInput): boolean => {
    if (hasDraft || disabled) {
      onShowToast('入力中の項目を追加するか、変更を戻してから復元してください', 'error')
      return false
    }
    setTitle(input.title)
    setAssigneeId(input.assignee_id ?? '')
    setStartDate(input.start_date ?? '')
    setDueDate(input.due_date ?? '')
    setRepeat(repeatChoiceOf({ recurrence: input.recurrence ?? null, recurrence_workdays: input.recurrence_workdays ?? 0 }))
    setRepeatDay(input.recurrence_day ?? null)
    inputRef.current?.focus({ preventScroll: true })
    return true
  }

  // 続けて足しているあいだは、足した項目が追加の欄の後ろや画面の外に隠れないようにする
  useEffect(() => {
    if (!addedId || !barRef.current?.contains(document.activeElement)) return
    revealAboveAddBar(listRef.current?.querySelector(`[data-item-row="${CSS.escape(addedId)}"]`), barRef.current)
  }, [addedId])

  const clearOldDone = async (): Promise<void> => {
    // 編集中の項目（ほかの人がチェックを外したり削除したりして、「済み」に残しているだけのものもある）は消さない
    const old = oldDone.filter((item) => item.done && item.id !== editingId)
    if (clearing) return
    if (old.length === 0) { onShowToast('編集中の項目のほかに、削除するものはありません', 'error'); return }
    if (!(await confirmAction(`${RECENT_DONE_DAYS}日より前に済んだやること ${old.length}件を削除しますか？\n報告タブの「期間中に済んだやること」にも出なくなります。チェックリストの手順はリスト直下に残ります。元には戻せません。`, { confirmLabel: '削除する', danger: true }))) return
    setClearing(true)
    const removed: string[] = []
    try {
      for (const item of old) {
        // 確かめているあいだに、ほかの人が「やること」へ戻した項目や、消した項目は飛ばす
        const now = latestItems.current.find((candidate) => candidate.id === item.id)
        if (!now?.done || now.completed_at !== item.completed_at) continue
        await window.api.subtaskDelete(item.id)
        removed.push(item.id)
      }
      onShowToast(`済んだやること ${removed.length}件を削除しました${removed.length < old.length ? `。ほかの人が変えた${old.length - removed.length}件は、そのままです` : ''}`)
    } catch (error) {
      onShowToast(error instanceof Error ? error.message : '済んだやることを削除できませんでした', 'error')
    } finally {
      if (removed.length > 0) onItemsChange((previous) => previous.filter((item) => !removed.includes(item.id)))
      setClearing(false)
    }
  }

  const renderItem = (item: SubTask, index: number, groupItems: SubTask[]): React.JSX.Element => {
    if (editingId === item.id) {
      // ほかの人の変更で別のまとまりへ移った項目は、編集を閉じるまで動かさない
      const movable = !removed && groupOf(item) !== 'done' && shownGroupOf(item) === groupOf(item)
      return (
        <ItemEditor
          key={item.id}
          item={item}
          users={users}
          canMoveUp={movable && canPlace(item, groupItems[index - 1])}
          canMoveDown={movable && canPlace(item, groupItems[index + 1])}
          onMove={(direction) => move(item, direction)}
          onDirtyChange={setEditorDirty}
          onCancel={() => void changeEditor(null)}
          onSave={(data) => update(item, data, '項目を保存できませんでした')}
          onSaved={() => closeEditor(item.id)}
          onDelete={() => void deleteEdited(item.id)}
          onShowToast={onShowToast}
        />
      )
    }
    const group = groupOf(item)
    const draggable = group !== 'done' && !disabled && !reordering && groupItems.length > 1
    return (
      <div
        key={item.id}
        data-item-row={item.id}
        draggable={draggable}
        onDragStart={(event) => {
          event.dataTransfer.effectAllowed = 'move'
          event.dataTransfer.setData('text/plain', item.id)
          setDragging({ id: item.id, group })
        }}
        onDragOver={(event) => {
          if (!dragging || dragging.group !== group) return
          event.preventDefault()
          const position = dropPositionOf(event.clientY, event.currentTarget.getBoundingClientRect())
          const changes = droppedIds(item, position) != null
          event.dataTransfer.dropEffect = changes ? 'move' : 'none'
          if (!changes) {
            if (dropTarget?.id === item.id) setDropTarget(null)
            return
          }
          if (dropTarget?.id !== item.id || dropTarget.position !== position) setDropTarget({ id: item.id, position })
        }}
        onDragLeave={(event) => {
          if (dropTarget?.id === item.id && !event.currentTarget.contains(event.relatedTarget as Node | null)) setDropTarget(null)
        }}
        onDrop={(event) => {
          event.preventDefault()
          dropOn(item, dropPositionOf(event.clientY, event.currentTarget.getBoundingClientRect()))
          setDropTarget(null)
        }}
        onDragEnd={() => { setDragging(null); setDropTarget(null) }}
        style={{
          position: 'relative',
          paddingTop: 2,
          opacity: dragging?.id === item.id ? 0.4 : 1
        }}
      >
        {dropTarget?.id === item.id && (
          // 落とす位置の線（上半分なら前、下半分なら後ろ）
          <div aria-hidden="true" style={{ position: 'absolute', left: 0, right: 0, [dropTarget.position === 'before' ? 'top' : 'bottom']: -1, height: 2, borderRadius: 2, background: 'var(--indigo-500)', pointerEvents: 'none', zIndex: 1 }} />
        )}
        <ItemRow
          item={item}
          listAssigneeId={todo.assignee_id}
          todayKey={todayKey}
          steps={<StepButton store={stepStore} todo={todo} childrenList={items} sub={item.id} viewer={viewer} compact />}
          draggable={draggable}
          disabled={disabled}
          pending={pendingIds.has(item.id)}
          onToggle={() => void toggle(item)}
          onEdit={() => void changeEditor(item.id)}
        />
      </div>
    )
  }

  return (
    <section ref={sectionRef}>
      {stepStore.byTodo.get(todo.id)?.some(step => !step.subtask_id) && (
        <div className="flow-row">
          削除した項目の手順
          <StepButton store={stepStore} todo={todo} childrenList={items} viewer={viewer} />
        </div>
      )}
      {!compact && (
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, fontSize: 'var(--font-control)', color: 'var(--checklist-title, var(--text-subtle))', fontWeight: 700, marginBottom: 8, letterSpacing: '0.05em' }}>
          ToDoリスト
          <span style={{ letterSpacing: 0, color: 'var(--indigo-300)', fontWeight: 700 }}>{checklistBadgeText(summary)}</span>
        </div>
      )}
      <div style={{ background: 'var(--checklist-surface, var(--slate-800))', border: '1px solid var(--checklist-line, transparent)', borderRadius: 10, padding: 12, display: 'flex', flexDirection: 'column', gap: 10, ['--add-bar-background' as string]: 'var(--checklist-surface, var(--slate-800))' }}>
        {!compact && (
          <div style={{ fontSize: 'var(--font-caption)', color: 'var(--slate-400)', lineHeight: 1.5 }}>
            繰り返しの項目は決めた日が来ると未チェックに戻り、繰り返さない項目はチェックすると「済み」に移ります。☑＋ から手順を追加できます。項目名か ✎ を押すと編集、⠿ をドラッグすると並べ替えられます。
          </div>
        )}

        <div ref={listRef} className="hakobi-add-area" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {repeatItems.length > 0 && (
            <ItemGroup label="繰り返し" note={!compact && summary.repeatTotal > 0 ? `今回 ${summary.repeatDone}/${summary.repeatTotal} 済み` : undefined}>
              {repeatItems.map((item, index) => renderItem(item, index, repeatItems))}
            </ItemGroup>
          )}
          {openItems.length > 0 && (
            <ItemGroup label="やること" note={compact ? (summary.todayCount > 0 ? `今日やる ${summary.todayCount}件` : undefined) : `${openItems.length}件${summary.todayCount > 0 ? `（今日やる ${summary.todayCount}件）` : ''}`}>
              {openItems.map((item, index) => renderItem(item, index, openItems))}
            </ItemGroup>
          )}
          {items.length === 0 && (
            <div style={{ fontSize: 'var(--font-control)', color: 'var(--text-subtle)' }}>まだ項目がありません。下の欄から追加してください。</div>
          )}
          {/* 項目が多くても下まで送らずに足せるよう、この欄は画面の下の端に留まる。繰り返しや期限の欄は、書き始めたら開く */}
          <form
            ref={barRef}
            className="hakobi-add-bar"
            data-loose={dragging ? '' : undefined}
            aria-busy={pending}
            onSubmit={(event) => { event.preventDefault(); add() }}
            onFocus={() => setBarOpen(true)}
            onBlur={(event) => collapseOnBlur(event, () => setBarOpen(false))}
          >
            <div style={{ display: 'flex', gap: 6, alignItems: 'flex-start' }}>
              <textarea
                ref={inputRef}
                value={title}
                disabled={disabled}
                onChange={(event) => setTitle(event.target.value)}
                onKeyDown={(event) => {
                  // Enter で追加、Shift+Enter で改行（複数行は1行ずつ追加）。日本語変換の確定の Enter では追加しない
                  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
                    event.preventDefault()
                    if (!event.repeat) event.currentTarget.form?.requestSubmit()
                  }
                }}
                aria-label="追加する項目"
                title="Enterで追加・Shift+Enterで改行（複数行は1行ずつ追加します）"
                placeholder={barOpen && items.length === 0 ? '例: メール確認（下で「毎日」を選ぶ）／ 見積もりを送る' : '＋ 項目を追加'}
                rows={barOpen && title.includes('\n') ? Math.min(6, title.split('\n').length + 1) : 1}
                style={{ ...inputStyle, flex: 1, minWidth: 0 }}
              />
              {barOpen && (
                <button type="submit" disabled={!title.trim() || disabled} style={buttonStyle(title.trim() && !disabled ? 'var(--blue-600)' : 'var(--slate-800)', title.trim() && !disabled ? 'var(--on-fill-white)' : 'var(--slate-500)')}>
                  追加
                </button>
              )}
            </div>
            {barOpen && (
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 'var(--font-caption)', color: 'var(--slate-400)' }}>
                <RepeatPicker
                  choice={repeat}
                  day={repeatDay}
                  onChange={(choice, day) => { setRepeat(choice); setRepeatDay(day) }}
                  labelPrefix="追加する項目の"
                />
                {repeat === '' && (
                  <>
                    <StartPicker value={startDate} onChange={setStartDate} label="追加する項目の開始日" />
                    <DuePicker start={startDate} value={dueDate} onChange={setDueDate} label="追加する項目の期限" />
                  </>
                )}
                {users.length > 0 && (
                  <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    担当
                    <select value={assigneeId} onChange={(event) => setAssigneeId(event.target.value)} aria-label="追加する項目の担当" style={smallInputStyle}>
                      <option value="">担当なし</option>
                      {activeUsers.map((user) => <option key={user.id} value={user.id}>{user.display_name}</option>)}
                    </select>
                  </label>
                )}
              </div>
            )}
            <FailedAdds failures={failures} onDismiss={dismissFailure} onRestore={restore} />
          </form>
        </div>
        {doneItems.length > 0 && (
          <details>
            <summary style={{ cursor: 'pointer', fontSize: 'var(--font-control)', color: 'var(--slate-400)', padding: '2px 0' }}>
              済み {recentDone.length}件{oldDone.length > 0 ? `（ほかに ${RECENT_DONE_DAYS}日より前 ${oldDone.length}件）` : ''}
            </summary>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2, paddingTop: 6 }}>
              {recentDone.map((item, index) => renderItem(item, index, recentDone))}
              {recentDone.length === 0 && <div style={{ fontSize: 'var(--font-caption)', color: 'var(--text-subtle)' }}>この{RECENT_DONE_DAYS}日に済んだやることはありません。</div>}
              {oldDone.length > 0 && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', paddingTop: 4, fontSize: 'var(--font-caption)', color: 'var(--text-subtle)' }}>
                  {RECENT_DONE_DAYS}日より前に済んだもの {oldDone.length}件
                  <button onClick={() => setShowOldDone((open) => !open)} style={linkButtonStyle}>{showOldDone ? '隠す' : '表示する'}</button>
                  <button onClick={() => void clearOldDone()} disabled={clearing} style={{ ...linkButtonStyle, color: 'var(--red-300)' }}>{clearing ? '削除中…' : 'まとめて削除'}</button>
                </div>
              )}
              {showOldDone && oldDone.map((item, index) => renderItem(item, index, oldDone))}
            </div>
          </details>
        )}
      </div>
    </section>
  )
}

/** 繰り返しの選択と、毎週の曜日・毎月の日付・毎年の月日 */
function RepeatPicker({ choice, day, onChange, labelPrefix }: {
  choice: ItemRepeatChoice
  day: number | null
  onChange: (choice: ItemRepeatChoice, day: number | null) => void
  labelPrefix: string
}): React.JSX.Element {
  const effectiveDay = repeatDayOf(choice, day)
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
      <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
        繰り返し
        <select
          value={choice}
          onChange={(event) => {
            const next = event.target.value as ItemRepeatChoice
            // 毎年は今日の月日から始める（1月1日だと、選んだあと月日を探して直す手間が増える）
            onChange(next, next === 'yearly' ? yearlyDayOfDate() : repeatDayOf(next, null))
          }}
          aria-label={`${labelPrefix}繰り返し`}
          style={smallInputStyle}
        >
          {ITEM_REPEAT_OPTIONS.map((option) => <option key={option.value} value={option.value} title={option.title}>{option.label}</option>)}
        </select>
      </label>
      {choice === 'weekly' && (
        <select
          value={effectiveDay ?? 1}
          onChange={(event) => onChange(choice, Number(event.target.value))}
          aria-label={`${labelPrefix}戻る曜日`}
          title="この曜日に未チェックに戻ります"
          style={smallInputStyle}
        >
          {WEEKDAY_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}曜</option>)}
        </select>
      )}
      {choice === 'monthly' && (
        <select
          value={effectiveDay ?? 1}
          onChange={(event) => onChange(choice, Number(event.target.value))}
          aria-label={`${labelPrefix}戻る日`}
          title="この日に未チェックに戻ります（その日がない月は末日）"
          style={smallInputStyle}
        >
          {MONTH_DAY_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      )}
      {choice === 'yearly' && effectiveDay != null && (
        <>
          <select
            value={splitYearlyDay(effectiveDay).month}
            onChange={(event) => onChange(choice, yearlyDayValue(Number(event.target.value), splitYearlyDay(effectiveDay).day))}
            aria-label={`${labelPrefix}戻る月`}
            title="この月日に未チェックに戻ります"
            style={smallInputStyle}
          >
            {MONTH_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
          <select
            value={splitYearlyDay(effectiveDay).day}
            onChange={(event) => onChange(choice, yearlyDayValue(splitYearlyDay(effectiveDay).month, Number(event.target.value)))}
            aria-label={`${labelPrefix}戻る日`}
            title="この月日に未チェックに戻ります（その日がない年は月末）"
            style={smallInputStyle}
          >
            {Array.from({ length: 31 }, (_, index) => index + 1).map((value) => <option key={value} value={value}>{value}日</option>)}
          </select>
        </>
      )}
    </span>
  )
}

function ItemGroup({ label, note, children }: { label: string; note?: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, fontSize: 'var(--font-caption)', color: 'var(--text-subtle)', fontWeight: 700, paddingBottom: 2 }}>
        {label}
        {note && <span style={{ fontWeight: 400 }}>{note}</span>}
      </div>
      {children}
    </div>
  )
}

function ItemRow({ steps, item, listAssigneeId, todayKey, draggable, disabled, pending, onToggle, onEdit }: {
  item: SubTask
  /** リストの担当。項目の担当が同じなら名前を出さない */
  listAssigneeId: string | null
  todayKey: string
  steps: React.ReactNode
  draggable: boolean
  disabled: boolean
  /** 保存中。無効にはしない（フォーカスが外れ、続けてチェックできない） */
  pending: boolean
  onToggle: () => void
  onEdit: () => void
}): React.JSX.Element {
  const done = Boolean(item.done)
  const repeat = repeatLabel(item)
  const dueColor = done ? '' : getDueDateColor(item.due_date)
  const overdue = !done && !item.recurrence && item.due_date != null && item.due_date.slice(0, 10) < todayKey
  const period = itemPeriodText(item)
  const notStarted = !done && item.start_date != null && item.start_date.slice(0, 10) > todayKey
  const checkedAt = done ? formatCheckedAt(item.completed_at) : null
  return (
    <div className="hakobi-checklist-row" style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, padding: '5px 6px', borderRadius: 8, background: done ? 'transparent' : overdue ? 'color-mix(in srgb, var(--red-950) 40%, transparent)' : 'color-mix(in srgb, var(--slate-900) 50.2%, transparent)' }}>
      <span
        aria-hidden="true"
        title={draggable ? 'ドラッグして並べ替え' : undefined}
        style={{ width: 10, flexShrink: 0, color: draggable ? 'var(--slate-600)' : 'transparent', cursor: draggable ? 'grab' : 'default', fontSize: 'var(--font-control)', userSelect: 'none' }}
      >
        ⠿
      </span>
      <input
        type="checkbox"
        checked={done}
        disabled={disabled}
        aria-disabled={pending || undefined}
        aria-busy={pending || undefined}
        onChange={() => { if (!pending) onToggle() }}
        aria-label={`${item.title}を${done ? '未チェックに戻す' : 'チェックする'}`}
        style={{ width: 18, height: 18, accentColor: 'var(--green-500)', cursor: disabled ? 'default' : pending ? 'progress' : 'pointer', opacity: pending ? 0.6 : 1, flexShrink: 0, margin: 3 }}
      />
      <button
        onClick={onEdit}
        title="押すと編集できます"
        style={{ flex: 1, minWidth: 0, background: 'none', border: 'none', padding: 0, textAlign: 'left', cursor: 'pointer', color: done ? 'var(--slate-500)' : 'var(--slate-200)', textDecoration: done ? 'line-through' : 'none', fontSize: 'var(--font-control)', flexBasis: '7em', overflowWrap: 'anywhere' }}
      >
        {item.title}
      </button>
      {steps}
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0, fontSize: 'var(--font-caption)' }}>
        {item.assignee_name && item.assignee_id !== listAssigneeId && <span style={{ color: dataInk(item.assignee_color ?? 'var(--slate-400)') }}>{item.assignee_name}</span>}
        {period && (
          <span style={{ color: dueColor || (notStarted ? 'var(--text-subtle)' : 'var(--text-subtle)'), fontWeight: dueColor ? 700 : 400 }} title={notStarted ? '開始日が来たら「予定」の「今日のToDo」に出ます' : undefined}>
            {overdue ? `${period}（過ぎています）` : period}
          </span>
        )}
        {checkedAt && <span style={{ color: 'var(--green-400)' }} title="チェックした日時">✓ {checkedAt}</span>}
        {repeat && <span title={repeatTitle(item)} style={repeatChipStyle}>{repeat}</span>}
        <button
          onClick={onEdit}
          className="hakobi-checklist-edit"
          aria-label={`${item.title}を編集`}
          title="編集（名前・繰り返し・期限・メモ・並べ替え・削除など）"
          style={{ background: 'none', border: 'none', padding: '2px 4px', minWidth: 26, minHeight: 26, borderRadius: 6, color: 'var(--text-subtle)', cursor: 'pointer', fontSize: 'var(--font-control)' }}
        >
          ✎
        </button>
      </span>
    </div>
  )
}

/**
 * ほかの画面（計画の「今日のToDo」・タスク一覧の展開）で使う、チェックだけできる小さな行。
 * 名前を押すと、その ToDoリストの詳細を開く。
 */
export function QuickCheckItem({ steps, item, pending, todayKey, listTitle, onToggle, onOpen }: {
  item: SubTask
  steps?: React.ReactNode
  pending: boolean
  todayKey: string
  /** どの ToDoリストの項目か（ツールチップ用） */
  listTitle?: string
  onToggle: () => void
  /** 名前を押したときに開く。渡さなければ、名前を押してもチェックする */
  onOpen?: () => void
}): React.JSX.Element {
  const id = useId()
  const nameStyle: React.CSSProperties = { flex: 1, minWidth: 0, background: 'none', border: 'none', padding: 0, textAlign: 'left', cursor: 'pointer', color: item.done ? 'var(--slate-500)' : 'var(--slate-200)', textDecoration: item.done ? 'line-through' : 'none', fontSize: 'var(--font-control)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }
  const done = Boolean(item.done)
  const repeat = repeatLabel(item)
  const overdue = !done && isDueByToday(item, todayKey) && (item.due_date ?? '').slice(0, 10) < todayKey
  const dueColor = done ? '' : getDueDateColor(item.due_date)
  const period = itemPeriodText(item)
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 7, padding: '3px 2px', minWidth: 0 }}>
      <input
        id={id}
        type="checkbox"
        checked={done}
        // 保存中も無効にはしない（無効にするとフォーカスが外れ、キーボードで続けてチェックできなかった）。保存中の操作は受け付けない
        aria-disabled={pending || undefined}
        aria-busy={pending || undefined}
        data-quick-check-id={item.id}
        onChange={() => {
          if (pending) return
          onToggle()
          // 並びが変わって行が作り直されても、同じ項目のチェックボックスへフォーカスを戻す
          window.requestAnimationFrame(() => {
            if (!isFocusLost()) return
            document.querySelector<HTMLElement>(`[data-quick-check-id="${CSS.escape(item.id)}"]`)?.focus({ preventScroll: true })
          })
        }}
        onClick={(event) => event.stopPropagation()}
        aria-label={`${item.title}を${done ? '未チェックに戻す' : 'チェックする'}`}
        style={{ width: 18, height: 18, accentColor: 'var(--green-500)', cursor: pending ? 'progress' : 'pointer', flexShrink: 0, margin: 3, opacity: pending ? 0.6 : 1 }}
      />
      {onOpen ? (
        <button
          onClick={(event) => { event.stopPropagation(); onOpen() }}
          title={listTitle ? `「${listTitle}」を開く` : 'ToDoリストを開く'}
          style={nameStyle}
        >
          {item.title}
        </button>
      ) : <label htmlFor={id} title={item.title} style={nameStyle}>{item.title}</label>}
      {steps}
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flexShrink: 0, fontSize: 'var(--font-caption)' }}>
        {period && (
          <span style={{ color: dueColor || 'var(--text-subtle)', fontWeight: overdue ? 700 : 400 }}>{overdue ? '期限切れ' : period}</span>
        )}
        {repeat && <span title={repeatTitle(item)} style={{ ...repeatChipStyle, padding: '0 5px' }}>{repeat}</span>}
      </span>
    </div>
  )
}

const editableFieldsOf = (item: SubTask) => ({
  title: item.title,
  description: item.description ?? '',
  recurrence: item.recurrence ?? null,
  recurrence_workdays: item.recurrence_workdays ? 1 : 0,
  recurrence_day: item.recurrence_day ?? null,
  start_date: item.start_date?.slice(0, 10) ?? null,
  due_date: item.due_date?.slice(0, 10) ?? null,
  assignee_id: item.assignee_id ?? null
})

function ItemEditor({ item, users, canMoveUp, canMoveDown, onMove, onDirtyChange, onCancel, onSave, onSaved, onDelete, onShowToast }: {
  onDirtyChange: (value: boolean) => void
  item: SubTask
  users: PublicUser[]
  canMoveUp: boolean
  canMoveDown: boolean
  onMove: (direction: -1 | 1) => void
  onCancel: () => void
  /** 保存できたら true */
  onSave: (data: UpdateSubTaskInput) => Promise<boolean>
  onSaved: () => void
  onDelete: () => void
  onShowToast: (message: string, type?: 'success' | 'error') => void
}): React.JSX.Element {
  const [title, setTitle] = useState(item.title)
  const [repeat, setRepeat] = useState<ItemRepeatChoice>(repeatChoiceOf(item))
  const [repeatDay, setRepeatDay] = useState<number | null>(repeatDayOf(repeatChoiceOf(item), item.recurrence_day))
  const [startDate, setStartDate] = useState(item.start_date?.slice(0, 10) ?? '')
  const [dueDate, setDueDate] = useState(item.due_date?.slice(0, 10) ?? '')
  const [assigneeId, setAssigneeId] = useState(item.assignee_id ?? '')
  const [description, setDescription] = useState(item.description ?? '')
  const [saving, setSaving] = useState(false)
  // 編集を始めたときの値。ほかの人が同時に変えていたら、保存時にサーバーが気づけるように送る
  const [base, setBase] = useState(() => editableFieldsOf(item))
  /** 送ったが、保存できたか分からない変更 */
  const sent = useRef<UpdateSubTaskInput | null>(null)

  // 繰り返す項目は開始日と期限を持たない。欄には前の日付が残っているので、比べない
  const dirty = title !== base.title || description !== base.description
    || (repeat === '' && (startDate !== (base.start_date ?? '') || dueDate !== (base.due_date ?? '')))
    || assigneeId !== (base.assignee_id ?? '') || repeat !== repeatChoiceOf(base) || repeatDay !== repeatDayOf(repeatChoiceOf(base), base.recurrence_day)
  useDraftGuard(dirty)
  useEffect(() => {
    onDirtyChange(dirty)
    return () => onDirtyChange(false)
  }, [dirty, onDirtyChange])

  const written = JSON.stringify([title, description, startDate, dueDate, assigneeId, repeat, repeatDay])
  const latest = useRef(written)
  latest.current = written

  const save = async (): Promise<void> => {
    if (!title.trim()) {
      onShowToast('項目名を入力してください', 'error')
      return
    }
    if (repeat === '' && startDate && dueDate && startDate > dueDate) {
      onShowToast('開始日は期限以前にしてください', 'error')
      return
    }
    let before = base
    if (sent.current) {
      // 前の保存の返事が途切れていたら、届いていた分を変更前の値にする（自分の変更とぶつかって、何度送り直しても終わらなくなるため）
      setSaving(true)
      try {
        const now = (await window.api.subtaskGetByTodo(item.todo_id)).find((row) => row.id === item.id)
        if (now) before = baseAfterLostReply(base, sent.current, editableFieldsOf(now))
        setBase(before)
      } catch (error) {
        onShowToast(error instanceof Error ? error.message : '項目を保存できませんでした', 'error')
        return
      } finally {
        setSaving(false)
      }
    }
    const nextRepeat = repeatFields(repeat, repeatDay)
    const data: UpdateSubTaskInput = {}
    const expected: Record<string, unknown> = {}
    const change = <K extends keyof typeof before>(field: K, value: (typeof before)[K]): void => {
      if (value === before[field]) return
      ;(data as Record<string, unknown>)[field] = value
      expected[field] = before[field]
    }
    change('title', title.trim())
    change('description', description)
    change('recurrence', nextRepeat.recurrence)
    change('recurrence_workdays', nextRepeat.recurrence_workdays)
    // 既定（月曜・1日）のままなら null と同じ扱いなので、送らない
    if (nextRepeat.recurrence_day !== repeatDayOf(repeatChoiceOf(before), before.recurrence_day) || nextRepeat.recurrence !== before.recurrence) {
      change('recurrence_day', nextRepeat.recurrence_day)
    }
    // 繰り返しの項目は開始日と期限を持たない
    change('start_date', repeat === '' ? startDate || null : null)
    change('due_date', repeat === '' ? dueDate || null : null)
    if (users.length > 0) change('assignee_id', assigneeId || null)
    if (Object.keys(data).length === 0) {
      if (!sent.current) onCancel()
      else if (latest.current === written) onSaved()
      return
    }
    setSaving(true)
    sent.current = data
    const saved = await onSave({ ...data, expected_values: expected })
    setSaving(false)
    if (!saved) return
    sent.current = null
    // 応答を待つあいだに書き足していたら、閉じずに続きを書いてもらう
    if (latest.current === written) onSaved()
    else setBase({ ...before, ...data } as typeof before)
  }

  return (
    <form
      onSubmit={(event) => { event.preventDefault(); if (!saving) void save() }}
      onKeyDown={(event) => { if (event.key === 'Escape' && !event.nativeEvent.isComposing) { event.preventDefault(); event.stopPropagation(); onCancel() } }}
      style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 8, borderRadius: 8, border: '1px solid var(--slate-700)', background: 'var(--slate-900)' }}
    >
      <input
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        aria-label="項目名"
        autoFocus
        style={inputStyle}
      />
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 'var(--font-caption)', color: 'var(--slate-400)' }}>
        <RepeatPicker choice={repeat} day={repeatDay} onChange={(choice, day) => { setRepeat(choice); setRepeatDay(day) }} labelPrefix="項目の" />
        {repeat === '' && (
          <>
            <StartPicker value={startDate} onChange={setStartDate} label="項目の開始日" />
            <DuePicker start={startDate} value={dueDate} onChange={setDueDate} label="項目の期限" />
          </>
        )}
        {users.length > 0 && (
          <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            担当
            <select value={assigneeId} onChange={(event) => setAssigneeId(event.target.value)} aria-label="項目の担当" style={smallInputStyle}>
              <option value="">担当なし</option>
              {users.filter((user) => user.is_active === 1 || user.id === assigneeId).map((user) => <option key={user.id} value={user.id}>{user.display_name}</option>)}
            </select>
          </label>
        )}
      </div>
      <textarea value={description} onChange={(event) => setDescription(event.target.value)} placeholder="メモ..." aria-label="項目のメモ" rows={2} style={{ ...inputStyle, resize: 'vertical' }} />
      <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
        <button type="button" onClick={() => onMove(-1)} disabled={!canMoveUp} title="ひとつ上へ" aria-label="ひとつ上へ" style={buttonStyle('var(--slate-700)', canMoveUp ? 'var(--slate-200)' : 'var(--slate-600)')}>↑</button>
        <button type="button" onClick={() => onMove(1)} disabled={!canMoveDown} title="ひとつ下へ" aria-label="ひとつ下へ" style={buttonStyle('var(--slate-700)', canMoveDown ? 'var(--slate-200)' : 'var(--slate-600)')}>↓</button>
        <button type="button" onClick={onDelete} style={buttonStyle('var(--red-900)', 'var(--red-200)')}>削除</button>
        <span style={{ flex: 1 }} />
        <button type="button" onClick={onCancel} style={buttonStyle('var(--slate-700)')}>取消</button>
        <button type="submit" disabled={saving} style={buttonStyle('var(--blue-600)')}>{saving ? '保存中…' : '保存'}</button>
      </div>
    </form>
  )
}

const inputStyle: React.CSSProperties = {
  padding: '7px 9px',
  background: 'var(--checklist-field, var(--slate-900))',
  border: '1px solid var(--slate-700)',
  borderRadius: 6,
  color: 'var(--slate-200)',
  fontSize: 'var(--font-note)',
  outline: 'none',
  boxSizing: 'border-box'
}

const smallInputStyle: React.CSSProperties = {
  ...inputStyle,
  width: 'auto',
  fontSize: 'var(--font-control)',
  padding: '3px 6px'
}

const repeatChipStyle: React.CSSProperties = {
  color: 'var(--indigo-300)',
  border: '1px solid var(--indigo-700)',
  borderRadius: 999,
  padding: '0 7px',
  whiteSpace: 'nowrap'
}

const linkButtonStyle: React.CSSProperties = {
  background: 'none',
  border: 'none',
  padding: 0,
  color: 'var(--blue-300)',
  cursor: 'pointer',
  fontSize: 'var(--font-caption)',
  fontWeight: 700
}

function buttonStyle(background: string, color = textOnFill(background)): React.CSSProperties {
  return { padding: '5px 11px', background, border: 'none', borderRadius: 6, color, cursor: 'pointer', fontSize: 'var(--font-control)', fontWeight: 'bold', whiteSpace: 'nowrap' }
}
