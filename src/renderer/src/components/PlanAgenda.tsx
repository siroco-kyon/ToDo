import React, { useLayoutEffect, useRef, useState } from 'react'
import type { DailyPlanItem, SubTask, Todo } from '../types'
import { plainButtonStyle } from '../lib/buttonStyles'
import { diffDays, dueLabel, formatShortDate, getDueDateColor, isoToDateKey, parseDateOnly, shiftDateKey } from '../lib/dueDate'
import type { ReviewUserId } from '../lib/holdReview'
import { isDialogOpen } from '../lib/openDialog'
import { isFinished, isMyTodo, isPlannable, type AgendaTask, type PlanAgenda as Agenda } from '../lib/planAgenda'
import type { TodayListGroup } from '../lib/todoList'
import { formatMinutes } from '../lib/workHours'
import { workDuration } from '../lib/workLog'
import { LineIcon, type LineIconName } from './LineIcon'
import { TaskStateIcon } from './TaskStateIcon'
import { TodayTodoItems } from './TodayTodo'
import { StepButton, TodaySteps, todayStepRows, useSteps } from './WorkSteps'

// 計画の左の一覧。1件1行で、その日の予定・前回の残り・期限・ToDo・回答待ち・候補を上から並べる。
// 何をどこに出すかは lib/planAgenda.ts。時間割へは、行をドラッグするか時計のボタンで置く。

export interface PlacementDraft {
  source: 'todo' | 'planItem'
  id: string
  title: string
  durationMinutes: number
}

/** 自分が答える番の相談 */
export interface WaitingAnswer {
  todo: Todo
  from: string
  at: string
}

export interface LoadFailure {
  message: string
  retry: () => void
}

/** App から受け取り、そのまま一覧に渡すもの */
export interface AgendaSource {
  /** 画面に出してよいタスク（公開範囲と表示設定で絞ったもの。担当では絞らない） */
  todos: Todo[]
  currentUserId: ReviewUserId
  subTasks: SubTask[]
  /** 自分の ToDoリストの、今日やる項目 */
  todayGroups: TodayListGroup[]
  pendingItemIds: Set<string>
  onToggleItem: (item: SubTask) => void
  onSelectTodo: (id: string) => void
  onToggleDone: (todo: Todo) => Promise<void>
  runningTodoId: string | null
  onStartTimer: (todoId: string) => Promise<void>
  onStopTimer: () => void
}

interface Props extends AgendaSource {
  date: string
  today: string
  /** その日の予定。時刻の早い順で、時刻なしは後ろ */
  planItems: DailyPlanItem[]
  agenda: Agenda
  /** 予定の行ごとの、実際の作業時間（秒）。計測していない予定は入っていない */
  actual: ReadonlyMap<string, number>
  /** 前回の残りがあった日 */
  previousDate: string | null
  /** 読み込めなかったもの（読み込めないと、残りや候補がないように見えるので知らせる） */
  failures: LoadFailure[]
  answers: WaitingAnswer[]
  onAnswer: (todo: Todo) => void
  reviews: Array<{ todo: Todo; date: string }>
  onChangeReview: (todo: Todo, next: string | null) => void
  placement: PlacementDraft | null
  onPlace: (draft: PlacementDraft) => void
  /** 行のドラッグを始めた・終えた（null） */
  onDrag: (draft: PlacementDraft | null) => void
  onAdd: (todo: Todo, estimate: number | null) => void
  onCarryOver: () => void
  onRemove: (item: DailyPlanItem) => void
  /** 今日の予定を、時刻を外して明日へ移す */
  onTomorrow: (items: DailyPlanItem[]) => void
  onEstimate: (item: DailyPlanItem, minutes: number | null) => void
  /** できなかったことを知らせる */
  onError: (message: string) => void
}

/** 時間割に置くときの長さ（見積もりがなければ60分） */
const PLACE_MINUTES = 60
const ESTIMATES = [15, 30, 45, 60, 90, 120, 180, 240, 360, 480]
/** はじめに見せる件数。残りは折りたたむ */
const FIRST_OVERDUE = 5
const FIRST_CANDIDATES = 5
/** 残りの予定をまとめて明日へ移すボタンを出し始める時刻 */
const EVENING_HOUR = 17

export function PlanAgenda(props: Props): React.JSX.Element {
  const { date, today, planItems, agenda, todos, currentUserId, todayGroups, answers, reviews, onSelectTodo } = props
  const isToday = date === today
  const day = isToday ? '今日' : 'この日'
  const byId = new Map(todos.map((todo) => [todo.id, todo]))
  const steps = useSteps()
  const root = useRef<HTMLDivElement>(null)
  const keepFocus = useKeepFocus(root)
  const deliberateClicks = useDeliberateClicks()

  const timer = (todo: Todo): React.ReactNode => {
    if (props.runningTodoId === todo.id) return <RowIcon icon="stop" action="timer" color="var(--green-400)" label={`「${todo.title}」の計測を止める`} hint="計測中（押すと止まります）" onClick={props.onStopTimer} />
    if (!isPlannable(todo)) return <span style={leadStyle} />
    return <RowIcon icon="play" action="timer" extra label={`「${todo.title}」の計測を始める`} hint="計測を始める" onClick={() => void props.onStartTimer(todo.id)} />
  }

  /** まだ予定に入れていないタスクの行 */
  const taskRow = (todo: Todo, { note, predecessor, hideDue = false, estimate = null }: { note?: string; predecessor?: Todo; hideDue?: boolean; estimate?: number | null } = {}): React.JSX.Element => {
    const placing = props.placement?.source === 'todo' && props.placement.id === todo.id
    const draft: PlacementDraft = { source: 'todo', id: todo.id, title: todo.title, durationMinutes: estimate ?? PLACE_MINUTES }
    return (
      <Row key={todo.id} placing={placing} draft={draft} onDrag={props.onDrag}>
        <DoneButton todo={todo} onToggle={() => void props.onToggleDone(todo)} />
        <Title todo={todo} onOpen={onSelectTodo} />
        {note && <span style={metaStyle} title={predecessor && `先行のタスク: ${predecessor.title}`}>{note}</span>}
        {predecessor && <button type="button" className="hakobi-row-predecessor" onClick={() => onSelectTodo(predecessor.id)} title={`先行のタスクを開く: ${predecessor.title}`}>{predecessor.title}</button>}
        {!hideDue && <Due due={todo.due_date} date={date} />}
        {timer(todo)}
        <RowIcon icon="clock" action="place" extra pressed={placing} label={placing ? `「${todo.title}」を置く時刻を選んでいます` : `「${todo.title}」を時間割に置く`} hint="時刻を決めて入れる" onClick={() => props.onPlace(draft)} />
        <RowIcon icon="plus" action="add" label={`「${todo.title}」を${day}の予定に入れる`} hint={`${day}の予定に入れる`} onClick={() => props.onAdd(todo, estimate)} />
      </Row>
    )
  }
  /** 明日へ移せる予定か（終わったもの・保留中・計測中のものは今日に残す） */
  const canMove = (item: DailyPlanItem): boolean => isToday && isPlannable(byId.get(item.todo_id) ?? item) && props.runningTodoId !== item.todo_id
  const agendaRow = ({ todo, note, predecessor }: AgendaTask, hideDue = false): React.JSX.Element => taskRow(todo, { note, predecessor, hideDue })

  const planRow = (item: DailyPlanItem): React.JSX.Element => {
    const todo = byId.get(item.todo_id)
    const status = todo?.status ?? item.status
    const placing = props.placement?.source === 'planItem' && props.placement.id === item.id
    const draft: PlacementDraft = { source: 'planItem', id: item.id, title: item.title, durationMinutes: item.estimated_minutes ?? PLACE_MINUTES }
    const estimates = [...new Set([...ESTIMATES, ...(item.estimated_minutes == null ? [] : [item.estimated_minutes])])].sort((a, b) => a - b)
    return (
      <Row key={item.id} itemId={item.id} placing={placing} draft={draft} onDrag={props.onDrag}>
        {todo ? <DoneButton todo={todo} onToggle={() => void props.onToggleDone(todo)} /> : <span style={leadStyle} />}
        <button type="button" className="hakobi-row-icon" data-action="place" aria-pressed={placing || undefined} onClick={() => props.onPlace(draft)}
          title={item.scheduled_start ? '時刻を変える' : '時刻を決める'}
          aria-label={placing ? `「${item.title}」を置く時刻を選んでいます` : item.scheduled_start ? `「${item.title}」の時刻（${item.scheduled_start.slice(0, 5)}）を変える` : `「${item.title}」を時間割に置く`}
          style={{ width: '3.4em', fontSize: 'var(--font-note)', fontVariantNumeric: 'tabular-nums' }}>
          {item.scheduled_start ? item.scheduled_start.slice(0, 5) : <LineIcon name="clock" />}
        </button>
        <Title todo={todo ?? { id: item.todo_id, title: item.title, status, category_name: item.category_name, category_color: item.category_color }} onOpen={onSelectTodo} />
        {status === 'on_hold' && <span style={{ ...metaStyle, color: 'var(--purple-300)' }}>保留中</span>}
        {status === 'archived' && <span style={metaStyle}>アーカイブ済み</span>}
        {!isFinished({ status }) && <Due due={item.due_date} date={date} soonOnly />}
        <select value={item.estimated_minutes ?? ''} className="hakobi-row-select" data-empty={item.estimated_minutes == null || undefined}
          aria-label={`「${item.title}」の見積もり`} title="見積もり" onChange={(event) => props.onEstimate(item, event.target.value ? Number(event.target.value) : null)}>
          {(!item.scheduled_start || item.estimated_minutes == null) && <option value="">見積もり</option>}
          {estimates.map((minutes) => <option key={minutes} value={minutes}>{formatMinutes(minutes)}</option>)}
        </select>
        {/* 計測した予定が1件でもあれば、どの行も場所を取って見積もりの列をそろえる */}
        {props.actual.size > 0 && <span className="hakobi-row-actual" title={props.actual.has(item.id) ? 'このタスクを、この日に計測した時間の合計' : undefined}>
          {props.actual.has(item.id) && <>{item.estimated_minutes != null && '/ '}<span>実際 </span>{workDuration(props.actual.get(item.id)!)}</>}
        </span>}
        {todo ? timer(todo) : <span style={leadStyle} />}
        {isToday && (canMove(item)
          ? <RowIcon icon="arrowRight" action="tomorrow" extra label={`「${item.title}」を明日へ移す`} hint="明日へ移す（時刻は外します）" onClick={() => props.onTomorrow([item])} />
          : <span style={leadStyle} />)}
        <RowIcon icon="close" action="remove" extra label={`「${item.title}」を予定から外す（タスクは消えません）`} hint="予定から外す（タスクは消えません）" onClick={() => props.onRemove(item)} />
      </Row>
    )
  }

  const past = date < today
  const movable = new Date().getHours() >= EVENING_HOUR ? planItems.filter(canMove) : []
  const suggested = past ? 0 : agenda.leftovers.length + agenda.overdue.length + agenda.dueOnDate.length + agenda.candidates.length
  const stepRows = todayStepRows(steps.byTodo, todos, today)
  const checks = isToday ? [...todayGroups.flatMap((group) => group.items), ...stepRows.map((row) => row.item)].map((item) => Boolean(item.done)) : []

  const failures = isToday && steps.error ? [...props.failures, { message: '今日やるチェック項目を読み込めませんでした', retry: steps.reload }] : props.failures

  return (
    <div ref={root} className="hakobi-agenda" {...keepFocus} {...deliberateClicks}>
      <Section title={`${day}の予定`} count={planItems.length}
        action={movable.length > 0 && <button type="button" data-action="tomorrow-all" onClick={() => props.onTomorrow(movable)} title="終わっていない予定を、時刻を外して明日へ移します（計測中と保留中は残します）" style={smallButtonStyle}>残り{movable.length}件を明日へ</button>}>
        {planItems.map(planRow)}
        {planItems.length === 0 && (
          <p style={hintStyle}>{past ? '予定はありません' : suggested > 0 ? 'まだありません。下のタスクの「＋」で入れられます' : 'まだありません。「タスクを探す」から入れられます'}</p>
        )}
      </Section>
      {failures.map(({ message, retry }) => (
        <div key={message} role="alert" style={{ ...hintStyle, color: 'var(--red-300)' }}>{message}{' '}<button type="button" onClick={retry} style={smallButtonStyle}>再試行</button></div>
      ))}
      {!past && <>
        {agenda.leftovers.length > 0 && (
          <Section title="前回の残り" count={agenda.leftovers.length} note={props.previousDate && `${formatShortDate(props.previousDate)}（${weekday(props.previousDate)}）の予定から`}
            action={<button type="button" data-action="carry" onClick={props.onCarryOver} title="時刻と見積もりもそのままで入れます" style={smallButtonStyle}>まとめて繰り越す</button>}>
            {agenda.leftovers.map(({ todo, item }) => taskRow(todo, { estimate: item.estimated_minutes }))}
          </Section>
        )}
        {agenda.overdue.length > 0 && (
          <Section title={isToday ? '期限超過' : 'この日より前が期限'} count={agenda.overdue.length}>
            {agenda.overdue.slice(0, FIRST_OVERDUE).map((task) => agendaRow(task))}
            {agenda.overdue.length > FIRST_OVERDUE && <Fold label={`ほか ${agenda.overdue.length - FIRST_OVERDUE}件`}>{() => agenda.overdue.slice(FIRST_OVERDUE).map((task) => agendaRow(task))}</Fold>}
          </Section>
        )}
        {agenda.dueOnDate.length > 0 && <Section title={`${day}が期限`} count={agenda.dueOnDate.length}>{agenda.dueOnDate.map((task) => agendaRow(task, true))}</Section>}
      </>}
      {checks.length > 0 && (
        <Section title="今日のToDo" count={`${checks.filter(Boolean).length}/${checks.length}`}>
          <div style={{ padding: '6px 4px 0' }}>
            {todayGroups.length > 0 && (
              <TodayTodoItems groups={todayGroups} pendingIds={props.pendingItemIds} onToggle={props.onToggleItem} onOpenList={onSelectTodo}
                renderSteps={(todo, item) => steps.byTodo.get(todo.id)?.some((step) => step.subtask_id === item.id)
                  ? <StepButton store={steps} todo={todo} childrenList={props.subTasks} sub={item.id} viewer={currentUserId} compact /> : null} />
            )}
            <TodaySteps store={steps} rows={stepRows} childrenList={props.subTasks} onError={props.onError} compact />
          </div>
        </Section>
      )}
      {answers.length > 0 && (
        <Section title="自分の回答待ち" count={answers.length}>
          {answers.map(({ todo, from, at }) => (
            <Row key={todo.id}>
              <span style={{ ...leadStyle, color: 'var(--indigo-300)' }}><LineIcon name="comment" /></span>
              <Title todo={todo} onOpen={onSelectTodo} />
              <span style={{ ...metaStyle, minWidth: '4em' }}>{from}さん</span>
              <span style={{ ...metaStyle, flexShrink: 0 }}>{dayText(isoToDateKey(at), today)}</span>
              <button type="button" data-action="answer" onClick={() => props.onAnswer(todo)} aria-label={`「${todo.title}」の相談に返信する`} style={smallButtonStyle}>返信する</button>
            </Row>
          ))}
        </Section>
      )}
      {reviews.length > 0 && (
        <Section title="保留中の再確認" count={reviews.length}>
          {reviews.map(({ todo, date: reviewDate }) => (
            <Row key={todo.id}>
              <TaskStateIcon status="on_hold" list={Boolean(todo.list_mode)} className="hakobi-row-lead" />
              <Title todo={todo} onOpen={onSelectTodo} />
              <time dateTime={reviewDate} style={metaStyle}>{dayText(reviewDate, today)}</time>
              <button type="button" data-action="later" aria-label={`「${todo.title}」の再確認を明日に延期`} onClick={() => props.onChangeReview(todo, shiftDateKey(today, 1))} style={smallButtonStyle}>明日へ</button>
              <button type="button" data-action="clear" aria-label={`「${todo.title}」の再確認をやめる`} title="保留のまま、再確認日だけを消します" onClick={() => props.onChangeReview(todo, null)} style={smallButtonStyle}>再確認をやめる</button>
            </Row>
          ))}
        </Section>
      )}
      {!past && agenda.candidates.length > 0 && (
        <Section title="候補" count={agenda.candidates.length}>
          {agenda.candidates.slice(0, FIRST_CANDIDATES).map((task) => agendaRow(task))}
          {agenda.candidates.length > FIRST_CANDIDATES && <Fold label={`ほか ${agenda.candidates.length - FIRST_CANDIDATES}件`}>{() => agenda.candidates.slice(FIRST_CANDIDATES).map((task) => agendaRow(task))}</Fold>}
        </Section>
      )}
      <div style={{ marginTop: 20 }}>
        {!past && agenda.waiting.length > 0 && <Fold label={`まだ始められないタスク ${agenda.waiting.length}件`}>{() => agenda.waiting.map((task) => agendaRow(task))}</Fold>}
        <Fold label="タスクを探す">{() => <TaskSearch todos={todos} planItems={planItems} currentUserId={currentUserId} row={(todo, note) => taskRow(todo, { note })} />}</Fold>
        <Fold label="使い方">{() => (
          <ul style={{ margin: '4px 0 12px', paddingLeft: 24, color: 'var(--slate-400)', fontSize: 'var(--font-note)', lineHeight: 1.8 }}>
            <li>「＋」で時刻を決めずに予定へ入ります。時刻を決めるときは、行を時間割へドラッグするか、時計のボタンを押して空いている時間を選びます</li>
            <li>時間割の予定は、ドラッグで時刻を、下の端を引いて長さを変えられます。同じタスクを1日に何回でも置けます</li>
            <li>今日できなかった予定は、行の「→」で明日へ移せます。17時を過ぎると、見出しのボタンでまとめて移せます</li>
            <li>上の「空き」は、勤務が終わるまでの時間から、終わっていない予定の見積もりを引いた時間です。勤務時間は「設定」で変えられます</li>
          </ul>
        )}</Fold>
      </div>
    </div>
  )
}

function TaskSearch({ todos, planItems, currentUserId, row }: Pick<Props, 'todos' | 'planItems' | 'currentUserId'> & {
  row: (todo: Todo, note?: string) => React.JSX.Element
}): React.JSX.Element {
  const [query, setQuery] = useState('')
  const planned = new Set(planItems.map((item) => item.todo_id))
  const text = query.trim().toLowerCase()
  const found = todos
    .filter((todo) => isPlannable(todo) && (!todo.personal_owner_id || todo.personal_owner_id === currentUserId))
    .filter((todo) => !text || [todo.title, todo.description, todo.category_name ?? '', todo.assignee_name ?? ''].some((value) => value.toLowerCase().includes(text)))
    .sort((a, b) => Number(isMyTodo(b, currentUserId)) - Number(isMyTodo(a, currentUserId))
      || Number(planned.has(a.id)) - Number(planned.has(b.id))
      || (a.due_date ?? '9999').localeCompare(b.due_date ?? '9999') || b.priority - a.priority)
  const shown = found.slice(0, text ? 20 : 8)
  return (
    <>
      <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} aria-label="予定に入れるタスクを探す" placeholder="名前・カテゴリ・担当で探す"
        style={{ width: '100%', boxSizing: 'border-box', margin: '4px 0 8px', padding: '8px 10px', background: 'var(--slate-900)', border: '1px solid var(--slate-700)', borderRadius: 8, color: 'var(--slate-200)', fontSize: 'var(--font-control)' }} />
      {shown.length === 0 && <p style={hintStyle}>当てはまるタスクはありません</p>}
      {shown.map((todo) => row(todo, [planned.has(todo.id) && '予定にあり', !isMyTodo(todo, currentUserId) && (todo.assignee_name ?? '担当なし')].filter(Boolean).join('・') || undefined))}
      {found.length > shown.length && <p style={hintStyle}>ほかに{found.length - shown.length}件あります。名前で絞り込めます</p>}
    </>
  )
}

function Section({ title, count, note, action, children }: { title: string; count: number | string; note?: React.ReactNode; action?: React.ReactNode; children: React.ReactNode }): React.JSX.Element {
  return (
    <section aria-label={title} style={{ marginTop: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 30, padding: '0 4px 2px' }}>
        <h3 style={{ margin: 0, fontSize: 'var(--font-note)', fontWeight: 700, color: 'var(--slate-300)', whiteSpace: 'nowrap' }}>{title}</h3>
        <span style={{ fontSize: 'var(--font-caption)', color: 'var(--text-subtle)', fontVariantNumeric: 'tabular-nums' }}>{count}</span>
        {/* 右端に置くと、行が増えて見出しが下がったときに、「＋」や × を押そうとして当たる */}
        {action}
        {note && <span style={{ ...metaStyle, fontSize: 'var(--font-caption)' }}>{note}</span>}
      </div>
      {children}
    </section>
  )
}

/** 折りたたみ。中身は開いたときだけ作る */
function Fold({ label, children }: { label: string; children: () => React.ReactNode }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary style={{ cursor: 'pointer', padding: '8px 4px', color: 'var(--slate-400)', fontSize: 'var(--font-note)' }}>{label}</summary>
      {open && children()}
    </details>
  )
}

function Row({ children, itemId, placing = false, draft, onDrag }: { children: React.ReactNode; itemId?: string; placing?: boolean; draft?: PlacementDraft; onDrag?: Props['onDrag'] }): React.JSX.Element {
  return (
    <div
      className="hakobi-agenda-row"
      data-agenda-item={itemId}
      data-placing={placing || undefined}
      draggable={Boolean(draft)}
      onDragStart={draft && ((event) => {
        event.dataTransfer.effectAllowed = 'copyMove'
        event.dataTransfer.setData('application/x-hakobi-plan', draft.id)
        onDrag?.(draft)
      })}
      onDragEnd={draft && (() => onDrag?.(null))}
    >
      {children}
    </div>
  )
}

/**
 * 一覧のボタン（data-action）の押し間違いを防ぐ。次のクリックは受けない。
 * - 続けて押した2回目。1回目で行が増えたり消えたりすると、ずれてきた別のボタンに当たる
 * - 押し始めたのがそのボタンでないもの。指で触れると、触れたあとに隠れていたボタンが出て、そこに当たる
 */
function useDeliberateClicks(): Pick<React.HTMLAttributes<HTMLElement>, 'onPointerDownCapture' | 'onClickCapture'> {
  const pressed = useRef<Element | null>(null)
  return {
    onPointerDownCapture: (event) => { pressed.current = (event.target as Element).closest('[data-action]') },
    onClickCapture: (event) => {
      const button = (event.target as Element).closest('[data-action]')
      // キーボードで押したとき（detail が 0）は、押し始めがない
      if (!button || event.detail === 0 || (event.detail === 1 && button === pressed.current)) return
      event.preventDefault()
      event.stopPropagation()
    }
  }
}

/** 行の中の小さいアイコンのボタン。extra は、行にマウスを乗せるか行の中にフォーカスがあるときだけ見せる */
function RowIcon({ icon, label, hint, action, extra = false, pressed = false, color, onClick }: {
  icon: LineIconName
  label: string
  hint: string
  /** 行が消えたとき、隣の行の同じボタンへフォーカスを移すための名前 */
  action: string
  extra?: boolean
  pressed?: boolean
  color?: string
  onClick: () => void
}): React.JSX.Element {
  return (
    <button type="button" className={extra && !pressed ? 'hakobi-row-icon hakobi-row-extra' : 'hakobi-row-icon'} data-action={action}
      aria-label={label} title={hint} aria-pressed={pressed || undefined} onClick={onClick} style={{ color }}><LineIcon name={icon} /></button>
  )
}

function DoneButton({ todo, onToggle }: { todo: Todo; onToggle: () => void }): React.JSX.Element {
  // ToDoリストは中の項目をチェックして使うので、ここからは終えられないようにする（一覧と同じ）
  if (todo.list_mode || todo.status === 'archived') return <TaskStateIcon status={todo.status} list={Boolean(todo.list_mode)} className="hakobi-row-lead" />
  const done = todo.status === 'done'
  return (
    <button type="button" data-action="done" onClick={onToggle} title={done ? '完了を取り消す' : '完了にする'} aria-label={done ? `「${todo.title}」の完了を取り消す` : `「${todo.title}」を完了にする`}
      style={{ ...leadStyle, padding: 0, border: 'none', borderRadius: '50%', background: 'transparent', cursor: 'pointer' }}>
      <span aria-hidden="true" style={{ width: 17, height: 17, boxSizing: 'border-box', borderRadius: '50%', border: `2px solid ${done ? 'var(--green-400)' : 'var(--slate-500)'}`, background: done ? 'var(--green-400)' : 'transparent', color: 'var(--slate-900)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 'var(--font-check)', fontWeight: 700 }}>{done && '✓'}</span>
    </button>
  )
}

function Title({ todo, onOpen }: { todo: Pick<Todo, 'id' | 'title' | 'status' | 'category_name' | 'category_color'>; onOpen: (id: string) => void }): React.JSX.Element {
  const done = isFinished(todo)
  return (
    <button type="button" data-open-task={todo.id} onClick={() => onOpen(todo.id)} title={todo.category_name ? `${todo.title}（${todo.category_name}）` : todo.title}
      style={{ flex: '1 100000 auto', minWidth: '8em', display: 'flex', alignItems: 'center', gap: 8, padding: '4px 0', border: 'none', background: 'transparent', cursor: 'pointer', color: done ? 'var(--text-subtle)' : 'var(--slate-100)', fontSize: 'var(--font-control)', textAlign: 'left' }}>
      <span style={{ width: 8, height: 8, flexShrink: 0, borderRadius: 2, background: todo.category_color ?? 'transparent', opacity: done ? 0.5 : 1 }} />
      <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textDecoration: done ? 'line-through' : 'none' }}>{todo.title}</span>
    </button>
  )
}

function Due({ due, date, soonOnly = false }: { due: string | null; date: string; soonOnly?: boolean }): React.JSX.Element | null {
  if (!due || (soonOnly && due.slice(0, 10) > shiftDateKey(date, 1))) return null
  return <span style={{ ...metaStyle, flexShrink: 0, color: getDueDateColor(due) || 'var(--slate-400)' }}>{dueLabel(due, date)}</span>
}

const weekday = (dateKey: string): string => '日月火水木金土'[parseDateOnly(dateKey).getDay()]

function dayText(dateKey: string, today: string): string {
  const days = diffDays(dateKey, today)
  return days === 0 ? '今日' : days === -1 ? '昨日' : formatShortDate(dateKey)
}

/** 行が消えたときのフォーカスの移し先。近い行の同じボタン、なければ近い行のタスク名 */
function focusTargets(root: HTMLElement, element: HTMLElement): HTMLElement[] {
  const rows = Array.from(root.querySelectorAll<HTMLElement>('.hakobi-agenda-row'))
  const at = rows.findIndex((row) => row.contains(element))
  const near = [...rows.slice(at + 1), ...rows.slice(0, Math.max(at, 0)).reverse()]
  const pick = (selector: string): HTMLElement[] => near.flatMap((row) => row.querySelector<HTMLElement>(selector) ?? [])
  const action = element.dataset.action
  return [...(action ? pick(`[data-action="${action}"]`) : []), ...pick('[data-open-task]')]
}

/** 予定に入れた・完了にしたなどで行が消えても、キーボードの位置が画面の先頭へ飛ばないようにする */
function useKeepFocus(root: React.RefObject<HTMLElement>): Pick<React.HTMLAttributes<HTMLElement>, 'onFocus' | 'onBlur'> {
  const focused = useRef<{ element: HTMLElement; targets: HTMLElement[] } | null>(null)
  useLayoutEffect(() => {
    const last = focused.current
    if (!last || !root.current) return
    if (last.element.isConnected) {
      last.targets = focusTargets(root.current, last.element)
      return
    }
    // 確認や返信の小窓が開いているあいだに行が消えたら、閉じてから移す
    if (isDialogOpen()) return
    const active = document.activeElement
    focused.current = null
    if (active && active !== document.body && !active.hasAttribute('data-focus-region')) return
    const next = last.targets.find((element) => element.isConnected) ?? root.current.querySelector<HTMLElement>('[data-open-task]')
    next?.focus({ preventScroll: true })
  })
  return {
    onFocus: (event) => {
      if (event.target instanceof HTMLElement && root.current) focused.current = { element: event.target, targets: focusTargets(root.current, event.target) }
    },
    // ほかの部品へ移ったら忘れる（行が消えて外れたときは relatedTarget がない）。小窓は閉じると戻ってくるので忘れない
    onBlur: (event) => { if (event.relatedTarget && !isDialogOpen()) focused.current = null }
  }
}

const leadStyle: React.CSSProperties = { width: 28, height: 28, flexShrink: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }
const metaStyle: React.CSSProperties = { minWidth: 0, maxWidth: '45%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 'var(--font-note)', color: 'var(--text-subtle)' }
const hintStyle: React.CSSProperties = { margin: '8px 4px', color: 'var(--text-subtle)', fontSize: 'var(--font-note)' }
const smallButtonStyle: React.CSSProperties = { ...plainButtonStyle, flexShrink: 0, padding: '3px 10px', fontSize: 'var(--font-note)' }
