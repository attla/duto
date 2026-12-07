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

export type QueryValue = string | QueryValue[] | { [key: string]: QueryValue }
export type IQueryObject = { [key: string]: QueryValue }

export interface IQueryBinding {
  value: ReadonlySignal<string>
  onInput: (event: Event) => void
}

export interface IQueryNodeApi {
  get value(): QueryValue | undefined
  set value(next: QueryInput)
  readonly $signal: ReadonlySignal<QueryValue | undefined>
  readonly $text: ReadonlySignal<string>
  readonly $object: QueryValue | undefined
  readonly $exists: boolean
  readonly $bind: IQueryBinding
  readonly $key: string
  peek(): QueryValue | undefined
  subscribe(callback: (value: QueryValue | undefined) => void): () => void
  $set(next: QueryInput): void
  $delete(): void
  $push(): void
  $at(...segments: Array<string | number>): QueryNode
  toString(): string
  valueOf(): string
  toJSON(): QueryValue | undefined
  toJson(): QueryValue | undefined
}

export type QueryNode = IQueryNodeApi & { [key: string]: QueryNode }
export type QueryRoot = IQueryNodeApi & { [key: string]: any }

// ─── Estado base ─────────────────────────────────────────────────────────────

const IS_BROWSER = typeof window !== 'undefined'
const rawSearch = signal<string>(IS_BROWSER ? self.location.search : '')

export const search: ReadonlySignal<string> = rawSearch
export const searchParams: ReadonlySignal<URLSearchParams> = computed(
  () => new URLSearchParams(rawSearch.value),
)

function syncFromLocation(): void {
  const current = self.location.search
  if (rawSearch.peek() !== current) rawSearch.value = current
}

on('popstate', syncFromLocation)
on('pushState', syncFromLocation)
on('replaceState', syncFromLocation)

// ─── Histórico ───────────────────────────────────────────────────────────────

let flushScheduled = false
let pushRequested = false

function flushHistory(): void {
  const push = pushRequested
  flushScheduled = false
  pushRequested = false
  const next = rawSearch.peek()
  if (!IS_BROWSER || (!push && next === self.location.search)) return
  const url = `${self.location.pathname}${next}${self.location.hash}`
  if (push) self.history.pushState(null, '', url)
  else self.history.replaceState(self.history.state, '', url)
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

// ─── Tokenizer ────────────────────────────────────────────────────────────────

interface PathSegment {
  key: string
  append?: boolean
  explicitIndex?: boolean
}

function decodePart(value: string): string {
  try {
    return decodeURIComponent(value.replace(/\+/g, ' '))
  } catch {
    return value.replace(/\+/g, ' ')
  }
}

/**
 * Separa primeiro a sintaxe e só depois decodifica cada segmento. Isso preserva
 * a diferença entre `a.b` (caminho) e `a%2Eb` (uma única chave contendo ponto).
 */
function tokenize(name: string): PathSegment[] {
  // Colchetes percent-encoded também representam delimitadores de caminho.
  name = name.replace(/%5B/gi, '[').replace(/%5D/gi, ']')
  const result: PathSegment[] = []
  let i = 0
  let buffer = ''

  const pushBuffer = () => {
    if (buffer !== '') {
      result.push({ key: decodePart(buffer) })
      buffer = ''
    }
  }

  while (i < name.length) {
    const char = name[i]
    if (char === '.') {
      pushBuffer()
      i++
      continue
    }
    if (char === '[') {
      pushBuffer()
      const end = name.indexOf(']', i + 1)
      if (end === -1) {
        buffer += name.slice(i)
        break
      }
      const raw = name.slice(i + 1, end)
      if (raw === '') result.push({ key: '', append: true })
      else {
        const decoded = decodePart(raw)
        const numeric = /^(0|[1-9]\d*)$/.test(decoded)
        result.push({ key: decoded, explicitIndex: numeric })
      }
      i = end + 1
      continue
    }
    buffer += char
    i++
  }
  pushBuffer()
  return result
}

function decodeQueryValue(value: string): string {
  return decodePart(value)
}

function parseEntries(input: string): Array<[string, string]> {
  const source = input.startsWith('?') ? input.slice(1) : input
  const entries: Array<[string, string]> = []
  if (!source) return entries

  for (const part of source.split('&')) {
    if (!part) continue
    const equal = part.indexOf('=')
    const key = equal < 0 ? part : part.slice(0, equal)
    const value = equal < 0 ? '' : part.slice(equal + 1)
    entries.push([key, decodeQueryValue(value)])
  }
  return entries
}

// ─── Parser ───────────────────────────────────────────────────────────────────

type MutableValue = string | MutableValue[] | { [key: string]: MutableValue }

function isRecord(value: unknown): value is { [key: string]: MutableValue } {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseSearch(input: string): IQueryObject {
  const root: IQueryObject = Object.create(null)
  // Cada campo de um array de objetos possui seu próprio contador. Assim
  // `items[].name=a&items[].name=b` e `items[].id=1&items[].id=2` alinham índices.
  const counters = new Map<string, number>()
  const counterBases = new Map<string, number>()

  for (const [rawName, value] of parseEntries(input)) {
    const segments = tokenize(rawName)
    if (!segments.length) continue

    let cursor: any = root
    const concrete: string[] = []

    for (let i = 0; i < segments.length; i++) {
      const segment = segments[i]
      const last = i === segments.length - 1
      const nextIsAppend = segments.slice(i + 1).some(part => part.append)
      let key = segment.key

      if (segment.append) {
        if (!Array.isArray(cursor)) {
          // Um segmento [] sempre precisa apontar para um array. Em conflitos,
          // a estrutura mais específica (array) prevalece.
          if (isRecord(cursor)) {
            const parentKey = concrete.pop()
            if (parentKey !== undefined) {
              const parent = getMutableAt(root, concrete)
              parent[parentKey] = []
              cursor = parent[parentKey]
              concrete.push(parentKey)
            }
          }
        }
        if (!Array.isArray(cursor)) break

        let index: number
        if (nextIsAppend) index = 0
        else {
          const suffix = segments.slice(i + 1).map(part => part.append ? '[]' : part.key).join('.')
          const counterKey = `${concrete.join('\u0001')}\u0002${suffix || '$value'}`
          const count = counters.get(counterKey) ?? 0
          const base = counterBases.get(counterKey) ?? (cursor.length && isRecord(cursor[0]) ? 0 : cursor.length)
          counterBases.set(counterKey, base)
          index = base + count
          counters.set(counterKey, count + 1)
        }
        while (cursor.length <= index) cursor.push(undefined)
        concrete.push(String(index))
        if (last) {
          cursor[index] = mergeRepeated(cursor[index], value)
        } else {
          if (cursor[index] === undefined || typeof cursor[index] !== 'object') {
            cursor[index] = (segments[i + 1]?.append || segments[i + 1]?.explicitIndex) ? [] : Object.create(null)
          }
          cursor = cursor[index]
        }
        continue
      }

      if (Array.isArray(cursor)) {
        const index = segment.explicitIndex ? Number(key) : Number.NaN
        if (!Number.isNaN(index)) {
          while (cursor.length <= index) cursor.push(undefined)
          if (last) cursor[index] = mergeRepeated(cursor[index], value)
          else {
            if (cursor[index] === undefined || typeof cursor[index] !== 'object')
              cursor[index] = (segments[i + 1]?.append || segments[i + 1]?.explicitIndex) ? [] : Object.create(null)
            cursor = cursor[index]
          }
          concrete.push(String(index))
          continue
        }
        break
      }

      if (last) {
        cursor[key] = mergeRepeated(cursor[key], value)
      } else {
        const wantsArray = segments[i + 1]?.append === true || segments[i + 1]?.explicitIndex === true
        if (cursor[key] === undefined || typeof cursor[key] !== 'object')
          cursor[key] = wantsArray ? [] : Object.create(null)
        cursor = cursor[key]
      }
      concrete.push(key)
    }
  }

  return root
}

function mergeRepeated(previous: any, next: string): MutableValue {
  if (previous === undefined) return next
  if (Array.isArray(previous)) return [...previous, next]
  return [previous, next]
}

function getMutableAt(root: any, path: string[]): any {
  let cursor = root
  for (const part of path) cursor = cursor?.[Array.isArray(cursor) ? Number(part) : part]
  return cursor
}

// ─── Caminhos internos ────────────────────────────────────────────────────────

function nodePath(key: string): PathSegment[] {
  if (!key) return []
  // As chaves internas usam `root[child][0]`. A notação com ponto só é usada
  // para nomes vindos da URL; nomes de propriedades do Proxy ficam entre colchetes.
  return tokenize(key)
}

function childKey(base: string, name: string): string {
  const safe = name.replace(/%/g, '%25').replace(/\[/g, '%5B').replace(/\]/g, '%5D')
  if (!base) return /^[^.[\]]+$/.test(name) ? safe : `[${safe}]`
  return `${base}[${safe}]`
}

function resolvePath(root: QueryValue | undefined, path: PathSegment[]): QueryValue | undefined {
  let cursor: any = root
  for (const segment of path) {
    if (cursor == null) return undefined
    if (Array.isArray(cursor)) {
      const index = segment.append ? 0 : Number(segment.key)
      if (!Number.isInteger(index) || index < 0) return undefined
      cursor = cursor[index]
    } else if (isRecord(cursor)) cursor = cursor[segment.key]
    else return undefined
  }
  return cursor
}

function branchAt(root: IQueryObject, path: PathSegment[]): QueryValue | undefined {
  return resolvePath(root, path)
}

function hasPath(root: IQueryObject, path: PathSegment[]): boolean {
  if (!path.length) return Object.keys(root).length > 0
  let cursor: any = root
  for (const segment of path) {
    if (cursor == null) return false
    if (Array.isArray(cursor)) {
      const index = segment.append ? 0 : Number(segment.key)
      if (!Number.isInteger(index) || !(index in cursor)) return false
      cursor = cursor[index]
    } else if (isRecord(cursor) && Object.prototype.hasOwnProperty.call(cursor, segment.key)) {
      cursor = cursor[segment.key]
    } else return false
  }
  return true
}

// ─── Serializer ───────────────────────────────────────────────────────────────

function encodeKeyPart(value: string): string {
  return encodeURIComponent(value).replace(/\./g, '%2E').replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
}

function serializeTree(value: QueryValue | undefined): string {
  if (value === undefined) return ''
  const pairs: string[] = []

  const visit = (current: any, path: string) => {
    if (current === undefined || current === null) return
    if (Array.isArray(current)) {
      current.forEach((item, index) => {
        const segment = Array.isArray(item) ? `[${index}]` : '[]'
        visit(item, `${path}${segment}`)
      })
      return
    }
    if (isRecord(current)) {
      for (const [key, child] of Object.entries(current)) {
        const encoded = encodeKeyPart(key)
        visit(child, path ? `${path}[${encoded}]` : encoded)
      }
      return
    }
    if (path) pairs.push(`${path}=${encodeURIComponent(String(current)).replace(/%20/g, '+')}`)
  }

  visit(value, '')
  return pairs.length ? `?${pairs.join('&')}` : ''
}

function normalizeInput(input: QueryInput): QueryValue | undefined {
  if (input === undefined || input === null) return undefined
  if (input instanceof Date) return input.toISOString()
  if (Array.isArray(input)) {
    const result: QueryValue[] = []
    for (const item of input) {
      const normalized = normalizeInput(item)
      if (normalized !== undefined) result.push(normalized)
    }
    return result
  }
  if (typeof input === 'object') {
    const result: IQueryObject = Object.create(null)
    for (const [key, child] of Object.entries(input)) {
      const normalized = normalizeInput(child)
      if (normalized !== undefined) result[key] = normalized
    }
    return result
  }
  return String(input)
}

function setPath(root: IQueryObject, path: PathSegment[], value: QueryValue | undefined): void {
  if (!path.length) {
    for (const key of Object.keys(root)) delete root[key]
    if (isRecord(value)) Object.assign(root, value)
    return
  }

  let cursor: any = root
  for (let i = 0; i < path.length; i++) {
    const segment = path[i]
    const last = i === path.length - 1
    const key = segment.append ? String(Array.isArray(cursor) ? cursor.length : 0) : segment.key

    if (Array.isArray(cursor)) {
      const index = segment.append ? cursor.length : Number(key)
      if (!Number.isInteger(index) || index < 0) return
      if (last) {
        if (value === undefined) cursor.splice(index, 1)
        else cursor[index] = value
      } else {
        if (cursor[index] === undefined || typeof cursor[index] !== 'object')
          cursor[index] = path[i + 1].append ? [] : Object.create(null)
        cursor = cursor[index]
      }
    } else {
      if (last) {
        if (value === undefined) delete cursor[key]
        else cursor[key] = value
      } else {
        const wantsArray = path[i + 1].append || path[i + 1].explicitIndex
        if (cursor[key] === undefined || typeof cursor[key] !== 'object')
          cursor[key] = wantsArray ? [] : Object.create(null)
        cursor = cursor[key]
      }
    }
  }
}

function write(key: string, input: QueryInput): void {
  const root = parseSearch(rawSearch.peek())
  const path = nodePath(key)
  setPath(root, path, normalizeInput(input))
  const next = serializeTree(root)
  if (next === rawSearch.peek()) return
  rawSearch.value = next
  scheduleFlush()
}


// ─── Nós reativos ─────────────────────────────────────────────────────────────

class QueryNodeState {
  readonly value: ReadonlySignal<QueryValue | undefined>
  readonly proxy: QueryNode
  private textSignal?: ReadonlySignal<string>
  private objectSignal?: ReadonlySignal<QueryValue | undefined>
  private existsSignal?: ReadonlySignal<boolean>
  private binding?: IQueryBinding

  constructor(readonly key: string) {
    this.value = computed(() => branchAt(parseSearch(rawSearch.value), nodePath(key)))
    this.proxy = new Proxy(Object.create(null) as object, createHandler(this)) as QueryNode
  }

  get text(): ReadonlySignal<string> {
    return (this.textSignal ??= computed(() => {
      const value = this.value.value
      return typeof value === 'string' || typeof value === 'number' ? String(value) : ''
    }))
  }

  get object(): ReadonlySignal<QueryValue | undefined> {
    return (this.objectSignal ??= computed(() => this.value.value))
  }

  get exists(): ReadonlySignal<boolean> {
    return (this.existsSignal ??= computed(() => hasPath(parseSearch(rawSearch.value), nodePath(this.key))))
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

  readonly peek = (): QueryValue | undefined => this.value.peek()
  readonly subscribe = (callback: (value: QueryValue | undefined) => void): (() => void) =>
    this.value.subscribe(callback)
  readonly set = (input: QueryInput): void => write(this.key, input)
  readonly remove = (): void => write(this.key, undefined)
  readonly push = (): void => requestPush()
  readonly at = (...segments: Array<string | number>): QueryNode =>
    getNode(segments.reduce<string>((key, segment) => childKey(key, String(segment)), this.key))
  readonly toText = (): string => this.value.value == null ? '' : typeof this.value.value === 'string' ? this.value.value : serializeTree(this.value.value)
  readonly toPrimitive = (hint: string): string | number => {
    const current = this.value.value
    if (hint === 'number') return current === undefined ? NaN : Number(current)
    return this.toText()
  }
  readonly toJSON = (): QueryValue | undefined => this.value.value
}

function createHandler(node: QueryNodeState): ProxyHandler<object> {
  return {
    get(_target, prop) {
      if (typeof prop === 'symbol') return prop === Symbol.toPrimitive ? node.toPrimitive : undefined
      switch (prop) {
        case 'value': return node.value.value
        case 'peek': return node.peek
        case 'subscribe': return node.subscribe
        case 'toString':
        case 'valueOf': return node.key ? node.toText : () => rawSearch.value
        case 'toJSON':
        case 'toJson': return node.toJSON
        case 'then': return undefined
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
        default: return getNode(childKey(node.key, prop))
      }
    },
    set(_target, prop, input) {
      if (typeof prop === 'symbol') return false
      write(prop === 'value' ? node.key : childKey(node.key, prop), input as QueryInput)
      return true
    },
    deleteProperty(_target, prop) {
      if (typeof prop === 'symbol') return false
      write(childKey(node.key, prop), undefined)
      return true
    },
    has(_target, prop) {
      return typeof prop === 'string' && getState(childKey(node.key, prop)).exists.value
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

export function updateQuery(recipe: (root: QueryRoot) => void): void {
  batch(() => recipe(query))
}

export const query: QueryRoot = getNode('')

// string=hello&stringAcentos=caf%C3%A9%20com%20a%C3%A7%C3%BAcar%20e%20p%C3%A3o&stringEspacos=hello%20world&stringPlus=hello+world&stringSimbolos=%26%3D%3F%2F%23%25&stringVazia=&stringTrue=true&stringFalse=false&numero=42&numeroNegativo=-17&float=3.14159&floatNegativo=-0.5&infinity=Infinity&infinityNegativo=-Infinity&nan=NaN&zero=0&zeroNegativo=-0&expoente=1e10&hex=0xFF&objeto.valor=um%20valor&objeto.outroValor=123&objeto.null=null&objeto.undefined=undefined&array[]=a&array[]=b&array[]=c&arrayNumerico[]=1&arrayNumerico[]=2&arrayNumerico[]=-3&arrayFloat[]=1.5&arrayFloat[]=-2.25&arrayVazio[]=&arrayNull[]=null&arrayUndefined[]=undefined&arrayMisto[]=texto&arrayMisto[]=123&arrayMisto[]=null&arrayMisto[]=undefined&array[]%5Bvalor%5D=x&arrayObjeto[].valor=a&arrayObjeto[].valor=b&arrayObjeto[].numero=1&arrayObjeto[].numero=2&arrayObjeto[].nulo=null&arrayObjeto[].indefinido=undefined&arrayObjeto[].negativo=-99&arrayObjeto[].float=1.75&arrayObjeto[].array[]=a&arrayObjeto[].array[]=b&arrayObjeto[].array[]=c&arrayObjeto[].array[]=null&arrayObjeto[].array[]=undefined&arrayObjeto[].arrayObjeto[].valor=deep1&arrayObjeto[].arrayObjeto[].valor=deep2&arrayObjeto[].arrayObjeto[].numero=10&arrayObjeto[].arrayObjeto[].numero=-20&arrayObjeto[].arrayObjeto[].nulo=null&arrayObjeto[].arrayObjeto[].indefinido=undefined&arrayAninhado[][]=a&arrayAninhado[][]=b&arrayAninhado[][]=c&arrayAninhado[][]=null&arrayAninhado[][]=undefined&arrayAninhado[][]=-1&arrayAninhado[][]=2.5&arrayAninhado[][]=Infinity&arrayAninhado[][]=-Infinity&arrayAninhado[][]=NaN&matriz[0][0]=00&matriz[0][1]=01&matriz[1][0]=10&matriz[1][1]=11&objetoAninhado.a.b.c=deep&objetoAninhado.a.b.numero=42&objetoAninhado.a.b.null=null&objetoAninhado.a.b.undefined=undefined&objetoAninhado.a.array[]=x&objetoAninhado.a.array[]=y&objetoAninhado.a.array[]=-1&objetoAninhado.a.array[]=null&chaveComPonto%2Eescapado=valor&chaveComEspaco%20aqui=valor&chaveComAcento%20caf%C3%A9=valor&json=%7B%22a%22%3A1%2C%22b%22%3A%5B1%2C2%5D%7D&jsonArray=%5B1%2C2%2C3%5D&jsonNull=%7B%22x%22%3Anull%7D&base64=SGVsbG8gV29ybGQ%3D&url=https%3A%2F%2Fexemplo.com%2Fpath%3Fa%3D1%26b%3D2&email=user%40example.com&data=2024-01-15T10%3A30%3A00Z&uuid=550e8400-e29b-41d4-a716-446655440000&ip=192.168.0.1&boolString=true&boolStringFalse=false&boolNumero=1&boolNumeroZero=0&dup=1&dup=2&dup=3
