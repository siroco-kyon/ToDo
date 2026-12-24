// 文字の種類と大きさの選択肢。App が起動時に使うので、設定画面（分けて読み込む）とは別のファイルに置く
// 日本語の書体を名前で指定する（sans-serif だけだと、どの書体になるかが PC とブラウザの設定で変わる）。
// index.html（個人用・Web）の --font-family も同じ値にそろえる
export const FONT_FAMILY_DEFAULT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Meiryo, 'Yu Gothic UI', sans-serif"
/** 以前の既定値。選んでいない人の設定にも保存されているので、読み込むときに今の既定へ置き換える */
const FORMER_FONT_FAMILY_DEFAULT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"

export function resolveFontFamily(saved: string | null | undefined): string {
  return !saved || saved === FORMER_FONT_FAMILY_DEFAULT ? FONT_FAMILY_DEFAULT : saved
}

export const FONT_PRESETS: Array<{ value: string; label: string }> = [
  { value: FONT_FAMILY_DEFAULT, label: 'デフォルト' },
  { value: '"Yu Gothic UI", "Yu Gothic", sans-serif', label: '游ゴシック' },
  { value: '"Meiryo", "Meiryo UI", sans-serif', label: 'メイリオ' },
  { value: '"BIZ UDGothic", sans-serif', label: 'BIZ UDゴシック' },
  { value: '"BIZ UDPGothic", sans-serif', label: 'BIZ UDPゴシック' },
  { value: '"UD Digi Kyokasho N-R", sans-serif', label: 'UDデジタル教科書体' },
  { value: '"Yu Mincho", "YuMincho", serif', label: '游明朝' },
  { value: '"MS PGothic", sans-serif', label: 'MS Pゴシック' },
  { value: '"Noto Sans JP", sans-serif', label: 'Noto Sans JP' }
]

export const FONT_SCALE_DEFAULT = '100%'

export const FONT_SCALE_PRESETS: Array<{ value: string; label: string }> = [
  { value: '87.5%', label: '小（87.5%）' },
  { value: FONT_SCALE_DEFAULT, label: '標準（100%）' },
  { value: '112.5%', label: '大（112.5%）' },
  { value: '125%', label: '特大（125%）' },
  { value: '150%', label: '最大（150%）' }
]
