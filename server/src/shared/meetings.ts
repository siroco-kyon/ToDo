// 定例の記録。サーバー版だけにあり、全員が同じ記録を読み書きする（個人用のメモはこれまでどおり端末に残す）

/** 特定の担当者に付かない、定例全体のメモの member_id */
export const MEETING_ALL = '*'

/** 担当者ごとのメモ。member_id はユーザーの ID（'' は未割り当て、'*' は全体） */
export interface MeetingNote {
  member_id: string
  /** 担当者の今の表示名。未割り当てと全体は null */
  member_name: string | null
  body: string
  /** 保存するたびに 1 ずつ増える。読んだ版を付けて保存し、先にほかの人が保存していたら保存しない */
  version: number
  updated_by_name: string | null
  updated_at: string
}

/** 定例で決まってタスクにしたもの。タスク名や進み具合は、記録ではなく今のタスクのもの */
export interface MeetingTask {
  todo_id: string
  member_id: string
  /** 担当者（member_id）の表示名。削除した人の名前も出せるように付ける */
  member_name: string | null
  title: string
  status: 'not_started' | 'active' | 'on_hold' | 'done' | 'archived'
  progress: number
  due_date: string | null
  /** 完了した時刻。完了してからアーカイブしたものにも入っている（済んだかどうかは status でなくこれで見る） */
  completed_at: string | null
  /** 完了しないままアーカイブした（取りやめた） */
  cancelled: boolean
  assignee_id: string | null
  assignee_name: string | null
  assignee_color: string | null
  /** 決めた定例を始めた時刻 */
  decided_at: string
}

export interface MeetingRecord {
  id: string
  started_at: string
  /** 進行中は null */
  ended_at: string | null
  started_by: string | null
  started_by_name: string | null
  notes: MeetingNote[]
  tasks: MeetingTask[]
}

export interface MeetingSummary {
  id: string
  started_at: string
  ended_at: string
  note_count: number
  task_count: number
}

export interface MeetingOverview {
  /** 進行中の定例 */
  current: MeetingRecord | null
  /** 最後に終わった定例 */
  previous: MeetingRecord | null
  /** 前回の宿題（前回決まったタスクと、それより前に決まってまだ終わっていないタスク） */
  homework: MeetingTask[]
}

export interface MeetingNoteResult {
  /** いまサーバーにあるメモ */
  note: MeetingNote
  /** ほかの人が先に書き換えていたので、保存しなかった */
  conflict: boolean
}
