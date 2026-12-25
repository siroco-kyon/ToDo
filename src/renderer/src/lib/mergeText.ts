// 2人が同じ文から書き足した文を、行ごとに1つにまとめる（React 非依存）

/** 行が多すぎて細かく比べない境目（行数の積） */
const MAX_COMPARED = 1_000_000

/** 変わらずに残っている行（もとの行番号 → 新しい行番号） */
function keptLines(from: string[], to: string[]): Map<number, number> {
  const kept = new Map<number, number>()
  let start = 0
  while (start < from.length && start < to.length && from[start] === to[start]) kept.set(start, start++)
  let [fromEnd, toEnd] = [from.length, to.length]
  while (fromEnd > start && toEnd > start && from[fromEnd - 1] === to[toEnd - 1]) kept.set(--fromEnd, --toEnd)
  const [rows, columns] = [fromEnd - start, toEnd - start]
  if (rows * columns > MAX_COMPARED) return kept
  // 最長共通部分列
  const length = Array.from({ length: rows + 1 }, () => new Uint32Array(columns + 1))
  const same = (row: number, column: number): boolean => from[start + row] === to[start + column]
  for (let row = rows - 1; row >= 0; row -= 1) {
    for (let column = columns - 1; column >= 0; column -= 1) {
      length[row][column] = same(row, column) ? length[row + 1][column + 1] + 1 : Math.max(length[row + 1][column], length[row][column + 1])
    }
  }
  let [row, column] = [0, 0]
  while (row < rows && column < columns) {
    if (same(row, column)) kept.set(start + row++, start + column++)
    else if (length[row + 1][column] >= length[row][column + 1]) row += 1
    else column += 1
  }
  return kept
}

const sameLines = (a: string[], b: string[]): boolean => a.length === b.length && a.every((line, index) => line === b[index])

/** 変わった所を1つにまとめる。base は書き始めたときの行 */
function mergePart(base: string[], theirs: string[], mine: string[]): string[] {
  // 片方だけが書き換えた所は、書き換えた方を使う。消しただけの行は残す
  if (sameLines(theirs, mine) || sameLines(mine, base)) return theirs.length > 0 ? theirs : mine
  if (sameLines(theirs, base)) return mine.length > 0 ? mine : theirs
  // どちらも書き換えた所は、相手の行に自分の行を続ける。もう片方が書き直した前の行と、同じ行は重ねない
  const rewritten = (lines: string[]): string[] => lines.length > 0 ? base.filter((line) => !lines.includes(line)) : []
  const [byMine, byTheirs] = [rewritten(mine), rewritten(theirs)]
  return [
    ...theirs.filter((line) => !byMine.includes(line)),
    ...mine.filter((line) => !byTheirs.includes(line) && !theirs.includes(line))
  ]
}

/** base から theirs と mine に分かれた文を、どちらが書いた行も残して1つにする */
export function mergeText(base: string, theirs: string, mine: string): string {
  if (theirs.includes(mine)) return theirs
  if (mine.includes(theirs)) return mine
  const [baseLines, theirLines, myLines] = [base, theirs, mine].map((text) => text.split('\n'))
  const [inTheirs, inMine] = [keptLines(baseLines, theirLines), keptLines(baseLines, myLines)]
  const merged: string[] = []
  let [baseFrom, theirFrom, myFrom] = [0, 0, 0]
  for (let index = 0; index <= baseLines.length; index += 1) {
    const last = index === baseLines.length
    const theirTo = last ? theirLines.length : inTheirs.get(index)
    const myTo = last ? myLines.length : inMine.get(index)
    if (theirTo == null || myTo == null) continue
    merged.push(...mergePart(baseLines.slice(baseFrom, index), theirLines.slice(theirFrom, theirTo), myLines.slice(myFrom, myTo)))
    if (!last) merged.push(baseLines[index])
    ;[baseFrom, theirFrom, myFrom] = [index + 1, theirTo + 1, myTo + 1]
  }
  return merged.join('\n')
}
