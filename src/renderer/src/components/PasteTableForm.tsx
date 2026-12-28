import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Category, CreateTodoInput, PublicUser, Todo } from '../types'
import { filledButtonStyle, plainButtonStyle } from '../lib/buttonStyles'
import { toDateKey } from '../lib/dueDate'
import { MAX_TABLE_ROWS, readTableRow, withHeader, type ColumnRole, type PastedTable, type TableContext, type TableField, type TableRow } from '../lib/pasteTable'
import { CategorySelect } from './CategorySelect'
import { DateInput } from './DateInput'
import './paste-table.css'

interface Props {
  pasted: PastedTable
  users: PublicUser[]
  categories: Category[]
  userId: string | null
  /** 表に担当・カテゴリの列がないときに入れる値 */
  defaultAssigneeId: string | null
  defaultCategoryId: string
  defaultPersonal: boolean
  onCreate: (data: CreateTodoInput) => Promise<Todo>
  /** 作れた分を渡す（途中で失敗したときも、そこまでの分を渡す） */
  onCreated: (created: Todo[]) => void
  onBusy: (busy: boolean) => void
  /** 閉じたあとで失敗したとき */
  onLateError: (message: string) => void
  /** 表にせず、文字のまま名前の欄に入れる */
  onPlainText: () => void
  onCancel: () => void
  onDone: () => void
  slowNotice: React.ReactNode
}

const FIELD_LABELS: Record<TableField, string> = { title: '名前', assignee: '担当', start: '開始', due: '期限', category: 'カテゴリ' }

/** 欄ごとに直した値。直していない欄は、貼った文字から読む */
type Edits = Partial<Pick<TableRow, 'title' | 'assigneeId' | 'startDate' | 'dueDate' | 'categoryId'>>
const EDIT_OF: Record<TableField, keyof Edits> = { title: 'title', assignee: 'assigneeId', start: 'startDate', due: 'dueDate', category: 'categoryId' }

/** 貼った表を、追加する前に確かめて直す画面 */
export function PasteTableForm({ pasted, users, categories, userId, defaultAssigneeId, defaultCategoryId, defaultPersonal, onCreate, onCreated, onBusy, onLateError, onPlainText, onCancel, onDone, slowNotice }: Props): React.JSX.Element {
  const [table, setTable] = useState(pasted)
  const [edits, setEdits] = useState<Record<number, Edits>>({})
  const [excluded, setExcluded] = useState<ReadonlySet<number>>(() => new Set())
  const [added, setAdded] = useState<ReadonlySet<number>>(() => new Set())
  const [personal, setPersonal] = useState(defaultPersonal)
  const [saving, setSaving] = useState<{ done: number; total: number } | null>(null)
  const [error, setError] = useState('')
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const bodyRef = useRef<HTMLDivElement>(null)
  useEffect(() => { bodyRef.current?.querySelector<HTMLElement>('input[type="text"]')?.focus() }, [])

  const [today] = useState(() => toDateKey(new Date()))
  const context = useMemo<TableContext>(() => ({ users, categories, today }), [users, categories, today])
  const team = users.length > 0
  const first = table.headerAt + 1
  const left = table.rows.length - first
  const rows = useMemo(() => table.rows.slice(first, first + MAX_TABLE_ROWS).flatMap((cells, offset) => {
    const id = first + offset
    if (added.has(id)) return []
    const read = readTableRow(cells, table.roles, context)
    if (!table.roles.includes('assignee')) read.assigneeId = defaultAssigneeId
    if (!table.roles.includes('category')) read.categoryId = defaultCategoryId
    const edit = edits[id]
    if (!edit) return [{ id, row: read }]
    const unread = { ...read.unread }
    for (const field of Object.keys(EDIT_OF) as TableField[]) if (EDIT_OF[field] in edit) delete unread[field]
    return [{ id, row: { ...read, ...edit, unread } }]
  }), [added, context, defaultAssigneeId, defaultCategoryId, edits, first, table])

  const included = rows.filter(({ id }) => !excluded.has(id))
  const nameless = included.filter(({ row }) => !row.title.trim()).length
  const reversed = included.filter(({ row }) => isReversed(row)).length
  const unread = included.reduce((sum, { row }) => sum + Object.keys(row.unread).filter((field) => !(personal && field === 'assignee')).length, 0)
  const problem = !table.roles.includes('title') && nameless > 0 ? '「列の読み方」で、名前の列を選んでください。'
    : nameless > 0 ? `名前のない行が${nameless}件あります。入力するか、行のチェックを外してください。`
      : reversed > 0 ? `期限が開始より前の行が${reversed}件あります。直すか、行のチェックを外してください。` : ''
  const canAdd = included.length > 0 && !problem && !saving

  const change = useCallback((id: number, edit: Edits): void => setEdits((previous) => ({ ...previous, [id]: { ...previous[id], ...edit } })), [])
  const toggle = useCallback((id: number): void => setExcluded((previous) => {
    const next = new Set(previous)
    if (!next.delete(id)) next.add(id)
    return next
  }), [])

  const setRole = (column: number, role: ColumnRole): void => {
    const before = table.roles
    // 同じ役割の列は1つだけ。役割の変わった欄は、直した値ではなく新しい列から読み直す
    setTable({ ...table, roles: before.map((item, index) => index === column ? role : item === role ? null : item) })
    const changed = [role, before[column]].flatMap((field) => field ? [EDIT_OF[field]] : [])
    setEdits((previous) => Object.fromEntries(Object.entries(previous).map(([id, edit]) =>
      [id, Object.fromEntries(Object.entries(edit).filter(([key]) => !changed.includes(key as keyof Edits)))])))
  }

  const add = async (): Promise<void> => {
    if (!canAdd) return
    setSaving({ done: 0, total: included.length })
    setError('')
    onBusy(true)
    const created: Todo[] = []
    let failure = ''
    try {
      // 新しいタスクは一覧の先頭に入るので、下の行から作ると、一覧でも表と同じ順に並ぶ
      for (const { id, row } of included.slice().reverse()) {
        created.push(await onCreate({
          title: row.title.trim(),
          assignee_id: personal ? userId : row.assigneeId,
          start_date: row.startDate || null,
          due_date: row.dueDate || null,
          category_id: row.categoryId || null,
          is_personal: personal ? 1 : 0
        }))
        setAdded((previous) => new Set(previous).add(id))
        setSaving({ done: created.length, total: included.length })
      }
    } catch (cause) {
      failure = cause instanceof Error ? cause.message : '追加できませんでした'
    }
    onBusy(false)
    if (created.length > 0) onCreated(created)
    if (!failure) { onDone(); return }
    const message = `${created.length > 0 ? `${created.length}件は追加済みです。` : ''}残りの${included.length - created.length}件を追加できませんでした。${failure}`
    if (!mounted.current) { onLateError(message); return }
    setSaving(null)
    setError(message)
  }

  const headed = table.headerAt >= 0
  const columns = table.roles.flatMap((role, index) => table.rows.slice(first).some((row) => row[index]) ? [{ role, index }] : [])
  const roleOptions = (Object.keys(FIELD_LABELS) as TableField[]).filter((field) => team || field !== 'assignee')
  return (
    <form className="paste-table" onSubmit={(event) => { event.preventDefault(); void add() }}>
      <fieldset disabled={saving !== null}>
        <details className="paste-table-columns" open={pasted.headerAt < 0 || !pasted.roles.includes('title')}>
          <summary>列の読み方</summary>
          <div className="paste-table-roles">
            {columns.map(({ role, index }) => {
              const name = headed ? table.rows[table.headerAt][index] : ''
              const sample = table.rows.slice(first).find((row) => row[index])?.[index] ?? ''
              return (
                <label key={index}>
                  <span title={name || sample}>{name || `例: ${sample}`}</span>
                  <select value={role ?? ''} aria-label={`${index + 1}列目（${name || sample}）の読み方`} onChange={(event) => setRole(index, (event.target.value || null) as ColumnRole)}>
                    <option value="">取り込まない</option>
                    {roleOptions.map((field) => <option key={field} value={field}>{FIELD_LABELS[field]}</option>)}
                  </select>
                </label>
              )
            })}
          </div>
          {table.headerAt < 1 && <label className="paste-table-check"><input type="checkbox" checked={headed} onChange={(event) => setTable(withHeader(table, event.target.checked, context))} />1行目は見出し</label>}
        </details>

        {left > MAX_TABLE_ROWS && <p role="status" className="paste-table-warning">一度に追加できるのは{MAX_TABLE_ROWS}行までです。残りの{left - MAX_TABLE_ROWS}行は、追加したあとにもう一度貼ってください。</p>}
        {unread > 0 && <p role="status" className="paste-table-warning">読めなかった欄が{unread}か所あります。直すか、空のまま追加できます。</p>}

        <div ref={bodyRef} className="paste-table-rows" onKeyDown={(event) => {
          // 名前の欄の Enter で、確かめる前に全部を追加しない
          if (event.key === 'Enter' && event.target instanceof HTMLInputElement) event.preventDefault()
        }}>
          <table>
            <thead>
              <tr>
                <th><input type="checkbox" aria-label="すべての行を追加する" checked={included.length === rows.length} ref={(input) => { if (input) input.indeterminate = included.length > 0 && included.length < rows.length }}
                  onChange={(event) => setExcluded(event.target.checked ? new Set() : new Set(rows.map(({ id }) => id)))} /></th>
                <th>名前</th>
                {team && !personal && <th>担当</th>}
                <th>開始</th>
                <th>期限</th>
                <th>カテゴリ</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ id, row }) => (
                <Row key={id} id={id} row={row} included={!excluded.has(id)} showAssignee={team && !personal} users={users} categories={categories} onChange={change} onToggle={toggle} />
              ))}
            </tbody>
          </table>
        </div>

        <label className="paste-table-check">
          <input type="checkbox" checked={personal} onChange={(event) => setPersonal(event.target.checked)} />
          {team ? '全部を「自分だけ」にする（自分と管理者に表示。報告・集計の対象外）' : '全部を「自分だけ」にする（報告・集計の対象外）'}
        </label>
      </fieldset>
      {error && <div role="alert" className="paste-table-error">{error}<div>残った行はこのまま追加し直せます。応答がなかった行は、先に一覧で確かめてください。</div></div>}
      {slowNotice}
      <div className="paste-table-foot">
        {/* 一部を追加したあとは、貼り直すと二重になるので出さない */}
        {added.size === 0 && <button type="button" disabled={saving !== null} className="paste-table-plain" onClick={onPlainText} title="貼った文字をそのまま名前の欄に入れます（1行が1件になります）">表にせず、文字のまま貼る</button>}
        {problem && <span role="status">{problem}</span>}
        <button type="button" onClick={onCancel} style={plainButtonStyle}>キャンセル</button>
        <button type="submit" data-ripple="" aria-busy={saving !== null} disabled={!canAdd} style={canAdd || saving ? filledButtonStyle : { ...filledButtonStyle, background: 'var(--slate-700)', borderColor: 'var(--slate-700)', color: 'var(--slate-500)', cursor: 'not-allowed' }}>
          {saving ? `追加中… ${saving.done}/${saving.total}` : `${included.length}件を追加`}
        </button>
      </div>
    </form>
  )
}

const isReversed = (row: TableRow): boolean => Boolean(row.startDate && row.dueDate && row.startDate > row.dueDate)

interface RowProps {
  id: number
  row: TableRow
  included: boolean
  showAssignee: boolean
  users: PublicUser[]
  categories: Category[]
  onChange: (id: number, edit: Edits) => void
  onToggle: (id: number) => void
}

const sameRow = (a: TableRow, b: TableRow): boolean => a.title === b.title && a.assigneeId === b.assigneeId && a.startDate === b.startDate && a.dueDate === b.dueDate
  && a.categoryId === b.categoryId && JSON.stringify(a.unread) === JSON.stringify(b.unread)

const Row = React.memo(function Row({ id, row, included, showAssignee, users, categories, onChange, onToggle }: RowProps): React.JSX.Element {
  const name = row.title.trim() || '名前のない行'
  const cell = (field: TableField, control: (props: { disabled: boolean; 'aria-label': string; 'aria-describedby'?: string; 'data-unread'?: '' }) => React.JSX.Element, message?: string): React.JSX.Element => {
    const text = row.unread[field]
    const note = text !== undefined ? `「${text}」は${field === 'assignee' ? 'メンバーから1人に決められません' : field === 'category' ? 'カテゴリにありません' : '日付として読めません'}` : message
    const noteId = `paste-table-${id}-${field}`
    return (
      <td>
        {control({ disabled: !included, 'aria-label': `${name}の${FIELD_LABELS[field]}`, 'aria-describedby': included && note ? noteId : undefined, 'data-unread': included && note ? '' : undefined })}
        {included && note && <div id={noteId} className="paste-table-note">{note}</div>}
      </td>
    )
  }
  return (
    <tr data-excluded={included ? undefined : ''}>
      <td><input type="checkbox" checked={included} aria-label={`「${name}」を追加する`} onChange={() => onToggle(id)} /></td>
      {cell('title', (props) => <input type="text" {...props} value={row.title} onChange={(event) => onChange(id, { title: event.target.value })} />, row.title.trim() ? undefined : '名前を入れてください')}
      {showAssignee && cell('assignee', (props) => (
        <select {...props} value={row.assigneeId ?? ''} onChange={(event) => onChange(id, { assigneeId: event.target.value || null })}>
          <option value="">未割り当て</option>
          {users.filter((user) => user.is_active || user.id === row.assigneeId).map((user) => <option key={user.id} value={user.id}>{user.display_name}</option>)}
        </select>
      ))}
      {cell('start', (props) => <DateInput draft {...props} value={row.startDate} onDateChange={(startDate) => onChange(id, { startDate })} />)}
      {cell('due', (props) => <DateInput draft {...props} dueFrom={row.startDate} value={row.dueDate} onDateChange={(dueDate) => onChange(id, { dueDate })} />, isReversed(row) ? '開始より前です' : undefined)}
      {cell('category', (props) => <CategorySelect {...props} categories={categories} emptyLabel="なし" value={row.categoryId} onChange={(categoryId) => onChange(id, { categoryId: categoryId ?? '' })} />)}
    </tr>
  )
}, (before, after) => before.included === after.included && before.showAssignee === after.showAssignee && before.users === after.users && before.categories === after.categories && sameRow(before.row, after.row))
