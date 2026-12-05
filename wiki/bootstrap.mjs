import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const projectRoot = fileURLToPath(new URL('..', import.meta.url))
const [source] = JSON.parse(readFileSync(new URL('./sources.json', import.meta.url), 'utf8'))
const checkout = resolve(projectRoot, source.checkoutPath)
const localRepository = process.argv[2]

function git(directory, ...args) {
  return execFileSync('git', ['-C', directory, ...args], { encoding: 'utf8' }).trim()
}

function verify(directory) {
  const revision = git(directory, 'rev-parse', '--verify', 'HEAD')
  const origin = git(directory, 'remote', 'get-url', 'origin')
  if (revision !== source.gitSha || origin !== source.repository) {
    throw new Error(`请检查 ${directory} 的 origin 和提交。来源及目标提交见 wiki/sources.json。`)
  }
  if (git(directory, 'status', '--porcelain', '--untracked-files=all', '--', source.contentRoot)) {
    throw new Error(`本机论文语料存在未提交的改动，请在独立检出中保留这些改动。`)
  }
  const content = resolve(directory, source.contentRoot)
  for (const entry of ['index.md', 'schema/catalog.yaml']) {
    if (!statSync(resolve(content, entry)).isFile()) {
      throw new Error(`缺少 OKF 语料文件 ${entry}。`)
    }
  }
}

if (!existsSync(checkout)) {
  const staging = mkdtempSync(resolve(dirname(checkout), '.checkout-'))
  try {
    git(staging, 'init', '--quiet')
    git(staging, 'remote', 'add', 'origin', source.repository)
    const repository = localRepository ? resolve(localRepository) : 'origin'
    git(staging, 'fetch', '--quiet', '--depth', '1', '--', repository, source.gitSha)
    git(staging, 'switch', '--quiet', '--detach', 'FETCH_HEAD')
    verify(staging)
    renameSync(staging, checkout)
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

verify(checkout)
console.log(`${source.corpusId}@${source.gitSha}\n${resolve(checkout, source.contentRoot)}`)
