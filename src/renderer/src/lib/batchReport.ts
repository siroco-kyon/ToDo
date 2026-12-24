// 報告タブの「まとめて報告」の計算と送信（React に依存しない）。
import type { ProgressNote, SubTask, TodoChangeEntry } from '../types'

const NOTE_HEADINGS = ['やったこと', '次にやること', '困っていること']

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

export type SendState =
  | { status: 'idle' }
  | { status: 'sending' }
  | { status: 'sent' }
  /** 投稿はできたが、要相談の印だけ付けられなかった */
  | { status: 'flagFailed'; noteId: string; message: string }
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

export interface SendApi {
  userId: string
  create: (todoId: string, body: string) => Promise<{ id: string }>
  setNeedsDiscussion: (noteId: string) => Promise<unknown>
  listNotes: (todoId: string) => Promise<ReadonlyArray<Pick<ProgressNote, 'id' | 'user_id' | 'body'>>>
}

const messageOf = (error: unknown): string => error instanceof Error && error.message ? error.message : '投稿できませんでした'
const httpStatusOf = (error: unknown): number | null => {
  const status = (error as { status?: unknown } | null)?.status
  return typeof status === 'number' ? status : null
}

/**
 * 上から1件ずつ送る。1件失敗しても次へ進むが、サーバーに届かない・ログインが切れたときは残りを送らない。
 * 投稿の Api には二重送信を防ぐ番号がないので、結果が分からなかった行は、送り直す前に投稿済みかを確かめる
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

    let noteId = previous.status === 'flagFailed' ? previous.noteId : null
    const attempted = previous.status === 'failed' ? previous.attempted : null
    if (!noteId && (known == null || attempted != null)) {
      try {
        const notes = await api.listNotes(item.todoId)
        if (attempted != null && known != null) {
          const before = known
          const posted = notes.find((note) => note.user_id === api.userId && !before.includes(note.id) && note.body.trim() === attempted.trim())
          if (posted && attempted.trim() !== item.body.trim()) {
            fail('書き直す前の文は投稿できていました。書き直した文も送るときは、もう一度押してください', null)
            continue
          }
          noteId = posted?.id ?? null
        }
        known = notes.map((note) => note.id)
      } catch (error) {
        fail(messageOf(error), attempted)
        break
      }
    }

    if (!noteId) {
      try {
        noteId = (await api.create(item.todoId, item.body)).id
      } catch (error) {
        const status = httpStatusOf(error)
        const refused = status != null && status >= 400 && status < 500
        fail(messageOf(error), refused ? null : item.body)
        if (status == null || status === 401) break
        continue
      }
    }

    if (item.needsDiscussion) {
      try {
        await api.setNeedsDiscussion(noteId)
      } catch (error) {
        failed += 1
        onState(item.todoId, { status: 'flagFailed', noteId, message: messageOf(error) })
        if (httpStatusOf(error) == null) break
        continue
      }
    }
    sent.push(item.todoId)
    onState(item.todoId, { status: 'sent' })
  }
  return { sent, failed }
}
