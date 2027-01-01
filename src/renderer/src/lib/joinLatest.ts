/** ほかの読み直しを待つ長さ（ミリ秒）。1件だけ応答が遅いときに、次の保存まで止めない */
const PATIENCE = 3000

/**
 * 重なった読み直しは、いちばん新しい分だけを画面に出す。追い越された側も、新しい分が終わるまで待つ。
 * 先に戻ると、続けて直した次の変更を、古い値と比べて送ってしまう。新しい分の失敗は、それを始めた側が知らせる
 */
export async function joinLatest(latest: { current?: Promise<void> }, load: () => Promise<void>, patience = PATIENCE): Promise<void> {
  let last = latest.current = load()
  await last
  while (latest.current && latest.current !== last) {
    last = latest.current
    let timer: ReturnType<typeof setTimeout> | undefined
    const tooSlow = await Promise.race([
      last.then(() => false, () => false),
      new Promise<boolean>((resolve) => { timer = setTimeout(resolve, patience, true) })
    ])
    clearTimeout(timer)
    if (tooSlow) return
  }
}
