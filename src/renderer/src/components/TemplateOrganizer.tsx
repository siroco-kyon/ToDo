import React, { useEffect, useRef, useState } from 'react'
import { deleteTodoTemplate, renameTodoTemplate, restoreTodoTemplate, templateContents, templateFailure, type RemovedTemplate, type TodoTemplate } from '../lib/taskEditorStorage'
import { FlowPanel } from './FlowPanel'
import './flow.css'

interface Props {
  userId: string | null
  templates: TodoTemplate[]
  /** 変えたあとに呼ぶ。名前を変えたら新しい名前、削除したら null、元に戻したら同じ名前を添える */
  onChange: (name: string, next: string | null) => void
  onClose: () => void
}

/** 保存したテンプレートの名前を変える・削除する。小窓のあいだは下の知らせを押せないので、削除はこの中で元に戻す */
export function TemplateOrganizer({ userId, templates, onChange, onClose }: Props): React.JSX.Element {
  /** 削除した順。最後の分から1つずつ元に戻せる */
  const [removed, setRemoved] = useState<RemovedTemplate[]>([])
  const last = removed[removed.length - 1]
  const [error, setError] = useState('')
  const undoRef = useRef<HTMLButtonElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  // 押したボタンは行ごと消えるので、次に押すボタンへ移す
  useEffect(() => { undoRef.current?.focus() }, [last])

  const remove = (name: string): void => {
    setError('')
    try {
      const entry = deleteTodoTemplate(userId, name)
      setRemoved((list) => [...list, entry])
      onChange(name, null)
    } catch (reason) { setError(templateFailure(reason)) }
  }
  const undo = (): void => {
    if (!last) return
    setError('')
    try {
      restoreTodoTemplate(userId, last)
      onChange(last.template.name, last.template.name)
      setRemoved((list) => list.slice(0, -1))
      // まだ戻せる分があれば、続けて押せるように「元に戻す」に残す
      if (removed.length === 1) window.setTimeout(() => listRef.current?.querySelectorAll('input')[last.index]?.focus(), 0)
    } catch (reason) { setError(templateFailure(reason)) }
  }
  return (
    <FlowPanel title="テンプレートの整理" close={onClose}>
      <p style={{ margin: '0 0 10px', color: 'var(--slate-400)' }}>
        この端末に保存されています。増やすときは、タスクの詳細の「⋯」から「テンプレートとして保存」を選びます。
      </p>
      {last && (
        <div className="flow-row" role="status">
          <span>「{last.template.name}」を削除しました</span>
          <button type="button" ref={undoRef} onClick={undo}>元に戻す</button>
        </div>
      )}
      {error && <p role="alert" style={{ color: 'var(--red-300)' }}>{error}</p>}
      {templates.length === 0 && <p>テンプレートはありません</p>}
      <ul ref={listRef} style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {templates.map((template, index) => (
          <TemplateRow
            key={index} template={template}
            onRename={(next) => { renameTodoTemplate(userId, template.name, next); onChange(template.name, next) }}
            onDelete={() => remove(template.name)}
          />
        ))}
      </ul>
    </FlowPanel>
  )
}

/** 名前は Enter か、欄を離れたときに保存する */
function TemplateRow({ template, onRename, onDelete }: { template: TodoTemplate; onRename: (next: string) => void; onDelete: () => void }): React.JSX.Element {
  const [name, setName] = useState(template.name)
  const [error, setError] = useState('')
  useEffect(() => { setName(template.name); setError('') }, [template.name])
  const save = (): void => {
    const next = name.trim()
    setError('')
    if (!next || next === template.name) { setName(template.name); return }
    try { onRename(next) } catch (reason) { setError(templateFailure(reason)) }
  }
  const contents = templateContents(template)
  return (
    <li style={{ margin: '8px 0' }}>
      <div className="flow-row" style={{ flexWrap: 'nowrap', margin: 0 }}>
        <input
          value={name} aria-label={`テンプレート「${template.name}」の名前`} aria-invalid={Boolean(error)} style={{ flex: 1 }}
          onChange={(event) => setName(event.target.value)}
          onBlur={save}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
            if (event.key === 'Enter') save()
            // 直しかけの名前だけを取り消し、小窓は閉じない
            else if (event.key === 'Escape' && name !== template.name) { event.preventDefault(); setName(template.name); setError('') }
          }}
        />
        {/* 削除すると上に知らせの行が出て、一覧が1行下がる。二度押しの2回目が、下がってきた別の行に当たらないようにする */}
        <button type="button" aria-label={`テンプレート「${template.name}」を削除`} style={{ flexShrink: 0 }} onClick={(event) => { if (event.detail < 2) onDelete() }}>削除</button>
      </div>
      {contents && <div style={{ color: 'var(--slate-400)', fontSize: 'var(--font-note)' }}>{contents}</div>}
      {error && <div role="alert" style={{ color: 'var(--red-300)' }}>{error}</div>}
    </li>
  )
}
