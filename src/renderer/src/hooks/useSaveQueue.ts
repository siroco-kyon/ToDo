import { useCallback, useEffect, useRef, useState } from 'react'

const unfinished = new Set<Promise<void>>()

/** 終わるまで待つ相手に入れる。順番待ちの外で送る保存（バーを動かした日程など）にも使う */
export function trackSave(saving: Promise<unknown>): void {
  const done = saving.then(() => undefined, () => undefined)
  unfinished.add(done)
  void done.then(() => unfinished.delete(done))
}

/**
 * 順番待ちの保存が終わるまで待つ。画面を移る前と、直したものを戻す前に使う（移ったあとでは、前の変更が入った日程をもとに次を送れない）。
 * サーバーから返事が来ないあいだ画面が動かなくならないように、limit ミリ秒で待つのをやめて false を返す
 */
export async function finishSaveQueues(limit = 5000): Promise<boolean> {
  if (!unfinished.size) return true
  const finish = async (): Promise<boolean> => {
    while (unfinished.size) await Promise.all(unfinished)
    return true
  }
  const finished = await Promise.race([finish(), new Promise<boolean>((resolve) => window.setTimeout(() => resolve(false), limit))])
  // 一度待ち切った分は、次からは待たない（返事が来ないあいだ、画面を移るたびに待たされる）
  if (!finished) unfinished.clear()
  return finished
}

/**
 * 保存を待たずに次の欄を直せるように、保存する分を打った順に1つずつ送る。
 * 1つ終わるたびに描き直し、前の変更が入った値をもとに次を送る（まとめて送ると、変わる前の日程と比べてしまう）。
 * save は失敗も自分で知らせ、投げない。paused のあいだは次を送らない（前の変更を戻している途中など）。
 */
export function useSaveQueue<T>(save: (item: T) => Promise<void>, paused = false): { waiting: T[]; enqueue: (item: T) => void } {
  const [waiting, setWaiting] = useState<T[]>([])
  // 描き直しを待たずに読む控え。送り終えた分をここから外すので、終わった瞬間に画面を離れても二度送らない
  const queue = useRef<T[]>([])
  const sending = useRef<Promise<void> | null>(null)
  const saveRef = useRef(save)
  const finish = useRef<(() => void) | null>(null)
  const update = useCallback((items: T[]) => {
    queue.current = items
    setWaiting(items)
    if (!items.length) {
      finish.current?.()
      finish.current = null
    } else if (!finish.current) {
      trackSave(new Promise<void>((resolve) => { finish.current = resolve }))
    }
  }, [])
  useEffect(() => {
    saveRef.current = save
    // 前の描画の分が、送り終えたあとに遅れて動くことがある。そこで送ると、同じ分を二度送る
    if (paused || sending.current || !waiting.length || waiting !== queue.current) return
    sending.current = save(waiting[0]).finally(() => {
      sending.current = null
      update(queue.current.slice(1))
    })
  })
  // ほかの画面へ移っても、残りを送り終える
  useEffect(() => () => {
    const rest = queue.current.slice(sending.current ? 1 : 0)
    void (async () => {
      await sending.current
      for (const item of rest) await saveRef.current(item)
      finish.current?.()
    })()
  }, [])
  const enqueue = useCallback((item: T) => update([...queue.current, item]), [update])
  return { waiting, enqueue }
}
