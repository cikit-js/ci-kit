import { Buffer } from 'node:buffer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AiError } from '../src/errors'
import { detectImageFormat, image } from '../src/index'
import { ENV, mockFetch } from './sdk-fixtures'

afterEach(() => {
  vi.unstubAllGlobals()
})

const PNG_BYTES = new Uint8Array([
  0x89,
  0x50,
  0x4E,
  0x47,
  0x0D,
  0x0A,
  0x1A,
  0x0A,
  0x00
])
const JPEG_BYTES = new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0, 0x00])

describe('image requests', () => {
  it('decodes a base64 image and detects its format', async () => {
    mockFetch(() => Response.json({
      data: [
        {
          b64_json: Buffer.from(PNG_BYTES).toString('base64')
        }
      ]
    }))
    const result = await image({ prompt: 'scene', size: '2560x1440', env: ENV })
    expect(detectImageFormat(result.value)).toBe('png')
  })

  it('sends the requested size with the provider separator', async () => {
    const calls = mockFetch(() => Response.json({
      data: [
        {
          b64_json: Buffer.from(PNG_BYTES).toString('base64')
        }
      ]
    }))
    await image({ prompt: 'scene', size: '2560x1440', env: ENV })
    expect(calls[0]!.body.size).toBe('2560x1440')
  })

  it('honours AI_IMAGE_SIZE and AI_IMAGE_MODEL', async () => {
    const calls = mockFetch(() => Response.json({
      data: [
        {
          b64_json: Buffer.from(PNG_BYTES).toString('base64')
        }
      ]
    }))
    await image({
      prompt: 'scene',
      env: { ...ENV, AI_IMAGE_SIZE: '1024x768', AI_IMAGE_MODEL: 'custom-image' }
    })
    expect(calls[0]!.body.size).toBe('1024x768')
    expect(calls[0]!.body.model).toBe('custom-image')
  })

  it('rejects a multi-image response', async () => {
    mockFetch(() => Response.json({
      data: [
        {
          b64_json: Buffer.from(PNG_BYTES).toString('base64')
        },
        {
          b64_json: Buffer.from(PNG_BYTES).toString('base64')
        }
      ]
    }))
    await expect(image({ prompt: 'scene', env: ENV })).rejects.toMatchObject({ kind: 'output' })
  })

  it('rejects an empty image list', async () => {
    mockFetch(() => Response.json({ data: [] }))
    await expect(image({ prompt: 'scene', env: ENV })).rejects.toMatchObject({ kind: 'output' })
  })

  it('rejects an item level error without echoing the message', async () => {
    mockFetch(() => Response.json({
      data: [
        {
          error: { code: 'OutputImageSensitiveContentDetected', message: 'prompt echoed here' }
        }
      ]
    }))
    const error = await image({ prompt: 'scene', env: ENV }).catch(value => value)
    expect(error).toBeInstanceOf(AiError)
    expect(error.kind).toBe('output')
    expect(error.message).toContain('OutputImageSensitiveContentDetected')
    expect(error.message).not.toContain('prompt echoed here')
  })

  it('rejects a payload that is not an image', async () => {
    mockFetch(() => Response.json({
      data: [
        {
          b64_json: Buffer.from('not an image').toString('base64')
        }
      ]
    }))
    await expect(image({ prompt: 'scene', env: ENV })).rejects.toMatchObject({ kind: 'output' })
  })

  it('downloads a URL result without forwarding the API key', async () => {
    const calls = mockFetch((call) => {
      if (call.url.includes('/images/generations')) {
        return Response.json({
          data: [
            { url: 'https://cdn.example/image.png' }
          ]
        })
      }
      return new Response(JPEG_BYTES)
    })
    const result = await image({ prompt: 'scene', env: ENV })
    expect(detectImageFormat(result.value)).toBe('jpeg')
    const download = calls.find(call => call.url === 'https://cdn.example/image.png')!
    expect(download.headers.authorization).toBeUndefined()
  })

  it('refuses a non-HTTPS image URL', async () => {
    mockFetch(() => Response.json({
      data: [
        { url: 'http://cdn.example/image.png' }
      ]
    }))
    await expect(image({ prompt: 'scene', env: ENV })).rejects.toMatchObject({ kind: 'output' })
  })

  it('rejects an invalid size before any request', async () => {
    const calls = mockFetch(() => Response.json({ data: [] }))
    await expect(image({ prompt: 'scene', size: 'big', env: ENV })).rejects.toMatchObject({ kind: 'config' })
    expect(calls).toHaveLength(0)
  })
})
