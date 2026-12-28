import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { MEETING_ALL, type MeetingNote, type MeetingOverview, type MeetingRecord } from '../../../../server/src/shared/meetings'
import { useJoinedMeeting } from '../hooks/useJoinedMeeting'
import type { MeetingOverviewState } from '../hooks/useMeetingOverview'
import type { UpdateMeetingProgress } from '../hooks/useMeetingProgress'
import { useMeetingSnapshot } from '../hooks/useMeetingSnapshot'
import { filledButtonStyle, plainButtonStyle } from '../lib/buttonStyles'
import { copyMarkdownToClipboard } from '../lib/clipboard'
import { confirmAction } from '../lib/confirm'
import { formatShortDate, parseDateOnly, toDateKey } from '../lib/dueDate'
import { countHiddenChanges, discussionMeta, meetingChanges, readLocalCheckpoint, writeLocalCheckpoint, type LateOf } from '../lib/meetingChanges'
import { changesMarkdown, formatClock, formatMeetingDay, meetingMinutesMarkdown, memberName, memberRank, recordMembers, recordMinutes, type Minutes } from '../lib/meetingMinutes'
import { MeetingNoteStore, meetingDraftStorage } from '../lib/meetingNotes'
import { LOCAL_MEETING, createMeetingProgress, goToPage, joinMeeting, leaveMeeting, pauseMeeting, resumeMeeting, spentSecondsOf, type DecisionDraft, type MeetingProgress } from '../lib/meetingProgress'
import { serverNow } from '../lib/serverClock'
import type { Category, CreateTodoInput, ProgressNote, PublicUser, Todo } from '../types'
import { MeetingLeftDiscussions } from './MeetingDiscussions'
import { MeetingHistory } from './MeetingHistory'
import { MeetingMode, type MeetingGroup } from './MeetingMode'
import { MeetingDecisions, MeetingNoteEditor, emptyDecision, type NewDecision } from './MeetingPersonPanel'
import { MeetingRecordView } from './MeetingRecordView'
import { MeetingStartPage } from './MeetingStartPage'

/** 定例モードの中で変えた見せ方。閉じるまで続く */
export interface MeetingView {
  /** 「全員分を出す」を押して、報告の担当・件数の絞り込みを外した */
  everyone: boolean
  /** 最初の画面で、絞り込みで出していない分も出した */
  showHidden: boolean
  /** 最初の画面で「ほか N件を出す」を押した列 */
  openedColumns: string[]
}
export const initialMeetingView: MeetingView = { everyone: false, showHidden: false, openedColumns: [] }

/** 定例モードから全画面の詳細を開いたときに覚えておく、見ていた所 */
export interface MeetingReturn {
  scrollTop: number
  /** 読んでいた過去の定例 */
  history: { id: string; scrollTop: number } | null
}

/** 過去の定例の、ある人のメモを開く合図 */
export interface MeetingRecordRequest {
  meetingId: string
  memberId: string
  nonce: number
}

type ShowToast = (message: string, type?: 'success' | 'error', action?: { label: string; run: () => void; key?: string }) => void

interface Props {
  users: PublicUser[]
  categories: Category[]
  currentUser: PublicUser | null
  /** 今の絞り込みで出ているまとまり（チーム用は担当者、個人用はカテゴリ） */
  groups: MeetingGroup[]
  renderBody: (groupKey: string) => React.ReactNode
  /** 報告と一覧の絞り込みに当てはまるタスクか（「前回から」に使う） */
  isShown: (todo: Todo) => boolean
  /** 最初の画面の「遅れているもの」の判定 */
  lateOf: LateOf
  /** 要相談の進捗ログ（絞り込みに当てはまるもの。この定例で相談済みにした分も、印を外して入れる） */
  discussions: ProgressNote[]
  onSettle: (note: ProgressNote, settled: boolean) => Promise<void>
  /** 報告の担当・件数で絞っているときの、その名前 */
  narrowedBy: string | null
  view: MeetingView
  onViewChange: (change: Partial<MeetingView>) => void
  /** 一覧の絞り込みの表示 */
  listFilters?: React.ReactNode
  /** 始まったときの前回・宿題（終わったあとも変えない）。読み込むまでは null。個人用では使わない */
  basis: MeetingOverview | null
  /** 1人ずつのページと「報告なし」の判定に使う報告を読み終えた */
  dataReady: boolean
  /** 前回の定例がないときの、「前回から」の始まり */
  periodFrom: string
  periodLabel: string
  progress: MeetingProgress | null
  onProgressChange: UpdateMeetingProgress
  overviewState: MeetingOverviewState
  /** 保存できずに残っているメモの知らせ */
  leftNotes?: React.ReactNode
  onCreateTodo?: (data: CreateTodoInput) => Promise<Todo>
  onOpenTodo: (id: string) => void
  onShowToast: ShowToast
  /** 全画面の詳細から戻ってきたときの、続き */
  returning: MeetingReturn | null
  /** 値が変わるたびに、この記録を「過去の定例」で開く */
  openRecord: MeetingRecordRequest | null
  onClose: () => void
}

/** 報告タブの定例モード。チーム用は全員で1つの記録をサーバーに残し、個人用はこの端末に残す */
export function ReportMeeting(props: Props): React.JSX.Element | null {
  if (props.users.length === 0) return <PersonalMeeting {...props} />
  return props.currentUser ? <TeamMeeting {...props} currentUser={props.currentUser} /> : null
}

/** 「前回から」のページ */
function useStartPage({ users, isShown, lateOf, narrowedBy, view, onViewChange, listFilters, onOpenTodo, onShowToast, dataReady }: Props, { since, through, active, title, homework }: {
  since: number
  /** まだ始まっていないときは null（読んだ時刻まで） */
  through: number | null
  active: boolean
  title: string
  homework?: React.ComponentProps<typeof MeetingStartPage>['homework']
}): { page: React.JSX.Element; ready: boolean } {
  const { snapshot, failed, retry } = useMeetingSnapshot(since, through, active)
  const { showHidden } = view
  const { summary, hiddenCount } = useMemo(() => {
    if (!snapshot || !dataReady) return { summary: null, hiddenCount: 0 }
    const nameOf = (userId: string): string | null => users.find((user) => user.id === userId)?.display_name ?? null
    return {
      summary: meetingChanges(snapshot, showHidden ? () => true : isShown, nameOf, lateOf),
      hiddenCount: showHidden ? 0 : countHiddenChanges(snapshot, isShown, lateOf)
    }
  }, [dataReady, isShown, lateOf, showHidden, snapshot, users])
  const page = (
    <>
      {(narrowedBy || listFilters) && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 6, color: 'var(--slate-300)' }}>
          {listFilters}
          {narrowedBy && <span>「{narrowedBy}」で絞り込んでいます。1人ずつのページにも、当てはまるタスクだけが出ます</span>}
          {narrowedBy && <button type="button" onClick={() => onViewChange({ everyone: true })} style={plainButtonStyle}>全員分を出す</button>}
        </div>
      )}
      <MeetingStartPage
        summary={summary} failed={failed} onRetry={retry} homework={homework} hiddenCount={hiddenCount} onShowHidden={() => onViewChange({ showHidden: true })} onOpenTodo={onOpenTodo}
        openedColumns={view.openedColumns} onOpenColumn={(column) => onViewChange({ openedColumns: [...view.openedColumns, column] })}
        onCopy={() => { if (summary) void copy(changesMarkdown(title, summary, homework?.tasks ?? null), 'この画面の内容をコピーしました', onShowToast) }}
      />
    </>
  )
  return { page, ready: summary != null || failed }
}

/** 議事録に入れる、相談中のまま残った件 */
function leftDiscussionLines({ discussions, users }: Props): string[] {
  return discussions.filter((note) => note.needs_discussion === 1).map((note) =>
    `${note.todo_title}: ${note.body.trim().replace(/\s+/g, ' ')}（${discussionMeta(note, (id) => users.find((user) => user.id === id)?.display_name ?? null)}）`)
}

async function copy(text: string, message: string, onShowToast: ShowToast): Promise<boolean> {
  try {
    await copyMarkdownToClipboard(text)
    onShowToast(message)
    return true
  } catch {
    onShowToast('クリップボードへのコピーに失敗しました', 'error')
    return false
  }
}

/** 「決まったこと」の書きかけを、見ているページと一緒に残す（空になったら消す） */
function withDecision(progress: MeetingProgress, key: string, draft: DecisionDraft): MeetingProgress {
  const { [key]: _previous, ...others } = progress.decisions
  return { ...progress, decisions: draft === emptyDecision ? others : { ...others, [key]: draft } }
}

/** 決まったことをタスクにする。間違えて作ったときのために「元に戻す」（アーカイブ）を付ける */
async function createDecidedTodo({ onCreateTodo, onShowToast, users }: Props, decision: NewDecision, onUndone?: (todo: Todo) => void): Promise<Todo | null> {
  if (!onCreateTodo) return null
  const { title, due, assigneeId, categoryId } = decision
  const assignee = users.find((user) => user.id === assigneeId)?.display_name
  const details = [assignee && `担当 ${assignee}`, due && `期限 ${formatShortDate(due)}`].filter(Boolean).join('・')
  const data: CreateTodoInput = { title, due_date: due, assignee_id: assigneeId, category_id: categoryId }
  try {
    const created = await onCreateTodo({ status: 'not_started', start_date: toDateKey(new Date()), ...data })
    onShowToast(`タスク「${title}」を作りました${details ? `（${details}）` : ''}`, 'success', {
      label: '元に戻す',
      run: () => {
        void window.api.todoArchive(created.id).then(
          () => {
            onUndone?.(created)
            onShowToast(`タスク「${title}」を取り消しました（アーカイブしました）`)
          },
          (error: unknown) => onShowToast(error instanceof Error ? error.message : '取り消せませんでした', 'error')
        )
      }
    })
    return created
  } catch (error) {
    onShowToast(error instanceof Error ? error.message : 'タスクを作れませんでした', 'error')
    return null
  }
}

const noticeStyle: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '8px 20px', borderBottom: '1px solid var(--slate-800)', background: 'var(--slate-800)', color: 'var(--slate-100)' }
const subscribeNothing = (): (() => void) => () => {}
const noRevision = (): number => 0

function TeamMeeting(props: Props & { currentUser: PublicUser }): React.JSX.Element {
  const { users, currentUser, basis, periodFrom, onProgressChange, onCreateTodo, onOpenTodo, onShowToast, onClose } = props
  const { overview, failed, reload, apply } = props.overviewState
  const [initialProgress] = useState(() => createMeetingProgress(null))
  const progress = props.progress ?? initialProgress
  const joinedId = progress.meetingId
  const currentId = overview?.current?.id ?? null
  // joinedId はこの端末が入った定例。ほかの人が終えると live から ended になる。書いている途中で終わることがあるので、
  // 開いているあいだ（record があるあいだ）は、終わったあともメモと決まったことを書き足せる
  const live = joinedId != null && joinedId === currentId
  const ended = overview != null && joinedId != null && joinedId !== currentId

  const store = useMemo(() => joinedId == null ? null : new MeetingNoteStore(
    (memberId, body, version) => window.api.meetingSaveNote(joinedId, { memberId, body, version }),
    meetingDraftStorage(currentUser.id, joinedId)
  ), [currentUser.id, joinedId])
  useSyncExternalStore(store?.subscribe ?? subscribeNothing, store?.getRevision ?? noRevision)
  const flushNotes = useCallback(async () => store?.flush(), [store])
  const { record, gone } = useJoinedMeeting(joinedId, overview, flushNotes)
  useEffect(() => { if (store && record) store.receive(record.notes) }, [record, store])
  useEffect(() => () => { void store?.flush() }, [store])
  // まとめを見せる前に、書きかけのメモを保存し終える
  useEffect(() => { if (progress.page === 'end') void store?.flush() }, [progress.page, store])

  // 進行中の定例があれば入る。見ているあいだに終わったら、その記録を見せたままにする。
  // 見ていないあいだに終わった定例の続きは出さず、最初から始める
  const watchedRef = useRef(props.returning ? joinedId : null)
  useEffect(() => {
    if (!overview) return
    if (joinedId != null && joinedId !== currentId && joinedId === watchedRef.current) {
      onProgressChange((previous) => pauseMeeting(previous))
      return
    }
    watchedRef.current = currentId
    onProgressChange((previous) => {
      if (previous.meetingId != null && previous.meetingId === currentId) return resumeMeeting(previous)
      const fresh = previous.meetingId == null ? previous : createMeetingProgress(null)
      return currentId == null ? fresh : joinMeeting(fresh, currentId)
    })
  }, [currentId, joinedId, onProgressChange, overview])
  // 終わった定例を開いているあいだに次の定例が始まったら、選んで入ってもらう（書き足している途中で切り替えない）
  const enterCurrent = (): void => onProgressChange((previous) => currentId == null ? previous
    : joinMeeting({ ...createMeetingProgress(null), targetMinutes: previous.targetMinutes, decisions: previous.decisions }, currentId))
  /** この画面で消した記録（「削除されました」の知らせを重ねない） */
  const removedRef = useRef<string | null>(null)
  useEffect(() => {
    if (!gone) return
    if (removedRef.current !== joinedId) onShowToast(gone === 'deleted' ? 'この定例の記録は削除されました' : '定例は、記録を残さずに終わりました')
    onProgressChange(leaveMeeting)
  }, [gone, joinedId, onProgressChange, onShowToast])

  const [starting, setStarting] = useState(false)
  const start = async (): Promise<void> => {
    if (starting) return
    setStarting(true)
    try { apply(await window.api.meetingStart()) }
    catch (error) { onShowToast(error instanceof Error ? error.message : '定例を始められませんでした', 'error') }
    finally { setStarting(false) }
  }

  // 保存し終えていない文も、書いたとおりに見せる
  const shownRecord = useMemo<MeetingRecord | null>(() => {
    if (!record || !store) return record
    const written = store.unsaved().filter((memberId) => !record.notes.some((note) => note.member_id === memberId))
      .map((member_id): MeetingNote => ({ member_id, member_name: null, body: '', version: 0, updated_by_name: null, updated_at: '' }))
    return { ...record, notes: [...record.notes, ...written].map((note) => {
      // 開いた直後は、まだ store に取り込んでいない
      const { body, saved, status } = store.view(note.member_id)
      return saved || status !== 'saved' ? { ...note, body } : note
    }) }
  }, [record, store, store?.getRevision()]) // 書くたびに版が変わる
  const minutesOf = (target: MeetingRecord): Minutes => recordMinutes(target, users, target.id === joinedId && target.started_by === currentUser.id ? spentSecondsOf(progress) : {}, serverNow())
  const copyMinutes = (target: MeetingRecord, leftDiscussions?: string[]): void => { void copy(meetingMinutesMarkdown({ ...minutesOf(target), leftDiscussions }), '議事録をコピーしました', onShowToast) }

  // メモや決まったことがある人は、絞り込みで一覧から外れても、ページを残す
  const userIds = users.map((user) => user.id)
  const kept = [...(shownRecord ? recordMembers(shownRecord, userIds) : []), ...(progress.page === 'person' && progress.memberId != null ? [progress.memberId] : [])]
  const groups = [
    ...props.groups,
    ...[...new Set(kept)].filter((memberId) => memberId !== MEETING_ALL && !props.groups.some((group) => group.key === memberId)).map((memberId): MeetingGroup => ({
      key: memberId, label: memberName(memberId, users, shownRecord), color: users.find((user) => user.id === memberId)?.color ?? null, summary: '出ているタスクはありません'
    }))
  ].sort((a, b) => memberRank(a.key, userIds) - memberRank(b.key, userIds))

  const finish = async (keep: boolean): Promise<void> => {
    if (!joinedId || !store) return
    const unsaved = await store.flush()
    if (unsaved.length > 0) {
      const names = unsaved.map((memberId) => memberName(memberId, users, shownRecord)).join('・')
      const refused = unsaved.map((memberId) => store.view(memberId)).find((view) => view.refused)
      const next = refused ? `${refused.error}。このまま終えると、保存できなかった文はあとでコピーできます。` : '書いた文はこの端末に残り、次に報告を開いたときに送ります。'
      if (!(await confirmAction(`${names}のメモを保存できていません。このまま終えますか？\n${next}`, { confirmLabel: 'このまま終える' }))) return
    }
    try {
      const next = await window.api.meetingFinish(joinedId, keep)
      if (next.previous?.id !== joinedId) {
        onProgressChange(() => null)
        onClose()
        onShowToast('記録を残さずに定例を終えました')
      }
      apply(next)
    } catch (error) {
      onShowToast(error instanceof Error ? error.message : '定例を終えられませんでした', 'error')
    }
  }

  const recordTask = useCallback((meetingId: string, todo: Todo, memberId: string): void => {
    window.api.meetingAddTodo(meetingId, todo.id, memberId).then(reload, () => {
      onShowToast(`タスク「${todo.title}」は作りましたが、定例の記録に入れられませんでした`, 'error', { label: '再試行', run: () => recordTask(meetingId, todo, memberId) })
    })
  }, [onShowToast, reload])
  const createTask = async (memberId: string, decision: NewDecision): Promise<boolean> => {
    const todo = await createDecidedTodo(props, decision)
    if (todo && joinedId) recordTask(joinedId, todo, memberId)
    return todo != null
  }

  /** 読んでいる過去の定例の、最初に見せる記録と位置（id が null なら、いちばん新しいもの）。開いていなければ null */
  const [history, setHistory] = useState<{ id: string | null; scrollTop: number; memberId?: string; nonce?: number } | null>(props.returning?.history ?? null)
  const { openRecord } = props
  useEffect(() => {
    if (openRecord) setHistory({ id: openRecord.meetingId, scrollTop: 0, memberId: openRecord.memberId, nonce: openRecord.nonce })
  }, [openRecord])

  const previousAt = basis?.previous ? Date.parse(basis.previous.started_at) : null
  const startedAt = record ? Date.parse(record.started_at) : serverNow()
  const sinceText = previousAt == null ? `報告の期間の初め（${formatShortDate(periodFrom)}）から` : `前回 ${formatMeetingDay(previousAt)}から`
  const day = formatMeetingDay(startedAt)
  const startPage = useStartPage(props, {
    since: previousAt ?? parseDateOnly(periodFrom).getTime(), through: record ? startedAt : null, active: basis != null && progress.page === 'start',
    title: `定例 ${day}・${sinceText}`,
    homework: basis ? { tasks: basis.homework, previous: basis.previous, onOpenPrevious: () => setHistory({ id: basis.previous?.id ?? null, scrollTop: 0 }) } : undefined
  })

  const renderAside = (groupKey: string | null): React.ReactNode => {
    const memberId = groupKey ?? MEETING_ALL
    const name = groupKey == null ? '全体' : memberName(groupKey, users, shownRecord)
    const previousNote = groupKey == null ? undefined : basis?.previous?.notes.find((note) => note.member_id === memberId)?.body.trim()
    if (!record && !previousNote && (ended || groupKey == null)) return null
    return (
      <>
        {/* 「まとめ」では、だれのページでもないこと（担当のタスクがない人の分・全体のこと）を決めて、全体の決定として残す */}
        {record && (groupKey != null || progress.page === 'end') && onCreateTodo && (
          <MeetingDecisions
            key={memberId} users={users} categories={props.categories} initial={{ assigneeId: users.some((user) => user.id === memberId) ? memberId : null, categoryId: null }}
            draft={progress.decisions[memberId] ?? emptyDecision} onDraftChange={(draft) => onProgressChange((previous) => withDecision(previous, memberId, draft))}
            tasks={(shownRecord ? minutesOf(shownRecord).people.find((person) => person.key === memberId)?.tasks : null) ?? []}
            onCreate={(decision) => createTask(memberId, decision)} onOpenTodo={onOpenTodo}
          />
        )}
        {record && store && (
          <MeetingNoteEditor
            title={groupKey == null ? '全体のメモ' : 'メモ'} label={`${name}の定例メモ`} view={store.view(memberId)} help="全員が読めます"
            onEdit={(body) => store.edit(memberId, body)} onSave={() => void store.save(memberId)} onResolve={(choice) => store.resolve(memberId, choice)}
          />
        )}
        {!live && !ended && <div style={{ color: 'var(--slate-400)', lineHeight: 1.7 }}>「定例を始める」を押すと、ここにメモと決まったことを書けます。</div>}
        {previousNote && previousAt != null && (
          <section>
            <h2 style={{ margin: '0 0 6px', fontSize: 'var(--font-control)', fontWeight: 700, color: 'var(--slate-100)' }}>前回のメモ（{formatMeetingDay(previousAt)}）</h2>
            <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', lineHeight: 1.7, color: 'var(--slate-300)' }}>{previousNote}</div>
          </section>
        )}
      </>
    )
  }

  const unsavedKeys = store?.unsaved().filter((memberId) => ['failed', 'conflict'].includes(store.view(memberId).status)) ?? []
  const empty = shownRecord != null && recordMembers(shownRecord, userIds).length === 0
  const endPage = !shownRecord ? (joinedId != null && !gone ? <div role="status">読み込み中…</div> : null) : (
    <>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 14 }}>
        <span style={{ color: 'var(--slate-300)' }}>
          {day} {formatClock(startedAt)}〜{shownRecord.ended_at ? `${formatClock(Date.parse(shownRecord.ended_at))}　定例を終えました。この記録は「過去の定例」からいつでも読めます` : ''}
        </span>
        <span style={{ flex: 1 }} />
        {!empty && <button type="button" onClick={() => copyMinutes(shownRecord, leftDiscussionLines(props))} title="メモ・決まったこと・残った相談をまとめてコピーします。メールや Word には、見出しと箇条書きのまま貼れます" style={plainButtonStyle}>議事録をコピー</button>}
        {live && empty && <button type="button" onClick={() => void finish(false)} title="何も書いていないので、記録に残さず終えます。次回の「前回から」の始まりも変わりません" style={plainButtonStyle}>残さずに終える</button>}
        {live && <button type="button" onClick={() => void finish(true)} title="全員の定例を終えて、記録に残します。次回は、この定例を始めた時刻からの変化が出ます" style={filledButtonStyle}>{empty ? '記録に残して終える' : '定例を終える'}</button>}
      </div>
      {unsavedKeys.length > 0 && (
        <div role="alert" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 14, color: 'var(--amber-300)' }}>
          保存できていないメモがあります:
          {unsavedKeys.map((memberId) => (
            <button key={memberId} type="button" onClick={() => onProgressChange((previous) => memberId === MEETING_ALL ? goToPage(previous, 'start') : goToPage(previous, 'person', memberId))} style={plainButtonStyle}>{memberName(memberId, users, shownRecord)}</button>
          ))}
        </div>
      )}
      <MeetingLeftDiscussions notes={props.discussions} users={users} onSettle={props.onSettle} onOpenTodo={onOpenTodo} />
      <MeetingRecordView minutes={minutesOf(shownRecord)} onOpenTodo={onOpenTodo} />
    </>
  )

  const close = (): void => {
    onClose()
    if (live && record?.started_by === currentUser.id) onShowToast('定例は続いています。終えるときは「まとめ」で「定例を終える」を押してください')
  }

  return (
    <MeetingMode
      groups={groups} moveLabels={{ first: '1人目へ', next: '次の人', previous: '前の人' }}
      progress={progress} onProgressChange={onProgressChange} live={live}
      onStart={overview && joinedId == null && currentId == null ? () => void start() : undefined}
      subtitle={`${day}${live ? ` ${formatClock(startedAt)}に${record?.started_by_name ? `${record.started_by_name}さんが` : ''}始めました` : ''}・${sinceText}`}
      notice={(
        <>
          {props.leftNotes}
          {failed && !overview
            ? <div role="alert" style={noticeStyle}>定例の記録を読み込めませんでした。社内LANへの接続を確かめてください <button type="button" onClick={reload} style={plainButtonStyle}>再試行</button></div>
            : ended && overview.current
              ? <div role="status" style={noticeStyle}>{overview.current.started_by_name ? `${overview.current.started_by_name}さんが` : ''}{formatClock(Date.parse(overview.current.started_at))}に、次の定例を始めました <button type="button" onClick={enterCurrent} style={plainButtonStyle}>その定例に入る</button></div>
              : ended && record?.ended_at && progress.page !== 'end'
                ? <div role="status" style={noticeStyle}>この定例は {formatClock(Date.parse(record.ended_at))} に終わりました。メモはまだ書き足せます <button type="button" onClick={() => onProgressChange((previous) => goToPage(previous, 'end'))} style={plainButtonStyle}>記録を見る</button></div>
                : null}
        </>
      )}
      startPage={startPage.page} endPage={endPage} renderBody={props.renderBody} renderAside={renderAside}
      history={{
        open: history != null, onOpenChange: (open) => setHistory(open ? { id: null, scrollTop: 0 } : null),
        content: history && (
          <MeetingHistory
            key={history.nonce} users={users} currentUser={currentUser} initialId={history.id} initialScrollTop={history.scrollTop} initialMemberId={history.memberId}
            onRemove={(id) => { removedRef.current = id }} onCopy={(target) => copyMinutes(target)} onOpenTodo={onOpenTodo} onShowToast={onShowToast}
          />
        )
      }}
      unsavedKeys={unsavedKeys} initialScrollTop={props.returning?.scrollTop} onClose={close}
      contentReady={progress.page === 'start' ? startPage.ready : progress.page === 'person' ? props.dataReady : shownRecord != null}
    />
  )
}

/** 個人用。メモ・決まったこと・「前回から」の起点は、この端末に残す */
function PersonalMeeting(props: Props): React.JSX.Element {
  const { categories, currentUser, periodFrom, periodLabel, onProgressChange, onCreateTodo, onOpenTodo, onShowToast, onClose } = props
  const [initialProgress] = useState(() => createMeetingProgress(LOCAL_MEETING))
  const progress = props.progress ?? initialProgress
  useEffect(() => onProgressChange((previous) => previous.meetingId == null ? initialProgress : resumeMeeting(previous)), [initialProgress, onProgressChange])

  const labelOf = (key: string): string => key === '' ? '未分類' : categories.find((category) => category.id === key)?.name ?? '削除したカテゴリ'
  const { notes, createdTasks, page, memberId, startedAt, pausedMs } = progress
  const spent = spentSecondsOf(progress)
  const kept = [
    ...Object.keys(notes).filter((key) => notes[key].trim()), ...Object.keys(createdTasks).filter((key) => createdTasks[key].length > 0),
    ...(page === 'person' && memberId != null ? [memberId] : [])
  ]
  // 途中で一覧から外れても順番が変わらないよう、いつもカテゴリの一覧の順に並べる（未分類は最後）
  const categoryRank = (key: string): number => {
    const index = categories.findIndex((category) => category.id === key)
    return key === '' ? categories.length + 1 : index < 0 ? categories.length : index
  }
  const groups = [...props.groups, ...[...new Set(kept)].filter((key) => !props.groups.some((group) => group.key === key)).map((key): MeetingGroup => ({
    key, label: labelOf(key), color: categories.find((category) => category.id === key)?.color ?? null, summary: '出ているタスクはありません'
  }))].sort((a, b) => categoryRank(a.key) - categoryRank(b.key))
  const minutes = (now = Date.now()): Minutes => ({
    startedAt, endedAt: now, leftDiscussions: leftDiscussionLines(props), lines: [`報告の期間: ${periodLabel}`],
    activeSeconds: pausedMs > 0 ? (now - startedAt - pausedMs) / 1000 : undefined,
    people: [...groups.map((group) => group.key), ...Object.keys(spent).filter((key) => !groups.some((group) => group.key === key))].map((key) => ({
      key, label: labelOf(key), color: categories.find((category) => category.id === key)?.color ?? null, seconds: spent[key],
      tasks: (createdTasks[key] ?? []).map(({ title }) => ({ text: title })), note: notes[key] ?? ''
    }))
  })
  const written = minutes().people.some((person) => person.tasks.length > 0 || person.note.trim())
  const finish = async (): Promise<void> => {
    // メモはこの端末にしかないので、消す前にコピーしておく
    if (written && !(await copy(meetingMinutesMarkdown(minutes()), '議事録をコピーして、定例を終えました', onShowToast))
      && !(await confirmAction('議事録をコピーできませんでした。メモを消して終えますか？', { confirmLabel: '消して終える', danger: true }))) return
    try { writeLocalCheckpoint(startedAt) }
    catch { onShowToast('次回の「前回から」の始まりを覚えられませんでした', 'error'); return }
    onProgressChange(() => null)
    onClose()
    if (!written) onShowToast('定例を終えました')
  }

  const [since] = useState(readLocalCheckpoint)
  const sinceText = since == null ? `報告の期間の初め（${formatShortDate(periodFrom)}）から` : `前回 ${formatMeetingDay(since)}から`
  const startPage = useStartPage(props, { since: since ?? parseDateOnly(periodFrom).getTime(), through: startedAt, active: page === 'start', title: `定例 ${formatMeetingDay(startedAt)}・${sinceText}` })

  const createTask = async (key: string, decision: NewDecision): Promise<boolean> => {
    const change = (update: (tasks: MeetingProgress['createdTasks'][string]) => MeetingProgress['createdTasks'][string]): void =>
      onProgressChange((previous) => ({ ...previous, createdTasks: { ...previous.createdTasks, [key]: update(previous.createdTasks[key] ?? []) } }))
    const todo = await createDecidedTodo(
      props, { ...decision, assigneeId: currentUser?.id ?? null },
      (undone) => change((tasks) => tasks.filter((task) => task.id !== undone.id))
    )
    if (todo) change((tasks) => [...tasks, { id: todo.id, title: decision.title }])
    return todo != null
  }
  const renderAside = (key: string | null): React.ReactNode => key == null ? null : (
    <>
      {onCreateTodo && (
        <MeetingDecisions
          key={key} users={[]} categories={categories} initial={{ assigneeId: null, categoryId: categories.some((category) => category.id === key) ? key : null }}
          draft={progress.decisions[key] ?? emptyDecision} onDraftChange={(draft) => onProgressChange((previous) => withDecision(previous, key, draft))}
          tasks={(createdTasks[key] ?? []).map((task) => ({ text: task.title }))} onCreate={(decision) => createTask(key, decision)} onOpenTodo={onOpenTodo}
        />
      )}
      <MeetingNoteEditor
        title="メモ" label={`${labelOf(key)}の定例メモ`} view={{ body: notes[key] ?? '', status: 'saved', saved: null, theirs: null, error: null, refused: false }}
        help="この PC に12時間残ります。定例を終えるときに、議事録としてコピーします"
        onEdit={(body) => onProgressChange((previous) => ({ ...previous, notes: { ...previous.notes, [key]: body } }))}
      />
    </>
  )

  return (
    <MeetingMode
      groups={groups} moveLabels={{ first: '最初のカテゴリへ', next: '次のカテゴリ', previous: '前のカテゴリ' }}
      progress={progress} onProgressChange={onProgressChange} live subtitle={`${formatMeetingDay(startedAt)}・${sinceText}`}
      startPage={startPage.page} renderBody={props.renderBody} renderAside={renderAside} unsavedKeys={[]} initialScrollTop={props.returning?.scrollTop} contentReady={page === 'start' ? startPage.ready : props.dataReady} onClose={onClose}
      endPage={(
        <>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 14 }}>
            <span style={{ color: 'var(--slate-300)' }}>{written ? '終えると、議事録をコピーしてからメモを消します' : '終えると、次回はこの定例を始めた時刻からの変化が出ます'}</span>
            <span style={{ flex: 1 }} />
            {written && <button type="button" onClick={() => void copy(meetingMinutesMarkdown(minutes()), '議事録をコピーしました', onShowToast)} style={plainButtonStyle}>議事録をコピー</button>}
            <button type="button" onClick={() => void finish()} style={filledButtonStyle}>定例を終える</button>
          </div>
          <MeetingLeftDiscussions notes={props.discussions} users={props.users} onSettle={props.onSettle} onOpenTodo={onOpenTodo} />
          <MeetingRecordView minutes={minutes()} onOpenTodo={onOpenTodo} />
        </>
      )}
    />
  )
}
