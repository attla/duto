import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { IMPORT, JSJSON } from 't0n'

import type { Metadata, I18nMetadata } from '#/compiler/types'

import intl from './client'

export default async function getI18n(meta: Metadata) {
  let file = ''

   for (const variant of [
    'i18n.ts',
    'i18n/index.ts',
  ]) {
    const path = join(meta.root, variant)
    if (existsSync(path)) {
      file = path
      break
    }
  }

  if (!file) return {} as I18nMetadata
  const mod = await IMPORT<I18nMetadata>(file)

  // @ts-ignore
  if (['locales', 'fallbackLocale', 'options'].some(i => !mod[i]))
    return {} as I18nMetadata

  const paths: Record<string, Record<string, string>> = {}

  const messages: Record<string, Record<string, string>> = {}
  for (const locale of mod.locales) {
    const intlPath = join(meta.root, 'i18n', locale + '.ts')
    if (existsSync(intlPath)) {
      const intlMod = await IMPORT<{default:{paths: Record<string, string>, messages: Record<string, string>}}>(intlPath)
      paths[locale] = intlMod.default.paths
      messages[locale] = intlMod.default.messages
    }
  }

  meta.string += `\nexport const fallbackLocale = ${JSJSON(mod.fallbackLocale)}
export const options = ${JSJSON(mod.options)}
export const locales = ${JSJSON(mod.locales)}
`
  // TODO: rever isso... pode nao estar populando _paths e __paths corretamente..
  intl(mod.fallbackLocale, mod.locales, messages, paths)
  return meta.i18n = { ...mod, messages, paths }
}

export function i18nRoutes(meta: Metadata) {
  for (const r of meta.routes) {
    if (typeof r.pattern !== 'string') return r
    const path = r.pattern.split('/')
    const _paths = Array.from(new Set(meta.i18n.locales.map(locale => path.map(p => meta.i18n.paths[locale]?.[p] || p).join('/'))))

    r.pattern = _paths.length === 1 ? _paths[0] : _paths
  }
}
