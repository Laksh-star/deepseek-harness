import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import { CallId } from '@deepseek-ai/dsh-llm'
import type { JsonValue } from '@deepseek-ai/dsh-session'
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'cocoindex-competitive-intelligence'
export const inject = ['tools']

const execFileAsync = promisify(execFile)
const DEFAULT_REPO = '/Users/ln-mini/Documents/Medley projects/competitive-intelligence'
const DEFAULT_QUERY = 'enterprise'

export interface Config {
  autoRun?: boolean
  defaultRepo?: string
  defaultQuery?: string
  defaultDashboard?: boolean
}

interface SampleArgs {
  repo?: string
  query?: string
  slug?: string
  dashboard?: boolean
  runAgentDemo?: boolean
}

interface LiveGuardArgs {
  repo?: string
  competitors?: string
  eventQuery?: string
  maxResults?: number
  searchDaysBack?: number
}

interface LiveUpdateArgs extends LiveGuardArgs {
  slug?: string
  confirmLive?: boolean
  force?: boolean
  watch?: boolean
}

interface SampleRunResult extends Record<string, JsonValue> {
  repo: string
  slug: string
  query: string
  dashboard: boolean
  runAgentDemo: boolean
  ok: boolean
  articleCount: number | null
  eventCount: number | null
  topCompetitor: string | null
  artifacts: Record<string, string>
  stdout: string
  stderr: string
  agentStdout: string | null
  agentStderr: string | null
  warnings: string[]
}

interface LiveGuardResult extends Record<string, JsonValue> {
  repo: string
  ok: boolean
  mode: string
  message: string
  effectiveConfig: Record<string, string | null>
  missingEnv: string[]
  stdout: string
  stderr: string
}

interface LiveUpdateResult extends Record<string, JsonValue> {
  repo: string
  ok: boolean
  mode: string
  slug: string
  returncode: number | null
  effectiveConfig: Record<string, string | null>
  ingestionStdout: string
  ingestionStderr: string
  matchedEvents: number
  trending: JsonValue
  briefPath: string | null
  dashboardPath: string | null
  warnings: string[]
}

function timestampSlug(prefix: string): string {
  return `${prefix}-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}`
}

function pythonBin(repo: string): string {
  const venvPython = join(repo, '.venv/bin/python')
  return existsSync(venvPython) ? venvPython : 'python3'
}

function parseLineValue(stdout: string, label: string): string | null {
  const pattern = new RegExp(`^${label}:\\s*(.+)$`, 'm')
  return stdout.match(pattern)?.[1]?.trim() ?? null
}

function parseNumberLine(stdout: string, label: string): number | null {
  const value = parseLineValue(stdout, label)
  return value === null ? null : Number(value)
}

function parseArtifacts(stdout: string): Record<string, string> {
  const labels = ['Brief', 'Events Json', 'Events Csv', 'Dashboard', 'Transcript']
  const artifacts: Record<string, string> = {}
  for (const label of labels) {
    const value = parseLineValue(stdout, label)
    if (value !== null) artifacts[label.replace(/\s+/g, '').toLowerCase()] = value
  }
  return artifacts
}

async function runSample(args: Required<SampleArgs>): Promise<SampleRunResult> {
  const repo = resolve(args.repo)
  const py = pythonBin(repo)
  await mkdir(join(repo, 'reports'), { recursive: true })

  const sampleCommand = [
    'competitive_intel.py',
    'sample',
    '--slug',
    args.slug,
  ]
  if (args.dashboard) sampleCommand.push('--dashboard')

  const sample = await execFileAsync(py, sampleCommand, {
    cwd: repo,
    maxBuffer: 1024 * 1024 * 4,
  })

  let agentStdout: string | null = null
  let agentStderr: string | null = null
  const artifacts = parseArtifacts(sample.stdout)
  let topCompetitor: string | null = null

  if (args.runAgentDemo) {
    const agent = await execFileAsync(py, ['agent_demo.py', '--slug', `${args.slug}-agent`], {
      cwd: repo,
      maxBuffer: 1024 * 1024 * 4,
    })
    agentStdout = agent.stdout
    agentStderr = agent.stderr
    Object.assign(artifacts, parseArtifacts(agent.stdout))
    topCompetitor = parseLineValue(agent.stdout, 'Top competitor')
  }

  const warnings: string[] = []
  if (parseNumberLine(sample.stdout, 'Events found') === 0) warnings.push('sample mode returned zero events')

  return {
    repo,
    slug: args.slug,
    query: args.query,
    dashboard: args.dashboard,
    runAgentDemo: args.runAgentDemo,
    ok: true,
    articleCount: parseNumberLine(sample.stdout, 'Articles analyzed'),
    eventCount: parseNumberLine(sample.stdout, 'Events found'),
    topCompetitor,
    artifacts,
    stdout: sample.stdout.trim(),
    stderr: sample.stderr.trim(),
    agentStdout: agentStdout?.trim() ?? null,
    agentStderr: agentStderr?.trim() ?? null,
    warnings,
  }
}

async function liveGuard(args: Required<LiveGuardArgs>): Promise<LiveGuardResult> {
  const repo = resolve(args.repo)
  const py = pythonBin(repo)
  const payload = {
    competitors: args.competitors,
    event_query: args.eventQuery,
    max_results: args.maxResults,
    search_days_back: args.searchDaysBack,
  }
  const script = [
    'import json, sys',
    'import mcp_server',
    'payload = json.loads(sys.argv[1])',
    'result = mcp_server.run_cocoindex_update(',
    '    live=False,',
    '    competitors=payload.get("competitors"),',
    '    event_query=payload.get("event_query"),',
    '    max_results=payload.get("max_results"),',
    '    search_days_back=payload.get("search_days_back"),',
    ')',
    'print(json.dumps(result))',
  ].join('\n')
  const completed = await execFileAsync(py, ['-c', script, JSON.stringify(payload)], {
    cwd: repo,
    maxBuffer: 1024 * 1024 * 2,
  })
  const parsed = JSON.parse(completed.stdout) as {
    ok?: boolean
    mode?: string
    message?: string
    effective_config?: Record<string, string | null>
    missing_env?: string[]
  }
  return {
    repo,
    ok: parsed.ok ?? false,
    mode: parsed.mode ?? 'cocoindex',
    message: parsed.message ?? 'no message',
    effectiveConfig: parsed.effective_config ?? {},
    missingEnv: parsed.missing_env ?? [],
    stdout: completed.stdout.trim(),
    stderr: completed.stderr.trim(),
  }
}

async function liveUpdate(args: Required<LiveUpdateArgs>): Promise<LiveUpdateResult> {
  if (!args.confirmLive) {
    return {
      repo: resolve(args.repo),
      ok: false,
      mode: 'cocoindex',
      slug: args.slug,
      returncode: null,
      effectiveConfig: {},
      ingestionStdout: '',
      ingestionStderr: '',
      matchedEvents: 0,
      trending: [],
      briefPath: null,
      dashboardPath: null,
      warnings: ['confirmLive must be true because this can call Tavily/LLM providers and write Postgres'],
    }
  }

  if (args.maxResults > 2) {
    return {
      repo: resolve(args.repo),
      ok: false,
      mode: 'cocoindex',
      slug: args.slug,
      returncode: null,
      effectiveConfig: {},
      ingestionStdout: '',
      ingestionStderr: '',
      matchedEvents: 0,
      trending: [],
      briefPath: null,
      dashboardPath: null,
      warnings: ['maxResults is capped at 2 for this guarded Harness exploration tool'],
    }
  }

  const repo = resolve(args.repo)
  const py = pythonBin(repo)
  const payload = {
    competitors: args.competitors,
    event_query: args.eventQuery,
    max_results: args.maxResults,
    search_days_back: args.searchDaysBack,
    force: args.force,
    watch: args.watch,
    slug: args.slug,
  }
  const script = [
    'import json, sys',
    'import mcp_server',
    'payload = json.loads(sys.argv[1])',
    'ingestion = mcp_server.run_cocoindex_update(',
    '    live=True,',
    '    competitors=payload.get("competitors"),',
    '    event_query=payload.get("event_query"),',
    '    max_results=payload.get("max_results"),',
    '    search_days_back=payload.get("search_days_back"),',
    '    force=payload.get("force", True),',
    '    watch=payload.get("watch", False),',
    ')',
    'events = mcp_server.search_events(mode="cocoindex", limit=10)',
    'trending = mcp_server.get_trending_competitors(mode="cocoindex", days=payload.get("search_days_back") or 7, limit=10)',
    'brief = mcp_server.create_brief(mode="cocoindex", slug=payload["slug"], limit=10)',
    'dashboard = mcp_server.create_dashboard(mode="cocoindex", slug=payload["slug"], limit=10)',
    'print(json.dumps({',
    '    "ingestion": ingestion,',
    '    "events": events,',
    '    "trending": trending,',
    '    "brief": brief,',
    '    "dashboard": dashboard,',
    '}))',
  ].join('\n')

  const completed = await execFileAsync(py, ['-c', script, JSON.stringify(payload)], {
    cwd: repo,
    maxBuffer: 1024 * 1024 * 8,
  })
  const parsed = JSON.parse(completed.stdout) as {
    ingestion?: {
      ok?: boolean
      mode?: string
      returncode?: number
      effective_config?: Record<string, string | null>
      stdout?: string
      stderr?: string
    }
    events?: { matched_events?: number }
    trending?: JsonValue
    brief?: { path?: string }
    dashboard?: { path?: string }
  }
  const ingestion = parsed.ingestion ?? {}
  const warnings: string[] = []
  if ((parsed.events?.matched_events ?? 0) === 0) warnings.push('live ingestion completed but query returned zero events')

  return {
    repo,
    ok: ingestion.ok ?? false,
    mode: ingestion.mode ?? 'cocoindex',
    slug: args.slug,
    returncode: ingestion.returncode ?? null,
    effectiveConfig: ingestion.effective_config ?? {},
    ingestionStdout: (ingestion.stdout ?? '').trim(),
    ingestionStderr: (ingestion.stderr ?? '').trim(),
    matchedEvents: parsed.events?.matched_events ?? 0,
    trending: parsed.trending ?? [],
    briefPath: parsed.brief?.path ?? null,
    dashboardPath: parsed.dashboard?.path ?? null,
    warnings,
  }
}

function renderSample(value: SampleRunResult): string {
  return [
    `Competitive intelligence sample: ok=${value.ok}`,
    `articles=${value.articleCount ?? 'unknown'}`,
    `events=${value.eventCount ?? 'unknown'}`,
    `top=${value.topCompetitor ?? 'not-run'}`,
    `artifacts=${Object.keys(value.artifacts).length}`,
    value.warnings.length === 0 ? 'warnings=0' : `warnings=${value.warnings.length}`,
  ].join(' ')
}

function renderLiveGuard(value: LiveGuardResult): string {
  return [
    `CocoIndex live guard: ok=${value.ok}`,
    `mode=${value.mode}`,
    `message="${value.message}"`,
    `missingEnv=${value.missingEnv.length}`,
  ].join(' ')
}

function renderLiveUpdate(value: LiveUpdateResult): string {
  return [
    `CocoIndex live update: ok=${value.ok}`,
    `mode=${value.mode}`,
    `returncode=${value.returncode ?? 'unknown'}`,
    `events=${value.matchedEvents}`,
    `brief=${value.briefPath ?? 'none'}`,
    `dashboard=${value.dashboardPath ?? 'none'}`,
    value.warnings.length === 0 ? 'warnings=0' : `warnings=${value.warnings.length}`,
  ].join(' ')
}

export function apply(ctx: Context, config: Config = {}) {
  const defaultRepo = config.defaultRepo ?? process.env.COMPETITIVE_INTELLIGENCE_REPO ?? DEFAULT_REPO
  const defaultQuery = config.defaultQuery ?? DEFAULT_QUERY
  const defaultDashboard = config.defaultDashboard ?? true

  ctx.tools.register(defineTool({
    name: 'competitive_intelligence_sample_run',
    description: 'Run the local/sample competitive-intelligence flow and optionally the deterministic agent demo. This does not call Tavily, OpenRouter, or Postgres.',
    parameters: {
      repo: { type: 'string', description: 'Absolute path to the competitive-intelligence repo.' },
      query: { type: 'string', description: 'Query term for the agent demo/search framing.' },
      slug: { type: 'string', description: 'Artifact slug for reports/ outputs.' },
      dashboard: { type: 'boolean', description: 'Write a static HTML dashboard artifact.' },
      runAgentDemo: { type: 'boolean', description: 'Also run the deterministic agent demo transcript.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          repo: { type: 'string', required: true },
          slug: { type: 'string', required: true },
          query: { type: 'string', required: true },
          dashboard: { type: 'boolean', required: true },
          runAgentDemo: { type: 'boolean', required: true },
          ok: { type: 'boolean', required: true },
          articleCount: { type: 'json', required: true },
          eventCount: { type: 'json', required: true },
          topCompetitor: { type: 'json', required: true },
          artifacts: { type: 'json', required: true },
          stdout: { type: 'string', required: true },
          stderr: { type: 'string', required: true },
          agentStdout: { type: 'json', required: true },
          agentStderr: { type: 'json', required: true },
          warnings: { type: 'array', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: renderSample(value as SampleRunResult) }],
    },
    async execute(args: SampleArgs) {
      return await runSample({
        repo: args.repo ?? defaultRepo,
        query: args.query ?? defaultQuery,
        slug: args.slug ?? timestampSlug('harness-cocoindex-sample'),
        dashboard: args.dashboard ?? defaultDashboard,
        runAgentDemo: args.runAgentDemo ?? true,
      })
    },
  }))

  ctx.tools.register(defineTool({
    name: 'competitive_intelligence_live_guard_check',
    description: 'Check the live CocoIndex ingestion guard with live=false. This proves live ingestion is blocked unless explicitly enabled.',
    parameters: {
      repo: { type: 'string', description: 'Absolute path to the competitive-intelligence repo.' },
      competitors: { type: 'string', description: 'Comma-separated competitors for effective-config demonstration.' },
      eventQuery: { type: 'string', description: 'CocoIndex/Tavily event query for effective-config demonstration.' },
      maxResults: { type: 'integer', description: 'Max results per competitor for effective-config demonstration.' },
      searchDaysBack: { type: 'integer', description: 'Recency window for effective-config demonstration.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          repo: { type: 'string', required: true },
          ok: { type: 'boolean', required: true },
          mode: { type: 'string', required: true },
          message: { type: 'string', required: true },
          effectiveConfig: { type: 'json', required: true },
          missingEnv: { type: 'array', required: true },
          stdout: { type: 'string', required: true },
          stderr: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: renderLiveGuard(value as LiveGuardResult) }],
    },
    async execute(args: LiveGuardArgs) {
      return await liveGuard({
        repo: args.repo ?? defaultRepo,
        competitors: args.competitors ?? 'Perplexity,Glean',
        eventQuery: args.eventQuery ?? '(product launch OR partnership OR funding)',
        maxResults: args.maxResults ?? 1,
        searchDaysBack: args.searchDaysBack ?? 7,
      })
    },
  }))

  ctx.tools.register(defineTool({
    name: 'competitive_intelligence_live_update',
    description: 'Run a bounded live CocoIndex ingestion, then query CocoIndex/Postgres and write live brief/dashboard artifacts. Requires confirmLive=true because this can call Tavily/LLM providers and write Postgres.',
    parameters: {
      repo: { type: 'string', description: 'Absolute path to the competitive-intelligence repo.' },
      competitors: { type: 'string', description: 'Comma-separated competitors. Keep this small for exploration.' },
      eventQuery: { type: 'string', description: 'CocoIndex/Tavily event query.' },
      maxResults: { type: 'integer', description: 'Max results per competitor. This tool caps values above 2.' },
      searchDaysBack: { type: 'integer', description: 'Recency window for searches.' },
      slug: { type: 'string', description: 'Artifact slug for live reports/ outputs.' },
      confirmLive: { type: 'boolean', description: 'Must be true to acknowledge external API calls and local Postgres writes.' },
      force: { type: 'boolean', description: 'Pass force=true to CocoIndex update.' },
      watch: { type: 'boolean', description: 'Pass watch=false for one-shot update. Continuous watch is not recommended here.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          repo: { type: 'string', required: true },
          ok: { type: 'boolean', required: true },
          mode: { type: 'string', required: true },
          slug: { type: 'string', required: true },
          returncode: { type: 'json', required: true },
          effectiveConfig: { type: 'json', required: true },
          ingestionStdout: { type: 'string', required: true },
          ingestionStderr: { type: 'string', required: true },
          matchedEvents: { type: 'integer', required: true },
          trending: { type: 'json', required: true },
          briefPath: { type: 'json', required: true },
          dashboardPath: { type: 'json', required: true },
          warnings: { type: 'array', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: renderLiveUpdate(value as LiveUpdateResult) }],
    },
    async execute(args: LiveUpdateArgs) {
      return await liveUpdate({
        repo: args.repo ?? defaultRepo,
        competitors: args.competitors ?? 'Perplexity,Glean',
        eventQuery: args.eventQuery ?? '(product launch OR partnership OR funding)',
        maxResults: args.maxResults ?? 1,
        searchDaysBack: args.searchDaysBack ?? 7,
        slug: args.slug ?? timestampSlug('harness-cocoindex-live'),
        confirmLive: args.confirmLive ?? false,
        force: args.force ?? true,
        watch: args.watch ?? false,
      })
    },
  }))

  if (config.autoRun === false) return

  void (async () => {
    const sample = await ctx.tools.execute({
      callId: CallId('cocoindex-ci-sample-spike-1'),
      name: 'competitive_intelligence_sample_run',
      arguments: {
        repo: defaultRepo,
        query: defaultQuery,
        slug: timestampSlug('harness-cocoindex-auto'),
        dashboard: defaultDashboard,
        runAgentDemo: true,
      },
      signal: new AbortController().signal,
    })
    console.log('sample tool replied:', sample.content.map(block => block.type === 'text' ? block.text : '').join(''))

    const guard = await ctx.tools.execute({
      callId: CallId('cocoindex-ci-live-guard-spike-1'),
      name: 'competitive_intelligence_live_guard_check',
      arguments: {
        repo: defaultRepo,
        competitors: 'Perplexity,Glean',
        eventQuery: '(product launch OR partnership OR funding)',
        maxResults: 1,
        searchDaysBack: 7,
      },
      signal: new AbortController().signal,
    })
    console.log('guard tool replied:', guard.content.map(block => block.type === 'text' ? block.text : '').join(''))
  })()
}
