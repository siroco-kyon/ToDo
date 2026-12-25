import crypto from 'crypto'
import { getDb } from './connection'
import { excludedFromTeamReport, requireTodoAccess } from './todo-access'
import { MEETING_ALL, type MeetingNote, type MeetingNoteResult, type MeetingOverview, type MeetingRecord, type MeetingSummary, type MeetingTask } from '../shared/meetings'

/** 終え忘れた定例は、始めてからこの時間がたったら終わったものとして扱う */
const LEFT_OPEN_MS = 12 * 60 * 60 * 1000
const MAX_NOTE_LENGTH = 20000

type Viewer = { id: string; role: string }
interface MeetingRow { id: string; started_at: string; ended_at: string | null; started_by: string | null; started_by_name: string | null }

const NOT_FOUND = 'この定例の記録は削除されています'

// 自分だけのタスクと、旧カテゴリから移して判断が済んでいないタスクは、チームの記録に出さない
const TASK_SQL = `
  SELECT mt.meeting_id, mt.todo_id, mt.member_id, member.display_name AS member_name, t.title, t.status, t.progress, t.due_date, t.completed_at,
         t.archived_at IS NOT NULL AND t.completed_at IS NULL AS cancelled,
         t.assignee_id, u.display_name AS assignee_name, u.color AS assignee_color, m.started_at AS decided_at
  FROM MeetingTodos mt
  JOIN Meetings m ON m.id = mt.meeting_id
  JOIN Todos t ON t.id = mt.todo_id
  LEFT JOIN Users member ON member.id = mt.member_id
  LEFT JOIN Users u ON u.id = t.assignee_id
  WHERE t.personal_owner_id IS NULL AND t.legacy_excluded = 0`

// 空白と改行だけのメモは「なし」と数える（SQLite の TRIM は、指定しないと半角空白しか除かない）
const WRITTEN_NOTE_SQL = "TRIM(body, char(9, 10, 11, 12, 13, 32, 160, 12288)) <> ''"

type TaskRow = Omit<MeetingTask, 'cancelled'> & { meeting_id: string; cancelled: number }

function toTask({ meeting_id: _meetingId, cancelled, ...row }: TaskRow): MeetingTask {
  return { ...row, cancelled: Boolean(cancelled) }
}

function meetingRow(where: string, ...params: unknown[]): MeetingRow | undefined {
  return getDb().prepare(`SELECT m.id, m.started_at, m.ended_at, m.started_by, u.display_name AS started_by_name
    FROM Meetings m LEFT JOIN Users u ON u.id = m.started_by WHERE ${where}`).get(...params) as MeetingRow | undefined
}

function noteRows(meetingId: string): MeetingNote[] {
  return getDb().prepare(`SELECT n.member_id, member.display_name AS member_name, n.body, n.version,
      writer.display_name AS updated_by_name, n.updated_at
    FROM MeetingNotes n
    LEFT JOIN Users member ON member.id = n.member_id
    LEFT JOIN Users writer ON writer.id = n.updated_by
    WHERE n.meeting_id = ? ORDER BY n.rowid`).all(meetingId) as MeetingNote[]
}

function toRecord(row: MeetingRow | undefined): MeetingRecord | null {
  if (!row) return null
  const tasks = getDb().prepare(`${TASK_SQL} AND mt.meeting_id = ? ORDER BY mt.rowid`).all(row.id) as TaskRow[]
  return { ...row, notes: noteRows(row.id), tasks: tasks.map(toTask) }
}

/** 画面に出るメモか決まったことがあるか（取りやめたタスクは数えない） */
function hasContent(meetingId: string): boolean {
  return Boolean(getDb().prepare(`SELECT 1 WHERE EXISTS (SELECT 1 FROM MeetingNotes WHERE meeting_id = @id AND ${WRITTEN_NOTE_SQL})
    OR EXISTS (SELECT 1 FROM (${TASK_SQL}) task WHERE task.meeting_id = @id AND task.cancelled = 0)`).get({ id: meetingId }))
}

/** 終え忘れて残っている定例を閉じる。何も書かれていなければ記録に出さない（次の「前回から」を、空の定例で区切らないため） */
function closeLeftOpen(now: Date): void {
  const left = meetingRow('m.ended_at IS NULL AND m.started_at < ?', new Date(now.getTime() - LEFT_OPEN_MS).toISOString())
  if (!left) return
  getDb().prepare(`UPDATE Meetings SET discarded = @discarded, ended_at = MAX(started_at,
      COALESCE((SELECT MAX(updated_at) FROM MeetingNotes WHERE meeting_id = @id), ''),
      COALESCE((SELECT MAX(created_at) FROM MeetingTodos WHERE meeting_id = @id), ''))
    WHERE id = @id`).run({ id: left.id, discarded: hasContent(left.id) ? 0 : 1 })
}

/**
 * 残さずに終えた定例を、記録に戻す。終えたときに書いていた人の文は、少し遅れて届く。
 * 消してしまうと届いた文の行き先がなくなるので、残さない印（discarded）を付けておくだけにしている
 */
function keepRecord(meetingId: string): void {
  getDb().prepare('UPDATE Meetings SET discarded = 0 WHERE id = ? AND discarded = 1').run(meetingId)
}

export function getMeetingOverview(now = new Date()): MeetingOverview {
  return getDb().transaction((): MeetingOverview => {
    closeLeftOpen(now)
    const previous = toRecord(meetingRow('m.ended_at IS NOT NULL AND m.discarded = 0 ORDER BY m.started_at DESC, m.rowid DESC LIMIT 1'))
    // 前回より前に決まったものは、前回のときにまだ終わっていなかった分だけを出す
    const homework = getDb().prepare(`${TASK_SQL} AND m.ended_at IS NOT NULL AND m.discarded = 0 AND (t.archived_at IS NULL OR t.completed_at IS NOT NULL)
        AND (m.id = @id OR t.completed_at IS NULL OR t.completed_at >= @since)
      ORDER BY t.completed_at IS NOT NULL, t.due_date IS NULL, t.due_date, mt.rowid`)
      .all({ id: previous?.id ?? '', since: previous?.started_at ?? '' }) as TaskRow[]
    return { current: toRecord(meetingRow('m.ended_at IS NULL')), previous, homework: homework.map(toTask) }
  })()
}

/** 終わった定例（新しい順） */
export function listMeetings(): MeetingSummary[] {
  return getDb().prepare(`SELECT m.id, m.started_at, m.ended_at,
      (SELECT COUNT(*) FROM MeetingNotes n WHERE n.meeting_id = m.id AND ${WRITTEN_NOTE_SQL}) AS note_count,
      (SELECT COUNT(*) FROM (${TASK_SQL}) task WHERE task.meeting_id = m.id AND task.cancelled = 0) AS task_count
    FROM Meetings m WHERE m.ended_at IS NOT NULL AND m.discarded = 0 ORDER BY m.started_at DESC, m.rowid DESC`).all() as MeetingSummary[]
}

export function getMeeting(id: string): MeetingRecord {
  const record = toRecord(meetingRow('m.id = ? AND m.discarded = 0', id))
  if (!record) throw new Error(NOT_FOUND)
  return record
}

/** 定例を始める。ほかの人が先に始めていれば、その定例に入る */
export function startMeeting(viewer: Viewer, now = new Date()): MeetingOverview {
  return getDb().transaction((): MeetingOverview => {
    closeLeftOpen(now)
    if (!meetingRow('m.ended_at IS NULL')) {
      getDb().prepare('INSERT INTO Meetings (id, started_at, started_by) VALUES (?, ?, ?)').run(crypto.randomUUID(), now.toISOString(), viewer.id)
    }
    return getMeetingOverview(now)
  })()
}

function requireMember(memberId: unknown): string {
  if (typeof memberId !== 'string' || (memberId !== '' && memberId !== MEETING_ALL
    && !getDb().prepare('SELECT 1 FROM Users WHERE id = ?').get(memberId))) throw new Error('担当者が見つかりません')
  return memberId
}

/**
 * メモを保存する。version は読んだときの版（まだメモがなければ 0）で、先にほかの人が書き換えていたら保存せず conflict を返す。
 * 終わった定例でも受け付ける（保存できずに残っていた文が、終わったあとに届くことがあるため）
 */
export function saveMeetingNote(viewer: Viewer, meetingId: string, input: { memberId?: unknown; body?: unknown; version?: unknown }, now = new Date()): MeetingNoteResult & { changed: boolean } {
  return getDb().transaction(() => {
    if (!meetingRow('m.id = ?', meetingId)) throw new Error(NOT_FOUND)
    const memberId = requireMember(input.memberId)
    if (typeof input.body !== 'string' || !Number.isInteger(input.version)) throw new Error('メモの内容が不正です')
    if (input.body.length > MAX_NOTE_LENGTH) throw new Error(`メモは${MAX_NOTE_LENGTH.toLocaleString('ja-JP')}文字以内で入力してください`)
    const read = (): MeetingNote => noteRows(meetingId).find((note) => note.member_id === memberId)
      ?? { member_id: memberId, member_name: null, body: '', version: 0, updated_by_name: null, updated_at: '' }
    const saved = read()
    if (saved.body === input.body) return { note: saved, conflict: false, changed: false }
    if (saved.version !== input.version) return { note: saved, conflict: true, changed: false }
    getDb().prepare(`INSERT INTO MeetingNotes (meeting_id, member_id, body, version, updated_by, updated_at) VALUES (@meetingId, @memberId, @body, 1, @by, @at)
      ON CONFLICT (meeting_id, member_id) DO UPDATE SET body = @body, version = version + 1, updated_by = @by, updated_at = @at`)
      .run({ meetingId, memberId, body: input.body, by: viewer.id, at: now.toISOString() })
    if (input.body.trim()) keepRecord(meetingId)
    return { note: read(), conflict: false, changed: true }
  })()
}

/** 定例で決まったタスクとして記録する */
export function addMeetingTodo(viewer: Viewer, meetingId: string, input: { memberId?: unknown; todoId?: unknown }, now = new Date()): MeetingRecord {
  return getDb().transaction(() => {
    if (!meetingRow('m.id = ?', meetingId)) throw new Error(NOT_FOUND)
    const memberId = requireMember(input.memberId)
    requireTodoAccess(viewer, input.todoId, true)
    const todoId = input.todoId as string
    if (excludedFromTeamReport(todoId)) throw new Error('自分だけのタスクは、定例の記録に入れられません')
    getDb().prepare('INSERT OR IGNORE INTO MeetingTodos (meeting_id, todo_id, member_id, created_at) VALUES (?, ?, ?, ?)')
      .run(meetingId, todoId, memberId, now.toISOString())
    keepRecord(meetingId)
    return getMeeting(meetingId)
  })()
}

/** 定例を終える。keep が false でも、何か書かれていれば残す（終える直前にほかの人が書いたものを消さないため） */
export function finishMeeting(viewer: Viewer, id: string, keep: boolean, now = new Date()): MeetingOverview {
  return getDb().transaction((): MeetingOverview => {
    const meeting = meetingRow('m.id = ?', id)
    if (meeting?.ended_at === null) {
      getDb().prepare('UPDATE Meetings SET ended_at = ?, ended_by = ?, discarded = ? WHERE id = ?')
        .run(now.toISOString(), viewer.id, keep || hasContent(id) ? 0 : 1, id)
    }
    return getMeetingOverview(now)
  })()
}

/** 終わった定例の記録を消す（始めた人と管理者だけ）。定例で作ったタスクは残る */
export function deleteMeeting(viewer: Viewer, id: string): MeetingOverview {
  return getDb().transaction((): MeetingOverview => {
    const meeting = meetingRow('m.id = ? AND m.discarded = 0', id)
    if (!meeting) throw new Error(NOT_FOUND)
    if (meeting.ended_at === null) throw new Error('進行中の定例は、終えてから削除してください')
    if (viewer.role !== 'admin' && meeting.started_by !== viewer.id) throw new Error('この記録を削除できるのは、定例を始めた人と管理者だけです')
    getDb().prepare('DELETE FROM Meetings WHERE id = ?').run(id)
    return getMeetingOverview()
  })()
}
