import { join } from 'node:path'
import { getEnv, JSJSON, newID } from 't0n'

import { getAliases } from './aliases'
import { getPages } from './routes'
import { getContent } from './mdx'
import { _pages } from '@/utils'

import getI18n, { i18nRoutes } from '../i18n/server'

import type {
  Metadata,
  DutoOptions,
} from './types'

export async function getMetadata(conf: DutoOptions) {

  // Bun.plugin({
  //   name: 'virtual-modules',

  //   setup(build) {
  //     build.onResolve({ filter: /^:duto/ }, args => ({ ...args, namespace: 'duto' }))

  //     build.onLoad(
  //       { filter: /.*/, namespace: 'duto' },
  //       args => {

  //         return {
  //           contents: `
  //   export const views = [
  //     ["/:locale", "nrds2e", { locale: 0 }]
  //   ]
  // `,
  //           loader: 'js',
  //         }
  //       },
  //     )
  //   },
  // })

  const meta = {
    root: conf.root,
    dir: conf.pagesDir,
    outDir: conf.outDir,
    outPath: join(conf.root, conf.outDir),
    plugins: conf.plugins,
    ...getEnv('duto', {}),

    entry: join(_pages, 'client', 'app.tsx'),
    entries: [] as string[],
    cache: new Map(),
    summary: new Map(),
    aliases: await getAliases(conf.root),
    contentId: newID(),
    string: '',
  } as Metadata
  await getContent(meta)
  await getI18n(meta)


  // Primeiro, descubra o caminho real da lib.. Não importe ainda usando o specifier "duto"
  // const dutoPath = import.meta.resolve('duto')

  const content: [string, Record<string, any>][] = Array.from(meta.content.values()).map(c => [c.path, c.meta])
  Bun.plugin({
    name: 'duto-runtime',
    setup(builder) {
      builder.module('duto', async () => ({
        loader: 'object',
        exports: {
          ...(await import(import.meta.resolve('duto'))),
          content: new Map(content),
          fallbackLocale: meta.i18n.fallbackLocale,
          locales: meta.i18n.locales,
          localeOptions: meta.i18n.options,
        },
      }))
    },
  })

  await getPages(meta)
  await i18nRoutes(meta)

  const layoutsArr = Array.from(meta.layouts.values())
  meta.string += `\n${meta.routes.filter(r => r.is404).map(r => `\nimport Page${r.id + (r.hasGetProps ? `, { getProps as getProps${r.id} }` : '')} from '${r.path}'`).join('\n')}
${layoutsArr.map(l => `\nimport Layout${l.id} from '${l.path}'`).join('\n')}
${Array.from(meta.loads.values()).map(l => `\nimport { Loading as Loading${l.id} } from '${l.path}'`).join('\n')}

export const views = [${meta.routes.map(r => `[${JSJSON(r.pattern)},${r.is404 ? 'Page' + r.id : `'${r.path}'`},${Object.keys(r.params).length ? JSJSON(r.params) : (r.hasGetProps || r.hasLoading ? '0' : '')}${r.hasGetProps ? (r.is404 ? `,getProps${r.id}` : `,1`) : (r.hasLoading ? ',0' : '')}${r.hasLoading ? `,Loading${r.id}` : ''}]`).join(',')}]

export const layouts = [${layoutsArr.map(l => `{path:'${l.pattern}', view: Layout${l.id}}`).join(',')}]

export const content = new Map(${JSJSON(content)})

`

  return meta
}
