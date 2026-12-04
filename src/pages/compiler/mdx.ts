import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkMdx from 'remark-mdx'
import remarkGfm from 'remark-gfm'
import { parseDocument } from 'htmlparser2'
import matter from 'lite-matter'
import { extname, join } from 'node:path'
import { _pages, scan } from '@/utils'

import type { Heading, Metadata } from './types'

export type Props = Record<string, unknown>

// A string alone is accepted as a shortcut for [string] (runtime already supports it)
export type Children = TreeNode[] | string

/**
 * [tag]                    -> <tag />
 * [tag, children]          -> <tag>children</tag>
 * [tag, children, props]   -> <tag {...props}>children</tag>
 * tag === ''               -> Fragment
 * tag com letra maiúscula  -> component (resolved in components[tag])
 */
export type TreeNode =
  | string
  | [tag: string]
  | [tag: string, children: Children]
  | [tag: string, children: Children, props: Props]

/** [local, source, imported]: imported = 'default' | '*' | name */
export type ImportMap = Record<string, [source: string, imported: string]>

interface Ctx {
  file: string
  headings: Heading[]
  imports: ImportMap
  defs: Map<string, { url: string, title?: string | null }>
  slugs: Map<string, number>
}

const mdParser = unified().use(remarkParse).use(remarkGfm)
const mdxParser = unified().use(remarkParse).use(remarkGfm).use(remarkMdx)

function fail(ctx: Ctx, message: string): never {
  throw new Error(`${ctx.file}: ${message}`)
}

function walk(node: any, fn: (node: any) => void) {
  fn(node)
  node.children?.forEach((child: any) => walk(child, fn))
}

function extractText(node: any): string {
  if (typeof node.value === 'string' && (node.type === 'text' || node.type === 'inlineCode'))
    return node.value

  return node.children ? node.children.map(extractText).join('') : ''
}

function slugify(value: string) {
  return value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .replace(/\s+/g, '-')
}

// unique slug within the document (intro, intro-1, intro-2...)
function uniqueSlug(ctx: Ctx, text: string) {
  const base = slugify(text) || 'section'
  const n = ctx.slugs.get(base) ?? 0
  ctx.slugs.set(base, n + 1)
  return n ? `${base}-${n}` : base
}

// Removes comments<!-- --> (invalid in MDX) without touching code blocks or inline code
function stripComments(source: string) {
  return source
    .split(/(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`)/g)
    .map((part, i) => (i % 2 ? part : part.replace(/<!--[\s\S]*?-->/g, '')))
    .join('')
}

// Minimal constructor: discards nulls, undefined props and empty fields
function el(tag: string, kids: (TreeNode | null)[] = [], props?: Props): TreeNode {
  const children = kids.filter((k): k is TreeNode => k !== null)
  const clean = props
    ? Object.fromEntries(Object.entries(props).filter(([, v]) => v !== undefined))
    : undefined
  const c: Children = children.length === 1 && typeof children[0] === 'string'
    ? children[0]
    : children

  if (clean && Object.keys(clean).length)
    return [tag, c, clean]

  return children.length ? [tag, c] : [tag]
}

// Static JSX expressions: a={1} a={true} a={{ x: 'y' }} a={[1,2]}
function evalStatic(n: any): unknown {
  switch (n.type) {
    case 'Literal':
      return n.value
    case 'Identifier':
      if (n.name === 'undefined') return undefined
      break
    case 'TemplateLiteral':
      if (!n.expressions.length)
        return n.quasis.map((q: any) => q.value.cooked).join('')
      break
    case 'UnaryExpression':
      if (n.operator === '-' && n.argument.type === 'Literal') return -n.argument.value
      if (n.operator === '!') return !evalStatic(n.argument)
      break
    case 'ArrayExpression':
      return n.elements.map(evalStatic)
    case 'ObjectExpression':
      return Object.fromEntries(
        n.properties.map((p: any) => {
          if (p.type !== 'Property' || p.computed) throw new Error('dynamic property')
          const key = p.key.type === 'Identifier' ? p.key.name : p.key.value
          return [key, evalStatic(p.value)]
        })
      )
  }

  throw new Error(`non-static expression (${n.type})`)
}

function jsxProps(node: any, ctx: Ctx): Props | undefined {
  const props: Props = {}

  for (const attr of node.attributes ?? []) {
    if (attr.type !== 'mdxJsxAttribute')
      fail(ctx, `attribute spread not supported in <${node.name}>`)

    const v = attr.value

    if (v == null) {
      props[attr.name] = true
    }
    else if (typeof v === 'string') {
      props[attr.name] = v
    }
    else {
      const expr = v.data?.estree?.body?.[0]?.expression

      if (!expr)
        fail(ctx, `invalid expression in "${attr.name}" of <${node.name}>`)

      try {
        props[attr.name] = evalStatic(expr)
      } catch (e: any) {
        fail(ctx, `attribute "${attr.name}" of <${node.name}>: ${e.message}`)
      }
    }
  }

  return Object.keys(props).length ? props : undefined
}

function collectImports(node: any, ctx: Ctx) {
  for (const decl of node.data?.estree?.body ?? []) {
    if (decl.type !== 'ImportDeclaration') continue // export/const ignored

    for (const spec of decl.specifiers) {
      const imported = spec.type === 'ImportDefaultSpecifier'
        ? 'default'
        : spec.type === 'ImportNamespaceSpecifier'
          ? '*'
          : spec.imported.name ?? spec.imported.value

      ctx.imports[spec.local.name] = [decl.source.value, imported]
    }
  }
}

function domToTree(n: any): TreeNode | null {
  if (n.type === 'text') return n.data

  if (n.type === 'tag' || n.type === 'script' || n.type === 'style') {
    const props: Props = {}

    for (const [k, v] of Object.entries<string>(n.attribs ?? {}))
      props[k] = v === '' ? true : v

    return el(n.name, (n.children ?? []).map(domToTree), props)
  }

  return null // comments, directives
}

function fromHtml(html: string): TreeNode | null {
  const kids = parseDocument(html).children.map(domToTree).filter((k): k is TreeNode => k !== null)

  if (!kids.length) return null
  return kids.length === 1 ? kids[0] : el('', kids)
}

function parseNode(node: any, ctx: Ctx): TreeNode | null {
  const kids = () => (node.children ?? []).map((c: any) => parseNode(c, ctx))

  switch (node.type) {
    case 'root':
      return el('', kids())

    case 'text':
      return node.value

    case 'paragraph':
      return el('p', kids())

    case 'heading': {
      const text = extractText(node)
      const slug = uniqueSlug(ctx, text)

      ctx.headings.push({ depth: node.depth, text, slug })
      return el(`h${node.depth}`, kids(), { id: slug })
    }

    case 'list':
      return el(node.ordered ? 'ol' : 'ul', kids(), {
        start: node.ordered && node.start != null && node.start !== 1 ? node.start : undefined
      })

    case 'listItem':
      return el('li', [
        node.checked != null
          ? el('input', [], { type: 'checkbox', checked: node.checked, disabled: true })
          : null,
        ...kids()
      ])

    case 'blockquote':
      return el('blockquote', kids())

    case 'emphasis':
      return el('em', kids())

    case 'strong':
      return el('strong', kids())

    case 'delete':
      return el('del', kids())

    case 'inlineCode':
      return el('code', [node.value])

    case 'code':
      return el('pre', [
        el('code', [node.value], node.lang ? { className: `language-${node.lang}` } : undefined)
      ])

    case 'break':
      return ['br']

    case 'thematicBreak':
      return ['hr']

    case 'link':
      return el('a', kids(), { href: node.url, title: node.title ?? undefined })

    case 'image':
      return el('img', [], { src: node.url, alt: node.alt ?? '', title: node.title ?? undefined })

    case 'linkReference': {
      const def = ctx.defs.get(node.identifier)
      return def
        ? el('a', kids(), { href: def.url, title: def.title ?? undefined })
        : el('', kids())
    }

    case 'imageReference': {
      const def = ctx.defs.get(node.identifier)
      return def
        ? el('img', [], { src: def.url, alt: node.alt ?? '', title: def.title ?? undefined })
        : null
    }

    case 'table': {
      const [head, ...body] = node.children ?? []
      const align: (string | null)[] = node.align ?? []

      const row = (r: any, tag: string) =>
        el('tr', r.children.map((cell: any, i: number) =>
          el(
            tag,
            cell.children.map((c: any) => parseNode(c, ctx)),
            align[i] ? { style: `text-align:${align[i]}` } : undefined
          )
        ))

      return el('table', [
        head ? el('thead', [row(head, 'th')]) : null,
        body.length ? el('tbody', body.map((r: any) => row(r, 'td'))) : null
      ])
    }

    /* Raw HTML (.md only, in .mdx, everything becomes JSX) */
    case 'html':
      return fromHtml(node.value)

    /* JSX / components, Tag with an uppercase letter => components[tag] at runtime */
    case 'mdxJsxFlowElement':
    case 'mdxJsxTextElement':
      return el(node.name ?? '', kids(), jsxProps(node, ctx))

    case 'mdxjsEsm':
      collectImports(node, ctx)
      return null

    case 'mdxFlowExpression':
    case 'mdxTextExpression':
      // {/* comment */} It is permitted, any other expression is not
      if (/^\s*\/\*[\s\S]*\*\/\s*$/.test(node.value)) return null
      return fail(ctx, `expressão MDX não suportada: {${node.value.slice(0, 40)}}`)

    /* they do not generate content */
    case 'definition':
    case 'footnoteDefinition':
    case 'footnoteReference':
    case 'yaml':
    case 'toml':
      return null

    default:
      if (node.children) return el('', kids())
      return typeof node.value === 'string' ? node.value : null
  }
}

export function parseContent(source: string, format: 'md' | 'mdx', file = '<memory>') {
  const tree = format === 'mdx'
    ? mdxParser.parse(stripComments(source))
    : mdParser.parse(source)

  const ctx: Ctx = {
    file,
    headings: [],
    imports: {},
    defs: new Map(),
    slugs: new Map()
  }

  walk(tree, n => {
    if (n.type === 'definition') ctx.defs.set(n.identifier, n)
  })

  return { content: parseNode(tree, ctx), headings: ctx.headings, imports: ctx.imports }
}

export async function getContent(meta: Metadata) {
  const map = new Map()

  for await (const { path, text } of scan(join(meta.root, '{blog,content,docs}'), ['md', 'mdx'])) {
    const { data, content: source } = matter(await text())
    const _path = path.replace(/^\/(blog|content|docs)\//, '').replace(/\.mdx?$/, '')
    const format = extname(path) === '.md' ? 'md' : 'mdx'

    const { content, headings, imports } = parseContent(source, format, path)
    const entry = { meta: data, headings, imports, path: _path, format, content }

    map.set(_path, entry)
  }

  meta.content = map
}
