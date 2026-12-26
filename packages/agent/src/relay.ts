import type { AgentUsage } from './index'
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'

/** Keep real credentials in the parent. The child can only request the selected model. */
export async function relay(provider: { baseUrl: string, apiKey: string, model: string }, usage: AgentUsage, limit: number, signal: AbortSignal) {
  const path = `/${randomUUID()}`
  let exceeded = false
  usage.requests = 0
  const server = createServer(async (req, res) => {
    try {
      if (req.method !== 'POST' || req.url !== `${path}/responses`) {
        res.writeHead(404).end()
        return
      }
      const parts: Uint8Array[] = []
      let size = 0
      for await (const part of req) {
        size += part.length
        if (size > 16 * 1024 * 1024)
          throw new Error('Oversized request')
        parts.push(part)
      }
      const body = Buffer.concat(parts)
      if (JSON.parse(body.toString()).model !== provider.model || signal.aborted) {
        res.writeHead(400).end()
        return
      }
      if (usage.requests! >= limit) {
        exceeded = true
        res.writeHead(403).end()
        return
      }
      usage.requests!++
      const response = await fetch(`${provider.baseUrl.replace(/\/$/, '')}/responses`, {
        method: 'POST',
        body,
        signal,
        redirect: 'error',
        headers: { 'authorization': `Bearer ${provider.apiKey}`, 'content-type': 'application/json', 'accept': 'text/event-stream' }
      })
      if (!response.ok || !response.body) {
        await response.body?.cancel()
        res.writeHead(response.status).end()
        return
      }
      res.writeHead(200, { 'content-type': response.headers.get('content-type') ?? 'text/event-stream' })
      for await (const chunk of response.body) {
        if (res.destroyed)
          break
        if (!res.write(chunk))
          await once(res, 'drain', { signal })
      }
      res.end()
    }
    catch {
      if (res.headersSent)
        res.destroy()
      else res.writeHead(502).end()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (typeof address !== 'object' || !address)
    throw new Error('Cannot bind agent relay')
  return {
    url: `http://127.0.0.1:${address.port}${path}`,
    exceeded: () => exceeded,
    close() {
      server.close()
      server.closeAllConnections()
    }
  }
}
