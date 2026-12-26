import type { GitHubClient } from '../packages/github/src'
import type { MeetingSummary, RoundtableOptions } from '../packages/roundtable/src'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { definePipeline, defineStage, fileStore } from '../packages/pipeline/src'
import { inspectRoundtable, loadRoundtable, resumeRoundtable, runRoundtable } from '../packages/roundtable/src'

const prefix = '<!-- ci-kit:release-review tag='
const end = '<!-- ci-kit:release-review:end -->'

interface Input {
  tagName: string
  commit: string
  repository: string
  attemptGroup: string
  previousTag: string | null
  commits: number
  files: number
  root: string
  client: Pick<GitHubClient, 'syncRelease' | 'tagCommit'>
  meeting: RoundtableOptions & { context: string }
}

function transcript(summary: MeetingSummary) {
  const lines = summary.conversation.map(({ name, content, finished }) => {
    const line = content.replace(/\r?\n+/g, ' ').trim()
    return `- ${name}：${line}${finished ? ' ✔' : ''}`
  })
  for (const failure of summary.failures)
    lines.push(`- ${failure.name}：发言失败（${failure.reason}）`)
  return lines.join('\n\n') || `本次圆桌没有形成记录。状态为 ${summary.status}`
}

function section(input: Input, lines: string) {
  const { tagName, previousTag, commits, files } = input
  const content = [
    `## 万事屋 · ${tagName}`,
    '',
    '![万事屋圆桌](https://raw.githubusercontent.com/cikit-js/ci-kit/main/.github/assets/yorozuya-roundtable.png)',
    '',
    `围绕 ${previousTag ?? '仓库初始提交'} → ${tagName} 吐槽，共 ${commits} 个 commit、${files} 个文件变更。`,
    '',
    '### 圆桌记录',
    '',
    lines.replaceAll('<!--', '&lt;!--')
  ].join('\n')
  return {
    prefix,
    start: `${prefix}${tagName} -->`,
    end,
    content,
    append: true
  }
}

export async function reviewRelease(input: Input) {
  const { root, commit, tagName, client, meeting, repository, attemptGroup } = input
  if (!/^v[\w.-]+$/.test(tagName) || !/^[a-f0-9]{40}$/.test(commit))
    throw new Error('Invalid release target')
  const identity = {
    repository,
    tagName,
    commit,
    attemptGroup
  }
  const runId = createHash('sha256').update(JSON.stringify(identity)).digest('hex')
  const outDir = join(root, 'roundtable-out')
  const runDir = join(outDir, runId)
  const restore = { ...meeting, runDir }
  const { fingerprint } = await loadRoundtable(meeting)
  const target = defineStage({
    name: 'target',
    effect: 'read',
    cache: false,
    async run() {
      if (await client.tagCommit(tagName) !== commit)
        throw new Error('Tag moved')
      return identity
    }
  })
  const discuss = defineStage<string>({
    name: 'meeting',
    effect: 'paid',
    requires: [target],
    input: {
      fingerprint,
      context: meeting.context,
      brief: meeting.brief ?? '',
      model: meeting.env?.AI_TEXT_MODEL ?? '',
      provider: meeting.env?.AI_TEXT_PROVIDER ?? ''
    },
    async run(ctx) {
      const result = await runRoundtable({
        ...meeting,
        outDir,
        runId,
        onUsage: ctx.usage
      })
      return transcript(result.summary)
    },
    async recover() {
      const status = await inspectRoundtable(restore)
      if (status.status === 'blocked')
        return { status: 'unknown' }
      if (status.status === 'completed') {
        return {
          status: 'completed',
          value: transcript(status.summary)
        }
      }
      return {
        status: 'resume',
        resume: async ctx => transcript((await resumeRoundtable({ ...restore, onUsage: ctx.usage })).summary)
      }
    }
  })
  const publish = defineStage({
    name: 'release',
    effect: 'write',
    stepsOnly: true,
    cache: false,
    requires: [discuss],
    async run(ctx) {
      const lines = ctx.get(discuss)
      const dir = join(root, 'out')
      await mkdir(dir, { recursive: true })
      const stem = join(dir, `release-review-${tagName}`)
      await writeFile(`${stem}.context.md`, meeting.context)
      await writeFile(`${stem}.md`, lines)
      // Re-rendering a finished meeting cannot make model requests.
      const state = await inspectRoundtable(restore)
      if (state.status !== 'completed')
        throw new Error('Missing meeting result')
      await resumeRoundtable(restore)
      await copyFile(join(runDir, 'record.json'), `${stem}.json`)
      const change = {
        tagName,
        commit,
        section: section(input, lines)
      }
      const receipt = await ctx.step<string>('section', {
        effect: 'write',
        input: change,
        operation: {
          id: `review-${runId}`,
          target: `${repository}/releases/${tagName}`,
          async reconcile(candidate) {
            const check = candidate ?? await client.syncRelease(change, { readOnly: true }).then(r => r.status === 'confirmed'
              ? r.value.html_url
              : r.status)
            if (!check)
              return { status: 'unknown' }
            if (check === 'unknown' || check === 'conflict')
              return { status: check }
            return { status: 'confirmed', receipt: check }
          }
        }
      }, async () => {
        const result = await client.syncRelease(change)
        return result.status === 'confirmed'
          ? result.value.html_url
          : result.status
      })
      return receipt
    }
  })
  const pipeline = definePipeline({
    name: 'release-review',
    stages: [target, discuss, publish]
  })
  const result = await pipeline.run({
    runId,
    store: fileStore(join(outDir, 'pipeline'))
  })
  return {
    url: result.get(publish),
    report: result.report
  }
}
