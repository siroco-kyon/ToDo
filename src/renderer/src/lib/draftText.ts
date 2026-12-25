/**
 * 投稿できたあとに、欄へ残す文。送っているあいだに書き足した分だけを残し、書き直していたときは全文を残す
 * （送った文は消えてよいが、送っていない文を黙って消さない）
 */
export function restAfterSent(current: string, sent: string): string {
  return current.startsWith(sent) ? current.slice(sent.length).replace(/^\s+/, '') : current
}
