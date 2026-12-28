import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useUnloadGuard } from '../hooks/useUnloadGuard'
import { readStoredDrafts, useStoredDrafts } from '../hooks/useStoredDrafts'
import { changesSince, latestOwnNote, nextActionOf, sendReports, type ChangesSince, type SendState } from '../lib/batchReport'
import { formatShortDate, isoToDateKey, toDateKey } from '../lib/dueDate'
import { restAfterSent } from '../lib/draftText'
import { announceProgressDraftChanges, subscribeProgressDraftChanges } from '../lib/legacyProgressDrafts'
import { isProgressDraftSending, lockProgressDrafts } from '../lib/progressDraftLock'
import { mainButtonStyle, plainButtonStyle } from '../lib/buttonStyles'
import { serverNow } from '../lib/serverClock'
import { keepInPlace, rowInView } from '../lib/taskOpener'
import type { ProgressNote, PublicUser, SubTask, Todo, TodoChangeEntry, UpdateTodoInput } from '../types'
import { MentionTextarea } from './MentionTextarea'
import { ON_TRACK_NOTE, cleanProgressNote } from './ProgressNoteHelpers'
import { ProgressSlider } from './ProgressSlider'

export interface BatchReportRow {
  todo: Todo
  subTasks: SubTask[]
  /** 自分が主担当で、この期間にまだ報告がない */
  pending: boolean
  /** 報告済み、または自分は副担当で任意に書ける */
  extra: boolean
  /** 「2日超過」「約3日遅れ」など。あるときは「予定どおり」を出さない */
  lateReasons: string[]
  dueText: string
  dueColor: string | undefined
  isCoAssignee: boolean
  /** 同じタスクの別の担当が、この期間に書いた報告 */
  othersReport: string | null
  /** この期間に自分が書いた、いちばん新しい進捗ログの日時 */
  ownReportAt: string | null
}

interface PreviousInfo {
  note: ProgressNote | null
  changes: ChangesSince | null
  noteIds: string[]
}

// 詳細の進捗ログの欄と同じ下書きを使う（どちらから書いても続きになる）
const draftKey = (userId: string, todoId: string): string => `progress-note-draft:${userId}:${todoId}`
function readDraft(userId: string, todoId: string): string {
  try { return window.localStorage.getItem(draftKey(userId, todoId)) ?? '' } catch { return '' }
}
function writeDraft(userId: string, todoId: string, value: string): void {
  try {
    if (value) window.localStorage.setItem(draftKey(userId, todoId), value)
    else window.localStorage.removeItem(draftKey(userId, todoId))
    announceProgressDraftChanges([draftKey(userId, todoId)])
  } catch { /* 残せなくても、このまま書いて投稿できる */ }
}

const discussionKey = (userId: string): string => 'batch-discussion:' + userId

/** 未報告が0件でも、報告済みの行や完了後の書きかけに戻れるようにする */
export function canReopenBatch(rows: BatchReportRow[], userId: string): boolean {
  const discussion = readStoredDrafts(discussionKey(userId))
  return rows.some(({ todo, extra }) => extra || discussion[todo.id] || (todo.status === 'done' && readDraft(userId, todo.id)))
}

/** 自分の担当で、まだ報告していないタスクを1枚に並べ、書いた分だけをまとめて投稿する */
export function BatchReport({ rows, startAt, userId, mentionUsers, periodText, onUpdateTask, onSelectTodo, onSendingChange, onSent, onClose }: {
  rows: BatchReportRow[]
  /** 全画面の詳細から戻ったときに、続きを書けるようにするタスク */
  startAt?: string
  userId: string
  mentionUsers: PublicUser[]
  periodText: string
  onUpdateTask: (todo: Todo, data: UpdateTodoInput, successMessage: string) => Promise<boolean>
  onSelectTodo: (id: string) => void
  onSendingChange: (sending: boolean) => void
  onSent: (todoIds: string[], failed: number) => void
  onClose: () => void
}): React.JSX.Element {
  const [showReported, setShowReported] = useState(false)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [discussion, setDiscussion] = useStoredDrafts(discussionKey(userId))
  const checkDiscussion = (id: string, checked: boolean): void => {
    setDiscussion((current) => {
      const next = { ...current }
      if (checked) next[id] = '1'
      else delete next[id]
      return next
    })
  }
  useUnloadGuard(() => Object.values(drafts).some((text) => text.trim() !== ''))
  const [states, setStates] = useState<Record<string, SendState>>({})
  const [previous, setPrevious] = useState<Record<string, PreviousInfo | 'error'>>({})
  const [completedFrom, setCompletedFrom] = useState<Record<string, UpdateTodoInput>>({})
  const [sending, setSending] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)

  // 開いたときの順に留める。進捗を変えたり投稿したりして区分が変わっても、行を動かしたり消したりしない
  const order = useRef(new Map<string, 'pending' | 'extra'>()).current
  const byId = useMemo(() => new Map(rows.map((row) => [row.todo.id, row])), [rows])
  for (const { todo, pending, extra } of rows) {
    const id = todo.id
    if (order.has(id)) continue
    if (pending || discussion[id] || (todo.status === 'done' && readDraft(userId, id))) order.set(id, 'pending')
    else if (extra && showReported) order.set(id, 'extra')
  }
  const extra = rows.filter((row) => row.extra && order.get(row.todo.id) !== 'pending')
  const shown = [...order].flatMap(([id, source]) => {
    const row = byId.get(id)
    if (!row) return []
    // 自分で「報告済みも出す」を外したときだけ、追加で出した未編集の行を隠す
    if (source === 'extra' && !showReported && row.extra && !discussion[id] && !drafts[id]) return []
    return [row]
  })
  const shownKey = shown.map((row) => row.todo.id).join('|')

  // 開いたあとに、右のパネルなどから自分で投稿したタスク
  const firstOwnReportRef = useRef(new Map<string, string | null>())
  for (const { todo, ownReportAt } of rows) if (!firstOwnReportRef.current.has(todo.id)) firstOwnReportRef.current.set(todo.id, ownReportAt)
  const postedElsewhere = ({ todo, ownReportAt }: BatchReportRow): boolean =>
    ownReportAt != null && ownReportAt > (firstOwnReportRef.current.get(todo.id) ?? '')

  // 下書きを読む。別の窓や右のパネルで書き足されたときも読み直す
  useEffect(() => {
    const ids = shownKey ? shownKey.split('|') : []
    const read = (id: string): void => setDrafts((current) => ({ ...current, [id]: readDraft(userId, id) }))
    ids.forEach(read)
    const stops = ids.map((id) => subscribeProgressDraftChanges(draftKey(userId, id), () => read(id)))
    return () => stops.forEach((stop) => stop())
  }, [shownKey, userId])

  // 前回の自分の報告と、そこからの変化
  const subTasksRef = useRef(byId)
  subTasksRef.current = byId
  const heldRowRef = useRef<{ row: HTMLElement; top: number } | null>(null)
  useLayoutEffect(() => {
    const held = heldRowRef.current
    heldRowRef.current = null
    if (held?.row.isConnected) keepInPlace(held.row, held.top)
  }, [previous])
  const requestedRef = useRef(new Set<string>())
  const loadPrevious = useCallback(async (ids: string[]): Promise<void> => {
    if (ids.length === 0) return
    const results = await Promise.all(ids.map(async (id) => {
      try { return { id, notes: await window.api.progressNoteGetByTodo(id) } } catch { return { id, notes: null } }
    }))
    const found = results.map(({ id, notes }) => ({ id, notes, note: notes && latestOwnNote(notes, userId) }))
    const oldest = found.reduce<string | null>((min, { note }) => note && (!min || note.created_at < min) ? note.created_at : min, null)
    let changes: TodoChangeEntry[] | null = []
    if (oldest) {
      try { changes = await window.api.todoChangeGetByRange(isoToDateKey(oldest), toDateKey(new Date())) } catch { changes = null }
    }
    // 上の行に前回の報告が入って伸びても、書いている行（画面の外なら、見えている行）の高さを変えない
    const focused = document.activeElement?.closest('[data-batch-row]')?.querySelector<HTMLElement>('[data-open-task]') ?? null
    const row = rowInView('hakobi-main', focused)
    heldRowRef.current = row && { row, top: row.getBoundingClientRect().top }
    setPrevious((current) => ({
      ...current,
      ...Object.fromEntries(found.map(({ id, notes, note }) => [id, notes == null ? 'error' as const : {
        note: note ?? null,
        noteIds: notes.map((item) => item.id),
        changes: note && changes ? changesSince(id, subTasksRef.current.get(id)?.subTasks ?? [], changes, note.created_at) : null
      }]))
    }))
  }, [userId])
  useEffect(() => {
    const ids = (shownKey ? shownKey.split('|') : []).filter((id) => !requestedRef.current.has(id))
    ids.forEach((id) => requestedRef.current.add(id))
    void loadPrevious(ids)
  }, [loadPrevious, shownKey])

  // 開いたら、最初の（戻ったときは見ていたタスクの）入力欄から書き始められるようにする
  const startAtRef = useRef(startAt)
  useEffect(() => {
    const root = rootRef.current
    const row = startAtRef.current && root?.querySelector(`[data-batch-row="${CSS.escape(startAtRef.current)}"]`)
    const first = (row || root)?.querySelector<HTMLElement>('textarea') ?? root?.querySelector<HTMLElement>('h1')
    first?.focus({ preventScroll: true })
  }, [])

  const stateOf = (id: string): SendState => states[id] ?? { status: 'idle' }
  const changeDraft = (id: string, value: string): void => {
    setDrafts((current) => ({ ...current, [id]: value }))
    writeDraft(userId, id, value)
  }
  const toSend = shown.filter((row) => {
    const { status } = stateOf(row.todo.id)
    if (!sending && isProgressDraftSending(draftKey(userId, row.todo.id))) return false
    return status !== 'sent' && cleanProgressNote(drafts[row.todo.id] ?? '') !== ''
  })
  const failedCount = toSend.filter((row) => stateOf(row.todo.id).status === 'failed').length
  const sentCount = shown.filter((row) => stateOf(row.todo.id).status === 'sent').length

  const submit = async (): Promise<void> => {
    if (sending || toSend.length === 0) return
    const sentDrafts = new Map(toSend.map(({ todo }) => [todo.id, drafts[todo.id] ?? '']))
    const unlock = lockProgressDrafts([...sentDrafts.keys()].map((id) => draftKey(userId, id)))
    setSending(true)
    onSendingChange(true)
    let result = { sent: [] as string[], failed: 0 }
    try {
      result = await sendReports(toSend.map((row) => {
        const info = previous[row.todo.id]
        return {
          todoId: row.todo.id,
          body: cleanProgressNote(drafts[row.todo.id] ?? ''),
          needsDiscussion: Boolean(discussion[row.todo.id]),
          state: stateOf(row.todo.id),
          knownNoteIds: info && info !== 'error' ? info.noteIds : null
        }
      }), {
        userId,
        create: (todoId, body, needsDiscussion) => window.api.progressNoteCreate(todoId, body, { needsDiscussion }),
        listNotes: (todoId) => window.api.progressNoteGetByTodo(todoId),
        setNeedsDiscussion: (id, value) => window.api.progressNoteSetNeedsDiscussion(id, value)
      }, (id, state) => {
        setStates((current) => ({ ...current, [id]: state }))
        if (state.status === 'sent') {
          const rest = restAfterSent(readDraft(userId, id), sentDrafts.get(id) ?? '')
          writeDraft(userId, id, rest)
          if (!rest) checkDiscussion(id, false)
        }
      })
    } finally {
      unlock()
      setSending(false)
      onSendingChange(false)
      onSent(result.sent, result.failed)
    }
  }

  /** 投稿したタスクに、もう1件書く */
  const writeMore = (row: BatchReportRow): void => {
    const { id } = row.todo
    // 投稿したあとの読み直しが遅れて届いても、「投稿済み」に戻さない
    firstOwnReportRef.current.set(id, new Date(serverNow()).toISOString())
    checkDiscussion(id, false)
    setStates((current) => ({ ...current, [id]: { status: 'idle' } }))
    void loadPrevious([id])
    window.requestAnimationFrame(() => rootRef.current?.querySelector<HTMLElement>(`[data-batch-row="${CSS.escape(id)}"] textarea`)?.focus())
  }

  const commitProgress = async (row: BatchReportRow, value: number): Promise<void> => {
    const { todo } = row
    const ok = await onUpdateTask(todo, { progress: value }, `「${todo.title}」の進捗を${value}%にしました`)
    // 100% にすると完了になる。押し間違えたときのために、行にも戻すボタンを残す
    if (ok && value >= 100 && todo.status !== 'done') setCompletedFrom((current) => ({ ...current, [todo.id]: { progress: todo.progress, status: todo.status } }))
  }

  return (
    <div ref={rootRef} role="region" aria-label="まとめて報告" style={{ maxWidth: 1120, width: '100%', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <button type="button" onClick={onClose} disabled={sending} style={plainButtonStyle}>← 報告に戻る</button>
        <h1 tabIndex={-1} style={{ fontSize: 'var(--font-heading)', color: 'var(--slate-50)', fontWeight: 800, margin: 0, outline: 'none' }}>まとめて報告</h1>
        <span style={{ fontSize: 'var(--font-control)', color: 'var(--slate-400)' }}>{periodText}</span>
        {(extra.length > 0 || showReported) && <label title="主担当の報告済みタスクと、副担当のタスクも表示します" style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 'var(--font-control)', color: 'var(--slate-300)', cursor: 'pointer' }}>
          <input type="checkbox" checked={showReported} disabled={sending} onChange={(event) => setShowReported(event.target.checked)} />
          報告済みも出す{extra.some((row) => row.isCoAssignee) ? '（副担当を含む）' : `（${extra.length}件）`}
        </label>}
      </div>
      <p style={{ margin: 0, fontSize: 'var(--font-control)', color: 'var(--text-subtle)' }}>
        書いた行だけを投稿します。書きかけの文は、この端末に残ります。
      </p>

      {shown.length === 0 && (
        <div style={{ padding: '28px 16px', textAlign: 'center', color: 'var(--slate-300)', fontSize: 'var(--font-control)', borderTop: '1px solid var(--slate-800)' }}>
          自分が主担当の未報告はありません。
        </div>
      )}

      <div>
        {shown.map((row) => {
          const { todo } = row
          const id = todo.id
          const state = stateOf(id)
          const draft = drafts[id] ?? ''
          const postedInPanel = ['idle', 'failed'].includes(state.status) && draft.trim() === '' && postedElsewhere(row)
          const posted = state.status === 'sent' || postedInPanel
          const sendingInPanel = !sending && isProgressDraftSending(draftKey(userId, id))
          const locked = sending || sendingInPanel
          const undo = todo.status === 'done' ? completedFrom[id] : undefined
          return (
            <article key={id} aria-label={todo.title} data-batch-row={id} style={rowStyle}>
              <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
                <button type="button" data-open-task={id} onClick={() => onSelectTodo(id)} disabled={sending} title={`${todo.title}（詳細を開く）`} style={titleStyle}>{todo.title}</button>
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', fontSize: 'var(--font-note)', color: 'var(--slate-400)' }}>
                  <span style={{ color: row.dueColor }}>{row.dueText}</span>
                  {row.lateReasons.length > 0 && <span style={{ color: 'var(--amber-200)' }}>{row.lateReasons.join('・')}</span>}
                  {row.isCoAssignee && <span>副担当</span>}
                </div>
                <ProgressSlider value={todo.progress} label={`${todo.title}の進捗`} disabled={sending} onCommit={(value) => commitProgress(row, value)} />
                {todo.status === 'done' && (
                  <div role="status" style={{ fontSize: 'var(--font-note)', color: 'var(--green-200)', display: 'flex', alignItems: 'center', gap: 8 }}>
                    100%にしたので、完了になりました
                    {undo && <button type="button" disabled={sending} onClick={() => void onUpdateTask(todo, undo, `「${todo.title}」を元に戻しました`)} style={linkStyle}>元に戻す</button>}
                  </div>
                )}
              </div>

              <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 7 }}>
                <PreviousReport info={previous[id]} />
                {row.othersReport && !posted && <div style={{ fontSize: 'var(--font-note)', color: 'var(--slate-300)' }}>{row.othersReport}</div>}
                {posted ? (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12, fontSize: 'var(--font-control)' }}>
                    <span role="status" style={{ color: 'var(--green-200)' }}>✓ 投稿済み</span>
                    <button type="button" onClick={() => writeMore(row)} disabled={sending} style={linkStyle}>続けて書く</button>
                  </div>
                ) : (
                  <>
                    <MentionTextarea
                      value={draft}
                      users={mentionUsers}
                      onValueChange={(value) => changeDraft(id, value)}
                      disabled={locked}
                      rows={Math.min(8, Math.max(2, draft.split('\n').length))}
                      aria-label={`${todo.title}の進捗ログ`}
                      placeholder="進んだこと、困っていることなど"
                      style={inputStyle}
                    />
                    <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                      {row.lateReasons.length === 0 && todo.status !== 'done' && (
                        <button type="button" disabled={locked || draft.trim() !== ''} title={draft.trim() ? '書きかけの文があるときは使えません' : `「${ON_TRACK_NOTE}」を入力欄に入れます`} onClick={() => changeDraft(id, ON_TRACK_NOTE)} style={{ ...plainButtonStyle, padding: '3px 10px', color: draft.trim() ? 'var(--slate-500)' : 'var(--slate-200)' }}>
                          予定どおり
                        </button>
                      )}
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 'var(--font-note)', color: 'var(--slate-300)', cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={Boolean(discussion[id])}
                          disabled={locked}
                          onChange={(event) => checkDiscussion(id, event.target.checked)}
                        />
                        要相談（定例で話したい）
                      </label>
                      {(state.status === 'sending' || sendingInPanel) && <span role="status" style={{ fontSize: 'var(--font-note)', color: 'var(--slate-300)' }}>投稿中…</span>}
                    </div>
                  </>
                )}
                {state.status === 'failed' && draft.trim() !== '' && <div role="alert" style={errorStyle}>送れませんでした。{state.message}</div>}
              </div>
            </article>
          )
        })}
      </div>

      {shown.length > 0 && (
        <div style={footerStyle}>
          <span role="status" style={{ fontSize: 'var(--font-control)', color: 'var(--slate-300)' }}>
            {sending ? '投稿しています…'
              : failedCount > 0 ? `${sentCount > 0 ? `${sentCount}件を投稿しました。` : ''}${failedCount}件が残っています`
                : toSend.length > 0 ? `${toSend.length}件を書きました`
                  : sentCount > 0 ? `${sentCount}件を投稿しました` : 'まだ何も書いていません'}
          </span>
          <button type="button" onClick={() => void submit()} disabled={sending || toSend.length === 0} style={{ ...mainButtonStyle(!sending && toSend.length > 0), marginLeft: 'auto', minWidth: 130 }}>
            {sending ? '投稿中…' : failedCount > 0 ? `残り${toSend.length}件をもう一度` : `${toSend.length}件を投稿`}
          </button>
        </div>
      )}
    </div>
  )
}

function PreviousReport({ info }: { info: PreviousInfo | 'error' | undefined }): React.JSX.Element {
  if (!info) return <div style={previousStyle}>前回の報告を読み込んでいます…</div>
  if (info === 'error') return <div style={previousStyle}>前回の報告を読み込めませんでした（このまま書いて投稿できます）</div>
  if (!info.note) return <div style={previousStyle}>前回の報告はありません</div>
  const { changes, note } = info
  const parts = changes ? [
    changes.progress && `進捗 ${changes.progress.from}% → ${changes.progress.to}%`,
    changes.due && `期限 ${changes.due.from ? formatShortDate(changes.due.from) : 'なし'} → ${changes.due.to ? formatShortDate(changes.due.to) : 'なし'}`,
    changes.finishedSubTasks.length > 0 && `終わったサブタスク: ${changes.finishedSubTasks.slice(0, 3).join('、')}${changes.finishedSubTasks.length > 3 ? ` ほか${changes.finishedSubTasks.length - 3}件` : ''}`
  ].filter(Boolean) : null
  const next = nextActionOf(note.body)
  return (
    <div style={previousStyle}>
      <div>前回の自分の報告（{formatShortDate(isoToDateKey(note.created_at))}）から: <span style={{ color: 'var(--slate-200)' }}>{parts == null ? '変化を読み込めませんでした' : parts.length > 0 ? parts.join(' ／ ') : '変化なし'}</span></div>
      <div title={note.body} style={{ display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
        {next ? '前回の「次にやること」: ' : '前回の文: '}<span style={{ color: 'var(--slate-200)' }}>{next ?? note.body}</span>
      </div>
    </div>
  )
}

const rowStyle: React.CSSProperties = {
  display: 'grid', gridTemplateColumns: 'minmax(0, 2fr) minmax(0, 3fr)', gap: 24, padding: '16px 4px', borderTop: '1px solid var(--slate-800)'
}
const titleStyle: React.CSSProperties = {
  alignSelf: 'flex-start', maxWidth: '100%', padding: 0, border: 'none', background: 'none', color: 'var(--slate-100)', fontSize: 'var(--font-title)', fontWeight: 700, textAlign: 'left', cursor: 'pointer', overflowWrap: 'anywhere'
}
const linkStyle: React.CSSProperties = {
  padding: 0, border: 'none', background: 'none', color: 'var(--blue-300)', fontSize: 'inherit', textDecoration: 'underline', cursor: 'pointer'
}
const previousStyle: React.CSSProperties = {
  fontSize: 'var(--font-note)', color: 'var(--text-subtle)', lineHeight: 1.6, display: 'flex', flexDirection: 'column', gap: 2
}
const inputStyle: React.CSSProperties = {
  width: '100%', padding: '8px 10px', background: 'var(--gray-900)', border: '1px solid var(--slate-700)', borderRadius: 7, color: 'var(--slate-100)', fontSize: 'var(--font-control)', lineHeight: 1.6, resize: 'vertical'
}
const errorStyle: React.CSSProperties = { fontSize: 'var(--font-note)', color: 'var(--red-300)' }
const footerStyle: React.CSSProperties = {
  position: 'sticky', bottom: 0, display: 'flex', alignItems: 'center', gap: 12, padding: '12px 4px', background: 'var(--slate-900)', borderTop: '1px solid var(--slate-700)'
}
