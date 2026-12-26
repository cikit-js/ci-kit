import { access, mkdir, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

const TABLE = `---
title: 软件变更讨论
mode: review
durationMs: 180000
maxPoolTokens: 5000
threshold: 0.6
onVeto: abort
maxAttempts: 1
discussion:
  speaking:
    minStatements: 1
    maxStatements: 3
---

围绕传入的变更说明、代码差异和测试记录讨论。
一次只讨论一个具体问题，说明判断依据。缺少信息时指出需要核实的内容。
每位参与者独立投票，说明理由。项目决定如何使用会议结果。
`

const examples = [
  {
    id: 'behavior',
    name: '行为分析',
    target: '说明变更前后可观察到的差异',
    focus: '选一个具体输入，比较新旧行为。指出材料中没有说明的前提。'
  },
  {
    id: 'compatibility',
    name: '兼容性检查',
    target: '找出已有调用方式可能受到的影响',
    focus: '从调用方角度核对公开参数、默认值和返回结构。举出需要迁移的调用示例。'
  },
  {
    id: 'recovery',
    name: '故障恢复',
    target: '检查失败后的状态是否可恢复',
    focus: '考虑中断、超时和重复执行。若存在无法恢复的数据损失风险，给出触发条件和依据后再否决。',
    canVeto: true
  },
  {
    id: 'tests',
    name: '测试验证',
    target: '核对变更是否有相应的测试证据',
    focus: '结合已有讨论给出最小复现步骤和预期结果。区分已有测试与建议增加的测试。'
  }
]

function seatContent(seat: typeof examples[number]) {
  return `---
id: ${seat.id}
role: ${seat.name}
target: ${seat.target}
identity:
  name: ${seat.name}
seat:
  canVeto: ${Boolean(seat.canVeto)}
  weight: 1
  fallback: skip
---

${seat.focus}
`
}

async function exists(path: string) {
  try {
    await access(path)
    return true
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      throw error
    return false
  }
}

// Reuse the previous init paths on an explicit reset. Adding four more files
// would keep stale seats active alongside the new example.
const previousPaths = [
  '01-medivh.md',
  '02-grom.md',
  '03-uther.md',
  '04-jaina.md'
]

export async function writeExample(dir: string, force = false): Promise<string[]> {
  const target = resolve(dir)
  const files = [
    {
      path: join(target, 'table.md'),
      content: TABLE
    }
  ]
  for (const [index, seat] of examples.entries()) {
    const path = join(target, 'seats', `0${index + 1}-${seat.id}.md`)
    const previous = join(target, 'seats', previousPaths[index]!)
    files.push({
      path: force && !await exists(path) && await exists(previous)
        ? previous
        : path,
      content: seatContent(seat)
    })
  }

  if (!force) {
    for (const file of files) {
      if (await exists(file.path))
        throw new Error(`${file.path} already exists; pass --force to overwrite`)
    }
  }

  for (const file of files) {
    await mkdir(dirname(file.path), { recursive: true })
    await writeFile(file.path, file.content, {
      flag: force ? 'w' : 'wx'
    })
  }
  return files.map(file => file.path)
}
