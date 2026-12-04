export {
  route, _route, redirect,
  t, _t,
  tl, d,
  locale, getLocale, setLocale, isPrefixed,
  detect, cache, cached,
} from './i18n/client'

export { local } from './client/storage'

export * from './client/theme'
export { Link, Link as A } from './components/link'


export * from './client/mdx'
export type { TreeNode } from './compiler/mdx'

export declare const content: Map<string, Record<string, any>>
export declare const fallbackLocale: string
export declare const locales: string[]
export declare const localeOptions: Record<string, string>

import type { View, Layout, RouteParams } from './compiler/types'
export declare const views: View[]
export declare const layouts: Layout[]


export const $: {
  $: boolean,
  route: { pattern: string | string[], params: RouteParams, path: string },
  go: <S = any>(
    to: string | URL,
    options?: { replace?: boolean, state?: S, transition?: boolean }
  ) => void,
} = { $: false, route: { pattern: '', params: {}, path: ''}, go: () => {}}

export const go = <S = any>(
  to: string | URL,
  options?: { replace?: boolean; state?: S; transition?: boolean }
) => $.go(to, options)

export const navigate = go

export { query } from './client/query'

export type {
  Heading,
  // Content,
  GetStaticProps, GetProps, RouteParams,
  Page, PageModule,
} from './compiler/types'
