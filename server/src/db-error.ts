const JAPANESE = /[\u3040-\u30ff\u4e00-\u9fff]/

/** SQLite の英語のエラーは、画面にそのまま出さずに、次にすることが分かる文に替える。ほかのエラーは null */
export function databaseErrorMessage(error: unknown): string | null {
  const { code, message } = error as { code?: unknown; message?: unknown } ?? {}
  if (typeof code !== 'string' || !code.startsWith('SQLITE_') || JAPANESE.test(String(message))) return null
  if (code === 'SQLITE_CONSTRAINT_FOREIGNKEY') return '選んだカテゴリやメンバーなどが見つかりません。画面を読み直して選び直してください'
  if (code.startsWith('SQLITE_BUSY') || code.startsWith('SQLITE_LOCKED')) return 'サーバーが混み合っていて保存できませんでした。少し待ってからやり直してください'
  if (code.startsWith('SQLITE_CONSTRAINT')) return '入力した内容では保存できませんでした。画面を読み直してやり直してください'
  return 'サーバーのデータを読み書きできませんでした。少し待ってからやり直し、続くときは管理者に知らせてください'
}
