import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { CallId } from '@deepseek-ai/dsh-llm'
import type { JsonValue } from '@deepseek-ai/dsh-session'
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'x-trend-archive-inspector'
export const inject = ['tools']

const DEFAULT_ARCHIVE_ROOT = '/Users/ln-mini/Documents/Medley projects/content-os/exports/x-twitter'
const DEFAULT_DATE = '2026-08-20'
const DEFAULT_OUTPUT_DIR = join(DEFAULT_ARCHIVE_ROOT, 'harness-spikes/x-trend-archive-inspector')

export interface Config {
  autoRun?: boolean
  defaultArchiveRoot?: string
  defaultDate?: string
  defaultOutputDir?: string
  defaultWriteFiles?: boolean
}

interface ToolArgs {
  archiveRoot?: string
  date?: string
  outputDir?: string
  writeFiles?: boolean
}

interface SourceStatus extends Record<string, JsonValue> {
  path: string
  exists: boolean
  bytes: number
}

interface RecommendedAction extends Record<string, JsonValue> {
  action: string
  target: string
  score: number | null
  confidence: string | null
  link: string | null
  source: string
}

interface ArchiveInspection extends Record<string, JsonValue> {
  archiveRoot: string
  date: string
  sourceStatuses: SourceStatus[]
  runFiles: string[]
  runCount: number
  chromeGatePassCount: number
  recommendedActions: RecommendedAction[]
  recommendedActionCount: number
  uniqueStatusUrlCount: number
  uniqueStatusUrls: string[]
  watchOnlyMentionCount: number
  gapBulletCount: number
  quoteDraftFilePresent: boolean
  actionQueueOpenCount: number
  actionQueueDoneMatches: number
  noXActionsExecuted: boolean
  riskFlags: string[]
  outputFiles: string[]
}

function statusUrlMatches(text: string): string[] {
  return [...text.matchAll(/https:\/\/x\.com\/[A-Za-z0-9_]+\/status\/\d+/g)].map(match => match[0])
}

function section(text: string, heading: string): string {
  const start = text.indexOf(`## ${heading}`)
  if (start < 0) return ''
  const rest = text.slice(start)
  const next = rest.slice(1).search(/\n## /)
  return next < 0 ? rest : rest.slice(0, next + 1)
}

function countBullets(text: string): number {
  return text.split(/\r?\n/).filter(line => /^\s*-\s+/.test(line)).length
}

function countCheckboxes(text: string, checked: boolean): number {
  const marker = checked ? 'x' : ' '
  const pattern = new RegExp(`^- \\[${marker === ' ' ? ' ' : 'x'}\\]`, 'gm')
  return [...text.matchAll(pattern)].length
}

async function maybeRead(path: string): Promise<{ status: SourceStatus; text: string }> {
  try {
    const text = await readFile(path, 'utf8')
    return {
      status: { path, exists: true, bytes: Buffer.byteLength(text, 'utf8') },
      text,
    }
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? String((error as NodeJS.ErrnoException).code) : ''
    if (code !== 'ENOENT') throw error
    return {
      status: { path, exists: false, bytes: 0 },
      text: '',
    }
  }
}

async function listRunFiles(root: string, date: string): Promise<string[]> {
  const runDir = join(root, 'runs', date)
  try {
    const entries = await readdir(runDir)
    return entries
      .filter(entry => entry.endsWith('.md'))
      .sort()
      .map(entry => join(runDir, entry))
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? String((error as NodeJS.ErrnoException).code) : ''
    if (code === 'ENOENT') return []
    throw error
  }
}

function parseRecommendedActions(source: string, text: string): RecommendedAction[] {
  const actionsSection = section(text, 'Recommended Actions')
  const lines = actionsSection.split(/\r?\n/)
  const actions: RecommendedAction[] = []

  for (let index = 0; index < lines.length; index++) {
    const actionMatch = lines[index]?.match(/^\d+\.\s+\*\*Action:\*\*\s+(.+)$/)
    if (actionMatch === null) continue
    const block = lines.slice(index, index + 9).join('\n')
    actions.push({
      action: actionMatch[1]?.trim() ?? 'unknown',
      target: block.match(/\*\*Target:\*\*\s+(.+)/)?.[1]?.trim() ?? 'unknown',
      score: Number(block.match(/\*\*Score:\*\*\s+(\d+)/)?.[1] ?? NaN) || null,
      confidence: block.match(/\*\*Confidence:\*\*\s+(.+)/)?.[1]?.trim() ?? null,
      link: block.match(/\*\*Link:\*\*\s+(https:\/\/x\.com\/[A-Za-z0-9_]+\/status\/\d+)/)?.[1] ?? null,
      source,
    })
  }

  return actions
}

function queueDoneMatches(queueText: string, urls: string[]): number {
  const done = section(queueText, 'Done')
  return urls.filter(url => done.includes(url)).length
}

function renderMarkdown(value: ArchiveInspection): string {
  const lines = [
    `# X Trend Archive Inspection - ${value.date}`,
    '',
    `- Run files: ${value.runCount}`,
    `- Chrome gate PASS count: ${value.chromeGatePassCount}`,
    `- Recommended actions: ${value.recommendedActionCount}`,
    `- Unique direct status URLs: ${value.uniqueStatusUrlCount}`,
    `- Watch-only mentions: ${value.watchOnlyMentionCount}`,
    `- Gap bullets: ${value.gapBulletCount}`,
    `- Queue open items: ${value.actionQueueOpenCount}`,
    `- Queue done matches for inspected URLs: ${value.actionQueueDoneMatches}`,
    `- No X actions executed: ${value.noXActionsExecuted ? 'yes' : 'no'}`,
    '',
    '## Recommended Actions',
    '',
  ]

  for (const action of value.recommendedActions) {
    lines.push(`- ${action.action} | ${action.confidence ?? 'unknown'} | ${action.score ?? 'n/a'} | ${action.target} | ${action.link ?? 'no-link'}`)
  }

  lines.push('', '## Risk Flags', '')
  for (const flag of value.riskFlags) lines.push(`- ${flag}`)
  if (value.riskFlags.length === 0) lines.push('- none')

  return `${lines.join('\n')}\n`
}

async function writeInspectionFiles(value: ArchiveInspection, outputDir: string): Promise<string[]> {
  const absoluteOutputDir = resolve(outputDir)
  await mkdir(absoluteOutputDir, { recursive: true })
  const jsonPath = join(absoluteOutputDir, `${value.date}-x-trend-inspection.json`)
  const mdPath = join(absoluteOutputDir, `${value.date}-x-trend-inspection.md`)
  const exportValue = { ...value, outputFiles: [jsonPath, mdPath] }
  await writeFile(jsonPath, `${JSON.stringify(exportValue, null, 2)}\n`, 'utf8')
  await writeFile(mdPath, renderMarkdown(exportValue), 'utf8')
  return [jsonPath, mdPath]
}

async function inspectArchive(args: Required<Pick<ToolArgs, 'archiveRoot' | 'date' | 'outputDir' | 'writeFiles'>>): Promise<ArchiveInspection> {
  const root = resolve(args.archiveRoot)
  const daily = await maybeRead(join(root, 'daily-rollups', `${args.date}.md`))
  const note = await maybeRead(join(root, 'notes', `${args.date}.md`))
  const quoteDraft = await maybeRead(join(root, 'quote-drafts', `${args.date}.md`))
  const queue = await maybeRead(join(root, 'action-queue.md'))
  const runFiles = await listRunFiles(root, args.date)
  const runReads = await Promise.all(runFiles.map(maybeRead))
  const allRunText = runReads.map(read => read.text).join('\n')
  const allArchiveText = [daily.text, note.text, allRunText].join('\n')
  const uniqueStatusUrls = [...new Set(statusUrlMatches(allArchiveText))].sort()
  const recommendedActions = runReads.flatMap(read => parseRecommendedActions(basename(read.status.path), read.text))
  const riskFlags: string[] = []

  if (!daily.status.exists) riskFlags.push('missing daily rollup')
  if (!note.status.exists) riskFlags.push('missing daily note')
  if (runFiles.length === 0) riskFlags.push('missing run files')
  if (!/No X actions were executed\./.test(allRunText)) riskFlags.push('missing no-actions-executed marker')
  if (/truncated|unverified|not opened|watch-only/i.test(allArchiveText)) riskFlags.push('contains evidence-limit markers')
  if (countCheckboxes(section(queue.text, 'Open'), false) > 0) riskFlags.push('open action queue items present')

  const inspection: ArchiveInspection = {
    archiveRoot: root,
    date: args.date,
    sourceStatuses: [daily.status, note.status, quoteDraft.status, queue.status, ...runReads.map(read => read.status)],
    runFiles,
    runCount: runFiles.length,
    chromeGatePassCount: [...allRunText.matchAll(/Chrome gate:\*\*\s+PASS/g)].length,
    recommendedActions,
    recommendedActionCount: recommendedActions.length,
    uniqueStatusUrlCount: uniqueStatusUrls.length,
    uniqueStatusUrls,
    watchOnlyMentionCount: [...allArchiveText.matchAll(/watch-only/gi)].length,
    gapBulletCount: countBullets(section(daily.text, 'Gaps')) + runReads.reduce((sum, read) => sum + countBullets(section(read.text, 'Gaps')), 0),
    quoteDraftFilePresent: quoteDraft.status.exists,
    actionQueueOpenCount: countCheckboxes(section(queue.text, 'Open'), false),
    actionQueueDoneMatches: queueDoneMatches(queue.text, uniqueStatusUrls),
    noXActionsExecuted: runFiles.length > 0 && runReads.every(read => /No X actions were executed\./.test(read.text)),
    riskFlags,
    outputFiles: [],
  }

  if (args.writeFiles) {
    inspection.outputFiles = await writeInspectionFiles(inspection, args.outputDir)
  }

  return inspection
}

function renderSummary(value: ArchiveInspection): string {
  return [
    `X Trend archive ${value.date}: runs=${value.runCount}`,
    `actions=${value.recommendedActionCount}`,
    `urls=${value.uniqueStatusUrlCount}`,
    `queueOpen=${value.actionQueueOpenCount}`,
    `doneMatches=${value.actionQueueDoneMatches}`,
    `risks=${value.riskFlags.length}`,
    value.outputFiles.length === 0 ? 'files=not-written' : `files=${value.outputFiles.length}`,
  ].join(' ')
}

export function apply(ctx: Context, config: Config = {}) {
  const defaultArchiveRoot = config.defaultArchiveRoot ?? process.env.X_TREND_ARCHIVE_ROOT ?? DEFAULT_ARCHIVE_ROOT
  const defaultDate = config.defaultDate ?? process.env.X_TREND_ARCHIVE_DATE ?? DEFAULT_DATE
  const defaultOutputDir = config.defaultOutputDir ?? process.env.X_TREND_OUTPUT_DIR ?? DEFAULT_OUTPUT_DIR
  const defaultWriteFiles = config.defaultWriteFiles ?? process.env.X_TREND_WRITE_FILES === '1'

  ctx.tools.register(defineTool({
    name: 'x_trend_archive_inspect',
    description: 'Inspect local X Trend archive files for one date without browsing X, posting, or mutating queues.',
    parameters: {
      archiveRoot: {
        type: 'string',
        description: 'Absolute path to content-os/exports/x-twitter.',
      },
      date: {
        type: 'string',
        description: 'Archive date in YYYY-MM-DD format.',
      },
      outputDir: {
        type: 'string',
        description: 'Directory for JSON and Markdown inspection artifacts.',
      },
      writeFiles: {
        type: 'boolean',
        description: 'Write JSON and Markdown inspection artifacts.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          archiveRoot: { type: 'string', required: true },
          date: { type: 'string', required: true },
          sourceStatuses: { type: 'array', required: true },
          runFiles: { type: 'array', required: true },
          runCount: { type: 'integer', required: true },
          chromeGatePassCount: { type: 'integer', required: true },
          recommendedActions: { type: 'array', required: true },
          recommendedActionCount: { type: 'integer', required: true },
          uniqueStatusUrlCount: { type: 'integer', required: true },
          uniqueStatusUrls: { type: 'array', required: true },
          watchOnlyMentionCount: { type: 'integer', required: true },
          gapBulletCount: { type: 'integer', required: true },
          quoteDraftFilePresent: { type: 'boolean', required: true },
          actionQueueOpenCount: { type: 'integer', required: true },
          actionQueueDoneMatches: { type: 'integer', required: true },
          noXActionsExecuted: { type: 'boolean', required: true },
          riskFlags: { type: 'array', required: true },
          outputFiles: { type: 'array', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: renderSummary(value as ArchiveInspection) }],
    },
    async execute(args: ToolArgs) {
      return await inspectArchive({
        archiveRoot: args.archiveRoot ?? defaultArchiveRoot,
        date: args.date ?? defaultDate,
        outputDir: args.outputDir ?? defaultOutputDir,
        writeFiles: args.writeFiles ?? defaultWriteFiles,
      })
    },
  }))

  if (config.autoRun === false) return

  void (async () => {
    const result = await ctx.tools.execute({
      callId: CallId('x-trend-archive-spike-1'),
      name: 'x_trend_archive_inspect',
      arguments: {
        archiveRoot: defaultArchiveRoot,
        date: defaultDate,
        outputDir: defaultOutputDir,
        writeFiles: defaultWriteFiles,
      },
      signal: new AbortController().signal,
    })
    const text = result.content
      .map(block => block.type === 'text' ? block.text : '')
      .join('')
    console.log('tool replied:', text)
    console.log('canonical value:', JSON.stringify(result.isError ? result.error : result.value, null, 2))
  })()
}
