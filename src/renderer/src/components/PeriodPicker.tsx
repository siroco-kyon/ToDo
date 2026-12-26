import React from 'react'
import { formatShortDate } from '../lib/dueDate'
import { moveBetweenRows } from './AssigneeFilterPicker'
import { HeaderPopover } from './HeaderPopover'

export interface PeriodRange {
  from: string
  to: string
}

interface Props {
  /** 「報告期間」など。日付の欄の読み上げの名前にも使う */
  name: string
  presets: ReadonlyArray<{ value: string; label: string; title?: string }>
  /** 選んでいる期間。日付を指定しているときは null */
  selected: string | null
  range: PeriodRange
  onSelect: (value: string) => void
  onRangeChange: (range: PeriodRange) => void
}

/** 画面に出す期間を選ぶボタン（報告・進捗で共通）。よく使う期間を押すか、開始日と終了日を入れる */
export function PeriodPicker({ name, presets, selected, range, onSelect, onRangeChange }: Props): React.JSX.Element {
  const dates = range.from === range.to ? formatShortDate(range.from) : `${formatShortDate(range.from)}〜${formatShortDate(range.to)}`
  const preset = presets.find((item) => item.value === selected)
  return (
    <HeaderPopover name={`${name}: ${preset ? `${preset.label} ` : ''}${dates}`} label={preset ? <><b>{preset.label}</b> {dates}</> : <b>{dates}</b>} title="表示する期間を選びます">
      {(close) => (
        <>
          <div
            role="group"
            aria-label={name}
            onKeyDown={moveBetweenRows}
            onClick={(event) => { if ((event.target as Element).closest('[data-pick]')) close() }}
          >
            {presets.map((item) => (
              <div key={item.value} className="hakobi-pick-row">
                <button type="button" data-pick="" data-first-focus={item.value === selected ? '' : undefined} aria-pressed={item.value === selected} title={item.title} onClick={() => onSelect(item.value)}>{item.label}</button>
              </div>
            ))}
          </div>
          <div className="hakobi-filter-fields">
            <section>
              <h2>日付を指定</h2>
              <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <input
                  type="date"
                  className="hakobi-head-input"
                  aria-label={`${name}の開始日`}
                  value={range.from}
                  // 開始日を終了日より後にしたら、終了日も動かす（逆のときも同じ）
                  onChange={(event) => { const from = event.target.value; if (from) onRangeChange({ from, to: from > range.to ? from : range.to }) }}
                />
                〜
                <input
                  type="date"
                  className="hakobi-head-input"
                  aria-label={`${name}の終了日`}
                  value={range.to}
                  onChange={(event) => { const to = event.target.value; if (to) onRangeChange({ from: to < range.from ? to : range.from, to }) }}
                />
              </span>
            </section>
          </div>
        </>
      )}
    </HeaderPopover>
  )
}
