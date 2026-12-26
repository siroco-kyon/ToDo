import React, { useEffect, useId, useRef, useState } from 'react'
import type { PublicUser } from '../types'
import { RunningTimerDisplay } from './TimerDisplay'
import { handleTablistKeyDown, tabStopIndex } from '../lib/tablistKeys'
import { VIEW_LABELS, type CenterView, type ViewTab } from '../lib/viewTabs'
import './Toolbar.css'
import { filledButtonStyle } from '../lib/buttonStyles'

interface Props {
  isTimerRunning: boolean
  /** 計測中のタスク（名前と開始時刻）。押すとそのタスクを開き、■で止められる */
  runningTask?: { title: string | null; startTime: string | null } | null
  onOpenRunningTask?: () => void
  onStopTimer?: () => void
  onOpenQuickAdd: () => void
  onOpenProgressReport: () => void
  onOpenMySummary?: () => void
  /** 使い方（はじめに）の案内を開く */
  onOpenGettingStarted?: () => void
  showArchived: boolean
  onToggleArchived: () => void
  onOpenSettings: () => void
  /** Ctrl+K の移動・操作のパレットを開く */
  onOpenCommandPalette?: () => void
  /** 上に並べるタブ（lib/viewTabs.ts） */
  tabs: ViewTab[]
  activeView: CenterView
  onOpenTab: (tab: ViewTab) => void
  onOpenOverview: () => void
  /** まとめる前のタブの並びに戻しているか */
  classicTabs: boolean
  onToggleClassicTabs: () => void
  scopeLens: 'personal' | 'team'
  onSetScopeLens: (lens: 'personal' | 'team') => void
  /** 自分だけのタスクがあるときだけ、隠す／表示の切り替えを出す */
  showScopeLens?: boolean
  showMembersPersonal?: boolean
  onToggleMembersPersonal: () => void
  showCategoryPane: boolean
  showTaskPane: boolean
  /** 「進捗」タブに出す新着の件数（前回見たあとにほかの人が書いた投稿・返信） */
  progressUnseenCount?: number
  /** ToDoリストのあるタブに出す、今日やる項目のうちまだの数 */
  todoRemainingCount?: number
  /** サーバー版のログイン中ユーザー。デスクトップ版は null で、名前の代わりに「メニュー」を出す */
  currentUser?: PublicUser | null
  notificationUnreadCount?: number
  onLogout?: () => void
  onOpenNotifications?: () => void
  onToggleCategoryPane: () => void
  onToggleTaskPane: () => void
}

interface ViewButton {
  key: string
  label: string
  /** 何をする画面かをホバーで出す */
  description: string
  active: boolean
  /** 名前の横に出す件数 */
  badge?: { count: number; label: string; style: React.CSSProperties } | null
  onClick: () => void
}

interface MenuItem {
  key: string
  label: string
  /** ホバーで出す説明 */
  description?: string
  /** 切り替えの項目は true / false。押してもメニューを閉じない。undefined は押すと閉じる操作の項目 */
  checked?: boolean
  onSelect: () => void
}

interface MenuSection {
  key: string
  title?: string
  items: MenuItem[]
}

// 上部バーは1段に収める。画面の切り替えだけを並べ、パネルの表示やアカウントの操作はメニューにまとめる
export function Toolbar({
  isTimerRunning, runningTask = null, onOpenRunningTask, onStopTimer,
  onOpenQuickAdd,
  onOpenProgressReport,
  onOpenMySummary,
  onOpenGettingStarted,
  showArchived,
  onToggleArchived,
  onOpenSettings,
  onOpenCommandPalette,
  tabs,
  activeView,
  onOpenTab,
  onOpenOverview,
  classicTabs,
  onToggleClassicTabs,
  scopeLens,
  showMembersPersonal,
  onToggleMembersPersonal,
  onSetScopeLens,
  showScopeLens = false,
  showCategoryPane,
  showTaskPane,
  progressUnseenCount = 0,
  todoRemainingCount = 0,
  currentUser = null,
  notificationUnreadCount = 0,
  onLogout,
  onOpenNotifications,
  onToggleCategoryPane,
  onToggleTaskPane
}: Props): React.JSX.Element {
  const tabsRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    tabsRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [activeView, tabs, todoRemainingCount, progressUnseenCount])
  // タブが入りきらないときは、端に「‹」「›」を出して続きがあることを見せる（細いスクロールバーだけでは気付きにくい）
  const [tabsOverflow, setTabsOverflow] = useState({ left: false, right: false })
  // それでも入りきらない（1024px で文字を大きくしたときなど）は、タブを2段目に置いて全部見せる。
  // 2段目に移すと幅に余裕ができて「入りきる」と判定され、行き来しないよう、少し余裕を持って戻す
  const toolbarRef = useRef<HTMLDivElement>(null)
  const addButtonRef = useRef<HTMLButtonElement>(null)
  const rightGroupRef = useRef<HTMLDivElement>(null)
  const [tabsOwnRow, setTabsOwnRow] = useState(false)
  useEffect(() => {
    const toolbar = toolbarRef.current
    const tabs = tabsRef.current
    if (!toolbar || !tabs || typeof ResizeObserver === 'undefined') return
    const update = (): void => {
      const style = getComputedStyle(toolbar)
      const inner = toolbar.clientWidth - (Number.parseFloat(style.paddingLeft) || 0) - (Number.parseFloat(style.paddingRight) || 0)
      const available = inner - (addButtonRef.current?.offsetWidth ?? 0) - (rightGroupRef.current?.offsetWidth ?? 0) - 24
      // タブの中身の幅（2段目では横いっぱいに広がるので、scrollWidth ではなくボタンの幅の合計で見る）
      const buttons = Array.from(tabs.children) as HTMLElement[]
      const needed = buttons.reduce((sum, element) => sum + element.offsetWidth, 0) + Math.max(0, buttons.length - 1) * 2 + 8
      setTabsOwnRow((previous) => previous ? needed > available - 24 : needed > available)
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(toolbar)
    if (rightGroupRef.current) observer.observe(rightGroupRef.current)
    return () => observer.disconnect()
  }, [tabs, todoRemainingCount, progressUnseenCount])
  useEffect(() => {
    const element = tabsRef.current
    if (!element) return
    const update = (): void => {
      const left = element.scrollLeft > 2
      const right = element.scrollLeft + element.clientWidth < element.scrollWidth - 2
      setTabsOverflow((previous) => previous.left === left && previous.right === right ? previous : { left, right })
    }
    update()
    element.addEventListener('scroll', update, { passive: true })
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    observer?.observe(element)
    window.addEventListener('resize', update)
    return () => {
      element.removeEventListener('scroll', update)
      observer?.disconnect()
      window.removeEventListener('resize', update)
    }
  }, [tabs, todoRemainingCount, progressUnseenCount])
  const scrollTabs = (direction: -1 | 1): void => {
    const element = tabsRef.current
    if (!element) return
    element.scrollBy({ left: direction * Math.max(120, element.clientWidth * 0.6), behavior: 'smooth' })
  }
  const badgeOf = (tab: ViewTab): ViewButton['badge'] => (
    tab.views.includes('progress') && progressUnseenCount > 0 ? { count: progressUnseenCount, label: '新着', style: tabBadgeStyle }
      : tab.views.includes('todo') && todoRemainingCount > 0 ? { count: todoRemainingCount, label: classicTabs ? '今日の残り' : 'ToDoの残り', style: todoBadgeStyle }
        : null
  )
  const viewButtons: ViewButton[] = [
    ...(activeView === 'overview' ? [{ key: 'overview', label: VIEW_LABELS.overview, description: '期限が近いタスクや最近の動きをまとめて表示します', active: true, onClick: onOpenOverview }] : []),
    ...tabs.map((tab) => ({
      key: tab.key, label: tab.label, description: tab.description, active: tab.views.includes(activeView), badge: badgeOf(tab), onClick: () => onOpenTab(tab)
    }))
  ]

  const isGantt = activeView === 'gantt'
  const displaySections: MenuSection[] = [
    ...(showScopeLens ? [{
      key: 'lens',
      items: [{
        key: 'hide-private',
        label: '自分だけのタスクを隠す',
        description: '画面共有などのときに、自分だけのタスクと移行確認中の旧集計外タスクをこの画面で隠せます',
        checked: scopeLens === 'team',
        onSelect: () => onSetScopeLens(scopeLens === 'team' ? 'personal' : 'team')
      }]
    }] : []),
    ...(showMembersPersonal === undefined ? [] : [{
      key: 'personal-tasks', items: [{
        key: 'show-members-personal', label: 'メンバーの自分だけタスクも表示',
        checked: showMembersPersonal, onSelect: onToggleMembersPersonal
      }]
    }]),
    {
      key: 'panes',
      // ガントは横に広く使えるよう、パネルの開閉をほかの画面とは別に覚える
      title: isGantt ? 'パネル（ガントの画面）' : 'パネル',
      items: [
        { key: 'category', label: 'カテゴリ一覧', description: '左のカテゴリ一覧を表示／非表示', checked: showCategoryPane, onSelect: onToggleCategoryPane },
        { key: 'task', label: 'タスク一覧', description: '左のタスク一覧を表示／非表示', checked: showTaskPane, onSelect: onToggleTaskPane }
      ]
    },
    {
      key: 'archive',
      items: [{ key: 'archived', label: 'アーカイブしたタスクも表示', description: 'アーカイブしたタスクも一覧に表示します', checked: showArchived, onSelect: onToggleArchived }]
    },
    { key: 'other-views', items: [{ key: 'overview', label: '概要を開く', description: '期限が近いタスクと最近の動きをまとめて確認します', onSelect: onOpenOverview }] }
  ]

  const accountSections: MenuSection[] = [{
    key: 'account',
    items: [
      { key: 'report', label: '進捗レポート', description: '期間を指定して、進捗ログや作業時間をまとめます', onSelect: onOpenProgressReport },
      ...(onOpenMySummary ? [{ key: 'my-report', label: '自分の進捗レポート', description: '自分の活動を集計します。自分だけのタスクも選んで含められます', onSelect: onOpenMySummary }] : []),
      { key: 'settings', label: '設定', onSelect: onOpenSettings },
      {
        key: 'classic-tabs',
        label: '前のタブの並びに戻す',
        description: 'まとめたタブを、前のように1つずつ上に並べます。もう一度押すと今の並びに戻ります',
        checked: classicTabs,
        onSelect: onToggleClassicTabs
      },
      ...(onOpenGettingStarted ? [{ key: 'help', label: '使い方（はじめに）', description: '毎日することと、上のタブの使いみちをまとめています', onSelect: onOpenGettingStarted }] : []),
      ...(onLogout ? [{ key: 'logout', label: 'ログアウト', onSelect: onLogout }] : [])
    ]
  }]

  return (
    <div
      ref={toolbarRef}
      style={{
        position: 'relative',
        zIndex: 30,
        padding: '8px 16px',
        background: 'var(--slate-900)',
        borderBottom: '1px solid var(--slate-800)',
        display: 'grid',
        gridTemplateColumns: 'auto minmax(0, 1fr) auto',
        alignItems: 'center',
        gap: 12,
        flexWrap: 'wrap'
      }}
    >
      <button data-ripple="" ref={addButtonRef} onClick={onOpenQuickAdd} aria-label="タスクを追加" title="タスクを追加" style={primaryButtonStyle}>
        ＋ <span className="hakobi-toolbar-wide-only">タスクを</span>追加
      </button>

      {/* タブは Tab では1回だけ止まり、← → で移って Enter で開く */}
      <div style={tabsOwnRow ? { position: 'relative', minWidth: 0, gridColumn: '1 / -1', gridRow: 2 } : { position: 'relative', minWidth: 0 }}>
      {tabsOverflow.left && (
        <button type="button" tabIndex={-1} aria-hidden="true" title="前のタブを見る" onClick={() => scrollTabs(-1)} className="hakobi-tabs-scroll hakobi-tabs-scroll-left">‹</button>
      )}
      {tabsOverflow.right && (
        <button type="button" tabIndex={-1} aria-hidden="true" title="続きのタブを見る" onClick={() => scrollTabs(1)} className="hakobi-tabs-scroll hakobi-tabs-scroll-right">›</button>
      )}
      <div ref={tabsRef} className="hakobi-view-tabs" style={{ ...groupStyle, minWidth: 0, flexWrap: 'nowrap', overflowX: 'auto', scrollbarWidth: 'thin' }} role="tablist" aria-label="画面の切り替え（横スクロール・← → で移って Enter で開く）" onKeyDown={(event) => handleTablistKeyDown(event)}>
        {viewButtons.map((button, index) => (
          <button
            key={button.key}
            role="tab"
            aria-selected={button.active}
            tabIndex={tabStopIndex(button.active, index, viewButtons.some((item) => item.active))}
            // 読み上げ名は見えている名前（音声で「ガント」と言っても押せるように）。説明はツールチップに
            aria-label={button.badge ? `${button.label}（${button.badge.label} ${button.badge.count}件）` : button.label}
            onClick={button.onClick}
            title={button.badge ? `${button.description}（${button.badge.label} ${button.badge.count}件）` : button.description}
            style={viewButtonStyle(button.active)}
          >
            {button.label}
            {button.badge && <span aria-hidden="true" style={button.badge.style}>{button.badge.count > 99 ? '99+' : button.badge.count}</span>}
          </button>
        ))}
      </div>
      </div>

      <div ref={rightGroupRef} style={tabsOwnRow ? { display: 'flex', alignItems: 'center', gap: 8, marginLeft: 'auto', flexWrap: 'wrap', maxWidth: '75vw', gridColumn: '2 / -1', justifySelf: 'end' } : { display: 'flex', alignItems: 'center', gap: 8, marginLeft: 'auto', flexWrap: 'wrap', maxWidth: '55vw' }}>
        {isTimerRunning && (
          <span style={{ display: 'inline-flex', alignItems: 'center', fontSize: 'var(--font-caption)', color: 'var(--green-400)', background: 'var(--green-950)', border: '1px solid var(--green-900)', borderRadius: 999, whiteSpace: 'nowrap', overflow: 'hidden' }}>
            {runningTask?.title && onOpenRunningTask ? (
              <button
                type="button"
                onClick={onOpenRunningTask}
                title={`計測中: ${runningTask.title}（押すとこのタスクを開きます）`}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '5px 8px 5px 10px', background: 'transparent', border: 'none', color: 'inherit', cursor: 'pointer', font: 'inherit', minHeight: 28 }}
              >
                <span aria-hidden="true">●</span>
                <span style={{ maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis' }}>{runningTask.title}</span>
                <RunningTimerDisplay startTime={runningTask.startTime} />
              </button>
            ) : (
              <span style={{ display: 'inline-flex', gap: 6, padding: '5px 10px' }}>計測中{runningTask && <RunningTimerDisplay startTime={runningTask.startTime} />}</span>
            )}
            {onStopTimer && (
              <button
                type="button"
                onClick={onStopTimer}
                aria-label="計測を止める"
                title="計測を止める"
                style={{ alignSelf: 'stretch', minWidth: 30, padding: '0 9px', background: 'transparent', border: 'none', borderLeft: '1px solid var(--green-900)', color: 'inherit', cursor: 'pointer', fontSize: 'var(--font-note)' }}
              >
                ■
              </button>
            )}
          </span>
        )}

        {/* ふだんと違う表示にしているときだけ、外せる印を出す（メニューにしまうと気付けないため） */}
        {showScopeLens && scopeLens === 'team' && (
          <button onClick={() => onSetScopeLens('personal')} title="押すと自分だけのタスクも表示します" style={stateChipStyle}>自分だけを非表示 ×</button>
        )}
        {showArchived && (
          <button onClick={onToggleArchived} title="押すとアーカイブしたタスクを一覧から外します" style={stateChipStyle}>アーカイブを表示中 ×</button>
        )}

        {onOpenCommandPalette && (
          <button onClick={onOpenCommandPalette} title="タスクや画面を検索して移動します（Ctrl+K）" aria-label="移動・検索（Ctrl+K）" aria-keyshortcuts="Control+K" style={menuButtonStyle(false)}>
            🔍<span className="hakobi-toolbar-roomy-only"> 移動・検索</span><span className="hakobi-toolbar-search-label">検索</span>
            <span aria-hidden="true" className="hakobi-toolbar-wide-only" style={{ fontSize: 'var(--font-caption)', color: 'var(--slate-400)', border: '1px solid var(--slate-700)', borderRadius: 4, padding: '0 4px' }}>Ctrl+K</span>
          </button>
        )}

        <ToolbarMenu
          menuKey="display"
          label="表示"
          buttonContent="表示"
          title="パネルの表示や、アーカイブ・自分だけのタスクを出すかを切り替えます"
          sections={displaySections}
          footer={isGantt ? 'パネルの開閉は、ほかの画面とは別に、画面の幅ごとに覚えます' : 'パネルの開閉は、画面の幅ごとに覚えます'}
        />

        {currentUser && onOpenNotifications && (
          <button
            onClick={onOpenNotifications}
            aria-haspopup="dialog"
            aria-label={notificationUnreadCount > 0 ? `通知（未読 ${notificationUnreadCount}件）` : '通知'}
            style={notificationButtonStyle(notificationUnreadCount > 0)}
          >
            通知
            {notificationUnreadCount > 0 && (
              <span style={notificationBadgeStyle}>{notificationUnreadCount > 99 ? '99+' : notificationUnreadCount}</span>
            )}
          </button>
        )}

        <ToolbarMenu
          menuKey="account"
          label={currentUser ? `${currentUser.display_name}のメニュー` : 'メニュー'}
          title={currentUser ? `${currentUser.display_name}（${currentUser.username}）でログイン中。設定・進捗レポートはここから` : '設定・進捗レポートはここから'}
          buttonContent={currentUser ? (
            <>
              <span style={{ width: 9, height: 9, borderRadius: '50%', background: currentUser.color, flexShrink: 0 }} />
              {/* 狭いときは名前の代わりに歯車を出し、設定がここにあると分かるようにする */}
              <span aria-hidden="true" className="hakobi-toolbar-narrow-only">⚙</span>
              <span className="hakobi-toolbar-wide-only">{currentUser.display_name}</span>
              {currentUser.role === 'admin' && (
                <span className="hakobi-toolbar-wide-only" style={{ fontSize: 'var(--font-caption)', fontWeight: 700, color: 'var(--amber-400)', background: 'var(--amber-950)', borderRadius: 6, padding: '1px 6px' }}>管理者</span>
              )}
            </>
          ) : 'メニュー'}
          sections={accountSections}
          align="right"
        />
      </div>
    </div>
  )
}

// 上部バーのメニュー。外を押すか Esc で閉じ、↑↓ で項目を移れる
function ToolbarMenu({ menuKey, label, buttonContent, title, sections, footer, align = 'right' }: {
  menuKey: string
  label: string
  buttonContent: React.ReactNode
  title?: string
  sections: MenuSection[]
  footer?: string
  align?: 'left' | 'right'
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const menuId = useId()
  const rootRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    menuRef.current?.querySelector<HTMLButtonElement>('[role^="menuitem"]')?.focus()
    const handlePointerDown = (event: PointerEvent): void => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setOpen(false)
      buttonRef.current?.focus()
    }
    window.addEventListener('pointerdown', handlePointerDown)
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown)
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [open])

  const moveFocus = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]') ?? [])
    if (items.length === 0) return
    event.preventDefault()
    const current = items.indexOf(document.activeElement as HTMLButtonElement)
    const next = event.key === 'Home' ? 0
      : event.key === 'End' ? items.length - 1
        : event.key === 'ArrowDown' ? (current + 1) % items.length
          : (current - 1 + items.length) % items.length
    items[next].focus()
  }

  return (
    <div ref={rootRef} style={{ position: 'relative' }}>
      <button
        ref={buttonRef}
        data-toolbar-menu={menuKey}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={label}
        title={title}
        onClick={() => setOpen((previous) => !previous)}
        style={menuButtonStyle(open)}
      >
        {buttonContent}
        <span aria-hidden="true" style={{ fontSize: 'var(--font-caption)', color: 'var(--text-subtle)', marginLeft: 2 }}>▼</span>
      </button>
      {open && (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label={label}
          onKeyDown={moveFocus}
          style={{ ...menuPopoverStyle, [align === 'right' ? 'right' : 'left']: 0 }}
        >
          {sections.map((section, sectionIndex) => (
            <div key={section.key} role="group" aria-label={section.title} style={{ borderTop: sectionIndex > 0 ? '1px solid var(--slate-800)' : 'none', paddingTop: sectionIndex > 0 ? 4 : 0, marginTop: sectionIndex > 0 ? 4 : 0 }}>
              {section.title && <div style={{ padding: '4px 10px 2px', fontSize: 'var(--font-caption)', fontWeight: 700, color: 'var(--slate-400)' }}>{section.title}</div>}
              {section.items.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
                  aria-checked={item.checked}
                  tabIndex={-1}
                  title={item.description}
                  className="hakobi-toolbar-menu-item"
                  onClick={() => {
                    // 小窓を開く項目は、先にメニューのボタンへフォーカスを戻す（小窓を閉じたらこのボタンへ戻る）
                    if (item.checked === undefined) buttonRef.current?.focus()
                    item.onSelect()
                    if (item.checked === undefined) setOpen(false)
                  }}
                >
                  {item.checked !== undefined && <span aria-hidden="true" className="hakobi-toolbar-menu-check">{item.checked ? '✓' : ''}</span>}
                  {item.label}
                </button>
              ))}
            </div>
          ))}
          {footer && <div style={{ borderTop: '1px solid var(--slate-800)', marginTop: 4, padding: '6px 10px 2px', fontSize: 'var(--font-caption)', color: 'var(--slate-400)', lineHeight: 1.5 }}>{footer}</div>}
        </div>
      )}
    </div>
  )
}

const groupStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 2,
  padding: 0,
  flexWrap: 'wrap'
}

const primaryButtonStyle: React.CSSProperties = { ...filledButtonStyle, padding: '7px 12px' }

const menuPopoverStyle: React.CSSProperties = {
  position: 'absolute',
  top: 'calc(100% + 6px)',
  minWidth: 220,
  padding: 6,
  background: 'var(--slate-900)',
  border: '1px solid var(--slate-700)',
  borderRadius: 10,
  boxShadow: '0 16px 40px color-mix(in srgb, var(--slate-950) 60%, transparent)',
  zIndex: 40
}

function menuButtonStyle(open: boolean): React.CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    minHeight: 32,
    padding: '6px 10px',
    background: open ? 'var(--slate-800)' : 'transparent',
    border: `1px solid ${open ? 'var(--slate-600)' : 'var(--slate-700)'}`,
    borderRadius: 8,
    color: 'var(--slate-200)',
    cursor: 'pointer',
    fontSize: 'var(--font-caption)',
    fontWeight: 700,
    whiteSpace: 'nowrap'
  }
}

const stateChipStyle: React.CSSProperties = {
  padding: '4px 9px',
  borderRadius: 999,
  border: '1px solid var(--indigo-600)',
  background: 'var(--indigo-950)',
  color: 'var(--indigo-200)',
  cursor: 'pointer',
  fontSize: 'var(--font-caption)',
  fontWeight: 700,
  whiteSpace: 'nowrap'
}

function notificationButtonStyle(active: boolean): React.CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    minHeight: 32,
    padding: '6px 10px',
    background: 'transparent',
    border: '1px solid var(--slate-700)',
    borderRadius: 8,
    color: active ? 'var(--slate-100)' : 'var(--slate-300)',
    cursor: 'pointer',
    fontSize: 'var(--font-caption)',
    fontWeight: 700,
    whiteSpace: 'nowrap'
  }
}

const notificationBadgeStyle: React.CSSProperties = {
  minWidth: 18,
  height: 18,
  padding: '0 5px',
  borderRadius: 99,
  // 白い数字が読めるよう、一段濃い塗りにする（--red-500 では 3.8:1 だった）
  background: 'var(--red-600)',
  color: 'var(--on-fill-white)',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  fontSize: 'var(--font-caption)',
  lineHeight: 1,
  fontWeight: 800
}

const tabBadgeStyle: React.CSSProperties = {
  marginLeft: 5,
  minWidth: 16,
  height: 16,
  padding: '0 4px',
  borderRadius: 99,
  background: 'var(--blue-600)',
  color: 'var(--on-fill-white)',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  fontSize: 'var(--font-caption)',
  lineHeight: 1,
  fontWeight: 800,
  verticalAlign: 'middle'
}

// ToDoリストの今日の残り。新着のような赤ではなく、落ち着いた色にする
const todoBadgeStyle: React.CSSProperties = {
  ...tabBadgeStyle,
  background: 'var(--indigo-700)',
  color: 'var(--on-fill-indigo-100)'
}

// 選んでいるタブは明るい文字と下線。塗りの「タスクを追加」と見分けられるようにする
function viewButtonStyle(active: boolean): React.CSSProperties {
  return {
    padding: '7px 10px',
    background: 'transparent',
    border: 'none',
    borderRadius: 6,
    boxShadow: active ? 'inset 0 -2px 0 var(--blue-400)' : 'none',
    color: active ? 'var(--slate-100)' : 'var(--slate-400)',
    cursor: 'pointer',
    fontSize: 'var(--font-control)',
    fontWeight: active ? 700 : 500,
    whiteSpace: 'nowrap'
  }
}
