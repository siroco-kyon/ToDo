import React, { useLayoutEffect, useRef, useState } from 'react'
import { loadCompanyDays, NO_DAYS, useCompanyDays } from '../hooks/useOffDays'
import { useTodayKey } from '../hooks/useTodayKey'
import { mainButtonStyle, plainButtonStyle, segmentButtonStyle } from '../lib/buttonStyles'
import { companyDayPeriod, type CompanyDay, type CompanyDayInput, type CompanyDayKind } from '../lib/companyDays'
import { DateInput } from './DateInput'

const KIND_LABELS: Record<CompanyDayKind, string> = { closed: '休業日', event: '行事' }

interface Props {
  /** 登録・変更できる人か。できない人には、登録があるときだけ見せる */
  editable: boolean
  onShowToast: (message: string, type?: 'success' | 'error', action?: { label: string; run: () => void }) => void
}

/** 設定の「休業日・行事」 */
export function CompanyDaysSettings({ editable, onShowToast }: Props): React.JSX.Element | null {
  const days = useCompanyDays()
  const today = useTodayKey()
  const [editingId, setEditingId] = useState<string | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const returnTo = useRef<string | null>(null)
  // 変更を終えたら、押した「変更」へフォーカスを戻す
  useLayoutEffect(() => {
    if (editingId || !returnTo.current) return
    listRef.current?.querySelector<HTMLElement>(`[data-edit="${CSS.escape(returnTo.current)}"]`)?.focus()
    returnTo.current = null
  }, [editingId])

  const save = async (input: CompanyDayInput): Promise<void> => {
    await window.api.companyDaySave(input)
    loadCompanyDays()
  }
  const remove = async (day: CompanyDay): Promise<void> => {
    try {
      await window.api.companyDayDelete(day.id)
      loadCompanyDays()
      onShowToast(`「${day.name}」を削除しました`, 'success', {
        label: '元に戻す',
        run: () => void save({ kind: day.kind, name: day.name, start_date: day.start_date, end_date: day.end_date })
          .then(() => onShowToast(`「${day.name}」を戻しました`), (error) => onShowToast(messageOf(error, '元に戻せませんでした'), 'error'))
      })
    } catch (error) {
      onShowToast(messageOf(error, '削除できませんでした'), 'error')
    }
  }

  const coming = days.filter((day) => day.end_date >= today)
  const past = days.filter((day) => day.end_date < today).reverse()
  if (!editable && coming.length === 0) return null

  const row = (day: CompanyDay): React.JSX.Element => editingId === day.id ? (
    <li key={day.id} style={{ padding: '8px 0' }}>
      <CompanyDayForm
        initial={day}
        onSave={async (input) => {
          await save({ ...input, id: day.id })
          onShowToast(`「${input.name}」を変更しました`)
          setEditingId(null)
        }}
        onCancel={() => setEditingId(null)}
      />
    </li>
  ) : (
    <li key={day.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '5px 0', fontSize: 'var(--font-note)', color: 'var(--slate-200)' }}>
      <span style={{ width: '11.5rem', flexShrink: 0, color: 'var(--slate-300)' }}>{companyDayPeriod(day, today)}</span>
      <span style={{ width: '3.25rem', flexShrink: 0, fontSize: 'var(--font-caption)', color: 'var(--slate-400)' }}>{KIND_LABELS[day.kind]}</span>
      <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{day.name}</span>
      {editable && <>
        <button type="button" data-edit={day.id} aria-label={`「${day.name}」を変更`} onClick={() => { returnTo.current = day.id; setEditingId(day.id) }} style={rowButtonStyle}>変更</button>
        <button type="button" aria-label={`「${day.name}」を削除`} onClick={() => void remove(day)} style={rowButtonStyle}>削除</button>
      </>}
    </li>
  )

  return (
    <section ref={listRef}>
      <h3 style={{ fontSize: 'var(--font-control)', color: 'var(--slate-200)', fontWeight: 700 }}>休業日・行事</h3>
      <p style={{ fontSize: 'var(--font-caption)', color: 'var(--text-subtle)', margin: '6px 0 12px', lineHeight: 1.6 }}>
        休業日はガントで土日・祝日と同じ灰色になり、行事は日付に線と名前が付きます。{editable && '登録しても、今ある日程は動きません。'}
      </p>
      {editable && <CompanyDayForm onSave={async (input) => {
        await save(input)
        onShowToast('登録しました')
      }} />}
      {days === NO_DAYS ? <p style={noteStyle}>読み込み中…</p>
        : days.length === 0 ? <p style={noteStyle}>登録はまだありません。</p>
          : coming.length > 0 && <ul style={listStyle}>{coming.map(row)}</ul>}
      {editable && past.length > 0 && (
        <details style={{ marginTop: 8 }}>
          <summary style={{ cursor: 'pointer', fontSize: 'var(--font-caption)', color: 'var(--slate-400)' }}>過ぎた分 {past.length}件</summary>
          <ul style={listStyle}>{past.map(row)}</ul>
        </details>
      )}
    </section>
  )
}

/** 登録・変更の欄。initial がなければ登録で、続けて登録できるように空にして残す */
function CompanyDayForm({ initial, onSave, onCancel }: { initial?: CompanyDay; onSave: (input: CompanyDayInput & { name: string }) => Promise<void>; onCancel?: () => void }): React.JSX.Element {
  const [kind, setKind] = useState<CompanyDayKind>(initial?.kind ?? 'closed')
  const [name, setName] = useState(initial?.name ?? '')
  const [start, setStart] = useState(initial?.start_date ?? '')
  const [end, setEnd] = useState(initial && initial.end_date !== initial.start_date ? initial.end_date : '')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  const nameRef = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => { if (initial) nameRef.current?.focus() }, [initial])

  const submit = async (): Promise<void> => {
    if (savingRef.current) return
    const problem = !name.trim() ? '名前を入力してください' : !start ? '日付を入力してください'
      : end && end < start ? '終わりの日は、始まりの日以降にしてください' : null
    setError(problem)
    if (problem) return
    savingRef.current = true
    setSaving(true)
    try {
      await onSave({ kind, name: name.trim(), start_date: start, end_date: end || start })
      if (!initial) {
        setName('')
        setStart('')
        setEnd('')
        nameRef.current?.focus()
      }
    } catch (reason) {
      setError(messageOf(reason, '保存できませんでした'))
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }
  const label = initial ? `「${initial.name}」の` : ''
  return (
    <form
      onSubmit={(event) => { event.preventDefault(); void submit() }}
      onKeyDown={(event) => {
        // 変更をやめるだけにして、設定は閉じない
        if (event.key !== 'Escape' || !onCancel || event.nativeEvent.isComposing) return
        event.stopPropagation()
        onCancel()
      }}
      style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span role="group" aria-label={`${label}種類`} style={{ display: 'inline-flex', flexShrink: 0, padding: 2, borderRadius: 8, border: '1px solid var(--slate-700)' }}>
          {(['closed', 'event'] as const).map((item) => (
            <button key={item} type="button" aria-pressed={kind === item} onClick={() => setKind(item)} style={{ ...segmentButtonStyle(kind === item), fontSize: 'var(--font-note)', padding: '4px 10px' }}>{KIND_LABELS[item]}</button>
          ))}
        </span>
        <input ref={nameRef} aria-label={`${label}名前`} value={name} maxLength={40} placeholder={kind === 'closed' ? '例: 年末年始休業' : '例: 全停電・監査・出荷日'}
          onChange={(event) => { setName(event.target.value); setError(null) }} style={{ ...inputStyle, flex: 1, minWidth: 0 }} />
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 'var(--font-note)', color: 'var(--slate-300)' }}>
        <DateInput draft aria-label={`${label}日付`} value={start} onDateChange={(value) => { setStart(value); setError(null) }} style={inputStyle} />
        〜
        <DateInput draft dueFrom={start} aria-label={`${label}終わりの日（1日だけなら空）`} title="1日だけなら空のままにします" value={end} onDateChange={(value) => { setEnd(value); setError(null) }} style={inputStyle} />
        {!initial && <span style={{ fontSize: 'var(--font-caption)', color: 'var(--text-subtle)' }}>1日だけなら右は空</span>}
        <span style={{ display: 'inline-flex', gap: 6, marginLeft: 'auto' }}>
          {onCancel && <button type="button" onClick={onCancel} style={plainButtonStyle}>やめる</button>}
          <button type="submit" disabled={saving} style={mainButtonStyle()}>{initial ? '保存' : '登録'}</button>
        </span>
      </div>
      {error && <p role="alert" style={{ fontSize: 'var(--font-caption)', color: 'var(--red-300)', margin: 0 }}>{error}</p>}
    </form>
  )
}

function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback
}

const inputStyle: React.CSSProperties = { padding: '6px 8px', borderRadius: 6, border: '1px solid var(--slate-700)', background: 'var(--slate-900)', color: 'var(--slate-200)', fontSize: 'var(--font-note)', boxSizing: 'border-box' }
const rowButtonStyle: React.CSSProperties = { ...plainButtonStyle, padding: '3px 9px', fontSize: 'var(--font-caption)' }
const listStyle: React.CSSProperties = { listStyle: 'none', margin: '10px 0 0', padding: 0 }
const noteStyle: React.CSSProperties = { margin: '10px 0 0', fontSize: 'var(--font-caption)', color: 'var(--text-subtle)' }
