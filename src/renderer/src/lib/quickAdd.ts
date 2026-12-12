import type { Todo } from '../types'
import { isActiveList } from './todoList'

export function splitTitles(value: string): string[] {
  return value.split(/\r\n?|\n/).map((line) => line.trim()).filter(Boolean)
}

/** 共有範囲が変わったリストは再選択してもらう。名前・本文は固定先に保存しない。 */
export function listTarget(list: Pick<Todo, 'id' | 'is_personal'>): string {
  return (list.is_personal ? 'personal:' : 'shared:') + list.id
}

/** localStorage は接続先（オリジン）ごと。個人版はユーザーなし。 */
export function pinnedListKey(userId: string | null): string {
  return userId ? 'quick-add-list:user:' + userId : 'quick-add-list:local'
}

export function canAppend(list: Todo, userId: string | null, teamView: boolean): boolean {
  if (!isActiveList(list) || list.status === 'on_hold') return false
  if (teamView && (list.is_personal || list.legacy_excluded)) return false
  if (list.personal_owner_id && list.personal_owner_id !== userId) return false
  return !(userId && list.is_personal && list.personal_owner_id !== userId)
}

export interface MailDraft {
  title: string
  text: string
  includeText: boolean
  link: string
}

/** 明示的に「1件」を選んだときだけ解釈する。宛先や引用を件名にしない。 */
export function makeMailDraft(value: string, teamView: boolean): MailDraft {
  const lines = splitTitles(value)
  const subject = /^(?:件名|subject)\s*[:：]\s*(.+)$/i
  const header = /^(?:差出人|送信者|送信日時|送信日|日時|宛先|送信先|件名|from|to|cc|bcc|sent|date|subject)\s*[:：]/i
  const content: string[] = []
  for (const line of lines) {
    if (/^(?:-{2,}\s*(?:original message|元のメッセージ)|--$)/i.test(line)) break
    if (!/^[>＞]/.test(line)) content.push(line)
  }
  const title = content.find((line) => subject.test(line))?.replace(subject, '$1')
    ?? content.find((line) => !header.test(line) && !/^https?:\/\//i.test(line)) ?? ''
  // 画面共有中は元の選択文を保持せず、説明に含めることもできない。
  return { title, text: teamView ? '' : value.trim(), includeText: false, link: '' }
}

export function mailDescription(draft: MailDraft): string {
  return [draft.includeText ? draft.text.trim() : '', draft.link.trim()].filter(Boolean).join('\n\n')
}

export function validMailLink(value: string): boolean {
  if (!value.trim()) return true
  if (!/^https?:\/\/\S+$/i.test(value.trim())) return false
  try {
    const url = new URL(value)
    return Boolean(url.hostname) && !url.username && !url.password
  } catch { return false }
}
