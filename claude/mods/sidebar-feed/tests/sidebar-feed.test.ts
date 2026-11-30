import { expect, mock, test, type Engine } from 'claude-code/testing'
import type { ModelCompleteResult, On, ToolCallResult } from 'claude-code'
import golden from './session-golden.ts'
import { authKind, cleanTitle, endsWithQuestion, isReplyNotTitle, isSynthetic, stateRoot, titlePrompt, toolTarget, urlOnlyTitle, waitingOn } from '../hooks/register.tsx'

const SID = 'sess-1'
const FILE = `/state/session/${SID}.json`

function harness(on: On, pane: string | null = '%7', runTool: () => ToolCallResult | Promise<ToolCallResult> = () => ({ result: 'ok' }), sid: string | (() => string) = SID, env: Record<string, string> = {}) {
  const where = { cwd: '/work' }
  const clock = mock.clock(on, { now: 1000 })
  mock.env(on, { TMUX_SIDEBAR_STATE_DIR: '/state', HOME: '/home/q', ...(pane ? { TMUX_PANE: pane } : {}), ...env })
  const files = new Map<string, string>()
  on('fs.write', ($, e) => {
    files.set(e.path, e.text)
    return { value: undefined }
  })
  on('session.id', () => ({ value: typeof sid === 'function' ? sid() : sid }))
  on('session.surfaces', () => ({ value: ['terminal'] }))
  on('session.start', () => ({ cwd: '/work' }))
  on('session.end', ($, e) => ({ sessionId: e.sessionId }))
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('tool.call', runTool)
  on('turn.complete', () => ({ text: '' }))
  on('prompt.submit', ($, e) => ({ text: e.text }))
  on('session.cwd', () => ({ value: where.cwd }))
  on('fs.exists', ($, e) => ({ value: files.has(e.path) }))
  on('fs.read', ($, e) => ({ value: files.get(e.path) ?? '' }))
  const read = () => JSON.parse(files.get(FILE) ?? 'null')
  return { files, read, clock, where }
}

function typed($: Engine, text: string, kind: 'composer' | 'scheduled-trigger' = 'composer') {
  return $.prompt.submit({ text, wait: false, origin: { kind } })
}


const USAGE = { input_tokens: 50, output_tokens: 8, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }

function titleModel(on: On, history: { role: 'user' | 'assistant'; text: string }[] = []) {
  const asks: { prompt: string; answer: (r: ModelCompleteResult) => void }[] = []
  on('session.messages', () => ({ value: history.map(m => ({ ...m, toolUses: [] })) }))
  on('model.complete', ($, e) => new Promise<{ value: ModelCompleteResult }>(resolve => {
    asks.push({ prompt: e.prompt, answer: r => resolve({ value: r }) })
  }))
  return asks
}

function clearable(on: On) {
  const ids = { sid: 'sess-0' }
  const h = harness(on, '%7', () => ({ result: 'ok' }), () => ids.sid)
  const clear = async ($: Engine, next: string) => {
    await $.session.end({ reason: 'clear', sessionId: ids.sid, resume: { id: ids.sid } })
    ids.sid = next
  }
  const cleared = async ($: Engine) => {
    await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
    await clear($, SID)
  }
  return { ...h, clear, cleared }
}

test('a turn moves the feed from idle to running and back', async ($, on) => {
  const { read } = harness(on)

  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  expect(read()).toMatchObject({ sessionId: SID, paneId: '%7', cwd: '/work', status: 'idle' })

  await $.turn.start({ text: 'go', turnId: 't1' })
  expect(read()).toMatchObject({ status: 'running', asked: false })

  await $.tool.call({ tool: 'Bash', command: 'go test ./...\necho done' })
  expect(read().tool).toEqual({ name: 'Bash', target: 'go test ./...', subagentType: '' })

  await $.turn.complete({ turnId: 't1', answer: 'Two ways. Which one do you want?', durationMs: 5, isAborted: false, reason: 'answer' })
  expect(read()).toMatchObject({ status: 'idle', asked: true, tool: null })
})

test('a question marks needs-input until the person answers', async ($, on) => {
  let statusDuringQuestion = ''
  const { read } = harness(on, '%7', () => {
    statusDuringQuestion = read().status
    return { result: 'ok' }
  })

  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await $.turn.start({ text: 'go', turnId: 't1' })
  await $.tool.call({ tool: 'AskUserQuestion', questions: [{ question: 'Which one?', header: 'Pick', options: [], multiSelect: false }] })
  expect(statusDuringQuestion).toBe('needs-input')
  expect(read().status).toBe('running')
})

test('an Agent call carries its subagent type', async ($, on) => {
  const { read } = harness(on)

  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await $.turn.start({ text: 'go', turnId: 't1' })
  await $.tool.call({ tool: 'Agent', description: 'find the reader', prompt: 'look', subagent_type: 'Explore' })
  expect(read().tool).toEqual({ name: 'Agent', target: 'find the reader', subagentType: 'Explore' })
})

test('a background shell or monitor records what the session waits on, a foreground shell does not', () => {
  expect(waitingOn('Bash', { command: 'qflow gh-wait 123', description: 'Wait for PR #123 approval', run_in_background: true })).toBe('Wait for PR #123 approval')
  expect(waitingOn('Monitor', { command: 'tail -f log' })).toBe('tail -f log')
  expect(waitingOn('Bash', { command: 'ls', description: 'List files' })).toBeNull()
  expect(waitingOn('Read', { file_path: '/a' })).toBeNull()
})

test('the waiting text outlives the turn and the next background call replaces it', async ($, on) => {
  const { read } = harness(on)

  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await $.turn.start({ text: 'go', turnId: 't1' })
  await $.tool.call({ tool: 'Bash', command: 'qflow gh-wait 123', description: 'Wait for PR #123 approval', run_in_background: true })
  await $.tool.call({ tool: 'Bash', command: 'ls', description: 'List files' })
  await $.turn.complete({ turnId: 't1', answer: 'Waiting.', durationMs: 5, isAborted: false, reason: 'answer' })
  expect(read().waitingOn).toBe('Wait for PR #123 approval')

  await $.turn.start({ text: 'go', turnId: 't2' })
  await $.tool.call({ tool: 'Monitor', command: 'tail -f ci.log', description: 'Watch CI log' })
  expect(read().waitingOn).toBe('Watch CI log')
})

test('a denied or failed background call leaves the waiting text alone', async ($, on) => {
  const answers: ToolCallResult[] = [{ result: 'started' }, { deny: 'no' }, { result: 'boom', isError: true }]
  const { read } = harness(on, '%7', () => answers.shift() ?? { result: 'ok' })

  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await $.turn.start({ text: 'go', turnId: 't1' })
  await $.tool.call({ tool: 'Bash', command: 'qflow gh-wait 123', description: 'Wait for PR #123 approval', run_in_background: true })
  await $.tool.call({ tool: 'Bash', command: 'make build', description: 'Build', run_in_background: true })
  await $.tool.call({ tool: 'Monitor', command: 'tail -f x', description: 'Watch x' })
  expect(read().waitingOn).toBe('Wait for PR #123 approval')
})

test('a subagent background shell leaves the waiting text alone', async ($, on) => {
  const { read } = harness(on)

  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await $.turn.start({ text: 'go', turnId: 't1' })
  await $.tool.call({ tool: 'Bash', command: 'sleep 9', description: 'Nap', run_in_background: true, agentId: 'a1' })
  expect(read().waitingOn).toBe('')
})

test('a main loop step publishes its model and effort, a subagent step does not', async ($, on) => {
  const { read } = harness(on)
  on('turn.step', async function* ($, e) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: null }
  })
  const drain = async (step: { turnId: string; index: number; model: string; effort?: 'high' | number; messageCount: number; agentId?: string }) => {
    for await (const _ of $.turn.step(step)) void _
  }

  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await $.turn.start({ text: 'go', turnId: 't1' })
  await drain({ turnId: 't1', index: 0, model: 'claude-opus-5-5', effort: 'high', messageCount: 1 })
  expect(read()).toMatchObject({ model: 'claude-opus-5-5', effort: 'high' })

  await drain({ turnId: 't2', index: 0, model: 'claude-haiku-4-5', messageCount: 1, agentId: 'a1' })
  expect(read()).toMatchObject({ model: 'claude-opus-5-5', effort: 'high' })

  await drain({ turnId: 't1', index: 1, model: 'claude-opus-5-5', effort: 2048, messageCount: 3 })
  expect(read()).toMatchObject({ model: 'claude-opus-5-5', effort: '' })
})

test('a turn ending picks up a cwd change', async ($, on) => {
  const { read, where } = harness(on)

  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await $.turn.start({ text: 'go', turnId: 't1' })
  where.cwd = '/work/worktree/a'
  await $.turn.complete({ turnId: 't1', answer: 'Done.', durationMs: 5, isAborted: false, reason: 'answer' })
  expect(read().cwd).toBe('/work/worktree/a')
})

test('a session outside tmux writes no file', async ($, on) => {
  const { files } = harness(on, null)

  await $.session.start({ surface: null, isInteractive: false, cwd: '/work' })
  await $.turn.start({ text: 'go', turnId: 't1' })
  await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(files.size).toBe(0)
})

test('an interactive terminal session outside tmux writes no file', async ($, on) => {
  const { files } = harness(on, null)

  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await $.turn.start({ text: 'go', turnId: 't1' })
  expect(files.size).toBe(0)
})

test('a session in a herdr terminal outside tmux writes its file with the terminal id', async ($, on) => {
  const { read } = harness(on, null, () => ({ result: 'ok' }), SID, { HC_TERMINAL_ID: 't7' })

  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  expect(read()).toMatchObject({ sessionId: SID, paneId: '', hcTerminal: 't7', status: 'idle' })
  await $.turn.start({ text: 'go', turnId: 't1' })
  expect(read()).toMatchObject({ hcTerminal: 't7', status: 'running' })
})

test('a desktop session writes its file once the app attaches', async ($, on) => {
  const { files, read } = harness(on, null)
  on('session.attach', ($, e) => ({ clientId: e.clientId }))

  await $.session.start({ surface: null, isInteractive: false, cwd: '/work' })
  expect(files.size).toBe(0)
  await $.session.attach({ surface: 'desktop', clientId: 'desktop:default' })
  expect(read()).toMatchObject({ sessionId: SID, paneId: '', surface: 'desktop', cwd: '/work', status: 'idle' })

  await $.turn.start({ text: 'go', turnId: 't1' })
  expect(read()).toMatchObject({ surface: 'desktop', status: 'running' })
})

test('a resumed desktop session keeps the title its feed file holds', async ($, on) => {
  const { files, read } = harness(on, null)
  on('session.attach', ($, e) => ({ clientId: e.clientId }))
  files.set(FILE, JSON.stringify({ sessionId: SID, title: 'Draft release notes' }))

  await $.session.start({ surface: null, isInteractive: false, cwd: '/work' })
  await $.session.attach({ surface: 'desktop', clientId: 'desktop:default' })
  expect(read()).toMatchObject({ sessionId: SID, surface: 'desktop', title: 'Draft release notes' })
})

test('a subagent turn ending leaves the main turn running', async ($, on) => {
  const { read } = harness(on)

  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await $.turn.start({ text: 'go', turnId: 't1' })
  await $.turn.complete({ turnId: 't2', agentId: 'a1', answer: 'done', durationMs: 5, isAborted: false, reason: 'answer' })
  expect(read().status).toBe('running')
})

test('a background subagent tool call leaves an idle session idle', async ($, on) => {
  const { read } = harness(on)

  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await $.turn.start({ text: 'go', turnId: 't1' })
  await $.turn.complete({ turnId: 't1', answer: 'Started it.', durationMs: 5, isAborted: false, reason: 'answer' })
  const subagentCall = { tool: 'Bash' as const, command: 'sleep 60', agentId: 'a1' }
  await $.tool.call(subagentCall)
  expect(read()).toMatchObject({ status: 'idle', tool: { name: 'Bash', target: 'sleep 60' } })
})

test('a subagent tool call during a question keeps the question on the card', async ($, on) => {
  let answer: (() => void) | null = null
  const { read } = harness(on, '%7', () => {
    if (answer) return { result: 'ok' }
    return new Promise<ToolCallResult>(resolve => { answer = () => resolve({ result: 'ok' }) })
  })

  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await $.turn.start({ text: 'go', turnId: 't1' })
  const question = $.tool.call({ tool: 'AskUserQuestion', questions: [{ question: 'Which one?', header: 'Pick', options: [], multiSelect: false }] })
  while (!answer) await Promise.resolve()
  const subagentCall = { tool: 'Read' as const, file_path: '/work/a.go', agentId: 'a1' }
  await $.tool.call(subagentCall)
  expect(read()).toMatchObject({ status: 'needs-input', tool: { name: 'AskUserQuestion', target: 'Which one?' } })

  answer!()
  await question
  expect(read().status).toBe('running')
})

test('an aborted turn is never asked', async ($, on) => {
  const { read } = harness(on)

  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await $.turn.start({ text: 'go', turnId: 't1' })
  await $.turn.complete({ turnId: 't1', answer: 'Should I continue?', durationMs: 5, isAborted: true, reason: 'aborted' })
  expect(read()).toMatchObject({ status: 'idle', asked: false })
})

test('a user prompt gets a model title, with the prompt shown until it arrives', async ($, on) => {
  const { files, read, clock, cleared } = clearable(on)
  const asks = titleModel(on, [
    { role: 'user', text: 'fix the footer' },
    { role: 'assistant', text: 'done' },
    { role: 'user', text: '<task-notification>x</task-notification>' },
  ])

  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await $.turn.start({ text: 'go', turnId: 't1' })
  await cleared($)
  expect(read()).toBeNull()

  await typed($, 'now the\nheader too')
  expect(read().title).toBe('now the header too')
  expect(asks[0]?.prompt).toBe('<recent>fix the footer</recent>\n<newest>now the header too</newest>')

  asks[0]?.answer({ isAnswered: true, text: '"Fix sidebar header."\n', usage: USAGE })
  await clock.settle()
  expect(read().title).toBe('Fix sidebar header')

  const log = (files.get(`/state/title-log/${SID}.jsonl`) ?? '').trim().split('\n').map(l => JSON.parse(l))
  expect(log).toEqual([{ at: 1000, ms: 0, in: 50, out: 8, cacheRead: 0, cacheWrite: 0, reason: '', status: null }])
})

test('a newer prompt wins over a slow older title call', async ($, on) => {
  const { read, clock, cleared } = clearable(on)
  const asks = titleModel(on)

  await cleared($)
  await typed($, 'first task')
  await typed($, 'second task')
  asks[1]?.answer({ isAnswered: true, text: 'Second title', usage: USAGE })
  await clock.settle()
  asks[0]?.answer({ isAnswered: true, text: 'First title', usage: USAGE })
  await clock.settle()
  expect(read().title).toBe('Second title')
})

test('a title answered after /clear never reaches the new session', async ($, on) => {
  const { files, read, clock, cleared, clear } = clearable(on)
  const asks = titleModel(on)

  await cleared($)
  await typed($, 'first task')
  await clear($, 'sess-2')
  asks[0]?.answer({ isAnswered: true, text: 'First title', usage: USAGE })
  await clock.settle()
  expect(read()).toMatchObject({ status: 'ended', title: 'first task' })
  expect(files.has('/state/session/sess-2.json')).toBe(false)
})

test('a new session id starts its feed file without the old session numbers', async ($, on) => {
  let sid = SID
  const { files, read } = harness(on, '%7', () => ({ result: 'ok' }), () => sid, { CLAUDE_CODE_USE_BEDROCK: '1' })
  on('session.measure', ($, e) => ({ changed: e.changed }))
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await $.session.measure({ context: { percent: 27, tokens: 271612, window: 1000000 }, rateLimits: [], cost: { usd: 23.89 }, changed: ['context', 'cost'] })
  expect(read()).toMatchObject({ context: { percent: 27, window: 1000000 }, costUsd: 23.89 })

  await $.session.end({ reason: 'clear', sessionId: SID, resume: { id: SID } })
  sid = 'sess-2'
  await $.turn.start({ text: 'go', turnId: 't1' })
  expect(JSON.parse(files.get('/state/session/sess-2.json') ?? 'null')).toMatchObject({
    sessionId: 'sess-2',
    paneId: '%7',
    cwd: '/work',
    auth: 'bedrock',
    context: null,
    costUsd: null,
    title: '',
  })
})

test('a measurement carries the time it was taken', async ($, on) => {
  const { read, clock } = harness(on)
  on('session.measure', ($, e) => ({ changed: e.changed }))
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  expect(read().measuredAt).toBeNull()

  await clock.advance(500)
  await $.session.measure({ context: { percent: 27, tokens: 271612, window: 1000000 }, rateLimits: [], cost: { usd: 23.89 }, changed: ['context', 'cost'] })
  await clock.advance(500)
  await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(read()).toMatchObject({ measuredAt: 1500, updatedAt: 2000 })
})

test('a resume opens the resumed session with its saved title at the next prompt', async ($, on) => {
  let sid = SID
  const { files, clock } = harness(on, '%7', () => ({ result: 'ok' }), () => sid)
  const asks = titleModel(on)
  const resumed = () => JSON.parse(files.get('/state/session/sess-b.json') ?? 'null')
  files.set('/state/session/sess-b.json', JSON.stringify({ title: 'Audit Go memory profile' }))

  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await $.session.end({ reason: 'resume', sessionId: SID, resume: { id: SID } })
  sid = 'sess-b'
  await typed($, 'continue the audit')
  expect(resumed()).toMatchObject({ sessionId: 'sess-b', paneId: '%7', status: 'idle', title: 'Audit Go memory profile' })
  await $.turn.start({ text: 'continue the audit', turnId: 't1' })
  asks[0]?.answer({ isAnswered: true, text: 'Continue memory audit', usage: USAGE })
  await clock.settle()
  expect(resumed()).toMatchObject({ status: 'running', title: 'Continue memory audit' })
})

test('/clear ends the old feed and the next turn opens the new session', async ($, on) => {
  let sid = SID
  const { files, read, where } = harness(on, '%7', () => ({ result: 'ok' }), () => sid)

  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await $.session.end({ reason: 'clear', sessionId: SID, resume: { id: SID } })
  sid = 'sess-b'
  expect(read()).toMatchObject({ status: 'ended' })
  expect(files.has('/state/session/sess-b.json')).toBe(false)

  where.cwd = '/work/x'
  await $.turn.start({ text: 'go', turnId: 't1' })
  expect(read()).toMatchObject({ status: 'ended', cwd: '/work' })
  expect(JSON.parse(files.get('/state/session/sess-b.json') ?? 'null')).toMatchObject({ status: 'running', cwd: '/work/x', title: '' })
})

test('an ended session stays ended when its turn completes late', async ($, on) => {
  const { read } = harness(on)

  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await $.turn.start({ text: 'go', turnId: 't1' })
  await $.session.end({ reason: 'prompt_input_exit', sessionId: SID, resume: { id: SID } })
  await $.turn.complete({ turnId: 't1', answer: 'Should I continue?', durationMs: 5, isAborted: true, reason: 'aborted' })
  expect(read().status).toBe('ended')
})

test('a publish held on the clock keeps what a later publish wrote', async ($, on) => {
  const files = new Map<string, string>()
  const held: (() => void)[] = []
  let isHeld = false
  on('clock.now', () => (isHeld ? new Promise<{ value: number }>(resolve => { held.push(() => resolve({ value: 1000 })) }) : { value: 1000 }))
  mock.env(on, { TMUX_SIDEBAR_STATE_DIR: '/state', TMUX_PANE: '%7', HOME: '/home/q' })
  on('fs.write', ($, e) => {
    files.set(e.path, e.text)
    return { value: undefined }
  })
  on('fs.exists', () => ({ value: false }))
  on('session.id', () => ({ value: SID }))
  on('session.surfaces', () => ({ value: ['terminal'] }))
  on('session.start', () => ({ cwd: '/work' }))
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('session.cwd', () => ({ value: '/work' }))
  on('turn.step', async function* ($, e) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: null }
  })
  const drain = async () => {
    for await (const _ of $.turn.step({ turnId: 't1', index: 0, model: 'claude-opus-5-5', messageCount: 1 })) void _
  }

  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await $.turn.start({ text: 'go', turnId: 't1' })
  isHeld = true
  const step = drain()
  while (held.length === 0) await Promise.resolve()
  isHeld = false
  await $.turn.complete({ turnId: 't1', answer: 'Done.', durationMs: 5, isAborted: false, reason: 'answer' })
  held[0]?.()
  await step
  expect(JSON.parse(files.get(FILE) ?? 'null')).toMatchObject({ status: 'idle', model: 'claude-opus-5-5' })
})

test('a failed title call keeps the title and logs the reason', async ($, on) => {
  const { files, read, clock, cleared } = clearable(on)
  const asks = titleModel(on)
  const logLines = () => (files.get(`/state/title-log/${SID}.jsonl`) ?? '').trim().split('\n').filter(l => l !== '')

  await cleared($)
  await typed($, 'first task')
  asks[0]?.answer({ isAnswered: true, text: 'First title', usage: USAGE })
  await clock.settle()

  const before = logLines().length
  await typed($, 'second task')
  expect(read().title).toBe('First title')
  asks[1]?.answer({ isAnswered: false, reason: 'api-error', status: 529, error: 'overloaded', usage: { ...USAGE, input_tokens: 0, output_tokens: 0 } })
  await clock.settle()
  expect(read().title).toBe('First title')
  expect(JSON.parse(logLines().at(-1) ?? '{}')).toMatchObject({ reason: 'api-error', status: 529, in: 0, out: 0 })
})

test('injected and URL-only prompts never reach the model', async ($, on) => {
  const { read, cleared } = clearable(on)
  const asks = titleModel(on)

  await cleared($)
  await typed($, 'wake up', 'scheduled-trigger')
  await typed($, '<task-notification>done</task-notification>')
  expect(read()).toBeNull()

  await typed($, ' https://github.com/a/b/pull/12 ')
  expect(read().title).toBe('GitHub PR')
  expect(asks.length).toBe(0)
})

test('a resumed session starts with the title its feed file holds', async ($, on) => {
  const { files, read } = harness(on, '%7', () => ({ result: 'ok' }), 'sess-resumed')
  files.set('/state/session/sess-resumed.json', JSON.stringify({ title: 'Audit Go memory profile' }))

  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  expect(JSON.parse(files.get('/state/session/sess-resumed.json') ?? 'null')).toMatchObject({ sessionId: 'sess-resumed', title: 'Audit Go memory profile' })
  expect(read()).toBe(null)
})

test('urlOnlyTitle names known hosts and ignores prose', () => {
  const cases: { name: string; prompt: string; want: string }[] = [
    { name: 'slack', prompt: 'https://acme.slack.com/archives/C1/p2', want: 'Slack thread' },
    { name: 'github issue', prompt: 'https://github.com/a/b/issues/3', want: 'GitHub issue' },
    { name: 'github other', prompt: 'https://github.com/a/b', want: 'GitHub link' },
    { name: 'linear', prompt: 'https://linear.app/x/issue/ABC-1', want: 'Linear ticket' },
    { name: 'notion', prompt: 'https://www.notion.so/page', want: 'Notion page' },
    { name: 'other host', prompt: 'http://www.example.com:8080/a?b=1', want: 'Open Example link' },
    { name: 'url inside prose', prompt: 'read https://github.com/a/b', want: '' },
    { name: 'plain prompt', prompt: 'fix the bug', want: '' },
  ]
  for (const c of cases) expect({ name: c.name, got: urlOnlyTitle(c.prompt) }).toEqual({ name: c.name, got: c.want })
})

test('cleanTitle keeps one bare line of at most 60 chars', () => {
  expect(cleanTitle('"Fix sidebar footer bug".')).toBe('Fix sidebar footer bug')
  expect(cleanTitle('\nDraft release notes\nExtra line')).toBe('Draft release notes')
  expect(cleanTitle('x'.repeat(80)).length).toBe(60)
  expect(cleanTitle('  ')).toBe('')
})

test('titlePrompt sends the last three real user messages', () => {
  const history = [
    { role: 'user', text: 'one' },
    { role: 'user', text: 'two' },
    { role: 'assistant', text: 'answer' },
    { role: 'user', text: '' },
    { role: 'user', text: '<system-reminder>x</system-reminder>' },
    { role: 'user', text: ' three ' },
    { role: 'user', text: 'four' },
  ]
  expect(titlePrompt(history, 'five')).toBe('<recent>two | three | four</recent>\n<newest>five</newest>')
  expect(titlePrompt([], 'five')).toBe('<recent>(none)</recent>\n<newest>five</newest>')
  expect(isSynthetic('  <local-command-stdout>')).toBe(true)
})

test('titlePrompt names a bare link in the recent messages', () => {
  const history = [{ role: 'user', text: 'https://acme.slack.com/archives/C1/p1' }]
  expect(titlePrompt(history, 'can we fix this?')).toBe('<recent>Slack thread</recent>\n<newest>can we fix this?</newest>')
})

test('isReplyNotTitle tells a model reply from a title', () => {
  const cases = [
    { text: 'Fix sidebar footer bug', want: false },
    { text: 'Investigate Slack thread issue', want: false },
    { text: 'Identify S6 S8 S9 codes', want: false },
    { text: 'I/O benchmark for feed reads', want: false },
    { text: 'No-op the stale reaper', want: false },
    { text: "I don't have access to external links or Slack messages. To", want: true },
    { text: "I'm unable to open that link", want: true },
    { text: 'Sorry, which bug', want: true },
    { text: 'Sure, here is a title', want: true },
    { text: 'one two three four five six seven eight nine', want: true },
  ]
  for (const c of cases) expect({ text: c.text, got: isReplyNotTitle(c.text) }).toEqual({ text: c.text, got: c.want })
})

test('a model reply in place of a title keeps the title shown before it', async ($, on) => {
  const { read, clock, cleared } = clearable(on)
  const asks = titleModel(on)

  await cleared($)
  await typed($, 'can we fix this?')
  asks[0]?.answer({ isAnswered: true, text: "I don't have access to external links or Slack messages. To help", usage: USAGE })
  await clock.settle()
  expect(read().title).toBe('can we fix this?')
})

test('endsWithQuestion matches the status hook heuristic', () => {
  const cases: { name: string; text: string; want: boolean }[] = [
    { name: 'trailing question mark', text: 'Fixed it. Ship now?', want: true },
    { name: 'question starter without mark', text: 'Done. Want me to push', want: true },
    { name: 'polite follow-up', text: 'Done. Let me know if you need more?', want: false },
    { name: 'plain statement', text: 'Fixed the import.', want: false },
    { name: 'empty', text: '', want: false },
  ]
  for (const c of cases) expect({ name: c.name, got: endsWithQuestion(c.text) }).toEqual({ name: c.name, got: c.want })
})

test('toolTarget picks the first useful field and truncates', () => {
  expect(toolTarget({ file_path: '/a/b.go', command: 'ls' })).toBe('/a/b.go')
  expect(toolTarget({ pattern: '  ' , query: 'mods api' })).toBe('mods api')
  expect(toolTarget({ questions: [{ question: 'Red or blue?', options: [] }] })).toBe('Red or blue?')
  expect(toolTarget({})).toBe('')
  expect(toolTarget({ command: 'x'.repeat(200) }).length).toBe(120)
})

test('stateRoot follows the sidebar state dir convention', () => {
  expect(stateRoot('/s', '/x', '/h')).toBe('/s')
  expect(stateRoot(undefined, '/x', '/h')).toBe('/x/tmux-sidebar')
  expect(stateRoot(undefined, undefined, '/h')).toBe('/h/.local/state/tmux-sidebar')
})

test('authKind names the override in the session env, never its value', () => {
  expect(authKind('1', '1', 'sk-x', undefined)).toBe('bedrock')
  expect(authKind('0', 'true', 'sk-x', undefined)).toBe('vertex')
  expect(authKind(undefined, undefined, 'sk-x', undefined)).toBe('api')
  expect(authKind(undefined, undefined, '', 'tok')).toBe('api')
  expect(authKind('', '', '', '')).toBe('')
})

test('the session file carries v 1 and the auth kind', async ($, on) => {
  const { read } = harness(on, '%7', () => ({ result: 'ok' }), SID, { ANTHROPIC_API_KEY: 'sk-secret' })
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  expect(read()).toMatchObject({ v: 1, auth: 'api' })
  expect(JSON.stringify(read())).not.toContain('sk-secret')
})

test('the session file has the keys of the daemon golden file', async ($, on) => {
  const { read } = harness(on)
  on('session.measure', ($, e) => ({ changed: e.changed }))
  const keys = (o: object) => Object.keys(o).sort()
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  expect(keys(read())).toEqual(keys(golden))
  await $.tool.call({ tool: 'Agent', prompt: 'review', subagent_type: 'Explore' })
  expect(keys(read().tool)).toEqual(keys(golden.tool))
  await $.session.measure({ context: { percent: 27, tokens: 271612, window: 1000000 }, rateLimits: [], cost: { usd: 2 }, changed: ['context', 'cost'] })
  expect(keys(read().context)).toEqual(keys(golden.context))
})

test('a headless session gets no title and no model call', async ($, on) => {
  const { files, read, clock } = harness(on)
  const asks = titleModel(on)

  await $.session.start({ surface: null, isInteractive: false, cwd: '/work' })
  await typed($, 'review this diff')
  await $.turn.start({ text: 'go', turnId: 't1' })
  for (let i = 0; i < 6; i++) await $.tool.call({ tool: 'Bash', command: 'ls' })
  await $.turn.complete({ turnId: 't1', answer: 'Done.', durationMs: 5, isAborted: false, reason: 'answer' })
  await clock.settle()

  expect(read()).toBeNull()
  expect(asks).toEqual([])
})
