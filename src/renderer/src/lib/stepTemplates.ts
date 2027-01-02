// チェックリストの「自分のテンプレート」の保存（React に依存しない）。
export interface StepTemplate { name: string; titles: string[] }

const SETTING_KEY = 'workStepTemplates'

export async function readStepTemplates(): Promise<StepTemplate[]> {
  const value = await window.api.settingsGet(SETTING_KEY)
  if (!value) return []
  const parsed: unknown = JSON.parse(value)
  if (!Array.isArray(parsed) || !parsed.every((item) => typeof item?.name === 'string' && Array.isArray(item.titles)
    && item.titles.every((title: unknown) => typeof title === 'string'))) throw new Error('テンプレートを読み込めませんでした')
  return parsed
}

/** 別の窓で足したものを消さないよう、書く直前に読み直して、足す・消す1件だけを変える */
export async function changeStepTemplates(change: { add: StepTemplate } | { remove: StepTemplate }): Promise<StepTemplate[]> {
  const now = await readStepTemplates()
  let next = now
  if ('add' in change) {
    if (now.some((item) => item.name === change.add.name)) throw new Error(`「${change.add.name}」という名前のテンプレートは、もうあります`)
    next = [...now, change.add]
  } else {
    const index = now.findIndex((item) => JSON.stringify([item.name, item.titles]) === JSON.stringify([change.remove.name, change.remove.titles]))
    if (index < 0) return now
    next = now.filter((_, i) => i !== index)
  }
  await window.api.settingsSet(SETTING_KEY, JSON.stringify(next))
  return next
}
