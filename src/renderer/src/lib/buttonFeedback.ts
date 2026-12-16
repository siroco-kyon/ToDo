// ボタンの大きさやクリック判定は変えず、描画だけに短い反応を付ける。
export function installButtonFeedback(): () => void {
  const quiet = matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active)')
  const running = new WeakMap<HTMLButtonElement, Animation>()
  const press = (event: PointerEvent | KeyboardEvent): void => {
    if (quiet.matches || !(event.target instanceof Element)) return
    const pointer = event instanceof PointerEvent
    if (pointer ? event.button !== 0 || !event.isPrimary : event.repeat || !['Enter', ' '].includes(event.key)) return
    const button = event.target.closest<HTMLButtonElement>('button')
    if (!button || button.matches(':disabled,[aria-disabled=true],[draggable=true]') || !button.animate) return
    const bounce = button.hasAttribute('data-bounce')
    if (!bounce && !button.matches('[data-ripple],.hakobi-view-tabs button,.hakobi-flow button.primary')) return
    running.get(button)?.cancel()
    if (bounce) {
      running.set(
        button,
        button.animate([{ scale: '1' }, { scale: '.91', offset: 0.22 }, { scale: '1.06', offset: 0.56 }, { scale: '1' }], {
          duration: 230,
          easing: 'ease-out'
        })
      )
      return
    }
    const rect = button.getBoundingClientRect()
    const x = pointer ? event.clientX - rect.left : rect.width / 2
    const y = pointer ? event.clientY - rect.top : rect.height / 2
    const radius = Math.hypot(Math.max(x, rect.width - x), Math.max(y, rect.height - y))
    const circle = (size: number): string => `circle(${size}px at ${x}px ${y}px)`
    running.set(
      button,
      button.animate(
        [
          { clipPath: circle(2), opacity: 0.24 },
          { clipPath: circle(radius), opacity: 0 }
        ],
        { pseudoElement: '::after', duration: 290, easing: 'cubic-bezier(.2,.7,.3,1)' }
      )
    )
  }
  document.addEventListener('pointerdown', press, true)
  document.addEventListener('keydown', press, true)
  return () => {
    document.removeEventListener('pointerdown', press, true)
    document.removeEventListener('keydown', press, true)
  }
}
