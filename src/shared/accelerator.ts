/** ブラウザのキー名（KeyboardEvent.key）のうち、Electron では呼び方の違うもの */
const ELECTRON_KEYS: Record<string, string> = {
  ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', ' ': 'Space', '+': 'Plus'
}
const FUNCTION_KEY = /^F([1-9]|1\d|2[0-4])$/i
// Electron は記号を US 配列のキーとして登録する。JIS 配列でも同じキーになる記号だけを使う（@ や : は、別のキーが登録されてしまう）
const KEY = /^([A-Z0-9]|[,\-./<>?[\]{}]|Up|Down|Left|Right|Space|Plus|Enter|Return|Backspace|Delete|Insert|Home|End|PageUp|PageDown|PrintScreen)$/i
const MODIFIER = /^(CommandOrControl|CmdOrCtrl|Command|Cmd|Control|Ctrl|Alt|Option|AltGr|Shift|Super|Meta)$/i
const MAIN_MODIFIER = /^(CommandOrControl|CmdOrCtrl|Command|Cmd|Control|Ctrl|Alt|Option)$/i

/** ショートカットを Electron の書き方にそろえる。前の版で保存した ArrowUp なども読み替える */
export function normalizeAccelerator(value: string): string {
  const parts = value.replace(/\+\+$/, '+Plus').split('+')
  const key = parts.pop()!
  return [...parts, ELECTRON_KEYS[key] ?? key].join('+')
}

/** 新しく登録できないときの理由。登録できれば null */
export function acceleratorProblem(value: string): string | null {
  const parts = normalizeAccelerator(value).split('+').map((part) => part.trim())
  const key = parts.pop()!
  if (!parts.every((part) => MODIFIER.test(part)) || !(KEY.test(key) || FUNCTION_KEY.test(key))) return 'このキーはショートカットに使えません。別のキーを押してください'
  // PC 全体で効くので、文字だけのキーを登録すると、どのアプリでもその文字が打てなくなる
  if (!FUNCTION_KEY.test(key) && !parts.some((part) => MAIN_MODIFIER.test(part))) return 'Ctrl か Alt と組み合わせてください（F1〜F24 は、そのままでも使えます）'
  return null
}
