import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionContextUsage } from 'claude-code'

import type { Handoff, Meter, Tier } from '../types'
import { bandSvg, contextLine, meterText, statusText } from './meter'
import { PANE, sessionsPane, liveSnapshot, startDesktop } from './sessions'

const HANDOFF = 'mcp__qdesk__handoff'

const meter = atom({ plugin: 'qdesk', key: 'meter' } as const, { window: 0, model: '' } as Meter)
const handoff = atom({ plugin: 'qdesk', key: 'handoff' } as const, {} as Handoff)

const HANDOFF_DESCRIPTION = [
  'Hand this session off in place, for /wt here where there is no tmux (the desktop app).',
  'Write HANDOFF.md first, then call this with its absolute path as the last step of the turn.',
  'When the turn ends the conversation is compacted; the next prompt carries the HANDOFF.md text verbatim, once.',
  'Same session, worktree and lead/follow role; CLAUDE.md, hooks and settings are not reloaded.',
].join(' ')

const compactInstructions = (path: string) =>
  `Keep this summary short. The next prompt carries ${path} verbatim as added context; that handoff file is the source of truth for status, decisions and next steps.`

// $.session.compact rejects in the desktop app (an SDK host): a /compact command turn works on every host
async function compactWhenIdle($: EngineInterface, path: string) {
  await $.clock.sleep(0)
  try {
    await $.command.run({ command: 'compact', args: compactInstructions(path) })
  } catch (err) {
    const note = `qdesk: compaction failed (${String(err)}); the next prompt still carries ${path}`
    update($, handoff, () => ({ carry: path, note }))
    $.ui.status(note)
  }
}

async function ownTier($: EngineInterface): Promise<Tier | undefined> {
  const [id, file] = await Promise.all([$.session.id(), liveSnapshot($)])
  const own = file?.d.desktop_sessions?.find(s => s.session_id === id)
  return own && (own.context_tier ?? 'green')
}

async function retier($: EngineInterface) {
  const tier = await ownTier($)
  if (tier === (await read($, meter)).tier) return
  if (!(await $.session.surfaces()).includes('desktop')) return
  await update($, meter, m => ({ ...m, tier }))
  const [m, { note }] = await Promise.all([read($, meter), read($, handoff)])
  $.ui.status(note ?? statusText(m))
}

async function refresh($: EngineInterface, context?: SessionContextUsage) {
  const [surfaces, ctx, model] = await Promise.all([$.session.surfaces(), context ?? $.session.usage().then(u => u.context), $.session.model()])
  const isDesktop = surfaces.includes('desktop')
  const m: Meter = { tokens: ctx.tokens, window: ctx.window, model, tier: isDesktop ? await ownTier($) : undefined }
  await update($, meter, () => m)
  const { note } = await read($, handoff)
  $.ui.status(note ?? (isDesktop ? statusText(m) : undefined))
  if (isDesktop) await startDesktop($, () => retier($))
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const r = await next(e)
    await $.tool.register({
      name: 'handoff',
      description: HANDOFF_DESCRIPTION,
      isDeferred: false,
      inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'absolute path of HANDOFF.md' } }, required: ['path'] },
    })
    await $.command.register({ name: 'qdesk', description: 'Show or hide the qdesk sessions pane (desktop app)', immediate: true })
    await refresh($)
    return r
  })

  on('command.run', { command: 'qdesk' }, async $ => {
    if (!(await $.session.surfaces()).includes('desktop')) return { text: 'qdesk: the sessions pane is for the desktop app.' }
    if ((await $.ui.panes()).find(p => p.id === PANE)?.isShown) {
      await $.ui.close({ id: PANE })
      return { text: 'qdesk sessions pane closed.' }
    }
    await $.ui.open({ id: PANE, title: 'sessions', focus: true })
    return { text: 'qdesk sessions pane opened.' }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, ($, e, next) => (e.surface === 'desktop' ? sessionsPane($, e as never) : next(e)))

  on('tool.run', { tool: HANDOFF }, async ($, e) => {
    const { path } = e as unknown as { path?: string }
    if (!path?.startsWith('/')) return { deny: 'qdesk: path must be the absolute path of HANDOFF.md.' }
    if (!(await $.fs.exists(path))) return { deny: `qdesk: ${path} does not exist; write HANDOFF.md first.` }
    update($, handoff, () => ({ queued: path }))
    return { result: `Handoff queued: the conversation compacts when this turn ends, and the next prompt carries ${path}. End the turn now.` }
  })

  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    const { queued } = await read($, handoff)
    if (!queued || e.agentId) return r
    update($, handoff, () => ({ carry: queued }))
    void compactWhenIdle($, queued)
    return r
  })

  on('prompt.submit', async ($, e, next) => {
    if (e.command) return next(e)
    const added: string[] = []
    const { carry } = await read($, handoff)
    if (carry) update($, handoff, () => ({}))
    await refresh($)
    if (carry) {
      const text = (await $.fs.read(carry)) as string
      added.push(`Resumed in place from ${carry} (the conversation was compacted for this handoff):\n\n${text}`)
    }
    const line = contextLine(await read($, meter))
    if (line) added.push(line)
    return next(added.length ? { ...e, context: [...(e.context ?? []), ...added] } : e)
  })

  on('session.attach', async ($, e, next) => {
    const r = await next(e)
    await refresh($)
    return r
  })

  on('session.measure', async ($, e, next) => {
    if (e.changed.includes('context')) await refresh($, e.context)
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.surface !== 'desktop') return next(e)
    const m = await read($, meter)
    if (m.window <= 0) return next(e)
    const { Box, Svg, Text } = $.ui.resolve(e)
    return (
      <Box flexDirection="row" gap={1} alignItems="center">
        <Svg source={bandSvg(m)} alt={`context ${meterText(m)}`} />
        <Text>{meterText(m)}</Text>
      </Box>
    )
  })
}
