import React from 'react'
import type { Todo } from '../types'
import {
  RULE_INTERVALS, RULE_WEEKDAYS, RULE_WEEKS, activeRecurrenceRule, formatRecurrenceRule, parseRecurrenceRule, ruleRecurrence,
  type RecurrenceRule
} from '../../../../server/src/shared/recurrence-rule'
import { basisBeforeEdit } from '../../../../server/src/shared/todo-recurrence'
import { useRecurrenceOffDays } from '../hooks/useOffDays'
import { toDateKey } from '../lib/dueDate'
import {
  TODO_RECURRENCE_OPTIONS, defaultRecurrenceRule, formatRecurrenceDates, needsHolidays, suggestedRuleDue, upcomingRecurrenceDates
} from '../lib/recurrence'

export type RecurrenceValue = Pick<Todo, 'recurrence'> & { recurrence_rule: string | null }

interface Props {
  id?: string
  /** 今の繰り返しと日付。土日・祝日の扱いと、次回分の計算の基準（recurrence_basis）も渡すと予告に使う */
  todo: { [K in 'recurrence' | 'recurrence_rule' | 'recurrence_basis' | 'start_date' | 'due_date' | 'recurrence_skip_weekends' | 'recurrence_skip_holidays']?: Todo[K] }
  /** 保存してある今の内容（直している途中の日付でも、保存したあとと同じ予告にする） */
  saved?: Todo
  onChange: (value: RecurrenceValue) => void
  /** 期限が決まりに当たらないときの「期限を 1/13（水）にする」 */
  onDueChange: (dateKey: string) => void
  selectStyle: React.CSSProperties
}

const RULE_OPTIONS: Array<{ kind: RecurrenceRule['kind']; label: string; after: Todo['recurrence'] }> = [
  { kind: 'weeks', label: 'N週ごと（曜日を選ぶ）', after: 'weekly' },
  { kind: 'nth', label: '毎月 第○曜日', after: 'monthly' },
  { kind: 'last-workday', label: '毎月 最終営業日', after: 'monthly' }
]

/** タスクの繰り返しを選ぶ欄と、この先3回分の予告（追加・詳細の日程・編集で共通） */
export function RecurrencePicker({ id, todo, saved, onChange, onDueChange, selectStyle }: Props): React.JSX.Element {
  const source = {
    recurrence: todo.recurrence ?? null,
    recurrence_rule: todo.recurrence_rule ?? null,
    recurrence_basis: todo.recurrence_basis,
    start_date: todo.start_date || null,
    due_date: todo.due_date || null,
    recurrence_skip_weekends: todo.recurrence_skip_weekends ?? 0,
    recurrence_skip_holidays: todo.recurrence_skip_holidays ?? 0
  }
  const rule = activeRecurrenceRule(source)
  const waitsHolidays = needsHolidays(source)
  const holidays = useRecurrenceOffDays(waitsHolidays)

  const applyRule = (next: RecurrenceRule): void => onChange({ recurrence: ruleRecurrence(next), recurrence_rule: formatRecurrenceRule(next) })
  const choose = (value: string): void => {
    const option = RULE_OPTIONS.find((item) => item.kind === value)
    if (option) applyRule(defaultRecurrenceRule(option.kind, source.due_date ?? source.start_date ?? toDateKey(new Date())))
    else onChange({ recurrence: (value || null) as Todo['recurrence'], recurrence_rule: null })
  }

  const compact = selectStyle.width === 'auto'
  const detailStyle: React.CSSProperties = { ...selectStyle, width: 'auto', flex: compact ? undefined : '1 1 0', minWidth: 0 }
  const pickDetail = (label: string, value: string, options: Array<{ value: string; label: string }>): React.JSX.Element => (
    <select aria-label={label} value={value} onChange={(event) => { const next = parseRecurrenceRule(event.target.value); if (next) applyRule(next) }} style={detailStyle}>
      {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
  )
  const weekdays = (base: Extract<RecurrenceRule, { weekday: number }>): React.JSX.Element => pickDetail('繰り返す曜日', formatRecurrenceRule(base),
    // 月曜から並べる
    [1, 2, 3, 4, 5, 6, 0].map((weekday) => ({ value: formatRecurrenceRule({ ...base, weekday }), label: `${RULE_WEEKDAYS[weekday]}曜` })))

  const ready = !waitsHolidays || holidays !== null
  if (saved && ready) source.recurrence_basis = basisBeforeEdit(saved, source, holidays ?? new Set<string>()) ?? source.recurrence_basis
  const upcoming = source.recurrence && ready ? upcomingRecurrenceDates(source, holidays) : []
  const suggestedDue = rule && ready ? suggestedRuleDue(rule, source, holidays ?? new Set<string>()) : null

  return (
    <>
      <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <select id={id} aria-label="繰り返し" title="完了にすると次回分を自動で作ります" value={rule?.kind ?? source.recurrence ?? ''} onChange={(event) => choose(event.target.value)} style={selectStyle}>
          <option value="">なし</option>
          {TODO_RECURRENCE_OPTIONS.flatMap((option) => [
            <option key={option.value} value={option.value}>{option.label}</option>,
            ...RULE_OPTIONS.filter((item) => item.after === option.value).map((item) => <option key={item.kind} value={item.kind}>{item.label}</option>)
          ])}
        </select>
        {rule && rule.kind !== 'last-workday' && <span style={{ display: 'flex', gap: 6, flex: compact ? undefined : '1 0 100%' }}>
          {rule.kind === 'weeks' && pickDetail('何週ごと', formatRecurrenceRule(rule),
            RULE_INTERVALS.map((every) => ({ value: formatRecurrenceRule({ ...rule, every }), label: `${every}週ごと` })))}
          {rule.kind === 'nth' && pickDetail('第何週', formatRecurrenceRule(rule),
            RULE_WEEKS.map((week) => ({ value: formatRecurrenceRule({ ...rule, week }), label: week === 'last' ? '最終' : `第${week}` })))}
          {weekdays(rule)}
        </span>}
      </span>
      {source.recurrence && (
        <span data-recurrence-preview style={{ display: 'flex', alignItems: 'center', gap: '4px 8px', flexWrap: 'wrap', width: '100%', marginTop: 4, minHeight: '1.5em', fontSize: 'var(--font-caption)', color: 'var(--slate-400)', lineHeight: 1.5 }}>
          {upcoming.length > 0
            ? <span>{source.due_date ? '次は' : '次の開始日は'} {formatRecurrenceDates(upcoming)}</span>
            : ready && <span>日付がないので、次回分も日付なしで作ります</span>}
          {suggestedDue && (
            <button type="button" onClick={() => onDueChange(suggestedDue)}
              style={{ background: 'none', border: 'none', padding: 0, color: 'var(--blue-300)', cursor: 'pointer', fontSize: 'inherit', fontWeight: 700 }}>
              {`期限を ${formatRecurrenceDates([suggestedDue])}にする`}
            </button>
          )}
        </span>
      )}
    </>
  )
}
