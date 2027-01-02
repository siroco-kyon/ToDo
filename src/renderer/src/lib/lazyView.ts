import { createElement, lazy, type ComponentType, type LazyExoticComponent } from 'react'

// 分けて読み込む画面。React.lazy は一度失敗すると同じ失敗を返し続けるので、つながったあとに読み直せるようにする

/** 失敗した画面を、次に描いたときに読み直すようにする処理 */
const failedViews = new Set<() => void>()

export function retryFailedViews(): void {
  for (const reset of failedViews) reset()
  failedViews.clear()
}

let retries = 0

/** Chrome は読めなかったファイルを覚えていて同じ URL では読み直さないので、失敗の知らせにある URL に印を付けて読む */
export function reload<M>(load: () => Promise<M>, error: unknown): Promise<M> {
  const url = error instanceof Error ? /https?:\/\/\S+$/.exec(error.message)?.[0] : undefined
  if (!url || new URL(url).origin !== window.location.origin) return load()
  retries += 1
  return import(/* @vite-ignore */ `${url.split('?')[0]}?retry=${retries}`) as Promise<M>
}

export function lazyView<M, Props extends object>(load: () => Promise<M>, pick: (module: M) => ComponentType<Props>): ComponentType<Props> {
  const from = (open: () => Promise<M>): LazyExoticComponent<ComponentType<Props>> => lazy(() => open().then(
    (module) => ({ default: pick(module) }),
    (error: unknown) => {
      failedViews.add(() => { current = from(() => reload(load, error)) })
      throw error
    }
  ))
  let current = from(load)
  return function LazyView(props: Props) {
    return createElement(current as unknown as ComponentType<Props>, props)
  }
}
