import type { MeetingNote, MeetingNoteResult, MeetingRecord } from '../../../../server/src/shared/meetings'
import { mergeText } from './mergeText'

// 定例のメモの保存（React 非依存）。入力が止まったら保存し、保存し終えるまでは端末に控えを残す。
// 担当者ごとに版を持ち、ほかの人が先に書き換えていたら、上書きせずに両方の文を見せて選んでもらう

const SAVE_DELAY_MS = 1500
/** 書き続けているあいだも、この間隔では保存する（ほかの人の画面に出て、書いている途中で「残さずに終える」を押されにくくなる） */
const MAX_WAIT_MS = 5000

export interface MeetingNoteDraft {
  body: string
  /** 書き始めたときに見ていた文と、その版 */
  base: string
  version: number
}

/** 保存し終えていない文の控え（担当者ごと） */
export interface MeetingDraftStorage {
  read: () => Record<string, MeetingNoteDraft>
  write: (memberId: string, draft: MeetingNoteDraft | null) => void
}

export interface MeetingNoteView {
  body: string
  /** waiting: 入力が止まるのを待っている。conflict: ほかの人が先に書き換えていて、どちらを残すか選んでもらう */
  status: 'saved' | 'waiting' | 'saving' | 'failed' | 'conflict'
  /** サーバーにあるメモ。まだなければ null */
  saved: MeetingNote | null
  /** conflict のときの、先に保存されていた文 */
  theirs: MeetingNote | null
  /** failed のときの理由 */
  error: string | null
  /** サーバーが受け付けなかった（長すぎる・記録が削除された）。送り直しても保存できない */
  refused: boolean
}

interface Entry {
  saved: MeetingNote | null
  draft: MeetingNoteDraft | null
  theirs: MeetingNote | null
  saving: Promise<boolean> | null
  error: string | null
  refused: boolean
  /** 送ったが、返事がなく、保存されたか分からない文 */
  unanswered: string[]
  timer: ReturnType<typeof setTimeout> | undefined
  /** 保存を待ち始めた時刻 */
  waitingSince: number | null
}

/** サーバーが受け付けなかったときの返事か（つながらない・混んでいるときは、送り直せば保存できる） */
function isRefused(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status
  return status === 400 || status === 404
}

export class MeetingNoteStore {
  private readonly entries = new Map<string, Entry>()
  private readonly listeners = new Set<() => void>()
  private revision = 0
  private mergesConflicts = false

  constructor(
    private readonly send: (memberId: string, body: string, version: number) => Promise<MeetingNoteResult>,
    private readonly storage: MeetingDraftStorage
  ) {
    for (const [memberId, draft] of Object.entries(storage.read())) this.entry(memberId).draft = draft
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getRevision = (): number => this.revision

  view(memberId: string): MeetingNoteView {
    const entry = this.entries.get(memberId)
    if (!entry) return { body: '', status: 'saved', saved: null, theirs: null, error: null, refused: false }
    const { saved, draft, theirs, saving, error, refused } = entry
    return {
      body: draft?.body ?? saved?.body ?? '', saved, theirs, error, refused,
      status: !draft ? 'saved' : theirs ? 'conflict' : saving ? 'saving' : error ? 'failed' : 'waiting'
    }
  }

  /** 保存し終えていない担当者 */
  unsaved(): string[] {
    return [...this.entries].filter(([, entry]) => entry.draft).map(([memberId]) => memberId)
  }

  /**
   * サーバーの内容を取り込む。書きかけの文には触らない（保存するときに、先に書き換えられていたか分かる）。
   * mergesConflicts は、画面を出さずに送るとき。選んでもらう場面がないので、ぶつかったら両方の文を残す
   */
  receive(notes: MeetingNote[], mergesConflicts = false): void {
    this.mergesConflicts = mergesConflicts
    for (const note of notes) this.accept(this.entry(note.member_id), note)
    this.emit()
    // 前に保存できなかった文（控えから戻したもの・つながらなかったあいだに書いたもの）を送り直す。受け付けられなかった文は、直すまで送らない
    for (const [memberId, entry] of this.entries) if (entry.draft && entry.timer === undefined && !entry.refused) void this.save(memberId)
  }

  edit(memberId: string, body: string): void {
    const entry = this.entry(memberId)
    const { base, version } = entry.draft ?? { base: entry.saved?.body ?? '', version: entry.saved?.version ?? 0 }
    // 打ち直して元の文に戻ったら、保存するものはない
    const unchanged = !entry.saving && !entry.theirs && version === (entry.saved?.version ?? 0) && body === (entry.saved?.body ?? '')
    this.setDraft(memberId, entry, unchanged ? null : { body, base, version })
    entry.error = null
    entry.refused = false
    this.schedule(memberId, entry)
    this.emit()
  }

  /** ほかの人の文とぶつかったときに、残す文を選ぶ */
  resolve(memberId: string, choice: 'theirs' | 'mine' | 'both'): void {
    const entry = this.entry(memberId)
    const { theirs, draft } = entry
    if (!theirs || !draft) return
    entry.theirs = null
    const body = choice === 'theirs' ? theirs.body : choice === 'mine' ? draft.body : mergeText(draft.base, theirs.body, draft.body)
    this.continueFrom(memberId, entry, theirs, body)
    this.emit()
    if (entry.draft) void this.save(memberId)
  }

  /** 入力が止まるのを待たずに保存し終える。保存できなかった担当者を返す */
  async flush(): Promise<string[]> {
    await Promise.all([...this.entries].map(async ([memberId, entry]) => {
      while (entry.draft) if (!(await this.save(memberId)) && !entry.saving) return
    }))
    return this.unsaved()
  }

  /** 保存する。続けて書いた分は残る（true なら、送った分は保存できた） */
  save(memberId: string): Promise<boolean> {
    const entry = this.entry(memberId)
    if (entry.saving) return entry.saving
    if (!entry.draft) return Promise.resolve(true)
    if (entry.theirs) return Promise.resolve(false)
    clearTimeout(entry.timer)
    entry.timer = undefined
    entry.waitingSince = null
    entry.saving = this.run(memberId, entry, entry.draft)
    this.emit()
    return entry.saving
  }

  private async run(memberId: string, entry: Entry, sent: MeetingNoteDraft): Promise<boolean> {
    let ok = false
    try {
      const { note, conflict } = await this.send(memberId, sent.body, sent.version)
      entry.error = null
      entry.refused = false
      // 前に送って返事がなかった文が届いていただけなら、ほかの人の書き換えではない。その続きとして送り直す
      ok = !conflict || entry.unanswered.includes(note.body)
      entry.unanswered = []
      this.accept(entry, note)
      if (entry.draft) {
        if (ok) this.continueFrom(memberId, entry, note, entry.draft.body)
        else entry.theirs = note
      }
    } catch (error) {
      entry.unanswered.push(sent.body)
      entry.error = error instanceof Error ? error.message : '保存できませんでした'
      entry.refused = isRefused(error)
    }
    entry.saving = null
    if (entry.theirs && this.mergesConflicts) this.resolve(memberId, 'both')
    else if (ok) this.schedule(memberId, entry)
    this.emit()
    return ok
  }

  private accept(entry: Entry, note: MeetingNote): void {
    if (note.version <= (entry.saved?.version ?? 0)) return
    entry.saved = note
    if (entry.theirs) entry.theirs = note
    // 保存できたのに返事が届かなかった文は、読み直しで届く。続きを書いていれば、その続きとして送る
    if (entry.draft && !entry.saving && (entry.draft.body === note.body || entry.unanswered.includes(note.body))) {
      entry.theirs = null
      entry.unanswered = []
      this.continueFrom(note.member_id, entry, note, entry.draft.body)
    }
  }

  /** サーバーにある文（note）の続きとして、body を保存待ちにする。同じ文なら、保存し終えたことにする */
  private continueFrom(memberId: string, entry: Entry, note: MeetingNote, body: string): void {
    this.setDraft(memberId, entry, body === note.body ? null : { body, base: note.body, version: note.version })
  }

  private schedule(memberId: string, entry: Entry): void {
    clearTimeout(entry.timer)
    entry.timer = undefined
    if (!entry.draft || entry.theirs || entry.saving) return
    entry.waitingSince ??= Date.now()
    const delay = Math.min(SAVE_DELAY_MS, Math.max(0, entry.waitingSince + MAX_WAIT_MS - Date.now()))
    entry.timer = setTimeout(() => { entry.timer = undefined; void this.save(memberId) }, delay)
  }

  private setDraft(memberId: string, entry: Entry, draft: MeetingNoteDraft | null): void {
    entry.draft = draft
    if (!draft) {
      entry.error = null
      entry.refused = false
      entry.waitingSince = null
      clearTimeout(entry.timer)
      entry.timer = undefined
    }
    this.storage.write(memberId, draft)
  }

  private entry(memberId: string): Entry {
    let entry = this.entries.get(memberId)
    if (!entry) this.entries.set(memberId, entry = { saved: null, draft: null, theirs: null, saving: null, error: null, refused: false, unanswered: [], timer: undefined, waitingSince: null })
    return entry
  }

  private emit(): void {
    this.revision += 1
    for (const listener of [...this.listeners]) listener()
  }
}

const DRAFT_PREFIX = 'hakobi-meeting-note:'

/** 端末に残す控え。キーの担当者は最後に置く（担当者の ID に「:」が入っていても読める） */
export function meetingDraftStorage(userId: string, meetingId: string): MeetingDraftStorage {
  const prefix = `${DRAFT_PREFIX}${userId}:${meetingId}:`
  return {
    read: () => {
      const drafts: Record<string, MeetingNoteDraft> = {}
      for (const key of Object.keys(window.localStorage)) {
        if (!key.startsWith(prefix)) continue
        try {
          const draft = JSON.parse(window.localStorage.getItem(key) ?? 'null') as MeetingNoteDraft | null
          if (draft && typeof draft.body === 'string' && typeof draft.base === 'string' && Number.isInteger(draft.version)) drafts[key.slice(prefix.length)] = draft
        } catch { /* 読めない控えは使わない */ }
      }
      return drafts
    },
    write: (memberId, draft) => {
      try {
        if (draft) window.localStorage.setItem(prefix + memberId, JSON.stringify(draft))
        else window.localStorage.removeItem(prefix + memberId)
      } catch { /* 控えを残せなくても、保存はする */ }
    }
  }
}

/** 控えが残っている定例 */
export function meetingsWithDrafts(userId: string): string[] {
  const prefix = `${DRAFT_PREFIX}${userId}:`
  return [...new Set(Object.keys(window.localStorage).filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length).split(':')[0]))]
}

/** 終わった定例の記録を読む。なくなっていれば（残さずに終わった・削除された）null、つながらなければ失敗する */
export async function readMeeting(meetingId: string): Promise<MeetingRecord | null> {
  try {
    return await window.api.meetingGet(meetingId)
  } catch (error) {
    if ((await window.api.meetingList()).some((meeting) => meeting.id === meetingId)) throw error
    return null
  }
}

/** 送れなかった文。forget を呼ぶまで、端末の控えは残る */
export interface LostNotes {
  text: string
  reason: string
  forget: () => void
}

/**
 * 保存できずに残っていた文を送る（つながらないまま終わったときなど）。いま見ている定例（viewingIds）の分は、その画面が送る。
 * 残さずに終わった定例は、文が届くと記録に戻る。
 * サーバーが受け付けなかった文（記録が削除された・長すぎる）があれば返す
 */
export async function sendLeftNotes(userId: string, viewingIds: Array<string | null | undefined>): Promise<LostNotes | null> {
  const lost: Array<{ body: string; reason: string; forget: () => void }> = []
  for (const meetingId of meetingsWithDrafts(userId)) {
    if (viewingIds.includes(meetingId)) continue
    const storage = meetingDraftStorage(userId, meetingId)
    const store = new MeetingNoteStore((memberId, body, version) => window.api.meetingSaveNote(meetingId, { memberId, body, version }), storage)
    const record = await readMeeting(meetingId).catch(() => undefined)
    if (record === undefined) continue
    store.receive(record?.notes ?? [], true)
    for (const memberId of await store.flush()) {
      const { body, error, refused } = store.view(memberId)
      const forget = (): void => storage.write(memberId, null)
      if (!refused) continue
      if (body.trim()) lost.push({ body: body.trim(), reason: error ?? '', forget })
      else forget()
    }
  }
  if (lost.length === 0) return null
  return {
    text: lost.map(({ body }) => body).join('\n\n'),
    reason: [...new Set(lost.map(({ reason }) => reason))].join('・'),
    forget: () => { for (const note of lost) note.forget() }
  }
}
