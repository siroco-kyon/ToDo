import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { MeetingRecord, MeetingSummary } from '../../../../server/src/shared/meetings'
import { plainButtonStyle } from '../lib/buttonStyles'
import { confirmAction } from '../lib/confirm'
import { formatClock, formatMeetingDay, recordMinutes } from '../lib/meetingMinutes'
import type { PublicUser } from '../types'
import { MeetingRecordView } from './MeetingRecordView'

/** 終わった定例の記録を読む。左で日付を選び、右にメモと決まったことを出す */
export function MeetingHistory({ users, currentUser, initialId, initialScrollTop, initialMemberId, onRemove, onCopy, onOpenTodo, onShowToast }: {
  users: PublicUser[]
  currentUser: PublicUser
  /** 最初に見せる定例。null ならいちばん新しいもの */
  initialId: string | null
  /** 全画面の詳細から戻ったときの、続きの位置 */
  initialScrollTop: number
  /** Ctrl+K の「記録」から開いたときの、当たったメモの担当者。最初に見せる記録でだけ、そこまで送って目印を付ける */
  initialMemberId?: string
  /** 記録を消す直前に、消す定例を知らせる */
  onRemove: (id: string) => void
  onCopy: (record: MeetingRecord) => void
  onOpenTodo: (id: string) => void
  onShowToast: (message: string, type?: 'success' | 'error') => void
}): React.JSX.Element {
  const [state, setState] = useState<{ list: MeetingSummary[]; record: MeetingRecord | null } | null>(null)
  const [error, setError] = useState<string | null>(null)
  // 見せている定例。読んでいるあいだに新しい定例が終わっても、ほかの人がこの記録を消しても、別の回に替えない
  const selectedRef = useRef(initialId)
  const requestRef = useRef(0)
  const load = useCallback(async (): Promise<void> => {
    const request = ++requestRef.current
    try {
      const list = await window.api.meetingList()
      const id = selectedRef.current ?? list[0]?.id
      const record = list.some((meeting) => meeting.id === id) ? await window.api.meetingGet(id) : null
      if (request !== requestRef.current) return
      selectedRef.current = id ?? null
      setState({ list, record })
      setError(null)
    } catch (reason) {
      if (request === requestRef.current) setError(reason instanceof Error ? reason.message : '過去の定例を読み込めませんでした')
    }
  }, [])
  useEffect(() => {
    void load()
    return window.api.onDataChanged((scope) => { if (scope === 'meeting' || scope === 'todo') void load() })
  }, [load])
  const select = (id: string | null): Promise<void> => {
    selectedRef.current = id
    return load()
  }

  const scrollRef = useRef<HTMLDivElement>(null)
  const record = state?.record ?? null
  const shownId = record?.id
  const returningRef = useRef(initialScrollTop)
  useLayoutEffect(() => {
    if (!shownId || !scrollRef.current) return
    scrollRef.current.scrollTop = returningRef.current
    returningRef.current = 0
    if (initialMemberId !== undefined && shownId === initialId) scrollRef.current.querySelector('[data-arrived]')?.scrollIntoView({ block: 'center' })
  }, [initialId, initialMemberId, shownId])

  const listRef = useRef<HTMLElement>(null)
  const remove = async (target: MeetingRecord): Promise<void> => {
    const day = formatMeetingDay(Date.parse(target.started_at))
    if (!(await confirmAction(`${day}の定例の記録を削除しますか？\nメモは元に戻せません。定例で作ったタスクは残ります。`, { confirmLabel: '削除する', danger: true }))) return
    try {
      onRemove(target.id)
      await window.api.meetingDelete(target.id)
      onShowToast(`${day}の定例の記録を削除しました`)
      await select(null)
      // 押したボタンは記録と一緒に消えるので、次に見せている定例の日付へフォーカスを移す
      window.requestAnimationFrame(() => listRef.current?.querySelector<HTMLElement>('[aria-current]')?.focus())
    } catch (reason) {
      onShowToast(reason instanceof Error ? reason.message : '削除できませんでした', 'error')
    }
  }

  const messageStyle: React.CSSProperties = { padding: 24, color: 'var(--slate-400)' }
  if (error) return <div role="alert" style={messageStyle}>{error}<button type="button" onClick={() => void load()} style={{ ...plainButtonStyle, marginLeft: 10 }}>再試行</button></div>
  if (!state || state.list.length === 0) return <div role="status" style={messageStyle}>{state ? 'まだ記録はありません。定例を終えると、ここで読めるようになります。' : '読み込み中…'}</div>
  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
      <nav ref={listRef} aria-label="定例の日付" style={{ width: '15rem', flexShrink: 0, overflowY: 'auto', padding: 10, borderRight: '1px solid var(--slate-800)', background: 'var(--slate-900)', display: 'flex', flexDirection: 'column', gap: 2 }}>
        {state.list.map((meeting) => {
          const active = meeting.id === shownId
          return (
            <button key={meeting.id} type="button" aria-current={active ? 'true' : undefined} onClick={() => void select(meeting.id)} style={{ padding: '8px 10px', borderRadius: 7, border: 'none', background: active ? 'var(--slate-800)' : 'transparent', color: active ? 'var(--slate-50)' : 'var(--slate-300)', cursor: 'pointer', textAlign: 'left', fontSize: 'var(--font-control)', fontWeight: active ? 700 : 500 }}>
              {formatMeetingDay(Date.parse(meeting.started_at))}
              <span style={{ display: 'block', fontSize: 'var(--font-note)', fontWeight: 500, color: 'var(--slate-400)' }}>決まったこと {meeting.task_count}・メモ {meeting.note_count}</span>
            </button>
          )
        })}
      </nav>
      {!record && <div role="status" style={messageStyle}>この記録は削除されました。左の日付から、ほかの定例を選べます。</div>}
      {record && (
        <div key={record.id} ref={scrollRef} data-meeting-scroll={record.id} style={{ flex: 1, minWidth: 0, overflowY: 'auto', padding: '18px 24px 40px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 18 }}>
            <h2 style={{ margin: 0, fontSize: 'var(--font-title)', fontWeight: 700, color: 'var(--slate-50)' }}>{formatMeetingDay(Date.parse(record.started_at))}</h2>
            <span style={{ fontSize: 'var(--font-note)', color: 'var(--slate-400)' }}>{formatClock(Date.parse(record.started_at))}〜{record.ended_at && formatClock(Date.parse(record.ended_at))}</span>
            <span style={{ flex: 1 }} />
            <button type="button" onClick={() => onCopy(record)} style={plainButtonStyle}>議事録をコピー</button>
            {(currentUser.role === 'admin' || record.started_by === currentUser.id) && <button type="button" onClick={() => void remove(record)} style={plainButtonStyle}>この記録を削除</button>}
          </div>
          <MeetingRecordView minutes={recordMinutes(record, users)} arrivedKey={record.id === initialId ? initialMemberId : undefined} onOpenTodo={onOpenTodo} />
        </div>
      )}
    </div>
  )
}
