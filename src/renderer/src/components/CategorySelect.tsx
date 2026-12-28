import React, { useEffect, useRef, useState } from 'react'
import type { Category } from '../types'
import { CATEGORY_COLORS } from './CategoryList'
import { FlowPanel } from './FlowPanel'
import './flow.css'

const NEW = '__new__'

/** カテゴリを選ぶ欄。いちばん下の「＋ 新しいカテゴリ」で、書きかけのままその場で作れる */
export function CategorySelect({ categories, value, emptyLabel, onChange, ...rest }: Omit<React.SelectHTMLAttributes<HTMLSelectElement>, 'value' | 'onChange'> & {
  categories: Category[]
  value: string
  emptyLabel: string
  /** 作ったばかりのカテゴリは一覧にまだないことがあるので、名前も渡す */
  onChange: (id: string | null, name: string) => void
}): React.JSX.Element {
  const [adding, setAdding] = useState(false)
  // 一覧が読み直されるまでのあいだも、作ったカテゴリを選んだまま見せる
  const [created, setCreated] = useState<Category | null>(null)
  const options = created && !categories.some((category) => category.id === created.id) ? [...categories, created] : categories
  return (
    <>
      <select {...rest} value={value} onChange={(event) => {
        const id = event.target.value
        if (id === NEW) setAdding(true)
        else onChange(id || null, options.find((category) => category.id === id)?.name ?? emptyLabel)
      }}>
        <option value="">{emptyLabel}</option>
        {options.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
        <option value={NEW}>＋ 新しいカテゴリ…</option>
      </select>
      {adding && <NewCategory categories={options} close={() => setAdding(false)} onCreated={(category) => {
        setCreated(category)
        setAdding(false)
        onChange(category.id, category.name)
      }} />}
    </>
  )
}

function NewCategory({ categories, close, onCreated }: { categories: Category[]; close: () => void; onCreated: (category: Category) => void }): React.JSX.Element {
  const [name, setName] = useState('')
  // まだ使っていない色から始める
  const [color, setColor] = useState(() => CATEGORY_COLORS.find((item) => !categories.some((category) => category.color === item)) ?? CATEGORY_COLORS[categories.length % CATEGORY_COLORS.length])
  // 小窓が開くと「閉じる」にフォーカスが入るので、開いたあとで名前の欄へ移す
  const nameRef = useRef<HTMLInputElement>(null)
  useEffect(() => nameRef.current?.focus(), [])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const save = async (): Promise<void> => {
    if (saving || !name.trim()) return
    setSaving(true)
    setError('')
    try {
      onCreated(await window.api.categoryCreate(name.trim(), color, false))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'カテゴリを作れませんでした')
      setSaving(false)
    }
  }
  return (
    <FlowPanel title="新しいカテゴリ" close={() => { if (!saving) close() }}>
      {/* 開いた側のフォーム（タスク追加）まで送信が伝わらないようにする */}
      <form onSubmit={(event) => { event.preventDefault(); event.stopPropagation(); void save() }}>
        <div className="flow-row">
          <input ref={nameRef} aria-label="カテゴリ名" placeholder="カテゴリ名" required value={name} onChange={(event) => setName(event.target.value)} style={{ flex: 1 }} />
        </div>
        <div className="flow-row" role="group" aria-label="色">
          {CATEGORY_COLORS.map((item) => (
            <button key={item} type="button" onClick={() => setColor(item)} aria-label={`色 ${item}`} aria-pressed={color === item}
              style={{ width: 26, height: 26, padding: 0, borderRadius: '50%', background: item, border: '2px solid var(--slate-900)', outline: color === item ? '2px solid var(--slate-100)' : 'none' }} />
          ))}
        </div>
        {error && <p role="alert">{error}</p>}
        <div className="flow-row" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
          <button type="submit" className="primary" disabled={saving || !name.trim()}>{saving ? '作成中…' : '作って選ぶ'}</button>
        </div>
      </form>
    </FlowPanel>
  )
}
