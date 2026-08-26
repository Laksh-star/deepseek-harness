import { execFile } from 'node:child_process'
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import { CallId } from '@deepseek-ai/dsh-llm'
import type { JsonValue } from '@deepseek-ai/dsh-session'
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'gst-invoice-summarizer'
export const inject = ['tools']

const execFileAsync = promisify(execFile)
const DEFAULT_FOLDER = '/Users/ln-mini/Downloads/GST-August2026'
const DEFAULT_OUTPUT_DIR = 'gst-summary-output'

export interface Config {
  autoRun?: boolean
  defaultFolder?: string
  defaultOutputDir?: string
  defaultWriteFiles?: boolean
  defaultMaskSensitive?: boolean
}

interface InvoiceRecord extends Record<string, JsonValue> {
  file: string
  vendor: string
  invoiceNumber: string
  issueDate: string
  dueDate: string
  description: string
  quantity: number | null
  amountUsd: number | null
  taxRate: string
  supplierGstRegistration: string | null
  buyerGstin: string | null
  buyerGstinMasked: string | null
  hsnCode: string | null
  reverseCharge: boolean
  confidence: 'high' | 'medium' | 'low'
  evidence: string[]
}

interface InvoiceSummary extends Record<string, JsonValue> {
  folder: string
  invoiceCount: number
  totalAmountUsd: number
  currency: 'USD'
  records: InvoiceRecord[]
  warnings: string[]
  outputFiles: string[]
}

interface ToolArgs {
  folder?: string
  writeFiles?: boolean
  outputDir?: string
  maskSensitive?: boolean
}

function firstMatch(text: string, pattern: RegExp): string | null {
  const match = text.match(pattern)
  return match?.[1]?.trim() ?? null
}

function normalizeSpaces(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

function maskGstin(value: string | null): string | null {
  if (value === null) return null
  if (value.length <= 8) return value
  return `${value.slice(0, 4)}...${value.slice(-4)}`
}

function vendorOf(text: string): string {
  if (text.includes('Anthropic, PBC')) return 'Anthropic, PBC'
  if (text.includes('OpenAI OpCo, LLC')) return 'OpenAI OpCo, LLC'
  return firstMatch(text, /\n([A-Z][^\n]+(?:LLC|PBC|Inc\.?|Ltd\.?))[^\n]*\n/) ?? 'Unknown vendor'
}

function descriptionOf(text: string): string {
  const lines = text.split(/\r?\n/).map(normalizeSpaces).filter(Boolean)
  const itemLine = lines.find(line => /\s\d+\s+\$[0-9.]+\s+0%\s+\$[0-9.]+/.test(line))
  if (itemLine !== undefined) {
    return normalizeSpaces(itemLine.replace(/\s+\d+\s+\$?\d+\.?\d*\s+0%\s+\$?\d+\.?\d*.*$/, ''))
  }
  if (text.includes('Manual purchase')) return 'OpenAI API usage credit - Manual purchase'
  return 'Unknown invoice item'
}

function quantityOf(text: string): number | null {
  const match = text.match(/\s(\d+)\s+\$[0-9.]+\s+0%\s+\$[0-9.]+/)
  return match === null ? null : Number(match[1])
}

function amountOf(text: string): number | null {
  const amount = firstMatch(text, /Amount due\s+\$([0-9.]+)\s*USD/i)
    ?? firstMatch(text, /Total\s+\$([0-9.]+)/i)
    ?? firstMatch(text, /\$([0-9.]+)\s+USD due/i)
  return amount === null ? null : Number(amount)
}

function supplierGstOf(text: string): string | null {
  const explicit = firstMatch(text, /VAT Registration\s+India GST:\s*([A-Z0-9]+)/i)
  if (explicit !== null) return explicit
  const matches = [...text.matchAll(/IN GST\s+([A-Z0-9]+)/gi)].map(match => match[1])
  return matches[0] ?? null
}

function buyerGstinOf(text: string): string | null {
  const matches = [...text.matchAll(/IN GST\s+([A-Z0-9]+)/gi)].map(match => match[1])
  if (firstMatch(text, /VAT Registration\s+India GST:\s*([A-Z0-9]+)/i) !== null) {
    return matches[0] ?? null
  }
  return matches.length > 1 ? matches[matches.length - 1] : null
}

function confidenceOf(record: Omit<InvoiceRecord, 'confidence'>): InvoiceRecord['confidence'] {
  const required = [
    record.vendor,
    record.invoiceNumber,
    record.issueDate,
    record.dueDate,
    record.description,
    record.amountUsd,
    record.supplierGstRegistration,
  ]
  const present = required.filter(value => value !== null && value !== '' && value !== 'Unknown vendor').length
  if (present >= 7 && record.reverseCharge) return 'high'
  if (present >= 5) return 'medium'
  return 'low'
}

function parseInvoice(file: string, text: string): InvoiceRecord {
  const gstins = [...text.matchAll(/IN GST\s+([A-Z0-9]+)/gi)].map(match => match[1])
  const invoiceNumber = firstMatch(text, /Invoice number\s+([A-Z0-9-]+)/i) ?? 'unknown'
  const issueDate = firstMatch(text, /Date of issue\s+([A-Z]+\s+\d{1,2},\s+\d{4})/i) ?? 'unknown'
  const dueDate = firstMatch(text, /Date due\s+([A-Z]+\s+\d{1,2},\s+\d{4})/i) ?? 'unknown'
  const supplierGstRegistration = supplierGstOf(text)
  const buyerGstin = buyerGstinOf(text)
  const recordWithoutConfidence = {
    file,
    vendor: vendorOf(text),
    invoiceNumber,
    issueDate,
    dueDate,
    description: descriptionOf(text),
    quantity: quantityOf(text),
    amountUsd: amountOf(text),
    taxRate: firstMatch(text, /\s(0%)\s+\$[0-9.]+/) ?? 'unknown',
    supplierGstRegistration,
    buyerGstin,
    buyerGstinMasked: maskGstin(buyerGstin),
    hsnCode: firstMatch(text, /HSN Code:\s*([0-9]+)/i),
    reverseCharge: /reverse charge basis/i.test(text),
    evidence: [
      `invoice:${invoiceNumber}`,
      `issue:${issueDate}`,
      `supplier-gst:${supplierGstRegistration ?? 'missing'}`,
      `gstin-count:${gstins.length}`,
    ],
  }
  return {
    ...recordWithoutConfidence,
    confidence: confidenceOf(recordWithoutConfidence),
  }
}

async function pdfText(path: string): Promise<string> {
  const { stdout } = await execFileAsync('pdftotext', ['-layout', path, '-'], {
    maxBuffer: 1024 * 1024 * 8,
  })
  return stdout
}

function csvEscape(value: JsonValue): string {
  const text = value === null ? '' : String(value)
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

function toCsv(records: InvoiceRecord[]): string {
  const columns = [
    'file',
    'vendor',
    'invoiceNumber',
    'issueDate',
    'dueDate',
    'description',
    'quantity',
    'amountUsd',
    'taxRate',
    'supplierGstRegistration',
    'buyerGstinMasked',
    'hsnCode',
    'reverseCharge',
    'confidence',
  ] as const
  const header = columns.join(',')
  const rows = records.map(record => columns.map(column => csvEscape(record[column])).join(','))
  return `${[header, ...rows].join('\n')}\n`
}

function redactRecord(record: InvoiceRecord): InvoiceRecord {
  return {
    ...record,
    buyerGstin: null,
  }
}

async function writeSummaryFiles(summary: InvoiceSummary, outputDir: string): Promise<string[]> {
  const absoluteOutputDir = resolve(outputDir)
  await mkdir(absoluteOutputDir, { recursive: true })
  const jsonPath = join(absoluteOutputDir, 'gst-summary.json')
  const csvPath = join(absoluteOutputDir, 'gst-summary.csv')
  const exportSummary = {
    ...summary,
    outputFiles: [jsonPath, csvPath],
  }
  await writeFile(jsonPath, `${JSON.stringify(exportSummary, null, 2)}\n`, 'utf8')
  await writeFile(csvPath, toCsv(summary.records), 'utf8')
  return [jsonPath, csvPath]
}

async function summarizeFolder(
  folder: string,
  options: { writeFiles: boolean; outputDir: string; maskSensitive: boolean },
): Promise<InvoiceSummary> {
  const absoluteFolder = resolve(folder)
  const entries = await readdir(absoluteFolder)
  const pdfs = entries.filter(entry => entry.toLowerCase().endsWith('.pdf')).sort()
  const warnings: string[] = []
  const records: InvoiceRecord[] = []

  for (const pdf of pdfs) {
    const path = join(absoluteFolder, pdf)
    try {
      const record = parseInvoice(basename(pdf), await pdfText(path))
      records.push(options.maskSensitive ? redactRecord(record) : record)
    } catch (error) {
      warnings.push(`${pdf}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const summary: InvoiceSummary = {
    folder: absoluteFolder,
    invoiceCount: records.length,
    totalAmountUsd: records.reduce((sum, record) => sum + (record.amountUsd ?? 0), 0),
    currency: 'USD',
    records,
    warnings,
    outputFiles: [],
  }

  if (options.writeFiles) {
    summary.outputFiles = await writeSummaryFiles(summary, options.outputDir)
  }

  return summary
}

function renderSummary(value: InvoiceSummary): string {
  const vendors = value.records.map(record => `${record.vendor} ${record.invoiceNumber} $${record.amountUsd?.toFixed(2) ?? 'unknown'}`)
  return [
    `GST invoice summary: ${value.invoiceCount} PDFs`,
    `total=$${value.totalAmountUsd.toFixed(2)} ${value.currency}`,
    `vendors=[${vendors.join('; ')}]`,
    value.outputFiles.length === 0 ? 'files=not-written' : `files=${value.outputFiles.length}`,
    value.warnings.length === 0 ? 'warnings=0' : `warnings=${value.warnings.length}`,
  ].join(' ')
}

export function apply(ctx: Context, config: Config = {}) {
  const defaultFolder = config.defaultFolder ?? process.env.GST_INVOICE_FOLDER ?? DEFAULT_FOLDER
  const defaultOutputDir = config.defaultOutputDir ?? process.env.GST_INVOICE_OUTPUT_DIR ?? resolve(defaultFolder, DEFAULT_OUTPUT_DIR)
  const defaultWriteFiles = config.defaultWriteFiles ?? process.env.GST_INVOICE_WRITE_FILES === '1'
  const defaultMaskSensitive = config.defaultMaskSensitive ?? true

  ctx.tools.register(defineTool({
    name: 'gst_invoice_summarize_folder',
    description: 'Read a local folder of GST invoice PDFs and return structured invoice JSON, optionally writing JSON and CSV outputs.',
    parameters: {
      folder: {
        type: 'string',
        description: 'Absolute folder containing invoice PDFs.',
      },
      writeFiles: {
        type: 'boolean',
        description: 'Write gst-summary.json and gst-summary.csv outputs.',
      },
      outputDir: {
        type: 'string',
        description: 'Absolute or relative output directory for generated files.',
      },
      maskSensitive: {
        type: 'boolean',
        description: 'Omit the full buyer GSTIN from written artifacts while keeping buyerGstinMasked.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          folder: { type: 'string', required: true },
          invoiceCount: { type: 'integer', required: true },
          totalAmountUsd: { type: 'number', required: true },
          currency: { type: 'string', required: true },
          records: { type: 'array', required: true },
          warnings: { type: 'array', required: true },
          outputFiles: { type: 'array', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: renderSummary(value as InvoiceSummary) }],
    },
    async execute(args: ToolArgs) {
      const folder = args.folder ?? defaultFolder
      return await summarizeFolder(folder, {
        writeFiles: args.writeFiles ?? defaultWriteFiles,
        outputDir: args.outputDir ?? defaultOutputDir,
        maskSensitive: args.maskSensitive ?? defaultMaskSensitive,
      })
    },
  }))

  if (config.autoRun === false) return

  void (async () => {
    const result = await ctx.tools.execute({
      callId: CallId('gst-invoice-spike-1'),
      name: 'gst_invoice_summarize_folder',
      arguments: {
        folder: defaultFolder,
        writeFiles: defaultWriteFiles,
        outputDir: defaultOutputDir,
        maskSensitive: defaultMaskSensitive,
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
