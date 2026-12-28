import type { UrlView } from './urlState'

// 上のタブと、その中で切り替える画面の対応。React に依存しない。
// 画面の種類（view）と URL は変えずに、上のタブだけをまとめている。
//   今日 = 自分の予定・ToDoリスト・作業時間、報告 = 定例で見る報告とメンバーの状況

export type CenterView = UrlView

/** 画面の名前。「← 〇〇へ戻る」・Ctrl+K・読み上げで使う */
export const VIEW_LABELS: Record<CenterView, string> = {
  detail: 'タスクの詳細',
  overview: '概要',
  gantt: 'ガント',
  kanban: 'カンバン',
  plan: '今日の予定',
  todo: 'ToDoリスト',
  log: '作業時間',
  progress: '進捗',
  report: '報告',
  team: 'メンバー'
}

/** タブの中の切り替えに出す名前（タブの名前と重なる言葉を省く） */
const SWITCH_LABELS: Partial<Record<CenterView, string>> = { plan: '予定' }

export interface ViewTab {
  key: string
  label: string
  /** 何をする画面かをホバーで出す */
  description: string
  /** このタブの中の画面。1つ目を最初に開く */
  views: readonly CenterView[]
}

const GANTT: ViewTab = { key: 'gantt', label: 'ガント', description: '開始日から期限までを横棒で表示します。バーをドラッグすると日程を変えられます', views: ['gantt'] }
const KANBAN: ViewTab = { key: 'kanban', label: 'カンバン', description: '未着手・進行中・保留中・完了の列に分けて表示します。カードを動かすと状態を変えられます', views: ['kanban'] }
const progressTab = (multiUser: boolean): ViewTab => ({ key: 'progress', label: '進捗', description: `${multiUser ? 'みんなの進捗ログ' : '進捗ログ'}とつぶやきを新しい順に読めます。投稿・返信・いいねもできます`, views: ['progress'] })
const REPORT_DESCRIPTION = '定例ミーティング用に、タスクごとの進み具合と報告の有無を並べて表示します'
const TEAM_DESCRIPTION = '誰が何を計測中か、期限超過・期限が近いタスク、メンバーごとの件数を表示します'

/** 上に並べるタブ。classic は、まとめる前の並び（しばらくのあいだ戻せるようにしている） */
export function viewTabs(multiUser: boolean, classic = false): ViewTab[] {
  if (classic) {
    return [
      GANTT,
      KANBAN,
      ...(multiUser ? [{ key: 'team', label: 'チーム', description: TEAM_DESCRIPTION, views: ['team'] } satisfies ViewTab] : []),
      progressTab(multiUser),
      { key: 'report', label: '報告', description: REPORT_DESCRIPTION, views: ['report'] },
      { key: 'plan', label: '計画', description: '「今日のToDo」と予定を確かめて、時間割に並べます', views: ['plan'] },
      { key: 'todo', label: 'ToDo', description: 'リストごとに項目を追加・チェックできます。今日の分は「予定」の「今日のToDo」にも出ます', views: ['todo'] },
      { key: 'log', label: '記録', description: 'タイマーで計測した作業時間を表示します', views: ['log'] }
    ]
  }
  return [
    GANTT,
    KANBAN,
    { key: 'today', label: '今日', description: '「今日のToDo」と予定を確かめて、時間割に並べます。ToDoリストと、計った作業時間もここです', views: ['plan', 'todo', 'log'] },
    progressTab(multiUser),
    {
      key: 'report',
      label: '報告',
      description: multiUser ? `${REPORT_DESCRIPTION}。メンバーごとの状況もここです` : REPORT_DESCRIPTION,
      views: multiUser ? ['report', 'team'] : ['report']
    }
  ]
}

export function tabOf(tabs: readonly ViewTab[], view: CenterView): ViewTab | null {
  return tabs.find((tab) => tab.views.includes(view)) ?? null
}

/** タブを押したときに開く画面。そのタブで最後に見ていた画面があれば、それ */
export function viewToOpen(tab: ViewTab, lastViews: Readonly<Record<string, CenterView>>): CenterView {
  const last = lastViews[tab.key]
  return last && tab.views.includes(last) ? last : tab.views[0]
}

/** タブの中の切り替えに並べる画面。1つしかないタブ・どのタブにもない画面では空 */
export function viewChoices(tabs: readonly ViewTab[], view: CenterView): Array<{ view: CenterView; label: string }> {
  const views = tabOf(tabs, view)?.views ?? []
  return views.length < 2 ? [] : views.map((item) => ({ view: item, label: SWITCH_LABELS[item] ?? VIEW_LABELS[item] }))
}

// ─── 起動したときに開く画面（端末ごと） ───────────────────────

export const START_VIEW_KEY = 'hakobi-start-view'
/** 設定で選べる画面 */
export const START_VIEWS = ['gantt', 'plan'] as const
export type StartView = typeof START_VIEWS[number]

export function parseStartView(raw: string | null): StartView {
  return (START_VIEWS as readonly string[]).includes(raw ?? '') ? raw as StartView : 'gantt'
}
