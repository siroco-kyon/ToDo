import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Category, PublicUser } from '../types'
import { assigneeFilterLabel } from '../lib/assigneeFilter'
import { ganttStatesLabel } from '../lib/ganttStates'
import {
  makeGanttCounter, parseSavedGanttFilters, resolveGanttFilter, saveGanttFilter,
  type GanttFilters, type GanttPreview, type SavedGanttFilter
} from '../lib/savedGanttFilters'
import { HeaderDisclosure } from './HeaderPopover'

interface Props {
  viewer?: string | null
  users: PublicUser[]
  categories: Category[]
  current: GanttFilters
  preview: GanttPreview
  ready: boolean
  onApply: (filters: GanttFilters) => void
  onRestore?: () => void
}

/** 開いたときだけ読み出す。名前の入力中も、別の窓で追加した条件を上書きしない。 */
export function SavedGanttFilters({ viewer, users, categories, current, preview, ready, onApply, onRestore }: Props): React.JSX.Element {
  const key = 'hakobi-focus:' + (viewer ?? 'local')
  const read = (): SavedGanttFilter[] => parseSavedGanttFilters(localStorage.getItem(key))
  const [saved, setSaved] = useState<SavedGanttFilter[]>(() => {
    try { return read() } catch { return [] }
  })
  const [message, setMessage] = useState('')
  const focusAfterSave = useRef(false)
  const lastButton = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (!focusAfterSave.current) return
    focusAfterSave.current = false
    lastButton.current?.focus()
  }, [saved])
  useEffect(() => {
    const sync = (event: StorageEvent): void => {
      if (event.key === key || event.key === null) setSaved(parseSavedGanttFilters(event.newValue))
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [key])

  function change(row: SavedGanttFilter, remove = false): boolean {
    try {
      const latest = read()
      if (!remove && latest.some((item) => item.name === row.name)) {
        setSaved(latest)
        return false
      }
      const next = remove ? latest.filter((item) => item.name !== row.name) : [...latest, row]
      localStorage.setItem(key, JSON.stringify(next))
      setSaved(next)
      setMessage(remove ? '条件を削除しました' : '条件を保存しました')
      return true
    } catch {
      setMessage(remove ? '条件を削除できませんでした' : '条件を保存できませんでした')
      return false
    }
  }

  const userIds = users.map((user) => user.id)
  const categoryIds = categories.map((item) => item.id)
  const names = (ids: string[]): string => ids.map((id) => id === '' ? 'カテゴリなし' : categories.find((item) => item.id === id)?.name).join('・')
  const count = useMemo(() => makeGanttCounter(preview), [preview])
  const describe = (values: GanttFilters): string => [
    viewer && assigneeFilterLabel(values.assignee, (id) => users.find((user) => user.id === id)?.display_name, viewer),
    ganttStatesLabel(values.states) ?? '未完了', ...values.flags
  ].filter(Boolean).join(' / ')
  return (
    <section aria-label="保存した条件" className="hakobi-saved-filters">
      {(saved.length > 0 || onRestore) && (
        <div className="hakobi-saved-heading">
          <h2>保存した条件</h2>
          {onRestore && <button type="button" className="hakobi-head-button" data-pick="" onClick={onRestore}>直前の条件に戻す</button>}
        </div>
      )}
      {saved.map((row, index) => {
        const values = resolveGanttFilter(row, current, userIds, categoryIds)
        const summary = values ? [
          describe(values),
          row.focus.categoryIds === undefined ? 'カテゴリはそのまま' : names(values.categoryIds) || '全カテゴリ',
          row.focus.query === undefined ? '検索はそのまま' : values.query ? '「' + values.query + '」' : '検索なし'
        ].filter(Boolean).join(' / ') : '保存したカテゴリがなくなりました'
        return (
          <div className="hakobi-pick-row" key={row.name}>
            <button type="button" className="hakobi-saved-apply" data-pick="" disabled={!values} title={summary}
              ref={index === saved.length - 1 ? lastButton : undefined} onClick={() => values && onApply(values)}>
              <span>
                <strong>{row.name}</strong>
                {values && <small>{ready ? '日程あり ' + count(values) + '件' : '確認中'}</small>}
              </span>
              <small>{summary}</small>
            </button>
            <button type="button" className="hakobi-saved-delete" aria-label={row.name + 'を削除'} onClick={() => change(row, true)}>削除</button>
          </div>
        )
      })}
      {message && <small role="status">{message}</small>}
      {saved.length > 0 && <small>期間・遅れ・折りたたみを適用する前の件数です。カテゴリと検索はカンバン・報告にも反映されます。</small>}
      <HeaderDisclosure summary="今の条件に名前を付けて保存">
        {(close) => <SaveForm current={current} summary={describe(current)} count={ready ? count : undefined}
          categoryNames={names(current.categoryIds)} saved={saved} onSave={(row) => {
            if (!change(row)) return
            focusAfterSave.current = true
            close()
          }} />}
      </HeaderDisclosure>
    </section>
  )
}

function SaveForm({ current, summary, count, categoryNames, saved, onSave }: {
  current: GanttFilters
  summary: string
  count?: (filters: GanttFilters) => number
  categoryNames: string
  saved: SavedGanttFilter[]
  onSave: (row: SavedGanttFilter) => void
}): React.JSX.Element {
  const [name, setName] = useState('')
  const [includeCategory, setIncludeCategory] = useState(true)
  const [consentedQuery, setConsentedQuery] = useState('')
  const query = current.query.trim()
  const includeSearch = !!query && consentedQuery === query
  useEffect(() => { setConsentedQuery('') }, [query])
  const duplicate = saved.some((row) => row.name === name.trim())
  const form = useRef<HTMLFormElement>(null)
  useLayoutEffect(() => {
    if (form.current?.contains(document.activeElement)) form.current.scrollIntoView({ block: 'nearest' })
  }, [duplicate, includeCategory, includeSearch])
  const size = useMemo(() => count?.({
    ...current, categoryIds: includeCategory ? current.categoryIds : [], query: includeSearch ? query : ''
  }), [count, current, includeCategory, includeSearch, query])
  return (
    <form ref={form} className="hakobi-saved-form" onSubmit={(event) => {
      event.preventDefault()
      if (name.trim() && !duplicate) onSave(saveGanttFilter(name, current, includeCategory, includeSearch))
    }}>
      <small>この端末に保存する条件</small>
      <span>{summary}</span>
      {categoryNames && (
        <label className="hakobi-pick-label" title={categoryNames}>
          <input type="checkbox" checked={includeCategory} onChange={(event) => setIncludeCategory(event.target.checked)} />
          <span className="hakobi-pick-name">カテゴリを含める（{categoryNames}）</span>
        </label>
      )}
      {query && (
        <label className="hakobi-pick-label" title={query}>
          <input type="checkbox" checked={includeSearch} onChange={(event) => setConsentedQuery(event.target.checked ? query : '')} />
          <span className="hakobi-pick-name">検索語を含める「{query}」</span>
        </label>
      )}
      {((categoryNames && !includeCategory) || (query && !includeSearch)) && (
        <small>含めなかった条件は、呼び出すときに外れます。</small>
      )}
      <small aria-live="polite">{size === undefined ? '件数を確認中' : 'この条件で日程あり ' + size + '件'}</small>
      <div>
        <input autoFocus className="hakobi-filter-search" aria-label="条件の名前" placeholder="例: 朝の確認" value={name} onChange={(event) => setName(event.target.value)} />
        <button type="submit" className="hakobi-head-button" disabled={!name.trim() || duplicate}>保存</button>
      </div>
      {duplicate && <small role="alert">この名前は使われています。</small>}
    </form>
  )
}
