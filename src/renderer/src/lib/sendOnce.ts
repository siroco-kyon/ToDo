// 送信番号。応答が途切れた投稿・追加を、同じ内容で送り直したときに、サーバーが同じ1件と分かるようにする。
// 送れたら番号を捨てるので、同じ文をもう1件書くこともできる。

interface Pending { key: string; id: string; at: number }

const STORAGE_KEY = 'hakobi-send'
const LIMIT = 50
/** 届いていたのを見て書くのをやめたあと、次に書いた同じ文（「予定どおり」など）を前の1件とみなさないための期限 */
const KEEP_MS = 60 * 60_000

let pending: Pending[] | null = null
/** いま送っている番号。同じ名前を続けて2件足したときに、2件目まで同じ番号にしない */
const inFlight = new Set<string>()

function load(): Pending[] {
  if (pending) return pending
  try {
    const saved = JSON.parse(window.sessionStorage.getItem(STORAGE_KEY) ?? '[]') as unknown
    pending = Array.isArray(saved) ? saved.filter((item): item is Pending =>
      typeof item?.key === 'string' && typeof item.id === 'string' && typeof item.at === 'number') : []
  } catch { pending = [] }
  return pending
}

function save(next: Pending[]): void {
  pending = next.slice(-LIMIT)
  try { window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(pending)) } catch { /* 残せなくても、読み直すまでは覚えている */ }
}

/** LAN の HTTP でも使える送信番号 */
export function newSendId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** what は、だれが・何を・どこへ・どの文で。同じ what は、送れるまで同じ番号で送る */
export async function sendOnce<T>(what: readonly unknown[], send: (requestId: string) => Promise<T>): Promise<T> {
  const key = JSON.stringify(what)
  const since = Date.now() - KEEP_MS
  const kept = load().filter((item) => item.at > since)
  const found = kept.find((item) => item.key === key && !inFlight.has(item.id))
  const id = found?.id ?? newSendId()
  // 応答を待つあいだに読み直しても続けられるよう、送る前に控える
  if (!found) save([...kept, { key, id, at: Date.now() }])
  inFlight.add(id)
  try {
    const result = await send(id)
    save(load().filter((item) => item.id !== id))
    return result
  } catch (error) {
    const status = (error as { status?: unknown } | null)?.status
    // サーバーが断ったものは保存されていない。ログイン切れは、その前に送った分が届いているかもしれないので残す
    if (typeof status === 'number' && status >= 400 && status < 500 && status !== 401) save(load().filter((item) => item.id !== id))
    throw error
  } finally {
    inFlight.delete(id)
  }
}

/** 投稿できていたことをほかの方法で確かめたら、番号を捨てる（次に同じ文を書いたとき、前の1件とみなさない） */
export function forgetSend(what: readonly unknown[]): void {
  const key = JSON.stringify(what)
  if (load().some((item) => item.key === key)) save(load().filter((item) => item.key !== key))
}

/** 進捗ログの投稿。詳細・進捗・まとめて報告のどこから送り直しても同じ1件になる */
export const noteSend = (userId: string | null, todoId: string, body: string): unknown[] => [userId, 'note', todoId, body.trim()]
