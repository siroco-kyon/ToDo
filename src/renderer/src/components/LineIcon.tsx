import React from 'react'

/**
 * 線で描く小さいアイコン（16×16・太さ1.5）。色は親の文字の色になる。
 * アイコンだけのボタンにするときは、ボタンに title と aria-label を付ける
 */
const PATHS = {
  person: 'M11 5a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM2.5 14a5.5 4 0 0 1 11 0',
  heart: 'M8 13.5 2.8 8.2C-.6 4.6 4.1.2 8 4.2c3.9-4 8.6.4 5.2 4Z',
  at: 'M10.2 8a2.2 2.2 0 1 1-4.4 0 2.2 2.2 0 1 1 4.4 0ZM10.2 5.8V9c0 2.9 3.8 1.5 3.8-1A6 6 0 1 0 10 13.7',
  repeat: 'M2 7V6a2 2 0 0 1 2-2h9m-2.5-2.5L13 4l-2.5 2.5M14 9v1a2 2 0 0 1-2 2H3m2.5 2.5L3 12l2.5-2.5',
  lock: 'M4 7h8a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1ZM5 7V5a3 3 0 0 1 6 0v2M8 10v1',
  bell: 'M3.8 6.4a4.2 4.2 0 1 1 8.4 0V9l1.5 2.5H2.3L3.8 9ZM6.6 13.5a1.7 1.7 0 0 0 2.8 0',
  bellOff: 'M2 2l12 12M6 2.7a4.2 4.2 0 0 1 6.2 3.7V9l1.5 2.5M4 5.1l-.2 1.3V9l-1.5 2.5h9.2M6.6 13.5a1.7 1.7 0 0 0 2.8 0',
  search: 'M11 6.8a4.4 4.4 0 1 1-8.8 0 4.4 4.4 0 0 1 8.8 0Zm-1.1 3.1 3.8 3.8',
  copy: 'M6 5.5h6.5a1 1 0 0 1 1 1V13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6.5a1 1 0 0 1 1-1ZM10.5 3V2H3a1 1 0 0 0-1 1v7.5h1',
  plus: 'M8 3v10M3 8h10',
  undo: 'M6.2 3.2 2.8 6.6l3.4 3.4M3.2 6.6h6.9a3.2 3.2 0 0 1 0 6.4H7.4',
  newWindow: 'M9.5 2.5h4v4M13.3 2.7 8 8M6.8 3.5H3.7a1.2 1.2 0 0 0-1.2 1.2v7.6a1.2 1.2 0 0 0 1.2 1.2h7.6a1.2 1.2 0 0 0 1.2-1.2V9.2',
  comment: 'M3.7 3h8.6a1.2 1.2 0 0 1 1.2 1.2v5.4a1.2 1.2 0 0 1-1.2 1.2H8.2L5 13.4v-2.6H3.7a1.2 1.2 0 0 1-1.2-1.2V4.2A1.2 1.2 0 0 1 3.7 3Z',
  pause: 'M5.7 4v8M10.3 4v8',
  play: 'M5.4 3.6v8.8L12.4 8Z',
  stop: 'M4.8 4.8h6.4v6.4H4.8Z',
  clock: 'M8 2.4a5.6 5.6 0 1 1 0 11.2A5.6 5.6 0 0 1 8 2.4ZM8 5v3.2l2.1 1.3',
  up: 'M3.5 10 8 5.5l4.5 4.5',
  down: 'M3.5 6 8 10.5 12.5 6',
  arrowRight: 'M3 8h10M9 4l4 4-4 4',
  expand: 'M9.5 2.8h3.7v3.7M13 3 9.3 6.7M6.5 13.2H2.8V9.5M3 13l3.7-3.7',
  shrink: 'M13 3 9.3 6.7M9.3 3.2v3.5h3.5M3 13l3.7-3.7M3.2 9.3h3.5v3.5',
  pin: 'M5.7 2.6h4.6M6.5 2.6v4L4.4 9.2h7.2L9.5 6.6v-4M8 9.2v4.4',
  close: 'M4 4l8 8M12 4l-8 8',
  check: 'M3 8.4 6.4 11.8 13 4.8',
  filter: 'M2.5 4h11M4.7 8h6.6M6.8 12h2.4',
  more: 'M3.1 8a.5.5 0 1 0 1 0a.5.5 0 1 0-1 0M7.5 8a.5.5 0 1 0 1 0a.5.5 0 1 0-1 0M11.9 8a.5.5 0 1 0 1 0a.5.5 0 1 0-1 0'
} as const

export type LineIconName = keyof typeof PATHS

export function LineIcon({ name, size = '1rem', inline = false }: { name: LineIconName; size?: string; inline?: boolean }): React.JSX.Element {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" style={{ width: size, height: size, flexShrink: 0, display: inline ? 'inline-block' : 'block', verticalAlign: 'middle' }}>
      <path d={PATHS[name]} />
    </svg>
  )
}
