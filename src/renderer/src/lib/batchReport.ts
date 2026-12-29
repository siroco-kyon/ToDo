// 報告タブの「まとめて報告」の計算と送信（React に依存しない）。
import type { ProgressNote, SubTask, TodoChangeEntry, WorkLogSummaryRow } from '../types'

const NOTE_HEADINGS = ['やったこと', '次にやること', '困っていること']

/** 一覧には別の人のタスクもあるため、件数の差ではなく対象のIDで照らし合わせる。 */
export function batchPendingScope(
  batch: readonly { todo: { id: string }; pending: boolean }[],
  rows: readonly { todo: { id: string } }[]
): { total: number; outside: number } {
  const pending = batch.filter((row) => row.pending)
  if (!pending.length) return { total: 0, outside: 0 }
  const listed = new Set(rows.map((row) => row.todo.id))
  return { total: pending.length, outside: pending.filter((row) => !listed.has(row.todo.id)).length }
}

/** 自分が書いた、いちばん新しい進捗ログ */
export function latestOwnNote<T extends Pick<ProgressNote, 'user_id' | 'created_at'>>(notes: readonly T[], userId: string): T | null {
  return notes.reduce<T | null>((latest, note) =>
    note.user_id === userId && (!latest || note.created_at > latest.created_at) ? note : latest, null)
}

function headingOf(line: string): { name: string; rest: string } | null {
  const match = /^\s*([^：:]+?)\s*[：:]\s*(.*)$/.exec(line)
  return match && NOTE_HEADINGS.includes(match[1]) ? { name: match[1], rest: match[2] } : null
}

/** 進捗ログの「次にやること」の中身（同じ行と、次の見出しまでの行）。見出しがない・中身がないときは null */
export function nextActionOf(body: string): string | null {
  const found: string[] = []
  let inside = false
  for (const line of body.split(/\r?\n/)) {
    const heading = headingOf(line)
    if (heading) {
      inside = heading.name === '次にやること'
      if (inside && heading.rest) found.push(heading.rest)
    } else if (inside) {
      found.push(line)
    }
  }
  return found.join('\n').trim() || null
}

export interface ChangesSince {
  progress: { from: number; to: number } | null
  due: { from: string | null; to: string | null } | null
  finishedSubTasks: string[]
}

/** 前回の報告より後の変化。何度も変えたときは、最初と最後の値にまとめる（changes は古い順） */
export function changesSince(
  todoId: string,
  subTasks: ReadonlyArray<Pick<SubTask, 'id' | 'title' | 'done'>>,
  changes: ReadonlyArray<Pick<TodoChangeEntry, 'todo_id' | 'subtask_id' | 'field' | 'old_value' | 'new_value' | 'created_at'>>,
  sinceIso: string
): ChangesSince {
  const later = changes.filter((change) => change.todo_id === todoId && change.created_at > sinceIso)
  const ends = (field: string): { from: string | null; to: string | null } | null => {
    const list = later.filter((change) => change.subtask_id == null && change.field === field)
    if (list.length === 0) return null
    const from = list[0].old_value
    const to = list[list.length - 1].new_value
    return from === to ? null : { from, to }
  }
  const progress = ends('progress')
  const due = ends('due_date')
  const finishedIds = new Set(later.filter((change) => change.subtask_id != null && change.field === 'progress' && Number(change.new_value) >= 100).map((change) => change.subtask_id))
  return {
    progress: progress && { from: Number(progress.from ?? 0), to: Number(progress.to ?? 0) },
    due: due && { from: due.from?.slice(0, 10) ?? null, to: due.to?.slice(0, 10) ?? null },
    finishedSubTasks: subTasks.filter((subTask) => subTask.done === 1 && finishedIds.has(subTask.id)).map((subTask) => subTask.title)
  }
}

export interface OwnWork {
  seconds: number
  /** 計測を止めたときに書いたメモ（古い順。同じ文は1つにする） */
  memos: string[]
}

/** sinceIso より後の、自分の作業時間と停止メモ。途中で報告した記録は、報告のあとの分だけを数える */
export function ownWorkSince(todoId: string, logs: ReadonlyArray<Pick<WorkLogSummaryRow, 'todo_id' | 'start_time' | 'end_time' | 'duration_seconds' | 'note'>>, sinceIso: string): OwnWork {
  const since = Date.parse(sinceIso)
  const later = logs.filter((log) => log.todo_id === todoId && Date.parse(log.end_time) > since)
    .sort((a, b) => a.end_time.localeCompare(b.end_time))
  return {
    seconds: later.reduce((sum, log) => sum + Math.min(log.duration_seconds, (Date.parse(log.end_time) - Math.max(since, Date.parse(log.start_time))) / 1000), 0),
    memos: [...new Set(later.map((log) => log.note.trim()).filter(Boolean))]
  }
}

/** 「文に入れる」で欄に入れる行（終わったサブタスク・進捗の変化・停止メモ） */
export function factLines(changes: ChangesSince | null, work: OwnWork | null): string[] {
  return [
    ...(changes && changes.finishedSubTasks.length > 0 ? [`終わったサブタスク: ${changes.finishedSubTasks.join('、')}`] : []),
    ...(changes?.progress ? [progressFact(changes)!] : []),
    ...(work?.memos ?? [])
  ]
}

export function progressFact(changes: Pick<ChangesSince, 'progress'>): string | null {
  return changes.progress && `進捗 ${changes.progress.from}% → ${changes.progress.to}%`
}

/** 入れてあった事実の行を書き換える。next が null なら、その行だけを消す */
export function replaceFactLine(draft: string, line: string, next: string | null): string {
  return draft.split('\n').flatMap((item) => item !== line ? [item] : next === null ? [] : [next]).join('\n')
}

const PROGRESS_FACT = /^進捗 \d+% → \d+%$/
const FINISHED_FACT = '終わったサブタスク: '

/** 前に入れた「終わったサブタスク」の行か（自分で書き足した行は書き換えない） */
const isEarlierList = (line: string, finished: string): boolean => {
  const names = new Set(finished.slice(FINISHED_FACT.length).split('、'))
  return line.slice(FINISHED_FACT.length).split('、').every((name) => names.has(name))
}

/** 書きかけの文に、まだ入っていない行だけを足す。ひな形の「やったこと：」があれば、その中に入れる */
export function withFactLines(draft: string, facts: readonly string[]): string {
  // 入れたあとに進捗を変えた・サブタスクがもう1つ終わったときは、前に入れた行を書き換える
  const progress = facts.find((line) => PROGRESS_FACT.test(line))
  const finished = facts.find((line) => line.startsWith(FINISHED_FACT))
  const current = draft.split('\n').map((line) => progress && PROGRESS_FACT.test(line) ? progress
    : finished && line.startsWith(FINISHED_FACT) && isEarlierList(line, finished) ? finished : line).join('\n')
  const missing = facts.filter((line) => !current.includes(line))
  if (missing.length === 0) return current
  const lines = current.trimEnd() === '' ? [] : current.trimEnd().split('\n')
  const done = lines.findIndex((line) => headingOf(line)?.name === 'やったこと')
  const next = done < 0 ? -1 : lines.findIndex((line, index) => index > done && headingOf(line) != null)
  lines.splice(next < 0 ? lines.length : next, 0, ...missing)
  return lines.join('\n')
}

export type SendState =
  | { status: 'idle' }
  | { status: 'sending' }
  | { status: 'sent' }
  /** attempted: 応答がなく、投稿できたか分からない文。送り直す前に、もう載っていないかを確かめる */
  | { status: 'failed'; message: string; attempted: string | null; knownNoteIds: readonly string[] | null }

export interface SendItem {
  todoId: string
  body: string
  needsDiscussion: boolean
  state: SendState
  /** 画面を開いたときにあった進捗ログのID（読めていなければ null） */
  knownNoteIds: readonly string[] | null
}

type PostedNote = Pick<ProgressNote, 'id' | 'user_id' | 'body' | 'needs_discussion'>

export interface SendApi {
  userId: string
  create: (todoId: string, body: string, needsDiscussion: boolean) => Promise<unknown>
  listNotes: (todoId: string) => Promise<readonly PostedNote[]>
  setNeedsDiscussion: (id: string, value: boolean) => Promise<unknown>
}

const messageOf = (error: unknown): string => error instanceof Error && error.message ? error.message : '投稿できませんでした'
const httpStatusOf = (error: unknown): number | null => {
  const status = (error as { status?: unknown } | null)?.status
  return typeof status === 'number' ? status : null
}

/**
 * 上から1件ずつ送る。1件失敗しても次へ進むが、サーバーに届かない・ログインが切れたときは残りを送らない。
 * 結果が分からなかった行は、送り直す前に投稿済みかを確かめ、届いていれば「要相談」だけを合わせる。
 */
export async function sendReports(items: readonly SendItem[], api: SendApi, onState: (todoId: string, state: SendState) => void): Promise<{ sent: string[]; failed: number }> {
  const sent: string[] = []
  let failed = 0
  for (const item of items) {
    if (item.state.status === 'sent') continue
    const previous = item.state
    let known = previous.status === 'failed' ? previous.knownNoteIds ?? item.knownNoteIds : item.knownNoteIds
    const fail = (message: string, attempted: string | null): void => {
      failed += 1
      onState(item.todoId, { status: 'failed', message, attempted, knownNoteIds: known })
    }
    onState(item.todoId, { status: 'sending' })

    let posted: PostedNote | undefined
    const attempted = previous.status === 'failed' ? previous.attempted : null
    if (known == null || attempted != null) {
      try {
        const notes = await api.listNotes(item.todoId)
        if (attempted != null && known != null) {
          const before = known
          posted = notes.find((note) => note.user_id === api.userId && !before.includes(note.id) && note.body.trim() === attempted.trim())
          if (posted && attempted.trim() !== item.body.trim()) {
            fail('書き直す前の文は投稿できていました。書き直した文も送るときは、もう一度押してください', null)
            continue
          }
        }
        // 印の保存に失敗したら、次も同じ投稿を探せるように送信前のIDを保つ。
        if (!posted) known = notes.map((note) => note.id)
      } catch (error) {
        fail(messageOf(error), attempted)
        break
      }
    }

    try {
      if (!posted) {
        await api.create(item.todoId, item.body, item.needsDiscussion)
      } else if (Boolean(posted.needs_discussion) !== item.needsDiscussion) {
        await api.setNeedsDiscussion(posted.id, item.needsDiscussion)
      }
    } catch (error) {
      const status = httpStatusOf(error)
      const refused = status != null && status >= 400 && status < 500
      fail(messageOf(error), refused && !posted ? null : item.body)
      if (status == null || status === 401) break
      continue
    }

    sent.push(item.todoId)
    onState(item.todoId, { status: 'sent' })
  }
  return { sent, failed }
}
