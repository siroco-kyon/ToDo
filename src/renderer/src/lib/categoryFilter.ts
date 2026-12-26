// カテゴリの絞り込み（ガント・カンバン・タスク一覧で共通）の読み込み。React に依存しない。空文字は「カテゴリなし」

/** 以前のガントは、自分だけの絞り込みを持ち、「カテゴリなし」をこの名前で覚えていた */
const OLD_GANTT_NO_CATEGORY = '__uncategorized__'

/** 覚えた値を読む。まだ覚えていなければ、以前のガントの絞り込みを引き継ぐ。なくなったカテゴリは外す */
export function readCategoryFilter(stored: string | null, oldGanttSettings: string | null, categoryIds: readonly string[]): string[] {
  let values: unknown = null
  try {
    values = stored !== null
      ? JSON.parse(stored)
      : (JSON.parse(oldGanttSettings ?? 'null') as { selectedCategoryKeys?: unknown } | null)?.selectedCategoryKeys
  } catch { /* 読めなければ絞り込まない */ }
  if (!Array.isArray(values)) return []
  return keepKnownCategories(values.map((id) => id === OLD_GANTT_NO_CATEGORY ? '' : id), categoryIds)
}

/** なくなったカテゴリを外す。変わらなければ同じ配列を返す */
export function keepKnownCategories(filter: string[], categoryIds: readonly string[]): string[] {
  const known = [...new Set(filter)].filter((id) => id === '' || categoryIds.includes(id))
  return known.length === filter.length ? filter : known
}
