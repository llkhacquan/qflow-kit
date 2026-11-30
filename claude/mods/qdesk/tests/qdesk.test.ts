import { expect, mock, test, type Engine } from 'claude-code/testing'
import type { On, RenderSurface } from 'claude-code'

import { bandSvg, contextLine, filled, fmtTokens, modelName, statusText } from '../hooks/meter'
import { RESPAWN_MS, STALE_MS, cards, rollupText } from '../hooks/sessions'
import GOLDEN from './snapshot-golden'

const MODEL = 'claude-opus-5-5[1m]'

const SNAPSHOT = '/home/.local/state/tmux-sidebar/snapshot.json'

type HarnessOpts = { surfaces?: RenderSurface[]; id?: string; tokens?: number; window?: number; model?: string; snapshot?: { text?: string }; files?: Record<string, string> }

function harness(on: On, opts: HarnessOpts = {}) {
  const statuses: (string | undefined)[] = []
  const spawns: string[][] = []
  const panes = new Map<string, boolean>()
  on('session.start', () => ({ cwd: '/work' }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('env.get', ($, e) => ({ value: e.name === 'HOME' ? '/home' : undefined }))
  on('process.run', ($, e) => {
    spawns.push([...e.argv])
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('fs.read', ($, e) => {
    if (e.path === SNAPSHOT && opts.snapshot?.text !== undefined) return { value: opts.snapshot.text }
    if (opts.files && e.path !== SNAPSHOT) return { value: opts.files[e.path] ?? '' }
    throw new Error(`ENOENT: ${e.path}`)
  })
  on('ui.panes', () => ({ value: [...panes].map(([id, isShown]) => ({ id, title: id, isShown, isFocused: false, isPlaced: isShown })) }))
  on('ui.open', ($, e) => (panes.set(e.id, true), { value: { isPlaced: true } }))
  on('ui.close', ($, e) => (panes.delete(e.id), { value: undefined }))
  on('tool.register', ($, e) => ({ value: { tool: `mcp__qdesk__${e.name}` } }))
  on('session.measure', ($, e) => ({ changed: e.changed }))
  on('session.surfaces', () => ({ value: opts.surfaces ?? ['desktop'] }))
  on('session.model', () => ({ value: opts.model ?? MODEL }))
  on('session.id', () => ({ value: opts.id ?? 'own-session' }))
  on('session.usage', () => ({ value: { context: { tokens: opts.tokens, window: opts.window ?? 1_000_000 } } as never }))
  on('ui.status', ($, e) => {
    statuses.push(e.text)
    return { value: undefined }
  })
  return { statuses, spawns, panes }
}

const BAND = {
  plugin: 'qdesk',
  component: 'AbovePrompt',
  surface: 'desktop',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 3, bodyColumns: 80, scroll: { offset: 0, bodyRows: 3 }, view: {} },
} as const

const start = ($: Engine) => $.session.start({ surface: 'desktop', isInteractive: true, cwd: '/work' })

test('token counts format like the sidebar', () => {
  expect(fmtTokens(160_400)).toBe('160k')
  expect(fmtTokens(999)).toBe('0k')
  expect(fmtTokens(1_000_000)).toBe('1M')
  expect(fmtTokens(200_000)).toBe('200k')
})

test('model ids read as their display names', () => {
  expect(modelName('claude-opus-5-5[1m]')).toBe('Opus 5.5')
  expect(modelName('claude-haiku-5-5')).toBe('Haiku 5.5')
  expect(modelName('Opus 5.5 (1M context)')).toBe('Opus 5.5')
  expect(modelName('@cf/zai/glm-5.3')).toBe('glm-5.3')
})

test('status line carries the tier dot, usage and model; no tier => plain text', () => {
  expect(statusText({ tokens: 150_000, window: 1_000_000, model: MODEL, tier: 'green' })).toBe('🟢 150k/1M · Opus 5.5')
  expect(statusText({ tokens: 150_001, window: 1_000_000, model: MODEL, tier: 'yellow' })).toBe('🟡 150k/1M · Opus 5.5')
  expect(statusText({ tokens: 200_001, window: 200_000, model: 'claude-sonnet-5-5', tier: 'red' })).toBe('🔴 200k/200k · Sonnet 5.5')
  expect(statusText({ tokens: 200_001, window: 200_000, model: 'claude-sonnet-5-5' })).toBe('200k/200k · Sonnet 5.5')
  expect(statusText({ window: 1_000_000, model: '' })).toBe('?/1M')
})

test('segments round like the terminal bar', () => {
  expect(filled({ tokens: 160_000, window: 1_000_000, model: '' })).toBe(3)
  expect(filled({ tokens: 100_000, window: 200_000, model: '' })).toBe(10)
  expect(filled({ tokens: 400_000, window: 200_000, model: '' })).toBe(20)
  expect(filled({ window: 200_000, model: '' })).toBe(0)
})

test('band svg lights the filled segments in the tier color, plain before a tier is known', () => {
  const svg = bandSvg({ tokens: 160_000, window: 1_000_000, model: MODEL, tier: 'yellow' })
  expect(svg.match(/fill="#f9e2af"/g)?.length).toBe(3)
  expect(bandSvg({ tokens: 160_000, window: 1_000_000, model: MODEL }).match(/fill="#9399b2"/g)?.length).toBe(3)
  expect(svg.match(/fill="#3a3f47"/g)?.length).toBe(17)
  expect(svg).toContain('stroke="#d97757"')
  expect(bandSvg({ tokens: 10, window: 200_000, model: '@cf/zai/glm-5.3' })).toContain('fill="#2d2d2d"')
  expect(bandSvg({ tokens: 10, window: 200_000, model: 'gpt' })).not.toContain('<g ')
})

test('desktop gets the footer status and the band', async ($, on) => {
  mock.clock(on)
  const { statuses } = harness(on, { tokens: 160_000 })
  await start($)
  expect(statuses.at(-1)).toBe('160k/1M · Opus 5.5')
  const band = await $.ui.mount(BAND)
  expect((await band.find({ type: 'Text', text: /\/1M/ }))?.text).toBe('160k/1M · Opus 5.5')
  expect(await band.find({ type: 'Svg' })).toBeDefined()
  await band.unmount()
})

test('a context measurement updates the status', async ($, on) => {
  const { statuses } = harness(on, { tokens: 10_000 })
  await start($)
  await $.session.measure({ context: { tokens: 210_000, window: 1_000_000 }, rateLimits: [], changed: ['context'] })
  expect(statuses.at(-1)).toBe('210k/1M · Opus 5.5')
})

test('terminal shows no meter: status cleared, band passed', async ($, on) => {
  const { statuses } = harness(on, { surfaces: ['terminal'], tokens: 160_000 })
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  expect(statuses.at(-1)).toBeUndefined()
  const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await band.find({ type: 'Text', text: /\/1M/ })).toBeUndefined()
  await band.unmount()
})

function handoffHarness(on: On, files: Record<string, string>, compactError?: string, tokens?: number) {
  const { statuses } = harness(on, { tokens, files })
  const compacts: (string | undefined)[] = []
  const seen: (readonly string[] | undefined)[] = []
  on('fs.exists', ($, e) => ({ value: e.path in files }))
  on('turn.complete', ($, e) => ({ text: e.answer }))
  on('command.run', ($, e) => {
    if (e.command !== 'compact') return { text: '' }
    if (compactError) throw new Error(compactError)
    compacts.push(e.args)
    return { text: '' }
  })
  on('prompt.submit', ($, e) => (seen.push(e.context), { text: e.text, context: e.context }))
  const clock = mock.clock(on)
  return { statuses, compacts, seen, clock }
}

const HANDOFF = '/work/plans/x/HANDOFF.md'
async function endTurn($: Engine, clock: ReturnType<typeof mock.clock>, agentId?: string) {
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer', agentId })
  await clock.advance(0)
}
const type = ($: Engine, text: string) => $.prompt.submit({ text, wait: false, origin: { kind: 'composer' } })

test('handoff compacts at turn end and carries HANDOFF.md into the next prompt once', async ($, on) => {
  const { compacts, seen, clock } = handoffHarness(on, { [HANDOFF]: '# Handoff - x\n## Next\n- step 2' })
  await start($)
  await $.tool.call({ tool: 'mcp__qdesk__handoff', path: HANDOFF })
  expect(compacts).toEqual([])
  await endTurn($, clock, 'sub-1')
  expect(compacts).toEqual([])
  await endTurn($, clock)
  expect(compacts.length).toBe(1)
  expect(compacts[0]).toContain(HANDOFF)
  await type($, 'go on')
  expect(seen.at(-1)?.at(-1)).toBe(`Resumed in place from ${HANDOFF} (the conversation was compacted for this handoff):\n\n# Handoff - x\n## Next\n- step 2`)
  await type($, 'and again')
  expect(seen.at(-1)).toBeUndefined()
  await endTurn($, clock)
  expect(compacts.length).toBe(1)
})

test('handoff refuses a relative or missing path', async ($, on) => {
  const { compacts, clock } = handoffHarness(on, {})
  await start($)
  expect(await $.tool.call({ tool: 'mcp__qdesk__handoff', path: 'HANDOFF.md' })).toMatchObject({ isError: true, text: expect.stringContaining('absolute path') })
  expect(await $.tool.call({ tool: 'mcp__qdesk__handoff', path: HANDOFF })).toMatchObject({ isError: true, text: expect.stringContaining('does not exist') })
  await endTurn($, clock)
  expect(compacts).toEqual([])
})

test('a slash command does not use up the handoff carry', async ($, on) => {
  const { seen, clock } = handoffHarness(on, { [HANDOFF]: 'h' })
  await start($)
  await $.tool.call({ tool: 'mcp__qdesk__handoff', path: HANDOFF })
  await endTurn($, clock)
  await $.prompt.submit({ text: '/model sonnet', wait: false, origin: { kind: 'composer' }, command: { name: 'model', args: 'sonnet' } })
  expect(seen.at(-1)).toBeUndefined()
  await type($, 'go on')
  expect(seen.at(-1)?.at(-1)).toContain('Resumed in place from')
})

test('a failed compaction keeps its notice over the meter until the carry is used', async ($, on) => {
  const { statuses, clock } = handoffHarness(on, { [HANDOFF]: 'h' }, 'busy')
  await start($)
  await $.tool.call({ tool: 'mcp__qdesk__handoff', path: HANDOFF })
  await endTurn($, clock)
  await $.session.measure({ context: { tokens: 20_000, window: 1_000_000 }, rateLimits: [], changed: ['context'] })
  expect(statuses.at(-1)).toMatch(/^qdesk: compaction failed \(.+\); the next prompt still carries \/work\/plans\/x\/HANDOFF\.md$/)
  await type($, 'go on')
  expect(statuses.at(-1)).toBe('?/1M · Opus 5.5')
})

test('every prompt carries a context line from live usage', async ($, on) => {
  const seen: (readonly string[] | undefined)[] = []
  const opts = { tokens: 170_400 }
  harness(on, opts)
  on('prompt.submit', ($, e) => (seen.push(e.context), { text: e.text, context: e.context }))
  await start($)
  await type($, 'hi')
  expect(seen.at(-1)).toEqual(['context: 170k/1M (17%)'])
  opts.tokens = 250_000
  await type($, 'again')
  expect(seen.at(-1)).toEqual(['context: 250k/1M (25%)'])
})

test('no context line when usage is unknown or for a slash command', async ($, on) => {
  const seen: (readonly string[] | undefined)[] = []
  harness(on, { tokens: undefined })
  on('prompt.submit', ($, e) => (seen.push(e.context), { text: e.text, context: e.context }))
  await start($)
  await type($, 'hi')
  expect(seen.at(-1)).toBeUndefined()
  expect(contextLine({ tokens: 5, window: 0, model: '' })).toBeUndefined()
  await $.session.measure({ context: { tokens: 20_000, window: 1_000_000 }, rateLimits: [], changed: ['context'] })
  await $.prompt.submit({ text: '/model sonnet', wait: false, origin: { kind: 'composer' }, command: { name: 'model', args: 'sonnet' } })
  expect(seen.at(-1)).toBeUndefined()
})

test('the context line follows the handoff carry line', async ($, on) => {
  const { seen, clock } = handoffHarness(on, { [HANDOFF]: 'h' }, undefined, 30_000)
  await start($)
  await $.tool.call({ tool: 'mcp__qdesk__handoff', path: HANDOFF })
  await endTurn($, clock)
  await type($, 'go on')
  expect(seen.at(-1)).toHaveLength(2)
  expect(seen.at(-1)?.[0]).toContain('Resumed in place from')
  expect(seen.at(-1)?.[1]).toMatch(/^context: /)
})

const NOW = 1_800_000_000_000
const snapshotText = (ts: number) => JSON.stringify({ v: 12, ts, d: GOLDEN })
const SESSIONS_PANE = {
  plugin: 'qdesk',
  component: 'Pane',
  requestId: 'qdesk-sessions',
  surface: 'desktop',
  props: { title: 'sessions', isFocused: true, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const

test('desktop start spawns the daemon without tmux env when there is no snapshot', async ($, on) => {
  mock.clock(on, { now: NOW })
  const { spawns } = harness(on)
  await start($)
  expect(spawns).toEqual([['sh', '-c', 'exec env -u TMUX -u TMUX_PANE "$0" serve </dev/null >/dev/null 2>&1 &', '/home/.local/bin/qflow']])
})

test('a fresh snapshot spawns nothing; a stale one respawns at most once a minute', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const snapshot = { text: snapshotText(NOW) }
  const { spawns } = harness(on, { snapshot })
  await start($)
  expect(spawns).toEqual([])
  await clock.advance(STALE_MS + 2000)
  expect(spawns.length).toBe(1)
  await clock.advance(RESPAWN_MS - 4000)
  expect(spawns.length).toBe(1)
  await clock.advance(4000)
  expect(spawns.length).toBe(2)
  snapshot.text = snapshotText(NOW + STALE_MS + RESPAWN_MS)
  await clock.advance(STALE_MS - 4000)
  expect(spawns.length).toBe(2)
})

test('terminal sessions spawn nothing and /qdesk declines', async ($, on) => {
  const { spawns } = harness(on, { surfaces: ['terminal'] })
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  expect(spawns).toEqual([])
  expect((await $.command.run({ command: 'qdesk' })).text).toContain('desktop app')
})

test('/qdesk toggles the sessions pane', async ($, on) => {
  mock.clock(on, { now: NOW })
  const { panes } = harness(on, { snapshot: { text: snapshotText(NOW) } })
  await start($)
  await $.command.run({ command: 'qdesk' })
  expect(panes.get('qdesk-sessions')).toBe(true)
  await $.command.run({ command: 'qdesk' })
  expect(panes.has('qdesk-sessions')).toBe(false)
})

test('cards come from the golden snapshot: desktop sessions, then tmux rows with rollups', () => {
  const c = cards(GOLDEN as never)
  expect(c.map(x => x.key)).toEqual(['d-7c1d2e3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f', 't-%12'])
  expect(c[0]).toMatchObject({ label: 'desktop', title: 'draft release notes', status: 'running', doing: 'Crafting · Bash go test ./...', asking: true, tier: 'red' })
  expect(c[1]).toMatchObject({ label: 'work / task-a', title: 'fix the wire', asking: true, tier: 'yellow' })
  expect(rollupText({ followers: 4, asking: 1, working: 1, waiting: 1, idle: 1 })).toBe('4 followers · 1 asking · 1 working · 1 waiting · 1 idle')
  expect(rollupText({ followers: 1 })).toBe('1 follower')
})

test('the sessions pane draws a card per session from the snapshot file', async ($, on) => {
  mock.clock(on, { now: NOW })
  harness(on, { snapshot: { text: snapshotText(NOW) } })
  await start($)
  const ui = await $.ui.mount(SESSIONS_PANE)
  expect(await ui.find({ type: 'Text', text: 'draft release notes' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'fix the wire' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: ' red ' })).toBeDefined()
  await ui.unmount()
})

test('the sessions pane waits for the daemon before the first snapshot', async ($, on) => {
  mock.clock(on, { now: NOW })
  harness(on)
  await start($)
  const ui = await $.ui.mount(SESSIONS_PANE)
  expect(await ui.find({ type: 'Text', text: /waiting for the qflow daemon/ })).toBeDefined()
  await ui.unmount()
})

const OWN = '7c1d2e3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f'

test('own tier comes from the snapshot row of this session', async ($, on) => {
  mock.clock(on, { now: NOW })
  const { statuses } = harness(on, { id: OWN, tokens: 160_000, snapshot: { text: snapshotText(NOW) } })
  await start($)
  expect(statuses.at(-1)).toBe('🔴 160k/1M · Opus 5.5')
})

test('own row without a tier is green; a session missing from the snapshot stays plain', async ($, on) => {
  mock.clock(on, { now: NOW })
  const d = structuredClone(GOLDEN) as { desktop_sessions: { context_tier?: string }[] }
  delete d.desktop_sessions[0].context_tier
  const { statuses } = harness(on, { id: OWN, tokens: 10_000, snapshot: { text: JSON.stringify({ v: 12, ts: NOW, d }) } })
  await start($)
  expect(statuses.at(-1)).toBe('🟢 10k/1M · Opus 5.5')
})

test('a snapshot that arrives later colors the status', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const snapshot: { text?: string } = {}
  const { statuses } = harness(on, { id: OWN, tokens: 160_000, snapshot })
  await start($)
  expect(statuses.at(-1)).toBe('160k/1M · Opus 5.5')
  snapshot.text = snapshotText(NOW + 2000)
  await clock.advance(2000)
  expect(statuses.at(-1)).toBe('🔴 160k/1M · Opus 5.5')
})

test('a stale snapshot is not drawn as live', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  harness(on, { snapshot: { text: snapshotText(NOW) } })
  await start($)
  await clock.advance(STALE_MS + 2000)
  const ui = await $.ui.mount(SESSIONS_PANE)
  expect(await ui.find({ type: 'Text', text: /waiting for the qflow daemon/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'draft release notes' })).toBeUndefined()
  await ui.unmount()
})

test('a snapshot without a row for this session stays plain', async ($, on) => {
  mock.clock(on, { now: NOW })
  const { statuses } = harness(on, { id: 'not-in-snapshot', tokens: 160_000, snapshot: { text: snapshotText(NOW) } })
  await start($)
  expect(statuses.at(-1)).toBe('160k/1M · Opus 5.5')
})

test('a stale snapshot drops the tier back to plain', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const { statuses } = harness(on, { id: OWN, tokens: 160_000, snapshot: { text: snapshotText(NOW) } })
  await start($)
  expect(statuses.at(-1)).toBe('🔴 160k/1M · Opus 5.5')
  await clock.advance(STALE_MS + 2000)
  expect(statuses.at(-1)).toBe('160k/1M · Opus 5.5')
})

test('once the desktop client leaves, a new snapshot does not bring the status back', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const snapshot = { text: snapshotText(NOW) }
  const opts: HarnessOpts = { id: OWN, tokens: 160_000, snapshot }
  const { statuses } = harness(on, opts)
  await start($)
  opts.surfaces = ['terminal']
  await $.session.measure({ context: { tokens: 170_000, window: 1_000_000 }, rateLimits: [], changed: ['context'] })
  expect(statuses.at(-1)).toBeUndefined()
  snapshot.text = snapshotText(NOW + 2000)
  await clock.advance(2000)
  expect(statuses.at(-1)).toBeUndefined()
})

test('the band takes the tier color once the snapshot names it', async ($, on) => {
  mock.clock(on, { now: NOW })
  harness(on, { id: OWN, tokens: 160_000, snapshot: { text: snapshotText(NOW) } })
  await start($)
  const band = await $.ui.mount(BAND)
  expect((await band.find({ type: 'Svg' }))?.props?.source).toContain('#f38ba8')
  await band.unmount()
})
