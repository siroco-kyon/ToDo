import React from 'react'
import {
  DEFAULT_REPORT_VIEW_SETTINGS,
  REPORT_SCOPE_OPTIONS,
  REPORT_STATUS_OPTIONS,
  REPORT_SUBTASK_OPTIONS,
  type ReportViewSettings
} from '../lib/reportViewSettings'
import type { Todo } from '../types'

// 報告タブの「表示設定」の中身（上の段のボタンから開く枠に出す）。並びと、報告に出すタスクのカテゴリ・状態・対象（期間との関係）、
// サブタスクの見せ方・小見出しの有無・個別に隠したタスクを扱う。並び以外の設定は、見ている人ごとに保存される。

export interface ReportCategoryOption {
  /** カテゴリID（未分類は ''） */
  key: string
  label: string
  color: string | null
  /** 表示中のタスク一覧（検索などの絞り込み後）のうち、アーカイブ以外のタスク数 */
  count: number
}

interface Props {
  orders: Array<{ value: string; label: string; title: string }>
  order: string
  onOrderChange: (value: string) => void
  settings: ReportViewSettings
  onChange: (update: (previous: ReportViewSettings) => ReportViewSettings) => void
  categoryOptions: ReportCategoryOption[]
  hiddenTodos: Todo[]
  onUnhideTodo: (todo: Todo) => void
  /** 小見出しのチェックボックスの文言。小見出しを作れない表示（気になる順・デスクトップ版など）では null */
  subGroupLabel: string | null
}

export function ReportSettingsPanel({ orders, order, onOrderChange, settings, onChange, categoryOptions, hiddenTodos, onUnhideTodo, subGroupLabel }: Props): React.JSX.Element {
  const hiddenCategories = new Set(settings.hiddenCategoryKeys)

  const toggleCategory = (key: string): void => {
    onChange((previous) => ({
      ...previous,
      hiddenCategoryKeys: previous.hiddenCategoryKeys.includes(key)
        ? previous.hiddenCategoryKeys.filter((item) => item !== key)
        : [...previous.hiddenCategoryKeys, key]
    }))
  }

  // 「これだけ」: 押したカテゴリ以外をすべて隠す（選択肢はカテゴリ一覧のすべてと未分類）
  const showOnlyCategory = (key: string): void => {
    onChange((previous) => ({
      ...previous,
      hiddenCategoryKeys: categoryOptions.map((option) => option.key).filter((item) => item !== key)
    }))
  }

  const resetAll = (): void => {
    // 個別に隠したタスクと畳んだ小見出しは「既定に戻す」で消さない（積み上げたものなので、戻すのは個別に）
    onChange((previous) => ({
      ...DEFAULT_REPORT_VIEW_SETTINGS,
      statuses: { ...DEFAULT_REPORT_VIEW_SETTINGS.statuses },
      hiddenTodoIds: previous.hiddenTodoIds,
      collapsedSubGroupKeys: previous.collapsedSubGroupKeys
    }))
  }

  return (
    <div className="hakobi-filter-fields">
      <section>
        <h2>並び</h2>
        <div role="group" aria-label="並び" className="hakobi-filter-chips">
          {orders.map((option) => (
            <button key={option.value} type="button" data-first-focus={option.value === order ? '' : undefined} aria-pressed={option.value === order} title={option.title} onClick={() => onOrderChange(option.value)}>{option.label}</button>
          ))}
        </div>
      </section>

      <section>
        <h2 title="外したカテゴリのタスクは出しません">カテゴリ</h2>
        <div className="hakobi-pick-columns">
          {categoryOptions.map((option) => (
            <div key={option.key || 'none'} className="hakobi-pick-row">
              <label className="hakobi-pick-label">
                <input type="checkbox" checked={!hiddenCategories.has(option.key)} onChange={() => toggleCategory(option.key)} />
                <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: 2, background: option.color ?? 'var(--slate-600)', flexShrink: 0 }} />
                <span className="hakobi-pick-name">{option.label}</span>
                <small>{option.count}</small>
              </label>
              {categoryOptions.length > 1 && (
                <button type="button" onClick={() => showOnlyCategory(option.key)} title={`「${option.label}」だけを出します`} style={linkStyle}>これだけ</button>
              )}
            </div>
          ))}
        </div>
        {settings.hiddenCategoryKeys.length > 0 && (
          <button type="button" onClick={() => onChange((previous) => ({ ...previous, hiddenCategoryKeys: [] }))} style={linkStyle}>すべてのカテゴリを出す</button>
        )}
      </section>

      <section>
        <h2>状態</h2>
        <div style={choicesStyle}>
          {REPORT_STATUS_OPTIONS.map((option) => (
            <label key={option.key} title={option.title}>
              <input
                type="checkbox"
                checked={settings.statuses[option.key]}
                onChange={(event) => onChange((previous) => ({ ...previous, statuses: { ...previous.statuses, [option.key]: event.target.checked } }))}
              /> {option.label}
            </label>
          ))}
        </div>
      </section>

      <section>
        <h2>対象</h2>
        <div role="radiogroup" aria-label="対象" style={choicesStyle}>
          {REPORT_SCOPE_OPTIONS.map((option) => (
            <label key={option.value} title={option.title}>
              <input type="radio" name="report-scope" checked={settings.scope === option.value} onChange={() => onChange((previous) => ({ ...previous, scope: option.value }))} /> {option.label}
            </label>
          ))}
        </div>
      </section>

      <section>
        <h2>サブタスク</h2>
        <div role="radiogroup" aria-label="サブタスクの見せ方" style={choicesStyle}>
          {REPORT_SUBTASK_OPTIONS.map((option) => (
            <label key={option.value}>
              <input type="radio" name="report-subtask-mode" checked={settings.subTaskMode === option.value} onChange={() => onChange((previous) => ({ ...previous, subTaskMode: option.value }))} /> {option.label}
            </label>
          ))}
        </div>
      </section>

      {subGroupLabel && (
        <section>
          <h2>小見出し</h2>
          <label title="折りたたんだ小見出しは、次に開いたときも折りたたんだままです">
            <input type="checkbox" checked={settings.splitSubGroups} onChange={(event) => onChange((previous) => ({ ...previous, splitSubGroups: event.target.checked }))} /> {subGroupLabel}
          </label>
        </section>
      )}

      {hiddenTodos.length > 0 && (
        <section>
          <h2 title="カードの「隠す」で出さないことにしたタスク">隠したタスク</h2>
          {hiddenTodos.map((todo) => (
            <div key={todo.id} className="hakobi-pick-row">
              <span className="hakobi-pick-label"><span className="hakobi-pick-name">{todo.title}</span></span>
              <button type="button" onClick={() => onUnhideTodo(todo)} aria-label={`${todo.title}を報告に戻す`} style={linkStyle}>戻す</button>
            </div>
          ))}
          {hiddenTodos.length > 1 && (
            <button type="button" onClick={() => onChange((previous) => ({ ...previous, hiddenTodoIds: [] }))} style={linkStyle}>すべて戻す</button>
          )}
        </section>
      )}

      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <small>この設定は自分の画面だけに効きます</small>
        <button type="button" onClick={resetAll} title="カテゴリ・状態・対象・サブタスク・小見出しを既定に戻します（個別に隠したタスクはそのまま）" style={{ ...linkStyle, marginLeft: 'auto' }}>既定に戻す</button>
      </div>
    </div>
  )
}

const choicesStyle: React.CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: '6px 14px' }

const linkStyle: React.CSSProperties = {
  flex: 'none',
  minHeight: 28,
  padding: '0 8px',
  border: 'none',
  background: 'transparent',
  color: 'var(--blue-300)',
  cursor: 'pointer',
  fontSize: 'var(--font-caption)',
  fontWeight: 700
}
