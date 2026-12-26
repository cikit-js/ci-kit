import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { collectReleaseHistory, renderReleaseContext, resolvePreviousTag } from '../packages/changelog/src'
import { applyEnv, readEnvFile } from '../packages/env/src'
import { githubClientFromEnv } from '../packages/github/src'
import { formatReport } from '../packages/pipeline/src'
import { reviewRelease } from './release-flow'

const root = resolve(import.meta.dirname, '..')

async function main() {
  const envFile = join(root, '.env')
  if (existsSync(envFile))
    applyEnv(readEnvFile(envFile))
  const env = process.env
  const index = process.argv.indexOf('--tag')
  const tagName = (index >= 0
    ? process.argv[index + 1]
    : env.RELEASE_TAG || env.GITHUB_REF_NAME)?.trim()
  if (!tagName || !/^v[\w.-]+$/.test(tagName))
    throw new Error('请指定有效的版本标签')
  const client = githubClientFromEnv()
  env.AI_TEXT_PROVIDER ||= 'minimax'
  if (!['minimax', 'minimax-cn'].includes(env.AI_TEXT_PROVIDER) || !env.AI_API_KEY)
    throw new Error('请检查 MiniMax 服务商和密钥配置')
  const commit = execFileSync('git', ['rev-parse', '--verify', `refs/tags/${tagName}^{commit}`], { cwd: root, encoding: 'utf8' }).trim()
  if (env.GITHUB_EVENT_NAME === 'push' && env.GITHUB_SHA !== commit)
    throw new Error('标签与触发提交不一致')
  const previousTag = resolvePreviousTag({ cwd: root, to: tagName, pattern: 'v*' })
  const history = collectReleaseHistory({
    cwd: root,
    from: previousTag ?? undefined,
    to: tagName,
    includeMerges: true
  })
  const result = await reviewRelease({
    root,
    tagName,
    commit,
    client,
    previousTag,
    repository: env.GITHUB_REPOSITORY!,
    attemptGroup: env.GITHUB_RUN_ID ?? 'local',
    commits: history.commits.length,
    files: history.files.length,
    meeting: {
      configDir: join(root, '.ci-kit', 'roundtable', 'release-review'),
      brief: '围绕这次 ci-kit 发版的材料吐槽。每次保持短句，别给结论、建议清单或行动安排。',
      context: renderReleaseContext(history),
      env,
      ai: { retries: 0 },
      onProgress: line => console.error(line)
    }
  })
  console.log(formatReport(result.report))
  console.log('GitHub Release 已核对', result.url)
}

try {
  await main()
}
catch (error) {
  console.error(error instanceof Error
    ? error.message
    : '发版核对失败')
  process.exitCode = 1
}
