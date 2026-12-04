import { h, Fragment, createContext } from 'preact'
import type { ComponentChildren, ComponentType } from 'preact'
import { useContext, useMemo } from 'preact/hooks'
import type { TreeNode } from '../compiler/mdx'

export type Components = Record<string, ComponentType<any> | string>

export interface RenderOptions {
  // called when an uppercase tag does not exist in `components`
  onMissing?: (tag: string) => void
}

const EMPTY: Components = {}

export const ComponentsContext = createContext<Components>(EMPTY)
export const ContentProvider = ComponentsContext.Provider

// stable identity: if it were created with each render, Preact
// would unmount and remount the node with each update
const Missing = () => null

interface Ctx {
  components: Components
  cache: Map<string, ComponentType<any> | string>
  onMissing?: (tag: string) => void
}

function resolve(tag: string, ctx: Ctx): ComponentType<any> | string {
  let type = ctx.cache.get(tag)
  if (type !== undefined) return type

  type = ctx.components[tag]

  // <Ns.Comp /> -> components.Ns.Comp
  if (!type && tag.includes('.')) {
    const [root, ...path] = tag.split('.')
    let cur: any = ctx.components[root]
    for (const key of path) cur = cur?.[key]
    type = cur
  }

  if (!type) {
    const c = tag.charCodeAt(0)

    if (c >= 65 && c <= 90) { // A-Z: component that no one registered
      ctx.onMissing?.(tag)
      type = Missing
    }
    else {
      type = tag // native HTML (or overridden via components.a, components.pre...)
    }
  }

  ctx.cache.set(tag, type)
  return type
}

function render(node: TreeNode, ctx: Ctx): ComponentChildren {
  if (typeof node === 'string') return node

  const tag = node[0]
  const children = node[1]
  const props = (node[2] as Record<string, unknown> | undefined) ?? null
  const type = tag ? resolve(tag, ctx) : Fragment

  if (children === undefined) return h(type, props)
  if (typeof children === 'string') return h(type, props, children)

  const n = children.length

  if (n === 0) return h(type, props)
  if (n === 1) return h(type, props, render(children[0], ctx))

  const kids = new Array<ComponentChildren>(n)
  for (let i = 0; i < n; i++) kids[i] = render(children[i], ctx)

  return h(type, props, ...kids)
}

export interface ContentProps extends RenderOptions {
  content: TreeNode
  components?: Components
}

export function Content({ content, components, onMissing }: ContentProps) {
  const base = useContext(ComponentsContext)
  // without `components` prop: reuses the object from the context (no copying)
  const all = useMemo(
    () => (components ? { ...base, ...components } : base),
    [base, components]
  )

  // same vnode between renders => Preact skips the diff of the entire subtree
  // when only the parent re-renders
  return useMemo(
    () => render(content, { components: all, cache: new Map(), onMissing }),
    [content, all, onMissing]
  )
}
