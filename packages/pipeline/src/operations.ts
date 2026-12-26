import type { Event, Operation, Store, Verification } from './types'
import { hash, identifier, pack, PipelineError, seal, snapshot, unseal } from './values'

interface Intent {
  target: string
  fingerprint: string
  token: string
}

interface Receipt {
  token: string
  value: unknown[]
  actor?: string
}

function root(id: string) {
  return `operations/${hash(identifier(id))}`
}

async function saveReceipt(store: Store, key: string, receipt: Receipt) {
  if (!await store.create(`${key}/receipt`, seal(receipt))) {
    const saved = await store.read(`${key}/receipt`)
    if (!saved || hash(unseal<Receipt>(saved).value) !== hash(receipt.value))
      throw new PipelineError('receipt-conflict')
  }
}

/** Use only after independently verifying the target and the reported input token. */
export async function confirmOperation(store: Store, options: {
  id: string
  recovery: string
  actor: string
  receipt: unknown
}) {
  const key = root(options.id)
  const intent = await store.read(`${key}/intent`)
  if (!store.durable || !options.actor.trim() || options.receipt == null || !intent || unseal<Intent>(intent).token !== options.recovery)
    throw new PipelineError('confirmation-mismatch')
  await saveReceipt(store, key, {
    token: options.recovery,
    value: pack(options.receipt),
    actor: options.actor
  })
}

export async function writeOnce(
  store: Store,
  operation: Operation<unknown>,
  fingerprint: string,
  event: Event,
  retry: readonly string[],
  execute: () => Promise<unknown>,
  valid: (value: unknown) => Promise<boolean>
) {
  const { id, target, reconcile } = operation
  const key = root(id)
  const token = hash([id, target, fingerprint])
  const intent = { target, fingerprint, token }
  function stop(code: string, recovery = token): never {
    throw new PipelineError(code, event.path, recovery)
  }

  const owner = await store.create(`${key}/intent`, seal(intent))
  if (!owner) {
    const raw = await store.read(`${key}/intent`)
    if (!raw || hash(unseal<Intent>(raw)) !== hash(intent))
      throw new PipelineError('operation-input-conflict', event.path)
  }

  async function confirm(value: unknown, status: 'done' | 'reconciled') {
    if (value == null || !await valid(value))
      stop('invalid-receipt')
    try {
      await saveReceipt(store, key, {
        token,
        value: pack(value)
      })
    }
    catch (error) {
      if (error instanceof PipelineError)
        throw error
      stop('receipt-unsaved')
    }
    event.status = status
    return snapshot(value)
  }

  async function check(candidate?: unknown): Promise<Verification<unknown>> {
    if (!reconcile)
      return { status: 'unknown' }
    try {
      return await reconcile(candidate)
    }
    catch {
      return { status: 'unknown' }
    }
  }

  let generation = 0
  if (!owner) {
    const raw = await store.read(`${key}/receipt`)
    if (raw) {
      const receipt = unseal<Receipt>(raw)
      if (receipt.token !== token || !await valid(receipt.value[0]))
        stop('invalid-receipt')
      event.status = 'reused'
      return receipt.value[0]
    }
    const verified = await check()
    if (verified.status === 'confirmed')
      return confirm(verified.receipt, 'reconciled')
    if (verified.status !== 'absent') {
      stop(verified.status === 'conflict'
        ? 'write-conflict'
        : 'write-unknown')
    }

    // Each explicit retry is conditional on its own generation, even across runs.
    let attempt = 1
    while (await store.read(`${key}/retry-${attempt}`) !== undefined)
      attempt++
    const ticket = hash([token, attempt])
    if (!retry.includes(ticket))
      stop('write-absent', ticket)
    if (!await store.create(`${key}/retry-${attempt}`, seal({ ticket })))
      stop('write-in-progress')
    generation = attempt
    if (await store.read(`${key}/receipt`) !== undefined)
      stop('receipt-conflict')
  }

  let candidate: unknown
  try {
    candidate = await execute()
  }
  catch {
    stop('write-unknown')
  }
  if (!reconcile)
    return confirm(candidate, 'done')
  const verified = await check(candidate)
  if (verified.status === 'confirmed')
    return confirm(verified.receipt, 'reconciled')
  if (verified.status === 'absent')
    stop('write-absent', hash([token, generation + 1]))
  stop(verified.status === 'conflict'
    ? 'write-conflict'
    : 'write-unknown')
}
