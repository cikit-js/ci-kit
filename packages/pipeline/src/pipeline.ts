import type { ExecutionContext, MaybePromise, PipelineOptions, RunOptions, RunResult, Stage, StageContext, Unit } from './types'
import { executor } from './execute'
import { checkStep, plan } from './plan'
import { startReport } from './report'
import { identifier, pack, PipelineError, snapshot } from './values'

export function definePipeline(options: PipelineOptions) {
  const definition = {
    ...options,
    stages: [...options.stages]
  }
  const preview = (profile = 'production') => plan(definition, profile)

  async function run(options: RunOptions): Promise<RunResult> {
    const profile = options.profile ?? 'production'
    const entries = plan(definition, profile, options.operations ?? options.store)
    const operationIds = new Set(definition.stages.flatMap((stage, index) =>
      entries[index]?.effect === 'write' && stage.operation
        ? [stage.operation.id]
        : []))
    const journal = await startReport(definition.name, profile, entries, options)
    const { report } = journal
    const perform = executor(options, journal)
    const outputs = new Map<Stage, unknown>()
    function get<T>(stage: Stage<T>) {
      if (!outputs.has(stage))
        throw new PipelineError('missing-output', stage.name)
      return snapshot(outputs.get(stage)) as T
    }

    async function executeStage(stage: Stage, index: number) {
      const entry = entries[index]!
      const { name, decision } = entry
      if (decision === 'skip') {
        journal.begin(name, 'none').status = 'skipped'
        return
      }

      const requires = stage.requires ?? []
      const implementation = decision === 'placeholder'
        ? stage.placeholder!
        : stage.run
      const unit = decision === 'placeholder'
        ? {
            input: stage.input,
            version: stage.version,
            cache: stage.cache,
            validate: stage.validate
          }
        : stage
      const value = await perform({
        path: name,
        unit,
        stepsOnly: stage.stepsOnly,
        dependencies: {
          decision,
          preview: entry.preview,
          artifacts: requires.map(dep => [
            dep.name,
            ...pack(get(dep))
          ])
        },
        async execute(ctx, enterSteps) {
          const names = new Set<string>()
          let closed = false
          let executingStep = false
          let queue = Promise.resolve()
          const stageContext: StageContext = {
            ...ctx,
            get(dep) {
              if (!requires.includes(dep))
                throw new PipelineError('undeclared-dependency', name)
              return get(dep)
            },
            step<T>(id: string, spec: Unit<NoInfer<T>>, callback: (ctx: ExecutionContext) => MaybePromise<T>) {
              const path = `${name}/${identifier(id)}`
              if (executingStep)
                throw new PipelineError('nested-step', path)
              if (closed || names.has(id))
                throw new PipelineError('duplicate-or-late-step', path)
              checkStep(stage, entry, spec, path)
              if (spec.operation) {
                if (operationIds.has(spec.operation.id))
                  throw new PipelineError('duplicate-operation', path)
                operationIds.add(spec.operation.id)
              }
              names.add(id)
              // Declarations may be dynamic. Preserve order even with Promise.all.
              const result = queue.then(async () => {
                await enterSteps()
                executingStep = true
                try {
                  return await perform({
                    path,
                    preview: entry.preview,
                    unit: { ...spec, version: spec.version ?? stage.version },
                    execute: callback
                  }) as T
                }
                finally {
                  executingStep = false
                }
              })
              queue = result.then(() => {})
              // The stage awaits the tail even if a caller ignores the promise.
              void queue.catch(() => {})
              return result
            }
          }
          try {
            return await implementation(stageContext)
          }
          finally {
            closed = true
            await queue
          }
        }
      })
      outputs.set(stage, value)
    }

    try {
      for (const [index, stage] of definition.stages.entries())
        await executeStage(stage, index)
      report.status = 'done'
      await journal.save()
      return { report, get }
    }
    catch (cause) {
      const error = cause instanceof PipelineError
        ? cause
        : new PipelineError('storage-failed')
      report.status = report.events.some(event => event.status === 'blocked')
        ? 'blocked'
        : 'failed'
      error.report = report
      await journal.save().catch(() => {})
      throw error
    }
  }

  return { preview, run }
}
