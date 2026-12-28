// 検索の文字のそろえ方（画面の検索と、サーバーの「記録」の検索で共通）。
// 全角・半角と大文字・小文字をそろえ、空白で区切った語をすべて含むものを当たりとする

export const normalizeText = (value: string): string => value.normalize('NFKC').toLowerCase()

export const searchTerms = (query: string): string[] => normalizeText(query).split(/\s+/).filter(Boolean)

/** normalized は normalizeText を通した文字列 */
export const hasTerms = (normalized: string, terms: readonly string[]): boolean => terms.every((term) => normalized.includes(term))
