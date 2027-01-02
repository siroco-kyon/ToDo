import { useRef, type MouseEvent } from 'react'

/** 小窓の後ろの幕を押したら閉じる。欄の文字を選ぶドラッグが幕の上で終わったときは、書いた内容を失わないよう閉じない */
export function useBackdropClose(close: () => void): { onMouseDown: (event: MouseEvent) => void; onClick: (event: MouseEvent) => void } {
  const pressed = useRef(false)
  return {
    onMouseDown: (event) => { pressed.current = event.target === event.currentTarget },
    onClick: (event) => {
      if (pressed.current && event.target === event.currentTarget) close()
      pressed.current = false
    }
  }
}
