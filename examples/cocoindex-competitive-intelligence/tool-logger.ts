import type { Context } from '@deepseek-ai/cordis'

export const name = 'cocoindex-competitive-intelligence-tool-logger'
export const inject = ['tools']

export function apply(ctx: Context) {
  const tools = ctx.tools as unknown as {
    on(event: 'execute', listener: (payload: { name: string; arguments: unknown }) => void): void
  }
  tools.on('execute', ({ name, arguments: args }) => {
    console.log('[cocoindex-competitive-intelligence] tool execute:', name, JSON.stringify(args))
  })
}
