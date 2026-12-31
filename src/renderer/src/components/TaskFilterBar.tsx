import React from 'react'
import type { Category } from '../types'
import { HeaderPopover } from './HeaderPopover'
import { LineIcon } from './LineIcon'
import { moveBetweenRows } from './AssigneeFilterPicker'

/** ガントとカンバンの上の段に出す、共通の絞り込み（担当・カテゴリ・検索）。App が持つ状態を部品にして渡す */
export interface TaskFilterParts {
  /** ガントで条件を保存・復元するための値。アーカイブの表示設定は件数にだけ使う */
  categoryIds: string[]
  query: string
  showArchived: boolean
  apply: (categoryIds: string[], query: string) => void
  /** 担当の選択。個人用では null */
  assignee: React.ReactNode
  /** 「絞り込み」の枠の中の、検索とカテゴリの欄 */
  fields: React.ReactNode
  /** 効いている条件の短い名前（担当は含まない） */
  labels: string[]
  /** カテゴリと検索を外す（担当はそのまま） */
  clear: () => void
}

/** ガントとカンバンの「絞り込み」のボタンと枠。効いている条件があるときは名前と × を出す */
export function FilterPopover({ parts, labels = [], onClear, children }: {
  parts: TaskFilterParts
  /** 画面ごとに足す条件の名前と、外す処理 */
  labels?: string[]
  onClear?: () => void
  children?: () => React.ReactNode
}): React.JSX.Element {
  const all = [...parts.labels, ...labels]
  return (
    <span className="hakobi-head-pair">
      <HeaderPopover
        name={all.length > 0 ? `絞り込み: ${all.join('、')}` : '絞り込み'}
        title={all.length > 0 ? `絞り込み中: ${all.join('、')}` : 'カテゴリ・検索などで絞り込みます'}
        // 長い名前は途中で切る。残りの数は切らずに出す
        label={<><LineIcon name="filter" size="0.875rem" /><span className="hakobi-head-label">{all[0] ?? '絞り込み'}</span>{all.length > 1 && <span>ほか{all.length - 1}</span>}</>}
        active={all.length > 0}
        width={23}
      >
        {(close) => (
          <div
            className="hakobi-filter-fields"
            // 名前を押したら1つに決まるので閉じる（担当と同じ）。チェックと「期限超過」などは、続けて選べるように開いたまま
            onClick={(event) => { if ((event.target as Element).closest('[data-pick]')) close() }}
          >
            {parts.fields}{children?.()}
          </div>
        )}
      </HeaderPopover>
      {all.length > 0 && (
        <button
          type="button"
          className="hakobi-head-clear"
          aria-label="絞り込みを外す"
          title="絞り込みを外す（担当はそのまま）"
          onClick={(event) => {
            // × は消えるので、隣の「絞り込み」へフォーカスを移しておく
            event.currentTarget.parentElement?.querySelector<HTMLElement>('.hakobi-head-button')?.focus()
            parts.clear()
            onClear?.()
          }}
        >
          <LineIcon name="close" size="0.75rem" />
        </button>
      )}
    </span>
  )
}

/** 検索とカテゴリ。カテゴリは名前を押すとそれだけ、左のチェックで複数を選べる。空文字は「カテゴリなし」 */
export function TaskFilterFields({ query, onQueryChange, categories, categoryIds, onCategoryIdsChange }: {
  query: string
  onQueryChange: (value: string) => void
  categories: Category[]
  categoryIds: string[]
  onCategoryIdsChange: (value: string[]) => void
}): React.JSX.Element {
  const row = (id: string, name: string, color: string | null): React.JSX.Element => {
    const checked = categoryIds.includes(id)
    const only = checked && categoryIds.length === 1
    return (
      <div key={id || 'none'} className="hakobi-pick-row">
        <input type="checkbox" aria-label={`${name}も出す`} title="ほかのカテゴリと一緒に出す" checked={checked}
          onChange={() => onCategoryIdsChange(checked ? categoryIds.filter((value) => value !== id) : [...categoryIds, id])} />
        <button type="button" data-pick="" title={only ? 'すべてのカテゴリを出す' : `${name}だけを出す`} onClick={() => onCategoryIdsChange(only ? [] : [id])}>
          <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: 2, flexShrink: 0, background: color ?? 'transparent', border: color ? 'none' : '1px dashed var(--slate-500)' }} />
          <span>{name}</span>
        </button>
      </div>
    )
  }
  return (
    <>
      <input
        type="search"
        aria-label="タスクを検索"
        placeholder="タスク名・メモ・担当などで検索"
        data-first-focus=""
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        className="hakobi-filter-search"
      />
      {categories.length > 0 && (
        <section aria-label="カテゴリ">
          <h2>カテゴリ</h2>
          <div className="hakobi-pick-columns" onKeyDown={moveBetweenRows}>
            {categories.map((category) => row(category.id, category.name, category.color))}
            {row('', 'カテゴリなし', null)}
          </div>
        </section>
      )}
    </>
  )
}
