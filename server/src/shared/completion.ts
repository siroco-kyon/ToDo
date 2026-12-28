
/** 「元に戻す」で完了に戻すときの、前に完了した日時。日時として読めない・未来の値は使わない */
export function restoredCompletedAt(value: unknown, now: string): string | undefined {
  if (typeof value !== 'string') return undefined
  const time = Date.parse(value)
  return Number.isFinite(time) && time <= Date.parse(now) ? new Date(time).toISOString() : undefined
}

export function stopNoteOf(data: { stop_note?: unknown }): string | undefined {
  return typeof data.stop_note === 'string' && data.stop_note.trim() ? data.stop_note.trim() : undefined
}
