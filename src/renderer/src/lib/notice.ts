// 深い所の部品から、画面の知らせ（Toast）を出す（React に依存しない）。画面が showToast を登録しておく
type Show = (message: string, type?: 'success' | 'error' | 'info') => void

let host: Show | null = null

/** 外すための関数を返す */
export function registerNoticeHost(show: Show): () => void {
  host = show
  return () => { if (host === show) host = null }
}

export const showNotice: Show = (message, type) => host?.(message, type)
