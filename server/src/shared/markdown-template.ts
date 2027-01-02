// 作業ログの Markdown のひな形に値を入れる（サーバー版・デスクトップ版で共通）。
// 1回で全部入れる。順に置き換えると、題名やメモに書いた「{{date}}」まで入れ替わる。
// 値は関数で渡す。文字のまま渡すと、「$&」「$1」が置き換えの記号として消える
export function applyTemplate(template: string, values: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (mark, key: string) => Object.prototype.hasOwnProperty.call(values, key) ? values[key] : mark)
}
