import { announceProgressDraftChanges } from './legacyProgressDrafts'

// 「まとめて報告」と詳細の進捗ログの欄は、同じ下書きを使う。片方で送っているあいだに、もう片方からも送ったり
// 書き足したりすると、同じ文が2件になったり書いた文が消えたりするので、送り終えるまで両方の欄を止める
const sendingKeys = new Set<string>()

export function isProgressDraftSending(key: string): boolean {
  return sendingKeys.has(key)
}

/** 送り始めるときに呼ぶ。送り終えたら、返した関数で外す */
export function lockProgressDrafts(keys: readonly string[]): () => void {
  keys.forEach((key) => sendingKeys.add(key))
  announceProgressDraftChanges([...keys])
  return () => {
    keys.forEach((key) => sendingKeys.delete(key))
    announceProgressDraftChanges([...keys])
  }
}
