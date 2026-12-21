import { command } from 't0n/cli'
import { green, dim } from 't0n/color'
import { event } from 't0n/log'
import { createSpinner } from 'nanospinner'
import { version } from '!/package.json'

export default command({
  meta: {
    name: 'upgrade',
    description: 'Upgrade to latest version of Duto',
  },
  async run() {
    const spinner = createSpinner('Upgrading...').start()

    const proc = Bun.spawn(['bun', 'update', '-g', 'duto', '--force'], { stdout: 'pipe', stderr: 'pipe' })

    const [exitCode, stdout, stderr] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ])

    if (exitCode !== 0) {
      spinner.error({ text: 'Failed to upgrade Duto' })
      stderr && console.error(stderr)
      // stdout && console.log(stdout)
      process.exit(exitCode)
    }

    const match = (stdout + '\n' + stderr).match(/duto.*?(\d+\.\d+\.\d+)\s*->\s*(\d+\.\d+\.\d+)/i,)
    if (!match) return spinner.success({ text: 'Already up to date' })
    spinner.success({ text: 'Upgraded' })

    const [, oldVersion, newVersion] = match
    event(`${dim(version ?? 'unknown')} → ${green(newVersion)}`)
  },
})
