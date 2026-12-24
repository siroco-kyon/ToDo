import { app } from 'electron'
import fs from 'fs'
import path from 'path'
import type { DesktopAway } from '../shared/desktop'

// 計測したまま席を離れた時間に気づくための記録。スリープ・画面のロック・PC を切っていた時間も、
// 「最後の操作から次の操作までの長い空き」として同じように見つかる。
// 時刻はすべてこの PC の時計（ミリ秒）。サーバーの時刻に直すのは画面側で行う。

export const AWAY_CHECK_MS = 15000
/** 計測を始めたクリックは、サーバーが記録する開始時刻より少し前になる */
const START_MARGIN_MS = 10000
const SAVE_STEP_MS = 60000
const MAX_GAPS = 5

export interface AwayTimer {
  userId: string
  start: number
}

export interface ActivityStore {
  read(userId: string): number | null
  write(userId: string, lastInput: number): void
  clear(): void
}

/** 最後に操作した時刻だけを、この PC の中に残す。計測を止め忘れて PC を切っても、翌朝に気づけるようにするため */
export const activityStore: ActivityStore = {
  read(userId) {
    try {
      const saved = JSON.parse(fs.readFileSync(activityPath(), 'utf8')) as { userId?: unknown; lastInput?: unknown }
      return saved.userId === userId && typeof saved.lastInput === 'number' && Number.isFinite(saved.lastInput) ? saved.lastInput : null
    } catch { return null }
  },
  write(userId, lastInput) {
    try { fs.writeFileSync(activityPath(), JSON.stringify({ userId, lastInput }), { mode: 0o600 }) }
    catch (error) { console.error('[HAKOBI] 最後に操作した時刻を保存できませんでした', error) }
  },
  clear() {
    try { fs.rmSync(activityPath(), { force: true }) }
    catch (error) { console.error('[HAKOBI] 最後に操作した時刻を消せませんでした', error) }
  }
}

function activityPath(): string { return path.join(app.getPath('userData'), 'hakobi-activity.json') }

export class AwayWatch {
  private timer: AwayTimer | null = null
  private userId: string | null = null
  private firstInput: number | null = null
  private lastInput: number | null = null
  /** 前に HAKOBI を動かしていたときの、最後の操作。読んだあと、次の確認で空きを調べる */
  private beforeStart: number | null = null
  private saved = 0
  private gaps: DesktopAway[] = []

  constructor(private readonly store: ActivityStore) {}

  /**
   * いま聞くこと。計測を始める前からの空きは、その計測には関係がないので聞かない。
   * 画面の読み直しやログアウトのあいだは計測が分からないだけなので、空きは残しておく。
   */
  get question(): DesktopAway | null {
    const { timer } = this
    const [first, next] = timer ? this.gaps.filter((gap) => timer.start - gap.from <= START_MARGIN_MS) : []
    return first ? { ...first, more: next !== undefined } : null
  }

  follow(timer: AwayTimer | null): void {
    // 切り替えてすぐ PC を切っても翌朝に気づけるように、新しい計測では次の確認で必ず時刻を残す
    if (timer?.start !== this.timer?.start) this.saved = 0
    this.timer = timer
    if (!timer || timer.userId === this.userId) return
    // 前の人が席を離れていた時間は、次の人には聞かない
    if (this.userId !== null) this.gaps = []
    this.userId = timer.userId
    this.beforeStart = this.store.read(timer.userId)
    this.saved = 0
  }

  /** 前に確かめたときからの空きを見る。時刻を PC に残すのは計測中だけ */
  check(now: number, idleSeconds: number, limitMinutes: number): void {
    const previous = this.lastInput
    const lastInput = now - idleSeconds * 1000
    this.lastInput = lastInput
    this.firstInput ??= lastInput
    if (this.beforeStart !== null) this.add({ from: this.beforeStart, to: this.firstInput, closed: true }, limitMinutes)
    this.beforeStart = null
    if (previous !== null) this.add({ from: previous, to: lastInput }, limitMinutes)
    if (this.timer && lastInput - this.saved >= SAVE_STEP_MS) {
      this.saved = lastInput
      this.store.write(this.timer.userId, lastInput)
    }
  }

  private add(gap: DesktopAway, limitMinutes: number): void {
    if (gap.to - gap.from >= limitMinutes * 60000) this.gaps = [...this.gaps, gap].sort((a, b) => a.from - b.from).slice(-MAX_GAPS)
  }

  /** from はどの空きでも違うので、質問の見分けに使う */
  answer(from: number): void { this.gaps = this.gaps.filter((gap) => gap.from !== from) }

  /** 「聞かない」にしたとき。古い時刻を残すと、また使い始めたときにそこから数えてしまう */
  reset(): void {
    this.gaps = []
    this.firstInput = null
    this.lastInput = null
    this.beforeStart = null
    this.saved = 0
    this.store.clear()
  }
}
