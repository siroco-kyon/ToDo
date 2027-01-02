import React, { useEffect, useRef, useState } from 'react'
import type { DesktopContext, DesktopPreferences } from '../../../shared/desktop'
import type { NotificationLevel, NotificationType } from '../types'
import { desktopDownloadPageUrl } from '../lib/desktopRelease'
import { DEFAULT_POPUP_HOURS, POPUP_RULES_SETTING, canShowPopups, parsePopupRules, type PopupRules } from '../lib/popupRules'

interface Props {
  onShowToast: (message: string, type?: 'success' | 'error') => void
}

const LEVELS: Array<{ value: NotificationLevel; label: string }> = [
  { value: 'off', label: 'なし' },
  { value: 'list', label: '一覧' },
  { value: 'popup', label: 'ポップアップ' }
]

const KINDS: Array<{ type: NotificationType; label: string; title?: string }> = [
  { type: 'task_assigned', label: '担当に追加された' },
  { type: 'mention', label: '「@名前」で呼ばれた' },
  { type: 'progress_reply', label: '返信・更新通知', title: '自分の投稿への返信と、詳細で「更新通知」をオンにしたタスクの進捗ログ' },
  { type: 'progress_reaction', label: 'リアクション' },
  { type: 'task_ready', label: '始められるようになった', title: '自分が主担当のタスクの、先行のタスクが全部終わったとき' },
  { type: 'request_done', label: '頼んだタスクが終わった', title: '自分が追加して、ほかの人が主担当のタスク' },
  { type: 'request_delayed', label: '頼んだタスクの期限が延びた', title: '自分が追加して、ほかの人が主担当のタスク。先行のタスクに合わせて動いただけのときは出しません' },
  { type: 'task_due', label: '期限が近い・過ぎた' },
  { type: 'reminder', label: '「あとで知らせる」の時刻' },
  { type: 'report_reminder', label: '報告のリマインド' },
  { type: 'tweet', label: '新しいつぶやき' }
]

/** 通知の受け取り方。種類ごとの3段階（人ごと）と、デスクトップ版のポップアップを出さないとき */
export function NotificationSettings({ onShowToast }: Props): React.JSX.Element {
  // null は読み込み前。初めの値のまま保存して、決めてある内容を消さないよう、読み込めるまで押せない
  const [levels, setLevels] = useState<Record<string, NotificationLevel> | null>(null)
  const [rules, setRules] = useState<PopupRules | null>(null)
  const [desktop, setDesktop] = useState<DesktopContext | null>(null)
  // サーバーに保存できている値と、保存待ちの列
  const saved = useRef({ levels, rules })
  const saving = useRef({ last: Promise.resolve(), waiting: 0 })

  useEffect(() => {
    let active = true
    const failed = (error: unknown): void => onShowToast(error instanceof Error ? error.message : '通知の設定を読み込めませんでした', 'error')
    void window.api.notificationPreferencesGet().then((value) => {
      if (!active) return
      saved.current.levels = value
      setLevels(value)
    }).catch(failed)
    void window.api.settingsGet(POPUP_RULES_SETTING).then((raw) => {
      if (!active) return
      saved.current.rules = parsePopupRules(raw)
      setRules(saved.current.rules)
    }).catch(failed)
    void window.desktop?.getContext().then((context) => { if (active) setDesktop(context) }).catch(() => {})
    return () => { active = false }
  }, [onShowToast])

  const saveFailed = (error: unknown): void => onShowToast(error instanceof Error ? error.message : '通知の設定を保存できませんでした', 'error')

  /** 押した順に1つずつ保存する。全部終わったら画面を保存できた値に合わせるので、失敗した分だけが元に戻る */
  const save = (request: () => Promise<unknown>, onSaved: () => void): void => {
    saving.current.waiting += 1
    saving.current.last = saving.current.last.then(async () => {
      try {
        await request()
        onSaved()
      } catch (error) {
        saveFailed(error)
      }
      saving.current.waiting -= 1
      if (saving.current.waiting > 0) return
      setLevels(saved.current.levels)
      setRules(saved.current.rules)
    })
  }

  const changeLevel = (type: NotificationType, level: NotificationLevel): void => {
    setLevels((current) => ({ ...current, [type]: level }))
    save(() => window.api.notificationPreferenceSet(type, level), () => { saved.current.levels = { ...saved.current.levels, [type]: level } })
  }

  const changeRules = (next: PopupRules): void => {
    setRules(next)
    save(() => window.api.settingsSet(POPUP_RULES_SETTING, JSON.stringify(next)), () => { saved.current.rules = next })
  }

  const changeThisPc = async (patch: Partial<DesktopPreferences>): Promise<void> => {
    try {
      const preferences = await window.desktop!.setPreferences(patch)
      setDesktop((current) => current && { ...current, preferences })
    } catch (error) {
      saveFailed(error)
    }
  }

  const popupsOnThisPc = desktop?.preferences.showNotifications !== false
  const rulesDisabled = !popupsOnThisPc || !rules

  return (
    <div style={{ overflowY: 'auto', padding: '12px 16px 16px', display: 'grid', gap: 14, fontSize: 'var(--font-note)', color: 'var(--slate-300)' }}>
      <section aria-label="種類ごとの受け取り方" style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto auto auto', alignItems: 'center' }}>
        <span />
        {LEVELS.map((level) => <span key={level.value} aria-hidden="true" style={columnHeadStyle}>{level.label}</span>)}
        {KINDS.map(({ type, label, title }) => (
          <div key={type} role="radiogroup" aria-label={label} style={{ display: 'contents' }}>
            <span title={title} style={rowLabelStyle}>{label}</span>
            {LEVELS.map((level) => (
              <label key={level.value} title={`${label}: ${level.label}`} style={radioCellStyle}>
                <input
                  type="radio"
                  name={`notification-${type}`}
                  aria-label={level.label}
                  checked={levels?.[type] === level.value}
                  disabled={!levels}
                  onChange={() => changeLevel(type, level.value)}
                />
              </label>
            ))}
          </div>
        ))}
      </section>

      {canShowPopups() ? (
        <section aria-label="ポップアップ" style={{ display: 'grid', gap: 8 }}>
          <h3 style={headStyle}>ポップアップ</h3>
          <label style={checkStyle}>
            <input type="checkbox" checked={popupsOnThisPc} disabled={!desktop} onChange={(event) => void changeThisPc({ showNotifications: event.target.checked })} />
            このPCで出す
          </label>
          {/* 1.0.5 以前のデスクトップ版は、音を選べない */}
          {typeof desktop?.preferences.notificationSound === 'boolean' && (
            <label style={{ ...checkStyle, marginLeft: 22 }}>
              <input type="checkbox" checked={desktop.preferences.notificationSound} disabled={!popupsOnThisPc} onChange={(event) => void changeThisPc({ notificationSound: event.target.checked })} />
              音を鳴らす
            </label>
          )}
          <label style={checkStyle}>
            <input type="checkbox" checked={rules?.quietWhileTiming ?? false} disabled={rulesDisabled} onChange={(event) => { if (rules) changeRules({ ...rules, quietWhileTiming: event.target.checked }) }} />
            タイマーで計測しているあいだは出さない
          </label>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <label style={checkStyle}>
              <input type="checkbox" checked={!!rules?.hours} disabled={rulesDisabled} onChange={(event) => { if (rules) changeRules({ ...rules, hours: event.target.checked ? DEFAULT_POPUP_HOURS : null }) }} />
              決めた時間だけ出す
            </label>
            {rules?.hours && (['from', 'to'] as const).map((edge) => (
              <React.Fragment key={edge}>
                {edge === 'to' && <span aria-hidden="true">〜</span>}
                <input
                  type="time"
                  aria-label={edge === 'from' ? '出し始める時刻' : '出し終わる時刻'}
                  value={rules.hours![edge]}
                  disabled={rulesDisabled}
                  onChange={(event) => { if (event.target.value) changeRules({ ...rules, hours: { ...rules.hours!, [edge]: event.target.value } }) }}
                  style={timeStyle}
                />
              </React.Fragment>
            ))}
          </div>
          <p style={noteStyle}>出さなかった通知は一覧に残り、出せるようになったときに1つにまとめて知らせます。</p>
        </section>
      ) : (
        <p style={noteStyle}>
          {window.desktop
            ? '使っているデスクトップ版は古く、ポップアップを出せません。新しい版を入れると、画面の右下に出ます。'
            : 'ポップアップは、デスクトップ版を使っているときに画面の右下に出ます。'}
          <a href={desktopDownloadPageUrl()} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--blue-300)' }}>
            {window.desktop ? '新しい版を入れる' : 'デスクトップ版を入れる'}
          </a>
        </p>
      )}
    </div>
  )
}

const columnHeadStyle: React.CSSProperties = { padding: '0 8px 4px', color: 'var(--text-subtle)', fontSize: 'var(--font-caption)', textAlign: 'center' }
const rowLabelStyle: React.CSSProperties = { alignSelf: 'stretch', display: 'flex', alignItems: 'center', minWidth: 0, borderTop: '1px solid var(--slate-800)' }
const radioCellStyle: React.CSSProperties = { display: 'flex', alignItems: 'center', justifyContent: 'center', height: 34, borderTop: '1px solid var(--slate-800)', cursor: 'pointer' }
const headStyle: React.CSSProperties = { margin: 0, color: 'var(--slate-200)', fontSize: 'var(--font-control)' }
const checkStyle: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }
const noteStyle: React.CSSProperties = { margin: 0, color: 'var(--text-subtle)', fontSize: 'var(--font-caption)', lineHeight: 1.6 }
const timeStyle: React.CSSProperties = { padding: '3px 6px', border: '1px solid var(--slate-700)', borderRadius: 6, background: 'var(--slate-800)', color: 'var(--slate-200)', fontSize: 'var(--font-note)' }
