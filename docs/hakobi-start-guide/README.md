# HAKOBI はじめ方ガイド

紹介レポートを読んで使ってみたくなった人向けの、PCで読むHTMLの添付資料です。Windows（x64）で個人用を始め、管理者がデータをチームへ取り込み、社内LANで共同利用するまでを案内します。スマートフォン版は対象外です。

- [HTMLガイド](index.html)：画像・SVG・スタイル・操作を内蔵。単体でブラウザから開けます。
- [紹介資料と導入ガイドの配布セット](HAKOBI_紹介資料と導入ガイド.zip)：レポートPDF、HTML、SVG、GIF、起動・運用ガイド。
- [通信のSVG](team-traffic.svg)：トラフィック、到着先の発光、アイコンの小さな動きを6秒周期に統一。文字は静止。
- [同じ図のGIF](team-traffic.gif)：90フレーム、合計6000ms、無限ループ。
- [評価基準](review/criteria.md)、[初稿の評価](review/initial-review.md)、[初版の最終評価](review/final-review.md)、[機能ツアー追加後の評価](review/feature-tour-review.md)、[確認記録](review/validation.md)。

2026年12月26日に5タブの画面へ更新し、27日に依存先の検索、停止メモ、日付入力、テンプレートと返信の操作を反映しました。8つの機能を紹介し、チーム用11枚と個人用2枚の画像を載せています。直前の画面に戻る操作や、前の並びに戻す方法も案内しています。過去の評価は当時の版が対象です。

個人からチームへの取り込みは、一方向のコピーです。接続先の切り替えや、個人用DBとの継続的な同期とは区別して説明しています。HTMLの設定入力は、手順のパスとURLを変える機能です。PCの設定やサーバーへの接続・コマンド実行は行いません。

Windowsの「動きを減らす」設定が有効な場合、HTMLは静止した図から始まります。「アニメーションを再生する」で再生でき、再び止めることもできます。単体SVGも同設定に対応します。GIFはループ再生します。

紹介資料のPDF・Wordは従来版です。操作方法は両方のZIPに同封した新しいHTMLを参照してください。

## 編集と再生成

本文・デザイン・動作の原稿は `guide.template.html`、通信図の原稿は `team-traffic.svg` です。画面は専用の一時DBと架空データで撮影します。チーム用はビルド済みのWeb画面と一時サーバー、個人用はElectronとIPCを使います。接続画面には初回起動の状態を渡します。撮影範囲は `assets/capture-info.json` に記録しています。撮影前に通常の開発環境とサーバー依存を用意してください。

```powershell
npm run build
npm run build:web
node docs/hakobi-start-guide/tools/capture_features.cjs
node docs/hakobi-showcase/tools/capture_personal.cjs --guide
python docs/hakobi-start-guide/tools/crop_features.py
python docs/hakobi-start-guide/tools/build.py
node docs/hakobi-start-guide/tools/check.cjs
python docs/hakobi-showcase/tools/package.py
```

`crop_features.py` はElectronで範囲を指定して撮った画像をコピーします。ツアー用の6枚は全画面も保存します。`guide-text.txt` は原稿HTMLから生成します。通信図の変更時だけ `check.cjs --frames` と `build_animation.py` でGIFを更新し、HTMLと両ZIPを作り直します。

検査用の画像・フレーム・ブラウザの検査結果はGit管理外の `.build/` に出ます。通常PC、1024px幅、125%拡大、全節を開いた読了用画像を確認します。アニメーション検査はOSの「動きを減らす」を撮影時だけ無効化し、CSSとSMILを同じ時刻へ進めて撮影します。0秒と6秒の一致、途中との差、静止する文字の領域、GIFの総時間を検査します。

インストールと運用の手順は2026年10月時点の説明です。新規Windowsへの開発ツール導入、実LANのファイアウォール変更、サービス登録、本番DBの取り込みや復元は環境に応じて別途確認してください。独立評価はAIによる読者役の評価であり、実利用者調査や導入効果の測定ではありません。
