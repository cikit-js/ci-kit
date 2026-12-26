import process from 'node:process'
import { runRoundtable } from '../src'

const [configDir, outDir] = process.argv.slice(2)
if (!configDir || !outDir)
  throw new Error('Missing test directories')

void runRoundtable({
  configDir,
  outDir,
  runId: 'interrupted',
  async callText(request, context) {
    if (context.seatId === 'jaina') {
      await request.onRequest?.({ type: 'started', id: 'uncertain' })
      await new Promise(resolve => setTimeout(resolve, 15000))
    }
    return {
      provider: 'fake',
      model: 'offline',
      value: 'saved',
      usage: { input: 10, output: 3 },
      structured: { verdict: 'pass' }
    }
  },
  onEvent(event) {
    if (event.type === 'statement.completed')
      process.exit(42)
  }
})
