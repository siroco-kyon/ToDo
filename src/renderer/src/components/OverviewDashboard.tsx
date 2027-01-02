import { LinkedText } from './LinkedText'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { ProgressNoteThread } from './ProgressNoteThread'
import { useElapsedSeconds } from '../hooks/useElapsedSeconds'
import type {
  OverviewCategoryStat,
  OverviewCompletedSubTaskItem,
  OverviewData,
  OverviewTaskItem,
  ProgressDigestUser,
  ProgressNote,
  PublicUser,
  Todo,
  TodoCoAssignee
} from '../types'
import { dataInk } from '../lib/theme'
import { changeFieldLabel } from '../lib/changeFields'
import { ViewHeader } from './ViewHeader'

interface Props {
  todos: Todo[]
  users: PublicUser[]
  dataRevision: string
  selectedAssigneeId: string | null
  includePrivate: boolean
  runningTodoId: string | null
  /** 計測を始めた時刻（計測中でなければ null） */
  timerStartTime: string | null
  /** 上の段に出す担当の選択（ガント・カンバンと共通。1人か全員だけを選べる）。個人用では null */
  assigneePicker: React.ReactNode
  onSelectTodo: (id: string) => void
}

function getTodayKey(): string {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

function parseDateKey(dateStr: string): Date {
  const [year, month, day] = dateStr.slice(0, 10).split('-').map(Number)
  return new Date(year, month - 1, day)
}

function diffCalendarDays(dateStr: string, baseDateStr: string): number {
  const diffMs = parseDateKey(dateStr).getTime() - parseDateKey(baseDateStr).getTime()
  return Math.round(diffMs / 86400000)
}

function formatMinutes(minutes: number): string {
  const hours = Math.floor(minutes / 60)
  const mins = minutes % 60
  if (hours === 0) return `${mins}分`
  if (mins === 0) return `${hours}時間`
  return `${hours}時間${mins}分`
}

// 計測中の時間。毎秒描き直すのはこの部品だけ
function RunningElapsed({ startTime }: { startTime: string | null }): React.JSX.Element {
  return <>{formatElapsed(useElapsedSeconds(startTime))}</>
}

function formatElapsed(seconds: number): string {
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const secs = seconds % 60
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}

function formatDueLabel(dueDate: string | null): string {
  if (!dueDate) return '期限未設定'
  const diffDays = diffCalendarDays(dueDate, getTodayKey())
  if (diffDays < 0) return `${Math.abs(diffDays)}日超過`
  if (diffDays === 0) return '今日が期限'
  if (diffDays === 1) return '明日が期限'
  return `あと${diffDays}日`
}

function formatIdleLabel(updatedAt: string): string {
  const diffMs = Date.now() - new Date(updatedAt).getTime()
  const diffDays = Math.max(0, Math.floor(diffMs / 86400000))
  if (diffDays === 0) return '今日更新'
  if (diffDays === 1) return '1日更新なし'
  return `${diffDays}日更新なし`
}

function formatDateTime(isoStr: string): string {
  const d = new Date(isoStr)
  return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function reasonLabel(reason: OverviewTaskItem['reason']): string {
  if (reason === 'overdue') return '期限超過'
  if (reason === 'dueSoon') return '期限近い'
  if (reason === 'highPriority') return '高優先度'
  if (reason === 'stale') return '停滞'
  if (reason === 'dueToday') return '今日'
  return '完了間近'
}

function reasonTone(reason: OverviewTaskItem['reason']): { color: string; background: string; border: string } {
  if (reason === 'overdue') return { color: 'var(--red-200)', background: 'var(--red-900)', border: 'var(--red-700)' }
  if (reason === 'dueSoon' || reason === 'dueToday') return { color: 'var(--orange-200)', background: 'var(--orange-900)', border: 'var(--orange-600)' }
  if (reason === 'highPriority') return { color: 'var(--amber-200)', background: 'var(--amber-900)', border: 'var(--amber-600)' }
  if (reason === 'stale') return { color: 'var(--slate-300)', background: 'var(--slate-800)', border: 'var(--slate-600)' }
  return { color: 'var(--blue-200)', background: 'var(--blue-950)', border: 'var(--blue-600)' }
}

function SummaryCard({
  label,
  value,
  detail,
  tone,
  description
}: {
  label: string
  value: string
  detail?: string
  tone: string
  /** 数字の意味（ツールチップ） */
  description?: string
}): React.JSX.Element {
  return (
    <div
      title={description}
      style={{
        padding: '14px 16px',
        minWidth: 0
      }}
    >
      <div style={{ fontSize: 'var(--font-caption)', color: 'var(--text-subtle)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
        {label}
      </div>
      <div style={{ fontSize: 'var(--font-heading)', color: tone, fontWeight: 700, marginTop: 8 }}>
        {value}
      </div>
      {detail && <div style={{ fontSize: 'var(--font-caption)', color: 'var(--slate-400)', marginTop: 6 }}>
        {detail}
      </div>}
    </div>
  )
}

function Section({
  title,
  subtitle,
  children
}: {
  title: string
  subtitle?: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <section
      style={{
        background: 'var(--gray-900)',
        borderRadius: 10,
        padding: 16,
        minWidth: 0
      }}
    >
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12, marginBottom: 12, flexWrap: 'wrap' }}>
        <div style={{ fontSize: 'var(--font-title)', color: 'var(--gray-200)', fontWeight: 700 }}>
          {title}
        </div>
        {subtitle && (
          <div style={{ fontSize: 'var(--font-caption)', color: 'var(--text-subtle)' }}>
            {subtitle}
          </div>
        )}
      </div>
      {children}
    </section>
  )
}

function CategoryRow({ category }: { category: OverviewCategoryStat }): React.JSX.Element {
  const tone = category.categoryColor ?? 'var(--indigo-500)'

  return (
    <div
      style={{
        background: 'var(--slate-900)',
        borderRadius: 12,
        padding: '12px 14px'
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <span
          style={{
            width: 10,
            height: 10,
            borderRadius: '50%',
            background: tone,
            flexShrink: 0
          }}
        />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 'var(--font-control)', color: 'var(--gray-200)', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {category.categoryName}
          </div>
          <div style={{ fontSize: 'var(--font-caption)', color: 'var(--text-subtle)', marginTop: 2 }}>
            {category.doneTasks}/{category.totalTasks}件 完了
            {'  ・  '}
            未完了 {category.activeTasks}件
            {category.overdueTasks > 0 ? `  ・  ${category.overdueTasks}件 期限超過` : ''}
          </div>
        </div>
        <div style={{ textAlign: 'right', flexShrink: 0 }}>
          <div style={{ fontSize: 'var(--font-control)', color: 'var(--slate-50)', fontWeight: 700 }}>
            {category.completionScore}%
          </div>
          <div style={{ fontSize: 'var(--font-caption)', color: 'var(--text-subtle)' }}>
            平均 {category.avgActiveProgress}%
          </div>
        </div>
      </div>
      <div style={{ marginTop: 10, height: 8, background: 'var(--slate-950)', borderRadius: 999 }}>
        <div
          style={{
            height: '100%',
            width: `${category.completionScore}%`,
            background: `linear-gradient(90deg, ${tone}, var(--green-500))`,
            borderRadius: 999
          }}
        />
      </div>
    </div>
  )
}

function AssigneeLabels({
  assigneeName,
  assigneeColor,
  coAssignees = [],
  label
}: {
  assigneeName: string | null
  assigneeColor: string | null
  coAssignees?: TodoCoAssignee[]
  label?: string
}): React.JSX.Element {
  const names = [assigneeName, ...coAssignees.map((item) => item.display_name)].filter((name): name is string => Boolean(name))
  if (names.length === 0) {
    return <span style={{ fontSize: 'var(--font-caption)', color: 'var(--text-subtle)' }}>{label ? `${label}: ` : ''}未割り当て</span>
  }

  const visibleCoAssignees = coAssignees.slice(0, assigneeName ? 1 : 2)
  const hiddenCount = coAssignees.length - visibleCoAssignees.length
  return (
    <span title={names.join('、')} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', minWidth: 0 }}>
      {label && <span style={{ fontSize: 'var(--font-caption)', color: 'var(--text-subtle)' }}>{label}:</span>}
      {assigneeName && (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 'var(--font-caption)', color: 'var(--slate-300)' }}>
          <span style={{ width: 7, height: 7, borderRadius: '50%', background: assigneeColor ?? 'var(--slate-500)' }} />
          {assigneeName}
        </span>
      )}
      {visibleCoAssignees.map((item) => (
        <span key={item.user_id} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 'var(--font-caption)', color: 'var(--slate-400)', background: 'var(--slate-800)', borderRadius: 999, padding: '1px 6px' }}>
          <span style={{ width: 6, height: 6, borderRadius: '50%', background: item.color }} />
          {item.display_name}
        </span>
      ))}
      {hiddenCount > 0 && <span style={{ fontSize: 'var(--font-caption)', color: 'var(--text-subtle)' }}>+{hiddenCount}</span>}
    </span>
  )
}

interface RecentMemberActivity {
  id: string
  at: string
  kind: string
  todoTitle: string
  detail?: string
}

// 進捗投稿とコメントは下の「進捗ログ」で全文表示するので、ここではそれ以外の活動だけを直近3件出す
function buildRecentMemberActivity(user: ProgressDigestUser): RecentMemberActivity[] {
  return [
    ...user.added_todos.map((item) => ({ id: `todo-${item.id}`, at: item.created_at, kind: 'タスク追加', todoTitle: item.title })),
    ...user.completed_todos.map((item) => ({ id: `done-${item.id}`, at: item.completed_at, kind: 'タスク完了', todoTitle: item.title })),
    ...user.added_subtasks.map((item) => ({ id: `sub-${item.id}`, at: item.created_at, kind: 'サブタスク追加', todoTitle: item.todo_title, detail: item.title })),
    ...user.task_changes.map((item) => ({ id: `change-${item.id}`, at: item.created_at, kind: 'タスク変更', todoTitle: item.todo_title, detail: changeFieldLabel(item.field) }))
  ].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 3)
}

function formatShortDateTime(isoStr: string): string {
  const d = new Date(isoStr)
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function MemberActivityCard({
  user,
  notesById,
  shownNoteIds,
  onSelectTodo
}: {
  user: ProgressDigestUser
  /** 期間内の進捗ログ（返信込み）。取得できなかったときは空 */
  notesById: Map<string, ProgressNote>
  /** ダッシュボード上のどこかのカードで全文表示される進捗ログのID */
  shownNoteIds: Set<string>
  onSelectTodo: (id: string) => void
}): React.JSX.Element {
  const recent = buildRecentMemberActivity(user)
  const notes = user.notes.slice().sort((a, b) => b.created_at.localeCompare(a.created_at))
  // 他のカードのスレッドに出ない返信（期間外の進捗ログへの返信や、絞り込みで対象外のメンバーへの返信）はここで全文を出す
  const orphanComments = user.comments
    .filter((comment) => !shownNoteIds.has(comment.note_id))
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
  const activityCount = user.added_todos.length + user.completed_todos.length + user.added_subtasks.length
    + user.task_changes.length + user.notes.length + user.comments.length + user.work_log_count

  const badges = [
    `作業 ${formatMinutes(user.work_minutes)}`,
    `記録 ${user.work_log_count}回`,
    `追加 ${user.added_todos.length}`,
    `完了 ${user.completed_todos.length}`,
    `サブタスク ${user.added_subtasks.length}`,
    `変更 ${user.task_changes.length}`,
    `進捗 ${user.notes.length}`,
    `返信 ${user.comments.length}`
  ]

  return (
    <article style={{ background: 'var(--slate-900)', borderRadius: 8, padding: 14, minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span style={{ width: 10, height: 10, borderRadius: '50%', background: user.color, flexShrink: 0 }} />
        <strong style={{ color: 'var(--slate-200)', fontSize: 'var(--font-control)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{user.display_name}</strong>
        <span style={{ marginLeft: 'auto', color: activityCount > 0 ? 'var(--green-300)' : 'var(--text-subtle)', fontSize: 'var(--font-caption)' }}>
          {activityCount > 0 ? '活動あり' : '活動なし'}
        </span>
      </div>
      <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginTop: 10 }}>
        {badges.map((badge) => <span key={badge} style={{ color: 'var(--slate-400)', marginRight: 8, fontSize: 'var(--font-caption)' }}>{badge}</span>)}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 12 }}>
        <div style={{ fontSize: 'var(--font-caption)', color: 'var(--slate-400)', fontWeight: 700 }}>進捗ログ（{notes.length}件）</div>
        {notes.length === 0 ? (
          <span style={{ color: 'var(--text-subtle)', fontSize: 'var(--font-caption)' }}>この期間の進捗ログはありません。</span>
        ) : notes.map((item) => {
          const note = notesById.get(item.id)
          return note ? (
            <ProgressNoteThread key={item.id} note={note} showTask onSelectTodo={onSelectTodo} />
          ) : (
            <div key={item.id} style={{ background: 'var(--gray-900)', borderRadius: 8, padding: '9px 11px', fontSize: 'var(--font-note)' }}>
              <div style={{ color: 'var(--text-subtle)', fontSize: 'var(--font-caption)' }}>{formatShortDateTime(item.created_at)} ・ {item.todo_title}</div>
              <div style={{ marginTop: 4, color: 'var(--slate-200)', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{item.body}</div>
            </div>
          )
        })}
      </div>
      {orphanComments.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 12 }}>
          <div style={{ fontSize: 'var(--font-caption)', color: 'var(--slate-400)', fontWeight: 700 }}>ほかの進捗ログへの返信（{orphanComments.length}件）</div>
          {orphanComments.map((comment) => (
            <div key={comment.id} style={{ borderLeft: '2px solid color-mix(in srgb, var(--violet-400) 40%, transparent)', paddingLeft: 9 }}>
              <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap', fontSize: 'var(--font-caption)' }}>
                <span style={{ color: 'var(--text-subtle)' }}>{formatShortDateTime(comment.created_at)}</span>
                <button
                  data-open-task={comment.todo_id}
                  onClick={() => onSelectTodo(comment.todo_id)}
                  style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: 'var(--blue-300)', fontSize: 'var(--font-caption)', fontWeight: 700 }}
                >
                  {comment.todo_title}
                </button>
              </div>
              <div style={{ marginTop: 2, fontSize: 'var(--font-note)', color: 'var(--slate-300)', whiteSpace: 'pre-wrap', wordBreak: 'break-word', lineHeight: 1.55 }}>
                <LinkedText text={comment.body} />
              </div>
            </div>
          ))}
        </div>
      )}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 7, marginTop: 12 }}>
        <div style={{ fontSize: 'var(--font-caption)', color: 'var(--slate-400)', fontWeight: 700 }}>その他の活動（直近）</div>
        {recent.length === 0 ? (
          <span style={{ color: 'var(--text-subtle)', fontSize: 'var(--font-caption)' }}>この期間のその他の活動はありません。</span>
        ) : recent.map((item) => (
          <div key={item.id} style={{ display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr)', gap: '2px 8px', fontSize: 'var(--font-caption)' }}>
            <span style={{ color: 'var(--violet-400)' }}>{item.kind}</span>
            <span style={{ color: 'var(--slate-300)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.todoTitle}</span>
            <span style={{ color: 'var(--text-subtle)' }}>{formatDateTime(item.at)}</span>
            {item.detail ? <span title={item.detail} style={{ color: 'var(--text-subtle)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.detail}</span> : <span />}
          </div>
        ))}
      </div>
    </article>
  )
}

function TaskRow({
  item,
  team,
  onSelect
}: {
  item: OverviewTaskItem
  /** 個人用（false）では担当を出さない */
  team: boolean
  onSelect: (id: string) => void
}): React.JSX.Element {
  const tone = reasonTone(item.reason)

  return (
    <button
      data-open-task={item.todoId}
      onClick={() => onSelect(item.todoId)}
      style={{
        width: '100%',
        background: 'var(--slate-900)',
        border: 'none',
        borderRadius: 12,
        padding: '12px 14px',
        cursor: 'pointer',
        textAlign: 'left'
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span
          style={{
            fontSize: 'var(--font-caption)',
            color: tone.color,
            background: tone.background,
            border: `1px solid ${tone.border}`,
            borderRadius: 999,
            padding: '2px 8px',
            flexShrink: 0
          }}
        >
          {reasonLabel(item.reason)}
        </span>
        {item.categoryName && (
          <span
            style={{
              fontSize: 'var(--font-caption)',
              color: dataInk(item.categoryColor ?? 'var(--indigo-300)'),
              background: `color-mix(in srgb, ${item.categoryColor ?? 'var(--indigo-500)'} 12.5%, transparent)`,
              borderRadius: 999,
              padding: '2px 8px',
              flexShrink: 0
            }}
          >
            {item.categoryName}
          </span>
        )}
        <span style={{ marginLeft: 'auto', fontSize: 'var(--font-caption)', color: 'var(--amber-400)' }}>
          優先度 {item.priority}
        </span>
      </div>

      <div style={{ marginTop: 10, fontSize: 'var(--font-control)', color: 'var(--gray-200)', fontWeight: 600, lineHeight: 1.45 }}>
        {item.title}
      </div>

      {team && <div style={{ marginTop: 7 }}>
        <AssigneeLabels assigneeName={item.assigneeName} assigneeColor={item.assigneeColor} coAssignees={item.coAssignees} label="担当" />
      </div>}

      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginTop: 10 }}>
        <span style={{ fontSize: 'var(--font-caption)', color: 'var(--blue-300)' }}>
          {formatDueLabel(item.dueDate)}
        </span>
        <span style={{ fontSize: 'var(--font-caption)', color: 'var(--green-300)' }}>
          進捗 {item.progress}%
        </span>
        {item.subTaskTotal > 0 && (
          <span style={{ fontSize: 'var(--font-caption)', color: 'var(--slate-300)' }}>
            サブタスク {item.subTaskDone}/{item.subTaskTotal}
          </span>
        )}
        <span style={{ fontSize: 'var(--font-caption)', color: 'var(--text-subtle)', marginLeft: 'auto' }}>
          {formatIdleLabel(item.updatedAt)}
        </span>
      </div>
    </button>
  )
}

function TaskList({
  title,
  subtitle,
  items,
  emptyLabel,
  team,
  onSelectTodo
}: {
  title: string
  subtitle?: string
  items: OverviewTaskItem[]
  emptyLabel: string
  team: boolean
  onSelectTodo: (id: string) => void
}): React.JSX.Element {
  return (
    <Section title={title} subtitle={subtitle}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {items.length === 0 ? (
          <div style={{ color: 'var(--text-subtle)', fontSize: 'var(--font-note)', padding: '8px 2px' }}>
            {emptyLabel}
          </div>
        ) : (
          items.map((item) => (
            <TaskRow key={`${title}-${item.todoId}`} item={item} team={team} onSelect={onSelectTodo} />
          ))
        )}
      </div>
    </Section>
  )
}

function CompletedSubTaskRow({
  item,
  team,
  onSelect
}: {
  item: OverviewCompletedSubTaskItem
  team: boolean
  onSelect: (id: string) => void
}): React.JSX.Element {
  return (
    <button
      data-open-task={item.todo_id}
      onClick={() => onSelect(item.todo_id)}
      style={{
        width: '100%',
        background: 'var(--slate-900)',
        border: 'none',
        borderRadius: 12,
        padding: '12px 14px',
        cursor: 'pointer',
        textAlign: 'left'
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span
          style={{
            fontSize: 'var(--font-caption)',
            color: 'var(--green-300)',
            background: 'var(--green-950)',
            border: '1px solid var(--green-800)',
            borderRadius: 999,
            padding: '2px 8px'
          }}
        >
          完了
        </span>
        {item.category_name && (
          <span
            style={{
              fontSize: 'var(--font-caption)',
              color: dataInk(item.category_color ?? 'var(--indigo-300)'),
              background: `color-mix(in srgb, ${item.category_color ?? 'var(--indigo-500)'} 12.5%, transparent)`,
              borderRadius: 999,
              padding: '2px 8px'
            }}
          >
            {item.category_name}
          </span>
        )}
        <span style={{ marginLeft: 'auto', fontSize: 'var(--font-caption)', color: 'var(--text-subtle)' }}>
          {formatDateTime(item.completed_at)}
        </span>
      </div>

      <div style={{ marginTop: 10, fontSize: 'var(--font-control)', color: 'var(--gray-200)', fontWeight: 600, lineHeight: 1.45 }}>
        {item.title}
      </div>
      <div style={{ marginTop: 6, fontSize: 'var(--font-caption)', color: 'var(--slate-400)' }}>
        親タスク: {item.todo_title}
      </div>
      {team && <div style={{ marginTop: 7, display: 'flex', gap: 12, flexWrap: 'wrap' }}>
        {item.assignee_name && (
          <AssigneeLabels assigneeName={item.assignee_name} assigneeColor={item.assignee_color} label="サブタスク担当" />
        )}
        <AssigneeLabels assigneeName={item.parent_assignee_name} assigneeColor={item.parent_assignee_color} coAssignees={item.parent_co_assignees} label="親担当" />
      </div>}
    </button>
  )
}

export function OverviewDashboard({
  todos,
  users,
  dataRevision,
  selectedAssigneeId,
  includePrivate,
  runningTodoId,
  timerStartTime,
  assigneePicker,
  onSelectTodo
}: Props): React.JSX.Element {
  const [data, setData] = useState<OverviewData | null>(null)
  const [notesById, setNotesById] = useState<Map<string, ProgressNote>>(() => new Map())
  const [loading, setLoading] = useState(true)
  const [stale, setStale] = useState(false)
  const [progressRevision, setProgressRevision] = useState(0)
  const lastScopeRef = useRef<string | null>(null)

  useEffect(() => {
    const unsubscribe = window.api.onDataChanged((scope) => {
      if (scope === 'progress') setProgressRevision((value) => value + 1)
    })
    return () => unsubscribe()
  }, [])

  useEffect(() => {
    let cancelled = false
    const scope = JSON.stringify([selectedAssigneeId, includePrivate])
    // 出す範囲が同じなら、表示を消さずに裏で差し替える（消すと、だれかがタスクを変えるたびに先頭へ戻ってしまう）
    const silent = lastScopeRef.current === scope
    lastScopeRef.current = scope

    const load = async (): Promise<void> => {
      if (!silent) {
        setLoading(true)
        setData(null)
      }
      try {
        const nextData = await window.api.overviewGetData({ assigneeId: selectedAssigneeId, includePrivate })
        // 返信スレッドは集計に含まれないので、同じ期間の進捗ログを別途取得する（失敗しても本文だけは表示できる）
        const nextNotes = await window.api.progressNoteGetByRange(nextData.activityFrom, nextData.activityTo).catch(() => [] as ProgressNote[])

        if (!cancelled) {
          setData(nextData)
          setStale(false)
          setNotesById(new Map(nextNotes.map((note) => [note.id, note])))
        }
      } catch {
        // 読めなかったときは、前に読んだ内容を残して、古いことだけを知らせる
        if (!cancelled) setStale(true)
      } finally {
        if (!cancelled) {
          setLoading(false)
        }
      }
    }

    load()

    return () => {
      cancelled = true
    }
    // timerStartTime は、同じタスクを計測したまま、操作がなかった時間を除いたときに変わる
  }, [dataRevision, runningTodoId, timerStartTime, selectedAssigneeId, includePrivate, progressRevision])

  const shownNoteIds = useMemo(() => new Set(
    (data?.memberActivity ?? []).flatMap((user) => user.notes.map((note) => note.id)).filter((id) => notesById.has(id))
  ), [data, notesById])

  const runningTodo = todos.find((todo) => todo.id === runningTodoId) ?? null
  const atRiskCount = data ? data.summary.overdueTasks + data.summary.dueSoonTasks : 0
  const selectedUser = selectedAssigneeId ? users.find((user) => user.id === selectedAssigneeId) : null
  const scopeLabel = users.length === 0
    ? '自分'
    : selectedAssigneeId === null
      ? '全員'
      : selectedAssigneeId === ''
        ? '未割り当て'
        : `${selectedUser?.display_name ?? '不明なユーザー'}${selectedUser?.is_active === 0 ? '（無効）' : ''}`
  const activityWorkMinutes = data?.memberActivity.reduce((sum, user) => sum + user.work_minutes, 0) ?? 0
  const activityLogCount = data?.memberActivity.reduce((sum, user) => sum + user.work_log_count, 0) ?? 0

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
      <ViewHeader name="概要" end={data && <span style={{ fontSize: 'var(--font-note)', color: 'var(--slate-400)' }}>{stale && <span role="status" style={{ marginRight: 10, color: 'var(--amber-300)' }}>最新の内容を読み込めませんでした</span>}未完了 {data.summary.activeTasks}件・完了 {data.summary.doneTasks}件</span>}>
        {assigneePicker}
      </ViewHeader>
      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', overflowWrap: 'anywhere', padding: 20 }}>
      {loading && !data ? (
        <div style={{ color: 'var(--text-subtle)', fontSize: 'var(--font-control)', paddingTop: 24 }}>
          ダッシュボードを読み込み中...
        </div>
      ) : null}

      {!loading && !data ? (
        <div style={{ color: 'var(--red-300)', fontSize: 'var(--font-control)', paddingTop: 24 }}>
          ダッシュボードの読み込みに失敗しました。
        </div>
      ) : null}

      {data && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(10rem, 100%), 1fr))', background: 'var(--gray-900)', borderRadius: 10 }}>
            <SummaryCard
              label="完了率"
              value={`${data.summary.completionRate}%`}
              detail={`${data.summary.doneTasks}/${data.summary.totalTasks}件 完了`}
              tone="var(--green-400)"
            />
            <SummaryCard
              label="進捗スコア"
              value={`${data.summary.completionScore}%`}
              detail={`進行中平均 ${data.summary.avgActiveProgress}%`}
              description="すべてのタスクの進み具合の平均（完了は100%として数える）。進行中平均は、進行中のタスクだけの進捗率の平均です"
              tone="var(--blue-400)"
            />
            <SummaryCard
              // 数えているのは完了していないタスク（未着手・進行中・保留中）。カンバンの「進行中」の列と混同しないように「未完了」と書く
              label="未完了"
              value={`${data.summary.activeTasks}`}
              detail="未着手・進行中・保留中"
              tone="var(--slate-50)"
            />
            <SummaryCard
              label="要注意"
              value={`${atRiskCount}`}
              detail={`期限超過 ${data.summary.overdueTasks}件 / 直近 ${data.summary.dueSoonTasks}件`}
              tone={atRiskCount > 0 ? 'var(--rose-400)' : 'var(--green-400)'}
            />
            <SummaryCard
              label="今日の作業"
              value={formatMinutes(data.summary.todayMinutes)}
              tone="var(--amber-400)"
            />
            <SummaryCard
              label="今週完了したサブタスク"
              value={`${data.summary.completedSubTasksThisWeek}件`}
              tone="var(--emerald-400)"
            />
          </div>

          <Section title={selectedAssigneeId === null && users.length > 0 ? 'メンバーそれぞれの活動' : `${scopeLabel}の活動`} subtitle={`${data.activityFrom}〜${data.activityTo}・作業 ${formatMinutes(activityWorkMinutes)} / ${activityLogCount}回 記録`}>
            {selectedAssigneeId === '' ? (
              <div style={{ color: 'var(--text-subtle)', fontSize: 'var(--font-note)', padding: '8px 2px' }}>
                未割り当てタスクには、メンバーに紐づく活動集計はありません。
              </div>
            ) : data.memberActivity.length === 0 ? (
              <div style={{ color: 'var(--text-subtle)', fontSize: 'var(--font-note)', padding: '8px 2px' }}>
                {users.length > 0 ? 'この期間に表示できるメンバー活動はありません。' : 'この期間の活動はありません。'}
              </div>
            ) : (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(320px, 100%), 1fr))', gap: 10, alignItems: 'start' }}>
                {data.memberActivity.map((user) => (
                  <MemberActivityCard
                    key={user.user_id ?? 'desktop'}
                    user={user}
                    notesById={notesById}
                    shownNoteIds={shownNoteIds}
                    onSelectTodo={onSelectTodo}
                  />
                ))}
              </div>
            )}
          </Section>

          <Section title="今週完了したサブタスク" subtitle={`${data.completedSubTasks.length}件を表示`}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {data.completedSubTasks.length === 0 ? (
                <div style={{ color: 'var(--text-subtle)', fontSize: 'var(--font-note)', padding: '8px 2px' }}>
                  今週完了したサブタスクはありません。
                </div>
              ) : (
                data.completedSubTasks.map((item) => (
                  <CompletedSubTaskRow key={item.id} item={item} team={users.length > 0} onSelect={onSelectTodo} />
                ))
              )}
            </div>
          </Section>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(26rem, 100%), 1fr))', gap: 16, alignItems: 'start' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 }}>
              <Section title="カテゴリ進捗" subtitle={`${data.categories.length}カテゴリ`}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {data.categories.map((category) => (
                    <CategoryRow key={category.categoryId ?? 'uncategorized'} category={category} />
                  ))}
                </div>
              </Section>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(260px, 100%), 1fr))', gap: 16 }}>
                <TaskList
                  team={users.length > 0}
                  title="期限が今日"
                  subtitle="期限が今日のタスク"
                  items={data.dueToday}
                  emptyLabel="期限が今日のタスクはありません。"
                  onSelectTodo={onSelectTodo}
                />
                <TaskList
                  team={users.length > 0}
                  title="完了間近"
                  subtitle="すぐ終わらせやすいタスク"
                  items={data.nearlyDone}
                  emptyLabel="完了間近のタスクはありません。"
                  onSelectTodo={onSelectTodo}
                />
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 }}>
              <Section title="いま取り組み中" subtitle={runningTodo ? 'タイマー計測中' : '計測中のタスクはありません'}>
                {runningTodo ? (
                  <button
                    data-open-task={runningTodo.id}
                    onClick={() => onSelectTodo(runningTodo.id)}
                    style={{
                      width: '100%',
                      background: 'var(--slate-900)',
                      border: 'none',
                      borderRadius: 14,
                      padding: '14px 16px',
                      cursor: 'pointer',
                      textAlign: 'left'
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontSize: 'var(--font-caption)', color: 'var(--green-400)', background: 'var(--green-950)', borderRadius: 999, padding: '2px 8px' }}>
                        計測中
                      </span>
                      {runningTodo.category_name && (
                        <span
                          style={{
                            fontSize: 'var(--font-caption)',
                            color: dataInk(runningTodo.category_color ?? 'var(--indigo-300)'),
                            background: `color-mix(in srgb, ${runningTodo.category_color ?? 'var(--indigo-500)'} 12.5%, transparent)`,
                            borderRadius: 999,
                            padding: '2px 8px'
                          }}
                        >
                          {runningTodo.category_name}
                        </span>
                      )}
                    </div>
                    <div style={{ marginTop: 10, fontSize: 'var(--font-control)', color: 'var(--slate-50)', fontWeight: 600 }}>
                      {runningTodo.title}
                    </div>
                    <div style={{ marginTop: 10, fontSize: 'var(--font-heading)', color: 'var(--green-400)', fontWeight: 700 }}>
                      <RunningElapsed startTime={timerStartTime} />
                    </div>
                  </button>
                ) : (
                  <div style={{ color: 'var(--text-subtle)', fontSize: 'var(--font-note)', padding: '8px 2px' }}>
                    どれかのタスクでタイマーを始めると、ここに表示されます。
                  </div>
                )}
              </Section>

              <TaskList
                team={users.length > 0}
                title="ウォッチリスト"
                subtitle="先に見たほうがいいタスク"
                items={data.risks}
                emptyLabel="急ぎの注意タスクはありません。"
                onSelectTodo={onSelectTodo}
              />
              <TaskList
                team={users.length > 0}
                title="高優先度"
                subtitle="重要度の高い進行中タスク"
                items={data.highPriority}
                emptyLabel="進行中の高優先度タスクはありません。"
                onSelectTodo={onSelectTodo}
              />
              <TaskList
                team={users.length > 0}
                title="停滞中"
                subtitle="しばらく更新がないタスク"
                items={data.stale}
                emptyLabel="停滞しているタスクはありません。"
                onSelectTodo={onSelectTodo}
              />
            </div>
          </div>
        </div>
      )}
      </div>
    </div>
  )
}
