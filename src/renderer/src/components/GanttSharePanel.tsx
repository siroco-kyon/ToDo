import React, { useMemo, useState } from 'react'
import { japanDateTime } from '../../../shared/japanTime'
import { NO_ASSIGNEE, requestedBy, toggleAssignee } from '../lib/assigneeFilter'
import { downloadText } from '../lib/csv'
import { buildGanttShare, countGanttShare, type GanttShareOptions, type GanttShareSource } from '../lib/ganttShare'
import { buildGanttShareHtml, readLightTokens, type ShareView } from '../lib/ganttShareHtml'
import { GANTT_STATE_LABELS, GANTT_STATES, toggleGanttState } from '../lib/ganttStates'
import themeCss from '../styles/theme.css?raw'
import { PeriodInputs, type PeriodRange } from './DateInput'
import { FlowPanel } from './FlowPanel'

interface Props {
  source: GanttShareSource
  initial: GanttShareOptions
  /** 担当・カテゴリ・状態・期間のほかに、ガントで効いている条件の名前 */
  extraLabels: string[]
  /** 期間を選び始めるときの、ガントに今出している期間 */
  chartPeriod: PeriodRange
  view: Omit<ShareView, 'exportedAt'>
  currentUserId: string | null
  close: () => void
  onSaved: (message: string) => void
}

/** ガントを、HAKOBI を使っていない人にも渡せる閲覧専用の HTML にする。条件と件数を確かめてから保存する */
export function GanttSharePanel({ source, initial, extraLabels, chartPeriod, view, currentUserId, close, onSaved }: Props): React.JSX.Element {
  const [options, setOptions] = useState(initial)
  const [error, setError] = useState('')
  const change = (next: Partial<GanttShareOptions>): void => {
    setError('')
    setOptions((previous) => ({ ...previous, ...next }))
  }
  const count = useMemo(() => countGanttShare(source, options), [source, options])
  const { users, categories } = source
  const people = [
    ...users.filter((user) => user.id === currentUserId),
    ...users.filter((user) => user.id !== currentUserId && user.is_active),
    ...users.filter((user) => user.id !== currentUserId && !user.is_active)
  ]
  const chip = (key: string, label: string, pressed: boolean, onClick: () => void): React.JSX.Element => (
    <button key={key} type="button" aria-pressed={pressed} onClick={onClick}>{label}</button>
  )
  const toggleCategory = (id: string): void => change({
    categoryIds: options.categoryIds.includes(id) ? options.categoryIds.filter((value) => value !== id) : [...options.categoryIds, id]
  })

  const save = (): void => {
    try {
      const exportedAt = japanDateTime(Date.now())
      const html = buildGanttShareHtml(buildGanttShare(source, options), { ...view, exportedAt }, readLightTokens(themeCss))
      const filename = `HAKOBI_gantt_${exportedAt.replace(/[-:]/g, '').replace(' ', '_')}.html`
      downloadText(filename, html, 'text/html')
      onSaved(`ガントを書き出しました（タスク${count.tasks}件）`)
      close()
    } catch (reason) {
      console.error('[gantt] 共有用のファイルを作れませんでした', reason)
      setError('書き出せませんでした。条件を変えて、もう一度お試しください')
    }
  }

  const hidden = [
    ...(count.hiddenPersonal > 0 ? [`「自分だけ」のタスク${count.hiddenPersonal}件`] : []),
    ...(count.hiddenUndated > 0 ? [`日付のないタスク${count.hiddenUndated}件`] : [])
  ]
  return (
    <FlowPanel title="共有用に書き出す" close={close} wide>
      <div className="hakobi-share">
        <p>ガントを閲覧専用のファイル（HTML）にします。HAKOBIを使っていない人も、ブラウザで開けます。</p>
        {users.length > 0 && (
          <section role="group" aria-label="担当">
            <h2>担当</h2>
            <div className="hakobi-filter-chips">
              {chip('all', '全員', options.assignee === null, () => change({ assignee: null }))}
              {[
                ...people.map((user) => ({ id: user.id, label: user.id === currentUserId ? `自分（${user.display_name}）` : `${user.display_name}${user.is_active ? '' : '（無効）'}` })),
                { id: NO_ASSIGNEE, label: '未割り当て' },
                ...(currentUserId ? [{ id: requestedBy(currentUserId), label: '自分が頼んだ' }] : [])
              ].map(({ id, label }) => chip(id || 'none', label, options.assignee?.includes(id) ?? false, () => change({ assignee: toggleAssignee(options.assignee, id) })))}
            </div>
          </section>
        )}
        {categories.length > 0 && (
          <section role="group" aria-label="カテゴリ">
            <h2>カテゴリ</h2>
            <div className="hakobi-filter-chips">
              {chip('all', 'すべて', options.categoryIds.length === 0, () => change({ categoryIds: [] }))}
              {categories.map((category) => chip(category.id, category.name, options.categoryIds.includes(category.id), () => toggleCategory(category.id)))}
              {chip('none', 'カテゴリなし', options.categoryIds.includes(''), () => toggleCategory(''))}
            </div>
          </section>
        )}
        <section role="group" aria-label="状態">
          <h2>状態</h2>
          <div className="hakobi-filter-chips">
            {GANTT_STATES.map((state) => chip(state, GANTT_STATE_LABELS[state], options.states.includes(state), () => change({ states: toggleGanttState(options.states, state) })))}
          </div>
        </section>
        <section role="group" aria-label="期間">
          <h2>期間</h2>
          <div className="hakobi-filter-chips">
            {chip('all', 'すべて', options.period === null, () => change({ period: null }))}
            {chip('range', '期間を選ぶ', options.period !== null, () => change({ period: options.period ?? chartPeriod }))}
            {options.period && <PeriodInputs name="書き出す期間" range={options.period} onChange={(period) => change({ period })} />}
          </div>
        </section>
        <section role="group" aria-label="載せるもの">
          <h2>載せるもの</h2>
          <label><input type="checkbox" checked={options.showSubtasks} onChange={(event) => change({ showSubtasks: event.target.checked })} />日付のあるサブタスクも載せる</label>
          {source.todos.some((todo) => todo.list_mode) && (
            <label><input type="checkbox" checked={options.showTodoLists} onChange={(event) => change({ showTodoLists: event.target.checked })} />ToDoリストも載せる</label>
          )}
          {extraLabels.length > 0 && (
            <label><input type="checkbox" checked={options.useExtra} onChange={(event) => change({ useExtra: event.target.checked })} />ガントのほかの条件でも絞り込む（{extraLabels.join('、')}）</label>
          )}
          <small>タスク名{users.length > 0 && '・担当'}・日程・進捗・遅れの日数が載ります。メモ・進捗ログ・相談・作業時間は入りません。</small>
        </section>
        {error && <p role="alert">{error}</p>}
        <footer>
          <p role="status">
            <strong>{count.tasks > 0 ? `タスク${count.tasks}件${options.showSubtasks ? `・サブタスク${count.subTasks}件` : ''}を書き出します` : '書き出せるタスクがありません。条件を変えてください'}</strong>
            {hidden.length > 0 && <small>{hidden.join('と')}は載りません。</small>}
          </p>
          <button type="button" className="primary" data-first-focus="" disabled={count.tasks === 0} onClick={save}>保存する</button>
        </footer>
      </div>
    </FlowPanel>
  )
}
