/** 繰り返しは、細かい決まり（2週ごとなど）との組で1つの値。片方だけを照合すると、ほかの人が変えたもう片方を黙って消す */
const REPEAT = ['recurrence', 'recurrence_rule']

function comparable(key: string, value: unknown): unknown {
  if (key === 'co_assignee_ids' && Array.isArray(value)) return [...new Set(value)].sort()
  return value ?? null
}

/** 照合するときの1つの欄の値（繰り返しは組で1つ） */
function text(key: string, row: object): string {
  return JSON.stringify((REPEAT.includes(key) ? REPEAT : [key]).map((field) => comparable(field, (row as Record<string, unknown>)[field])))
}

/**
 * Keep untouched fields out of the request; compare edited fields with their original values.
 * current（今の値）を渡すと、もう書いた値と同じになっている欄も省く（保存の返事が途切れたあとなどに、自分の変更とぶつからないように）
 */
export function buildEditPatch<T extends object>(base: T, draft: T, current?: T): Partial<T> & { expected_values?: Record<string, unknown> } {
  const changed: Record<string, unknown> = {}
  const expected: Record<string, unknown> = {}
  for (const key of Object.keys(draft)) {
    if (key === 'id' || key === 'expected_values') continue
    if (text(key, base) === text(key, draft) || (current && text(key, current) === text(key, draft))) continue
    changed[key] = (draft as Record<string, unknown>)[key] ?? null
    expected[key] = comparable(key, (base as Record<string, unknown>)[key])
  }
  return Object.keys(changed).length ? { ...changed, expected_values: expected } as Partial<T> & { expected_values: Record<string, unknown> } : {}
}

/**
 * 保存の返事が途切れたあとに送り直すときの、変更前の値。今の値が前に送った値（sent）と同じ欄は、自分の保存が届いていたとみなして進める。
 * 違う値の欄は、ほかの人の変更かもしれないので進めない（送ってぶつかりを知らせる）
 */
export function baseAfterLostReply<T extends object>(base: T, sent: object, latest: object): T {
  const landed = Object.keys(sent).filter((key) => key in base && text(key, sent) === text(key, latest))
  return { ...base, ...Object.fromEntries(landed.map((key) => [key, (sent as Record<string, unknown>)[key]])) }
}
