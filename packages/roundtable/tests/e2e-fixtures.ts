import type { Call } from './helpers'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fakeClock } from './helpers'

/** One table, several seats — the shape of a real review meeting. */
export const TABLE = `---
title: 文章审核圆桌
durationMs: 60000
maxPoolTokens: 5000
threshold: 0.6
onVeto: re-propose
maxAttempts: 2
---
`

export const SEATS = {
  'grom.md': `---
id: grom
role: 门店读者视角
identity:
  name: 格罗姆
  avatar: 🏪
seat:
---
格罗姆。
`,
  'jaina.md': `---
id: jaina
role: 品牌与表达
identity:
  name: 吉安娜
  avatar: ✍️
seat:
---
吉安娜。
`,
  'uther.md': `---
id: uther
role: 合规与风险
identity:
  name: 乌瑟尔
  avatar: ⚖️
seat:
  canVeto: true
---
乌瑟尔。
`,
  'medivh.md': `---
id: medivh
role: 事实核查
identity:
  name: 麦迪文
  avatar: 🛡️
seat:
---
麦迪文。
`
}

export const pass = JSON.stringify({ verdict: 'pass', reason: '' })

/**
 * A reply function for e2e runs.
 *
 * Seats close with a passing vote unless the test supplies another reply.
 */
export function seatReplies(
  replies: Record<string, string | ((call: Call, index: number) => Promise<string | Error>)> = {}
): (call: Call, index: number) => string | Error | Promise<string | Error> {
  return (call, index) => {
    for (const [marker, reply] of Object.entries(replies)) {
      if (call.system?.trimEnd().endsWith(marker)) {
        return typeof reply === 'function'
          ? reply(call, index)
          : reply
      }
    }
    return pass
  }
}

/**
 * A stepping clock: a discussion ends when the simulated time is used up, not
 * when the machine happens to be fast enough. Every read costs 100ms.
 */
export const clock = () => fakeClock(undefined, 100)

export async function readRun(runDir: string) {
  return {
    record: JSON.parse(await readFile(join(runDir, 'record.json'), 'utf8')),
    state: JSON.parse(await readFile(join(runDir, 'state.json'), 'utf8')),
    minutes: await readFile(join(runDir, 'record.md'), 'utf8')
  }
}
