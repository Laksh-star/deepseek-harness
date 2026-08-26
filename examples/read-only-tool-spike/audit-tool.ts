import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { CallId } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'read-only-audit-tool'
export const inject = ['tools']

interface PackageJson {
  name?: string
  version?: string
  packageManager?: string
  workspaces?: string[]
}

interface CheckoutSummary {
  packageName: string
  packageVersion: string
  packageManager: string
  head: string
  workspaceCount: number
  cwd: string
}

async function readText(path: string): Promise<string> {
  return await readFile(path, 'utf8')
}

async function readGitHead(root: string): Promise<string> {
  const head = (await readText(resolve(root, '.git/HEAD'))).trim()
  if (!head.startsWith('ref: ')) return head
  const ref = head.slice('ref: '.length)
  return (await readText(resolve(root, '.git', ref))).trim()
}

async function summarizeCheckout(cwd: string): Promise<CheckoutSummary> {
  const root = resolve(cwd, '../..')
  const rawPackage = JSON.parse(await readText(resolve(root, 'package.json'))) as PackageJson
  const workspaces = rawPackage.workspaces ?? []
  return {
    packageName: rawPackage.name ?? '(unnamed)',
    packageVersion: rawPackage.version ?? '(unknown)',
    packageManager: rawPackage.packageManager ?? '(unknown)',
    head: await readGitHead(root),
    workspaceCount: workspaces.length,
    cwd,
  }
}

function renderSummary(value: CheckoutSummary): string {
  return [
    `Harness checkout @ ${value.head.slice(0, 12)}`,
    `package=${value.packageName}`,
    `version=${value.packageVersion}`,
    `packageManager=${value.packageManager}`,
    `workspaces=${value.workspaceCount}`,
  ].join(' ')
}

export function apply(ctx: Context) {
  ctx.tools.register(defineTool({
    name: 'read_harness_checkout',
    description: 'Read local DeepSeek Harness checkout metadata without mutating files.',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          packageName: { type: 'string', required: true },
          packageVersion: { type: 'string', required: true },
          packageManager: { type: 'string', required: true },
          head: { type: 'string', required: true },
          workspaceCount: { type: 'integer', required: true },
          cwd: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: renderSummary(value) }],
    },
    async execute(_args) {
      return await summarizeCheckout(process.cwd())
    },
  }))

  void (async () => {
    const result = await ctx.tools.execute({
      callId: CallId('read-only-spike-1'),
      name: 'read_harness_checkout',
      arguments: {},
      signal: new AbortController().signal,
    })
    const text = result.content
      .map(block => block.type === 'text' ? block.text : '')
      .join('')
    console.log('tool replied:', text)
    console.log('canonical value:', JSON.stringify(result.isError ? result.error : result.value))
  })()
}
