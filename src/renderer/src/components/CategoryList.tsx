import { useUnloadGuard } from '../hooks/useUnloadGuard'
import { useEditorFocus } from '../hooks/useEditorFocus'
import { confirmAction } from '../lib/confirm'
import React, { useEffect, useRef, useState } from 'react'
import type { Category } from '../types'
import type { UpdateCategoryInput } from '../../../../server/src/shared/category-update'
import { buildEditPatch } from '../lib/editChanges'
import { textOnFill } from '../lib/theme'

interface Props {
  categories: Category[]
  /** 選んでいるカテゴリ。空ならすべて */
  selectedIds: string[]
  onSelect: (id: string | null) => void
  onAdd: (name: string, color: string, isPrivate: boolean) => Promise<void>
  onUpdate: (id: string, data: UpdateCategoryInput) => Promise<void>
  onDelete: (category: Category) => Promise<void>
  onReorder: (orderedIds: string[]) => Promise<void>
}

const FIELD_NAMES = { name: 'カテゴリ名', color: '色', description: '説明' }
export const CATEGORY_COLORS = ['#6366f1', '#ec4899', '#f59e0b', '#10b981', '#3b82f6', '#ef4444', '#8b5cf6']

export function CategoryList({ categories, selectedIds, onSelect, onAdd, onUpdate, onDelete, onReorder }: Props): React.JSX.Element {
  const [adding, setAdding] = useState(false)
  const [newName, setNewName] = useState('')
  const [newColor, setNewColor] = useState(CATEGORY_COLORS[0])
  /** 編集を開いたときの中身。開いているあいだにほかの人が同じカテゴリを変えても、自分で変えたかどうかは、これと比べる */
  const [editFrom, setEditFrom] = useState<Category | null>(null)
  const [editName, setEditName] = useState('')
  const [editColor, setEditColor] = useState(CATEGORY_COLORS[0])
  const [editDesc, setEditDesc] = useState('')
  const editingId = editFrom?.id ?? null
  // 編集中のカテゴリがほかの人に削除されると、欄ごと消える
  const latest = categories.find((item) => item.id === editingId)
  const fieldsOf = (category: Category): UpdateCategoryInput => ({ name: category.name, color: category.color, description: category.description ?? '' })
  // 変えた欄だけを送る（ほかの人が変えた別の欄を、開いたときの中身に戻さない）
  const editPatch: UpdateCategoryInput = editFrom ? buildEditPatch<UpdateCategoryInput>(
    fieldsOf(editFrom),
    { name: editName === editFrom.name ? editName : editName.trim(), color: editColor, description: editDesc },
    latest && fieldsOf(latest)
  ) : {}
  const editChanged = Boolean(latest && editPatch.expected_values)
  /** 自分が変えた欄のうち、ほかの人が先に変えた欄 */
  const overtaken = (Object.keys(FIELD_NAMES) as Array<keyof typeof FIELD_NAMES>).filter((field) => latest && editPatch.expected_values
    && field in editPatch.expected_values && fieldsOf(latest)[field] !== editPatch.expected_values[field])
  useUnloadGuard(() => editChanged || Boolean(adding && newName.trim()))
  // 欄を閉じたら、開いたボタンへキーの位置を戻す（続けてもう1つ足せる）
  const addFocus = useEditorFocus(adding)
  const editFocus = useEditorFocus(editingId)
  const editedId = useRef<string | null>(null)
  const [hoveredId, setHoveredId] = useState<string | null>(null)
  // 編集・削除のボタンは、キーボードで選んだ行にも出す
  const [focusedId, setFocusedId] = useState<string | null>(null)
  // 追加・名前の変更ができなかった理由（開いている欄の下に出す）
  const [formError, setFormError] = useState<{ form: 'add' | 'edit'; message: string } | null>(null)
  const [saving, setSaving] = useState<'add' | 'edit' | null>(null)
  const submit = async (form: 'add' | 'edit', send: () => Promise<void>, failure: string): Promise<boolean> => {
    if (saving) return false
    setSaving(form)
    setFormError(null)
    try {
      await send()
      return true
    } catch (error) {
      setFormError({ form, message: error instanceof Error ? error.message : failure })
      return false
    } finally {
      setSaving(null)
    }
  }
  // 理由の分だけ欄が伸びても、「保存」が一覧の下に隠れないようにする
  const errorRef = useRef<HTMLParagraphElement>(null)
  useEffect(() => { errorRef.current?.closest('form')?.scrollIntoView({ block: 'nearest' }) }, [formError, overtaken.join()])
  const shorten = (text: string): string => {
    const letters = Array.from(text)
    return letters.length > 40 ? `${letters.slice(0, 40).join('')}…` : text
  }
  const errorLine = (form: 'add' | 'edit'): React.ReactNode => formError?.form === form && <p ref={errorRef} role="alert" style={{ margin: '4px 0', color: 'var(--red-400)', fontSize: 'var(--font-caption)', overflowWrap: 'anywhere' }}>
    {/* 今の中身は編集の欄に隠れて見えないので、文に添える */}
    {form === 'edit' && latest && overtaken.length > 0
      ? <>ほかの人か別の画面で変更されています。今は、{overtaken.map((field, index) => <React.Fragment key={field}>
        {index > 0 && '、'}{FIELD_NAMES[field]}が{field === 'color'
          ? <span role="img" aria-label={latest.color} style={{ display: 'inline-block', width: 12, height: 12, margin: '0 3px', borderRadius: '50%', background: latest.color, verticalAlign: 'middle' }} />
          : latest[field] ? `「${shorten(latest[field])}」` : '空'}
      </React.Fragment>)}です。「×」で閉じて開き直すと、今の内容から変えられます（編集中の内容は消えます）</>
      : formError.message}
  </p>

  // ─── ドラッグ並び替え ──────────────────────────────────────
  const [draggedId, setDraggedId] = useState<string | null>(null)
  const [dragOverId, setDragOverId] = useState<string | null>(null)
  const dragging = useRef(false)

  const handleDrop = async (targetId: string): Promise<void> => {
    if (!draggedId || draggedId === targetId) {
      setDraggedId(null); setDragOverId(null); return
    }
    const ids = categories.map((c) => c.id)
    const fromIdx = ids.indexOf(draggedId)
    const toIdx = ids.indexOf(targetId)
    const newIds = [...ids]
    newIds.splice(fromIdx, 1)
    newIds.splice(toIdx, 0, draggedId)
    setDraggedId(null); setDragOverId(null)
    dragging.current = false
    await onReorder(newIds)
  }

  // ─── カテゴリ追加 ──────────────────────────────────────────
  const handleAdd = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    if (!newName.trim()) return
    if (!(await submit('add', () => onAdd(newName.trim(), newColor, false), 'カテゴリを追加できませんでした'))) return
    setNewName('')
    setNewColor(CATEGORY_COLORS[0])
    setAdding(false)
  }

  // ─── カテゴリ編集 ──────────────────────────────────────────
  // 保存の応答を待っているあいだは、断られた理由を元の欄に出せるように、欄を閉じず、別の編集へも移らない
  const savingEdit = saving === 'edit'
  const stopEdit = (): void => { if (!savingEdit) setEditFrom(null) }

  const startEdit = async (cat: Category, e: React.MouseEvent): Promise<void> => {
    e.stopPropagation()
    if (savingEdit) return
    if (editChanged && !(await confirmAction(`「${editFrom?.name}」の編集中の変更を破棄しますか？`, { confirmLabel: '破棄する', cancelLabel: '編集を続ける', danger: true }))) {
      // 確かめの外側を押して閉じたときは、押した場所がフォーカスを取ったあとに戻す
      window.setTimeout(() => editFocus.inputRef.current?.focus(), 0)
      return
    }
    setFormError(null)
    editedId.current = cat.id
    setEditFrom(cat)
    setEditName(cat.name)
    setEditColor(cat.color)
    setEditDesc(cat.description ?? '')
  }

  const handleUpdate = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    if (!editFrom || !editName.trim()) return
    if (!editChanged || await submit('edit', () => onUpdate(editFrom.id, editPatch), 'カテゴリを変更できませんでした')) setEditFrom(null)
  }

  return (
    <div
      style={{ height: '100%', display: 'flex', flexDirection: 'column' }}
      onDragEnd={() => { setDraggedId(null); setDragOverId(null); dragging.current = false }}
    >
      <div style={{ padding: '16px 12px 8px', fontSize: 'var(--font-caption)', color: 'var(--slate-400)', letterSpacing: '0.05em', textTransform: 'uppercase' }}>
        カテゴリ
      </div>

      <div style={{ flex: 1, overflowY: 'auto' }}>
        <button
          onClick={() => onSelect(null)}
          style={itemStyle(selectedIds.length === 0)}
        >
          <span style={{ width: 8, height: 8, borderRadius: '50%', background: 'var(--slate-500)', display: 'inline-block', marginRight: 8 }} />
          すべて
        </button>

        {categories.map((cat) => {
          const showTools = hoveredId === cat.id || focusedId === cat.id
          return (
          <div key={cat.id}>
            {editingId === cat.id ? (
              <form onSubmit={handleUpdate} style={{ padding: '8px 12px', borderBottom: '1px solid var(--slate-800)' }}>
                <input
                  ref={editFocus.inputRef}
                  value={editName}
                  readOnly={savingEdit}
                  onChange={(e) => setEditName(e.target.value)}
                  placeholder="カテゴリ名"
                  style={inputStyle}
                  onKeyDown={(e) => e.key === 'Escape' && stopEdit()}
                />
                <div style={{ display: 'flex', gap: 4, margin: '6px 0' }}>
                  {CATEGORY_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      disabled={savingEdit}
                      onClick={() => setEditColor(c)}
                      aria-label={`色 ${c}`}
                      aria-pressed={editColor === c}
                      style={{
                        width: 18, height: 18, borderRadius: '50%', background: c,
                        border: `2px solid ${editColor === c ? 'var(--white)' : 'transparent'}`,
                        cursor: 'pointer', padding: 0
                      }}
                    />
                  ))}
                </div>
                <textarea
                  value={editDesc}
                  readOnly={savingEdit}
                  onChange={(e) => setEditDesc(e.target.value)}
                  placeholder="説明（任意）"
                  rows={2}
                  style={{ ...inputStyle, resize: 'vertical', marginBottom: 4 }}
                />
                {errorLine('edit')}
                <div style={{ display: 'flex', gap: 4 }}>
                  <button type="submit" disabled={Boolean(saving)} style={btnStyle('var(--blue-600)')}>{savingEdit ? '保存中…' : '保存'}</button>
                  <button type="button" disabled={savingEdit} onClick={stopEdit} aria-label="編集をやめる" title="編集をやめる" style={btnStyle('var(--slate-700)')}>×</button>
                </div>
              </form>
            ) : (
              <div
                draggable
                onDragStart={() => { setDraggedId(cat.id); dragging.current = true }}
                onDragOver={(e) => { if (dragging.current) { e.preventDefault(); setDragOverId(cat.id) } }}
                onDrop={(e) => { e.preventDefault(); if (dragging.current) handleDrop(cat.id) }}
                onMouseEnter={() => setHoveredId(cat.id)}
                onMouseLeave={() => setHoveredId(null)}
                onFocus={(event) => { if (event.target.matches(':focus-visible')) setFocusedId(cat.id) }}
                onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setFocusedId(null) }}
                style={{
                  position: 'relative',
                  borderTop: dragOverId === cat.id ? '2px solid var(--indigo-500)' : '2px solid transparent'
                }}
              >
                <button
                  onClick={() => onSelect(cat.id)}
                  style={{ ...itemStyle(selectedIds.includes(cat.id)), paddingRight: showTools ? 60 : 12 }}
                >
                  <span style={{ width: 6, height: 20, borderRadius: 2, background: 'var(--slate-700)', display: 'inline-block', marginRight: 6, flexShrink: 0, cursor: 'grab' }} />
                  <span style={{ width: 8, height: 8, borderRadius: '50%', background: cat.color, display: 'inline-block', marginRight: 8, flexShrink: 0 }} />
                  <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textAlign: 'left' }}>
                    {cat.name}
                  </span>
                </button>
                {cat.description && (
                  <div title={cat.description} style={{
                    fontSize: 'var(--font-caption)', color: 'var(--slate-400)', padding: `0 ${showTools ? 60 : 12}px 4px 34px`,
                    overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                    lineHeight: 1.4
                  }}>
                    {cat.description}
                  </div>
                )}
                {/* 出さないときも残しておく（Tab で離れるときに消えると、フォーカスが次の行へ進まない） */}
                <div aria-hidden={!showTools} style={{ position: 'absolute', right: 4, top: '50%', transform: 'translateY(-50%)', display: 'flex', gap: 2, ...(showTools ? {} : { opacity: 0, pointerEvents: 'none' as const }) }}>
                  <button
                    ref={editedId.current === cat.id ? editFocus.buttonRef : undefined}
                    tabIndex={showTools ? 0 : -1}
                    onClick={(e) => startEdit(cat, e)}
                    title="名前・色・説明を編集"
                    aria-label={`${cat.name}を編集`}
                    style={iconBtn('var(--slate-700)', 'var(--slate-400)')}
                  >
                    ✏
                  </button>
                  <button
                    tabIndex={showTools ? 0 : -1}
                    onClick={(e) => { e.stopPropagation(); void onDelete(cat) }}
                    title="カテゴリを削除（タスクは消えず「未分類」になります）"
                    aria-label={`${cat.name}を削除`}
                    style={iconBtn('var(--red-900)', 'var(--red-500)')}
                  >
                    🗑
                  </button>
                </div>
              </div>
            )}
          </div>
          )
        })}
      </div>

      {adding ? (
        <form onSubmit={handleAdd} style={{ padding: '8px 12px', borderTop: '1px solid var(--slate-800)' }}>
          <input
            ref={addFocus.inputRef}
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="カテゴリ名"
            style={inputStyle}
            onKeyDown={(e) => e.key === 'Escape' && setAdding(false)}
          />
          <div style={{ display: 'flex', gap: 4, margin: '6px 0' }}>
            {CATEGORY_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setNewColor(c)}
                aria-label={`色 ${c}`}
                aria-pressed={newColor === c}
                style={{
                  width: 18, height: 18, borderRadius: '50%', background: c, border: `2px solid ${newColor === c ? 'var(--white)' : 'transparent'}`,
                  cursor: 'pointer', padding: 0
                }}
              />
            ))}
          </div>
          {errorLine('add')}
          <div style={{ display: 'flex', gap: 4 }}>
            <button type="submit" disabled={Boolean(saving)} style={btnStyle('var(--blue-600)')}>追加</button>
            <button type="button" onClick={() => setAdding(false)} aria-label="追加をやめる" title="追加をやめる" style={btnStyle('var(--slate-700)')}>×</button>
          </div>
        </form>
      ) : (
        <button
          ref={addFocus.buttonRef}
          onClick={() => { setFormError(null); setAdding(true) }}
          style={{
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            width: 'calc(100% - 16px)', margin: '8px', padding: '7px',
            background: 'var(--slate-800)', border: '1px dashed var(--slate-700)',
            borderRadius: 6, color: 'var(--indigo-300)', cursor: 'pointer',
            fontSize: 'var(--font-control)', fontWeight: 'bold'
          }}
        >
          + カテゴリ追加
        </button>
      )}
    </div>
  )
}

function itemStyle(active: boolean): React.CSSProperties {
  return {
    display: 'flex', alignItems: 'center', width: '100%', padding: '8px 12px',
    background: active ? 'var(--slate-800)' : 'transparent', border: 'none', borderRadius: 6,
    color: active ? 'var(--slate-200)' : 'var(--slate-400)', cursor: 'pointer', textAlign: 'left',
    fontSize: 'var(--font-control)', transition: 'background 0.15s'
  }
}

function iconBtn(bg: string, color: string): React.CSSProperties {
  return {
    background: bg, border: 'none', borderRadius: 4,
    color, cursor: 'pointer', fontSize: 'var(--font-caption)',
    padding: '2px 5px', lineHeight: 1
  }
}

const inputStyle: React.CSSProperties = {
  width: '100%', padding: '6px 8px', background: 'var(--slate-900)',
  border: '1px solid var(--slate-700)', borderRadius: 6, color: 'var(--slate-200)',
  fontSize: 'var(--font-control)', outline: 'none', marginBottom: 4, boxSizing: 'border-box'
}

function btnStyle(bg: string): React.CSSProperties {
  return {
    flex: 1, padding: '4px 8px', background: bg, border: 'none',
    borderRadius: 6, color: textOnFill(bg), cursor: 'pointer', fontSize: 'var(--font-note)'
  }
}
