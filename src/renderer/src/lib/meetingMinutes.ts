import { formatMinutes as hoursAndMinutes } from './workHours'
import { MEETING_ALL, type MeetingRecord, type MeetingTask } from '../../../../server/src/shared/meetings'
import { formatShortDate, isoToDateKey } from './dueDate'
import type { MeetingChange, MeetingChangeSummary } from './meetingChanges'

// 定例の議事録（Markdown）と、日付・時間の書き方（React 非依存）

export interface MinutesPerson {
  key: string
  label: string
  color?: string | null
  /** 話した時間。分からなければ書かない */
  seconds?: number
  /** 決まってタスクにしたもの。チーム用は、今の進み具合を見せられるように元のタスクも持つ */
  tasks: Array<{ text: string; task?: MeetingTask }>
  note: string
}

export interface Minutes {
  startedAt: number
  endedAt: number
  /** 「報告の期間: …」など、時間の前に書く行 */
  lines?: string[]
  /** 会議の時間。中断した時間を除いたとき */
  activeSeconds?: number
  people: MinutesPerson[]
  /** 相談中のまま残った件。いま終えようとしている定例の議事録にだけ入れる（あとから読む記録では分からない） */
  leftDiscussions?: string[]
}

export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

export function formatMinutes(seconds: number): string {
  const minutes = Math.round(seconds / 60)
  return minutes < 1 ? '1分未満' : hoursAndMinutes(minutes)
}

export function formatClock(time: number): string {
  const date = new Date(time)
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

/** 「12/24（木）」 */
export function formatMeetingDay(time: number): string {
  const date = new Date(time)
  return `${formatShortDate(isoToDateKey(date.toISOString()))}（${['日', '月', '火', '水', '木', '金', '土'][date.getDay()]}）`
}

/** 担当者を、全体・人の並び・未割り当ての順に並べるための番号 */
export function memberRank(memberId: string, userIds: string[]): number {
  if (memberId === MEETING_ALL) return -1
  if (memberId === '') return Number.MAX_SAFE_INTEGER
  const index = userIds.indexOf(memberId)
  return index < 0 ? userIds.length : index
}

/** 担当者の名前。削除した人は、記録に付いている名前を使う */
export function memberName(memberId: string, users: Array<{ id: string; display_name: string }>, record?: Pick<MeetingRecord, 'notes' | 'tasks'> | null): string {
  if (memberId === MEETING_ALL) return '全体'
  if (memberId === '') return '未割り当て'
  return users.find((user) => user.id === memberId)?.display_name
    ?? [...(record?.notes ?? []), ...(record?.tasks ?? [])].find((row) => row.member_id === memberId && row.member_name)?.member_name ?? '削除したユーザー'
}

export function meetingTaskText(task: MeetingTask): string {
  const details = [task.assignee_name, task.due_date ? `期限 ${formatShortDate(task.due_date)}` : null].filter(Boolean).join('・')
  return details ? `${task.title}（${details}）` : task.title
}

/** 記録に出てくる担当者（メモか決まったことがある人）を、見せる順に返す */
export function recordMembers(record: Pick<MeetingRecord, 'notes' | 'tasks'>, userIds: string[]): string[] {
  const members = new Set([
    ...record.notes.filter((note) => note.body.trim()).map((note) => note.member_id),
    ...record.tasks.filter((task) => !task.cancelled).map((task) => task.member_id)
  ])
  return [...members].sort((a, b) => memberRank(a, userIds) - memberRank(b, userIds))
}

export function recordMinutes(record: MeetingRecord, users: Array<{ id: string; display_name: string; color?: string | null }>, spentSeconds: Record<string, number> = {}, now = Date.now()): Minutes {
  const userIds = users.map((user) => user.id)
  const spoke = Object.keys(spentSeconds).filter((memberId) => spentSeconds[memberId] >= 1)
  const members = [...new Set([...recordMembers(record, userIds), ...spoke])].sort((a, b) => memberRank(a, userIds) - memberRank(b, userIds))
  return {
    startedAt: Date.parse(record.started_at),
    endedAt: record.ended_at ? Date.parse(record.ended_at) : now,
    people: members.map((memberId) => ({
      key: memberId,
      label: memberName(memberId, users, record),
      color: users.find((user) => user.id === memberId)?.color,
      seconds: spentSeconds[memberId],
      tasks: record.tasks.filter((task) => task.member_id === memberId && !task.cancelled).map((task) => ({ text: meetingTaskText(task), task })),
      note: record.notes.find((note) => note.member_id === memberId)?.body ?? ''
    }))
  }
}

export function meetingMinutesMarkdown({ startedAt, endedAt, lines = [], activeSeconds, people, leftDiscussions = [] }: Minutes): string {
  const text = [
    `# 定例 ${formatMeetingDay(startedAt)}`,
    '',
    ...lines.map((line) => `- ${line}`),
    `- 時間: ${formatClock(startedAt)}〜${formatClock(endedAt)}（${formatMinutes(activeSeconds ?? (endedAt - startedAt) / 1000)}${activeSeconds != null ? '。中断した時間を除く' : ''}）`
  ]
  for (const { label, seconds = 0, tasks, note } of people) {
    if (seconds < 1 && !note.trim() && tasks.length === 0) continue
    text.push('', `## ${label}${seconds >= 1 ? `（${formatMinutes(seconds)}）` : ''}`)
    if (tasks.length > 0) text.push('- 決まったこと（タスクにしたもの）', ...tasks.map((task) => `  - ${task.text}`))
    if (note.trim()) text.push('- メモ', ...note.trim().split('\n').map((line) => `  ${line}`))
  }
  if (leftDiscussions.length > 0) text.push('', '## 相談中のまま残った件', ...leftDiscussions.map((item) => `- ${item}`))
  return `${text.join('\n')}\n`
}

/** 最初の画面の内容（前回の宿題と、前回からの変化） */
export function changesMarkdown(title: string, summary: MeetingChangeSummary, homework: MeetingTask[] | null): string {
  const line = ({ title: name, detail, meta, linked }: MeetingChange): string[] => [
    `- ${name}${detail ? `: ${detail}` : ''}${meta ? `（${meta}）` : ''}`,
    ...linked.map((item) => `  - 連動: ${item.title}: ${item.detail}`)
  ]
  const sections: Array<[string, string[]]> = [
    ...(homework ? [['前回の宿題', homework.map((task) => `- ${task.completed_at ? '済み' : 'まだ'}: ${meetingTaskText(task)}`)] as [string, string[]]] : []),
    ['決めたいこと', summary.discussions.flatMap(line)],
    ['遅れているもの', summary.late.flatMap(line)],
    ['予定の変更', summary.moved.flatMap(line)],
    ['完了', summary.done.flatMap(line)]
  ]
  return `# ${title}\n${sections.map(([heading, lines]) => `\n## ${heading}\n${lines.join('\n') || 'なし'}\n`).join('')}`
}
