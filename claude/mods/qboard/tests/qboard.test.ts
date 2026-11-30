import { expect, mock, test, type Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

import type { Board } from '../types'
import { asksInChat, quietLine, isRelayPending, isViewerFile, filePaths, linkIcon, movesIn, pastedLinks, removedIn, targetParts, withHistory } from '../hooks/core'
import { DESKTOP_PANE_GOLDEN } from './desktop-pane-golden'
import { TERMINAL_PANE_GOLDEN } from './terminal-pane-golden'
import { PANEL_BOARD } from './panel-board.mjs'

const SID = 'sess-1'
const EMPTY_BOARD: Board = { session: '', next: 1, items: [] }
const fileOf = (sid: string) => `/home/q/.local/state/qboard/${sid}.json`
const FILE = fileOf(SID)

function harness(on: On, seed?: Board, opts: { sid?: string; env?: Record<string, string>; files?: Record<string, string>; mtimes?: Record<string, number>; statMtimes?: Record<string, number>; listedGone?: string[]; submitGate?: Promise<void>; writeGate?: Promise<void>; boardWriteGate?: Promise<void>; dropSubmit?: { reason?: string }; existsLog?: string[]; cwd?: { value: string } } = {}) {
  const files = new Map<string, string>(Object.entries(opts.files ?? {}))
  if (seed) files.set(FILE, JSON.stringify(seed))
  const seen: { text: string; context?: readonly string[] }[] = []
  const tried: string[] = []
  const env: Record<string, string> = { HOME: '/home/q', ...opts.env }
  const sid = { value: opts.sid ?? SID }
  const wipedKeys = new Set<string>()
  const wiped = {
    get value() {
      return wipedKeys.size > 0
    },
    set value(v: boolean) {
      if (v) ['board', 'queued'].forEach(k => wipedKeys.add(k))
      else wipedKeys.clear()
    },
  }
  on('env.get', ($, e) => ({ value: env[e.name] }))
  on('session.id', () => ({ value: sid.value }))
  on('session.cwd', () => ({ value: opts.cwd?.value ?? '/work' }))
  const panes = new Map<string, { isShown: boolean }>()
  const opens: { id: string; focus?: true }[] = []
  on('ui.panes', () => ({ value: [...panes].map(([id, p]) => ({ id, title: id, isShown: p.isShown, isFocused: false, isPlaced: p.isShown })) }))
  on('ui.open', ($, e) => {
    opens.push({ id: e.id, focus: e.focus })
    panes.set(e.id, { isShown: true })
    return { value: { isPlaced: true } }
  })
  on('ui.close', ($, e) => {
    panes.delete(e.id)
    return { value: undefined }
  })
  const opened: string[][] = []
  on('session.start', () => ({ cwd: '/work' }))
  on('session.end', ($, e) => ({ sessionId: e.sessionId }))
  on('state.get', async ($, e, next) => {
    const r = await next(e)
    if (!wipedKeys.has(e.key) || !r.value) return r
    return { value: { ...r.value, value: e.key === 'board' ? EMPTY_BOARD : {} } }
  })
  on('state.set', ($, e, next) => {
    wipedKeys.delete(e.key)
    return next(e)
  })
  on('tool.register', ($, e) => ({ value: { tool: `mcp__qboard__${e.name}` } }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  const stamps = new Map<string, number>()
  let stamp = 1
  const stats: string[] = []
  const writes: string[] = []
  const inFlight = new Map<string, number>()
  let overlaps = 0
  on('fs.write', async ($, e) => {
    writes.push(e.path)
    inFlight.set(e.path, (inFlight.get(e.path) ?? 0) + 1)
    if (inFlight.get(e.path)! > 1) overlaps++
    await (e.path.endsWith('.inbox.jsonl') ? opts.writeGate : opts.boardWriteGate)
    inFlight.set(e.path, inFlight.get(e.path)! - 1)
    files.set(e.path, e.text)
    stamps.set(e.path, ++stamp)
    return { value: undefined }
  })
  on('fs.stat', ($, e) => {
    stats.push(e.path)
    const text = files.get(e.path)
    if (text === undefined) throw new Error(`ENOENT: ${e.path}`)
    return { value: { kind: 'file' as const, size: text.length, mtimeMs: opts.statMtimes?.[e.path] ?? stamps.get(e.path) ?? 1, isLink: false } }
  })
  on('fs.exists', ($, e) => (opts.existsLog?.push(e.path), { value: files.has(e.path) || [...files.keys()].some(k => k.startsWith(`${e.path}/`)) }))
  on('fs.list', ($, e) => ({
    value: [...(opts.listedGone ?? []), ...files.keys()]
      .filter(k => k.startsWith(`${e.path}/`))
      .map(k => ({ name: k.slice(e.path.length + 1), kind: 'file' as const, size: 0, mtimeMs: opts.mtimes?.[k] ?? Date.now(), isLink: false })),
  }))
  on('process.run', ($, e) => {
    if (e.argv[0] === 'rm') files.delete(e.argv.at(-1)!)
    if (e.argv[0] === 'open') opened.push([...e.argv])
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('fs.read', ($, e) => {
    const text = files.get(e.path)
    if (text === undefined) throw new Error(`ENOENT: ${e.path}`)
    return { value: text }
  })
  on('turn.complete', ($, e) => ({ text: e.answer }))
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  const logs: string[] = []
  on('ui.log', ($, e) => (logs.push(e.text), { value: undefined }))
  const toasts: string[] = []
  on('ui.toast', ($, e) => (toasts.push(e.text), { value: undefined }))
  on('prompt.submit', async ($, e) => {
    tried.push(e.text)
    await opts.submitGate
    if (opts.dropSubmit?.reason) return { drop: opts.dropSubmit.reason }
    seen.push({ text: e.text, context: e.context })
    return { text: e.text, context: e.context }
  })
  const board = (id = SID) => JSON.parse(files.get(fileOf(id)) ?? 'null') as Board
  const put = (path: string, text: string) => {
    files.set(path, text)
    stamps.set(path, ++stamp)
  }
  return { board, seen, tried, sid, wiped, files, opened, panes, opens, stats, put, writes, logs, toasts, overlaps: () => overlaps }
}

const start = ($: Engine) => $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
const ask = ($: Engine, input: Record<string, unknown>) => $.tool.call({ tool: 'mcp__qboard__ask', ...input })
const link = ($: Engine, input: Record<string, unknown>) => $.tool.call({ tool: 'mcp__qboard__link', ...input })
const slash = ($: Engine, command: string) => $.command.run({ command, args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })
const type = ($: Engine, text: string) => $.prompt.submit({ text, wait: false, origin: { kind: 'composer' } })

test('ask gives increasing ids and saves the board', async ($, on) => {
  const { board } = harness(on)
  await start($)
  const first = await ask($, { text: 'Writer?', options: ['CLI', 'mod tool'], lean: 2 })
  const second = await ask($, { text: 'Pane layout?' })
  expect(first.result).toBe('Q1 is on the board. Options: Q1.1 CLI, Q1.2 mod tool. In chat write only "Q1 on board" and your lean.')
  expect(second.result).toBe('Q2 is on the board. In chat write only "Q2 on board" and your lean.')
  expect(board()).toMatchObject({ session: SID, next: 3, items: [{ id: 'Q1', lean: 2, status: 'open' }, { id: 'Q2', status: 'open' }] })
})

test('two asks at once never write the board file at the same time', async ($, on) => {
  const clock = mock.clock(on)
  let release!: () => void
  const { board, overlaps } = harness(on, undefined, { boardWriteGate: new Promise<void>(r => (release = r)) })
  await start($)
  const both = Promise.all([ask($, { text: 'Agents?' }), ask($, { text: 'Hooks?' })])
  await clock.settle()
  release()
  await both
  expect(overlaps()).toBe(0)
  expect(board().items.map(q => q.id)).toEqual(['Q1', 'Q2'])
})

test('ask refuses a lean outside the options', async ($, on) => {
  harness(on)
  await start($)
  const r = await ask($, { text: 'Writer?', options: ['CLI'], lean: 2 })
  expect(r).toMatchObject({ isError: true, text: 'qboard: lean must point at one of the options.' })
})

test('a resumed session keeps counting from the saved board', async ($, on) => {
  const { board } = harness(on, { session: SID, next: 7, items: [] })
  await start($)
  await ask($, { text: 'Kinds?' })
  expect(board().items[0]!.id).toBe('Q7')
})

test('an option answer marks the question and tells the model', async ($, on) => {
  const { board, seen } = harness(on)
  await start($)
  await ask($, { text: 'Writer?', options: ['CLI', 'mod tool'] })
  await type($, 'Q1 2')
  expect(board().items[0]).toMatchObject({ status: 'answered', answer: { option: 2 } })
  expect(seen.at(-1)!.context).toEqual(['qboard: Q1 "Writer?" answered: option 2 "mod tool".'])
})

test('one prompt answers several questions', async ($, on) => {
  const { board } = harness(on)
  await start($)
  await ask($, { text: 'A?', options: ['x', 'y'] })
  await ask($, { text: 'B?', options: ['x', 'y'] })
  await type($, 'Q1.2, Q2 1 and go')
  expect(board().items.map(q => q.status)).toEqual(['open', 'open'])
  await type($, 'Q1.2 and Q2 1')
  expect(board().items.map(q => q.answer?.option)).toEqual([2, 1])
})

test('an option pick followed by more words goes to claude, the pane label still answers', async ($, on) => {
  const { board, seen } = harness(on)
  await start($)
  await ask($, { text: 'A?', options: ['x', 'y', 'z'] })
  await ask($, { text: 'B?', options: ['Push both', 'Hold'] })
  await type($, 'Q1 2 looks risky, why not 3?')
  expect(board().items[0]).toMatchObject({ status: 'open', thread: [{ who: 'user', text: '2 looks risky, why not 3?' }] })
  expect(seen.at(-1)!.context![0]).toContain('qboard: the user wrote about Q1 "A?": "2 looks risky, why not 3?". The card is still open.')
  await type($, 'Q2 2 (Hold)')
  expect(board().items[1]).toMatchObject({ status: 'answered', answer: { option: 2 } })
  await type($, 'not Q1 3')
  expect(board().items[0]).toMatchObject({ status: 'open' })
  expect(seen.at(-1)!.context).toBeUndefined()
  await type($, 'Q1 3 is fine, Q2 1')
  expect(board().items[0]).toMatchObject({ status: 'open' })
  expect(board().items[0]!.thread).toHaveLength(2)
  expect(seen.at(-1)!.context).toEqual([
    expect.stringMatching(/^qboard: Q2 is already answered: option 2 "Hold" at \S+Z\. Left unchanged\. If the user meant to change the answer, call mcp__qboard__answer\.$/),
    expect.stringContaining('qboard: the user wrote about Q1 "A?": "3 is fine, Q2 1".'),
  ])
  await type($, 'Q1 3.')
  expect(board().items[0]).toMatchObject({ status: 'answered', answer: { option: 3 } })
})

test('a bare number answers the oldest open question', async ($, on) => {
  const { board, seen } = harness(on)
  await start($)
  await ask($, { text: 'A?', options: ['x', 'y'] })
  await ask($, { text: 'B?', options: ['x', 'y'] })
  await type($, 'Q1 1')
  await type($, '2')
  expect(board().items[1]).toMatchObject({ status: 'answered', answer: { option: 2 } })
  expect(seen.at(-1)!.context![0]).toContain('bare "2" read as the oldest open question')
})

test('free text after an id goes to claude and leaves the card open', async ($, on) => {
  const { board, seen } = harness(on)
  await start($)
  await ask($, { text: 'Pane layout?' })
  await type($, 'Q1 dock right, band on top')
  expect(board().items[0]).toMatchObject({ status: 'open', thread: [{ who: 'user', text: 'dock right, band on top' }] })
  expect(board().items[0]!.answer).toBeUndefined()
  expect(seen.at(-1)!.context).toEqual([
    'qboard: the user wrote about Q1 "Pane layout?": "dock right, band on top". The card is still open. If it answers Q1, record it with mcp__qboard__answer (option if it names one, else text); if it asks about Q1, reply with mcp__qboard__explain; if it changes the question, use mcp__qboard__edit.',
  ])
  await $.tool.call({ tool: 'mcp__qboard__answer', id: 'Q1', text: 'dock right, band on top' })
  expect(board().items[0]).toMatchObject({ status: 'answered', answer: { text: 'dock right, band on top' } })
})

test('option refs and a bare digit still answer, a ? line is still a follow-up', async ($, on) => {
  const { board, seen } = harness(on)
  await start($)
  await ask($, { text: 'A?', options: ['x', 'y'] })
  await ask($, { text: 'B?', options: ['x', 'y'] })
  await ask($, { text: 'C?', options: ['x', 'y'] })
  await type($, 'Q7 ? why')
  expect(seen.at(-1)!.context![0]).toContain('Q7 is not on the board')
  await type($, 'Q3 ? why')
  expect(board().items[2]).toMatchObject({ status: 'open', thread: [{ who: 'user', text: 'why' }] })
  expect(seen.at(-1)!.context![0]).toContain('the user asks about Q3')
  await type($, 'Q2 2')
  await type($, '1')
  expect(board().items.map(q => q.answer?.option)).toEqual([1, 2, undefined])
})

test('an unknown id is reported, an ordinary prompt passes untouched', async ($, on) => {
  const { seen } = harness(on)
  await start($)
  await ask($, { text: 'A?', options: ['x', 'y'] })
  await type($, 'Q9 1')
  expect(seen.at(-1)!.context).toEqual(['qboard: Q9 is not on the board.'])
  await type($, 'run the tests please')
  expect(seen.at(-1)!.context).toBeUndefined()
})

test('close takes a question off and a closed one cannot be answered', async ($, on) => {
  const { board, seen } = harness(on)
  await start($)
  await ask($, { text: 'A?', options: ['x', 'y'] })
  await ask($, { text: 'B?', options: ['x', 'y'] })
  const r = await $.tool.call({ tool: 'mcp__qboard__close', id: 'Q1', reason: 'moot' })
  expect(r.result).toBe('Q1 closed.')
  await type($, 'Q1 1')
  expect(board().items[0]).toMatchObject({ status: 'closed', closed: { reason: 'moot' } })
  expect(seen.at(-1)!.context).toEqual(['qboard: Q1 is closed, left unchanged.'])
})

test('a question that starts with an id stays open and reaches claude whole', async ($, on) => {
  const { board, seen } = harness(on)
  await start($)
  await ask($, { text: 'A?', options: ['x', 'y'] })
  await ask($, { text: 'B?', options: ['x', 'y'] })
  await type($, 'Q2 well, might qboard just send a noti to the model?\nit is resolved?')
  expect(board().items[1]).toMatchObject({ status: 'open' })
  expect(seen.at(-1)!.context![0]).toContain('"well, might qboard just send a noti to the model?\nit is resolved?". The card is still open.')
})

test('claude marks a loosely typed answer with the answer tool', async ($, on) => {
  const { board, seen } = harness(on)
  await start($)
  await ask($, { text: 'A?', options: ['x', 'y'] })
  await type($, 'q 1 .2')
  expect(seen.at(-1)!.context).toBeUndefined()
  const r = await $.tool.call({ tool: 'mcp__qboard__answer', id: 'Q1', option: 2 })
  expect(r.result).toBe('Q1 answered: option 2 "y".')
  expect(board().items[0]).toMatchObject({ status: 'answered', answer: { option: 2 } })
  const bad = await $.tool.call({ tool: 'mcp__qboard__answer', id: 'Q1', option: 3 })
  expect(bad).toMatchObject({ isError: true, text: 'qboard: Q1 has no option 3.' })
})

const PASTED = `ABC-101 is done and checked: #74 merged as 1a2b3c4d, it is on master, and the tracker says Done. The flaky parser test is fixed. The comment-warn hook fired on the rebase, which pulled in other people's code, so those are not my comments.

Now 2 followers are live, ABC-102 and ABC-103, so 3 spots are free.

Q3. Which tickets start now?
- Q3.1 ABC-104 + ABC-105
- Q3.2 ABC-104 only
- Q3.3 ABC-104 + ABC-106
- Q3.4 None now

Lean Q3.1. Reason: few PRs are open now, which is the right time for the big ABC-105 refactor. ABC-104 is small and touches only a script. ABC-106 can wait and go out with the next release, so the release notes change once.

✻ Churned for 34s · done 12:13 AM

❯ you should explain each ticket => then ask me should we do it... => at least explain few lines
  i mean i do not know which ticket just by the number...
  => save this to rules
=> btw, => this is a good usecase we should note somewhere`

async function threeQuestions($: Engine) {
  await ask($, { text: 'A?', options: ['x', 'y'] })
  await ask($, { text: 'B?', options: ['x', 'y'] })
  await ask($, { text: 'Push?', options: ['Push both', 'Push qflow only', 'Hold', 'Later'] })
}

test('a pasted option list does not re-answer an answered question', async ($, on) => {
  const { board, seen } = harness(on)
  await start($)
  await threeQuestions($)
  await $.tool.call({ tool: 'mcp__qboard__answer', id: 'Q3', text: 'squash,fixup similar commits to 1 unit first' })
  await type($, PASTED)
  expect(board().items[2]!.answer).toMatchObject({ text: 'squash,fixup similar commits to 1 unit first' })
  expect(board().items[2]!.answer!.option).toBeUndefined()
  expect(seen.at(-1)!.context).toEqual([
    expect.stringMatching(/^qboard: Q3 is already answered: "squash,fixup similar commits to 1 unit first" at \S+Z\. Left unchanged\./),
  ])
})

test('a pasted option list does not answer an open question', async ($, on) => {
  const { board, seen } = harness(on)
  await start($)
  await threeQuestions($)
  await type($, PASTED)
  expect(board().items[2]).toMatchObject({ status: 'open' })
  expect(seen.at(-1)!.context).toEqual([
    'qboard: Q3 is named with several options, read as a pasted list, left open.',
  ])
})

test('a pasted question heading is not a free-text answer', async ($, on) => {
  const { board, seen } = harness(on)
  await start($)
  await threeQuestions($)
  await type($, 'Q3. Which tickets start now?')
  expect(board().items[2]).toMatchObject({ status: 'open' })
  expect(seen.at(-1)!.context![0]).toContain('"Q3. ..." read as a pasted heading')
})

test('free text that starts with a digit is not read as an option', async ($, on) => {
  const { board, seen } = harness(on)
  await start($)
  await ask($, { text: 'How many workers?' })
  await type($, 'Q1 30 minutes of each')
  expect(board().items[0]).toMatchObject({ status: 'open' })
  expect(seen.at(-1)!.context![0]).toContain('"30 minutes of each". The card is still open.')
})

test('ids of 10 and more are never read as a lower id plus an option', async ($, on) => {
  const { board } = harness(on, { session: SID, next: 1, items: [] })
  await start($)
  for (let i = 0; i < 12; i++) await ask($, { text: `Q${i + 1}?`, options: ['x', 'y'] })
  await type($, 'Q12 use postgres')
  expect(board().items[0]).toMatchObject({ status: 'open' })
  expect(board().items[0]!.thread).toBeUndefined()
  expect(board().items[11]).toMatchObject({ status: 'open', thread: [{ who: 'user', text: 'use postgres' }] })
  await type($, 'Q11.2')
  expect(board().items[0]).toMatchObject({ status: 'open' })
  expect(board().items[10]!.answer).toMatchObject({ option: 2 })
})

test('a pasted chat line with the lean does not answer', async ($, on) => {
  const { board, seen } = harness(on)
  await start($)
  await threeQuestions($)
  await type($, 'Q3 on board. Lean Q3.1: fewer open PRs now.')
  expect(board().items[2]).toMatchObject({ status: 'open' })
  expect(seen.at(-1)!.context).toEqual(['qboard: "Q3 on board" read as pasted chat text, Q3 left open.'])
})

test('free text to an answered question is left unchanged', async ($, on) => {
  const { board, seen } = harness(on)
  await start($)
  await ask($, { text: 'A?', options: ['x', 'y'] })
  await type($, 'Q1 1')
  await type($, 'Q1 dock left instead')
  expect(board().items[0]!.answer).toMatchObject({ option: 1 })
  expect(seen.at(-1)!.context![0]).toContain('Q1 is already answered: option 1 "x" at ')
})

test('a typed answer to an answered question goes through the answer tool', async ($, on) => {
  const { board, seen } = harness(on)
  await start($)
  await ask($, { text: 'A?', options: ['x', 'y'] })
  await type($, 'Q1 1')
  await type($, 'Q1 2')
  expect(board().items[0]!.answer).toMatchObject({ option: 1 })
  expect(seen.at(-1)!.context![0]).toContain('Q1 is already answered: option 1 "x" at ')
  await $.tool.call({ tool: 'mcp__qboard__answer', id: 'Q1', option: 2 })
  expect(board().items[0]!.answer).toMatchObject({ option: 2 })
})

const DECLINED = 'no option fits or they will not answer. Re-ask with other options (mcp__qboard__ask), ask what they want, or go on with your lean or your own pick and say so in chat.'

test('Q<n> skip, Q<n> 0 and Q<n>.0 decline a question and tell claude to re-ask or go on', async ($, on) => {
  const { board, seen } = harness(on)
  await start($)
  await ask($, { text: 'A?', options: ['x', 'y'] })
  await ask($, { text: 'Name?' })
  await ask($, { text: 'C?', options: ['x', 'y'] })
  await type($, 'Q1 skip')
  expect(board().items[0]).toMatchObject({ status: 'declined', declined: { at: expect.any(String) } })
  expect(board().items[0]!.answer).toBeUndefined()
  expect(seen.at(-1)!.context).toEqual([`qboard: the user declined Q1 "A?" (skip): ${DECLINED}`])
  await type($, 'Q2 0')
  expect(board().items[1]).toMatchObject({ status: 'declined' })
  await type($, 'Q3.0')
  expect(board().items[2]).toMatchObject({ status: 'declined' })
})

test('a skip with more words goes to claude, a skip next to an answer is fine', async ($, on) => {
  const { board, seen } = harness(on)
  await start($)
  await ask($, { text: 'A?', options: ['x', 'y'] })
  await ask($, { text: 'B?', options: ['x', 'y'] })
  await type($, 'Q1 skip, none of these work for me')
  expect(board().items[0]).toMatchObject({ status: 'open', thread: [{ who: 'user', text: 'skip, none of these work for me' }] })
  expect(seen.at(-1)!.context![0]).toContain('qboard: the user wrote about Q1')
  await type($, 'Q1 skip, Q2 1')
  expect(board().items.map(q => q.status)).toEqual(['declined', 'answered'])
})

test('a declined question is done: a later pick is left unchanged, the answer tool still records one', async ($, on) => {
  const { board, seen } = harness(on)
  await start($)
  await ask($, { text: 'A?', options: ['x', 'y'] })
  await type($, 'Q1 skip')
  await type($, 'Q1 2')
  expect(board().items[0]).toMatchObject({ status: 'declined' })
  expect(seen.at(-1)!.context).toEqual(['qboard: Q1 is already declined, left unchanged. If the user now answers it, call mcp__qboard__answer.'])
  const r = await $.tool.call({ tool: 'mcp__qboard__close', id: 'Q1' })
  expect(r.result).toBe('Q1 is already declined.')
  await $.tool.call({ tool: 'mcp__qboard__answer', id: 'Q1', option: 2 })
  expect(board().items[0]).toMatchObject({ status: 'answered', answer: { option: 2 } })
})

const PANE = {
  plugin: 'qboard',
  component: 'Pane',
  requestId: 'qboard',
  surface: 'terminal',
  props: { title: 'qboard', isFocused: true, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const

test('the pane lists open questions and a press answers through the prompt', async ($, on) => {
  const { board, seen } = harness(on)
  await start($)
  await ask($, { text: 'Writer?', options: ['CLI', 'mod tool'], lean: 2 })
  await ask($, { text: 'Layout?' })
  const ui = await $.ui.mount(PANE)
  expect((await ui.find({ type: 'Text', text: /2 open/ }))?.text).toBe('2 open')
  expect(await ui.find({ type: 'Text', text: '*' })).toBeDefined()
  await ui.press({ key: 'Q1-2' })
  expect(seen.at(-1)!.text).toBe('Q1 2 (mod tool)')
  expect(board().items[0]).toMatchObject({ status: 'answered', answer: { option: 2 } })
  expect((await ui.find({ type: 'Text', text: /1 open/ }))?.text).toBe('1 open')
  await ui.unmount()
})

test('[skip] on a card declines it through the prompt, 0 is its key, the done list shows it', async ($, on) => {
  const { board, seen } = harness(on)
  await start($)
  await ask($, { text: 'Writer?', options: ['CLI', 'mod tool'] })
  await ask($, { text: 'Layout?' })
  const ui = await $.ui.mount(PANE)
  expect((await ui.find({ type: 'Button', key: 'Q1-skip' }))?.props).toMatchObject({ hotkey: '0' })
  expect(await ui.find({ type: 'Button', key: 'Q2-skip' })).toBeUndefined()
  await ui.press({ key: 'Q2-expand' })
  expect((await ui.find({ type: 'Button', key: 'Q2-skip' }))?.props.hotkey).toBeUndefined()
  await ui.press({ key: 'Q2-skip' })
  expect(seen.at(-1)!.text).toBe('Q2 skip (declined: no option fits)')
  expect(board().items[1]).toMatchObject({ status: 'declined' })
  await ui.press({ key: 'done' })
  expect(await ui.find({ type: 'Text', text: '=> declined (skip)' })).toBeDefined()
  await ui.unmount()
})

test('the desktop pane draws plain labels and no terminal key hints', async ($, on) => {
  harness(on, undefined, { files: { '/work/a.md': 'x' } })
  await start($)
  await ask($, { text: 'Writer? see /work/a.md', options: ['CLI', 'mod tool'], lean: 2 })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Button', key: 'Q1-more' }))?.text).toBe('Explain')
  expect((await ui.find({ type: 'Button', key: 'Q1-discuss' }))?.text).toBe('Discuss')
  expect((await ui.find({ type: 'Button', key: 'Q1-ask' }))?.text).toBe('Ask Claude')
  expect((await ui.find({ type: 'Button', key: 'Q1-file-1' }))?.text).toBe('Open a.md')
  expect((await ui.find({ type: 'Button', key: 'Q1-2' }))?.text).toBe('Q1.2  mod tool  (recommended)')
  expect((await ui.find({ type: 'Button', key: 'Q1-1' }))?.text).toBe('Q1.1  CLI')
  expect(await ui.find({ type: 'Text', text: /ctrl\+x tab|\[/ })).toBeUndefined()
  await ui.unmount()
  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await band.find({ type: 'Button', key: 'open-pane' }))?.text).toBe('Open board')
  await band.unmount()
})

test('a dot with spaces still picks the option', async ($, on) => {
  const { board } = harness(on)
  await start($)
  await ask($, { text: 'A?', options: ['x', 'y'] })
  await ask($, { text: 'B?' })
  await type($, 'q1. 2')
  expect(board().items[0]!.answer).toMatchObject({ option: 2 })
  await type($, 'q2. 1\n[Image #1] btw the lean render wrong')
  expect(board().items[1]).toMatchObject({ status: 'open', thread: [{ who: 'user', text: '1\n[Image #1] btw the lean render wrong' }] })
})

test('option notes are saved and shown under their options', async ($, on) => {
  const { board } = harness(on)
  await start($)
  await ask($, { text: 'Push?', options: ['Push both', 'Hold'], notes: ['qflow and claude-mods', ''], lean: 1 })
  expect(board().items[0]).toMatchObject({ notes: ['qflow and claude-mods', ''] })
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: 'qflow and claude-mods' })).toBeDefined()
  await ui.unmount()
})

test('ask and edit store context, edit keeps it when left out and clears it with ""', async ($, on) => {
  const { board } = harness(on)
  await start($)
  await ask($, { text: 'Retry stuck upload (ABC-107)?', context: '  Stuck 2h; a retry sends it again.  ', options: ['Retry', 'Wait'] })
  expect(board().items[0]).toMatchObject({ context: 'Stuck 2h; a retry sends it again.' })
  await $.tool.call({ tool: 'mcp__qboard__edit', id: 'Q1', text: 'Retry now?' })
  expect(board().items[0]).toMatchObject({ text: 'Retry now?', context: 'Stuck 2h; a retry sends it again.' })
  await $.tool.call({ tool: 'mcp__qboard__edit', id: 'Q1', context: 'Stuck 3h.' })
  expect(board().items[0]).toMatchObject({ context: 'Stuck 3h.' })
  await $.tool.call({ tool: 'mcp__qboard__edit', id: 'Q1', context: '' })
  expect(board().items[0]).not.toHaveProperty('context')
  await ask($, { text: 'Push?', context: '   ' })
  expect(board().items[1]).not.toHaveProperty('context')
})

for (const surface of ['terminal', 'desktop'] as const) {
  test(`the ${surface} pane shows context on an open card and hides it once answered`, async ($, on) => {
    harness(on)
    await start($)
    await ask($, { text: 'Retry?', context: 'Stuck 2h; a retry sends it again.', options: ['Retry', 'Wait'] })
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Text', text: 'Stuck 2h; a retry sends it again.' })).toBeDefined()
    await ui.unmount()
    await type($, 'Q1 1')
    const done = await $.ui.mount({ ...PANE, surface })
    await done.press({ key: 'done' })
    expect(await done.find({ type: 'Text', text: 'Retry?' })).toBeDefined()
    expect(await done.find({ type: 'Text', text: 'Stuck 2h; a retry sends it again.' })).toBeUndefined()
    await done.unmount()
  })
}

test('ask refuses more notes than options', async ($, on) => {
  harness(on)
  await start($)
  const r = await ask($, { text: 'A?', options: ['x'], notes: ['a', 'b'] })
  expect(r).toMatchObject({ isError: true, text: 'qboard: notes must not outnumber the options.' })
})

test('a board file saved before notes still loads and renders', async ($, on) => {
  const old: Board = {
    session: SID,
    next: 2,
    items: [{ kind: 'q', id: 'Q1', text: 'Writer?', options: ['CLI', 'mod tool'], lean: 2, status: 'open', at: '2026-11-17T00:00:00Z' }],
  }
  harness(on, old)
  await start($)
  const ui = await $.ui.mount(PANE)
  expect((await ui.find({ type: 'Text', text: /1 open/ }))?.text).toBe('1 open')
  expect(await ui.find({ type: 'Button', key: 'Q1-2' })).toBeDefined()
  await ui.unmount()
})

test('explain, explain more and a ? question are follow-ups, never answers', async ($, on) => {
  const { board, seen } = harness(on)
  await start($)
  await ask($, { text: 'Push?', options: ['Push both', 'Hold'] })
  await type($, 'Q1 explain more')
  expect(board().items[0]).toMatchObject({ status: 'open' })
  expect(seen.at(-1)!.context).toEqual([
    'qboard: the user wants Q1 "Push?" explained. Reply with mcp__qboard__explain for Q1 (or rewrite the question with mcp__qboard__edit if it was unclear), then write only "Q1 explained on board" in chat.',
  ])
  await type($, 'Q1 ? why not Q1.2 now')
  expect(board().items[0]).toMatchObject({
    status: 'open',
    thread: [
      { who: 'user', text: 'explain' },
      { who: 'user', text: 'why not Q1.2 now' },
    ],
  })
  expect(seen.at(-1)!.context![0]).toContain('the user asks about Q1 "Push?": "why not Q1.2 now"')
})

test('discuss is a follow-up: the card stays open and claude is told to talk it over in chat', async ($, on) => {
  const { board, seen } = harness(on)
  await start($)
  await ask($, { text: 'Push?', options: ['Push both', 'Hold'] })
  await type($, 'Q1 discuss')
  expect(board().items[0]).toMatchObject({ status: 'open' })
  expect(board().items[0]).not.toHaveProperty('thread')
  expect(seen.at(-1)!.context![0]).toContain('the user is not sure about Q1 "Push?" and wants to talk it over together in chat')
  expect(seen.at(-1)!.context![0]).toContain('Reply in chat, not on the board')
})

test('the discuss button sends Q<n> discuss and leaves the card as it was', async ($, on) => {
  const { board, seen } = harness(on)
  await start($)
  await ask($, { text: 'Push?', options: ['Push both', 'Hold'] })
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'Q1-discuss' })
  expect(seen.at(-1)!.text).toBe('Q1 discuss')
  expect(board().items[0]).toMatchObject({ status: 'open' })
  expect(board().items[0]).not.toHaveProperty('thread')
  expect(await ui.find({ type: 'Button', key: 'Q1-discuss' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /waiting for claude/ })).toBeUndefined()
  await ui.unmount()
})

test('explain adds the reply to the thread and the pane shows both sides', async ($, on) => {
  const { board } = harness(on)
  await start($)
  await ask($, { text: 'Push?', options: ['Push both', 'Hold'] })
  await type($, 'Q1 ? what breaks if we hold')
  const r = await $.tool.call({ tool: 'mcp__qboard__explain', id: 'Q1', text: 'Nothing breaks; the fix just ships later.' })
  expect(r.result).toBe('Q1 thread updated. In chat write only "Q1 explained on board".')
  expect(board().items[0]!.thread!.map(t => t.who)).toEqual(['user', 'claude'])
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: 'what breaks if we hold' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'Nothing breaks; the fix just ships later.' })).toBeDefined()
  await ui.unmount()
})

test('a long thread shows its last two lines, the rest fold behind a toggle', async ($, on) => {
  harness(on)
  await start($)
  await ask($, { text: 'Push?', options: ['Push both', 'Hold'] })
  await type($, 'Q1 ? first question')
  await $.tool.call({ tool: 'mcp__qboard__explain', id: 'Q1', text: 'first reply' })
  await type($, 'Q1 ? second question')
  await $.tool.call({ tool: 'mcp__qboard__explain', id: 'Q1', text: 'second reply' })
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: 'first question' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: 'second question' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'second reply' })).toBeDefined()
  expect((await ui.find({ type: 'Button', key: 'Q1-thread' }))?.text).toBe('[2 earlier]')
  await ui.press({ key: 'Q1-thread' })
  expect(await ui.find({ type: 'Text', text: 'first question' })).toBeDefined()
  expect((await ui.find({ type: 'Button', key: 'Q1-thread' }))?.text).toBe('[fold thread]')
  await ui.press({ key: 'Q1-thread' })
  expect(await ui.find({ type: 'Text', text: 'first reply' })).toBeUndefined()
  await ui.unmount()
  const desk = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await desk.find({ type: 'Button', key: 'Q1-thread' }))?.text).toBe('Show 2 earlier')
  await desk.unmount()
})

test('a thread of two lines has no fold toggle', async ($, on) => {
  harness(on)
  await start($)
  await ask($, { text: 'Push?', options: ['Push both', 'Hold'] })
  await type($, 'Q1 ? why')
  await $.tool.call({ tool: 'mcp__qboard__explain', id: 'Q1', text: 'because' })
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: 'why' })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'Q1-thread' })).toBeUndefined()
  await ui.unmount()
})

test('explain on a done question reopens it and keeps the old outcome in the thread', async ($, on) => {
  const { board } = harness(on)
  await start($)
  await ask($, { text: 'A?', options: ['x', 'y'] })
  await ask($, { text: 'B?' })
  await ask($, { text: 'C?', options: ['x', 'y'] })
  await ask($, { text: 'D?', options: ['x', 'y'] })
  await $.tool.call({ tool: 'mcp__qboard__answer', id: 'Q1', option: 1 })
  await $.tool.call({ tool: 'mcp__qboard__answer', id: 'Q2', text: 'blue' })
  await $.tool.call({ tool: 'mcp__qboard__close', id: 'Q3', reason: 'moot' })
  await type($, 'Q4 skip')
  const was = { Q1: 'answered: 1 "x"', Q2: 'answered: "blue"', Q3: 'closed: moot', Q4: 'declined (skip)' }
  for (const [id, line] of Object.entries(was)) {
    const r = await $.tool.call({ tool: 'mcp__qboard__explain', id, text: 'hi' })
    expect(r.result).toBe(`${id} reopened and thread updated. In chat write only "${id} explained on board".`)
    const q = board().items.find(x => x.id === id)!
    expect(q.status).toBe('open')
    expect(q.reopenedAt).toBe(q.thread![0]!.at)
    expect(q).not.toHaveProperty('answer')
    expect(q).not.toHaveProperty('closed')
    expect(q).not.toHaveProperty('declined')
    expect(q.thread).toMatchObject([
      { who: 'claude', text: `reopened, was ${line}` },
      { who: 'claude', text: 'hi' },
    ])
  }
})

test('edit on a done question reopens it with the new text, a bad edit leaves it done', async ($, on) => {
  const { board } = harness(on)
  await start($)
  await ask($, { text: 'A?', options: ['x', 'y'] })
  await $.tool.call({ tool: 'mcp__qboard__answer', id: 'Q1', option: 2 })
  const bad = await $.tool.call({ tool: 'mcp__qboard__edit', id: 'Q1', lean: 3 })
  expect(bad).toMatchObject({ isError: true, text: 'qboard: lean must point at one of the options.' })
  expect(board().items[0]).toMatchObject({ status: 'answered', answer: { option: 2 } })
  const r = await $.tool.call({ tool: 'mcp__qboard__edit', id: 'Q1', text: 'A again?', options: ['x', 'z'] })
  expect(r.result).toBe('Q1 reopened and updated.')
  expect(board().items[0]).toMatchObject({ text: 'A again?', options: ['x', 'z'], status: 'open', thread: [{ who: 'claude', text: 'reopened, was answered: 2 "y"' }] })
  expect(board().items[0]).not.toHaveProperty('answer')
  await type($, 'Q1 2')
  expect(board().items[0]).toMatchObject({ status: 'answered', answer: { option: 2 } })
})

test('explain and edit on an open question do not add a reopen line', async ($, on) => {
  const { board } = harness(on)
  await start($)
  await ask($, { text: 'C?', options: ['x', 'y'] })
  const ok = await $.tool.call({ tool: 'mcp__qboard__explain', id: 'Q1', text: 'hi' })
  expect(ok.result).toBe('Q1 thread updated. In chat write only "Q1 explained on board".')
  const ed = await $.tool.call({ tool: 'mcp__qboard__edit', id: 'Q1', text: 'C2?' })
  expect(ed.result).toBe('Q1 updated.')
  expect(board().items[0]!.thread).toMatchObject([{ who: 'claude', text: 'hi' }])
})

test('a follow-up on an answered question writes no thread and points at explain to reopen', async ($, on) => {
  const { board, seen } = harness(on)
  await start($)
  await ask($, { text: 'A?', options: ['x', 'y'] })
  await type($, 'Q1 2')
  await type($, 'Q1 ? why not 1')
  expect(board().items[0]!.thread).toBeUndefined()
  expect(seen.at(-1)!.context).toEqual([expect.stringMatching(/^qboard: Q1 "A\?" is answered \(done\): option 2 "y" at \d{4}-\d\d-\d\dT[\d:.]+Z\. Left unchanged\. Answer the user in chat, reply with mcp__qboard__explain to reopen the card, or ask a new question with mcp__qboard__ask\.$/)])
})

test('asking about a done card in chat shows the recorded answer, declined and closed too', async ($, on) => {
  const at = '2026-11-29T03:24:41.000Z'
  const items: Board['items'] = [
    { kind: 'q', id: 'Q1', text: 'Ship?', options: ['Yes', 'No'], status: 'answered', at, answer: { option: 1, at } },
    { kind: 'q', id: 'Q2', text: 'Name?', status: 'answered', at, answer: { text: 'qboard', at } },
    { kind: 'q', id: 'Q3', text: 'Port?', options: ['a'], status: 'declined', at, declined: { at } },
    { kind: 'q', id: 'Q4', text: 'Old?', status: 'closed', at, closed: { reason: 'moot', at } },
  ]
  const { seen } = harness(on, { session: SID, next: 5, items })
  await start($)
  for (const id of ['Q1', 'Q2', 'Q3', 'Q4']) await type($, `${id}?`)
  expect(seen.map(s => s.context![0]!.split('. Left unchanged')[0])).toEqual([
    `qboard: Q1 "Ship?" is answered (done): option 1 "Yes" at ${at}`,
    `qboard: Q2 "Name?" is answered (done): "qboard" at ${at}`,
    `qboard: Q3 "Port?" is declined (done): declined (skip) at ${at}`,
    `qboard: Q4 "Old?" is closed (done): closed: moot at ${at}`,
  ])
})

test('a typed answer to an answered card names the answer it keeps', async ($, on) => {
  const at = '2026-11-29T03:24:41.000Z'
  const { seen } = harness(on, { session: SID, next: 2, items: [{ kind: 'q', id: 'Q1', text: 'Ship?', options: ['Yes', 'No'], status: 'answered', at, answer: { option: 1, at } }] })
  await start($)
  await type($, 'Q1 2')
  expect(seen.at(-1)!.context).toEqual([`qboard: Q1 is already answered: option 1 "Yes" at ${at}. Left unchanged. If the user meant to change the answer, call mcp__qboard__answer.`])
})

test('the pane buttons send explain and the typed question', async ($, on) => {
  const { board, seen } = harness(on)
  await start($)
  await ask($, { text: 'Push?', options: ['Push both', 'Hold'] })
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'Q1-more' })
  expect(seen.at(-1)!.text).toBe('Q1 explain')
  await ui.input({ key: 'Q1-input', text: 'why hold', kind: 'change' })
  await ui.press({ key: 'Q1-ask' })
  expect(seen.at(-1)!.text).toBe('Q1 ? why hold')
  expect(board().items[0]).toMatchObject({
    status: 'open',
    thread: [
      { who: 'user', text: 'explain' },
      { who: 'user', text: 'why hold' },
    ],
  })
  await ui.unmount()
})

test('explain waits for the reply: a second press sends nothing until claude explains', async ($, on) => {
  const { seen } = harness(on)
  await start($)
  await ask($, { text: 'Push?', options: ['Push both', 'Hold'] })
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'Q1-more' })
  expect(await ui.find({ type: 'Button', key: 'Q1-more' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /waiting for claude/ })).toBeDefined()
  expect(seen.filter(s => s.text === 'Q1 explain')).toHaveLength(1)
  await $.tool.call({ tool: 'mcp__qboard__explain', id: 'Q1', text: 'Hold ships the fix later.' })
  await ui.press({ key: 'Q1-more' })
  expect(seen.filter(s => s.text === 'Q1 explain')).toHaveLength(2)
  await ui.unmount()
})

async function turnEnd($: Engine, clock: ReturnType<typeof mock.clock>) {
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
  await clock.advance(0)
}

test('a dropped press answers the card at once and is sent once at the next turn end, an explain queued before it is dropped', async ($, on) => {
  const drop = { reason: 'a Stop stands' as string | undefined }
  const { board, seen } = harness(on, undefined, { dropSubmit: drop })
  const clock = mock.clock(on)
  const filled: string[] = []
  on('prompt.fill', ($, e) => {
    filled.push(e.text)
    return { isFilled: true }
  })
  await start($)
  await ask($, { text: 'Push?', options: ['Push both', 'Hold'] })
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'Q1-more' })
  await ui.press({ key: 'Q1-2' })
  expect(filled).toEqual([])
  expect(board().items[0]).toMatchObject({ status: 'answered', answer: { option: 2 } })
  expect(await ui.find({ type: 'Text', text: 'all answered' })).toBeDefined()
  drop.reason = undefined
  await turnEnd($, clock)
  await turnEnd($, clock)
  expect(seen.map(s => s.text)).toEqual(['Q1 2 (Hold)'])
  expect(board().items[0]).toMatchObject({ status: 'answered', answer: { option: 2 } })
  expect(board().items[0]).not.toHaveProperty('thread')
  expect(filled).toEqual([])
  await ui.unmount()
})

test('a reopen drops a press queued before the question was answered', async ($, on) => {
  const drop = { reason: 'a Stop stands' as string | undefined }
  const { board, seen } = harness(on, undefined, { dropSubmit: drop })
  const clock = mock.clock(on)
  await start($)
  await ask($, { text: 'Push?', options: ['Push both', 'Hold'] })
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'Q1-2' })
  await $.tool.call({ tool: 'mcp__qboard__answer', id: 'Q1', option: 1 })
  await $.tool.call({ tool: 'mcp__qboard__explain', id: 'Q1', text: 'asking again' })
  expect(await ui.find({ type: 'Text', text: /queued/ })).toBeUndefined()
  drop.reason = undefined
  await turnEnd($, clock)
  expect(seen.map(s => s.text)).not.toContain('Q1 2 (Hold)')
  expect(board().items[0]).toMatchObject({ status: 'open' })
  await ui.unmount()
})

test('a press still dropped after five tries reopens the card and falls back to filling the prompt', async ($, on) => {
  const { board } = harness(on, undefined, { dropSubmit: { reason: 'blocked by a hook' } })
  const clock = mock.clock(on)
  const filled: string[] = []
  on('prompt.fill', ($, e) => {
    filled.push(e.text)
    return { isFilled: true }
  })
  await start($)
  await ask($, { text: 'Push?', options: ['Push both', 'Hold'] })
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'Q1-1' })
  for (let i = 0; i < 3; i++) await turnEnd($, clock)
  expect(filled).toEqual([])
  expect(board().items[0]).toMatchObject({ status: 'answered', answer: { option: 1 } })
  await turnEnd($, clock)
  expect(filled).toEqual(['Q1 1'])
  await turnEnd($, clock)
  expect(filled).toEqual(['Q1 1'])
  expect(board().items[0]).toMatchObject({ status: 'open' })
  expect(board().items[0]?.pending).toBeUndefined()
  expect(await ui.find({ type: 'Button', key: 'Q1-1' })).toBeDefined()
  await ui.unmount()
})

test('a text answer filled into the prompt still answers when sent, typed text does not', async ($, on) => {
  const { board } = harness(on)
  const filled: string[] = []
  on('prompt.fill', ($, e) => {
    filled.push(e.text)
    return { isFilled: true }
  })
  await start($)
  await ask($, { text: 'Workers?', options: ['one', 'two'] })
  await ask($, { text: 'Dock?' })
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'mode' })
  await ui.input({ key: 'Q1-input', text: '2 workers\nfor now' })
  expect(filled).toEqual(['Q1 2 workers\nfor now'])
  await type($, 'Q2 qboard')
  await type($, 'Q1 2 workers\nfor now')
  expect(board().items[0]).toMatchObject({ status: 'answered', answer: { text: '2 workers\nfor now' } })
  expect(board().items[1]).toMatchObject({ status: 'open' })
  await ui.unmount()
})

test('a queued follow-up hides [ask], so a second one cannot replace it', async ($, on) => {
  harness(on, undefined, { dropSubmit: { reason: 'a Stop stands' } })
  await start($)
  await ask($, { text: 'Push?', options: ['Push both', 'Hold'] })
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'Q1-more' })
  expect(await ui.find({ type: 'Button', key: 'Q1-ask' })).toBeUndefined()
  expect(await ui.find({ type: 'Button', key: 'Q1-1' })).toBeDefined()
  await ui.unmount()
})

test('a queued answer survives /clear and is sent at the next turn end', async ($, on) => {
  const clock = mock.clock(on)
  const drop = { reason: 'a Stop stands' as string | undefined }
  const h = harness(on, undefined, { dropSubmit: drop })
  await start($)
  await ask($, { text: 'Push?', options: ['Push both', 'Hold'] })
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'Q1-2' })
  await ui.unmount()
  await switchSession($, clock, h, 'clear', 'sess-2')
  expect(h.board('sess-2').items[0]).toMatchObject({ status: 'answered', answer: { option: 2 } })
  drop.reason = undefined
  await turnEnd($, clock)
  expect(h.seen.map(s => s.text)).toEqual(['Q1 2 (Hold)'])
  expect(h.board('sess-2').items[0]).toMatchObject({ status: 'answered', answer: { option: 2 } })
})

test('a press queued at /resume opens its card again in the old board, nothing is sent', async ($, on) => {
  const clock = mock.clock(on)
  const drop = { reason: 'a Stop stands' as string | undefined }
  const h = harness(on, undefined, { dropSubmit: drop })
  await start($)
  await ask($, { text: 'Push?', options: ['Push both', 'Hold'] })
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'Q1-2' })
  await ui.unmount()
  expect(h.board().items[0]).toMatchObject({ status: 'answered', answer: { option: 2 } })
  await switchSession($, clock, h, 'resume', 'sess-2')
  drop.reason = undefined
  await turnEnd($, clock)
  expect(h.seen).toEqual([])
  expect(h.board().items[0]).toMatchObject({ status: 'open' })
})

test('a bare number answers the oldest card the pane shows open, not one whose press is queued', async ($, on) => {
  const drop = { reason: 'a Stop stands' as string | undefined }
  const { board } = harness(on, undefined, { dropSubmit: drop })
  await start($)
  await ask($, { text: 'Push?', options: ['Push both', 'Hold'] })
  await ask($, { text: 'Layout?', options: ['wide', 'narrow'] })
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'Q1-1' })
  await ui.unmount()
  drop.reason = undefined
  await type($, '2')
  expect(board().items[0]).toMatchObject({ status: 'answered', answer: { option: 1 } })
  expect(board().items[1]).toMatchObject({ status: 'answered', answer: { option: 2 } })
})

test('a queued answer to a question answered meanwhile is not sent', async ($, on) => {
  const drop = { reason: 'a Stop stands' as string | undefined }
  const { seen } = harness(on, undefined, { dropSubmit: drop })
  const clock = mock.clock(on)
  await start($)
  await ask($, { text: 'Push?', options: ['Push both', 'Hold'] })
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'Q1-1' })
  drop.reason = undefined
  await type($, 'Q1 2')
  await turnEnd($, clock)
  expect(seen.map(s => s.text)).toEqual(['Q1 2'])
  await ui.unmount()
})

test('an edit that answers explain more ends the wait', async ($, on) => {
  const { board } = harness(on)
  await start($)
  await ask($, { text: 'Push?', options: ['Push both', 'Hold'] })
  await type($, 'Q1 explain more')
  await $.tool.call({ tool: 'mcp__qboard__edit', id: 'Q1', text: 'Push both repos now, or hold until Monday?' })
  expect(board().items[0]!.thread!.map(t => t.who)).toEqual(['user', 'claude'])
  await $.tool.call({ tool: 'mcp__qboard__edit', id: 'Q1', text: 'Push both now?' })
  expect(board().items[0]!.thread).toHaveLength(2)
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Button', key: 'Q1-more' })).toBeDefined()
  await ui.unmount()
})

test('a reply that never comes stops blocking explain more after a while', async ($, on) => {
  const at = new Date(Date.now() - 10 * 60_000).toISOString()
  harness(on, {
    session: SID,
    next: 2,
    items: [{ kind: 'q', id: 'Q1', text: 'Push?', status: 'open', at, thread: [{ who: 'user', text: 'explain more', at }] }],
  } as Board)
  await start($)
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Button', key: 'Q1-more' })).toBeDefined()
  await ui.unmount()
})

test('a typed answer leaves the card before its send returns', async ($, on) => {
  let release!: () => void
  const { board, seen } = harness(on, undefined, { submitGate: new Promise<void>(r => (release = r)) })
  await start($)
  await ask($, { text: 'Push?', options: ['Push both', 'Hold'] })
  const ui = await $.ui.mount(PANE)
  void ui.input({ key: 'Q1-input', text: 'hold until Monday' })
  expect(await ui.find({ type: 'Text', text: 'all answered' })).toBeDefined()
  expect(await ui.find({ type: 'Input', key: 'Q1-input' })).toBeUndefined()
  expect(board().items[0]).toMatchObject({ status: 'answered', answer: { text: 'hold until Monday' } })
  expect(seen).toEqual([])
  release()
  await ui.unmount()
})

test('edit rewrites a question in place and new options reset notes and lean', async ($, on) => {
  const { board } = harness(on)
  await start($)
  await ask($, { text: 'Push?', options: ['Push both', 'Hold'], notes: ['both repos', ''], lean: 1 })
  const r = await $.tool.call({ tool: 'mcp__qboard__edit', id: 'Q1', text: 'Push qflow and claude-mods now?' })
  expect(r.result).toBe('Q1 updated.')
  expect(board().items[0]).toMatchObject({ id: 'Q1', text: 'Push qflow and claude-mods now?', notes: ['both repos', ''], lean: 1 })
  await $.tool.call({ tool: 'mcp__qboard__edit', id: 'Q1', options: ['Push both', 'Push qflow only', 'Hold'] })
  expect(board().items[0]!.options).toEqual(['Push both', 'Push qflow only', 'Hold'])
  expect(board().items[0]).not.toHaveProperty('notes')
  expect(board().items[0]).not.toHaveProperty('lean')
  const bad = await $.tool.call({ tool: 'mcp__qboard__edit', id: 'Q1', lean: 4 })
  expect(bad).toMatchObject({ isError: true, text: 'qboard: lean must point at one of the options.' })
})

test('a follow-up with words after it is still a follow-up, the lines after it are answers', async ($, on) => {
  const { board, seen } = harness(on)
  await start($)
  await ask($, { text: 'A?', options: ['x', 'y'] })
  await ask($, { text: 'B?', options: ['x', 'y'] })
  await type($, 'Q1: explain more please')
  expect(board().items[0]).toMatchObject({ status: 'open' })
  expect(seen.at(-1)!.context![0]).toContain('the user wants Q1 "A?" explained.')
  await type($, 'Q1 ? why x\nQ2 1')
  expect(board().items[0]).toMatchObject({
    status: 'open',
    thread: [
      { who: 'user', text: 'explain' },
      { who: 'user', text: 'why x' },
    ],
  })
  expect(board().items[1]).toMatchObject({ status: 'answered', answer: { option: 1 } })
  expect(seen.at(-1)!.context).toHaveLength(2)
})

test('explain and edit refuse ids that are not on the board', async ($, on) => {
  harness(on)
  await start($)
  expect(await $.tool.call({ tool: 'mcp__qboard__explain', id: 'Q9', text: 'hi' })).toMatchObject({ isError: true, text: 'qboard: Q9 is not on the board.' })
  expect(await $.tool.call({ tool: 'mcp__qboard__edit', id: 'Q9', text: 'B?' })).toMatchObject({ isError: true, text: 'qboard: Q9 is not on the board.' })
})

test('Enter in the box answers and clears it, [ask] with an empty box sends nothing', async ($, on) => {
  const { board, seen } = harness(on)
  await start($)
  await ask($, { text: 'Layout?' })
  await ask($, { text: 'B?' })
  const ui = await $.ui.mount(PANE)
  const before = seen.length
  await ui.press({ key: 'Q1-ask' })
  expect(seen.length).toBe(before)
  await ui.input({ key: 'Q1-input', text: 'dock right', kind: 'change' })
  await ui.input({ key: 'Q1-input', text: 'dock right' })
  expect(seen.at(-1)!.text).toBe('Q1 dock right')
  expect(board().items[0]).toMatchObject({ status: 'answered', answer: { text: 'dock right' } })
  await ui.press({ key: 'Q2-ask' })
  expect(seen.length).toBe(before + 1)
  await ui.unmount()
})

test('a pressed option answers the card before its send returns, a second press sends nothing', async ($, on) => {
  let release!: () => void
  const { board, seen, tried } = harness(on, undefined, { submitGate: new Promise<void>(r => (release = r)) })
  await start($)
  await ask($, { text: 'Push?', options: ['Push both', 'Hold'] })
  const ui = await $.ui.mount(PANE)
  void ui.press({ key: 'Q1-2' })
  void ui.press({ key: 'Q1-2' })
  expect(await ui.find({ type: 'Text', text: 'all answered' })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'Q1-1' })).toBeUndefined()
  expect(board().items[0]).toMatchObject({ status: 'answered', answer: { option: 2 } })
  expect(seen).toEqual([])
  release()
  await ui.unmount()
  expect(tried).toEqual(['Q1 2 (Hold)'])
  expect(seen.map(s => s.text)).toEqual(['Q1 2 (Hold)'])
})

test('the text box takes newlines from the start and grows with the draft, up to six rows', async ($, on) => {
  const { board } = harness(on)
  await start($)
  await ask($, { text: 'Push?', options: ['Push both', 'Hold'] })
  const ui = await $.ui.mount(PANE)
  expect((await ui.find({ type: 'Input', key: 'Q1-input' }))?.props.rows).toBe(2)
  await ui.input({ key: 'Q1-input', text: 'hold\nuntil Monday\nthen push', kind: 'change' })
  expect((await ui.find({ type: 'Input', key: 'Q1-input' }))?.props.rows).toBe(3)
  await ui.input({ key: 'Q1-input', text: 'a\nb\nc\nd\ne\nf\ng\nh', kind: 'change' })
  expect((await ui.find({ type: 'Input', key: 'Q1-input' }))?.props.rows).toBe(6)
  await ui.input({ key: 'Q1-input', text: 'hold\nuntil Monday' })
  expect(board().items[0]).toMatchObject({ status: 'answered', answer: { text: 'hold\nuntil Monday' } })
  await ui.unmount()
})

test('a draft with a line wider than the field is previewed in full above the input', async ($, on) => {
  harness(on)
  await start($)
  await ask($, { text: 'Push?' })
  const ui = await $.ui.mount(PANE)
  const previewed = async (text: string) => JSON.stringify(await ui.drawn()).includes(`{"type":"Text","props":{"dimColor":true},"children":["${text}"]}`)
  const short = 'short\\nlines'
  await ui.input({ key: 'Q1-input', text: 'short\nlines', kind: 'change' })
  expect(await previewed(short)).toBe(false)
  const long = 'word '.repeat(30).trim()
  await ui.input({ key: 'Q1-input', text: long, kind: 'change' })
  expect(await previewed(long)).toBe(true)
  await ui.unmount()
})

test('each existing file named in a question, note or thread gets an open button, a missing one none', async ($, on) => {
  const { opened } = harness(on, undefined, {
    files: { '/work/plans/pr-check/plan.html': '<html>', '/home/q/notes/why.md': '# why', '/work/diagram.svg': '<svg>' },
  })
  await start($)
  await ask($, {
    text: 'Approve plan pr-check (plans/pr-check/plan.html) or see gone.html? Diff plan.html.orig too.',
    options: ['Approve', 'Hold'],
    notes: ['see ~/notes/why.md', 'nothing to read'],
  })
  await type($, 'Q1 ? where is the diagram')
  await $.tool.call({ tool: 'mcp__qboard__explain', id: 'Q1', text: 'In ./sub/../diagram.svg, read it first.' })
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: 'Approve plan pr-check (plans/pr-check/plan.html) or see gone.html? Diff plan.html.orig too.' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'see ~/notes/why.md' })).toBeDefined()
  expect((await ui.find({ type: 'Button', key: 'Q1-file-1' }))?.text).toBe('[\uf15b plan.html]')
  expect((await ui.find({ type: 'Button', key: 'Q1-file-2' }))?.text).toBe('[\uf15b why.md]')
  expect((await ui.find({ type: 'Button', key: 'Q1-file-3' }))?.text).toBe('[\uf15b diagram.svg]')
  expect(await ui.find({ type: 'Button', key: 'Q1-file-4' })).toBeUndefined()
  await ui.press({ key: 'Q1-file-1' })
  await ui.press({ key: 'Q1-file-3' })
  expect(opened).toEqual([['open', '/work/plans/pr-check/plan.html'], ['open', '/work/diagram.svg']])
  await ui.unmount()
})

test('every file a card can show opens past the viewer guard; code files get no card button', () => {
  const named = filePaths('a.html b.htm c.md d.svg e.png f.jpg g.jpeg h.gif i.webp j.pdf k.txt main.go lib.rs app.ts run.sh')
  expect(named).toEqual(['a.html', 'b.htm', 'c.md', 'd.svg', 'e.png', 'f.jpg', 'g.jpeg', 'h.gif', 'i.webp', 'j.pdf', 'k.txt'])
  expect(named.filter(p => !isViewerFile(p))).toEqual([])
})

test('a question with no existing file has no open button, a longer name is not the file inside it', async ($, on) => {
  harness(on, undefined, { files: { '/work/plan.md': '# plan' } })
  await start($)
  await ask($, { text: 'Ship plan.html, notes.md and plan.md.orig?', options: ['Yes', 'No'] })
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Button', key: 'Q1-file-1' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: 'Ship plan.html, notes.md and plan.md.orig?' })).toBeDefined()
  await ui.unmount()
})

test('one button per file however it is written, two files of one name show the path as written', async ($, on) => {
  const { opened } = harness(on, undefined, {
    files: { '/work/a/plan.html': '<html>', '/work/b/plan.html': '<html>', '/work/diagram.svg': '<svg>' },
  })
  await start($)
  await ask($, { text: 'Merge a/plan.html into b/plan.html? See ./diagram.svg and /work/diagram.svg.', options: ['Yes', 'No'] })
  const ui = await $.ui.mount(PANE)
  expect((await ui.find({ type: 'Button', key: 'Q1-file-1' }))?.text).toBe('[ a/plan.html]')
  expect((await ui.find({ type: 'Button', key: 'Q1-file-2' }))?.text).toBe('[ b/plan.html]')
  expect((await ui.find({ type: 'Button', key: 'Q1-file-3' }))?.text).toBe('[ diagram.svg]')
  expect(await ui.find({ type: 'Button', key: 'Q1-file-4' })).toBeUndefined()
  await ui.press({ key: 'Q1-file-2' })
  expect(opened).toEqual([['open', '/work/b/plan.html']])
  await ui.unmount()
})

test('fill mode puts a follow-up in the prompt box and leaves the thread to the hook', async ($, on) => {
  const { board } = harness(on)
  const filled: string[] = []
  on('prompt.fill', ($, e) => {
    filled.push(e.text)
    return { isFilled: true }
  })
  await start($)
  await ask($, { text: 'A?', options: ['x', 'y'] })
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'mode' })
  await ui.input({ key: 'Q1-input', text: 'why x', kind: 'change' })
  await ui.press({ key: 'Q1-ask' })
  expect(filled).toEqual(['Q1 ? why x'])
  expect(board().items[0]!.thread).toBeUndefined()
  await ui.unmount()
})

test('a board file saved before threads still loads and renders', async ($, on) => {
  harness(on, { session: SID, next: 2, items: [{ kind: 'q', id: 'Q1', text: 'A?', options: ['x', 'y'], status: 'open', at: '2026-11-17T00:00:00Z' }] })
  await start($)
  const r = await $.tool.call({ tool: 'mcp__qboard__explain', id: 'Q1', text: 'x is safer.' })
  expect(r.result).toContain('Q1 thread updated')
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: 'x is safer.' })).toBeDefined()
  await ui.unmount()
})

const BAND = {
  plugin: 'qboard',
  component: 'AbovePrompt',
  surface: 'terminal',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 3, bodyColumns: 80, scroll: { offset: 0, bodyRows: 3 }, view: {} },
} as const

type Switch = { sid: { value: string }; wiped: { value: boolean } }

async function switchSession($: Engine, clock: ReturnType<typeof mock.clock>, h: Switch, reason: 'clear' | 'resume', to: string) {
  const { sid, wiped } = h
  const from = sid.value
  await $.session.end({ reason, sessionId: from, resume: { id: from } })
  wiped.value = true
  await clock.advance(300)
  sid.value = to
  await clock.advance(200)
}

test('/clear carries the open questions to the new session and the band shows them at once', async ($, on) => {
  const clock = mock.clock(on)
  const h = harness(on)
  await start($)
  await ask($, { text: 'A?', options: ['x', 'y'] })
  await switchSession($, clock, h, 'clear', 'sess-2')
  expect(h.board('sess-2')).toMatchObject({ session: 'sess-2', next: 2, items: [{ id: 'Q1', status: 'open' }] })
  const band = await $.ui.mount(BAND)
  expect((await band.find({ type: 'Text', text: /open:/ }))?.text).toBe('1 open:')
  await band.unmount()
})

test('the pane opens at session start, /qboard toggles it, the band [open] brings it back', async ($, on) => {
  const { panes, opens } = harness(on)
  await start($)
  expect(opens).toEqual([{ id: 'qboard', focus: undefined }])
  await start($)
  expect(opens).toHaveLength(1)
  await slash($, 'qboard')
  expect(panes.has('qboard')).toBe(false)
  await slash($, 'qboard')
  expect(opens.at(-1)).toEqual({ id: 'qboard', focus: true })
  panes.set('qboard', { isShown: false })
  await slash($, 'qboard')
  expect(panes.get('qboard')).toEqual({ isShown: true })
  expect(opens.at(-1)).toEqual({ id: 'qboard', focus: true })
  await slash($, 'qboard')
  await ask($, { text: 'A?', options: ['x', 'y'] })
  const band = await $.ui.mount(BAND)
  await band.press({ key: 'open-pane' })
  expect(panes.has('qboard')).toBe(true)
  await band.unmount()
})

test('/clear carries the follower folds to the new session', async ($, on) => {
  const clock = mock.clock(on)
  const h = harness(on, { session: SID, next: 1, items: [], folds: { [FOLLOWER]: 'hidden' } })
  await start($)
  await switchSession($, clock, h, 'clear', 'sess-2')
  expect(h.board('sess-2').folds).toEqual({ [FOLLOWER]: 'hidden' })
})

test('a pane the user hid stays hidden when session.start fires again', async ($, on) => {
  const { panes, opens } = harness(on)
  await start($)
  await slash($, 'qboard')
  await start($)
  expect(panes.has('qboard')).toBe(false)
  expect(opens).toHaveLength(1)
})

test('/clear opens the pane again when the engine closed it', async ($, on) => {
  const clock = mock.clock(on)
  const h = harness(on)
  await start($)
  h.panes.delete('qboard')
  await switchSession($, clock, h, 'clear', 'sess-2')
  expect(h.panes.has('qboard')).toBe(true)
})

test('a pane the user hid comes back after /clear', async ($, on) => {
  const clock = mock.clock(on)
  const h = harness(on)
  await start($)
  await slash($, 'qboard')
  expect(h.panes.has('qboard')).toBe(false)
  await switchSession($, clock, h, 'clear', 'sess-2')
  expect(h.panes.has('qboard')).toBe(true)
})

test('/resume loads the board of the resumed session without a prompt', async ($, on) => {
  const clock = mock.clock(on)
  const other: Board = { session: 'sess-0', next: 4, items: [{ kind: 'q', id: 'Q3', text: 'C?', status: 'open', at: '2026-11-18T00:00:00Z' }] }
  const h = harness(on, undefined, { files: { [fileOf('sess-0')]: JSON.stringify(other) } })
  await start($)
  await ask($, { text: 'A?' })
  await switchSession($, clock, h, 'resume', 'sess-0')
  const band = await $.ui.mount(BAND)
  expect((await band.find({ type: 'Text', text: /^Q/ }))?.text).toBe('Q3')
  await band.unmount()
})

test('/resume of the current session reloads its board once the id wait runs out', async ($, on) => {
  const clock = mock.clock(on)
  const h = harness(on)
  await start($)
  await ask($, { text: 'A?' })
  await $.session.end({ reason: 'resume', sessionId: SID, resume: { id: SID } })
  h.wiped.value = true
  await clock.advance(10_000)
  const band = await $.ui.mount(BAND)
  expect((await band.find({ type: 'Text', text: /open:/ }))?.text).toBe('1 open:')
  await band.unmount()
})

test('a prompt that lands before the reload still gets the board /clear carried', async ($, on) => {
  const clock = mock.clock(on)
  const h = harness(on)
  await start($)
  await ask($, { text: 'A?', options: ['x', 'y'] })
  await $.session.end({ reason: 'clear', sessionId: SID, resume: { id: SID } })
  h.wiped.value = true
  h.sid.value = 'sess-2'
  await type($, 'Q1 2')
  await clock.advance(200)
  expect(h.board('sess-2').items[0]).toMatchObject({ id: 'Q1', status: 'answered', answer: { option: 2 } })
  expect(h.seen.at(-1)!.context).toEqual(['qboard: Q1 "A?" answered: option 2 "y".'])
})

test('/resume into a session with no board does not copy the QBOARD_FROM board', async ($, on) => {
  const clock = mock.clock(on)
  const origin: Board = { session: 'sess-0', next: 3, items: [{ kind: 'q', id: 'Q2', text: 'B?', status: 'open', at: '2026-11-18T00:00:00Z' }] }
  const h = harness(on, undefined, { env: { QBOARD_FROM: 'sess-0' }, files: { [fileOf('sess-0')]: JSON.stringify(origin) } })
  await start($)
  await switchSession($, clock, h, 'resume', 'sess-9')
  const band = await $.ui.mount(BAND)
  expect(await band.find({ type: 'Text', text: /open:/ })).toBeUndefined()
  await band.unmount()
  expect(h.board('sess-9')).toBeNull()
})

test('wt here and fork load the old board named by QBOARD_FROM', async ($, on) => {
  const pr = { target: 'https://x.io/pr', label: 'PR #12', at: '2026-11-24T00:00:00Z' }
  const old: Board = { session: 'sess-0', next: 5, items: [], links: [pr] }
  const { board } = harness(on, undefined, { env: { QBOARD_FROM: 'sess-0' }, files: { [fileOf('sess-0')]: JSON.stringify(old) } })
  await start($)
  await ask($, { text: 'A?' })
  expect(board()).toMatchObject({ session: SID, next: 6, items: [{ id: 'Q5' }], links: [pr] })
  expect(board('sess-0').next).toBe(5)
})

test('the board file of this session wins over QBOARD_FROM', async ($, on) => {
  const { board } = harness(on, { session: SID, next: 9, items: [] }, { env: { QBOARD_FROM: 'sess-0' }, files: { [fileOf('sess-0')]: JSON.stringify({ session: 'sess-0', next: 2, items: [] }) } })
  await start($)
  await ask($, { text: 'A?' })
  expect(board().items[0]!.id).toBe('Q9')
})

const DAY = 86_400_000
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const boardOf = (session: string, status: 'open' | 'answered'): Board => ({
  session,
  next: 2,
  items: [{ kind: 'q', id: 'Q1', text: 'A?', status, at: '2026-01-01T00:00:00Z' }],
})

test('session start deletes old boards and inboxes and keeps fresh ones and old open questions', async ($, on) => {
  const now = Date.now()
  const old = { idle: uuid(1), open: uuid(2), stale: uuid(3), fresh: uuid(4) }
  const seeded: [string, Board, number][] = [
    [old.idle, boardOf(old.idle, 'answered'), 8 * DAY],
    [old.open, boardOf(old.open, 'open'), 8 * DAY],
    [old.stale, boardOf(old.stale, 'open'), 31 * DAY],
    [old.fresh, boardOf(old.fresh, 'answered'), 1 * DAY],
  ]
  const junk = '/home/q/.local/state/qboard/bench.json'
  const notBoard = fileOf(uuid(6))
  const oldInbox = `/home/q/.local/state/qboard/${uuid(1)}.inbox.jsonl`
  const freshInbox = `/home/q/.local/state/qboard/${uuid(4)}.inbox.jsonl`
  const { files } = harness(on, undefined, {
    files: { ...Object.fromEntries(seeded.map(([id, b]) => [fileOf(id), JSON.stringify(b)])), [junk]: '[]', [notBoard]: '{"x":1}', [oldInbox]: '', [freshInbox]: '' },
    mtimes: {
      ...Object.fromEntries(seeded.map(([id, , age]) => [fileOf(id), now - age])),
      [junk]: now - 90 * DAY,
      [notBoard]: now - 90 * DAY,
      [oldInbox]: now - 8 * DAY,
      [freshInbox]: now - 1 * DAY,
    },
  })
  await start($)
  expect(files.has(fileOf(old.idle))).toBe(false)
  expect(files.has(fileOf(old.stale))).toBe(false)
  expect(files.has(fileOf(old.open))).toBe(true)
  expect(files.has(fileOf(old.fresh))).toBe(true)
  expect(files.has(junk)).toBe(true)
  expect(files.has(notBoard)).toBe(true)
  expect(files.has(oldInbox)).toBe(false)
  expect(files.has(freshInbox)).toBe(true)
})

test('a board that cannot be read is skipped and the prune goes on', async ($, on) => {
  const gone = fileOf(uuid(7))
  const idle = uuid(8)
  const { files } = harness(on, undefined, {
    files: { [fileOf(idle)]: JSON.stringify(boardOf(idle, 'answered')) },
    mtimes: { [gone]: Date.now() - 8 * DAY, [fileOf(idle)]: Date.now() - 8 * DAY },
    listedGone: [gone],
  })
  await start($)
  expect(files.has(fileOf(idle))).toBe(false)
})

test('session start never deletes the board of the session itself', async ($, on) => {
  const sid = uuid(5)
  const { files } = harness(on, undefined, {
    sid,
    files: { [fileOf(sid)]: JSON.stringify(boardOf(sid, 'answered')) },
    mtimes: { [fileOf(sid)]: Date.now() - 60 * DAY },
  })
  await start($)
  expect(files.has(fileOf(sid))).toBe(true)
})

const FOLLOWER = 'f0110wer-0000-4000-8000-000000000001'
const memberFile = (sid: string) => `/home/q/.local/state/qrole/members/${sid}.json`
const inboxFile = (sid: string) => `/home/q/.local/state/qboard/${sid}.inbox.jsonl`
const followerBoard: Board = {
  session: FOLLOWER,
  next: 2,
  items: [{ kind: 'q', id: 'Q1', text: 'Push now?', options: ['Push both', 'Hold'], status: 'open', at: '2026-11-17T00:00:00Z' }],
}

function group(extra: Record<string, string> = {}) {
  return {
    [memberFile(SID)]: JSON.stringify({ role: 'leader', group: 'qflow' }),
    '/home/q/.local/state/qrole/groups/qflow.json': JSON.stringify({ leader_sid: SID }),
    [memberFile(FOLLOWER)]: JSON.stringify({ role: 'follower', group: 'qflow' }),
    [memberFile('other-sid')]: JSON.stringify({ role: 'follower', group: 'bot' }),
    '/home/q/.claude/sessions/4242.json': JSON.stringify({ sessionId: FOLLOWER, name: 'fix-tabs', cwd: '/work/fix-tabs' }),
    [fileOf(FOLLOWER)]: JSON.stringify(followerBoard),
    ...extra,
  }
}

test('a leader sees its followers\' open questions and a press goes to the follower inbox', async ($, on) => {
  const clock = mock.clock(on)
  const { files, put } = harness(on, undefined, { files: group() })
  await start($)
  await clock.advance(2000)
  const band = await $.ui.mount(BAND)
  expect((await band.find({ type: 'Text', text: /followers/ }))?.text).toBe('+1 followers')
  await band.unmount()
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: ' fix-tabs Q1 ' })).toBeDefined()
  await ui.press({ key: 'f0110wer-Q1-2' })
  expect(files.get(inboxFile(FOLLOWER))).toMatch(/^\{"id":"Q1","option":2,"at":"[^"]+"\}\n$/)
  expect(await ui.find({ type: 'Text', text: 'Q1.2 Hold  (sent to fix-tabs)' })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'f0110wer-Q1-1' })).toBeUndefined()
  put(fileOf(FOLLOWER), JSON.stringify({ ...followerBoard, items: [{ ...followerBoard.items[0]!, status: 'answered', answer: { option: 2, at: 'now' } }] }))
  await clock.advance(2000)
  expect(await ui.find({ type: 'Text', text: ' fix-tabs Q1 ' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: 'Nothing waits for you.' })).toBeDefined()
  await ui.unmount()
})

test('a leader collapses, expands and hides a follower section, a new question only bumps its count', async ($, on) => {
  const clock = mock.clock(on)
  const { board, put } = harness(on, undefined, { files: group() })
  await start($)
  await clock.advance(2000)
  const ui = await $.ui.mount(PANE)
  const card = () => ui.find({ type: 'Text', text: ' fix-tabs Q1 ' })
  expect((await ui.find({ type: 'Button', key: 'f0110wer-fold' }))?.text).toBe('v fix-tabs  1 open')
  await ui.press({ key: 'f0110wer-fold' })
  expect(await card()).toBeUndefined()
  expect((await ui.find({ type: 'Button', key: 'f0110wer-fold' }))?.text).toBe('> fix-tabs  1 open  Q1')
  expect(board().folds).toEqual({ [FOLLOWER]: 'collapsed' })
  const two = { ...followerBoard, next: 3, items: [...followerBoard.items, { ...followerBoard.items[0]!, id: 'Q2', text: 'Tag it?' }] }
  put(fileOf(FOLLOWER), JSON.stringify(two))
  await clock.advance(2000)
  expect((await ui.find({ type: 'Button', key: 'f0110wer-fold' }))?.text).toBe('> fix-tabs  2 open  Q1 Q2')
  expect(await ui.find({ type: 'Text', text: ' fix-tabs Q2 ' })).toBeUndefined()
  await ui.press({ key: 'f0110wer-fold' })
  expect(await card()).toBeDefined()
  expect(board().folds).toEqual({})
  await ui.press({ key: 'f0110wer-hide' })
  expect(await card()).toBeUndefined()
  expect(await ui.find({ type: 'Button', key: 'f0110wer-fold' })).toBeUndefined()
  expect((await ui.find({ type: 'Button', key: 'f0110wer-show' }))?.text).toBe('[fix-tabs (2)]')
  expect(board().folds).toEqual({ [FOLLOWER]: 'hidden' })
  put(fileOf(FOLLOWER), JSON.stringify({ ...two, next: 4, items: [...two.items, { ...followerBoard.items[0]!, id: 'Q3', text: 'Ship?' }] }))
  await clock.advance(2000)
  expect((await ui.find({ type: 'Button', key: 'f0110wer-show' }))?.text).toBe('[fix-tabs (3)]')
  expect(await card()).toBeUndefined()
  await ui.unmount()
  const band = await $.ui.mount(BAND)
  expect((await band.find({ type: 'Text', text: /followers/ }))?.text).toBe('+3 followers')
  await band.unmount()
  const again = await $.ui.mount(PANE)
  await again.press({ key: 'f0110wer-show' })
  expect(await again.find({ type: 'Text', text: ' fix-tabs Q1 ' })).toBeDefined()
  expect(board().folds).toEqual({})
  await again.unmount()
})

test('a resumed leader keeps the follower folds saved in its board file', async ($, on) => {
  const clock = mock.clock(on)
  harness(on, { session: SID, next: 1, items: [], folds: { [FOLLOWER]: 'hidden' } }, { files: group() })
  await start($)
  await clock.advance(2000)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: ' fix-tabs Q1 ' })).toBeUndefined()
  expect((await ui.find({ type: 'Button', key: 'f0110wer-show' }))?.text).toBe('Show fix-tabs (1)')
  await ui.press({ key: 'f0110wer-show' })
  expect((await ui.find({ type: 'Button', key: 'f0110wer-fold' }))?.text).toBe('Collapse')
  expect((await ui.find({ type: 'Button', key: 'f0110wer-hide' }))?.text).toBe('Hide')
  await ui.unmount()
})

test('two presses in one frame on one card send once, skip or pick', async ($, on) => {
  mock.clock(on)
  let release!: () => void
  const { seen } = harness(on, undefined, { submitGate: new Promise<void>(r => (release = r)) })
  await start($)
  await ask($, { text: 'A?', options: ['x', 'y'] })
  await ask($, { text: 'B?', options: ['x', 'y'] })
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'Q2-expand' })
  const presses = [ui.press({ key: 'Q1-skip' }), ui.press({ key: 'Q1-skip' }), ui.press({ key: 'Q1-1' }), ui.press({ key: 'Q2-1' }), ui.press({ key: 'Q2-skip' })]
  release()
  await Promise.all(presses)
  expect(seen.map(s => s.text)).toEqual(['Q1 skip (declined: no option fits)', 'Q2 1 (x)'])
  await ui.unmount()
})

test('the answer tool refuses option 0', async ($, on) => {
  harness(on)
  await start($)
  await ask($, { text: 'A?', options: ['x', 'y'] })
  const r = await $.tool.call({ tool: 'mcp__qboard__answer', id: 'Q1', option: 0 })
  expect(r).toMatchObject({ isError: true, text: 'qboard: Q1 has no option 0.' })
})

test('a leader [skip] on a follower card writes a decline line, the follower submits it as Q<n> skip', async ($, on) => {
  const clock = mock.clock(on)
  const { files } = harness(on, undefined, { files: group() })
  await start($)
  await clock.advance(2000)
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'f0110wer-Q1-skip' })
  expect(files.get(inboxFile(FOLLOWER))).toMatch(/^\{"id":"Q1","decline":true,"at":"[^"]+"\}\n$/)
  expect(await ui.find({ type: 'Text', text: 'Q1 skip  (sent to fix-tabs)' })).toBeDefined()
  await ui.unmount()
})

test('a leader [discuss] on a follower card writes a discuss line, the follower submits Q<n> discuss', async ($, on) => {
  const clock = mock.clock(on)
  const { files } = harness(on, undefined, { files: group() })
  await start($)
  await clock.advance(2000)
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'f0110wer-Q1-discuss' }) // gitleaks:allow
  expect(files.get(inboxFile(FOLLOWER))).toMatch(/^\{"id":"Q1","discuss":true,"explain":true,"at":"[^"]+"\}\n$/)
  await ui.unmount()
})

test('a follower applies a discuss line as a Q<n> discuss prompt', async ($, on) => {
  const clock = mock.clock(on)
  const { board, seen, put } = harness(on, undefined, {
    sid: FOLLOWER,
    files: { [memberFile(FOLLOWER)]: JSON.stringify({ role: 'follower', group: 'qflow' }) },
  })
  await start($)
  await ask($, { text: 'Push now?', options: ['Push both', 'Hold'] })
  put(inboxFile(FOLLOWER), `${JSON.stringify({ id: 'Q1', discuss: true, explain: true, at: '2026-11-18T00:00:00Z' })}\n`)
  await clock.advance(2000)
  expect(seen.map(s => s.text)).toEqual(['Q1 discuss'])
  expect(board(FOLLOWER).items[0]).toMatchObject({ status: 'open' })
})

test('a follower applies a decline line as a Q<n> skip prompt', async ($, on) => {
  const clock = mock.clock(on)
  const { board, seen, put } = harness(on, undefined, {
    sid: FOLLOWER,
    files: { [memberFile(FOLLOWER)]: JSON.stringify({ role: 'follower', group: 'qflow' }) },
  })
  await start($)
  await ask($, { text: 'Push now?', options: ['Push both', 'Hold'] })
  put(inboxFile(FOLLOWER), `${JSON.stringify({ id: 'Q1', decline: true, at: '2026-11-18T00:00:00Z' })}\n`)
  await clock.advance(2000)
  expect(seen.map(s => s.text)).toEqual(['Q1 skip (declined: no option fits)'])
  expect(board(FOLLOWER).items[0]).toMatchObject({ status: 'declined' })
})

test('a leader writes text answers and follow-ups as inbox lines, one per line', async ($, on) => {
  const clock = mock.clock(on)
  const { files } = harness(on, undefined, { files: group() })
  await start($)
  await clock.advance(2000)
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'f0110wer-Q1-more' })
  await ui.input({ key: 'f0110wer-Q1-input', text: 'why hold?', kind: 'change' })
  await ui.press({ key: 'f0110wer-Q1-ask' })
  await ui.input({ key: 'f0110wer-Q1-input', text: 'hold until Monday' })
  const lines = files.get(inboxFile(FOLLOWER))!.split('\n')
  expect(lines.at(-1)).toBe('')
  expect(lines.slice(0, -1).map(l => JSON.parse(l) as Record<string, unknown>)).toMatchObject([
    { id: 'Q1', explain: true },
    { id: 'Q1', ask: 'why hold?' },
    { id: 'Q1', text: 'hold until Monday' },
  ])
  expect(await ui.find({ type: 'Text', text: 'hold until Monday  (sent to fix-tabs)' })).toBeDefined()
  await ui.unmount()
})

test('a dead follower, another group\'s follower, and a session not leading show nothing', async ($, on) => {
  const clock = mock.clock(on)
  const { ['/home/q/.claude/sessions/4242.json']: _, ...files } = group()
  harness(on, undefined, { files })
  await start($)
  await clock.advance(2000)
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: /fix-tabs/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: 'followers' })).toBeUndefined()
  await ui.unmount()
})

test('a leader with no live follower stats no board file', async ($, on) => {
  const clock = mock.clock(on)
  const { [memberFile(FOLLOWER)]: _, ...files } = group()
  const { stats } = harness(on, undefined, { files })
  await start($)
  await clock.advance(10_000)
  expect(stats).toEqual([])
})

test('a follower applies each complete inbox line once, a partial last line waits', async ($, on) => {
  const clock = mock.clock(on)
  const { board, seen, files, put } = harness(on, undefined, {
    sid: FOLLOWER,
    files: { [memberFile(FOLLOWER)]: JSON.stringify({ role: 'follower', group: 'qflow' }) },
  })
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await ask($, { text: 'Push now?', options: ['Push both', 'Hold'] })
  await ask($, { text: 'Name?' })
  const line = (l: Record<string, unknown>) => `${JSON.stringify({ ...l, at: '2026-11-18T00:00:00Z' })}\n`
  put(inboxFile(FOLLOWER), `${line({ id: 'Q1', ask: 'why?' })}${line({ id: 'Q1', option: 2 })}{"id":"Q2","te`)
  await clock.advance(2000)
  expect(seen.map(s => s.text)).toEqual(['Q1 ? why?', 'Q1 2 (Hold)'])
  expect(board(FOLLOWER).items[0]).toMatchObject({ status: 'answered', answer: { option: 2 }, thread: [{ who: 'user', text: 'why?' }] })
  expect(board(FOLLOWER).inboxDone).toBe(2)
  await clock.advance(2000)
  expect(seen).toHaveLength(2)
  put(inboxFile(FOLLOWER), `${files.get(inboxFile(FOLLOWER))}xt":"qboard"}\n${line({ id: 'Q1', option: 1 })}`)
  await clock.advance(2000)
  expect(seen.map(s => s.text)).toEqual(['Q1 ? why?', 'Q1 2 (Hold)', 'Q2 qboard'])
  expect(board(FOLLOWER).items.map(q => q.answer?.option ?? q.answer?.text)).toEqual([2, 'qboard'])
  expect(board(FOLLOWER).inboxDone).toBe(4)
})

test('a follower that reloads does not apply old inbox lines again', async ($, on) => {
  const clock = mock.clock(on)
  const seed: Board = { ...followerBoard, inboxDone: 1 }
  const { seen } = harness(on, undefined, {
    sid: FOLLOWER,
    files: {
      [memberFile(FOLLOWER)]: JSON.stringify({ role: 'follower', group: 'qflow' }),
      [fileOf(FOLLOWER)]: JSON.stringify(seed),
      [inboxFile(FOLLOWER)]: `${JSON.stringify({ id: 'Q1', option: 1, at: 'x' })}\n`,
    },
  })
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await clock.advance(2000)
  expect(seen).toEqual([])
})

test('a session in no group ignores an inbox file', async ($, on) => {
  const clock = mock.clock(on)
  const { seen } = harness(on, undefined, { files: { [inboxFile(SID)]: `${JSON.stringify({ id: 'Q1', option: 1, at: 'x' })}\n` } })
  await start($)
  await ask($, { text: 'Push now?', options: ['Push both', 'Hold'] })
  await clock.advance(4000)
  expect(seen).toEqual([])
})

test('a handoff inbox line runs /wt here once, as the plugin, saying why', async ($, on) => {
  const clock = mock.clock(on)
  const runs: { command: string; args: string; origin: unknown }[] = []
  on('command.run', ($, e) => (runs.push({ command: e.command, args: e.args, origin: e.origin }), {}))
  const { seen } = harness(on, undefined, {
    env: { HC_TERMINAL_ID: 't7' },
    files: { [inboxFile(SID)]: `${JSON.stringify({ handoff: true, at: 'x' })}\n` },
  })
  await start($)
  await clock.advance(4000)
  expect(runs).toEqual([{ command: 'wt', args: 'here (sent by the user from the sidebar compact button: context is high, hand off now)', origin: { kind: 'plugin', name: 'qboard' } }])
  expect(seen).toEqual([])
})

test('a Herdr session opens no pane and applies its inbox', async ($, on) => {
  const clock = mock.clock(on)
  const { seen, opens } = harness(on, undefined, {
    env: { HC_TERMINAL_ID: 't7' },
    files: { [inboxFile(SID)]: `${JSON.stringify({ id: 'Q1', option: 2, at: 'x' })}\n` },
  })
  await start($)
  expect(opens).toEqual([])
  await ask($, { text: 'Push now?', options: ['Push both', 'Hold'] })
  await clock.advance(2000)
  expect(seen.map(s => s.text)).toEqual(['Q1 2 (Hold)'])
})

test('a Herdr press whose send never returns, as a mod reload leaves it, has already answered the card', async ($, on) => {
  const clock = mock.clock(on)
  const { board, seen, tried, put } = harness(on, undefined, { env: { HC_TERMINAL_ID: 't7' }, submitGate: new Promise<void>(() => {}) })
  await start($)
  await ask($, { text: 'Push now?', options: ['Push both', 'Hold'] })
  put(inboxFile(SID), `${JSON.stringify({ id: 'Q1', option: 2, at: 'x' })}\n`)
  await clock.advance(2000)
  expect(tried).toEqual(['Q1 2 (Hold)'])
  expect(seen).toEqual([])
  expect(board().items[0]).toMatchObject({ status: 'answered', answer: { option: 2 } })
  expect(board()).toMatchObject({ inboxDone: 1 })
  expect(board().items[0]?.pending).toBeUndefined()
})

test('a reloaded Herdr session skips a second press of a card its lost send already answered', async ($, on) => {
  const clock = mock.clock(on)
  const left: Board = { session: SID, next: 2, inboxDone: 1, items: [{ kind: 'q', id: 'Q1', text: 'Push now?', options: ['Push both', 'Hold'], status: 'answered', at: 'x', answer: { option: 2, at: 'x' } }] }
  const press = JSON.stringify({ id: 'Q1', option: 2, at: 'x' })
  const { board, tried } = harness(on, undefined, { env: { HC_TERMINAL_ID: 't7' }, files: { [fileOf(SID)]: JSON.stringify(left), [inboxFile(SID)]: `${press}\n${press}\n` } })
  await start($)
  await clock.advance(2000)
  expect(tried).toEqual([])
  expect(board()).toMatchObject({ inboxDone: 2 })
  expect(board().items[0]).toMatchObject({ status: 'answered', answer: { option: 2 } })
})

test('a Herdr explain press held behind a busy turn clears its pending mark once it enters, the card stays open', async ($, on) => {
  const clock = mock.clock(on)
  let release!: () => void
  const { board, seen, put } = harness(on, undefined, { env: { HC_TERMINAL_ID: 't7' }, submitGate: new Promise<void>(r => (release = r)) })
  await start($)
  await ask($, { text: 'Push now?', options: ['Push both', 'Hold'] })
  put(inboxFile(SID), `${JSON.stringify({ id: 'Q1', explain: true, at: 'x' })}\n`)
  await clock.advance(2000)
  expect(board().items[0]?.pending?.text).toBe('Q1 explain')
  release()
  await clock.advance(10)
  expect(seen.map(s => s.text)).toEqual(['Q1 explain'])
  expect(board().items[0]?.status).toBe('open')
  expect(board().items[0]?.pending).toBeUndefined()
})

test('a dropped Herdr explain on a card closed and reopened leaves no pending mark behind', async ($, on) => {
  const clock = mock.clock(on)
  const { board, put } = harness(on, undefined, { env: { HC_TERMINAL_ID: 't7' }, dropSubmit: { reason: 'stopped' } })
  await start($)
  await ask($, { text: 'Push now?', options: ['Push both', 'Hold'] })
  put(inboxFile(SID), `${JSON.stringify({ id: 'Q1', explain: true, at: 'x' })}\n`)
  await clock.advance(2000)
  expect(board().items[0]?.pending?.text).toBe('Q1 explain')
  await $.tool.call({ tool: 'mcp__qboard__close', id: 'Q1' })
  await $.tool.call({ tool: 'mcp__qboard__explain', id: 'Q1', text: 'reopened' })
  expect(board().items[0]?.status).toBe('open')
  expect(board().items[0]?.pending).toBeUndefined()
})

test('a board carried to a new process drops pending marks, its queue did not come along', async ($, on) => {
  const old: Board = { session: 'old-sid', next: 2, items: [{ kind: 'q', id: 'Q1', text: 'Push now?', options: ['a', 'b'], status: 'open', at: 'x', pending: { text: 'Q1 2 (b)', at: 'x' } }] }
  const { board } = harness(on, undefined, { env: { QBOARD_FROM: 'old-sid' }, files: { [fileOf('old-sid')]: JSON.stringify(old) } })
  await start($)
  await ask($, { text: 'Next?' })
  expect(board().items[0]).toMatchObject({ id: 'Q1', status: 'open' })
  expect(board().items[0]?.pending).toBeUndefined()
})

test('a pane press whose prompt never reached a turn before wt here is sent once to the new session', async ($, on) => {
  const clock = mock.clock(on)
  const old: Board = { session: 'old-sid', next: 7, inboxDone: 5, items: [{ kind: 'q', id: 'Q6', text: 'Outbox?', options: ['Table', 'Queue'], status: 'answered', at: 'x', answer: { option: 1, at: 'y' }, unsent: { text: 'Q6 1 (Table)', at: 'y' } }] }
  const { board, seen } = harness(on, undefined, { env: { HC_TERMINAL_ID: 't7', QBOARD_FROM: 'old-sid' }, files: { [fileOf('old-sid')]: JSON.stringify(old) } })
  await start($)
  await turn($, clock, 'read HANDOFF.md', { text: 'continue from HANDOFF.md' })
  expect(seen.map(s => s.text)).toEqual(['Q6 1 (Table)'])
  await turn($, clock, 'ok', { text: 'Q6 1 (Table)' })
  await turn($, clock, 'ok')
  expect(seen.map(s => s.text)).toEqual(['Q6 1 (Table)'])
  expect(board().items[0]).toMatchObject({ id: 'Q6', status: 'answered', answer: { option: 1 } })
  expect(board().items[0]?.unsent).toBeUndefined()
})

test('a pane press marks its card unsent until a turn starts with its line', async ($, on) => {
  const clock = mock.clock(on)
  const { board, put } = harness(on, undefined, { env: { HC_TERMINAL_ID: 't7' }, submitGate: new Promise<void>(() => {}) })
  await start($)
  await ask($, { text: 'Push now?', options: ['Push both', 'Hold'] })
  put(inboxFile(SID), `${JSON.stringify({ id: 'Q1', option: 2, at: 'x' })}\n`)
  await clock.advance(2000)
  expect(board().items[0]).toMatchObject({ status: 'answered', unsent: { text: 'Q1 2 (Hold)' } })
  await $.turn.start({ text: 'go on\nQ1 2 (Hold)', turnId: 't' })
  expect(board().items[0]?.unsent).toBeUndefined()
})

test('a board carried to a new process sends nothing for answers a turn already took', async ($, on) => {
  const clock = mock.clock(on)
  const old: Board = { session: 'old-sid', next: 2, items: [{ kind: 'q', id: 'Q1', text: 'Push now?', options: ['a', 'b'], status: 'answered', at: 'x', answer: { option: 2, at: 'x' } }] }
  const { seen } = harness(on, undefined, { env: { QBOARD_FROM: 'old-sid' }, files: { [fileOf('old-sid')]: JSON.stringify(old) } })
  await start($)
  await turn($, clock, 'ok')
  expect(seen).toEqual([])
})

test('a resumed session clears the pending mark in its own board file, its queue did not come along', async ($, on) => {
  const own: Board = { session: SID, next: 2, items: [{ kind: 'q', id: 'Q1', text: 'Push now?', options: ['a', 'b'], status: 'open', at: 'x', pending: { text: 'Q1 2 (b)', at: 'x' } }] }
  const { board } = harness(on, undefined, { files: { [fileOf(SID)]: JSON.stringify(own) } })
  await start($)
  expect(board().items[0]).toMatchObject({ id: 'Q1', status: 'open' })
  expect(board().items[0]?.pending).toBeUndefined()
})

test('a Herdr session drops the link an unlink inbox line names', async ($, on) => {
  const clock = mock.clock(on)
  const { board, put } = harness(on, undefined, { env: { HC_TERMINAL_ID: 't7' }, files: { '/work/a.html': 'x', '/work/b.md': 'y' } })
  await start($)
  await link($, { target: 'a.html', label: 'a' })
  await link($, { target: 'b.md', label: 'b' })
  put(inboxFile(SID), `${JSON.stringify({ unlink: '/work/a.html', at: 'x' })}\n`)
  await clock.advance(2000)
  expect(board().links?.map(l => l.target)).toEqual(['/work/b.md'])
  const band = await $.ui.mount(BAND)
  expect(await band.find({ type: 'Button', key: 'link:/work/a.html' })).toBeUndefined()
  expect(await band.find({ type: 'Button', key: 'link:/work/b.md' })).toBeDefined()
  await band.unmount()
})

test('a relink inbox line puts an unlinked link back in its old place', async ($, on) => {
  const clock = mock.clock(on)
  const { board, put } = harness(on, undefined, { env: { HC_TERMINAL_ID: 't7' }, files: { '/work/a.html': 'x', '/work/b.md': 'y', '/work/c.md': 'z' } })
  await start($)
  await link($, { target: 'a.html', label: 'a' })
  await link($, { target: 'b.md', label: 'b' })
  await link($, { target: 'c.md', label: 'c' })
  const b = board().links!.find(l => l.target === '/work/b.md')!
  const unlink = JSON.stringify({ unlink: b.target, at: 'x' })
  put(inboxFile(SID), `${unlink}\n`)
  await clock.advance(2000)
  expect(board().links?.map(l => l.target)).toEqual(['/work/c.md', '/work/a.html'])
  put(inboxFile(SID), `${unlink}\n${JSON.stringify({ relink: { ...b, index: 1 }, at: 'y' })}\n`)
  await clock.advance(2000)
  expect(board().links?.map(l => l.target)).toEqual(['/work/c.md', '/work/b.md', '/work/a.html'])
  expect(board().links?.[1]).toEqual(b)
  const band = await $.ui.mount(BAND)
  expect(await band.find({ type: 'Button', key: 'link:/work/b.md' })).toBeDefined()
  await band.unmount()
})

test('a relink inbox line leaves a link pinned again meanwhile alone', async ($, on) => {
  const clock = mock.clock(on)
  const { board, put } = harness(on, undefined, { env: { HC_TERMINAL_ID: 't7' }, files: { '/work/a.html': 'x', '/work/b.md': 'y' } })
  await start($)
  await link($, { target: 'a.html', label: 'a' })
  await link($, { target: 'b.md', label: 'new b' })
  put(inboxFile(SID), `${JSON.stringify({ relink: { target: '/work/b.md', label: 'old b', at: 'x', index: 1 }, at: 'y' })}\n`)
  await clock.advance(2000)
  expect(board().links?.map(l => l.label)).toEqual(['new b', 'a'])
})

test('a Herdr session marks its board file render herdr', async ($, on) => {
  const herdr = harness(on, undefined, { env: { HC_TERMINAL_ID: 't7' } })
  await start($)
  await ask($, { text: 'Push now?', options: ['Push both', 'Hold'] })
  expect(JSON.parse(herdr.files.get(FILE)!).render).toBe('herdr')
})

test('a pane session leaves render out of its board file', async ($, on) => {
  const pane = harness(on, undefined, { env: { HC_TERMINAL_ID: 't7', QBOARD_RENDER: 'claude' } })
  await start($)
  await ask($, { text: 'Push now?', options: ['Push both', 'Hold'] })
  expect(JSON.parse(pane.files.get(FILE)!).render).toBeUndefined()
})

test('a Herdr session that carries a board via QBOARD_FROM marks the carried file render herdr', async ($, on) => {
  const old: Board = { session: 'sess-0', next: 2, items: [{ kind: 'q', id: 'Q1', text: 'Push?', status: 'open', at: '2026-11-26T00:00:00Z' }] }
  const herdr = harness(on, undefined, { env: { HC_TERMINAL_ID: 't7', QBOARD_FROM: 'sess-0' }, files: { [fileOf('sess-0')]: JSON.stringify({ ...old, render: 'herdr' }) } })
  await start($)
  expect(JSON.parse(herdr.files.get(FILE)!)).toMatchObject({ session: SID, items: [{ id: 'Q1' }], render: 'herdr' })
})

test('tmux inside a Herdr terminal keeps the pane', async ($, on) => {
  const { opens } = harness(on, undefined, { env: { HC_TERMINAL_ID: 't7', TMUX: '/tmp/tmux-501/default,1,0' } })
  await start($)
  expect(opens).toEqual([{ id: 'qboard', focus: undefined }])
})

test('an unknown QBOARD_RENDER value draws the pane even in Herdr', async ($, on) => {
  const { opens } = harness(on, undefined, { env: { HC_TERMINAL_ID: 't7', QBOARD_RENDER: 'tmux' } })
  await start($)
  expect(opens).toEqual([{ id: 'qboard', focus: undefined }])
})

test('QBOARD_RENDER=claude in Herdr opens the pane and ignores the inbox', async ($, on) => {
  const clock = mock.clock(on)
  const { seen, opens } = harness(on, undefined, {
    env: { HC_TERMINAL_ID: 't7', QBOARD_RENDER: 'claude' },
    files: { [inboxFile(SID)]: `${JSON.stringify({ id: 'Q1', option: 2, at: 'x' })}\n` },
  })
  await start($)
  expect(opens).toEqual([{ id: 'qboard', focus: undefined }])
  await ask($, { text: 'Push now?', options: ['Push both', 'Hold'] })
  await clock.advance(4000)
  expect(seen).toEqual([])
})

test('QBOARD_RENDER=herdr outside Herdr opens no pane', async ($, on) => {
  const { opens } = harness(on, undefined, { env: { QBOARD_RENDER: 'herdr' } })
  await start($)
  expect(opens).toEqual([])
})

test('an old leader whose group names another leader mirrors nothing', async ($, on) => {
  const clock = mock.clock(on)
  const { stats } = harness(on, undefined, { files: group({ '/home/q/.local/state/qrole/groups/qflow.json': JSON.stringify({ leader_sid: 'new-leader' }) }) })
  await start($)
  await clock.advance(4000)
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: /fix-tabs/ })).toBeUndefined()
  expect(stats).toEqual([])
  await ui.unmount()
})

test('a half-written follower board keeps the card and its sent lock', async ($, on) => {
  const clock = mock.clock(on)
  const { put } = harness(on, undefined, { files: group() })
  await start($)
  await clock.advance(2000)
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'f0110wer-Q1-2' })
  put(fileOf(FOLLOWER), '{"session": "f0110')
  await clock.advance(2000)
  expect(await ui.find({ type: 'Text', text: 'Q1.2 Hold  (sent to fix-tabs)' })).toBeDefined()
  await ui.unmount()
})

test('a sent lock lasts five minutes, then the card can send again', async () => {
  expect(isRelayPending({ text: 'Q1.2 Hold', at: 0 }, 299_999)).toBe(true)
  expect(isRelayPending({ text: 'Q1.2 Hold', at: 0 }, 300_000)).toBe(false)
  expect(isRelayPending(undefined, 0)).toBe(false)
})

test('a pruned inbox restarts the count, so lines in the new inbox apply', async ($, on) => {
  const clock = mock.clock(on)
  const { board, seen, put } = harness(on, undefined, {
    sid: FOLLOWER,
    files: {
      [memberFile(FOLLOWER)]: JSON.stringify({ role: 'follower', group: 'qflow' }),
      [fileOf(FOLLOWER)]: JSON.stringify({ ...followerBoard, inboxDone: 5 }),
    },
  })
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await clock.advance(2000)
  expect(board(FOLLOWER).inboxDone).toBe(0)
  put(inboxFile(FOLLOWER), `${JSON.stringify({ id: 'Q1', option: 1, at: 'x' })}\n`)
  await clock.advance(2000)
  expect(seen.map(s => s.text)).toEqual(['Q1 1 (Push both)'])
})

test('a double press on a follower [explain more] writes one inbox line', async ($, on) => {
  const clock = mock.clock(on)
  let release!: () => void
  const { files, writes } = harness(on, undefined, { files: group(), writeGate: new Promise<void>(r => (release = r)) })
  await start($)
  await clock.advance(2000)
  const ui = await $.ui.mount(PANE)
  void ui.press({ key: 'f0110wer-Q1-more' })
  void ui.press({ key: 'f0110wer-Q1-more' })
  await clock.settle()
  release()
  await clock.settle()
  expect(writes.filter(p => p === inboxFile(FOLLOWER))).toHaveLength(1)
  expect(files.get(inboxFile(FOLLOWER))!.split('\n').filter(Boolean)).toHaveLength(1)
  await ui.unmount()
})

test('an option press and an [ask] sent at once both reach the follower inbox', async ($, on) => {
  const clock = mock.clock(on)
  let release!: () => void
  const { files } = harness(on, undefined, { files: group(), writeGate: new Promise<void>(r => (release = r)) })
  await start($)
  await clock.advance(2000)
  const ui = await $.ui.mount(PANE)
  void ui.press({ key: 'f0110wer-Q1-2' })
  void ui.press({ key: 'f0110wer-Q1-more' })
  await clock.settle()
  release()
  await clock.settle()
  const lines = files.get(inboxFile(FOLLOWER))!.split('\n').filter(Boolean).map(l => JSON.parse(l) as { option?: number; explain?: true })
  expect(lines).toHaveLength(2)
  expect(lines.find(l => l.option === 2)).toBeDefined()
  expect(lines.find(l => l.explain)).toBeDefined()
  await ui.unmount()
})

test('session.start firing again leaves one 60 s tick timer', async ($, on) => {
  const clock = mock.clock(on)
  const existsLog: string[] = []
  harness(on, undefined, { existsLog })
  await start($)
  await ask($, { text: 'see /work/a.md' })
  await start($)
  await start($)
  const ui = await $.ui.mount(PANE)
  existsLog.length = 0
  await clock.advance(60_000)
  expect(existsLog).toEqual(['/work/a.md'])
  await ui.unmount()
})

test('asksInChat catches a question left in chat and lets a plain report pass', () => {
  expect(asksInChat('Done. Which one do you want?')).toBe(true)
  expect(asksInChat('Two ways:\nWhich layout?\n1. dock right\n2. float')).toBe(true)
  expect(asksInChat('1. dock right\n2. float\nLean 1. Reason: fewer moves.')).toBe(true)
  expect(asksInChat('Tests pass.\n\nUnresolved questions:\n- keep the old flag?')).toBe(true)
  expect(asksInChat('Tests pass.\n\nUnresolved questions: none')).toBe(false)
  expect(asksInChat('Steps done:\n1. built\n2. tested')).toBe(false)
  expect(asksInChat('Q3 on board. Lean 2: smaller diff.')).toBe(false)
  expect(asksInChat('Fixed. Let me know if you want more?')).toBe(false)
  expect(asksInChat('All green, committed.')).toBe(false)
  expect(asksInChat('Fixed the bug. No unresolved questions. Tests pass.')).toBe(false)
  expect(asksInChat('Updated the skill so reports list unresolved questions at the end.')).toBe(false)
  expect(asksInChat('Tests pass.\n\nUnresolved questions: N/A')).toBe(false)
  expect(asksInChat('Done. Tests pass.\n\nHow to run: make test')).toBe(false)
})

const REMINDER = /^qboard reminder:/

async function turn($: Engine, clock: ReturnType<typeof mock.clock>, answer: string, opts: { text?: string; during?: () => Promise<unknown>; isAborted?: boolean } = {}) {
  await $.turn.start({ text: opts.text ?? 'go', turnId: 't' })
  await opts.during?.()
  await $.turn.complete({ answer, durationMs: 1, isAborted: !!opts.isAborted, turnId: 't', reason: opts.isAborted ? 'aborted' : 'answer' })
  await clock.advance(0)
}

test('a turn that ends on a question in chat gets a board reminder', async ($, on) => {
  const { seen } = harness(on)
  const clock = mock.clock(on)
  await start($)
  await turn($, clock, 'Which layout do you want?')
  const sent = seen.filter(s => REMINDER.test(s.text))
  expect(sent).toHaveLength(1)
  expect(sent[0]!.text).toContain('mcp__qboard__ask')
})

test('while a card is discussed, a question in chat gets no reminder until the card is answered', async ($, on) => {
  const { seen } = harness(on)
  const clock = mock.clock(on)
  await start($)
  await ask($, { text: 'Push?', options: ['Push both', 'Hold'] })
  await type($, 'Q1 discuss')
  await turn($, clock, 'Hold is safer. What worries you about waiting?')
  expect(seen.filter(s => REMINDER.test(s.text))).toHaveLength(0)
  await type($, 'Q1 2')
  await turn($, clock, 'Which layout do you want?')
  expect(seen.filter(s => REMINDER.test(s.text))).toHaveLength(1)
})

test('a discussed card that was answered and then reopened by explain gets reminders again', async ($, on) => {
  const { seen } = harness(on)
  const clock = mock.clock(on)
  await start($)
  await ask($, { text: 'Push?', options: ['Push both', 'Hold'] })
  await type($, 'Q1 discuss')
  await type($, 'Q1 2')
  await turn($, clock, 'Recorded.')
  await $.tool.call({ tool: 'mcp__qboard__explain', id: 'Q1', text: 'Hold ships later.' })
  await turn($, clock, 'Which layout do you want?')
  expect(seen.filter(s => REMINDER.test(s.text))).toHaveLength(1)
})

test('/clear ends a discuss: the next question in chat gets a reminder', async ($, on) => {
  const { seen } = harness(on)
  const clock = mock.clock(on)
  await start($)
  await ask($, { text: 'Push?', options: ['Push both', 'Hold'] })
  await type($, 'Q1 discuss')
  await $.session.end({ reason: 'clear', sessionId: SID, resume: { id: SID } })
  await turn($, clock, 'Which layout do you want?')
  expect(seen.filter(s => REMINDER.test(s.text))).toHaveLength(1)
})

test('no reminder after ask or edit in the turn, an abort, a subagent turn, or a plain report', async ($, on) => {
  const { seen } = harness(on)
  const clock = mock.clock(on)
  await start($)
  await turn($, clock, 'Which layout?', { during: () => ask($, { text: 'Layout?', options: ['a', 'b'] }) })
  await turn($, clock, 'Which layout?', { during: () => $.tool.call({ tool: 'mcp__qboard__edit', id: 'Q1', text: 'Pane layout?' }) })
  await turn($, clock, 'Which layout?', { isAborted: true })
  await turn($, clock, 'Committed, tests pass.')
  await $.turn.complete({ answer: 'Which layout?', durationMs: 1, isAborted: false, turnId: 's', reason: 'answer', agentId: 'a1' })
  await clock.advance(0)
  expect(seen.filter(s => REMINDER.test(s.text))).toHaveLength(0)
})

test('the reminder turn itself is never reminded, the next real turn is', async ($, on) => {
  const { seen } = harness(on)
  const clock = mock.clock(on)
  await start($)
  await turn($, clock, 'Which layout?')
  const reminder = seen.filter(s => REMINDER.test(s.text))
  expect(reminder).toHaveLength(1)
  await turn($, clock, 'Which layout?', { text: reminder[0]!.text })
  expect(seen.filter(s => REMINDER.test(s.text))).toHaveLength(1)
  await turn($, clock, 'Which pane?')
  expect(seen.filter(s => REMINDER.test(s.text))).toHaveLength(2)
})

test('a dropped reminder is logged and not retried', async ($, on) => {
  const { seen, logs } = harness(on, undefined, { dropSubmit: { reason: 'a Stop stands' } })
  const clock = mock.clock(on)
  await start($)
  await turn($, clock, 'Which layout?')
  await turn($, clock, 'Committed.')
  expect(seen).toHaveLength(0)
  expect(logs.filter(l => l.includes('question reminder dropped'))).toHaveLength(1)
})

test('a follower is told to put the question on its board', async ($, on) => {
  const { seen } = harness(on, undefined, { files: { [memberFile(SID)]: JSON.stringify({ role: 'follower', group: 'g' }) } })
  const clock = mock.clock(on)
  await start($)
  await turn($, clock, 'Tests pass.\n\nUnresolved questions:\n- keep the flag?')
  const sent = seen.filter(s => REMINDER.test(s.text))
  expect(sent).toHaveLength(1)
  expect(sent[0]!.text).toContain('mcp__qboard__ask')
  expect(sent[0]!.text).toContain("leader's pane")
  expect(sent[0]!.text).not.toContain('SendMessage')
})

test('a headless session gets no reminder', async ($, on) => {
  const { seen } = harness(on)
  const clock = mock.clock(on)
  await $.session.start({ surface: 'terminal', isInteractive: false, cwd: '/work' })
  await turn($, clock, 'Which layout?')
  expect(seen.filter(s => REMINDER.test(s.text))).toHaveLength(0)
})

const GOLDEN = { terminal: TERMINAL_PANE_GOLDEN, desktop: DESKTOP_PANE_GOLDEN } as const

const paneDump = async (ui: { drawn: () => Promise<unknown> }) =>
  JSON.stringify(await ui.drawn())
    .replace(/"handle":\d+/g, '"handle":H')
    .replace(/"\d+h(\d+m)?"/g, '"AGE"')

for (const surface of ['terminal', 'desktop'] as const) {
  const expectGolden = (tag: string, dump: string) => expect(dump).toBe(GOLDEN[surface][tag] ?? `missing ${tag}`)

  test(`the ${surface} pane draws the same tree across board states`, async ($, on) => {
    const clock = mock.clock(on)
    const { put } = harness(on, undefined, { files: group({ '/work/a.md': 'x' }) })
    await start($)
    const ui = await $.ui.mount({ ...PANE, surface })
    expectGolden('board-empty', await paneDump(ui))
    await ask($, { text: 'Writer? see /work/a.md', options: ['CLI', 'mod tool'], notes: ['fast', ''], lean: 2 })
    await ask($, { text: 'Layout?' })
    await ask($, { text: 'Gone?' })
    await $.tool.call({ tool: 'mcp__qboard__close', id: 'Q3', reason: 'moot' })
    await $.tool.call({ tool: 'mcp__qboard__explain', id: 'Q2', text: 'because' })
    await clock.advance(2000)
    expectGolden('board-rich', await paneDump(ui))
    await ui.press({ key: 'Q1-later' })
    expectGolden('board-later', await paneDump(ui))
    await ui.press({ key: 'Q1-unpark' })
    await ui.press({ key: 'Q2-expand' })
    expectGolden('board-card-expanded', await paneDump(ui))
    await ui.press({ key: 'Q2-fold' })
    await ui.press({ key: 'f0110wer-fold' })
    expectGolden('board-follower-collapsed', await paneDump(ui))
    await ui.press({ key: 'f0110wer-hide' })
    expectGolden('board-follower-hidden', await paneDump(ui))
    await ui.press({ key: 'f0110wer-show' })
    await ui.press({ key: 'f0110wer-Q1-expand' }) // gitleaks:allow
    await ui.press({ key: 'f0110wer-Q1-2' })
    expectGolden('board-follower-sent', await paneDump(ui))
    put(fileOf(FOLLOWER), JSON.stringify({ ...followerBoard, items: [] }))
    await clock.advance(2000)
    await type($, 'Q1 2')
    expectGolden('board-answered', await paneDump(ui))
    await ui.press({ key: 'done' })
    expectGolden('board-done-open', await paneDump(ui))
    await ui.press({ key: 'mode' })
    expectGolden('board-fill-mode', await paneDump(ui))
    await ui.unmount()
  })

  test(`the ${surface} pane draws the same tree with links`, async ($, on) => {
    mock.clock(on)
    const longDir = `/work/${'deep/'.repeat(12)}`
    harness(on, undefined, {
      files: { '/work/plan.html': 'x', [`${longDir}sota-agent-sandbox.html`]: 'x' },
      statMtimes: { '/work/plan.html': Date.now(), [`${longDir}sota-agent-sandbox.html`]: Date.now() - (5 * 60 + 16) * 60_000 },
    })
    await start($)
    await link($, { target: `${longDir}sota-agent-sandbox.html`, label: 'agent sandbox SOTA' })
    await link($, { target: 'plan.html', label: 'qlinks plan' })
    await link($, { target: 'https://github.com/o/r/pull/12', label: 'PR #12' })
    const ui = await $.ui.mount({ ...PANE, surface })
    expectGolden('board-links', await paneDump(ui))
    await ui.press({ key: 'links-more' })
    expectGolden('board-links-open', await paneDump(ui))
    expect(await ui.find({ type: 'Text', text: '5h16m' })).toBeDefined()
    await ui.press({ key: 'links-less' })
    await ask($, { text: 'Ship?', options: ['yes', 'no'], lean: 1 })
    await ask($, { text: 'Rename?', options: ['a', 'b'], lean: 2 })
    expectGolden('board-links-questions', await paneDump(ui))
    await ui.unmount()
  })

  test(`the ${surface} pane at 40 columns keeps header, links, questions in order`, async ($, on) => {
    mock.clock(on)
    harness(on, undefined, { files: { '/work/plan.html': 'x' } })
    await start($)
    await link($, { target: 'plan.html', label: 'qlinks plan' })
    await link($, { target: 'https://github.com/o/r/pull/12', label: 'PR #12' })
    await ask($, { text: 'Ship the strip now?', options: ['yes', 'no'], lean: 1 })
    await ask($, { text: 'Rename?', options: ['a', 'b'] })
    const ui = await $.ui.mount({ ...PANE, surface, props: { ...PANE.props, bodyColumns: 40 } })
    await ui.input({ key: 'Q1-input', text: 'a long draft that does not fit in forty columns', kind: 'change' })
    expectGolden('narrow-40', await paneDump(ui))
    await ui.unmount()
  })

  test(`the ${surface} pane draws the same tree for queued cards`, async ($, on) => {
    mock.clock(on)
    harness(on, undefined, { dropSubmit: { reason: 'a Stop stands' } })
    await start($)
    await ask($, { text: 'Push?', options: ['Push both', 'Hold'] })
    await ask($, { text: 'Layout?' })
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'Q1-more' })
    expectGolden('queued-ask', await paneDump(ui))
    await ui.unmount()
  })
}

test('link pins a file or URL, newest first, the same target moves to the top', async ($, on) => {
  const { board } = harness(on, undefined, { files: { '/work/plans/x/plan.html': 'x', '/home/q/notes/a.md': 'y' } })
  await start($)
  expect((await link($, { target: 'plans/x/plan.html', label: '  qlinks   plan ' })).result).toBe('pinned "qlinks plan".')
  await link($, { target: '~/notes/a.md', label: 'notes' })
  await link($, { target: 'https://github.com/o/r/pull/12', label: 'PR #12' })
  await link($, { target: '/work/plans/x/plan.html', label: 'plan v2' })
  expect(board().links?.map(l => [l.target, l.label])).toEqual([
    ['/work/plans/x/plan.html', 'plan v2'],
    ['https://github.com/o/r/pull/12', 'PR #12'],
    ['/home/q/notes/a.md', 'notes'],
  ])
})

test('a pasted URL gets a label by host', () => {
  const p = new Date(1732512345 * 1000)
  const two = (n: number) => String(n).padStart(2, '0')
  const slack = `Slack ${two(p.getMonth() + 1)}-${two(p.getDate())} ${two(p.getHours())}:${two(p.getMinutes())}`
  const text = [
    'see https://github.com/someone/qflow/pull/12, and',
    '(https://github.com/o/r/issues/7)',
    'https://github.com/o/r/commit/0123456789abcdef https://github.com/o/r',
    'https://acme.slack.com/archives/C0123ABCD/p1732512345123456?thread_ts=1732512000.000100&cid=C0123ABCD',
    'https://acme.slack.com/archives/C0123ABCD',
    'https://linear.app/acme/issue/abc-1234/fix-the-thing.',
    'https://www.example.com/docs/guide/intro.html http://localhost:3000',
    'HTTPS://en.wikipedia.org/wiki/Foo_(bar)',
  ].join('\n')
  expect(pastedLinks(text).map(l => l.label)).toEqual(['PR #12 qflow', 'issue #7 r', 'r 0123456', 'o/r', slack])
  expect(pastedLinks(text.split('\n').slice(5).join('\n'))).toEqual([
    { target: 'https://linear.app/acme/issue/abc-1234/fix-the-thing', label: 'ABC-1234' },
    { target: 'https://www.example.com/docs/guide/intro.html', label: 'example.com intro.html' },
    { target: 'http://localhost:3000', label: 'localhost' },
    { target: 'https://en.wikipedia.org/wiki/Foo_(bar)', label: 'en.wikipedia.org Foo_(b…' },
  ])
  expect(pastedLinks(text)[4]!.target).toBe('https://acme.slack.com/archives/C0123ABCD/p1732512345123456?thread_ts=1732512000.000100&cid=C0123ABCD')
})

test('a pasted URL that looks like it carries a secret is never pinned, a repeat counts once', () => {
  const text = [
    'https://x.io/a?token=abc https://x.io/b?X-Amz-Signature=1 https://u:p@x.io/c',
    'https://x.io/d#access_token=abc https://x.io/e?api_key=1 https://x.io/f?page=2 https://x.io/f?page=2',
  ].join(' ')
  expect(pastedLinks(text).map(l => l.target)).toEqual(['https://x.io/f?page=2'])
  expect(pastedLinks('https://hooks.slack.com/services/T0/B0/x https://discord.com/api/webhooks/1/x https://api.telegram.org/bot1:x/getMe')).toEqual([])
})

test('a markdown link pins its URL once, a bad escape keeps the raw path part', () => {
  expect(pastedLinks('[https://github.com/o/r/pull/1](https://github.com/o/r/pull/1) [x](https://a.com)')).toEqual([
    { target: 'https://github.com/o/r/pull/1', label: 'PR #1 r' },
    { target: 'https://a.com', label: 'a.com' },
  ])
  expect(pastedLinks('https://example.com/100% https://example.com/a%20b https://example.com/x/%FF https://example.com/%E2%82')).toEqual([
    { target: 'https://example.com/100%', label: 'example.com 100%' },
    { target: 'https://example.com/a%20b', label: 'example.com a b' },
    { target: 'https://example.com/x/%FF', label: 'example.com %FF' },
    { target: 'https://example.com/%E2%82', label: 'example.com %E2%82' },
  ])
})

test('a prompt pins its pasted URLs, first on top, at most 5, keeping an agent label', async ($, on) => {
  const { board, seen } = harness(on)
  await start($)
  await link($, { target: 'https://github.com/o/r/pull/3', label: 'my fix' })
  await type($, 'look https://github.com/o/r/pull/3 and https://linear.app/m/issue/ABC-9 https://a.io/1 https://a.io/2 https://a.io/3 https://a.io/4')
  expect(seen.at(-1)!.context).toBeUndefined()
  expect(board().links?.map(l => l.label)).toEqual(['my fix', 'ABC-9', 'a.io 1', 'a.io 2', 'a.io 3'])
})

test('a meta prompt and a peer message pin nothing, a typed prompt does', async ($, on) => {
  const { board } = harness(on)
  await start($)
  await $.prompt.submit({ text: 'https://x.io/meta', isMeta: true, wait: false, origin: { kind: 'composer' } } as never)
  await type($, '<cross-session-message from="lead">PR https://github.com/o/r/pull/9</cross-session-message>')
  expect(board()).toBeNull()
  await type($, 'fix https://github.com/o/r/pull/8 please')
  expect(board().links?.map(l => l.label)).toEqual(['PR #8 r'])
})

test('link keeps the newest 20 and cuts a long label', async ($, on) => {
  const { board } = harness(on)
  await start($)
  for (let i = 1; i <= 21; i++) await link($, { target: `https://x.io/${i}`, label: `page ${i}` })
  await link($, { target: 'https://x.io/long', label: 'a label that goes on far too long' })
  const links = board().links!
  expect(links).toHaveLength(20)
  expect(links[0]).toMatchObject({ target: 'https://x.io/long', label: 'a label that goes on fa…' })
  expect(links.at(-1)!.target).toBe('https://x.io/3')
})

test('link refuses a missing file, another scheme and an empty label', async ($, on) => {
  const { board } = harness(on)
  await start($)
  expect(await link($, { target: 'gone.md', label: 'gone' })).toMatchObject({ isError: true, text: 'qboard: no file at /work/gone.md.' })
  expect(await link($, { target: 'javascript:alert(1)', label: 'x' })).toMatchObject({ isError: true, text: 'qboard: target must be an http(s) URL or a file path, got javascript:alert(1).' })
  expect(await link($, { target: 'https://x.io', label: '   ' })).toMatchObject({ isError: true, text: 'qboard: label is required.' })
  expect(board()).toBeNull()
})

test('link refuses a file that open would run, and the pane will not open one from an old board', async ($, on) => {
  const seed = { session: SID, next: 1, items: [], links: [{ target: '/work/run.command', label: 'run me', at: new Date().toISOString() }] }
  const { opened } = harness(on, seed, { files: { '/work/x.command': 'x' } })
  await start($)
  expect(await link($, { target: 'x.command', label: 'x' })).toMatchObject({ isError: true, text: 'qboard: a file pin must be a page, doc, image or data file (html md svg png jpg gif webp pdf txt json csv log).' })
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'link:/work/run.command' })
  expect(opened).toEqual([])
  await ui.unmount()
})

test('link stores the URL scheme in lowercase, takes a file name with a colon, refuses a folder', async ($, on) => {
  const { board } = harness(on, undefined, { files: { '/work/notes:v2.md': 'x', '/work/docs/a.md': 'y' } })
  await start($)
  await link($, { target: 'HTTPS://X.io/Pr', label: 'PR' })
  await link($, { target: 'notes:v2.md', label: 'notes v2' })
  expect(await link($, { target: 'docs', label: 'docs' })).toMatchObject({ isError: true, text: 'qboard: no file at /work/docs.' })
  expect(board().links?.map(l => l.target)).toEqual(['/work/notes:v2.md', 'https://X.io/Pr'])
})

test('the pane opens a link and [x] removes it', async ($, on) => {
  const { board, opened } = harness(on, undefined, { files: { '/work/plan.html': 'x' } })
  await start($)
  await link($, { target: 'plan.html', label: 'qlinks plan' })
  await link($, { target: 'https://x.io/pr', label: 'PR #12' })
  const ui = await $.ui.mount(PANE)
  expect((await ui.find({ type: 'Box', key: 'links' }))?.text).toBe('↗[📄 qlinks plan•][\uf0ac  PR #12•][edit]')
  expect(await ui.find({ type: 'Button', key: 'link-x:/work/plan.html' })).toBeUndefined()
  await ui.press({ key: 'links-more' })
  expect((await ui.find({ type: 'Button', key: 'link:/work/plan.html' }))?.text).toBe('📄 qlinks plan')
  expect(await ui.find({ type: 'Text', text: 'x.io/pr' })).toBeDefined()
  await ui.press({ key: 'link:/work/plan.html' })
  expect(opened).toEqual([['open', '/work/plan.html']])
  await ui.press({ key: 'link-x:/work/plan.html' })
  expect(board().links?.map(l => l.label)).toEqual(['PR #12'])
  expect(await ui.find({ type: 'Button', key: 'link:/work/plan.html' })).toBeUndefined()
  await ui.unmount()
})

test('a file link ages from its last write, a URL from its pin', async ($, on) => {
  const clock = mock.clock(on)
  const statMtimes = { '/work/plan.html': Date.now() - 3 * 3600_000 }
  harness(on, undefined, { files: { '/work/plan.html': 'x' }, statMtimes })
  await start($)
  await link($, { target: 'plan.html', label: 'qlinks plan' })
  await link($, { target: 'https://x.io/pr', label: 'PR #12' })
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'links-more' })
  expect((await ui.findAll({ type: 'Text', text: /^\d+h|^\d+m$/ })).map(t => t.text)).toEqual(['3h', '0m'])
  statMtimes['/work/plan.html'] = Date.now()
  await clock.advance(60_000)
  expect((await ui.findAll({ type: 'Text', text: /^\d+h|^\d+m$/ })).map(t => t.text)).toEqual(['0m', '0m'])
  await ui.unmount()
})

test('a file target splits into a dim folder and a bright file name, a URL stays whole', () => {
  expect(targetParts('/home/me/w/plan.html', '/home/me')).toEqual({ dir: '~/w/', name: 'plan.html' })
  expect(targetParts('https://x.io/a/b', '/home/me')).toEqual({ dir: 'x.io/a/b', name: '' })
})

test('a link icon shows its kind', () => {
  expect(['https://x.io/pr', '/w/plan.HTML', '/w/notes.md', '/w/shot.png', '/w/data.json'].map(t => linkIcon(t))).toEqual(['🌐', '📄', '📝', '📷', '📎'])
  const urls = ['https://github.com/o/r/pull/1', 'https://github.com/o/r/issues/2', 'https://github.com/o/r/commit/abc', 'https://github.com/o/r', 'https://m.slack.com/archives/C1', 'https://app.datadoghq.com/logs', 'https://grafana.example.net/d/x', 'https://linear.app/m/issue/ABC-1', 'http://localhost:3000', 'https://x.io/pr']
  expect(urls.map(t => linkIcon(t))).toEqual(['🔀', '🐛', '🔖', '🐙', '💬', '🐶', '📈', '🎫', '🏠', '🌐'])
  expect(urls.map(t => linkIcon(t, true))).toEqual(['\uf407 ', '\uf41b ', '\uf417 ', '\uf09b ', '\ue8a4 ', '\u{f0a43} ', '\ue7f3 ', '\u{f0516} ', '\u{f02dc} ', '\uf0ac '])
  expect(linkIcon('/w/plan.html', true)).toBe('📄')
})

test('a link to notion, a google doc or sheet, youtube, facebook or tiktok shows its own icon', () => {
  const urls: [string, string, string][] = [
    ['https://www.notion.so/team/Page-abc123', '📓', '\ue848 '],
    ['https://acme.notion.site/Page-abc', '📓', '\ue848 '],
    ['https://notion.site/x', '📓', '\ue848 '],
    ['https://docs.google.com/document/d/1abc/edit', '📃', '\u{f0219} '],
    ['https://docs.google.com/spreadsheets/d/1abc/edit#gid=0', '📊', '\u{f09f7} '],
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', '📺', '\u{f05c3} '],
    ['https://m.youtube.com/watch?v=x', '📺', '\u{f05c3} '],
    ['https://youtu.be/dQw4w9WgXcQ', '📺', '\u{f05c3} '],
    ['https://www.facebook.com/groups/1', '👥', '\uf09a '],
    ['https://m.facebook.com/x', '👥', '\uf09a '],
    ['https://fb.com/x', '👥', '\uf09a '],
    ['https://www.tiktok.com/@a/video/1', '🎵', '\u{f0387} '],
    ['https://vm.tiktok.com/ZM1/', '🎵', '\u{f0387} '],
  ]
  for (const [url, emoji, nerd] of urls) {
    expect([url, linkIcon(url)]).toEqual([url, emoji])
    expect([url, linkIcon(url, true)]).toEqual([url, nerd])
  }
  expect(['https://docs.google.com/presentation/d/1', 'https://notnotion.so/x', 'https://youtube.com.evil.io/x'].map(t => linkIcon(t))).toEqual(['🌐', '🌐', '🌐'])
})

test('a pasted google doc, google sheet or youtube video link gets a readable label', () => {
  const text = 'https://docs.google.com/document/d/1abc/edit https://docs.google.com/spreadsheets/d/1abc/edit https://www.youtube.com/watch?v=x'
  expect(pastedLinks(text).map(l => l.label)).toEqual(['Google Doc', 'Google Sheet', 'YouTube video'])
})

test('the band shows the first 4 links by rank, a fresh link past them, +N for the rest, above the questions', async ($, on) => {
  const old = new Date(Date.now() - 3600_000).toISOString()
  const now = new Date().toISOString()
  const links = [
    { target: 'https://x.io/new', label: 'new', at: now },
    ...[3, 2, 1].map(n => ({ target: `https://x.io/${n}`, label: `page ${n}`, at: old })),
    { target: '/work/plan.html', label: 'plan', at: old },
    { target: 'https://github.com/o/r/actions/runs/9', label: 'CI', at: old },
    { target: 'https://github.com/o/r/pull/12', label: 'PR', at: old },
    { target: 'https://linear.app/o/issue/ABC-1', label: 'ABC-1', at: old },
  ]
  const { opened } = harness(on, { ...EMPTY_BOARD, session: SID, links })
  await start($)
  const band = await $.ui.mount(BAND)
  expect(await band.find({ type: 'Button', key: 'open-pane' })).toBeUndefined()
  expect((await band.find({ type: 'Box', key: 'links' }))?.text).toBe('↗[\u{f0516}  ABC-1][\uf407  PR][\uf09b  CI][📄 plan][\uf0ac  new•][+3]')
  expect(await band.find({ type: 'Box', key: 'questions' })).toBeUndefined()
  await band.press({ key: 'link:https://x.io/new' })
  expect(opened).toEqual([['open', 'https://x.io/new']])
  await ask($, { text: 'A?' })
  expect((await band.find({ type: 'Button', key: 'open-pane' }))?.text).toBe('[open]')
  expect((await band.find({ type: 'Box', key: 'questions' }))?.text).toContain('[open]')
  expect((await band.drawn() as { children: { props: { key?: string } }[] }).children.map(c => c.props.key)).toEqual(['links', 'questions'])
  await band.unmount()
  const desktop = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await desktop.find({ type: 'Button', key: 'link:https://x.io/new' }))?.text).toBe('🌐 new •')
  expect((await desktop.find({ type: 'Button', key: 'links-more' }))?.text).toBe('+3')
  await desktop.unmount()
})

test('the band with no board links draws nothing', async ($, on) => {
  harness(on)
  await start($)
  const empty = await $.ui.mount(BAND)
  expect(await empty.find({ type: 'Button' })).toBeUndefined()
  await empty.unmount()
})

test('/clear leaves the links behind with the old session', async ($, on) => {
  const clock = mock.clock(on)
  const h = harness(on)
  await start($)
  await link($, { target: 'https://x.io/pr', label: 'PR #12' })
  await switchSession($, clock, h, 'clear', 'sess-2')
  expect(h.board('sess-2').links).toBeUndefined()
})

test('movesIn reads mv and git mv, follows cd and git -C, keeps quoted spaces', () => {
  expect(movesIn('mv a.md "b c.md"', '/w', '/h')).toEqual([{ from: '/w/a.md', to: '/w/b c.md' }])
  expect(movesIn('cd plans && git mv -k x.md y.md ~/arch/', '/w', '/h')).toEqual([
    { from: '/w/plans/x.md', to: '/h/arch' },
    { from: '/w/plans/y.md', to: '/h/arch' },
  ])
  expect(movesIn('git -C /r mv old new; ls', '/w', '/h')).toEqual([{ from: '/r/old', to: '/r/new' }])
  expect(movesIn('cp a b && git log mv', '/w', '/h')).toEqual([])
  expect(movesIn('mv x.md y.md 2>/dev/null', '/w', '/h')).toEqual([{ from: '/w/x.md', to: '/w/y.md' }])
  expect(movesIn('mv x.md y.md > log # rename', '/w', '/h')).toEqual([{ from: '/w/x.md', to: '/w/y.md' }])
  expect(movesIn('cd ~ && mv a b; cd && mv c d', '/w', '/h')).toEqual([
    { from: '/h/a', to: '/h/b' },
    { from: '/h/c', to: '/h/d' },
  ])
})

const bash = ($: Engine, command: string) => $.tool.call({ tool: 'Bash', command })

function fakeBash(on: Parameters<typeof harness>[0], h: ReturnType<typeof harness>, run: (command: string) => { created?: string[] } | void) {
  on('tool.run', { tool: 'Bash' }, ($, e) => {
    const created = run(e.command)?.created ?? []
    return { result: { stdout: '', stderr: '', interrupted: false, bashEditDiff: { files: created.map(filePath => ({ filePath, hunks: [], created: true as const })), moreFiles: 0 } } }
  })
  return (from: string, to: string) => {
    h.put(to, h.files.get(from)!)
    h.files.delete(from)
  }
}

test('a pinned file moved by mv keeps its pin under the new path', async ($, on) => {
  const h = harness(on, undefined, { files: { '/work/plans/x/plan.html': 'x', '/work/other.md': 'o' } })
  const move = fakeBash(on, h, c => (c.startsWith('mv') ? move('/work/plans/x/plan.html', '/home/q/arch/t/plan.html') : undefined))
  await start($)
  await link($, { target: 'plans/x/plan.html', label: 'plan' })
  await link($, { target: 'other.md', label: 'other' })
  await bash($, 'mv plans/x/plan.html ~/arch/t/')
  expect(h.board().links?.map(l => [l.target, l.label])).toEqual([
    ['/work/other.md', 'other'],
    ['/home/q/arch/t/plan.html', 'plan'],
  ])
})

test('a moved folder carries the pins inside it', async ($, on) => {
  const h = harness(on, undefined, { files: { '/work/plans/x/plan.html': 'x' } })
  const move = fakeBash(on, h, () => move('/work/plans/x/plan.html', '/home/q/arch/t/plan.html'))
  await start($)
  await link($, { target: 'plans/x/plan.html', label: 'plan' })
  await bash($, 'git mv plans/x /home/q/arch/t')
  expect(h.board().links?.map(l => l.target)).toEqual(['/home/q/arch/t/plan.html'])
})

test('a script move is found by the edit diff, a move of another file changes nothing', async ($, on) => {
  const h = harness(on, undefined, { files: { '/work/a/plan.html': 'x', '/work/b.md': 'b' } })
  const move = fakeBash(on, h, c => {
    if (c === './reorg.sh') return (move('/work/a/plan.html', '/work/z/plan.html'), { created: ['/work/z/plan.html'] })
    if (c === 'mv b.md c.md') move('/work/b.md', '/work/c.md')
  })
  await start($)
  await link($, { target: 'a/plan.html', label: 'plan' })
  await bash($, './reorg.sh')
  expect(h.board().links?.map(l => l.target)).toEqual(['/work/z/plan.html'])
  await bash($, 'mv b.md c.md')
  expect(h.board().links?.map(l => l.target)).toEqual(['/work/z/plan.html'])
})

test('a pinned file deleted with no new path loses its pin', async ($, on) => {
  const h = harness(on, undefined, { files: { '/work/a.md': 'a', '/work/b.md': 'b' } })
  fakeBash(on, h, () => void h.files.delete('/work/a.md'))
  await start($)
  await link($, { target: 'a.md', label: 'a' })
  await link($, { target: 'b.md', label: 'b' })
  await link($, { target: 'https://x.io/pr', label: 'PR' })
  await bash($, 'rm a.md')
  expect(h.board().links?.map(l => l.target)).toEqual(['https://x.io/pr', '/work/b.md'])
})

test('removedIn reads rm, git rm and mv sources, follows cd and git -C', () => {
  expect(removedIn('rm -rf plans/x a.md', '/w', '/h')).toEqual(['/w/plans/x', '/w/a.md'])
  expect(removedIn('cd p && git rm -f a.md; git -C /r rm b.md', '/w', '/h')).toEqual(['/w/p/a.md', '/r/b.md'])
  expect(removedIn('mv a.md b.md', '/w', '/h')).toEqual(['/w/a.md'])
  expect(movesIn('git -C rm mv a b', '/w', '/h')).toEqual([{ from: '/w/rm/a', to: '/w/rm/b' }])
  expect(removedIn('git stash -u && git checkout main && make build > rm.log', '/w', '/h')).toEqual([])
})

test('a pin whose file vanishes without the command naming it stays', async ($, on) => {
  const h = harness(on, undefined, { files: { '/work/a.md': 'a' } })
  fakeBash(on, h, () => void h.files.delete('/work/a.md'))
  await start($)
  await link($, { target: 'a.md', label: 'a' })
  await bash($, 'git stash -u')
  await bash($, 'git checkout other')
  expect(h.board().links?.map(l => l.target)).toEqual(['/work/a.md'])
})

test('rm of a parent folder or git rm drops the pin, mv to an unknown place drops it too', async ($, on) => {
  const h = harness(on, undefined, { files: { '/work/d/a.md': 'a', '/work/b.md': 'b', '/work/c.md': 'c' } })
  fakeBash(on, h, () => {
    h.files.clear()
  })
  await start($)
  await link($, { target: 'd/a.md', label: 'a' })
  await link($, { target: 'b.md', label: 'b' })
  await link($, { target: 'c.md', label: 'c' })
  await bash($, 'rm -rf d')
  expect(h.board().links?.map(l => l.target)).toEqual(['/work/c.md', '/work/b.md'])
  await bash($, 'git rm b.md')
  expect(h.board().links?.map(l => l.target)).toEqual(['/work/c.md'])
  await bash($, 'mv c.md /nowhere/c.md')
  expect(h.board().links).toEqual([])
})

test('a relative cd in the command is read against the cwd from before the call', async ($, on) => {
  const cwd = { value: '/work' }
  const h = harness(on, undefined, { files: { '/work/plans/x.md': 'x' }, cwd })
  const move = fakeBash(on, h, () => {
    move('/work/plans/x.md', '/work/plans/y.md')
    cwd.value = '/work/plans'
  })
  await start($)
  await link($, { target: 'plans/x.md', label: 'x' })
  await bash($, 'cd plans && mv x.md y.md')
  expect(h.board().links?.map(l => l.target)).toEqual(['/work/plans/y.md'])
})

test('two pins moved onto one path keep a single pin', async ($, on) => {
  const h = harness(on, undefined, { files: { '/work/a/p.md': 'a', '/work/b/p.md': 'b' } })
  const move = fakeBash(on, h, () => {
    move('/work/a/p.md', '/work/d/p.md')
    h.files.delete('/work/b/p.md')
  })
  await start($)
  await link($, { target: 'a/p.md', label: 'a' })
  await link($, { target: 'b/p.md', label: 'b' })
  await bash($, 'mv a/p.md b/p.md d/')
  expect(h.board().links?.map(l => l.target)).toEqual(['/work/d/p.md'])
})

const tool = ($: Engine, name: string, input: Record<string, unknown> = {}) => $.tool.call({ tool: `mcp__qboard__${name}`, ...input } as never)

test('links lists the pins newest first, with label, target and age', async ($, on) => {
  harness(on, undefined, { files: { '/work/a.md': 'a' } })
  await start($)
  expect((await tool($, 'links')).result).toBe('no links pinned.')
  await link($, { target: 'a.md', label: 'notes' })
  await link($, { target: 'https://x.io/pr', label: 'PR' })
  expect((await tool($, 'links')).result).toMatch(/^PR \| https:\/\/x\.io\/pr \| \d+m\nnotes \| \/work\/a\.md \| \S+$/)
})

test('link_edit changes target and label in place, refuses an unknown pin, a missing file and a taken target', async ($, on) => {
  const h = harness(on, undefined, { files: { '/work/a.md': 'a', '/work/b.md': 'b' } })
  await start($)
  await link($, { target: 'a.md', label: 'notes' })
  await link($, { target: 'https://x.io/pr', label: 'PR' })
  expect((await tool($, 'link_edit', { target: 'a.md', to: 'b.md', label: 'new notes' })).result).toBe('link updated: /work/b.md.')
  expect((await tool($, 'link_edit', { target: 'https://x.io/pr', label: 'PR #12' })).result).toBe('link updated: https://x.io/pr.')
  expect(h.board().links?.map(l => [l.target, l.label])).toEqual([
    ['https://x.io/pr', 'PR #12'],
    ['/work/b.md', 'new notes'],
  ])
  expect((await tool($, 'link_edit', { target: 'zz.md', label: 'x' })).isError).toBe(true)
  expect((await tool($, 'link_edit', { target: 'b.md', to: 'gone.md' })).isError).toBe(true)
  expect((await tool($, 'link_edit', { target: 'b.md', to: 'https://x.io/pr' })).isError).toBe(true)
  expect((await tool($, 'link_edit', { target: 'b.md' })).isError).toBe(true)
})

test('unlink removes a pin by its target, an unknown one is refused', async ($, on) => {
  const h = harness(on, undefined, { files: { '/work/a.md': 'a' } })
  await start($)
  await link($, { target: 'a.md', label: 'notes' })
  await link($, { target: 'https://x.io/pr', label: 'PR' })
  expect((await tool($, 'unlink', { target: '/work/a.md' })).result).toBe('unpinned /work/a.md.')
  expect((await tool($, 'unlink', { target: 'a.md' })).isError).toBe(true)
  expect(h.board().links?.map(l => l.target)).toEqual(['https://x.io/pr'])
})

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const autoBoard = (autoAt: string, sid = SID): Board => ({
  session: sid,
  next: 2,
  items: [{ kind: 'q', id: 'Q1', text: 'Spawn a follower?', options: ['Spawn', 'Hold'], lean: 1, autoAt, status: 'open', at: ago(31) }],
})

test('a reversible ask with a lean gets a timer, default 2 minutes; bad timer input is refused', async ($, on) => {
  mock.clock(on)
  const { board } = harness(on)
  await start($)
  const r = await ask($, { text: 'Spawn?', options: ['Spawn', 'Hold'], lean: 1, reversible: true })
  await ask($, { text: 'Close?', options: ['Close', 'Keep'], lean: 1, reversible: true, default_after: 5 })
  await ask($, { text: 'Push?', options: ['Push', 'Hold'], lean: 1 })
  const [q1, q2, q3] = board().items
  expect(Date.parse(q1!.autoAt!) - Date.parse(q1!.at)).toBe(2 * 60_000)
  expect(Date.parse(q2!.autoAt!) - Date.parse(q2!.at)).toBe(5 * 60_000)
  expect(q3!.autoAt).toBeUndefined()
  expect(r.result).toContain(`Option 1 runs on its own at ${q1!.autoAt}`)
  expect((await ask($, { text: 'X?', options: ['a'], reversible: true })).text).toBe('qboard: reversible needs a lean to apply.')
  expect((await ask($, { text: 'X?', options: ['a'], lean: 1, default_after: 5 })).text).toContain('default_after')
  expect((await ask($, { text: 'X?', options: ['a'], lean: 1, reversible: true, default_after: 0 })).text).toContain('default_after')
})

test('an open card counts down to its auto pick and does not fire early', async ($, on) => {
  const clock = mock.clock(on)
  const { seen } = harness(on, autoBoard(new Date(Date.now() + 12 * 60_000).toISOString()))
  await start($)
  await clock.advance(2000)
  expect(seen).toHaveLength(0)
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: 'auto Q1.1 in 12m if no answer' })).toBeDefined()
  await ui.unmount()
})

test('a due lean is sent once, marked auto, and the card stays with [undo]', async ($, on) => {
  const clock = mock.clock(on)
  const { board, seen } = harness(on, autoBoard(ago(1)))
  await start($)
  await clock.advance(2000)
  await clock.advance(2000)
  expect(seen.map(s => s.text)).toEqual(['Q1 1 (Spawn) (auto: no answer in 30 min)'])
  expect(board().items[0]).toMatchObject({ status: 'answered', answer: { option: 1, auto: true } })
  expect(board().items[0]!.autoAt).toBeUndefined()
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: 'auto: Q1.1 Spawn' })).toBeDefined()
  await ui.press({ key: 'done' })
  expect(await ui.find({ type: 'Text', text: '=> Q1.1 Spawn (auto)' })).toBeDefined()
  await ui.press({ key: 'Q1-undo' })
  expect(seen.at(-1)!.text).toBe('Q1 undo (auto pick 1 "Spawn"): revert it, then wait for my answer')
  expect(board().items[0]).toMatchObject({ status: 'open', thread: [{ who: 'claude', text: 'reopened, was answered: 1 "Spawn" (auto)' }] })
  expect(board().items[0]!.autoAt).toBeUndefined()
  expect(await ui.find({ type: 'Button', key: 'Q1-undo' })).toBeUndefined()
  await clock.advance(2000)
  expect(seen).toHaveLength(2)
  await ui.unmount()
})

test('a headless session never runs a lean on its own', async ($, on) => {
  const clock = mock.clock(on)
  const { seen } = harness(on, autoBoard(ago(1)))
  await $.session.start({ surface: 'terminal', isInteractive: false, cwd: '/work' })
  await clock.advance(2000)
  expect(seen).toHaveLength(0)
})

test('a typed Q<n> undo reopens an auto pick and tells claude to revert; lines after it still answer', async ($, on) => {
  const { board, seen } = harness(on, {
    session: SID,
    next: 3,
    items: [
      { kind: 'q', id: 'Q1', text: 'Spawn?', options: ['Spawn', 'Hold'], lean: 1, status: 'answered', at: ago(40), answer: { option: 1, at: ago(5), auto: true } },
      { kind: 'q', id: 'Q2', text: 'Close?', options: ['Close', 'Keep'], status: 'answered', at: ago(40), answer: { option: 1, at: ago(5) } },
      { kind: 'q', id: 'Q3', text: 'Name?', options: ['qboard', 'qb'], status: 'open', at: ago(40) },
    ],
  })
  await start($)
  await type($, 'Q1 undo\nQ3 1')
  expect(board().items[0]!.status).toBe('open')
  expect(board().items[2]).toMatchObject({ status: 'answered', answer: { option: 1 } })
  expect(seen.at(-1)!.context?.[0]).toContain('the user undid the auto pick of Q1 "Spawn?" (it was option 1 "Spawn")')
  await type($, 'Q2 undo')
  expect(seen.at(-1)!.context?.join(' ')).not.toContain('undid')
  expect(board().items[1]!.status).toBe('answered')
})

test('a typed undo followed by a new pick of the same card answers it with that pick', async ($, on) => {
  const { board, seen } = harness(on, {
    session: SID,
    next: 2,
    items: [{ kind: 'q', id: 'Q1', text: 'Spawn?', options: ['Spawn', 'Hold'], lean: 1, status: 'answered', at: ago(40), answer: { option: 1, at: ago(5), auto: true } }],
  })
  await start($)
  await type($, 'Q1 undo\nQ1 2')
  expect(board().items[0]).toMatchObject({ status: 'answered', answer: { option: 2 } })
  expect(board().items[0]!.answer!.auto).toBeUndefined()
  expect(seen.at(-1)!.context?.join(' ')).not.toContain('already answered')
})

test('explain or discuss on a card stops its timer', async ($, on) => {
  const clock = mock.clock(on)
  const { board, seen } = harness(on, {
    session: SID,
    next: 3,
    items: [
      { kind: 'q', id: 'Q1', text: 'Spawn?', options: ['Spawn', 'Hold'], lean: 1, autoAt: ago(-5), status: 'open', at: ago(25) },
      { kind: 'q', id: 'Q2', text: 'Close?', options: ['Close', 'Keep'], lean: 1, autoAt: ago(-5), status: 'open', at: ago(25) },
    ],
  })
  await start($)
  await type($, 'Q1 explain')
  await type($, 'Q2 discuss')
  expect(board().items.map(q => q.autoAt)).toEqual([undefined, undefined])
  await clock.advance(2000)
  expect(seen.map(s => s.text)).toEqual(['Q1 explain', 'Q2 discuss'])
})

test('a leader sees a follower\'s auto pick and [undo] writes an undo line the follower sends', async ($, on) => {
  const clock = mock.clock(on)
  const autoPicked: Board = {
    ...followerBoard,
    items: [{ ...followerBoard.items[0]!, lean: 2, status: 'answered', answer: { option: 2, at: ago(3), auto: true } }],
  }
  const { files } = harness(on, undefined, { files: group({ [fileOf(FOLLOWER)]: JSON.stringify(autoPicked) }) })
  await start($)
  await clock.advance(2000)
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: 'auto: Q1.2 Hold' })).toBeDefined()
  await ui.press({ key: 'f0110wer-Q1-undo' })
  expect(files.get(inboxFile(FOLLOWER))).toMatch(/^\{"id":"Q1","undo":true,"at":"[^"]+"\}\n$/)
  await ui.unmount()
})

test('a follower sends an undo line from its inbox only for a live auto pick', async ($, on) => {
  const clock = mock.clock(on)
  const { board, seen, put } = harness(on, undefined, {
    sid: FOLLOWER,
    files: {
      [memberFile(FOLLOWER)]: JSON.stringify({ role: 'follower', group: 'qflow' }),
      [fileOf(FOLLOWER)]: JSON.stringify({
        session: FOLLOWER,
        next: 3,
        items: [
          { kind: 'q', id: 'Q1', text: 'Spawn?', options: ['Spawn', 'Hold'], lean: 1, status: 'answered', at: ago(40), answer: { option: 1, at: ago(5), auto: true } },
          { kind: 'q', id: 'Q2', text: 'Close?', options: ['Close', 'Keep'], status: 'answered', at: ago(40), answer: { option: 1, at: ago(5) } },
        ],
      }),
    },
  })
  await start($)
  const line = (l: Record<string, unknown>) => `${JSON.stringify({ ...l, at: '2026-11-26T00:00:00Z' })}\n`
  put(inboxFile(FOLLOWER), `${line({ id: 'Q2', undo: true })}${line({ id: 'Q1', undo: true })}`)
  await clock.advance(2000)
  expect(seen.map(s => s.text)).toEqual(['Q1 undo (auto pick 1 "Spawn"): revert it, then wait for my answer'])
  expect(board(FOLLOWER).items.map(q => q.status)).toEqual(['open', 'answered'])
})

test('an auto row shows the question, and [x] drops the row for good without telling claude', async ($, on) => {
  const clock = mock.clock(on)
  const { board, seen } = harness(on, {
    session: SID,
    next: 2,
    items: [{ kind: 'q', id: 'Q1', text: 'Spawn a follower?', options: ['Spawn', 'Hold'], lean: 1, status: 'answered', at: ago(40), answer: { option: 1, at: ago(5), auto: true } }],
  })
  await start($)
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: 'Spawn a follower?' })).toBeDefined()
  await ui.press({ key: 'Q1-dismiss' })
  await clock.advance(0)
  expect(board().items[0]).toMatchObject({ status: 'answered', answer: { option: 1, auto: true } })
  expect(board().items[0]!.answer!.dismissed).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'Q1-undo' })).toBeUndefined()
  expect(seen).toHaveLength(0)
  await ui.unmount()
  const again = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await again.find({ type: 'Button', key: 'Q1-undo' })).toBeUndefined()
  await again.unmount()
})

test('[x] while an undo is still being sent leaves the pick for the undo to reopen', async ($, on) => {
  const clock = mock.clock(on)
  let release!: () => void
  const { board } = harness(on, {
    session: SID,
    next: 2,
    items: [{ kind: 'q', id: 'Q1', text: 'Spawn?', options: ['Spawn', 'Hold'], lean: 1, status: 'answered', at: ago(40), answer: { option: 1, at: ago(5), auto: true } }],
  }, { submitGate: new Promise<void>(r => (release = r)) })
  await start($)
  const ui = await $.ui.mount(PANE)
  const undo = ui.press({ key: 'Q1-undo' })
  await clock.advance(0)
  await ui.press({ key: 'Q1-dismiss' })
  await clock.advance(0)
  expect(board().items[0]!.answer?.dismissed).toBeUndefined()
  release()
  await undo
  await clock.advance(0)
  expect(board().items[0]!.status).toBe('open')
  await ui.unmount()
})

test('a follower applies a dismiss line only to a live auto pick, and sends nothing', async ($, on) => {
  const clock = mock.clock(on)
  const { board, seen, put } = harness(on, undefined, {
    sid: FOLLOWER,
    files: {
      [memberFile(FOLLOWER)]: JSON.stringify({ role: 'follower', group: 'qflow' }),
      [fileOf(FOLLOWER)]: JSON.stringify({
        session: FOLLOWER,
        next: 3,
        items: [
          { kind: 'q', id: 'Q1', text: 'Spawn?', options: ['Spawn', 'Hold'], lean: 1, status: 'answered', at: ago(40), answer: { option: 1, at: ago(5), auto: true } },
          { kind: 'q', id: 'Q2', text: 'Close?', options: ['Close', 'Keep'], status: 'answered', at: ago(40), answer: { option: 1, at: ago(5) } },
        ],
      }),
    },
  })
  await start($)
  const line = (l: Record<string, unknown>) => `${JSON.stringify({ ...l, at: '2026-11-26T00:00:00Z' })}\n`
  put(inboxFile(FOLLOWER), `${line({ id: 'Q1', dismiss: true })}${line({ id: 'Q2', dismiss: true })}`)
  await clock.advance(2000)
  expect(seen).toHaveLength(0)
  expect(board(FOLLOWER).items[0]!.answer!.dismissed).toBeDefined()
  expect(board(FOLLOWER).items[1]!.answer!.dismissed).toBeUndefined()
  expect(board(FOLLOWER).items.map(q => q.status)).toEqual(['answered', 'answered'])
})

test('a leader\'s [x] on a follower auto row hides it at once and writes a dismiss line', async ($, on) => {
  const clock = mock.clock(on)
  const autoPicked: Board = {
    ...followerBoard,
    items: [{ ...followerBoard.items[0]!, lean: 2, status: 'answered', answer: { option: 2, at: ago(3), auto: true } }],
  }
  const { files } = harness(on, undefined, { files: group({ [fileOf(FOLLOWER)]: JSON.stringify(autoPicked) }) })
  await start($)
  await clock.advance(2000)
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'f0110wer-Q1-dismiss' })
  expect(files.get(inboxFile(FOLLOWER))).toMatch(/^\{"id":"Q1","dismiss":true,"at":"[^"]+"\}\n$/)
  expect(await ui.find({ type: 'Text', text: 'auto: Q1.2 Hold' })).toBeUndefined()
  await ui.unmount()
})

test('a relayed press that races the auto pick still reaches claude and overwrites the pick', async ($, on) => {
  const clock = mock.clock(on)
  const { board, seen, put } = harness(on, undefined, {
    sid: FOLLOWER,
    files: {
      [memberFile(FOLLOWER)]: JSON.stringify({ role: 'follower', group: 'qflow' }),
      [fileOf(FOLLOWER)]: JSON.stringify({
        session: FOLLOWER,
        next: 3,
        items: [
          { kind: 'q', id: 'Q1', text: 'Spawn?', options: ['Spawn', 'Hold'], lean: 1, status: 'answered', at: ago(40), answer: { option: 1, at: ago(1), auto: true } },
          { kind: 'q', id: 'Q2', text: 'Close?', options: ['Close', 'Keep'], status: 'answered', at: ago(40), answer: { option: 1, at: ago(1) } },
        ],
      }),
    },
  })
  await start($)
  const line = (l: Record<string, unknown>) => `${JSON.stringify({ ...l, at: '2026-11-26T00:00:00Z' })}\n`
  put(inboxFile(FOLLOWER), `${line({ id: 'Q1', option: 2 })}${line({ id: 'Q2', option: 2 })}`)
  await clock.advance(2000)
  expect(seen.map(s => s.text)).toEqual(['Q1 2 (Hold)'])
  expect(board(FOLLOWER).items[0]).toMatchObject({ status: 'answered', answer: { option: 2 } })
  expect(board(FOLLOWER).items[0]!.answer!.auto).toBeUndefined()
  expect(board(FOLLOWER).items[1]!.answer).toMatchObject({ option: 1 })
})

test('the desktop pane shows the countdown and an Undo button for an auto pick', async ($, on) => {
  const clock = mock.clock(on)
  harness(on, {
    session: SID,
    next: 3,
    items: [
      { kind: 'q', id: 'Q1', text: 'Spawn?', options: ['Spawn', 'Hold'], lean: 1, autoAt: ago(-12), status: 'open', at: ago(18) },
      { kind: 'q', id: 'Q2', text: 'Close?', options: ['Close', 'Keep'], lean: 2, status: 'answered', at: ago(40), answer: { option: 2, at: ago(5), auto: true } },
    ],
  })
  await start($)
  await clock.advance(0)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: 'Option 1 runs in 12 min if no answer' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'Auto picked 2: Keep' })).toBeDefined()
  expect((await ui.find({ type: 'Button', key: 'Q2-undo' }))?.text).toBe('Undo')
  await ui.unmount()
})

test('an auto pick is saved before its prompt goes out, so an answer typed meanwhile finds a done card', async ($, on) => {
  const clock = mock.clock(on)
  let release!: () => void
  const { board, seen } = harness(on, autoBoard(ago(1)), { submitGate: new Promise<void>(r => (release = r)) })
  await start($)
  await clock.advance(2000)
  expect(board().items[0]).toMatchObject({ status: 'answered', answer: { option: 1, auto: true } })
  const typed = type($, 'Q1 2')
  release()
  await typed
  await clock.advance(2000)
  expect(seen.map(s => s.text)).toEqual(['Q1 1 (Spawn) (auto: no answer in 30 min)', 'Q1 2'])
  expect(seen.at(-1)!.context?.at(-1)).toContain('Q1 is already answered')
  expect(board().items[0]!.answer).toMatchObject({ option: 1, auto: true })
})

test('a dropped auto pick retries at turn end, is skipped once undone, and reopens after five drops', async ($, on) => {
  const drop = { reason: 'a Stop stands' as string | undefined }
  const clock = mock.clock(on)
  const { board, seen } = harness(on, autoBoard(ago(1)), { dropSubmit: drop })
  await start($)
  await clock.advance(2000)
  expect(board().items[0]).toMatchObject({ status: 'answered', answer: { auto: true } })
  for (let i = 0; i < 4; i++) await turnEnd($, clock)
  expect(board().items[0]).toMatchObject({ status: 'open', thread: [{ who: 'claude', text: 'reopened, was answered: 1 "Spawn" (auto)' }] })
  expect(board().items[0]!.autoAt).toBeUndefined()
  drop.reason = undefined
  await turnEnd($, clock)
  await clock.advance(2000)
  expect(seen).toHaveLength(0)
})

test('an undo while the auto pick is still queued drops the queued send', async ($, on) => {
  const drop = { reason: 'a Stop stands' as string | undefined }
  const clock = mock.clock(on)
  const { board, seen } = harness(on, autoBoard(ago(1)), { dropSubmit: drop })
  await start($)
  await clock.advance(2000)
  drop.reason = undefined
  await type($, 'Q1 undo')
  await turnEnd($, clock)
  expect(seen.map(s => s.text)).toEqual(['Q1 undo'])
  expect(board().items[0]!.status).toBe('open')
})

test('a queued explain holds the timer and is sent at turn end, the lean never runs', async ($, on) => {
  const drop = { reason: 'a Stop stands' as string | undefined }
  const clock = mock.clock(on)
  const { board, seen } = harness(on, autoBoard(ago(1)), { dropSubmit: drop })
  await start($)
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'Q1-more' })
  await clock.advance(2000)
  drop.reason = undefined
  await turnEnd($, clock)
  await clock.advance(2000)
  expect(seen.map(s => s.text)).toEqual(['Q1 explain'])
  expect(board().items[0]).toMatchObject({ status: 'open' })
  expect(board().items[0]!.autoAt).toBeUndefined()
  await ui.unmount()
})

test('a closed card reopened later never fires its old timer, and an edit of the options stops it', async ($, on) => {
  const clock = mock.clock(on)
  const { board, seen } = harness(on, {
    session: SID,
    next: 3,
    items: [
      { kind: 'q', id: 'Q1', text: 'Spawn?', options: ['Spawn', 'Hold'], lean: 1, autoAt: ago(-5), status: 'open', at: ago(25) },
      { kind: 'q', id: 'Q2', text: 'Close?', options: ['Close', 'Keep'], lean: 1, autoAt: ago(-5), status: 'open', at: ago(25) },
    ],
  })
  await start($)
  await $.tool.call({ tool: 'mcp__qboard__close', id: 'Q1', reason: 'moot' })
  await $.tool.call({ tool: 'mcp__qboard__explain', id: 'Q1', text: 'back again' })
  await $.tool.call({ tool: 'mcp__qboard__edit', id: 'Q2', options: ['Close now', 'Keep'], lean: 1 })
  expect(board().items.map(q => q.autoAt)).toEqual([undefined, undefined])
  await clock.advance(2000)
  expect(seen).toHaveLength(0)
})

const panel = ($: Engine, input: Record<string, unknown>) => $.tool.call({ tool: 'mcp__qboard__panel', ...input })

test('the panel tool upserts sections by id, removes one and clears the panel', async ($, on) => {
  const { board } = harness(on)
  await start($)
  const steps = (s: string) => ({ id: 'phases', type: 'steps', items: [{ label: 'ticket', status: 'complete' }, { label: 'review', status: s }] })
  expect((await panel($, { title: 'task-flow  ABC-1', status: 'in_progress', section: steps('pending') })).result).toBe('panel: phases.')
  await panel($, { section: { id: 'pr', type: 'kv', rows: [['PR', '#1']] } })
  await panel($, { section: steps('in_progress') })
  expect(board().panel).toEqual({ title: 'task-flow  ABC-1', status: 'in_progress', sections: [steps('in_progress'), { id: 'pr', type: 'kv', rows: [['PR', '#1']] }] })
  await panel($, { remove: 'pr' })
  expect(board().panel?.sections.map(s => s.id)).toEqual(['phases'])
  expect((await panel($, { clear: true })).result).toBe('panel cleared.')
  expect(board().panel).toBeUndefined()
})

test('the panel tool refuses bad status words, bad section shapes, duplicate actions and a ninth section, and caps long values', async ($, on) => {
  const { board } = harness(on)
  await start($)
  expect((await panel($, { status: 'done' })).text).toMatch(/status must be one of/)
  expect((await panel($, { section: { id: 's', type: 'steps', items: [{ label: 'a', status: 'ok' }] } })).text).toMatch(/steps items need/)
  expect((await panel($, { section: { id: 'a', type: 'actions', buttons: [{ label: 'x' }] } })).text).toMatch(/buttons need/)
  expect((await panel($, { section: { id: 'a', type: 'actions', buttons: [{ label: 'x', action: 'rm -rf' }] } })).text).toMatch(/buttons need/)
  expect((await panel($, { section: { id: 'k', type: 'kv', rows: 'x' } })).text).toMatch(/kv rows must be/)
  expect((await panel($, { section: { id: 'b', type: 'badge', items: {} } })).text).toMatch(/badge items need/)
  expect((await panel($, { section: { id: 'a', type: 'actions', buttons: [{ label: 'x', action: 'go', tip: 3 }] } })).text).toMatch(/buttons need/)
  expect((await panel($, { section: { id: 'a', type: 'actions', buttons: [], pill: 'x' } })).text).toMatch(/pill needs a text/)
  expect((await panel($, { section: { id: 'a', type: 'actions', buttons: [], pill: { tip: 'x' } } })).text).toMatch(/pill needs a text/)
  expect((await panel($, { section: { id: 'a', type: 'actions', buttons: [], pill: { text: 'x', tip: 1 } } })).text).toMatch(/pill needs a text/)
  await panel($, { section: { id: 'a', type: 'actions', pill: { text: 'p'.repeat(200), tip: 't'.repeat(200) }, buttons: [{ label: 'x', action: 'go', tip: 'u'.repeat(200) }] } })
  const act = board().panel?.sections[0] as { pill: { text: string; tip: string }; buttons: { tip: string }[] }
  expect([act.pill.text.length, act.pill.tip.length, act.buttons[0]!.tip.length]).toEqual([120, 120, 120])
  await panel($, { section: { id: 'a', type: 'actions', buttons: [{ label: 'x', action: 'go' }] } })
  expect((await panel($, { section: { id: 'a2', type: 'actions', buttons: [{ label: 'y', action: 'go' }] } })).text).toMatch(/must be unique/)
  await panel($, { remove: 'a' })
  expect((await panel($, { remove: 'nope' })).text).toMatch(/no panel section nope/)
  expect((await panel($, {})).text).toMatch(/give title/)
  for (let i = 0; i < 8; i++) await panel($, { section: { id: `t${i}`, type: 'text', text: 'x'.repeat(200) } })
  expect((await panel($, { section: { id: 't8', type: 'text', text: 'y' } })).text).toMatch(/holds 8 sections/)
  expect(board().panel?.sections).toHaveLength(8)
  expect((board().panel?.sections[0]?.text as string).length).toBe(120)
  await panel($, { section: { id: 't0', type: 'kv', rows: Array.from({ length: 30 }, (_, i) => [`k${i}`, 'v']) } })
  expect(board().panel?.sections[0]?.rows).toHaveLength(20)
  await panel($, { section: { id: 't2', type: 'badge', items: Array.from({ length: 6 }, (_, i) => ({ text: `p${i}` })) } })
  expect(board().panel?.sections[2]?.items).toHaveLength(4)
  await panel($, { section: { id: 't1', type: 'future-kind', any: 1 } })
  expect(board().panel?.sections[1]).toEqual({ id: 't1', type: 'future-kind', any: 1 })
})

test('a panel line in the inbox updates the panel, an action line prompts only for a button on the panel', async ($, on) => {
  const clock = mock.clock(on)
  const { board, seen, put, logs, toasts } = harness(on, undefined, {
    sid: FOLLOWER,
    files: { [memberFile(FOLLOWER)]: JSON.stringify({ role: 'follower', group: 'qflow' }) },
  })
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  const line = (l: Record<string, unknown>) => `${JSON.stringify({ ...l, at: '2026-11-26T00:00:00Z' })}\n`
  const ci = { id: 'ci', type: 'actions', buttons: [{ action: 'retry-ci', label: 'retry CI', context: { pr: 1042 } }] }
  put(inboxFile(FOLLOWER), `${line({ panel: { title: 'tick', section: ci } })}${line({ panel: { status: 'nope' } })}${line({ panel: { status: 'nope' } })}${line({ action: 'retry-ci' })}${line({ action: 'deploy' })}`)
  await clock.advance(2000)
  expect(board(FOLLOWER).panel).toEqual({ title: 'tick', sections: [ci] })
  expect(seen.map(s => s.text)).toEqual(['panel action: retry-ci (retry CI) {"pr":1042}'])
  expect(logs.some(l => l.includes('panel skipped: qboard: status must be one of'))).toBe(true)
  expect(logs.some(l => l.includes('no panel button deploy'))).toBe(true)
  expect(toasts).toEqual([expect.stringMatching(/^panel update refused: status must be one of/)])
  expect(board(FOLLOWER).inboxDone).toBe(5)
})

test('the panel stays across a reload of the same session', async ($, on) => {
  const seed: Board = { session: SID, next: 1, items: [], panel: { title: 'kept', sections: [] } }
  const { board } = harness(on, seed)
  await start($)
  await panel($, { status: 'complete' })
  expect(board().panel).toEqual({ title: 'kept', status: 'complete', sections: [] })
})

test('tool calls build the shared panel fixture board', async ($, on) => {
  const { board } = harness(on)
  await start($)
  const fixture = PANEL_BOARD as Board
  const [phases, pr, ci] = fixture.panel!.sections
  await panel($, { title: fixture.panel!.title, status: 'in_progress', section: phases })
  await panel($, { section: pr })
  await panel($, { section: ci })
  expect(board()).toEqual(fixture)
})

test('panel ops: remove and section in one call, upsert at the cap, clear with other keys, long ids', async ($, on) => {
  const { board } = harness(on)
  await start($)
  for (let i = 0; i < 8; i++) await panel($, { section: { id: `t${i}`, type: 'text', text: 'x' } })
  await panel($, { section: { id: 't7', type: 'text', text: 'y' } })
  expect(board().panel?.sections[7]).toEqual({ id: 't7', type: 'text', text: 'y' })
  await panel($, { remove: 't0', section: { id: 't8', type: 'text', text: 'z' } })
  expect(board().panel?.sections.map(s => s.id)).toEqual(['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8'])
  expect((await panel($, { clear: true, title: 'x' })).text).toMatch(/clear takes no other key/)
  expect((await panel($, { section: { id: 'i'.repeat(65), type: 'text', text: 'x' } })).text).toMatch(/id of up to 64/)
})

test('an action line for a button no longer on the panel sends nothing', async ($, on) => {
  const clock = mock.clock(on)
  const ci = { id: 'ci', type: 'actions', buttons: [{ action: 'retry-ci', label: 'retry CI' }] }
  const { seen, put, logs } = harness(on, undefined, {
    sid: FOLLOWER,
    files: {
      [memberFile(FOLLOWER)]: JSON.stringify({ role: 'follower', group: 'qflow' }),
      [fileOf(FOLLOWER)]: JSON.stringify({ session: FOLLOWER, next: 1, items: [], panel: { sections: [ci] } }),
    },
  })
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await $.tool.call({ tool: 'mcp__qboard__panel', remove: 'ci' })
  put(inboxFile(FOLLOWER), `${JSON.stringify({ action: 'retry-ci', at: 'x' })}\n`)
  await clock.advance(2000)
  expect(seen).toEqual([])
  expect(logs.some(l => l.includes('no panel button retry-ci'))).toBe(true)
})

test('panel data merges key by key: a key replaces, null deletes, other keys stay, a new view drops data, view null drops both', async ($, on) => {
  const { board } = harness(on)
  await start($)
  await panel($, { view: 'demo', data: { items: [{ label: 'a' }], progress: { value: 1, max: 5 } } })
  await panel($, { data: { progress: { value: 3, max: 5 } } })
  expect(board().panel).toEqual({ sections: [], view: 'demo', data: { items: [{ label: 'a' }], progress: { value: 3, max: 5 } } })
  await panel($, { data: { items: null, note: 'x' } })
  expect(board().panel?.data).toEqual({ progress: { value: 3, max: 5 }, note: 'x' })
  await panel($, { view: 'demo', data: { more: 1 } })
  expect(board().panel?.data).toEqual({ progress: { value: 3, max: 5 }, note: 'x', more: 1 })
  await panel($, { view: 'other', data: { k: 1 } })
  expect(board().panel).toEqual({ sections: [], view: 'other', data: { k: 1 } })
  expect((await panel($, { title: 't', view: null })).result).toBe('panel: no sections.')
  expect(board().panel).toEqual({ title: 't', sections: [] })
  await panel($, { title: '' })
  expect(board().panel).toBeUndefined()
})

test('view null drops data stored without a view, and its buttons with it', async ($, on) => {
  const { board } = harness(on)
  await start($)
  await panel($, { data: { buttons: [{ action: 'go', label: 'Go' }] } })
  expect((await panel($, { view: null })).result).toBe('panel cleared.')
  expect(board().panel).toBeUndefined()
  expect((await panel($, { section: { id: 'a', type: 'actions', buttons: [{ label: 'Go', action: 'go' }] } })).isError).toBeFalsy()
})

test('a panel with only a view is kept, and the tool result names the view and its data keys', async ($, on) => {
  const { board } = harness(on)
  await start($)
  expect((await panel($, { view: 'demo', data: { items: [] } })).result).toBe('panel: view demo (data: items); no sections.')
  expect(board().panel).toEqual({ sections: [], view: 'demo', data: { items: [] } })
})

test('panel view and data refuse bad names, non-object data, over 16 KB after the merge and bad data.buttons', async ($, on) => {
  const { board } = harness(on)
  await start($)
  expect((await panel($, { view: 'Demo View' })).text).toMatch(/view must be null or a name/)
  expect((await panel($, { data: [1] })).text).toMatch(/data must be an object/)
  expect((await panel($, { title: null as unknown as string })).text).toMatch(/title must be a string/)
  expect((await panel($, { title: 3 as unknown as string })).text).toMatch(/title must be a string/)
  expect((await panel($, { view: null, data: { k: 1 } })).text).toMatch(/view null drops the data/)
  expect((await panel($, { data: JSON.parse('{"__proto__":{"x":1}}') })).text).toMatch(/data cannot have a __proto__ key/)
  expect(board().panel).toBeUndefined()
  await panel($, { view: 'demo', data: { a: 'x'.repeat(9000) } })
  expect((await panel($, { data: { b: 'y'.repeat(9000) } })).text).toMatch(/data is \d+ bytes after the merge, over 16384/)
  expect(Object.keys(board().panel?.data ?? {})).toEqual(['a'])
  expect((await panel($, { data: { buttons: [{ label: 'x', action: 'rm -rf' }] } })).text).toMatch(/data.buttons need/)
  await panel($, { section: { id: 'ci', type: 'actions', buttons: [{ label: 'retry', action: 'retry-ci' }] } })
  expect((await panel($, { data: { buttons: [{ label: 'again', action: 'retry-ci' }] } })).text).toMatch(/must be unique/)
  await panel($, { data: { buttons: [{ label: 'merge', action: 'merge' }] } })
  expect((await panel($, { section: { id: 'more', type: 'actions', buttons: [{ label: 'm', action: 'merge' }] } })).text).toMatch(/must be unique/)
})

test('an action line finds a button in data.buttons, and an inbox panel line merges data', async ($, on) => {
  const clock = mock.clock(on)
  const { board, seen, put } = harness(on, undefined, {
    sid: FOLLOWER,
    files: { [memberFile(FOLLOWER)]: JSON.stringify({ role: 'follower', group: 'qflow' }) },
  })
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await $.tool.call({ tool: 'mcp__qboard__panel', view: 'demo', data: { items: [1], buttons: [{ action: 'merge', label: 'merge it', context: { pr: 7 } }] } })
  const line = (l: Record<string, unknown>) => `${JSON.stringify({ ...l, at: '2026-11-26T00:00:00Z' })}\n`
  put(inboxFile(FOLLOWER), `${line({ panel: { data: { progress: { value: 3 } } } })}${line({ action: 'merge' })}`)
  await clock.advance(2000)
  expect(board(FOLLOWER).panel?.data).toEqual({ items: [1], buttons: [{ action: 'merge', label: 'merge it', context: { pr: 7 } }], progress: { value: 3 } })
  expect(seen.map(s => s.text)).toEqual(['panel action: merge (merge it) {"pr":7}'])
})

test('panel history logs working, asking and idle on change only, survives clear and never makes an empty panel show', async ($, on) => {
  const { board } = harness(on)
  await start($)
  const turn = async (fn?: () => Promise<unknown>) => {
    await $.turn.start({ text: 'go', turnId: 't' })
    await fn?.()
    await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' })
  }
  await turn()
  await turn()
  expect(board().panel?.history?.map(h => h.state)).toEqual(['working', 'idle', 'working', 'idle'])
  await $.turn.start({ text: 'go', turnId: 't' })
  await $.turn.start({ text: 'go', turnId: 't' })
  expect(board().panel?.history?.map(h => h.state)).toEqual(['working', 'idle', 'working', 'idle', 'working'])
  await $.tool.call({ tool: 'mcp__qboard__ask', text: 'Ship?', options: ['yes', 'no'] })
  expect(board().panel?.history?.at(-1)?.state).toBe('asking')
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' })
  expect(board().panel?.history?.at(-1)?.state).toBe('asking')
  expect(board().panel?.history).toHaveLength(6)
  expect(board().panel?.sections).toEqual([])
  expect((await panel($, { title: 'x' })).result).toBe('panel: no sections.')
  expect((await panel($, { clear: true })).result).toBe('panel cleared.')
  expect(board().panel?.title).toBeUndefined()
  expect(board().panel?.history).toHaveLength(6)
})

test('panel history keeps the last 100 entries and only the last 24 hours', async () => {
  const states = ['working', 'idle'] as const
  const at = (min: number) => new Date(Date.parse('2026-11-27T00:00:00Z') + min * 60000).toISOString()
  let b: Board = { session: SID, next: 1, items: [] }
  for (let i = 0; i < 130; i++) b = withHistory(b, states[i % 2]!, at(i))
  expect(b.panel?.history).toHaveLength(100)
  expect(b.panel?.history?.[0]).toEqual({ at: at(30), state: 'working' })
  expect(withHistory(b, 'idle', at(129))).toBe(b)
  b = withHistory(b, 'asking', at(129 + 24 * 60 + 1))
  expect(b.panel?.history).toEqual([{ at: at(129 + 24 * 60 + 1), state: 'asking' }])
})

const toolRow = (tool: string, isExpanded: boolean | undefined, extra: Record<string, unknown> = {}) =>
  ({
    plugin: 'qboard',
    component: 'ToolUse',
    surface: 'terminal',
    requestId: 'tu-1',
    props: { tool_use_id: 'tu-1', tool, input: { text: 'Ship   it\nnow?', options: ['yes', 'no'] }, isRunning: false, isErrored: false, isInterrupted: false, isExpanded, output: 'Q3 is on the board.', ...extra },
  }) as const

test('a collapsed qboard tool row draws one dim line, ctrl+o and errors keep the stock row', async ($, on) => {
  harness(on)
  await start($)
  const quiet = await $.ui.mount(toolRow('mcp__qboard__ask', false))
  expect(await quiet.find({ type: 'Text', text: 'qboard ask Q3 Ship it now?' })).toBeDefined()
  await quiet.unmount()
  for (const row of [toolRow('mcp__qboard__ask', true), toolRow('mcp__qboard__ask', undefined), toolRow('mcp__qboard__ask', false, { isErrored: true }), toolRow('mcp__qboard__ask', false, { isInterrupted: true }), toolRow('Bash', false)]) {
    const ui = await $.ui.mount(row)
    expect((await ui.drawn()).type).toBe('engine')
    await ui.unmount()
  }
})

test('a collapsed qboard result draws nothing, an expanded or errored one keeps the stock result', async ($, on) => {
  harness(on)
  await start($)
  const result = (isExpanded: boolean | undefined, isErrored = false) =>
    ({ plugin: 'qboard', component: 'ToolResult', surface: 'terminal', requestId: 'tu-1', props: { tool_use_id: 'tu-1', tool: 'mcp__qboard__close', output: 'Q1 closed.', isErrored, isExpanded } }) as const
  const quiet = await $.ui.mount(result(false))
  expect(await quiet.drawn()).toEqual({ type: 'Box', part: { plugin: 'qboard' } })
  await quiet.unmount()
  for (const row of [result(true), result(undefined), result(false, true)]) {
    const ui = await $.ui.mount(row)
    expect((await ui.drawn()).type).toBe('engine')
    await ui.unmount()
  }
})

test('quietLine names the tool and its subject, cut at 72 characters', () => {
  expect(quietLine('mcp__qboard__close', { id: 'Q2', reason: 'done' }, 'Q2 closed.')).toBe('qboard close Q2')
  expect(quietLine('mcp__qboard__link', { target: '/a/b.html', label: 'plan page' }, 'pinned')).toBe('qboard link plan page')
  expect(quietLine('mcp__qboard__panel', { section: { id: 'steps', type: 'steps' } }, 'panel: steps.')).toBe('qboard panel steps')
  expect(quietLine('mcp__qboard__links', {}, 'no links pinned.')).toBe('qboard links')
  const long = quietLine('mcp__qboard__ask', { text: 'x'.repeat(200) }, 'Q9 is on the board.')
  expect(long).toHaveLength(72)
  expect(long.endsWith('…')).toBe(true)
  expect(Array.from(quietLine('mcp__qboard__ask', { text: '😀'.repeat(100) }, 'Q1'))).toHaveLength(72)
  expect(quietLine('mcp__qboard__ask', { text: 'A?' }, undefined)).toBe('qboard ask A?')
  expect(quietLine('mcp__qboard__link', { label: 7, target: 'a.md' }, 'pinned')).toBe('qboard link a.md')
  expect(quietLine('mcp__qboard__close', 'odd', null)).toBe('qboard close')
})

test('AskUserQuestion is denied in a follower and points to its own board', async ($, on) => {
  harness(on, undefined, { sid: FOLLOWER, files: group() })
  const r = await $.tool.call({ tool: 'AskUserQuestion', questions: [] })
  expect(r).toMatchObject({ deny: expect.stringContaining('follower of group qflow') })
  expect((r as { deny: string }).deny).toContain('mcp__qboard__ask')
  expect((r as { deny: string }).deny).toContain('qflow role leader')
})

test('AskUserQuestion goes through in a leader and with no role', async ($, on) => {
  on('tool.call', () => ({ result: 'asked' }))
  const { files } = harness(on, undefined, { files: group() })
  expect(await $.tool.call({ tool: 'AskUserQuestion', questions: [] })).toMatchObject({ result: 'asked' })
  files.delete(memberFile(SID))
  expect(await $.tool.call({ tool: 'AskUserQuestion', questions: [] })).toMatchObject({ result: 'asked' })
})

test('other tools go through in a follower', async ($, on) => {
  on('tool.call', () => ({ result: 'ran' }))
  harness(on, undefined, { sid: FOLLOWER, files: group() })
  expect(await $.tool.call({ tool: 'Bash', command: 'true' })).toMatchObject({ result: 'ran' })
})

test('a path-like session id never reads outside the members dir', async ($, on) => {
  on('tool.call', () => ({ result: 'asked' }))
  const bad = '../members/' + FOLLOWER
  harness(on, undefined, { sid: bad, files: group({ [memberFile(bad)]: JSON.stringify({ role: 'follower', group: 'qflow' }) }) })
  expect(await $.tool.call({ tool: 'AskUserQuestion', questions: [] })).toMatchObject({ result: 'asked' })
})

test('[later] parks a card: it leaves the cards for a later line, keys and a bare number move to the next card, claude still sees it open', async ($, on) => {
  const { board, seen } = harness(on)
  await start($)
  await ask($, { text: 'Writer?', options: ['CLI', 'mod tool'] })
  await ask($, { text: 'Layout?', options: ['tabs', 'split'] })
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'Q1-later' })
  expect(board().items[0]).toMatchObject({ status: 'open', later: { at: expect.any(String) } })
  expect(seen).toHaveLength(0)
  expect(await ui.find({ type: 'Button', key: 'Q1-1' })).toBeUndefined()
  expect((await ui.find({ type: 'Button', key: 'Q2-1' }))?.props.hotkey).toBe('1')
  expect((await ui.find({ type: 'Button', key: 'Q2-skip' }))?.props.hotkey).toBe('0')
  expect((await ui.find({ type: 'Button', key: 'Q1-unpark' }))?.text).toBe('[Q1]')
  expect(await ui.find({ type: 'Text', text: '· 1 later' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /1-9 answer Q2/ })).toBeDefined()
  const band = await $.ui.mount(BAND)
  expect((await band.find({ type: 'Text', text: /open:/ }))?.text).toBe('1 open:')
  expect(await band.find({ type: 'Text', text: 'Q2' })).toBeDefined()
  expect(await band.find({ type: 'Text', text: '· 1 later' })).toBeDefined()
  await band.unmount()
  await type($, '2')
  expect(board().items.map(q => q.status)).toEqual(['open', 'answered'])
  expect(board().items[1]!.answer?.option).toBe(2)
  expect((await $.tool.call({ tool: 'mcp__qboard__answer', id: 'Q1', option: 1 })).result).toBe('Q1 answered: option 1 "CLI".')
  expect(board().items[0]!.later).toBeUndefined()
  await ui.unmount()
})

test('a parked card comes back on a click in the later line, an edit, an explain or a typed follow-up', async ($, on) => {
  const { board } = harness(on)
  await start($)
  await ask($, { text: 'Writer?', options: ['CLI', 'mod tool'] })
  const ui = await $.ui.mount(PANE)
  const parkAndCheck = async () => {
    await ui.press({ key: 'Q1-later' })
    expect(board().items[0]!.later).toBeDefined()
  }
  await parkAndCheck()
  await ui.press({ key: 'Q1-unpark' })
  expect(board().items[0]!.later).toBeUndefined()
  expect(await ui.find({ type: 'Button', key: 'Q1-1' })).toBeDefined()
  await parkAndCheck()
  await $.tool.call({ tool: 'mcp__qboard__edit', id: 'Q1', text: 'Which writer?' })
  expect(board().items[0]!.later).toBeUndefined()
  await parkAndCheck()
  await $.tool.call({ tool: 'mcp__qboard__explain', id: 'Q1', text: 'the CLI is faster' })
  expect(board().items[0]!.later).toBeUndefined()
  await parkAndCheck()
  await type($, 'Q1 ? why not both')
  expect(board().items[0]!.later).toBeUndefined()
  await ui.unmount()
})

test('a parked card never auto picks; back on the board its timer restarts with the full time', async ($, on) => {
  const clock = mock.clock(on)
  const seed = autoBoard(ago(1))
  const { board, seen } = harness(on, { ...seed, items: [{ ...seed.items[0]!, later: { at: ago(2) } }] })
  await start($)
  await clock.advance(2000)
  await clock.advance(2000)
  expect(seen).toHaveLength(0)
  expect(board().items[0]!.status).toBe('open')
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'Q1-unpark' })
  const q = board().items[0]!
  expect(q.later).toBeUndefined()
  expect(q.autoAfter).toBe(30)
  expect(Math.round((Date.parse(q.autoAt!) - Date.now()) / 60_000)).toBe(30)
  expect(await ui.find({ type: 'Text', text: 'auto Q1.1 in 30m if no answer' })).toBeDefined()
  await clock.advance(2000)
  expect(seen).toHaveLength(0)
  await ui.unmount()
})

test('an inbox later line parks a card and later false brings it back, with no prompt', async ($, on) => {
  const clock = mock.clock(on)
  const { board, seen, files, put } = harness(on, undefined, {
    sid: FOLLOWER,
    files: { [memberFile(FOLLOWER)]: JSON.stringify({ role: 'follower', group: 'qflow' }) },
  })
  await start($)
  await ask($, { text: 'Push now?', options: ['Push both', 'Hold'] })
  const line = (l: Record<string, unknown>) => `${JSON.stringify({ ...l, at: '2026-11-18T00:00:00Z' })}\n`
  put(inboxFile(FOLLOWER), line({ id: 'Q1', later: true }))
  await clock.advance(2000)
  expect(board(FOLLOWER).items[0]).toMatchObject({ status: 'open', later: { at: expect.any(String) } })
  put(inboxFile(FOLLOWER), `${files.get(inboxFile(FOLLOWER))}${line({ id: 'Q1', later: false })}`)
  await clock.advance(2000)
  expect(board(FOLLOWER).items[0]!.later).toBeUndefined()
  expect(seen).toHaveLength(0)
})

test('a leader parks a follower card: an inbox line goes out and the card moves to the later line at once', async ($, on) => {
  const clock = mock.clock(on)
  const { files, put } = harness(on, undefined, { files: group() })
  await start($)
  await clock.advance(2000)
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'f0110wer-Q1-later' })
  expect(files.get(inboxFile(FOLLOWER))).toMatch(/^\{"id":"Q1","later":true,"at":"[^"]+"\}\n$/)
  expect(await ui.find({ type: 'Button', key: 'f0110wer-Q1-1' })).toBeUndefined()
  expect((await ui.find({ type: 'Button', key: 'f0110wer-Q1-unpark' }))?.text).toBe('[Q1]') // gitleaks:allow
  expect((await ui.find({ type: 'Button', key: 'f0110wer-fold' }))?.text).toBe('v fix-tabs  0 open, 1 later')
  const band = await $.ui.mount(BAND)
  expect(await band.find({ type: 'Text', text: '1 later' })).toBeDefined()
  expect(await band.find({ type: 'Text', text: /followers/ })).toBeUndefined()
  await band.unmount()
  put(fileOf(FOLLOWER), JSON.stringify({ ...followerBoard, items: [{ ...followerBoard.items[0]!, later: { at: 'now' } }] }))
  await clock.advance(2000)
  await ui.press({ key: 'f0110wer-Q1-unpark' }) // gitleaks:allow
  expect(files.get(inboxFile(FOLLOWER))!.split('\n')[1]).toMatch(/^\{"id":"Q1","later":false,"at":"[^"]+"\}$/)
  expect(await ui.find({ type: 'Button', key: 'f0110wer-Q1-1' })).toBeDefined()
  await ui.unmount()
})

test('a leader park the follower never applies shows the card again once the 10 s wait ends', async ($, on) => {
  const clock = mock.clock(on)
  harness(on, undefined, { files: group() })
  await start($)
  await clock.advance(2000)
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'f0110wer-Q1-later' })
  expect(await ui.find({ type: 'Button', key: 'f0110wer-Q1-1' })).toBeUndefined()
  await clock.advance(10_000)
  expect(await ui.find({ type: 'Button', key: 'f0110wer-Q1-1' })).toBeDefined()
  await ui.unmount()
})
