import React, { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { isBehindDialog } from '../lib/openDialog'
import { isPeriodDate, readTypedDate } from '../lib/typedDate'

/** 年をキーで打つと、「2027」の途中で 0002・0020・0202 年が届く。これより前の日付は、まだ打っている途中とみなす */
const OLDEST = '2000-01-01'
/** 上限があると年が4桁で止まり、続けて打った数字が月と日に入る（上限がないと「20270108」が 202701 年になる） */
const LATEST = '2099-12-31'
/** すぐに反映する欄で、キーの手が止まったとみなすまでの時間 */
const TYPING_PAUSE_MS = 700
/** 日付を打ち終えてからこれだけ間があいたら、次の数字は打ち直しとみなす */
const RETYPE_PAUSE_MS = 1200

/** 打ちかけの日付があれば、その欄へ移って知らせる。true なら、保存や追加を続けない */
export function stopAtUnfinishedDate(scope: Element | null | undefined): boolean {
  const inputs = scope instanceof HTMLInputElement ? [scope] : [...(scope?.querySelectorAll<HTMLInputElement>('input[type="date"]') ?? [])]
  const input = inputs.find((item) => !item.validity.valid && !item.closest('[data-not-saved]'))
  if (!input) return false
  // 下に留めた追加欄などの裏に隠れたままだと、どこを直すのか分からない
  input.scrollIntoView({ block: 'center' })
  if (!isBehindDialog(input)) input.reportValidity()
  return true
}

interface Props extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type' | 'value' | 'onChange' | 'min' | 'max' | 'required'> {
  value: string
  /** 日付が決まったときに知らせる。空にできる欄を空にしたときは '' */
  onDateChange: (value: string) => void
  /**
   * あとでまとめて保存・追加する欄（空にできる）。打ちかけのまま離れても残すので、保存する前に stopAtUnfinishedDate で確かめる。
   * 付けない欄は選ぶとすぐに反映し、打ちかけのまま離れたら元の日付に戻す
   */
  draft?: boolean
  /** すぐに反映する欄のうち、空にできるもの */
  clearable?: boolean
  /** 期限欄だけで指定する。開始日がなければ null または空文字。 */
  dueFrom?: string | null
  /** 「なし」「明日」などのボタンを押した回数。選んだ日付が前と同じでも、打ちかけの数字を消す */
  resetKey?: number
}

/** 日付の欄（すべての画面で共通）。打っている途中の値は欄の中だけに持ち、日付が決まったときにだけ知らせる */
export const DateInput = React.forwardRef<HTMLInputElement, Props>(function DateInput(props, ref) {
  const { value, onDateChange, dueFrom, resetKey, draft = false, clearable = draft, onKeyDown, onKeyUp, onPointerDown, onPaste, ...rest } = props
  const parseTyped = (input: string): string | null => readTypedDate(input, value, dueFrom === undefined ? undefined : { start: dueFrom })
  const element = useRef<HTMLInputElement>(null)
  useImperativeHandle(ref, () => element.current!, [])
  const latest = useRef(props)
  latest.current = props
  const [typing, setTyping] = useState<{ text: string; from: string } | null>(null)
  // 打っているあいだに外から日付が変わったら（「明日」のボタンなど）、そちらを出す
  const text = typing?.from === value ? typing.text : null
  const keyed = useRef(false)
  /** 続けて打った数字と区切り */
  const keys = useRef({ text: '', at: 0 })
  const forgetKeys = (): void => { keys.current = { text: '', at: 0 } }

  /** 欄の日付（空にできる欄では '' も）。打ちかけなら null */
  const read = (input: HTMLInputElement): string | null => {
    if (input.validity.customError) return null
    if (input.value === '') return clearable && !input.validity.badInput ? '' : null
    return isPeriodDate(input.value) ? input.value : null
  }
  const commit = (next: string): void => {
    setTyping(null)
    if (next !== value) onDateChange(next)
  }
  /** 年を下2桁だけ打った日付（0026-12-30）を、20xx 年に読み替える。1桁（0002 年）と、「2027」の途中の 0020 年は打ちかけのまま */
  const withCentury = (input: HTMLInputElement): string | null => {
    if (input.validity.customError || input.validity.badInput) return null
    const next = /^00(?!20)[1-9]\d-/.test(input.value) ? `20${input.value.slice(2)}` : null
    return isPeriodDate(next) ? next : null
  }

  // 外から日付が変わったら、打ちかけの数字とエラーは持ち越さない
  useLayoutEffect(() => {
    const input = element.current
    input?.setCustomValidity('')
    // 日付なしのままだと値が変わらず、打ちかけの数字が欄に残る
    if (input && value === '') input.value = ''
    setTyping(null)
  }, [value, resetKey])

  const applyTyped = (input: HTMLInputElement, next: string): void => {
    input.setCustomValidity('')
    input.value = next
    if (draft) commit(next)
    else setTyping({ text: next, from: value })
  }

  // すぐに反映する欄では、キーで打つあいだの日付（12月の「1」など）を使わず、手が止まるのを待つ
  useEffect(() => {
    if (draft || !isPeriodDate(text)) return
    const timer = window.setTimeout(() => {
      if (!element.current?.validity.valid) return
      setTyping(null)
      if (latest.current.value !== text) latest.current.onDateChange(text)
    }, TYPING_PAUSE_MS)
    return () => window.clearTimeout(timer)
  }, [draft, text])

  return (
    <input
      {...rest}
      ref={element}
      type="date"
      min={OLDEST}
      max={LATEST}
      required={!clearable}
      value={text ?? value}
      onPointerDown={(event) => {
        keyed.current = false
        forgetKeys()
        onPointerDown?.(event)
      }}
      onPaste={(event) => {
        onPaste?.(event)
        if (event.defaultPrevented) return
        const pasted = event.clipboardData.getData('text/plain').trim()
        const next = parseTyped(pasted)
        if (dueFrom !== undefined && next === null && pasted) {
          event.preventDefault()
          forgetKeys()
          event.currentTarget.setCustomValidity('「' + pasted.slice(0, 16) + '」を確認してください。正しい日付を入力してください。')
          event.currentTarget.reportValidity()
          return
        }
        if (next !== null) {
          event.preventDefault()
          forgetKeys()
          applyTyped(event.currentTarget, next)
        }
      }}
      onChange={(event) => {
        if (!keyed.current) event.currentTarget.setCustomValidity('')
        const next = read(event.currentTarget)
        if (next !== null && (draft || !keyed.current)) commit(next)
        else setTyping({ text: event.currentTarget.value, from: value })
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
        keyed.current = true
        const input = event.currentTarget
        // 欄は区切りの文字を読み飛ばすので、「2027/1/8」の 8 が月に入って別の日付になる。月や日から打ち始めた8桁もずれる。
        // 打った文字だけで日付が決まるときは、こちらで読む
        if (/^[\d/.-]$/.test(event.key) && !event.ctrlKey && !event.altKey && !event.metaKey) {
          const { text: before, at } = keys.current
          const retyping = event.timeStamp - at > RETYPE_PAUSE_MS && parseTyped(before) !== null
          const typed = ((retyping ? '' : before) + event.key).slice(0, 16)
          keys.current = { text: typed, at: event.timeStamp }
          const next = parseTyped(typed)
          // Chromium は 2027/2/29 を 2/9 などに補正する。明示した日付は補正後の表示で保存しない
          const unfinished = next === null && (typed.length > 4 || /\D/.test(typed))
          input.setCustomValidity(unfinished ? '「' + typed + '」を確認してください。2000年から2099年までの正しい日付を入力してください。' : '')
          if (next !== null || /\D/.test(event.key)) event.preventDefault()
          if (next !== null) applyTyped(input, next)
        } else if (event.key !== 'Shift') {
          forgetKeys()
          if (['Backspace', 'Delete', 'ArrowUp', 'ArrowDown'].includes(event.key)) input.setCustomValidity('')
        }
        if (event.key === 'Enter' && read(input) === null) {
          // 打ちかけの日付では、保存や追加へ進まない。年だけ直せるときは直した日付を見せ、もう一度 Enter で進む
          event.preventDefault()
          event.stopPropagation()
          const next = withCentury(input)
          if (next !== null) commit(next)
          else input.reportValidity()
          return
        }
        if (event.key === 'Enter' && text !== null) commit(input.value)
        onKeyDown?.(event)
      }}
      onKeyUp={(event) => {
        // 年・月・日を順に消したとき、最後の1つを消しても change は届かない
        if (value !== '' && read(event.currentTarget) === '') commit('')
        onKeyUp?.(event)
      }}
      onBlur={(event) => {
        forgetKeys()
        const input = event.currentTarget
        const next = read(input) ?? withCentury(input)
        if (next !== null) {
          // 離れたときに保存する欄（ガントの表）が新しい日付を使えるよう、先に画面へ反映する
          if (next !== value || text !== null) flushSync(() => commit(next))
        } else if (!draft) {
          input.setCustomValidity('')
          setTyping(null)
          // 元が空のときは値が変わらず、打ちかけの数字が欄に残る
          if (value === '') input.value = ''
        }
        latest.current.onBlur?.(event)
      }}
    />
  )
})

export interface PeriodRange {
  from: string
  to: string
}

/** 期間の開始日と終了日。片方がもう片方を追い越したら、もう片方も同じ日にする */
export function PeriodInputs({ name, range, onChange, style, className }: {
  /** 「報告期間」など。読み上げの名前にも使う */
  name: string
  range: PeriodRange
  onChange: (range: PeriodRange) => void
  style?: React.CSSProperties
  className?: string
}): React.JSX.Element {
  // 同じ欄を続けて直すあいだは、直し始めたときの期間から計算する（途中の日付で動いたもう片方が、打ち終えたら元に戻るように）
  const edit = useRef<{ field: 'from' | 'to'; base: PeriodRange; sent: PeriodRange } | null>(null)
  const change = (field: 'from' | 'to', value: string): void => {
    const current = edit.current
    const base = current?.field === field && current.sent.from === range.from && current.sent.to === range.to ? current.base : range
    const next = field === 'from'
      ? { from: value, to: value > base.to ? value : base.to }
      : { from: value < base.from ? value : base.from, to: value }
    edit.current = { field, base, sent: next }
    onChange(next)
  }
  const field = (key: 'from' | 'to', label: string): React.JSX.Element => (
    <DateInput
      aria-label={label}
      title={label}
      value={range[key]}
      onDateChange={(value) => change(key, value)}
      onBlur={() => { edit.current = null }}
      style={style}
      className={className}
    />
  )
  return (
    <>
      {field('from', `${name}の開始日`)}
      <span style={{ color: 'var(--text-subtle)', fontSize: 'var(--font-control)' }}>〜</span>
      {field('to', `${name}の終了日`)}
    </>
  )
}
