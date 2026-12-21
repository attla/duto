import { basename, join, resolve } from 'pathe'
import { command } from 't0n/cli'
import { bold, dim, red } from 't0n/color'
import { event, step, rn } from 't0n/log'
import { _root } from '@/utils'
import versions from './version.json'

import { homedir } from 'node:os'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import confirm from '@inquirer/confirm'
import input from '@inquirer/input'
import select from '@inquirer/select'
import { createSpinner } from 'nanospinner'
import { exit } from 'node:process'

const internals = {
  cripta: '0.x',
  duto: 'link:'+ join(process.env.BUN_INSTALL_GLOBAL_DIR || join(homedir(), '.bun/install/global'), 'node_modules/duto'),
  forj: '0.x',
  t0n: '0.x',
}

let isWorkspace = false
const rootPackage = join(_root, 'package.json')
if (existsSync(rootPackage)) {
  const rootPkg = JSON.parse(readFileSync(rootPackage, 'utf-8'))
  isWorkspace = 'catalog' in rootPkg
}

const types = ['pages', 'server', 'workspace']
const templates = [
  'aws',
  'workerd',
  'vercel',
]

const renameFiles: Record<string, string | undefined> = {
  _gitignore: '.gitignore',
  _gitkeep: '.gitkeep',
}

function mkdirp(dir: string) {
  try {
    mkdirSync(dir, { recursive: true })
  } catch (e) {
    if (e instanceof Error) {
      if ('code' in e && e.code === 'EEXIST') {
        return
      }
    }
    throw e
  }
}

function copy(src: string, dest: string) {
  const stat = statSync(src)
  stat.isDirectory()
    ? copyDir(src, dest)
    : copyFileSync(src, dest)
}
function copyDir(srcDir: string, destDir: string) {
  mkdirSync(destDir, { recursive: true })
  for (const file of readdirSync(srcDir)) {
    const srcFile = resolve(srcDir, file)
    const destFile = resolve(destDir, file)
    copy(srcFile, destFile)
  }
}

export default command({
	meta: {
		name: 'new',
    description: 'Create a new project from a template',
    alias: ['c', 'new']
	},
  args: {
    install: {
			alias: 'i',
      description: 'Install dependencies',
      type: 'boolean',
      default: false,
    },
    type: {
      description: 'Project type',
      type: 'enum',
      options: types,
    },
    template: {
			alias: 't',
      description: 'Template to use',
      type: 'enum',
      options: templates,
    },
  },
  async run({ args }) {
    try {
      // @ts-ignore
      let dir = args._[0]
      if (dir) {
        step(bold('Using target directory: '+ dim('/'+ dir.replace(/^\//, ''))))
      } else {
        dir = await input({ message: 'Target directory', default: _root })
        if (!dir.startsWith(_root))
          dir = join(_root, dir)
      }

      const type = args.type || (await select({
        loop: true,
        message: 'Which type of project is it?',
        choices: types.map(v => ({ title: v, value: v})),
      }))

      if (!type)
        throw new Error('No type selected')
      if (!types.includes(type))
        throw new Error(`Invalid type selected: ${type}`)

      const dirs = [type === 'server' ? 'base' : '']
      const name = basename(/^(\.\/|\.\\|\.)$/.test(dir) ? _root : dir)

      if (type === 'server') {
        const template = args.template || (await select({
          loop: true,
          message: 'Which template do you want to use?',
          choices: templates.map(v => ({ title: v, value: v})),
          default: 'workerd',
        }))

        if (!template)
          throw new Error('No template selected')
        if (!templates.includes(template))
          throw new Error(`Invalid template selected: ${template}`)

        dirs.push(template)
      }

      if (
        existsSync(dir) && readdirSync(dir).length > 0
        && !(await confirm({ message: 'Directory not empty. Continue?', default: false }))
      ) {
        process.exit(1)
      } else {
        mkdirp(dir)
      }

      const spinner = createSpinner('Cloning project..').start()
      for (const d of dirs) {
        const templateDir = resolve(import.meta.dir, `./templates/${type}/`+ d)
        const files = readdirSync(templateDir)
        for (const file of files)
          copy(join(templateDir, file), join(dir, renameFiles[file] ?? file))
      }

      spinner.success(bold('Cloned project'))

      const pkgPath = join(dir, 'package.json')
      if (existsSync(pkgPath)) {
        const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8'))
        if (type != 'workspace') pkg.name = name
        if (pkg.catalog) Object.entries(versions).forEach(([id, version]) => pkg.catalog[id] = version)
        for (const key of ['dependencies', 'devDependencies']) { // @ts-ignore
          if (key in pkg) for (const id in pkg[key]) pkg[key][id] = isWorkspace ? (existsSync(join(_root, 'packages', id)) ? 'workspace:*' : (id in internals ? internals[id] : 'catalog:')) : (versions[id] || pkg[key][id])
        }

        writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg, null, 2))
      }

      if (type === 'workspace') {
        for (const folder of ['apis', 'apps', 'packages']) {
          const folderPath = join(dir, folder)
          !existsSync(folderPath) && mkdirSync(folderPath, { recursive: true })
        }
      }

      const install = args.install || (await confirm({ message: 'Install dependencies?', default: false }))
      if (install) {
        const spinner2 = createSpinner('Installing project dependencies').start()
        // stdout: 'ignore'
        const proc = Bun.spawn(['bun', 'i'], { cwd: dir, stdout: 'inherit', stderr: 'inherit' })
        const procExit = await proc.exited

        if (procExit === 0) {
          spinner2.success(bold('Installed dependencies'))
        } else {
          spinner2.stop({
            mark: red('×'),
            text: 'Failed to install project dependencies',
          })
          exit(procExit)
        }
      }

      event(bold('Project successfully created'))
      if (dir != _root) {
        rn()
        console.log(
          dim('Get started with:'),
          bold(`cd ${name} && duto dev`),
        )
      }
    } catch (e) {
      // @ts-ignore
      if (!['ExitPromptError'].includes(e?.name)) throw e
    }

	},
})
