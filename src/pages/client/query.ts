import { batch, computed, signal } from '@preact/signals'
import type { ReadonlySignal } from '@preact/signals'
import { on } from 't0n'

// ─── Tipos públicos ──────────────────────────────────────────────────────────

export type QueryPrimitive = string | number | boolean | bigint | null | undefined

export type QueryInput =
  | QueryPrimitive
  | Date
  | readonly QueryInput[]
  | { readonly [key: string]: QueryInput }

export interface IQueryObject {
  [key: string]: string | IQueryObject
}

export interface IQueryBinding {
  value: ReadonlySignal<string>
  onInput: (event: Event) => void
}

export interface IQueryNodeApi {
  /** Leitura reativa (estilo signal). Escrita aceita primitivos, arrays, objetos e Date. */
  get value(): string | undefined
  set value(next: QueryInput)

  /** Signal do valor — passe direto no JSX para atualizar só o texto, sem re-render. */
  readonly $signal: ReadonlySignal<string | undefined>
  /** Igual a `$signal`, mas `undefined` vira `''` (útil em atributos e inputs). */
  readonly $text: ReadonlySignal<string>
  /** Sub-árvore como objeto: `?f[a]=1&f[b][c]=2` → `query.f.$object` = `{ a: '1', b: { c: '2' } }`. */
  readonly $object: IQueryObject
  /** `true` se existe o parâmetro ou algum filho dele. */
  readonly $exists: boolean
  /** Props prontas para `<input {...query.q.$bind} />`. */
  readonly $bind: IQueryBinding
  /** Chave serializada, ex.: `cat[1][name]`. */
  readonly $key: string

  peek(): string | undefined
  subscribe(callback: (value: string | undefined) => void): () => void
  $set(next: QueryInput): void
  $delete(): void
  /**
   * Registra a URL atual no histórico (`pushState`). Sem chamar isso, toda escrita usa
   * `replaceState`. Chamado no mesmo tick de uma escrita, a escrita vira uma única entrada.
   */
  $push(): void
  /** Acesso a filhos com nomes reservados: `query.$at('value')`, `query.$at('a', 0, 'then')`. */
  $at(...segments: Array<string | number>): QueryNode

  toString(): string
  valueOf(): string
  toJSON(): string | IQueryObject | undefined
}

/** Tipo estrito: filhos tipados, escrita apenas via `.value =` ou `$set()`. */
export type QueryNode = IQueryNodeApi & { [key: string]: QueryNode }

/**
 * Tipo solto: permite atribuição direta (`query.s = 'x'`, `query.a[1].b = 'y'`).
 *
 * Exceção à regra de não usar `any`: assinaturas de índice do TypeScript não aceitam
 * tipos diferentes para leitura e escrita, então não há como tipar `query.x` como nó
 * na leitura e aceitar `string` na escrita ao mesmo tempo.
 */
export type QueryRoot = IQueryNodeApi & {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  [key: string]: any
}

// ─── Estado base ─────────────────────────────────────────────────────────────

const IS_BROWSER = typeof window !== 'undefined'
const SEGMENT_PATTERN = /\[([^\]]*)\]/g

const rawSearch = signal<string>(IS_BROWSER ? self.location.search : '')

/** Query string atual (ex.: `?page=2`). */
export const search: ReadonlySignal<string> = rawSearch

/** Params parseados uma única vez por mudança de URL. Não mute a instância retornada. */
export const searchParams: ReadonlySignal<URLSearchParams> = computed(
  () => new URLSearchParams(rawSearch.value),
)

// ─── Sincronização com a URL ─────────────────────────────────────────────────

function syncFromLocation(): void {
  const current = self.location.search

  if (rawSearch.peek() !== current)
    rawSearch.value = current
}

on('popstate', syncFromLocation)
on('pushState', syncFromLocation)
on('replaceState', syncFromLocation)

// ─── Commit no histórico (coalescido por microtask) ──────────────────────────

let flushScheduled = false
let pushRequested = false

function flushHistory(): void {
  const push = pushRequested
  flushScheduled = false
  pushRequested = false

  const next = rawSearch.peek()
  if (!push && next === self.location.search) return

  const url = `${self.location.pathname}${next}${self.location.hash}`

  if (push) {
    self.history.pushState(null, '', url)
  } else {
    self.history.replaceState(self.history.state, '', url)
  }
}

function scheduleFlush(): void {
  if (!IS_BROWSER || flushScheduled) return

  flushScheduled = true
  queueMicrotask(flushHistory)
}

function requestPush(): void {
  pushRequested = true
  scheduleFlush()
}

function serialize(draft: URLSearchParams): string {
  // Mantém `[` e `]` legíveis na URL; o parse continua idêntico.
  const queryString = draft.toString().replace(/%5B/gi, '[').replace(/%5D/gi, ']')
  return queryString ? `?${queryString}` : ''
}

function commit(draft: URLSearchParams): void {
  const next = serialize(draft)
  if (next === rawSearch.peek()) return

  // Atualização otimista: leituras logo após a escrita já veem o novo valor.
  rawSearch.value = next
  scheduleFlush()
}

// ─── Chaves e caminhos ───────────────────────────────────────────────────────

function splitKey(key: string): string[] {
  const open = key.indexOf('[')
  if (open === -1) return [key]

  const segments = [key.slice(0, open)]

  for (const match of key.slice(open).matchAll(SEGMENT_PATTERN)) {
    segments.push(match[1])
  }

  return segments
}

function joinKey(base: string, segments: readonly string[]): string {
  return segments.reduce((acc, part) => (acc ? `${acc}[${part}]` : part), base)
}

/** Segmentos de `name` relativos a `key`, ou `null` se não pertencer à sub-árvore. */
function relativeSegments(name: string, key: string): string[] | null {
  if (!key) return name ? splitKey(name) : null
  if (!name.startsWith(`${key}[`)) return null

  const segments = splitKey(name.slice(key.length)).slice(1)
  return segments.length > 0 ? segments : null
}

// ─── Escrita ─────────────────────────────────────────────────────────────────

function removeBranch(draft: URLSearchParams, path: readonly string[]): void {
  const names = [...draft.keys()]

  if (path.length === 0) {
    for (const name of names) draft.delete(name)
    return
  }

  const key = joinKey('', path)
  const prefix = `${key}[`

  // Filhos antigos (ex.: cat[1][name] quando agora cat = '1').
  for (const name of names) {
    if (name === key || name.startsWith(prefix)) draft.delete(name)
  }

  // Pais primitivos antigos (ex.: cat=1 quando agora cat[1][name] = 'nome').
  for (let i = 1; i < path.length; i++) {
    draft.delete(joinKey('', path.slice(0, i)))
  }
}

function assign(draft: URLSearchParams, path: readonly string[], input: QueryInput): void {
  if (input === undefined || input === null || input === '') return

  if (input instanceof Date) {
    if (path.length > 0) draft.set(joinKey('', path), input.toISOString())
    return
  }

  if (typeof input === 'object') {
    for (const [name, child] of Object.entries(input) as Array<[string, QueryInput]>) {
      assign(draft, [...path, name], child)
    }
    return
  }

  if (path.length > 0) draft.set(joinKey('', path), String(input))
}

function write(key: string, input: QueryInput): void {
  const path = key ? splitKey(key) : []
  const draft = new URLSearchParams(searchParams.peek())

  removeBranch(draft, path)
  assign(draft, path, input)
  commit(draft)
}

/**
 * Agrupa várias escritas: notifica os signals uma vez e atualiza a URL uma vez.
 *
 * updateQuery((q) => { q.page.value = 1; q.sort.value = 'name'; q.$push() })
 */
export function updateQuery(recipe: (root: QueryRoot) => void): void {
  batch(() => recipe(query))
}

// ─── Leitura de sub-árvores ──────────────────────────────────────────────────

function serializeBranch(source: URLSearchParams, key: string): string {
  const branch = new URLSearchParams()

  for (const [name, value] of source) {
    if (relativeSegments(name, key)) branch.append(name, value)
  }

  return branch.toString()
}

function readBranch(serialized: string, key: string): IQueryObject {
  const result: IQueryObject = Object.create(null)

  for (const [name, value] of new URLSearchParams(serialized)) {
    const segments = relativeSegments(name, key)
    if (!segments) continue

    const last = segments.length - 1
    let cursor = result

    for (let i = 0; i < last; i++) {
      const current = cursor[segments[i]]

      if (typeof current === 'object') {
        cursor = current
        continue
      }

      // Filhos vencem um primitivo no mesmo caminho.
      const created: IQueryObject = Object.create(null)
      cursor[segments[i]] = created
      cursor = created
    }

    // Em chaves repetidas mantém o primeiro valor, igual a URLSearchParams.get().
    cursor[segments[last]] ??= value
  }

  return result
}

// ─── Nós (cacheados por chave) ───────────────────────────────────────────────

class QueryNodeState {
  readonly value: ReadonlySignal<string | undefined>
  readonly proxy: QueryNode

  private textSignal?: ReadonlySignal<string>
  private objectSignal?: ReadonlySignal<IQueryObject>
  private existsSignal?: ReadonlySignal<boolean>
  private binding?: IQueryBinding

  constructor(readonly key: string) {
    // `computed` deduplica: o componente só re-renderiza quando ESTA chave muda.
    this.value = computed(() => (key ? (searchParams.value.get(key) ?? undefined) : undefined))
    this.proxy = new Proxy(Object.create(null) as object, createHandler(this)) as QueryNode
  }

  get text(): ReadonlySignal<string> {
    return (this.textSignal ??= computed(() => this.value.value ?? ''))
  }

  get object(): ReadonlySignal<IQueryObject> {
    if (!this.objectSignal) {
      // Só reconstrói o objeto quando a própria sub-árvore muda.
      const branch = computed(() => serializeBranch(searchParams.value, this.key))
      this.objectSignal = computed(() => readBranch(branch.value, this.key))
    }

    return this.objectSignal
  }

  get exists(): ReadonlySignal<boolean> {
    return (this.existsSignal ??= computed(() => {
      const source = searchParams.value
      if (!this.key) return source.toString() !== ''
      if (source.has(this.key)) return true

      const prefix = `${this.key}[`

      for (const name of source.keys()) {
        if (name.startsWith(prefix)) return true
      }

      return false
    }))
  }

  get bind(): IQueryBinding {
    return (this.binding ??= {
      value: this.text,
      onInput: (event: Event) => {
        const target = event.currentTarget as HTMLInputElement | null
        if (target) write(this.key, target.value)
      },
    })
  }

  readonly peek = (): string | undefined => this.value.peek()

  readonly subscribe = (callback: (value: string | undefined) => void): (() => void) =>
    this.value.subscribe(callback)

  readonly set = (input: QueryInput): void => write(this.key, input)

  readonly remove = (): void => write(this.key, undefined)

  readonly push = (): void => requestPush()

  readonly at = (...segments: Array<string | number>): QueryNode =>
    getNode(joinKey(this.key, segments.map(String)))

  readonly toText = (): string => this.value.value ?? ''

  readonly toPrimitive = (hint: string): string | number => {
    const current = this.value.value
    if (hint === 'number') return current === undefined ? NaN : Number(current)
    return current ?? ''
  }

  readonly toJSON = (): string | IQueryObject | undefined => {
    const current = this.value.value
    if (current !== undefined) return current

    const object = this.object.value
    return Object.keys(object).length > 0 ? object : undefined
  }

  childKey(name: string): string {
    return joinKey(this.key, [name])
  }
}

function createHandler(node: QueryNodeState): ProxyHandler<object> {
  return {
    get(_target, prop) {
      if (typeof prop === 'symbol') {
        return prop === Symbol.toPrimitive ? node.toPrimitive : undefined
      }

      switch (prop) {
        case 'value': return node.value.value
        case 'peek': return node.peek
        case 'subscribe': return node.subscribe
        case 'toString':
        case 'valueOf': return node.toText
        case 'toJSON': return node.toJSON
        case 'then': return undefined // evita ser tratado como Promise em `await`
        case '$signal': return node.value
        case '$text': return node.text
        case '$object': return node.object.value
        case '$exists': return node.exists.value
        case '$bind': return node.bind
        case '$key': return node.key
        case '$set': return node.set
        case '$delete': return node.remove
        case '$push': return node.push
        case '$at': return node.at
        default: return getNode(node.childKey(prop))
      }
    },

    set(_target, prop, input) {
      if (typeof prop === 'symbol') return false

      write(prop === 'value' ? node.key : node.childKey(prop), input as QueryInput)
      return true
    },

    deleteProperty(_target, prop) {
      if (typeof prop === 'symbol') return false

      write(node.childKey(prop), undefined)
      return true
    },

    has(_target, prop) {
      return typeof prop === 'string' && getState(node.childKey(prop)).exists.value
    },
  }
}

const nodes = new Map<string, QueryNodeState>()

function getState(key: string): QueryNodeState {
  let state = nodes.get(key)

  if (!state) {
    state = new QueryNodeState(key)
    nodes.set(key, state)
  }

  return state
}

function getNode(key: string): QueryNode {
  return getState(key).proxy
}

export const query: QueryRoot = getNode('')
