import { on } from 't0n'
import { go, $ } from 'duto'
import { route } from '../i18n/client'

const scrollHistory: Record<string, number> = {}
// @ts-ignore
const sync = async e => {
  self.scrollTo(0, scrollHistory[self.location.pathname] ?? 0)
}

on('popstate', sync)
on('pushState', sync)
on('replaceState', sync)
// on('hashchange', sync)

addEventListener('@go', e => {
  const el = (e as CustomEvent<HTMLAnchorElement>).detail
  if (el.href) {
    scrollHistory[self.location.pathname] = self.scrollY
    scrollHistory[el.href.split('?')[0].replace(self.location.origin, '')] = 0
    go(el.href)
  }
})

export default class Link extends HTMLAnchorElement {
  static observedAttributes = [
    'href',
    'target',
    'download',
    'rel',
    'hreflang',
    'referrerpolicy',
    'ping',
    'type',
  ]
  #unsubscribe: (() => void)[] = []
  #href: string | null = null

  constructor() {
    super()
    this.addEventListener('click', this.#onClick)
  }

  connectedCallback() {
    this.#href = this.getAttribute('href')
    this.#unsubscribe = [
      // @ts-ignore
      on('@i18n', e => this.build(e?.val)),
      // @ts-ignore
      on('@go', e => this.active(e.href)),
    ]

    document.readyState === 'interactive' || document.readyState === 'complete'
      ? this.build()
      : setTimeout(this.build, 0)
  }

  disconnectedCallback() {
    this.removeEventListener('click', this.#onClick)
    if (this.#unsubscribe.length) {
      this.#unsubscribe.forEach(unsub => unsub?.())
      this.#unsubscribe = []
    }
  }

  build(val?: string) {
    const href = this.#href
    if (!href || href.charCodeAt(0) === 47 || href.startsWith('http')) return
    this.setAttribute('href', route(href, val))
    this.active($.route.path)
  }

  active(path: string) {
    const href = this.getAttribute('href')
    console.log(path, href)
    console.log(path === href)
    this.toggleAttribute('active', path === href || path === this.#href)
  }

  #onClick = (e: MouseEvent) => {
    if (
      e.defaultPrevented // respects default behavior
      || this.target === '_blank'
      // allow ctrl/cmd+click to open in new tab normally
      || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey
      || e.button !== 0
    ) return

    e.preventDefault()
    if (this.hasAttribute('href')) // TODO: resumir com dados basicos no detail
      self.dispatchEvent(new CustomEvent('@go', { detail: this }))

    // TODO: scroll from #hash to elements
  }
}
