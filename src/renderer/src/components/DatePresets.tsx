import React from 'react'
import { keepTyping } from '../hooks/useComposerFocus'
import { duePresets } from '../lib/todoList'
import { DateInput } from './DateInput'

// 「今日・明日・今週中」をボタン一つで入れられる日付の入力（ToDoリストの項目とサブタスクで共通）。
// マウスで押してもフォーカスは名前の欄に残る。続けて Enter を押すと、近道が外れずに追加できる

/** 期限の入力。今日・明日・今週中（来週中）はボタン一つで */
export function DuePicker({ value, start, onChange, label }: { value: string; start: string | null; onChange: (value: string) => void; label: string }): React.JSX.Element {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
      期限
      {duePresets().map((preset) => (
        <button
          key={preset.label}
          type="button"
          onMouseDown={keepTyping}
          onClick={() => onChange(value === preset.value ? '' : preset.value)}
          aria-pressed={value === preset.value}
          title={`${preset.value}（もう一度押すと期限なし）`}
          style={presetStyle(value === preset.value)}
        >
          {preset.label}
        </button>
      ))}
      <DateInput draft dueFrom={start} value={value} onDateChange={onChange} aria-label={label} style={dateInputStyle} />
    </span>
  )
}

/** 開始日の入力。入れると、その日から「予定」の「今日のToDo」に出る */
export function StartPicker({ value, onChange, label }: { value: string; onChange: (value: string) => void; label: string }): React.JSX.Element {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }} title="この日から「予定」の「今日のToDo」に出ます">
      開始日
      {duePresets().slice(0, 2).map((preset) => (
        <button
          key={preset.label}
          type="button"
          onMouseDown={keepTyping}
          onClick={() => onChange(value === preset.value ? '' : preset.value)}
          aria-pressed={value === preset.value}
          title={`${preset.value}（もう一度押すと開始日なし）`}
          style={presetStyle(value === preset.value)}
        >
          {preset.label}
        </button>
      ))}
      <DateInput draft value={value} onDateChange={onChange} aria-label={label} style={dateInputStyle} />
    </span>
  )
}

const dateInputStyle: React.CSSProperties = {
  padding: '3px 6px',
  background: 'var(--slate-900)',
  border: '1px solid var(--slate-700)',
  borderRadius: 6,
  color: 'var(--slate-200)',
  fontSize: 'var(--font-control)',
  outline: 'none',
  boxSizing: 'border-box'
}

function presetStyle(active: boolean): React.CSSProperties {
  return {
    padding: '2px 8px',
    borderRadius: 999,
    border: `1px solid ${active ? 'var(--indigo-500)' : 'var(--slate-700)'}`,
    background: active ? 'var(--indigo-900)' : 'transparent',
    color: active ? 'var(--indigo-100)' : 'var(--slate-400)',
    cursor: 'pointer',
    fontSize: 'var(--font-caption)',
    fontWeight: 700
  }
}
