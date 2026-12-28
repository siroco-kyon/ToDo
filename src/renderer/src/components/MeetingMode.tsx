import React, { useEffect, useLayoutEffect, useReducer, useRef } from 'react'
import { useDialogFocus } from '../hooks/useDialogFocus'
import type { UpdateMeetingProgress } from '../hooks/useMeetingProgress'
import { filledButtonStyle, plainButtonStyle, segmentButtonStyle } from '../lib/buttonStyles'
import { formatDuration } from '../lib/meetingMinutes'
import { goToPage, pauseMeeting, spentSecondsOf, type MeetingProgress } from '../lib/meetingProgress'

/** 1つずつ見せるまとまり（チーム用は担当者、個人用はカテゴリ） */
export interface MeetingGroup {
  key: string
  label: string
  color: string | null
  /** 見出しの横に出す件数など（例: 「5件・報告なし 1・要相談 2」） */
  summary: string
}

interface Props {
  groups: MeetingGroup[]
  /** 「1人目へ」「次の人」「前の人」 */
  moveLabels: { first: string; next: string; previous: string }
  progress: MeetingProgress
  onProgressChange: UpdateMeetingProgress
  /** 始まっていて、時間を計る */
  live: boolean
  /** 「定例を始める」。始められるときだけ渡す */
  onStart?: () => void
  /** 最初の画面の見出しの横 */
  subtitle: string
  /** ページの上に出す知らせ */
  notice?: React.ReactNode
  startPage: React.ReactNode
  /** まとめ。始まるまでは null */
  endPage: React.ReactNode
  renderBody: (groupKey: string) => React.ReactNode
  /** 右の欄。最初の画面とまとめでは null を渡す。出すものがなければ null を返す */
  renderAside: (groupKey: string | null) => React.ReactNode
  /** 過去の定例。開いているあいだは、ページの代わりに出す */
  history?: { open: boolean; content: React.ReactNode; onOpenChange: (open: boolean) => void }
  /** 保存できていないメモがあるまとまり */
  unsavedKeys: string[]
  /** 全画面の詳細から戻ったときの、続きの位置。中身を読み込み終えたら（contentReady）合わせる */
  initialScrollTop?: number
  contentReady: boolean
  onClose: () => void
}

const TARGET_MINUTE_OPTIONS = [1, 2, 3, 5, 10]

/**
 * 定例モードの枠。「前回から」→ 1人ずつ → 「まとめ」の順に、画面全体を使って見せる。
 * 中身（何を見せて、どこに保存するか）は ReportMeeting.tsx が渡す
 */
export function MeetingMode({ groups, moveLabels, progress, onProgressChange, live, onStart, subtitle, notice, startPage, endPage, renderBody, renderAside, history, unsavedKeys, initialScrollTop = 0, contentReady, onClose }: Props): React.JSX.Element {
  const dialogRef = useRef<HTMLDivElement>(null)
  useDialogFocus(dialogRef)
  const startRef = useRef<HTMLButtonElement>(null)
  const nextRef = useRef<HTMLButtonElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const scrolledRef = useRef(false)
  useLayoutEffect(() => {
    if (!contentReady || scrolledRef.current || !scrollRef.current) return
    scrolledRef.current = true
    scrollRef.current.scrollTop = initialScrollTop
  }, [contentReady, initialScrollTop])

  const { page, memberId } = progress
  const lastIndex = endPage ? groups.length : groups.length - 1
  const pageIndex = page === 'person' ? groups.findIndex((item) => item.key === memberId) : page === 'end' && endPage ? groups.length : -1
  const group = pageIndex < 0 ? undefined : groups[pageIndex]
  // ほかの人の書き込みで人が増えて順番がずれても、見ているページは作り直さない（書きかけの返信が消えないように）
  const pageKey = group ? `person:${group.key}` : pageIndex < 0 ? 'start' : 'end'
  const showHistory = history?.open === true
  // この人の操作でページや時間の計測が変わったか（ほかの人が始めた・終えたときと区別する）
  const operatedRef = useRef(false)
  const openHistory = (open: boolean): void => {
    operatedRef.current = true
    history?.onOpenChange(open)
  }
  const goTo = (index: number): void => {
    if (index < -1 || index > lastIndex) return
    operatedRef.current = true
    if (showHistory) openHistory(false)
    if (index === pageIndex) return
    scrolledRef.current = true
    onProgressChange((previous) => index < 0 ? goToPage(previous, 'start') : index < groups.length ? goToPage(previous, 'person', groups[index].key) : goToPage(previous, 'end'))
  }
  const close = (): void => {
    // 見ていただけなら、次は最初のページから開く
    onProgressChange((previous) => previous.meetingId == null ? null : pauseMeeting(previous))
    onClose()
  }

  // 開いたときは、次に押すボタンへフォーカスを置く
  useLayoutEffect(() => { (startRef.current ?? nextRef.current)?.focus({ preventScroll: true }) }, [])
  // ページを移ったら本文へフォーカスを置く（上のボタンに残すと、End や PageDown で下へ送れない）。
  // 始めた・過去の定例から戻ったなどで押したボタンがなくなったときは、次に押すボタンへ移す。
  // ほかの人の操作で変わったときは、続けて Enter を押しても何も起きないよう、小窓そのものへ移す（知らないうちに次の定例を始めてしまわないように）
  const shownPageRef = useRef(pageKey)
  useEffect(() => {
    const operated = operatedRef.current
    operatedRef.current = false
    const moved = shownPageRef.current !== pageKey
    shownPageRef.current = pageKey
    if (operated && moved) {
      scrollRef.current?.focus({ preventScroll: true })
      return
    }
    const active = document.activeElement
    if (active && dialogRef.current?.contains(active) && getComputedStyle(active).visibility !== 'hidden') return
    ((operated ? startRef.current ?? nextRef.current : null) ?? dialogRef.current)?.focus({ preventScroll: true })
  }, [pageKey, showHistory, live])
  // 同じページの中で押したボタンがなくなったとき（「全員分を出す」など）は、続けて Enter を押しても何も起きないよう、小窓そのものへ移す
  useEffect(() => { if (document.activeElement === document.body) dialogRef.current?.focus({ preventScroll: true }) })

  // ←→ で前後のページ、Esc で閉じる（入力中の Esc は、まず入力欄から抜ける。もう一度押すと閉じる）
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      const target = event.target
      // 上に重なった確認の小窓や知らせを操作しているときは、後ろのページを動かさない
      if (event.defaultPrevented || !(target instanceof HTMLElement) || (target !== document.body && !dialogRef.current?.contains(target))) return
      const typing = target.matches('input, textarea, select') || target.isContentEditable
      if (event.key === 'Escape') {
        if (event.isComposing) return
        event.preventDefault()
        // 入力欄から抜けるときは、フォーカスを小窓そのものへ移す（blur だけだとページの先頭へ落ちる）
        if (typing) dialogRef.current?.focus({ preventScroll: true })
        else if (showHistory) openHistory(false)
        else close()
        return
      }
      if (typing || showHistory || event.altKey || event.ctrlKey || event.metaKey) return
      if (event.key === 'ArrowRight') { event.preventDefault(); goTo(pageIndex + 1) }
      if (event.key === 'ArrowLeft') { event.preventDefault(); goTo(pageIndex - 1) }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  })

  const title = showHistory ? '過去の定例' : group ? group.label : pageIndex < 0 ? '前回から' : 'まとめ'
  const aside = renderAside(group ? group.key : null)
  const step = (index: number, label: string, color?: string | null, key?: string): React.JSX.Element => {
    const current = !showHistory && index === pageIndex
    const seconds = key == null ? 0 : progress.spentSeconds[key] ?? 0
    return (
      <button key={key ?? label} type="button" onClick={() => goTo(index)} aria-current={current ? 'step' : undefined} style={{ ...segmentButtonStyle(current), display: 'inline-flex', alignItems: 'center', gap: 6 }}>
        {key != null && <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: '50%', background: color ?? 'var(--slate-600)', flexShrink: 0 }} />}
        {label}
        {live && seconds >= 1 && !current && <span style={{ fontSize: 'var(--font-caption)', color: 'var(--text-subtle)', fontVariantNumeric: 'tabular-nums', fontWeight: 500 }}>{formatDuration(seconds)}</span>}
        {key != null && unsavedKeys.includes(key) && <span role="img" aria-label="保存できていないメモがあります" title="保存できていないメモがあります" style={{ color: 'var(--amber-400)' }}>●</span>}
      </button>
    )
  }

  return (
    <div ref={dialogRef} role="dialog" aria-modal="true" aria-label="定例モード" tabIndex={-1} style={{ outline: 'none', position: 'fixed', inset: 0, zIndex: 950, background: 'var(--c-0b1220)', color: 'var(--slate-200)', fontSize: 'var(--font-control)', display: 'flex', flexDirection: 'column' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', minHeight: 56, padding: '10px 20px', background: 'var(--slate-900)' }}>
        <span style={{ fontSize: 'var(--font-note)', color: 'var(--slate-400)' }}>定例モード</span>
        {!showHistory && group && <span aria-hidden="true" style={{ width: 12, height: 12, borderRadius: '50%', background: group.color ?? 'var(--slate-600)', flexShrink: 0 }} />}
        <h1 style={{ margin: 0, fontSize: 'var(--font-heading)', fontWeight: 700, color: 'var(--slate-50)' }}>{title}</h1>
        {!showHistory && pageIndex < groups.length && <span style={{ fontSize: 'var(--font-note)', color: 'var(--slate-400)' }}>{group ? group.summary : subtitle}</span>}
        <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {live && group && !showHistory && (
            <>
              <PersonTimer progress={progress} />
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, marginRight: 8, fontSize: 'var(--font-note)', color: 'var(--slate-400)' }}>
                持ち時間
                <select
                  value={progress.targetMinutes}
                  onChange={(event) => { const targetMinutes = Number(event.target.value); onProgressChange((previous) => ({ ...previous, targetMinutes })) }}
                  style={{ padding: '4px 6px', borderRadius: 6, border: '1px solid var(--slate-700)', background: 'var(--slate-900)', color: 'var(--slate-200)', fontSize: 'var(--font-note)' }}
                >
                  {TARGET_MINUTE_OPTIONS.map((minutes) => <option key={minutes} value={minutes}>{minutes}分</option>)}
                </select>
              </label>
            </>
          )}
          {showHistory
            ? <button type="button" onClick={() => openHistory(false)} title="定例に戻ります（Esc）" style={plainButtonStyle}>定例に戻る</button>
            : (
              <>
                {pageIndex >= 0 && <button type="button" onClick={() => goTo(pageIndex - 1)} title="前のページ（←）" style={plainButtonStyle}>{pageIndex === 0 ? '前回から' : moveLabels.previous}</button>}
                {onStart && <button ref={startRef} type="button" onClick={() => { operatedRef.current = true; onStart() }} title="定例を始めます。メモと決まったことを、全員が読める記録に残します" style={filledButtonStyle}>定例を始める</button>}
                {pageIndex < lastIndex && (
                  <button ref={nextRef} type="button" onClick={() => goTo(pageIndex + 1)} title="次のページ（→）" style={onStart ? plainButtonStyle : filledButtonStyle}>
                    {pageIndex === groups.length - 1 ? 'まとめへ' : pageIndex < 0 ? moveLabels.first : moveLabels.next}
                  </button>
                )}
              </>
            )}
          <button type="button" onClick={close} title={live ? '定例モードを閉じます（Esc）。続きからまた開けます' : '定例モードを閉じます（Esc）'} style={plainButtonStyle}>閉じる</button>
        </div>
      </div>
      <nav aria-label="定例の順番" style={{ display: 'flex', alignItems: 'center', gap: 2, flexWrap: 'wrap', padding: '0 12px 8px', borderBottom: '1px solid var(--slate-800)', background: 'var(--slate-900)' }}>
        {step(-1, '前回から')}
        {groups.map((item, index) => step(index, item.label, item.color, item.key))}
        {endPage && step(groups.length, 'まとめ')}
        {history && <button type="button" aria-pressed={showHistory} onClick={() => openHistory(!showHistory)} style={{ ...segmentButtonStyle(showHistory), marginLeft: 'auto' }}>過去の定例</button>}
      </nav>
      {!showHistory && notice}
      <div style={{ flex: 1, minHeight: 0, position: 'relative', display: 'flex' }}>
        {/* 過去の定例を読んでいるあいだも、見ていたページは残しておく（戻ったときに、同じ位置と書きかけの返信から続けられるように） */}
        <div style={{ flex: 1, minWidth: 0, display: 'flex', visibility: showHistory ? 'hidden' : undefined }}>
          <div key={pageKey} ref={scrollRef} data-meeting-scroll="" role="region" aria-label={`${title}の内容`} tabIndex={-1} style={{ outline: 'none', flex: 1, minWidth: 0, overflowY: 'auto', padding: '18px 20px 40px' }}>
            <div style={{ maxWidth: group ? 1100 : 1600, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 10 }}>
              {group ? renderBody(group.key) : pageIndex < 0 ? startPage : endPage}
            </div>
          </div>
          {aside && (
            <aside aria-label={group ? `${group.label}のメモ` : 'メモ'} style={{ width: 'min(22.5rem, 34%)', flexShrink: 0, borderLeft: '1px solid var(--slate-800)', background: 'var(--slate-900)', padding: 16, display: 'flex', flexDirection: 'column', gap: 20, overflowY: 'auto' }}>
              {aside}
            </aside>
          )}
        </div>
        {showHistory && <div style={{ position: 'absolute', inset: 0, display: 'flex' }}>{history.content}</div>}
      </div>
    </div>
  )
}

/** 今の人に使った時間。持ち時間の残り30秒から黄色、過ぎたら赤 */
function PersonTimer({ progress }: { progress: MeetingProgress }): React.JSX.Element {
  const [, tick] = useReducer((count: number) => count + 1, 0)
  useEffect(() => {
    const timer = window.setInterval(tick, 1000)
    return () => window.clearInterval(timer)
  }, [])
  const seconds = spentSecondsOf(progress)[progress.memberId ?? ''] ?? 0
  const left = progress.targetMinutes * 60 - seconds
  return (
    <span role="timer" aria-label={`この人の時間 ${formatDuration(seconds)}`} style={{ fontSize: 'var(--font-heading)', fontWeight: 700, fontVariantNumeric: 'tabular-nums', color: left < 0 ? 'var(--red-400)' : left < 30 ? 'var(--amber-400)' : 'var(--slate-200)' }}>
      {formatDuration(seconds)}
    </span>
  )
}
