# ci-kit

Run AI tasks in CI with typed outputs, shared budgets, resumable steps and verified writes.
Projects supply their prompts, evaluation rules and delivery logic.

Requires Node.js 22 or later. Use the meta package (`@ci-kit/core`), or install only the part you need.

```bash
npx @ci-kit/core changelog --from v1.0.4 --to v1.0.5 --out notes.md
npx @ci-kit/ai text --prompt-file prompts/review.md --out review.txt
npx @ci-kit/ai text --prompt-file prompts/check.md --schema-file prompts/check.schema.json --max-tokens 16000 --retries 0 --out checks.json
npx @ci-kit/ai image --prompt "flat illustration, no text" --size 2560x1440 --out image.png
npx @ci-kit/changelog --from v1.0.4 --out notes.md
npx @ci-kit/roundtable init .ci-kit/roundtable
npx @ci-kit/roundtable check --config .ci-kit/roundtable
npx @ci-kit/roundtable run --config .ci-kit/roundtable --topic "检查本次接口变更对旧调用的影响" --context-file notes.md --out roundtable-out
```

## Packages

| Package | What it does |
| --- | --- |
| `@ci-kit/core` | Meta package for the existing clients and the `ci-kit` CLI |
| [`@ci-kit/pipeline`](packages/pipeline/README.md) | Standalone TypeScript API for ordered stages, resumable steps and verified writes |
| [`@ci-kit/agent`](packages/agent/README.md) | Optional Codex CLI research adapter with isolated credentials, request caps and output validation |
| `@ci-kit/ai` | Text and image generation, multi-provider presets, `ci-kit-ai` CLI |
| `@ci-kit/changelog` | Git history to grouped release notes, `ci-kit-changelog` CLI |
| `@ci-kit/github` | GitHub releases and release assets |
| `@ci-kit/gitlab` | Releases, generic packages, pipeline schedules, pagination |
| `@ci-kit/env` | Read `.env`, export without breaking JSON values, redact |
| [`@ci-kit/release`](ai-docs/design-docs/2026-12-26-lessons-from-practice/04-verified-releases.md) | Version helpers and verified Release updates for GitHub and GitLab |
| `@ci-kit/http` | fetch with timeout, retry and typed errors |
| [`@ci-kit/review`](packages/review/README.md) | Incremental checks, bounded revision loops and optional AI and Pipeline adapters |
| [`@ci-kit/roundtable`](packages/roundtable/README.md) | Resumable conversations, proposals and reviews with shared AI budgets and typed results |

## AI providers

Text and image are separate registries, because vendors and models rarely match:

```
src/providers/
├── index.ts          # resolveTextProvider / resolveImageProvider
├── types.ts
├── text/
│   ├── dashscope.ts  # DashScope compatible mode, ZHIPU/GLM-5.3-Flash
│   ├── minimax.ts    # MiniMax and MiniMax China
│   └── openai.ts     # any OpenAI compatible endpoint + factory
└── image/
    ├── seedream.ts   # Volcengine Ark Seedream
    └── dashscope.ts  # DashScope image, 1280*720 style sizes
```

| Variable | Default | Meaning |
| --- | --- | --- |
| `AI_TEXT_PROVIDER` | `dashscope` | registry key in `text/` |
| `AI_IMAGE_PROVIDER` | `seedream` | registry key in `image/` |
| `AI_API_KEY` | — | key used by text providers |
| `AI_IMAGE_API_KEY` | — | key used by image providers |
| `AI_TEXT_MODEL` | provider default | overrides the model without editing the package |
| `AI_IMAGE_MODEL` | provider default | overrides the image model |
| `AI_IMAGE_SIZE` | provider default | default image size when a call omits `size` |

Text generation uses Vercel AI SDK with a direct connection to the selected Chat Completions endpoint.
`minimax` keeps its existing endpoint and `MiniMax-M3.1-Flash` default.
`minimax-cn` selects `https://api.minimax.cn/v1` and defaults to `MiniMax-M4`.
Pass `provider` to `text()` to use an instance-local preset without changing the registry.

Adding a provider is one file plus one line in the matching `index.ts`; the CLI and the
calling project do not change. Public sizes are always `WxH`, and each provider declares
its own `sizeSeparator` when the vendor wants something else.

### Library usage

```ts
import { image, text } from '@ci-kit/ai'

const reply = await text({
  prompt: 'Summarise this diff',
  system: 'You are a release manager.',
  maxTokens: 1024,
  retries: 0 // paid call: never resend after an unknown outcome
})

const picture = await image({ prompt: 'flat illustration, no text', size: '2560x1440' })
```

`text()` forwards `maxTokens` and `temperature` when set,
reports `usage` and `finishReason`, and fails when the provider ends with a reason other
than `stop` for plain text. Pass `schema` to collect the final reply through the
`submit_reply` tool. The validated arguments are available as `structured`.

For a typed result, import `typedText` from the Zod 4 entry point. The regular
`text()` API continues to accept the existing JSON Schema subset.

```ts
import { createRequestBudget } from '@ci-kit/ai'
import { typedText } from '@ci-kit/ai/zod'
import { z } from 'zod/v4'

const budget = createRequestBudget(2)
const result = await typedText({
  prompt: 'Extract the port from http://127.0.0.1:4517',
  schema: z.strictObject({
    port: z.number().int().positive()
  }),
  budget,
  repair: true
})
console.log(result.structured.port)
```

- `text()` retains two transport retries by default. Set `retries: 0` for paid calls. `typedText()` defaults to zero retries. Its optional `repair` allows one correction after a rejected answer and cannot be combined with executable tools.
- Share a budget across calls to cap actual requests including retries and corrections. Results and model errors expose `metrics` with request, step and tool counts, duration and usage completeness. `usage` only includes known input and output tokens.
- Ordinary tools run sequentially. `maxToolCalls` limits executions, `maxSteps` limits model turns and `maxToolResultChars` clips a tool result in model context. A terminal call must stand alone and ends the loop immediately.
- Native `schemaMode: 'native'` requires a model explicitly listed in the preset's `structuredOutputModels`. MiniMax-M4 uses tool arguments by default. Check source references separately before publishing.

`image()` requires exactly one image in the response, surfaces item level errors by code
only, and rejects payloads that are neither PNG nor JPEG.

### Errors

Failures are `AiError` with a stable `kind` (`auth`, `quota`, `request`, `network`,
`server`, `output`, `config`, `budget`), plus `provider`, `model`, `status` and `retryable`.
Branch on `kind`, never on the message. Messages never contain the key, the request
body or the provider payload; `error.describe()` gives one log-safe line.

### Retries and paid calls

The HTTP client retries GET, HEAD and OPTIONS up to twice by default. Writes and image generation default to a single attempt. Pass `retries: 0` to disable retries explicitly. A lost write response can raise `WriteUnknownError`. Check the destination before retrying. Legacy `text()` retains SDK retries, so set `retries: 0` for paid calls.

Use [verified releases](ai-docs/design-docs/2026-12-26-lessons-from-practice/04-verified-releases.md) to check tag ownership, replace one marked section and read back changes.

## Design rules

- Pipeline and Agent have no runtime dependencies. The platform clients share HTTP and Release helpers.
- Secrets come from the environment only, never from CLI flags.
- Every network call has a timeout. Only one layer handles retries for each request.
- Prompts are business assets: they live in each project, not in this package.

## Development

```bash
pnpm install
pnpm exec simple-git-hooks
pnpm check:lines
pnpm build
pnpm typecheck
pnpm test
pnpm lint
```

Keep handwritten source files and tests within 300 lines, including comments and blank lines.
`pnpm check:lines` scans tracked and unignored new files, excluding generated files and build output.
The pre-commit hook runs the same check on staged content after formatting. Both release workflows check the entire checkout.

## Release

Versioning is `bumpp -r`: it bumps every package, commits, tags, and pushes.

```bash
pnpm release        # choose patch/minor/major, all packages move together
```

Pushing the tag triggers `.github/workflows/release.yaml`, which installs, typechecks,
tests, builds, then runs:

```bash
pnpm -r publish --access public --no-git-checks
```

**Publishing must go through pnpm, not npm.** npm does not understand the workspace
protocol: it writes `"@ci-kit/ai": "workspace:*"` straight into the tarball, and
installing the published package then fails to resolve any internal dependency.
`pnpm publish` rewrites `workspace:*` to the real version at pack time:

```bash
pnpm pack                       # then look at package/package.json inside the tarball
# "@ci-kit/ai": "0.1.1"  ← real version, not workspace:*
```

Authentication uses npm Trusted Publisher (OIDC), so no `NPM_TOKEN` exists anywhere:
`permissions: id-token: write` in the job is the only requirement, and pnpm exchanges
it for a short-lived credential. Node ships its own npm; the publish path does not
depend on the npm version.

One-time setup on npmjs.com: for each package add this repository and workflow as a
trusted publisher (user `imba97`, repository `ci-kit`, workflow filename `release.yaml`).
