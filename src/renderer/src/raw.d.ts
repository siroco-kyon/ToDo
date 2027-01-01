// CSS の中身を文字列として読む（Vite の ?raw）
declare module '*.css?raw' {
  const text: string
  export default text
}
