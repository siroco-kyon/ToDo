// 消した投稿・返信（進捗ログ・つぶやき）を、知らせの「元に戻す」で戻す（React に依存しない。進捗タブ・報告タブ・詳細で共通）。
// 日時・返信・リアクションごと戻すので、投稿し直しはしない（server/src/shared/post-delete.ts）

type Show = (message: string, type?: 'success' | 'error', action?: { label?: string; run?: () => void; key: string; about: string }) => void

/** 削除を確かめる小窓の、説明の終わりに付ける文 */
export const RESTORE_HINT = '消したあとの知らせの「元に戻す」で戻せます。'

const EXCERPT = 15
/** 続けて消したときに、どの投稿の知らせか分かるように、本文の初めを入れる */
function excerpt(body: string): string {
  const letters = [...body.trim().replace(/\s+/g, ' ')]
  return letters.length > EXCERPT ? `${letters.slice(0, EXCERPT).join('')}…` : letters.join('')
}

interface Reply { id: string; body: string; replies: Reply[] }
/** 入れ子の返信の中から、1件の本文を探す */
export function replyBody(replies: Reply[], id: string): string {
  for (const reply of replies) {
    const body = reply.id === id ? reply.body : replyBody(reply.replies, id)
    if (body) return body
  }
  return ''
}

/** 消したことを知らせる。key を投稿ごとに分け、続けて消しても1件ずつ戻せるようにする。reload は、戻したあとの読み直し */
export function tellPostDeleted(id: string, kind: string, body: string, show: Show, reload: () => Promise<void>): void {
  const key = `delete-post:${id}`
  const name = body.trim() ? `${kind}「${excerpt(body)}」` : kind
  let running = false
  const restore = async (): Promise<void> => {
    if (running) return
    running = true
    try {
      const { gone } = await window.api.postRestore(id)
      if (gone) show(gone, 'error')
      else {
        await reload()
        show(`${name}を元に戻しました`, 'success', { key, about: key })
      }
    } catch (error) {
      // 通信の失敗や、返信先をまだ戻していないときは、もう一度押せるようにする（返信先を戻した知らせで消えないように、about を付ける）
      show(`${name}を元に戻せませんでした。${error instanceof Error ? error.message : ''}`, 'error', { label: 'もう一度', run: () => void restore(), key, about: key })
    } finally {
      running = false
    }
  }
  show(`${name}を削除しました`, 'success', { label: '元に戻す', run: () => void restore(), key, about: key })
}
