import type { TaskReportRow } from '../components/ProgressReportModal'

export function taskReportSnapshotKey(userId: string | null): string {
  return `task-report-snapshot:v2:${userId ?? 'local'}`
}

export interface TaskReportSnapshot {
  version: 1
  from: string
  to: string
  showOnlyActiveTasks: boolean
  generatedAt: string
  rows: TaskReportRow[]
}

export function writeTaskReportSnapshot(userId: string | null, snapshot: TaskReportSnapshot): void {
  window.localStorage.setItem(taskReportSnapshotKey(userId), JSON.stringify(snapshot))
}

export function readTaskReportSnapshot(userId: string | null): TaskReportSnapshot | null {
  try {
    const raw = window.localStorage.getItem(taskReportSnapshotKey(userId))
    if (!raw) return null
    const parsed = JSON.parse(raw) as TaskReportSnapshot
    return parsed.version === 1 ? parsed : null
  } catch {
    return null
  }
}
