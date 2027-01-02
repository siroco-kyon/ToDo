// 共有用のガントを、ほかのファイルも通信も使わない1つの HTML にする。React 非依存。載せる項目は ganttShare.ts で決める
import type { TodoStatus } from '../types'
import { barTextWidth, formatUnitLabels, HEALTH_BAR_TONE, NO_DUE_BAR_TONE, OVERDUE_HATCH, STATUS_TONE, UNIT_WIDTH, type TodoBar, type ZoomMode } from './ganttBars'
import { addDays, addUnits, diffUnits, endOfUnit, parseDateKey, shiftDateByScale, startOfUnit, unitPosition, type TimeScale } from './ganttScale'
import type { OffDays } from './companyDays'
import { noticeDate } from './ganttNotice'
import type { GanttShare, ShareDelay, ShareSubTask, ShareTask } from './ganttShare'

export interface ShareView {
  scale: TimeScale
  zoom: ZoomMode
  offDays: OffDays
  /** 書き出した日時（例: 2027-01-01 13:05） */
  exportedAt: string
  /** 遅れとみなす日数と、土日祝を数えないか（読む人向けの説明に使う） */
  behindThresholdDays: number
  workingDaysOnly: boolean
}

/** 名前・カテゴリなどの文字が、タグや属性の終わりとして読まれないようにする */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)
}

const safeColor = (color: string | null): string => color && /^#[0-9a-f]{3,8}$/i.test(color) ? color : 'var(--slate-500)'

/** theme.css から、ライトの色の値を読む。共有する相手に見せるので、書き出す人のテーマに関係なくライトにする */
export function readLightTokens(css: string): Map<string, string> {
  const text = css.replace(/\r\n/g, '\n')
  const tokens = new Map<string, string>()
  for (const selector of [':root', ':root[data-theme="light"]']) {
    const start = text.indexOf(`\n${selector} {\n`)
    if (start < 0) continue
    const block = text.slice(start)
    for (const [, name, value] of block.slice(0, block.indexOf('\n}')).matchAll(/^\s*--([\w-]+):\s*([^;]+);/gm)) tokens.set(name, value)
  }
  return tokens
}

/** 使っている色だけを書く */
function rootStyle(html: string, tokens: ReadonlyMap<string, string>): string {
  const used = new Map<string, string>()
  const read = (text: string): void => {
    for (const [, name] of text.matchAll(/var\(--([\w-]+)/g)) {
      const value = tokens.get(name)
      if (value === undefined || used.has(name)) continue
      used.set(name, value)
      read(value)
    }
  }
  read(html)
  return `:root{${[...used].map(([name, value]) => `--${name}:${value}`).join(';')}}`
}

/** 見出しのマスの上限。遠い先の期限が1件あるだけで何千マスにもならないよう、超えるときは表示単位を粗くする */
const MAX_UNITS = 750
const SCALES: TimeScale[] = ['day', 'week', 'month', 'year']
const PADDING_DAYS = 5

interface Axis { start: string; end: string; scale: TimeScale; units: number; unitWidth: number }

export function shareAxis(share: GanttShare, scale: TimeScale, zoom: ZoomMode): Axis {
  const bars = share.sections.flatMap((section) => section.tasks.flatMap((task) => [task.bar, ...task.subTasks.map((subTask) => subTask.bar)])).filter((bar): bar is TodoBar => bar !== null)
  const { todayKey, period } = share
  // 期間を選んでいなければ、ガントの「自動」と同じ範囲（今日を含み、前後に余白。左は今日の1年前まで）
  const first = bars.reduce((found, bar) => bar.startDate < found ? bar.startDate : found, todayKey)
  const last = bars.reduce((found, bar) => bar.endDate > found ? bar.endDate : found, todayKey)
  const earliest = shiftDateByScale(todayKey, 'year', -1)
  const padded = addDays(first, -PADDING_DAYS)
  const from = period?.from ?? (padded < earliest ? earliest : padded)
  const to = period?.to ?? addDays(last, PADDING_DAYS)
  const fit = SCALES.slice(SCALES.indexOf(scale)).find((candidate) => diffUnits(to, from, candidate) < MAX_UNITS) ?? 'year'
  const start = startOfUnit(from, fit)
  return { start, end: endOfUnit(to, fit), scale: fit, units: diffUnits(to, from, fit) + 1, unitWidth: UNIT_WIDTH[fit][zoom] }
}

const pct = (value: number): string => `${Math.round(value * 1000) / 1000}%`
const longDate = (key: string): string => key.split('-').map(Number).join('/')
const periodText = (item: { start: string | null; due: string | null }): string =>
  `${item.start ? longDate(item.start) : '開始日なし'} 〜 ${item.due ? longDate(item.due) : '期限なし'}`

const STATE_COLORS: Record<TodoStatus, string> = {
  not_started: 'var(--text-subtle)', active: 'var(--indigo-300)', on_hold: 'var(--purple-300)', done: 'var(--emerald-400)', archived: 'var(--text-subtle)'
}

/** 行の先頭の印。components/TaskStateIcon.tsx と同じ形（丸＝タスクで塗りが進捗、‖＝保留中、✓＝完了、チェックリスト＝ToDoリスト） */
function stateIcon(status: TodoStatus, progress: number, list: boolean): string {
  const open = status === 'active' || status === 'not_started'
  const ring = list ? '<rect x="2.5" y="2.5" width="11" height="11" rx="2.5"/>' : '<circle cx="8" cy="8" r="5.6"/>'
  const disc = list ? '<rect x="2" y="2" width="12" height="12" rx="3" fill="currentColor" stroke="none"/>' : '<circle cx="8" cy="8" r="6.2" fill="currentColor" stroke="none"/>'
  const length = 2 * Math.PI * 1.9
  const inner = list && open ? '<path d="M2 4.5l1.5 1.5 2.7-3M2 11l1.5 1.5 2.7-3M9 4.5h5M9 11h5"/>'
    : status === 'done' ? `${disc}<path d="M5.2 8.2l1.9 1.9 3.7-4" style="stroke:var(--gray-900)" stroke-width="1.7"/>`
      : ring + (status === 'on_hold' ? '<path d="M6.5 5.8v4.4M9.5 5.8v4.4"/>'
        : status === 'archived' ? '<path d="M5.7 8h4.6"/>'
          : progress > 0 ? `<circle cx="8" cy="8" r="1.9" stroke-width="3.8" stroke-linecap="butt" stroke-dasharray="${(progress / 100) * length} ${length}" transform="rotate(-90 8 8)"/>`
            : status === 'active' ? '<circle cx="8" cy="8" r="1.5" fill="currentColor" stroke="none"/>' : '')
  const color = STATE_COLORS[list && status === 'not_started' ? 'active' : status] ?? STATE_COLORS.active
  return `<svg class="icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="color:${color}" aria-hidden="true">${inner}</svg>`
}

interface BarLook { fill: string; track: string; border: string; text: string; dashed?: boolean }

function taskLook(task: ShareTask): BarLook {
  const withoutDue = !task.due && task.start !== null && task.status !== 'done' && task.status !== 'archived'
  if (task.status === 'on_hold' || (!withoutDue && !task.health)) {
    const tone = STATUS_TONE[task.status] ?? STATUS_TONE.active
    return { fill: tone.background, track: `color-mix(in srgb, ${tone.border} var(--gantt-track-mix), transparent)`, border: tone.border, text: tone.text, dashed: withoutDue }
  }
  return withoutDue ? { ...NO_DUE_BAR_TONE, dashed: true } : HEALTH_BAR_TONE[task.health!]
}

const SUB_LOOK = {
  done: { fill: 'linear-gradient(90deg, var(--gantt-sub-done-from), var(--gantt-sub-done-to))', track: 'transparent', border: 'var(--green-300)', text: 'var(--green-50)' },
  overdue: { fill: 'var(--gantt-fill-red)', track: 'var(--c-3f1d1d)', border: 'var(--red-300)', text: 'var(--red-50)' },
  open: HEALTH_BAR_TONE.onTrack
} satisfies Record<string, BarLook>

export function buildGanttShareHtml(share: GanttShare, view: ShareView, tokens: ReadonlyMap<string, string>): string {
  const axis = shareAxis(share, view.scale, view.zoom)
  const { todayKey, people } = share
  const team = people !== null
  const at = (date: string): number => Math.min(axis.units, Math.max(0, unitPosition(date, axis.start, axis.scale))) / axis.units * 100
  const inAxis = (date: string): boolean => date >= axis.start && date <= axis.end
  const todayAt = inAxis(todayKey) ? (at(todayKey) + at(addDays(todayKey, 1))) / 2 : null
  const axisWidth = axis.units * axis.unitWidth

  /** バー・期限から今日までの斜線・文字。幅は画面に合わせて伸びるので、位置は割合で書く */
  const barHtml = (bar: TodoBar, look: BarLook, progress: number, text: string, tip: string, options: { className: string; overdue?: boolean; line?: string }): string => {
    if (bar.endDate < axis.start) return '<span class="away">← 期間より前</span>'
    if (bar.startDate > axis.end) return '<span class="away end">期間より後 →</span>'
    const left = at(bar.startDate)
    const right = at(addDays(bar.endDate, 1))
    const inset = axis.scale === 'day' ? 4 : 1
    const place = `left:min(calc(${pct(left)} + ${inset}px),calc(100% - 8px));width:max(calc(${pct(right - left)} - ${inset * 2}px),8px)`
    // いちばん狭く描いたときの長さに入る文字だけをバーの中に置く
    const inside = (right - left) / 100 * axisWidth - inset * 2 >= barTextWidth(text) + 16
    const tailed = options.overdue && todayKey > bar.endDate && right < 100
    const tailEnd = todayAt ?? (todayKey > axis.end ? 100 : right)
    const textFrom = tailed ? tailEnd : right
    const note = !text || inside ? '' : textFrom > 88
      ? `<span class="note" style="right:calc(${pct(100 - left)} + 6px)">${escapeHtml(text)}</span>`
      : `<span class="note" style="left:calc(${pct(textFrom)} + 8px)">${escapeHtml(text)}</span>`
    const body = options.line
      ? `<i style="background:${options.line}"></i>`
      : `<span class="fill"><i style="width:${progress}%;background:${look.fill}"></i></span>${text && inside ? `<b>${escapeHtml(text)}</b>` : ''}`
    return (tailed && tailEnd > right ? `<span class="tail" style="left:calc(${pct(right)} - ${inset}px);width:calc(${pct(tailEnd - right)} + ${inset}px)"></span>` : '')
      + `<span class="bar ${options.className}" title="${escapeHtml(tip)}" style="${place}${options.line ? '' : `;background:${look.track};border:1px ${look.dashed ? 'dashed' : 'solid'} ${look.border};color:${look.text}`}">${body}</span>${note}`
  }
  const delayCell = (delay: ShareDelay | null): string => `<span class="c delay${delay ? ` ${delay.kind}` : ''}">${delay ? escapeHtml(delay.text) : ''}</span>`
  const dateCell = (date: string | null): string => `<span class="c">${date ? noticeDate(date, todayKey) : '<span class="none">－</span>'}</span>`
  const personCell = (names: string[]): string => {
    const text = escapeHtml(names.join('、'))
    return team ? `<span class="c who" title="${text}">${text || '<span class="none">－</span>'}</span>` : ''
  }
  const progressCell = (progress: number | null): string => progress === null ? '<span class="c"><span class="none">－</span></span>'
    : `<span class="c prog">${progress}%<i><i style="width:${progress}%"></i></i></span>`

  const subRow = (subTask: ShareSubTask, last: boolean): string => {
    const look = subTask.done ? SUB_LOOK.done : subTask.delay ? SUB_LOOK.overdue : SUB_LOOK.open
    const progress = subTask.progress ?? 0
    const note = progress > 0 && progress < 100 ? `${progress}%` : ''
    const tip = `${subTask.title}\n${periodText(subTask)}\n進捗 ${progress}%${subTask.delay ? `・${subTask.delay.text}` : ''}`
    return `<div class="row sub"><div class="left"><span class="name"><span class="branch" aria-hidden="true">${last ? '└' : '├'}</span><span class="t${subTask.done ? ' done' : ''}" title="${escapeHtml(subTask.title)}">${escapeHtml(subTask.title)}</span></span>`
      + `${personCell(subTask.person ? [subTask.person] : [])}${dateCell(subTask.start)}${dateCell(subTask.due)}${progressCell(progress)}${delayCell(subTask.delay)}</div>`
      + `<div class="line">${subTask.bar ? barHtml(subTask.bar, look, progress, note, tip, { className: 'small' }) : ''}</div></div>`
  }
  const taskRow = (task: ShareTask, id: string): string => {
    const progress = task.progress ?? 0
    const finished = task.status === 'done' || task.status === 'archived'
    const label = STATUS_TONE[task.status]?.label ?? ''
    const text = task.list ? '' : [
      progress > 0 && !(finished && progress === 100) ? `${progress}%` : '',
      task.status === 'on_hold' ? '保留中' : task.delay?.text ?? '',
      !task.due && !finished ? '期限なし' : ''
    ].filter(Boolean).join(' ')
    const names = task.people.map((person) => people?.[person] ?? '')
    const tip = [task.title, `状態: ${task.list ? 'ToDoリスト' : label}`, ...(team ? [`担当: ${names.join('、') || '未割り当て'}`] : []), periodText(task), ...(task.progress === null ? [] : [`進捗 ${progress}%${task.delay ? `・${task.delay.text}` : ''}`])].join('\n')
    const toggle = task.subTasks.length > 0
      ? `<button type="button" class="toggle" aria-expanded="true" aria-controls="${id}" aria-label="「${escapeHtml(task.title)}」のサブタスク">▾</button>`
      : '<span class="toggle"></span>'
    const color = STATE_COLORS[task.status === 'not_started' ? 'active' : task.status] ?? STATE_COLORS.active
    return `<div class="task" data-p="${task.people.join(' ')}"${task.delay ? ` data-late="${task.delay.kind}"` : ''}${task.collapsed && task.subTasks.length > 0 ? ' data-closed' : ''}>`
      + `<div class="row"><div class="left"><span class="name">${toggle}<span title="${escapeHtml(task.list ? 'ToDoリスト' : label)}">${stateIcon(task.status, finished ? 0 : progress, task.list)}</span><span class="t" title="${escapeHtml(task.title)}">${escapeHtml(task.title)}</span></span>`
      + `${personCell(names)}${dateCell(task.start)}${dateCell(task.due)}${progressCell(task.progress)}${delayCell(task.delay)}</div>`
      + `<div class="line">${task.bar ? barHtml(task.bar, taskLook(task), progress, text, tip, { className: task.list ? 'list' : finished ? 'finished' : '', overdue: task.delay?.kind === 'overdue', line: task.list ? `color-mix(in srgb, ${color} 75%, transparent)` : undefined }) : ''}</div></div>`
      + (task.subTasks.length > 0 ? `<div class="subs" id="${id}">${task.subTasks.map((subTask, index) => subRow(subTask, index === task.subTasks.length - 1)).join('')}</div>` : '')
      + '</div>'
  }

  const lateOf = (tasks: ShareTask[], kind: ShareDelay['kind']): number => tasks.filter((task) => task.delay?.kind === kind).length
  const counter = (kind: ShareDelay['kind'], label: string, count: number): string => `<span class="${kind}" data-count="${kind}"${count > 0 ? '' : ' hidden'}>${label}<span>${count}</span></span>`
  const sections = share.sections.map((section, sectionIndex) => `<section><div class="head"><div class="left"><i class="dot" style="background:${safeColor(section.color)}"></i><strong title="${escapeHtml(section.label)}">${escapeHtml(section.label)}</strong><span class="count" data-count="all">${section.tasks.length}</span>`
    + `${counter('overdue', '超過', lateOf(section.tasks, 'overdue'))}${counter('behind', '遅れ', lateOf(section.tasks, 'behind'))}</div><div class="line"></div></div>`
    + `${section.tasks.map((task, index) => taskRow(task, `s${sectionIndex}-${index}`)).join('')}</section>`).join('')

  const units = Array.from({ length: axis.units }, (_, index) => addUnits(axis.start, axis.scale, index))
  const offUnits: string[] = []
  const header = units.map((unit, index) => {
    const labels = formatUnitLabels(unit, axis.scale)
    const weekday = parseDateKey(unit).getDay()
    // 休業日の名前は社内の予定なので書かない（休みと分かる印だけにする）
    const off = axis.scale === 'day' && (weekday === 0 || weekday === 6 || view.offDays.names.has(unit))
    if (off) offUnits.push(`<i style="left:${pct(index / axis.units * 100)};width:${pct(100 / axis.units)}"></i>`)
    const top = axis.scale === 'day' && view.offDays.names.has(unit) ? (view.offDays.closed.has(unit) ? '休' : '祝') : labels.primaryLabel
    const now = startOfUnit(todayKey, axis.scale) === unit
    return `<div class="${[now ? 'now' : '', off ? 'off' : ''].filter(Boolean).join(' ')}"><span>${top}</span><span>${labels.secondaryLabel}</span></div>`
  }).join('')

  const total = share.sections.reduce((sum, section) => sum + section.tasks.length, 0)
  const hasSubTasks = share.sections.some((section) => section.tasks.some((task) => task.subTasks.length > 0))
  const unassigned = share.sections.some((section) => section.tasks.some((task) => task.people.length === 0))
  const personOptions = (people ?? []).map((name, index) => ({ name, index })).sort((a, b) => a.name.localeCompare(b.name, 'ja'))
    .map(({ name, index }) => `<option value="${index}">${escapeHtml(name)}</option>`).join('') + (unassigned ? '<option value="-">未割り当て</option>' : '')
  const controls = (team && people.length + (unassigned ? 1 : 0) > 1 ? `<label>担当 <select id="who" autocomplete="off"><option value="">全員</option>${personOptions}</select></label>` : '')
    + (hasSubTasks ? '<button type="button" data-all="open">サブタスクをすべて開く</button><button type="button" data-all="close">すべて閉じる</button>' : '')
  // 年の付いた日付があるときだけ、開始と期限の列を広げる
  const longDate = share.sections.flatMap((section) => section.tasks).flatMap((task) => [task, ...task.subTasks]).some((row) => [row.start, row.due].some((date) => date && noticeDate(date, todayKey).length > 5))
  const dateColumn = longDate ? '68px' : '52px'
  const columns = [...(team ? ['112px'] : []), dateColumn, dateColumn, '52px', '72px']
  const leftWidth = 300 + 28 + columns.reduce((sum, width) => sum + Number.parseInt(width, 10) + 8, 0)
  const swatch = (tone: { fill: string; border: string }, label: string): string => `<span><i class="swatch" style="background:${tone.fill};border-color:${tone.border}"></i>${label}</span>`
  const exported = view.exportedAt.replace(/^(\d+)-(\d+)-(\d+)/, (_, year, month, day) => `${year}/${Number(month)}/${Number(day)}`)

  const body = `<header><h1>ガントチャート</h1><p><strong>${escapeHtml(exported)} 時点</strong><span id="total" data-total="${total}">${total}件</span>${share.conditions.map((condition) => `<span class="cond">${escapeHtml(condition)}</span>`).join('')}</p><div id="controls" hidden>${controls}</div></header>`
    + `<main id="scroll" tabindex="0" aria-label="ガントチャート"><div class="chart" style="--table:${leftWidth}px;--columns:minmax(0,1fr) ${columns.join(' ')};--axis:${axisWidth}px;--unit:${pct(100 / axis.units)}">`
    + `<div class="axis"><div class="left"><span class="name">タスク</span>${team ? '<span class="c">担当</span>' : ''}<span class="c">開始</span><span class="c">期限</span><span class="c">進捗</span><span class="c">遅れ</span></div><div class="line">${header}</div></div>`
    + `<div class="body"><div class="back" aria-hidden="true">${offUnits.join('')}</div>${todayAt === null ? '' : `<div class="today" aria-hidden="true"><i id="today" style="left:${pct(todayAt)}"></i></div>`}${sections}</div></div></main>`
    + `<footer>${swatch(HEALTH_BAR_TONE.onTrack, '順調')}${swatch(HEALTH_BAR_TONE.behind, '遅れ')}${swatch(HEALTH_BAR_TONE.overdue, '期限超過')}${swatch(HEALTH_BAR_TONE.future, '開始前')}${swatch({ fill: STATUS_TONE.on_hold.background, border: STATUS_TONE.on_hold.border }, '保留中')}${swatch(HEALTH_BAR_TONE.done, '完了')}`
    + `<span>バーの濃い部分が進捗です。今日までに進んでいるはずの量より約${view.behindThresholdDays}日分以上少ないタスク${view.workingDaysOnly ? '（土日・祝日は数えません）' : ''}を「遅れ」としています。</span></footer>`

  const css = rootStyle(body + STYLE, tokens) + STYLE
  // 通信と、ここに書いたもの以外のスクリプトを、ブラウザに止めさせる
  const policy = `default-src 'none'; style-src 'unsafe-inline'; script-src '${SHARE_SCRIPT_HASH}'; base-uri 'none'; form-action 'none'`
  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="robots" content="noindex">
<title>ガントチャート（${escapeHtml(exported)} 時点）</title>
<style>${css}</style>
</head>
<body>${body}<script>${SHARE_SCRIPT}</script></body>
</html>
`
}

const STYLE = `
*{box-sizing:border-box}[hidden]{display:none!important}
html,body{height:100%;margin:0}
body{display:flex;flex-direction:column;background:var(--gray-900);color:var(--slate-100);font:14px/1.4 "Noto Sans JP","Yu Gothic UI","Meiryo",system-ui,sans-serif}
header{display:flex;align-items:center;flex-wrap:wrap;gap:6px 20px;padding:10px 16px;border-bottom:1px solid var(--slate-700)}
h1{margin:0;font-size:18px}
header p{display:flex;flex-wrap:wrap;gap:4px 14px;margin:0;color:var(--slate-300)}
header strong{color:var(--slate-100)}
#controls{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin-left:auto}
button,select{font:inherit;color:var(--slate-200);background:var(--gray-900);border:1px solid var(--slate-700);border-radius:7px;padding:4px 10px;cursor:pointer}
select{margin-left:4px;max-width:220px}
button:hover,select:hover{background:var(--slate-800)}
:focus-visible{outline:2px solid var(--blue-400);outline-offset:1px}
main{flex:1;min-height:0;overflow:auto}
.chart{--left:var(--table);min-width:calc(var(--left) + var(--axis));position:relative}
.axis,.row,.head{display:flex}
.left{position:sticky;left:0;z-index:5;flex:none;width:var(--left);display:grid;grid-template-columns:var(--columns);gap:8px;align-items:center;padding:0 10px 0 12px;border-right:1px solid var(--slate-700);background:var(--gray-900)}
.line{flex:1;min-width:0;position:relative}
.axis{position:sticky;top:0;z-index:7;border-bottom:1px solid var(--slate-700);background:var(--slate-900);font-size:12px;color:var(--slate-300)}
.axis .left{background:var(--slate-900)}
.axis .line{display:flex}
.axis .line>div{flex:1 1 0;min-width:0;padding:5px 0 6px;text-align:center;border-right:1px solid var(--slate-800);white-space:nowrap;overflow:hidden}
.axis .line span{display:block}
.axis .off{background:color-mix(in srgb,var(--slate-400) 13%,transparent)}
.axis .now{background:var(--blue-950);color:var(--blue-100);font-weight:700}
.body{position:relative}
.back,.today{position:absolute;top:0;bottom:0;left:var(--left);right:0;pointer-events:none}
.back{background:repeating-linear-gradient(to right,transparent 0,transparent calc(var(--unit) - 1px),var(--slate-800) calc(var(--unit) - 1px),var(--slate-800) var(--unit))}
.back i{position:absolute;top:0;bottom:0;background:color-mix(in srgb,var(--slate-400) 8%,transparent)}
.today{z-index:1}
.today i{position:absolute;top:0;bottom:0;width:2px;margin-left:-1px;background:var(--blue-400)}
.head{min-height:34px;background:var(--gantt-heading);border-top:1px solid var(--slate-700);position:relative}
.head .left{display:flex;gap:8px;background:var(--gantt-heading)}
.head strong{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dot{width:9px;height:9px;border-radius:50%;flex:none}
.count{padding:0 7px;border-radius:999px;background:var(--slate-800);color:var(--slate-300);font-size:12px}
.head .overdue,.head .behind{font-size:12px;white-space:nowrap}
.overdue{color:var(--red-300)}.behind{color:var(--amber-300)}
.row{min-height:38px}
/* 線は中の2つに引く。行に引くと、後ろの土日の塗りが線の上に重なる */
.row>*{border-top:1px solid var(--slate-800)}
.row.sub{min-height:28px;font-size:12px}
.row:hover .left{background:var(--blue-950)}
.name{display:flex;align-items:center;gap:6px;min-width:0}
.name>*{flex:none}
.name .t{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.name .done{text-decoration:line-through;color:var(--slate-400)}
.axis .name{padding-left:24px}
.branch{width:38px;text-align:right;color:var(--text-subtle)}
.icon{width:16px;height:16px;display:block}
.toggle{width:18px;height:22px;padding:0;border:0;background:none;color:var(--slate-300);line-height:1}
.toggle[aria-expanded=false]{transform:rotate(-90deg)}
.c{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;font-variant-numeric:tabular-nums}
.none{color:var(--text-subtle)}
.delay{font-weight:700}
.prog{position:relative;padding-bottom:4px}
.prog>i{position:absolute;left:0;right:8px;bottom:0;height:3px;border-radius:2px;background:var(--slate-800);overflow:hidden}
.prog i i{display:block;height:100%;background:var(--blue-400)}
.bar{position:absolute;top:9px;height:20px;border-radius:4px;z-index:2}
.bar.small{top:7px;height:14px;border-radius:3px}
.bar.finished{opacity:.75}
.fill{position:absolute;inset:0;border-radius:3px;overflow:hidden}
.bar i{position:absolute;top:0;bottom:0;left:0}
.bar.list>i{top:8px;bottom:auto;height:4px;width:100%;border-radius:2px}
.bar{display:flex;align-items:center}
/* バーの始まりが左の表に隠れていても、見えている左端に出し続ける */
.bar b{position:sticky;left:calc(var(--left) + 8px);padding:0 6px;font-size:12px;line-height:1;white-space:nowrap;text-shadow:var(--bar-label-shadow)}
.bar.small b{font-size:11px}
.tail{position:absolute;top:12px;height:14px;border:1px dashed var(--red-500);border-left:0;border-radius:0 4px 4px 0;background:${OVERDUE_HATCH}}
.note,.away{position:absolute;top:0;bottom:0;display:flex;align-items:center;font-size:12px;color:var(--slate-300);white-space:nowrap;z-index:2}
.away{left:6px;color:var(--text-subtle)}.away.end{left:auto;right:6px}
footer{display:flex;flex-wrap:wrap;gap:4px 14px;padding:8px 16px;border-top:1px solid var(--slate-700);font-size:12px;color:var(--slate-300)}
.swatch{display:inline-block;width:18px;height:10px;margin-right:5px;border:1px solid;border-radius:3px;vertical-align:-1px}
@media(max-width:1400px){.chart{--left:calc(var(--table) - 60px)}}
@media print{html,body{height:auto}main{overflow:visible}#controls{display:none}}
`

// 受け取った人ができるのは、サブタスクの開閉と担当での絞り込みだけ。スクリプトが止められている所でも、全部開いた形で読める。
// 1文字でも変えたら SHARE_SCRIPT_HASH も変える（tests/gantt-share.cjs が合っているかを確かめ、違えば正しい値を出す）
export const SHARE_SCRIPT = `
(function () {
  function all(selector, root) { return Array.prototype.slice.call((root || document).querySelectorAll(selector)) }
  function open(task, value) {
    var button = task.querySelector('button.toggle')
    if (!button) return
    button.setAttribute('aria-expanded', String(value))
    task.querySelector('.subs').hidden = !value
  }
  var tasks = all('.task')
  tasks.forEach(function (task) {
    var button = task.querySelector('button.toggle')
    if (!button) return
    button.addEventListener('click', function () { open(task, button.getAttribute('aria-expanded') !== 'true') })
    if (task.hasAttribute('data-closed')) open(task, false)
  })
  all('[data-all]').forEach(function (button) {
    button.addEventListener('click', function () { tasks.forEach(function (task) { open(task, button.getAttribute('data-all') === 'open') }) })
  })
  var who = document.getElementById('who')
  var total = document.getElementById('total')
  function filter() {
    var shown = 0
    all('section').forEach(function (section) {
      var counts = { all: 0, overdue: 0, behind: 0 }
      all('.task', section).forEach(function (task) {
        var people = task.getAttribute('data-p').split(' ')
        var match = !who.value || (who.value === '-' ? people[0] === '' : people.indexOf(who.value) >= 0)
        task.hidden = !match
        if (!match) return
        counts.all += 1
        var late = task.getAttribute('data-late')
        if (late) counts[late] += 1
      })
      section.hidden = counts.all === 0
      shown += counts.all
      all('[data-count]', section).forEach(function (item) {
        var kind = item.getAttribute('data-count')
        if (kind === 'all') { item.textContent = counts.all; return }
        item.hidden = counts[kind] === 0
        item.firstElementChild.textContent = counts[kind]
      })
    })
    var count = total.getAttribute('data-total')
    total.textContent = who.value ? count + '件のうち' + shown + '件' : count + '件'
  }
  if (who) who.addEventListener('change', filter)
  var controls = document.getElementById('controls')
  controls.hidden = !controls.firstChild
  var today = document.getElementById('today')
  var scroll = document.getElementById('scroll')
  if (today) {
    var width = scroll.clientWidth - document.querySelector('.axis .left').offsetWidth
    scroll.scrollLeft = Math.max(0, today.offsetLeft - width / 4)
  }
})()
`
export const SHARE_SCRIPT_HASH = 'sha256-AXKZpEN3XcPPENmEvQhevsgdV8GWZsmfcc1wqZ3xPhQ='
