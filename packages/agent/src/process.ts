import { execFile, spawn } from 'node:child_process'
import { join } from 'node:path'
import process from 'node:process'
import { AgentError } from './index'

export function runProcess(file: string, args: string[], options: {
  cwd: string
  env: NodeJS.ProcessEnv
  signal: AbortSignal
  input?: string
  line: (line: string) => void
}) {
  if (options.signal.aborted)
    throw new AgentError('cancelled')
  return new Promise<number | null>((resolve, reject) => {
    const windows = process.platform === 'win32'
    const child = spawn(file, args, {
      cwd: options.cwd,
      env: options.env,
      windowsHide: true,
      detached: !windows,
      stdio: ['pipe', 'pipe', 'ignore']
    })
    let buffer = ''
    let overflow = false
    const kill = () => {
      if (!child.pid || child.exitCode !== null)
        return
      if (windows) {
        execFile(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'), [
          '/pid',
          String(child.pid),
          '/T',
          '/F'
        ], { windowsHide: true }, () => child.kill())
      }
      else {
        try {
          process.kill(-child.pid, 'SIGKILL')
        }
        catch {
          child.kill()
        }
      }
    }
    options.signal.addEventListener('abort', kill, { once: true })
    child.on('error', () => reject(new AgentError('engine')))
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      if (overflow)
        return
      buffer += chunk
      if (buffer.length > 8 * 1024 * 1024) {
        overflow = true
        kill()
        return
      }
      const lines = buffer.split('\n')
      buffer = lines.pop()!
      for (const line of lines) options.line(line.trim())
    })
    child.stdin.on('error', () => {})
    child.stdin.end(options.input ?? '')
    child.once('close', (code) => {
      options.signal.removeEventListener('abort', kill)
      if (overflow) {
        reject(new AgentError('protocol'))
      }
      else {
        if (buffer)
          options.line(buffer.trim())
        resolve(code)
      }
    })
  })
}
