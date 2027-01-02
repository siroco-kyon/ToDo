import './work-log-months.css'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { WorkLogMonths } from '../../../../server/src/shared/worklog-months'
import type { Todo } from '../types'
import { elapsedSecondsSince, useElapsedSeconds } from '../hooks/useElapsedSeconds'
import { downloadCsv } from '../lib/csv'
import { toDateKey } from '../lib/dueDate'
import { workDuration } from '../lib/workLog'
import { buildMonthTable, monthCsvName, monthName, monthPage, monthTableCsv, type MonthTable } from '../lib/workLogMonths'
import type { ShowLogToast } from './WorkLogEditor'

export interface WorkLogMonthlyState {
  /** 選んでいる期間 */
  months: string[]
  /** 出ている表。別の期間を読み込んでいるあいだは、前の期間のまま */
  table: MonthTable | null
  since: string | null
  error: string | null
  /** 選んだ期間がまだ出ていない */
  waiting: boolean
  hasEarlier: boolean
  hasLater: boolean
  goEarlier: () => void
  goLater: () => void
  reload: () => void
}

/** 「月別」の読み込み。active でないあいだは何も読まない */
export function useWorkLogMonths(active: boolean, today: string, hiddenTodoIds: ReadonlySet<string>, running: { todo: Todo; since: string } | null): WorkLogMonthlyState {
  const [page, setPage] = useState(0)
  const [result, setResult] = useState<{ months: string[]; data: WorkLogMonths } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const requestRef = useRef(0)
  const thisMonth = today.slice(0, 7)
  const months = useMemo(() => monthPage(thisMonth, page), [thisMonth, page])

  const load = useCallback(async () => {
    const request = ++requestRef.current
    setError(null)
    try {
      const data = await window.api.worklogGetMonthly(months[0], months[months.length - 1])
      if (request === requestRef.current) setResult({ months, data })
    } catch (failure) {
      if (request === requestRef.current) setError(failure instanceof Error ? failure.message : '作業時間を読み込めませんでした')
    }
  }, [months])

  useEffect(() => {
    // 離れているあいだの変更は聞いていないので、戻ったときに古い数字（とCSV）を出さない
    if (!active) { setPage(0); setResult(null); return }
    void load()
    const stop = window.api.onDataChanged((scope) => { if (scope === 'todo' || scope === 'category') void load() })
    return () => { stop(); requestRef.current++ }
  }, [active, load])

  const todo = running?.todo
  const since = running?.since ?? null
  const table = useMemo(() => active && result ? buildMonthTable(result.data.rows, result.months, hiddenTodoIds, todo && since ? {
    todo_id: todo.id, title: todo.title, category_id: todo.category_id ?? null, category_name: todo.category_name ?? null,
    category_color: todo.category_color ?? null, month: toDateKey(new Date(since)).slice(0, 7), elapsed: elapsedSecondsSince(since)
  } : null) : null, [active, result, hiddenTodoIds, todo, since])
  const waiting = result?.months[0] !== months[0]

  return {
    months, table, since, error, waiting, reload: () => void load(),
    hasEarlier: !error && Boolean(result?.data.earlier.some((id) => !hiddenTodoIds.has(id))), hasLater: page > 0,
    goEarlier: () => { if (!waiting) setPage(page + 1) }, goLater: () => setPage(Math.max(0, page - 1))
  }
}

/** 上の段に出す、期間の移動 */
export function WorkLogMonthNav({ state, multiUser }: { state: WorkLogMonthlyState; multiUser: boolean }): React.JSX.Element {
  const { months } = state
  return (
    <>
      <span role="group" aria-label="集計する月" className="hakobi-months-nav">
        <button type="button" className="hakobi-head-button" data-icon="" onClick={state.goEarlier} disabled={!state.hasEarlier} aria-label="前の6か月"
          title={state.hasEarlier ? '前の6か月を見ます' : 'これより前の記録はありません'}>‹</button>
        <span className="hakobi-head-text" aria-live="polite"><b>{monthName(months[0])}〜{monthName(months[months.length - 1])}</b></span>
        <button type="button" className="hakobi-head-button" data-icon="" onClick={state.goLater} disabled={!state.hasLater} aria-label="次の6か月"
          title={state.hasLater ? '次の6か月を見ます' : '今月までを表示しています'}>›</button>
      </span>
      {multiUser && <span className="hakobi-head-text">自分の記録だけ</span>}
    </>
  )
}

export function WorkLogMonthCsv({ state, showToast }: { state: WorkLogMonthlyState; showToast: ShowLogToast }): React.JSX.Element {
  const { table, since } = state
  const ready = table && !state.waiting && !state.error && table.taskCount > 0
  return (
    <button type="button" className="hakobi-head-button" disabled={!ready} title="表示中の6か月を、タスクごと・月ごとの分数にしてCSVで保存します（Excelで開けます）"
      onClick={() => {
        if (!ready) return
        try {
          downloadCsv(monthCsvName(table.months), monthTableCsv(table, table.running ? elapsedSecondsSince(since) : 0))
          showToast(`CSVを書き出しました${table.running ? '（計測中のタスクは、今までの時間を入れています）' : ''}`)
        } catch (failure) {
          showToast(failure instanceof Error ? failure.message : 'CSVの書き出しに失敗しました', 'error')
        }
      }}>CSV</button>
  )
}

/** 計測中の分を足した時間。毎秒描き直すのはこの部品だけ */
function LiveTime({ seconds, since }: { seconds: number; since: string }): React.JSX.Element {
  return <>{workDuration(seconds + useElapsedSeconds(since))}</>
}

export function WorkLogMonthBody({ state, thisMonth, onSelectTodo }: { state: WorkLogMonthlyState; thisMonth: string; onSelectTodo: (id: string) => void }): React.JSX.Element {
  const { table, error, waiting } = state
  return (
    <div className="hakobi-months-body">
      {error && (
        <div role="alert" className="hakobi-months-error">
          <p>作業時間を読み込めませんでした。{error}</p>
          <button type="button" className="hakobi-head-button" onClick={state.reload}>再試行</button>
        </div>
      )}
      {!error && !table && <p className="hakobi-months-empty">読み込み中…</p>}
      {!error && !waiting && table?.taskCount === 0 && (
        <p className="hakobi-months-empty">
          この6か月の作業ログはありません
          <small>{state.hasEarlier ? '上の「‹」で、前の6か月を確認できます。' : 'タスクの詳細で「計測開始」を押し、作業後に「停止」すると記録されます。'}</small>
        </p>
      )}
      {/* 読み込めなかったときは、違う期間の表を残さない */}
      {table && table.taskCount > 0 && !(error && waiting) && <MonthTableView table={table} waiting={waiting} since={state.since} thisMonth={thisMonth} onSelectTodo={onSelectTodo} />}
    </div>
  )
}

function MonthTableView({ table, waiting, since, thisMonth, onSelectTodo }: { table: MonthTable; waiting: boolean; since: string | null; thisMonth: string; onSelectTodo: (id: string) => void }): React.JSX.Element {
  const [openIds, setOpenIds] = useState<ReadonlySet<string>>(new Set())
  const toggle = (id: string): void => setOpenIds((current) => {
    const next = new Set(current)
    if (!next.delete(id)) next.add(id)
    return next
  })
  const time = (seconds: number, live: boolean): React.ReactNode => live && since ? <LiveTime seconds={seconds} since={since} />
    : seconds > 0 ? workDuration(seconds) : <span className="hakobi-months-zero">–</span>
  const cells = (row: { seconds: number[]; total: number; running: boolean }): React.JSX.Element => (
    <>
      {row.seconds.map((seconds, index) => <td key={table.months[index]}>{time(seconds, row.running && index === table.runningColumn)}</td>)}
      <td className="hakobi-months-total">{time(row.total, row.running)}</td>
    </>
  )
  return (
    <table className="hakobi-months" aria-label="月別の作業時間" aria-busy={waiting}>
      <thead>
        <tr>
          <th scope="col">カテゴリ</th>
          {table.months.map((month, index) => (
            <th key={month} scope="col" aria-label={monthName(month)} title={month === thisMonth ? `${monthName(month)}（今月。今日までの記録です）` : monthName(month)}>
              <small>{index === 0 || month.endsWith('-01') ? `${Number(month.slice(0, 4))}年` : ''}</small>
              {Number(month.slice(5))}月{month === thisMonth && <span className="hakobi-months-now">途中</span>}
            </th>
          ))}
          <th scope="col">合計</th>
        </tr>
      </thead>
      {table.categories.map((category) => {
        const open = openIds.has(category.id)
        return (
          <tbody key={category.id}>
            <tr className="hakobi-months-category" onClick={(event) => { if (!(event.target as Element).closest('button')) toggle(category.id) }}>
              <th scope="row">
                <span>
                  <button type="button" className="hakobi-months-toggle" onClick={() => toggle(category.id)} aria-expanded={open}
                    aria-label={`「${category.name}」のタスク別の内訳`} title={open ? '内訳を閉じる' : 'タスク別の内訳を開く'}>{open ? '▼' : '▶'}</button>
                  <i style={{ background: category.color ?? 'var(--slate-600)' }} aria-hidden="true" />
                  <span className="hakobi-months-name" title={category.name}>{category.name}</span>
                  <small>{category.tasks.length}件</small>
                </span>
              </th>
              {cells(category)}
            </tr>
            {open && category.tasks.map((task) => (
              <tr key={task.todo_id} className="hakobi-months-task">
                <th scope="row">
                  <span>
                    <button type="button" className="hakobi-months-name" data-open-task={task.todo_id} onClick={() => onSelectTodo(task.todo_id)} title={`「${task.title}」の詳細を開く`}>{task.title}</button>
                    {task.running && <small className="hakobi-months-running">● 計測中</small>}
                  </span>
                </th>
                {cells(task)}
              </tr>
            ))}
          </tbody>
        )
      })}
      <tfoot>
        <tr><th scope="row">合計</th>{cells(table)}</tr>
      </tfoot>
    </table>
  )
}
