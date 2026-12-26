import type { Decision, Effect, PipelineOptions, PlanEntry, Stage, Store, Unit } from './types'
import { identifier, PipelineError } from './values'

export function defineStage<T>(stage: Stage<T>): Stage<T> {
  return Object.freeze({
    ...stage,
    requires: Object.freeze([
      ...(stage.requires ?? [])
    ])
  })
}

export function checkUnit(unit: Unit, path: string, stepsOnly = false) {
  const effect = unit.effect ?? 'none'
  if (unit.recover && (effect !== 'paid' || stepsOnly))
    throw new PipelineError('invalid-recovery', path)
  if (!['none', 'read', 'paid', 'write'].includes(effect))
    throw new PipelineError('invalid-effect', path)
  if (unit.retries !== undefined && (effect !== 'read' || !Number.isSafeInteger(unit.retries) || unit.retries < 0))
    throw new PipelineError('invalid-retries', path)
  if (effect === 'write' && !stepsOnly) {
    if (!unit.operation?.target?.trim() || !unit.operation.id)
      throw new PipelineError('missing-operation', path)
    identifier(unit.operation.id)
  }
  else if (unit.operation) {
    throw new PipelineError('unexpected-operation', path)
  }
}

export function checkStep(parent: Stage, entry: PlanEntry, unit: Unit, path: string) {
  checkUnit(unit, path)
  if (unit.recover && unit.input === undefined)
    throw new PipelineError('missing-recovery-input', path)
  const effect = unit.effect ?? 'none'
  if (effect === 'write' && unit.input === undefined)
    throw new PipelineError('missing-write-input', path)
  if (effect === 'none' || (effect === 'read' && entry.effect !== 'none'))
    return
  if (effect !== entry.effect || (effect === 'write' && !parent.stepsOnly))
    throw new PipelineError('undeclared-effect', path)
  if (effect === 'write' && entry.preview && unit.operation?.target !== parent.previewTarget)
    throw new PipelineError('unsafe-preview', path)
}

export function plan(def: PipelineOptions, profile: string, store?: Store): PlanEntry[] {
  identifier(def.name)
  identifier(profile)
  const profiles = def.profiles ?? { production: {} }
  if (!Object.hasOwn(profiles, profile))
    throw new PipelineError('unknown-profile')
  const names = new Set<string>()
  const writes = new Set<string>()
  for (const stage of def.stages) {
    if (names.has(identifier(stage.name)))
      throw new PipelineError('duplicate-stage', stage.name)
    names.add(stage.name)
  }
  for (const choices of Object.values(profiles)) {
    for (const [name, choice] of Object.entries(choices)) {
      if (!names.has(name) || !['run', 'skip', 'placeholder'].includes(choice))
        throw new PipelineError('invalid-decision', name)
    }
  }
  const earlier = new Map<Stage, PlanEntry>()
  for (const stage of def.stages) {
    const { name, requires = [] } = stage
    const decisions = profiles[profile]!
    const decision: Decision = Object.hasOwn(decisions, name)
      ? decisions[name]!
      : 'run'
    if (typeof stage.run !== 'function' || (decision === 'placeholder' && typeof stage.placeholder !== 'function'))
      throw new PipelineError('missing-implementation', name)
    if (new Set(requires).size !== requires.length || requires.some(dep => !earlier.has(dep)))
      throw new PipelineError('invalid-dependency', name)
    const dependencies = requires.map(dep => earlier.get(dep)!)
    if (decision !== 'skip' && dependencies.some(dep => dep.decision === 'skip'))
      throw new PipelineError('skipped-dependency', name)
    const effect: Effect = decision === 'run'
      ? stage.effect ?? 'none'
      : 'none'
    const preview = Boolean(stage.simulated || decision === 'placeholder' || dependencies.some(dep => dep.preview))
    if (decision === 'run')
      checkUnit(stage, name, stage.stepsOnly)
    const entry: PlanEntry = {
      name,
      decision,
      effect,
      preview,
      requires: requires.map(dep => dep.name)
    }
    if (effect === 'write') {
      if (store && (!store.durable || typeof store.create !== 'function' || typeof store.read !== 'function'))
        throw new PipelineError('durable-store-required', name)
      if (stage.operation) {
        if (writes.has(stage.operation.id))
          throw new PipelineError('duplicate-operation', name)
        writes.add(stage.operation.id)
      }
      const target = stage.operation?.target ?? stage.previewTarget
      if (preview && (!stage.previewTarget || target !== stage.previewTarget))
        throw new PipelineError('unsafe-preview', name)
      if (!preview && stage.previewTarget)
        throw new PipelineError('preview-target-only', name)
      if (target)
        entry.target = target
    }
    earlier.set(stage, entry)
  }
  return [
    ...earlier.values()
  ]
}
