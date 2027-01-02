// 検索の文字のそろえ方（画面の検索と、サーバーの「記録」の検索で共通）。
// 全角・半角、大文字・小文字、ひらがな・カタカナをそろえ、空白で区切った語をすべて含むものを当たりとする

export const normalizeText = (value: string): string => value.normalize('NFKC').toLowerCase()

/** 検索でだけ使うそろえ方。カタカナもひらがなにする（1文字ずつ替えるので、文字数は normalizeText と同じ） */
export const searchText = (value: string): string => normalizeText(value).replace(/[ァ-ヶ]/g, (letter) => String.fromCharCode(letter.charCodeAt(0) - 0x60))

export const searchTerms = (query: string): string[] => searchText(query).split(/\s+/).filter(Boolean)

/** normalized は searchText を通した文字列 */
export const hasTerms = (normalized: string, terms: readonly string[]): boolean => terms.every((term) => normalized.includes(term))
