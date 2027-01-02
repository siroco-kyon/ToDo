// 報告に出す進捗率（React 非依存）。画面・Markdown・CSV で同じ数にそろえる。

/** 完了したものは、進捗率を動かさずに完了にしても 100% として出す（ガント・概要と同じ） */
export function shownProgress(item: { progress: number; done: boolean }): number {
  return item.done ? 100 : item.progress
}

/** 期間の初めと終わりの進捗率。期間中に変わっていなければ null */
export interface PeriodProgress {
  progressStart: number | null
  progressEnd: number | null
}

/**
 * changes は期間中の進捗の変更（古い順）。終わりは今の値ではなく、期間中の最後の変更の値
 * （過去の期間を選んだとき、その後の変更と混ぜないため）。
 * completion は、期間の終わりまでに完了して、そのまま完了しているものだけに渡す
 */
export function periodProgress(
  changes: ReadonlyArray<{ old_value: string | null; new_value: string | null }>,
  completion: { progress: number; inPeriod: boolean } | null
): PeriodProgress {
  if (changes.length > 0) {
    return {
      progressStart: Number(changes[0].old_value ?? 0),
      progressEnd: completion ? 100 : Number(changes[changes.length - 1].new_value ?? 0)
    }
  }
  // 進捗率を動かさずに完了にしたときは、進捗の変更が残らない
  if (completion?.inPeriod && completion.progress < 100) return { progressStart: completion.progress, progressEnd: 100 }
  return { progressStart: null, progressEnd: null }
}
