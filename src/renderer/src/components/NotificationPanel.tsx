import { LineIcon, type LineIconName } from './LineIcon'
import React, { useEffect, useLayoutEffect, useMemo, useState, useRef } from 'react'
import { useDialogFocus } from '../hooks/useDialogFocus'
import type { UserNotification } from '../types'
import { mainButtonStyle, plainButtonStyle, segmentButtonStyle } from '../lib/buttonStyles'
import { canShowPopups, readPopupPause, subscribePopupPause, writePopupPause } from '../lib/popupRules'
import { NotificationSettings } from './NotificationSettings'

const kinds: Record<UserNotification['type'], [LineIconName, string]> = {
  progress_reply: ['comment', '返信'],
  task_assigned: ['person', '担当'],
  progress_reaction: ['heart', '反応'],
  task_due: ['clock', '期限'],
  mention: ['at', 'メンション'],
  report_reminder: ['bell', '定例'],
  tweet: ['comment', 'つぶやき'],
  task_ready: ['play', '次のタスク'],
  request_done: ['check', '頼んだタスク'],
  request_delayed: ['clock', '頼んだタスク'],
  reminder: ['bell', 'あとで知らせる']
}

/** 自分に宛てたものではない知らせ（更新通知をオンにしたタスクの投稿と、新しいつぶやき） */
const isUpdate = (notification: UserNotification): boolean =>
  notification.type === 'tweet' || (notification.type === 'progress_reply' && notification.title.includes('購読中'))

function notificationKind(notification: UserNotification): [LineIconName, string] {
  if (isUpdate(notification) && notification.type === 'progress_reply') return ['bell', '更新']
  if (notification.type === 'task_due' && notification.title.includes('過ぎた')) return ['clock', '期限超過']
  if (notification.type === 'mention' && notification.title === '回答を依頼されました') return ['comment', '回答の依頼']
  return kinds[notification.type] ?? ['bell', 'お知らせ']
}

interface Props {
  notifications: UserNotification[]
  unreadCount: number
  /** 見ている人の ID（ポップアップを止めておく時刻を、人ごとに覚える） */
  userId: string
  /** 一覧と受け取り方の設定の、どちらを出すか。開いているあいだに、ポップアップやトレイからも切り替わる */
  page: 'list' | 'settings'
  onPageChange: (page: 'list' | 'settings') => void
  onClose: () => void
  onSelect: (notification: UserNotification) => void
  onMarkRead: (notification: UserNotification) => Promise<void>
  onMarkAllRead: () => void
  onShowToast: (message: string, type?: 'success' | 'error') => void
}

export function NotificationPanel({
  notifications,
  unreadCount,
  userId,
  page,
  onPageChange,
  onClose,
  onSelect,
  onMarkRead,
  onMarkAllRead,
  onShowToast
}: Props): React.JSX.Element {
  const dialogRef = useRef<HTMLDivElement>(null)
  // 開いたら最初の通知へ（なければ見出しへ）。「すべて既読」に置くと、続けて Enter を押しただけで全部既読になる
  const listRef = useRef<HTMLDivElement>(null)
  const titleRef = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => {
    ;(listRef.current?.querySelector('button') ?? titleRef.current)?.focus()
  }, [])
  useDialogFocus(dialogRef)
  const [tab, setTab] = useState<'unread' | 'all'>('unread')
  const showSettings = page === 'settings'
  const visibleNotifications = useMemo(() => tab === 'unread'
    ? notifications.filter((notification) => notification.read_at == null)
    : notifications, [notifications, tab])
  const [dueOpen, setDueOpen] = useState(false)
  const groups = useMemo(() => {
    const due = visibleNotifications.filter((notification) => notification.type === 'task_due')
    const updates = visibleNotifications.filter(isUpdate)
    return { due, updates, mine: visibleNotifications.filter((notification) => !due.includes(notification) && !updates.includes(notification)) }
  }, [visibleNotifications])
  const overdueCount = groups.due.filter((notification) => notification.title.includes('過ぎた')).length

  // 1件ずつ既読にすると、未読の一覧では行が消える。続けて押せるように、次の行の同じボタンへ移る
  const [readingId, setReadingId] = useState<string | null>(null)
  const nextReadRef = useRef<string | null>(null)
  const markRead = (notification: UserNotification): void => {
    if (readingId) return
    const buttons = Array.from(listRef.current?.querySelectorAll<HTMLElement>('[data-mark-read]') ?? [])
    const index = buttons.findIndex((button) => button.dataset.markRead === notification.id)
    nextReadRef.current = (buttons[index + 1] ?? buttons[index - 1])?.dataset.markRead ?? ''
    setReadingId(notification.id)
    void onMarkRead(notification).finally(() => setReadingId(null))
  }
  useLayoutEffect(() => {
    if (readingId || nextReadRef.current === null) return
    const next = nextReadRef.current
    nextReadRef.current = null
    ;(listRef.current?.querySelector<HTMLElement>(`[data-mark-read="${CSS.escape(next)}"]`) ?? titleRef.current)?.focus()
  }, [readingId])

  // 上に開いた Ctrl+K を Esc で閉じたときは、ここまで閉じない
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => { if (event.key === 'Escape' && !event.defaultPrevented) onClose() }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  const row = (notification: UserNotification): React.JSX.Element =>
    <NotificationRow key={notification.id} notification={notification} reading={readingId === notification.id} onSelect={onSelect} onMarkRead={markRead} />

  return (
    <div style={backdropStyle} onMouseDown={onClose}>
      <section ref={dialogRef} role="dialog" aria-modal="true" data-below-palette="" aria-labelledby="notification-title" style={panelStyle} onMouseDown={(event) => event.stopPropagation()}>
        <header style={headerStyle}>
          <div>
            <h2 id="notification-title" ref={titleRef} tabIndex={-1} style={titleStyle}>{showSettings ? '通知の受け取り方' : '通知'}</h2>
            {!showSettings && <div style={subtitleStyle}>未読 {unreadCount} 件</div>}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            {!showSettings && <button onClick={onMarkAllRead} disabled={unreadCount === 0} style={mainButtonStyle(unreadCount > 0)}>すべて既読</button>}
            <button onClick={() => onPageChange(showSettings ? 'list' : 'settings')} style={plainButtonStyle}>{showSettings ? '← 一覧へ' : '受け取り方'}</button>
            <button onClick={onClose} aria-label="閉じる" title="閉じる（Esc）" style={closeButtonStyle}>×</button>
          </div>
        </header>

        {showSettings ? <NotificationSettings onShowToast={onShowToast} /> : <>
        <div role="group" aria-label="通知の絞り込み" style={{ display: 'flex', gap: 4, padding: '8px 10px 0' }}>
          <button onClick={() => setTab('unread')} aria-pressed={tab === 'unread'} style={segmentButtonStyle(tab === 'unread')}>未読 {unreadCount}</button>
          <button onClick={() => setTab('all')} aria-pressed={tab === 'all'} style={segmentButtonStyle(tab === 'all')}>すべて</button>
        </div>

        <div ref={listRef} style={{ display: 'flex', flexDirection: 'column', minHeight: 0 }}>
        <div style={listStyle}>
          {groups.mine.length + groups.updates.length === 0 ? (
            <div style={emptyStyle}>{groups.due.length > 0 ? '期限のほかに' : ''}{tab === 'unread' ? '未読の通知はありません' : '通知履歴はありません'}</div>
          ) : (
            <>
              {groups.mine.length > 0 && <section aria-label="あなた宛て">
                <h3 style={groupTitleStyle}>あなた宛て</h3>
                {groups.mine.map(row)}
              </section>}
              {groups.updates.length > 0 && <section aria-label="ほかの更新">
                <h3 style={groupTitleStyle}>ほかの更新</h3>
                {groups.updates.map(row)}
              </section>}
            </>
          )}
        </div>
        {groups.due.length > 0 && <section aria-label="期限" style={{ flexShrink: 0, borderTop: '1px solid var(--slate-700)' }}>
          <button type="button" aria-expanded={dueOpen} onClick={() => setDueOpen(!dueOpen)} style={dueSummaryStyle}>
            <LineIcon name="clock" size="0.875rem" />
            <span>期限 {groups.due.length}件</span>
            {overdueCount > 0 && <span style={{ color: 'var(--red-400)' }}>超過 {overdueCount}件</span>}
            <span style={{ marginLeft: 'auto' }}><LineIcon name={dueOpen ? 'down' : 'up'} size="0.875rem" /></span>
          </button>
          {dueOpen && <div style={{ ...listStyle, padding: '0 8px 8px', maxHeight: '16rem' }}>{groups.due.map(row)}</div>}
        </section>}
        </div>
        {canShowPopups() && <PopupPause userId={userId} />}
        </>}
      </section>
    </div>
  )
}

function NotificationRow({ notification, reading, onSelect, onMarkRead }: {
  notification: UserNotification
  reading: boolean
  onSelect: (notification: UserNotification) => void
  onMarkRead: (notification: UserNotification) => void
}): React.JSX.Element {
  const unread = notification.read_at == null
  const [icon, label] = notificationKind(notification)
  const subject = notification.todo_title || notification.title
  // タスク名を繰り返さず、期限の日付やリアクションの中身は残す。
  const prefix = `「${notification.todo_title}」`
  const detail = notification.todo_title && notification.body.startsWith(prefix)
    ? notification.body.slice(prefix.length).replace(/^[のが]/, '')
    : notification.type === 'task_ready' ? notification.body.replace(`${prefix}を`, '').replace(`${prefix}は`, '')
    : notification.body
  // 書かれた文があれば、それだけで用件が分かる
  const showDetail = !notification.excerpt && (!notification.todo_title || ['task_due', 'progress_reaction', 'task_ready', 'request_done', 'request_delayed'].includes(notification.type))
  return (
    <div style={itemStyle}>
      <button onClick={() => onSelect(notification)} style={itemButtonStyle} title={notification.excerpt ?? notification.body}>
        <strong style={itemTitleStyle}>{subject}</strong>
        {notification.excerpt && <div style={excerptStyle}>{notification.excerpt}</div>}
        {showDetail && <div style={itemBodyStyle}>{detail}</div>}
        <div style={metaStyle}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: 'var(--slate-300)' }}>
            <LineIcon name={icon} size="0.875rem" />{label}
          </span>
          <span>{notification.actor_name ?? (notification.type === 'reminder' ? '自分' : 'システム')}</span>
          <span style={{ marginLeft: 'auto' }}>{formatDateTime(notification.created_at)}</span>
        </div>
      </button>
      {unread
        ? <button type="button" className="hakobi-row-icon" data-mark-read={notification.id} aria-disabled={reading} onClick={() => onMarkRead(notification)}
            title="既読にする" aria-label={`「${subject}」の通知を既読にする`}><span style={unreadDotStyle} /><LineIcon name="check" /></button>
        : <span style={{ width: 28, flexShrink: 0 }} />}
    </div>
  )
}

/** デスクトップ版だけの、ポップアップをしばらく止める操作 */
function PopupPause({ userId }: { userId: string }): React.JSX.Element {
  const [until, setUntil] = useState(() => readPopupPause(userId))
  useEffect(() => {
    const read = (): void => setUntil(readPopupPause(userId))
    read()
    const unsubscribe = subscribePopupPause(read)
    const timer = window.setInterval(read, 30_000)
    return () => { unsubscribe(); window.clearInterval(timer) }
  }, [userId])
  const endOfToday = (): number => { const end = new Date(); end.setHours(24, 0, 0, 0); return end.getTime() }
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 16px', borderTop: '1px solid var(--slate-700)', color: 'var(--text-subtle)', fontSize: 'var(--font-caption)' }}>
      {until == null ? <>
        <span style={{ marginRight: 'auto' }}>ポップアップを止める</span>
        <button onClick={() => writePopupPause(userId, Date.now() + 60 * 60 * 1000)} style={smallButtonStyle}>1時間</button>
        <button onClick={() => writePopupPause(userId, endOfToday())} style={smallButtonStyle}>今日いっぱい</button>
      </> : <>
        <span role="status" style={{ marginRight: 'auto' }}>ポップアップを{formatPauseEnd(until)}まで止めています</span>
        <button onClick={() => writePopupPause(userId, null)} style={smallButtonStyle}>再開する</button>
      </>}
    </div>
  )
}

function formatPauseEnd(until: number): string {
  const end = new Date(until)
  return end.getHours() === 0 && end.getMinutes() === 0 ? '今日の終わり' : ` ${end.getHours()}:${String(end.getMinutes()).padStart(2, '0')} `
}

function formatDateTime(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return new Intl.DateTimeFormat('ja-JP', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  }).format(date)
}

const backdropStyle: React.CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: 40,
  background: 'var(--backdrop)',
  display: 'flex',
  justifyContent: 'flex-end',
  alignItems: 'flex-start',
  padding: '58px 18px 18px'
}

const panelStyle: React.CSSProperties = {
  // 文字を大きくしたときにボタンや件数が折り返さないよう、幅も文字の大きさに合わせる（100% で 420px）
  width: 'min(26.25rem, calc(100vw - 36px))',
  maxHeight: 'min(620px, calc(100vh - 76px))',
  background: 'var(--surface-overlay)',
  border: '1px solid var(--slate-700)',
  borderRadius: 12,
  boxShadow: 'var(--shadow-overlay)',
  display: 'flex',
  flexDirection: 'column',
  overflow: 'hidden'
}

const headerStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 12,
  padding: '14px 16px',
  borderBottom: '1px solid var(--slate-700)'
}

const titleStyle: React.CSSProperties = {
  margin: 0,
  fontSize: 'var(--font-title)',
  color: 'var(--slate-200)',
  lineHeight: 1.2
}

const subtitleStyle: React.CSSProperties = {
  marginTop: 3,
  fontSize: 'var(--font-caption)',
  color: 'var(--slate-400)'
}

const listStyle: React.CSSProperties = {
  overflowY: 'auto',
  padding: 8,
  display: 'flex',
  flexDirection: 'column',
  gap: 0
}

const emptyStyle: React.CSSProperties = {
  padding: '28px 12px',
  color: 'var(--text-subtle)',
  textAlign: 'center',
  fontSize: 'var(--font-control)'
}

const groupTitleStyle: React.CSSProperties = {
  margin: 0,
  padding: '8px 8px 2px',
  fontSize: 'var(--font-caption)',
  fontWeight: 700,
  color: 'var(--slate-400)'
}

const dueSummaryStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  width: '100%',
  padding: '10px 16px',
  border: 'none',
  background: 'transparent',
  color: 'var(--slate-200)',
  fontSize: 'var(--font-note)',
  fontWeight: 700,
  cursor: 'pointer'
}

const itemStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'flex-start',
  gap: 4,
  padding: '6px 0',
  borderBottom: '1px solid var(--slate-700)'
}

const itemButtonStyle: React.CSSProperties = {
  flex: 1,
  minWidth: 0,
  textAlign: 'left',
  border: 'none',
  background: 'transparent',
  color: 'var(--slate-300)',
  padding: '4px 8px',
  cursor: 'pointer'
}

const excerptStyle: React.CSSProperties = {
  marginTop: 4,
  fontSize: 'var(--font-note)',
  color: 'var(--slate-300)',
  lineHeight: 1.45,
  display: '-webkit-box',
  WebkitLineClamp: 2,
  WebkitBoxOrient: 'vertical',
  overflow: 'hidden',
  overflowWrap: 'anywhere'
}

const itemTitleStyle: React.CSSProperties = {
  display: 'block',
  color: 'var(--slate-200)',
  fontSize: 'var(--font-note)',
  fontWeight: 700,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap'
}

const unreadDotStyle: React.CSSProperties = {
  width: 8,
  height: 8,
  borderRadius: '50%',
  background: 'var(--blue-400)',
  flexShrink: 0
}

const itemBodyStyle: React.CSSProperties = {
  marginTop: 5,
  fontSize: 'var(--font-note)',
  color: 'var(--slate-400)',
  lineHeight: 1.45
}

const metaStyle: React.CSSProperties = {
  marginTop: 5,
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  color: 'var(--text-subtle)',
  fontSize: 'var(--font-caption)'
}

const closeButtonStyle: React.CSSProperties = { ...plainButtonStyle, padding: '2px 11px', fontSize: 'var(--font-heading)', lineHeight: 1 }
const smallButtonStyle: React.CSSProperties = { ...plainButtonStyle, padding: '3px 9px', fontSize: 'var(--font-caption)' }
