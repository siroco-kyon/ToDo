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
  tweet: ['comment', 'つぶやき']
}

function notificationKind(notification: UserNotification): [LineIconName, string] {
  if (notification.type === 'progress_reply' && notification.title.includes('購読中')) return ['bell', '更新']
  if (notification.type === 'task_due' && notification.title.includes('過ぎた')) return ['clock', '期限超過']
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
  onMarkAllRead,
  onShowToast
}: Props): React.JSX.Element {
  const dialogRef = useRef<HTMLDivElement>(null)
  // 開いたら最初の通知へ（なければ見出しへ）。「すべて既読」に置くと、続けて Enter を押しただけで全部既読になる
  const firstItemRef = useRef<HTMLButtonElement>(null)
  const titleRef = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => {
    ;(firstItemRef.current ?? titleRef.current)?.focus()
  }, [])
  useDialogFocus(dialogRef)
  const [tab, setTab] = useState<'unread' | 'all'>('unread')
  const showSettings = page === 'settings'
  const visibleNotifications = useMemo(() => tab === 'unread'
    ? notifications.filter((notification) => notification.read_at == null)
    : notifications, [notifications, tab])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  return (
    <div style={backdropStyle} onMouseDown={onClose}>
      <section ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="notification-title" style={panelStyle} onMouseDown={(event) => event.stopPropagation()}>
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

        <div style={listStyle}>
          {visibleNotifications.length === 0 ? (
            <div style={emptyStyle}>{tab === 'unread' ? '未読の通知はありません' : '通知履歴はありません'}</div>
          ) : (
            visibleNotifications.map((notification, index) => {
              const unread = notification.read_at == null
              const [icon, label] = notificationKind(notification)
              const subject = notification.todo_title || notification.title
              // タスク名を繰り返さず、期限の日付やリアクションの中身は残す。
              const prefix = `「${notification.todo_title}」`
              const detail = notification.todo_title && notification.body.startsWith(prefix)
                ? notification.body.slice(prefix.length).replace(/^の/, '')
                : notification.body
              return (
                <button
                  key={notification.id}
                  ref={index === 0 ? firstItemRef : undefined}
                  onClick={() => onSelect(notification)}
                  style={itemStyle}
                  title={notification.body}
                >
                  <div style={itemHeaderStyle}>
                    <strong style={itemTitleStyle}>{subject}</strong>
                    {unread && <span style={unreadDotStyle} />}
                  </div>
                  {(!notification.todo_title || notification.type === 'task_due' || notification.type === 'progress_reaction') &&
                    <div style={itemBodyStyle}>{detail}</div>}
                  <div style={metaStyle}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: 'var(--slate-300)' }}>
                      <LineIcon name={icon} size="0.875rem" />{label}
                    </span>
                    <span>{notification.actor_name ?? 'システム'}</span>
                    <span style={{ marginLeft: 'auto' }}>{formatDateTime(notification.created_at)}</span>
                  </div>
                </button>
              )
            })
          )}
        </div>
        {canShowPopups() && <PopupPause userId={userId} />}
        </>}
      </section>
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
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 16px', borderTop: '1px solid var(--slate-800)', color: 'var(--text-subtle)', fontSize: 'var(--font-caption)' }}>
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
  background: 'color-mix(in srgb, var(--slate-950) 52%, transparent)',
  display: 'flex',
  justifyContent: 'flex-end',
  alignItems: 'flex-start',
  padding: '58px 18px 18px'
}

const panelStyle: React.CSSProperties = {
  // 文字を大きくしたときにボタンや件数が折り返さないよう、幅も文字の大きさに合わせる（100% で 420px）
  width: 'min(26.25rem, calc(100vw - 36px))',
  maxHeight: 'min(620px, calc(100vh - 76px))',
  background: 'var(--slate-900)',
  border: '1px solid var(--slate-700)',
  borderRadius: 8,
  boxShadow: '0 20px 60px rgba(0,0,0,0.35)',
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
  borderBottom: '1px solid var(--slate-800)'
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

const itemStyle: React.CSSProperties = {
  display: 'block',
  width: '100%',
  textAlign: 'left',
  border: 'none',
  borderBottom: '1px solid var(--slate-800)',
  background: 'transparent',
  color: 'var(--slate-300)',
  padding: '10px 8px',
  cursor: 'pointer'
}

const itemHeaderStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  minWidth: 0
}

const itemTitleStyle: React.CSSProperties = {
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
  background: 'var(--sky-400)',
  flexShrink: 0,
  marginLeft: 'auto'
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
