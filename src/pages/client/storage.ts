import { batch, signal } from '@preact/signals'
import type { Signal } from '@preact/signals'
import { get, has, on, remove, set } from 't0n'

// Estruturas internas dinâmicas (objetos/arrays JSON), por isso `any`
type IRec = Record<string, any>
type IArea = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

interface INode {
  path: string
  s: Signal<unknown>
  kids: Map<string, INode>
  proxy: object
}

// Leitura devolve um Signal e escrita aceita o valor cru; o TS não tipa isso
// num index signature, então o nó é tipado de forma solta.
export type IStoreNode = Signal<any> & { [key: string | number]: any }

export interface IStore {
  [key: string]: any
  $set(key: string, value: unknown): void
  $get<T>(key: string): T | undefined
  $get<T>(key: string, defaultValue: T): T
  $has(key: string): boolean
  $delete(key: string): void
  $subscribe<T>(
    key: string,
    listener: (newVal: T | undefined, oldVal: T | undefined) => void,
  ): () => void
}

const INDEX = /^\d+$/
// API do Signal: nunca viram caminho
const SIGNAL_API = new Set<PropertyKey>([
  'value', 'peek', 'subscribe', 'toString', 'valueOf', 'toJSON', 'brand', 'constructor',
])
// Métodos que precisam rodar com o `this` do Signal real
const BOUND = new Set<PropertyKey>(['peek', 'subscribe', 'toString', 'valueOf', 'toJSON'])
// Nomes que o Preact lê ao renderizar um signal como filho/prop
const PREACT_PROPS = new Set<PropertyKey>(['key', 'ref', 'type', 'props'])

const isObj = (v: unknown): v is IRec => typeof v === 'object' && v !== null

const topOf = (path: string): string => {
  const i = path.indexOf('.')
  return i === -1 ? path : path.slice(0, i)
}

const parse = (raw: string | null): unknown => {
  if (raw === null) return undefined

  try {
    return JSON.parse(raw)
  } catch {
    return raw
  }
}

const clone = (v: unknown, next: string): IRec =>
  Array.isArray(v) ? v.slice() : isObj(v) ? { ...v } : INDEX.test(next) ? [] : {}

// Copy-on-write: clona só os contêineres do caminho e preserva as demais referências,
// assim os ancestrais ganham nova referência e os irmãos continuam idênticos
const branch = (src: unknown, rel: string[]): IRec => {
  const root = clone(src, rel[0])
  let cur = root

  for (let i = 0, l = rel.length - 1; i < l; i++) {
    const next = clone(cur[rel[i]], rel[i + 1])
    cur[rel[i]] = next
    cur = next
  }

  return root
}

// Reaproveita referências idênticas para não notificar o que não mudou
const share = (a: unknown, b: unknown): unknown => {
  if (a === b) return a
  if (!isObj(a) || !isObj(b) || Array.isArray(a) !== Array.isArray(b)) return b

  const out: IRec = Array.isArray(b) ? [] : {}
  let same = Object.keys(a).length === Object.keys(b).length

  for (const k in b) {
    out[k] = share(a[k], b[k])
    if (out[k] !== a[k]) same = false
  }

  return same ? a : out
}

const memory = (): IArea => {
  const m = new Map<string, string>()

  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
  }
}

const own = (s: Signal<unknown>, prop: PropertyKey): unknown => {
  const v = Reflect.get(s, prop, s)
  return typeof v === 'function' && BOUND.has(prop) ? v.bind(s) : v
}

/**
 * Store reativo sobre Storage. Cada caminho vira um Signal real (`instanceof Signal`),
 * então funciona direto no JSX e em effect/computed.
 *
 * - O 1º segmento do caminho é a chave no Storage; o resto fica dentro do JSON.
 *   `local.obj.key` -> chave `obj` com `{"key": ...}`.
 * - Escrever em um caminho notifica só ele, seus ancestrais e seus descendentes.
 * - Nomes que começam com `$` e `value/peek/subscribe/toString/valueOf/toJSON/brand`
 *   são reservados; para esses caminhos use `$get/$set`.
 */
export function storage(area: Storage | undefined, prefix = ''): IStore {
  const db: IArea = area ?? memory()
  const data: IRec = {}
  const loaded = new Set<string>()
  const tops = new Map<string, INode>()
  const nodes = new WeakMap<object, INode>()

  const pk = (top: string): string => (prefix ? `${prefix}:${top}` : top)

  const load = (top: string): void => {
    if (loaded.has(top)) return

    loaded.add(top)
    const v = parse(db.getItem(pk(top)))
    if (v !== undefined) data[top] = v
  }

  const read = (path: string): unknown => {
    load(topOf(path))
    return get(data, path)
  }

  const sync = (n: INode): void => {
    n.s.value = get(data, n.path)
  }

  const deep = (n: INode): void => {
    for (const k of n.kids.values()) {
      sync(k)
      deep(k)
    }
  }

  // Atualiza ancestrais, o próprio nó e descendentes. Signals ignoram valores iguais,
  // então quem não mudou não notifica ninguém.
  const notify = (segs: string[]): void => {
    batch(() => {
      let level = tops

      for (let i = 0, l = segs.length; i < l; i++) {
        const n = level.get(segs[i])
        if (!n) return

        sync(n)

        if (i === l - 1) deep(n)
        else {
          // `length` depende do array pai, não do caminho escrito
          const len = n.kids.get('length')
          if (len) sync(len)
        }

        level = n.kids
      }
    })
  }

  const commit = (top: string, next: unknown, segs: string[]): void => {
    if (next === undefined) {
      db.removeItem(pk(top))
      delete data[top]
    } else {
      db.setItem(pk(top), JSON.stringify(next))
      data[top] = next
    }

    notify(segs)
  }

  const erase = (path: string): void => {
    const top = topOf(path)

    load(top)
    if (!has(data, path)) return
    if (top === path) return commit(top, undefined, [top])

    const rel = path.slice(top.length + 1)
    const next = branch(data[top], rel.split('.'))

    remove(next, rel)
    commit(top, next, path.split('.'))
  }

  const write = (path: string, value: unknown): void => {
    if (value === undefined) return erase(path)
    if (Object.is(read(path), value)) return

    const top = topOf(path)
    if (top === path) return commit(top, value, [top])

    const rel = path.slice(top.length + 1)
    const next = branch(data[top], rel.split('.'))

    set(next, rel, value)
    commit(top, next, path.split('.'))
  }

  const child = (parent: INode | null, seg: string): INode => {
    const level = parent ? parent.kids : tops
    let n = level.get(seg)

    if (!n) {
      const path = parent ? `${parent.path}.${seg}` : seg
      const s = signal(read(path))

      n = { path, s, kids: new Map(), proxy: new Proxy(s, handler) }
      nodes.set(s, n)
      level.set(seg, n)
    }

    return n
  }

  const handler: ProxyHandler<Signal<unknown>> = {
    get(s, prop) {
      if (typeof prop === 'symbol' || SIGNAL_API.has(prop) || prop.startsWith('__'))
        return own(s, prop)

      // O Preact lê key/ref/type/props de todo signal usado como filho. Só tratamos
      // como filho do caminho quando o valor atual é um objeto (ou `key` ainda vazio).
      if (PREACT_PROPS.has(prop)) {
        const v = s.peek()
        if (!isObj(v) && !(prop === 'key' && v === undefined)) return own(s, prop)
      }

      return child(nodes.get(s)!, prop).proxy
    },

    set(s, prop, value) {
      if (typeof prop === 'symbol') return false
      // Campos internos que o Preact grava no signal ao tratá-lo como vnode
      if (prop.startsWith('__')) return Reflect.set(s, prop, value, s)

      const { path } = nodes.get(s)!
      write(prop === 'value' ? path : `${path}.${prop}`, value)

      return true
    },

    deleteProperty(s, prop) {
      if (typeof prop === 'symbol') return false

      erase(`${nodes.get(s)!.path}.${prop}`)

      return true
    },
  }

  const api = {
    $set: write,

    $get: <T>(key: string, defaultValue?: T): T | undefined => {
      load(topOf(key))
      return get<T>(data, key, defaultValue)
    },

    $has: (key: string): boolean => {
      load(topOf(key))
      return has(data, key)
    },

    $delete: erase,

    $subscribe: <T>(
      key: string,
      listener: (newVal: T | undefined, oldVal: T | undefined) => void,
    ): (() => void) => {
      const { s } = key.split('.').reduce<INode | null>(child, null)!
      let old = s.peek() as T | undefined
      let first = true

      return s.subscribe((val) => {
        if (first) {
          first = false
          return
        }

        const prev = old
        old = val as T | undefined
        listener(old, prev)
      })
    },
  }

  const reload = (top: string): void => {
    if (!loaded.has(top)) return

    const next = share(data[top], parse(db.getItem(pk(top))))

    if (next === undefined) delete data[top]
    else data[top] = next

    notify([top])
  }

  // Mudanças vindas de outras abas
  if (area && typeof window !== 'undefined')
    on('storage', (e: StorageEvent) => {
      if (e.storageArea !== area) return

      if (e.key === null) loaded.forEach((top) => reload(top))
      else if (!prefix) reload(e.key)
      else if (e.key.startsWith(`${prefix}:`)) reload(e.key.slice(prefix.length + 1))
    })

  return new Proxy(api as unknown as IStore, {
    get: (t, prop) =>
      typeof prop === 'symbol' ? undefined : prop[0] === '$' ? t[prop] : child(null, prop).proxy,

    set(_, prop, value) {
      if (typeof prop === 'symbol') return false

      write(prop, value)

      return true
    },

    deleteProperty(_, prop) {
      if (typeof prop === 'symbol') return false

      erase(prop)

      return true
    },
  })
}

export const local = storage(self.localStorage)
export const session = storage(self.sessionStorage)
