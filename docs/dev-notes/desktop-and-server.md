# デスクトップ版の配布・通知とサーバー運用

対象: OS 通知・トレイ、`DesktopBridge`、`/api/desktop-release`、`/download`、更新のお知らせ、自動バックアップ。
仕様を変えたら、このメモも同じ変更で直す。

- チーム接続のデスクトップ版の OS 通知・未読バッジ・トレイのタスク一覧は、非表示のメイン画面の `DesktopCompanion` が判定して `window.desktop` へ渡す。main 側はサーバー API を呼ばない。新着かどうかは端末の localStorage（`hakobi-desktop-notified:<userId>`）で判定し、初回は既存の通知を出さない
- 通知の受け取り方は、種類ごとに `off`・`list`・`popup` の3段階（`NotificationPreferences` の `enabled` と `popup`。既定は `server/src/db/notifications.ts` の `DEFAULT_LEVELS`）。`off` なら通知そのものを作らない。`list` と `popup` の違いは、一覧で返す `popup` だけで、ポップアップを出すかはデスクトップ版が決める。新しい種類を足すときは、`DEFAULT_LEVELS` と画面の `NotificationSettings` の `KINDS` にも足す。画面は `/api/notification-levels` で読み書きする。`/api/notification-preferences` は、サーバーを更新する前から開いたままの画面のために、オンとオフだけの前の形で残してある
- 1つの投稿で同じ人に知らせる理由が2つ以上あるとき（返信と「@名前」など）は、`server/src/routes/data.ts` の `sendNotices` が、ポップアップで受け取る種類を先に選んで1件だけ作る
- ポップアップを出さない条件は `src/renderer/src/lib/popupRules.ts` にまとめる。計測中・時間帯は人ごとにサーバーへ（設定 `popupRules`）、「1時間止める」は端末の localStorage（`hakobi-popup-pause:<userId>`）に覚える。出さないあいだは `hakobi-desktop-notified` を進めないので、出せるようになったときにまだ新着として扱われ、2件以上なら1つにまとまる。main 側はメイン画面が前面にあるとポップアップを捨てるので、止めていた分は前面のあいだは出さず、`blur` を待って出す
- サーバーが配信する画面とインストール済みのデスクトップ版は別々に更新される。`DesktopBridge` に足したメソッドは任意（`notify?`）にして存在を確かめてから呼び、`DesktopState` に足した項目は古い画面が送らない前提で扱う
- デスクトップ版の配布（`/api/desktop-release`）はログイン不要。`server/src/index.ts` で `/api/health` の直後、`/api/auth`・`/api/users`・`dataRouter`（`/api` 以下はすべて認証必須）と SPA のフォールバックより前にマウントする。配布できない理由（配布フォルダのパスを含む）は管理者にだけ返す
- 配信するのは、検証済みの `latest.yml` に書かれた exe 1つだけ（ファイル名のパターン・サイズ・sha512 を確認）。リクエストのパスからファイル名を作らない。`latest.yml` やインストーラーが差し替わると、サーバーを再起動せずに読み直す
- 公開は `npm run publish:desktop`（`server/scripts/publish-desktop.ts`）だけで行う。インストーラーを先に置き、`latest.yml` を最後に差し替える。古いインストーラーは消さない。`electron-builder.yml` の `publish:` は `dist/latest.yml` を出力させるために残す（自動更新はしない）
- `DesktopContext.appVersion`（`src/shared/desktop.ts`）は任意。1.0.4 以前のアプリは送らないので、無いときは 1.0.4 以前として扱う（`LAST_VERSION_WITHOUT_APP_VERSION`）
- `/download` はログイン不要のページ。`web/main.tsx` で `AuthGate` より前に分岐して描画する
- 更新のお知らせ（`DesktopUpdateNotice`）はデスクトップ版のメイン画面（`isDesktopMain`）だけで出し、`App.tsx` には入れない。「後で」で閉じた版は localStorage の `hakobi-desktop-update-dismissed` に保存する
- 自動バックアップは `TODO_BACKUP_DIR`（既定はデータフォルダの backups）に1日1つ `hakobi-YYYY-MM-DD.db`。`TODO_BACKUP_KEEP`（既定14、0で止める）を超えたら古いものから消す。管理者は設定の「チーム管理」から今の DB をダウンロードできる（`/api/admin/backup`）。画面からは戻さない（手順は docs/HAKOBI.md）
