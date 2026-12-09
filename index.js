#!/usr/bin/env node

/**
 * This script executes `npm outdated` (or `yarn outdated` / `pnpm outdated`, detected by lockfile or
 * forced via `--pm=npm|yarn|pnpm`) and enriches outdated packages with
 * information possibly documented in the package.json.md file. To get the
 * information grepped from the package.json.md file, an entry must match the
 * RegExp `REGEXP_PACKAGE_ENTRY_TPL` (have a lokk in README.md for examples).
 */

import fs from 'node:fs'
import { exec } from 'node:child_process'

const DEFAULT_PACKAGE_JSON_MD_CONTENT = `# [package.json](https://docs.npmjs.com/cli/v11/configuring-npm/package-json)

## Update Hints
`
const COMMANDS = {
  npm: 'npm outdated --json',
  yarn: 'yarn outdated --json', // yarn classic (v1) only, yarn berry has no `outdated`
  pnpm: 'pnpm outdated --format json'
}
const FILE_PACKAGE_JSON_MD = './package.json.md'
// an entry may list several packages: - `a`, `b` DEPENDENT reason
const REGEXP_PACKAGE_ENTRY_TPL = `Update Hints[\\s\\S]*[*-] (?:\`[^\`]+\`, )*\`{PACKAGE_NAME}(@.*?)?\`(?:, \`[^\`]+\`)* ((?:(?!@http).)+)?(@http.*)?\n`

const detectPackageManager = () => {
  const arg = process.argv.find((a) => a.startsWith('--pm='))
  if (arg) return arg.slice(5)
  if (fs.existsSync('pnpm-lock.yaml')) return 'pnpm'
  if (fs.existsSync('yarn.lock')) return 'yarn'
  return 'npm'
}

// normalizes the output of all package managers to { name: { current, wanted, latest } }
const parseOutdated = (pm, stdout) => {
  if (pm !== 'yarn') return JSON.parse(stdout)
  const table = stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((l) => l.type === 'table')
  return Object.fromEntries(
    (table?.data.body ?? []).map(([name, current, wanted, latest]) => [name, { current, wanted, latest }])
  )
}

const readPackageJsonMd = () => {
  try {
    return fs.readFileSync(FILE_PACKAGE_JSON_MD, 'utf-8')
  } catch (error) {
    if (error?.code === 'ENOENT') {
      try {
        fs.writeFileSync(FILE_PACKAGE_JSON_MD, DEFAULT_PACKAGE_JSON_MD_CONTENT, 'utf-8')
        return DEFAULT_PACKAGE_JSON_MD_CONTENT
      } catch (writeError) {
        console.error(`error: ${writeError?.message}`)
        process.exit()
      }
    } else {
      console.error(`error: ${error?.message}`)
      process.exit()
    }
  }
}

const addHintsFromPackageJsonMd = (outdated) => {
  const mdContents = readPackageJsonMd()

  Object.entries(outdated).forEach(([outdatedName, outdatedVersions]) => {
    const versionHints = mdContents.match(new RegExp(REGEXP_PACKAGE_ENTRY_TPL.replace('{PACKAGE_NAME}', outdatedName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))))
    const hint = versionHints && versionHints.length > 2 && versionHints[2] ? versionHints[2] : ''
    const issue = versionHints && versionHints.length > 3 && versionHints[3] ? versionHints[3] : ''
    outdated[outdatedName].hint = hint.length > 60 ? `${hint.substring(0, 55)}[...]` : hint
    outdated[outdatedName].issue = issue?.length ? issue.match(/([^\/]+)\/?$/)[0] : issue
  })

  return outdated
}

const show = (all, withoutHints = false) => {
  const output = withoutHints
    ? Object.entries(all).reduce((acc, [key, value]) => {
      if (!value.hint) {
        acc[key] = value
      }
      return acc
    }, {})
    : all

  console.table(output, ['current', 'wanted', 'latest', 'hint', 'issue'])
}

const packageManager = detectPackageManager()
if (!COMMANDS[packageManager]) {
  console.error(`error: unknown package manager "${packageManager}", use one of ${Object.keys(COMMANDS).join(', ')}`)
  process.exit(1)
}

// outdated packages make npm, yarn and pnpm exit with 1, so only stdout is relevant
exec(COMMANDS[packageManager], { maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
  if (stdout.trim()) {
    const result = addHintsFromPackageJsonMd(parseOutdated(packageManager, stdout))
    show(result, process.argv.includes('--without-hints'))
  } else if (error) {
    console.error(`error: ${error?.message}`)
    console.error(`stderr: ${stderr}`)
    process.exit()
  }
})
