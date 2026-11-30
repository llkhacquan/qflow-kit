import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Board, Fold, InboxLine, Later, Link, Mirrored, Panel, PanelOp, PanelSection, PanelState, PanelStatus, Queued, Question, Relayed, SendMode, ThreadEntry } from '../types'

export const PANE = 'qboard'
const DONE_SHOWN = 5
const SWITCH_STEP_MS = 100
const SWITCH_TRIES = 50
const HANDOFF_ARGS = 'here (sent by the user from the sidebar compact button: context is high, hand off now)'

const EMPTY: Board = { session: '', next: 1, items: [] }
const board = atom({ plugin: 'qboard', key: 'board' } as const, EMPTY, { shape: 'board-1' })
const sendMode = atom({ plugin: 'qboard', key: 'send' } as const, 'send' as SendMode)
const showDone = atom({ plugin: 'qboard', key: 'showDone' } as const, false)
const drafts = atom({ plugin: 'qboard', key: 'drafts' } as const, {} as Record<string, string>)
const paneHidden = atom({ plugin: 'qboard', key: 'paneHidden' } as const, false)
const picked = atom({ plugin: 'qboard', key: 'picked' } as const, {} as Record<string, number>)
const sending = atom({ plugin: 'qboard', key: 'sending' } as const, {} as Record<string, string>)
const tick = atom({ plugin: 'qboard', key: 'tick' } as const, 0)
const mirror = atom({ plugin: 'qboard', key: 'mirror' } as const, [] as Mirrored[])
const relayed = atom({ plugin: 'qboard', key: 'relayed' } as const, {} as Record<string, Relayed>)
const queued = atom({ plugin: 'qboard', key: 'queued' } as const, {} as Record<string, Queued>)
const threadsOpen = atom({ plugin: 'qboard', key: 'threadsOpen' } as const, {} as Record<string, true>)
const cardsOpen = atom({ plugin: 'qboard', key: 'cardsOpen' } as const, {} as Record<string, true>)
const linksOpen = atom({ plugin: 'qboard', key: 'linksOpen' } as const, false)
const laterShown = atom({ plugin: 'qboard', key: 'laterShown' } as const, {} as Record<string, Later>)
// a follower reads its inbox on its own poll => the leader hides the dismissed row until the mirror catches up
const dismissing = atom({ plugin: 'qboard', key: 'dismissing' } as const, {} as Record<string, true>)

export const AMBER = '#e0a526'
export const GREEN = '#3fa66b'
export const BLUE = '#6fa8dc'

export function age(iso: string) {
  const min = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000))
  return min < 60 ? `${min}m` : `${Math.floor(min / 60)}h${min % 60 ? `${min % 60}m` : ''}`
}

export type Resolved = { id: string; option?: number; text?: string; declined?: true; bare?: boolean; auto?: true }

const qNum = (id: string) => Number(id.slice(1))

export function openQuestions(b: Board): Question[] {
  return b.items.filter(q => q.status === 'open').sort((x, y) => qNum(x.id) - qNum(y.id))
}

export const activeQuestions = (b: Board): Question[] => openQuestions(b).filter(q => !q.later)

export function answerable(b: Board, id: string): Question | undefined {
  return b.items.find(q => q.id === id && q.status !== 'closed')
}

const OPTION_REF = /(?<!\blean\s*)\bQ(\d+)(?:\s*[.:=]\s*|\s+)(\d+|skip)\b/gi
// option 0 = the user declines the question: no option fits or they will not answer
const pickOf = (ref: string) => (ref.toLowerCase() === 'skip' ? 0 : Number(ref))
const LEAD_REF = /^Q(\d+)\b(?!\.)[ \t:=>-]*([^\n]*)/i
const HEADING = /^Q(\d+)\.(?!\d)/i
const ON_BOARD = /\bQ(\d+) (?:explained )?on board\b/gi

export type Mention = { id: string; text: string }

export type Skip = { id: string; why: 'unknown' | 'answered' | 'declined' | 'closed' | 'list' | 'pasted' | 'heading' }

function openOrSkip(b: Board, id: string): Question | Skip {
  const q = b.items.find(x => x.id === id)
  if (!q) return { id, why: 'unknown' }
  return q.status === 'open' ? q : { id, why: q.status }
}

// pasted model text is never an answer: an option list names one id with several options
// (Q3.1, Q3.2), the chat line says "Q3 on board" / "Lean Q3.1", a heading is "Q3. <question>";
// an answered question changes only through the answer tool;
// typed "Q3 <words>" may be an answer, a question or a counter-proposal => a mention for claude to judge
export function parseAnswers(text: string, b: Board): { answers: Resolved[]; skipped: Skip[]; mention?: Mention } {
  const t = text.trim()
  const answers: Resolved[] = []
  const skipped: Skip[] = []

  const bare = /^(\d+)$/.exec(t)
  if (bare) {
    const q = activeQuestions(b)[0]
    const n = Number(bare[1])
    if (q?.options && n >= 1 && n <= q.options.length) answers.push({ id: q.id, option: n, bare: true })
    return { answers, skipped }
  }

  const pasted = new Set([...t.matchAll(ON_BOARD)].map(m => `Q${m[1]}`))
  for (const id of pasted) {
    const q = openOrSkip(b, id)
    skipped.push('why' in q ? q : { id, why: 'pasted' })
  }
  const refs = [...t.matchAll(OPTION_REF)].filter(m => !pasted.has(`Q${m[1]}`))
  const named = new Map<string, Set<number>>()
  for (const m of refs) named.set(`Q${m[1]}`, (named.get(`Q${m[1]}`) ?? new Set()).add(pickOf(m[2]!)))
  const isWordy = /\S/.test(t.slice(0, refs[0]?.index ?? 0)) || refs.some((m, i) => !isBareRef(b, m, t.slice(m.index + m[0].length, refs[i + 1]?.index ?? t.length)))
  for (const [id, picks] of named) {
    const q = openOrSkip(b, id)
    if ('why' in q) skipped.push(q)
    else if (picks.size > 1) skipped.push({ id, why: 'list' })
    else if (!isWordy) {
      const n = [...picks][0]!
      if (n === 0) answers.push({ id, declined: true })
      else if (q.options && n >= 1 && n <= q.options.length) answers.push({ id, option: n })
    }
  }
  const first = refs[0]
  if (isWordy && first?.index === 0 && !skipped.some(x => x.id === `Q${first[1]}`)) {
    const rest = t.slice(`Q${first[1]}`.length).replace(/^[\s.:=>-]+/, '')
    return { answers, skipped, mention: { id: `Q${first[1]}`, text: rest } }
  }
  if (answers.length > 0 || skipped.length > 0) return { answers, skipped }

  const heading = HEADING.exec(t)
  if (heading) {
    const q = openOrSkip(b, `Q${heading[1]}`)
    skipped.push('why' in q ? q : { id: q.id, why: 'heading' })
    return { answers, skipped }
  }
  const lead = LEAD_REF.exec(t)
  if (lead && !pasted.has(`Q${lead[1]}`)) {
    const id = `Q${lead[1]}`
    const rest = t.slice(lead[0].length - (lead[2] ?? '').length).trim()
    const q = openOrSkip(b, id)
    if ('why' in q) skipped.push(q)
    else if (rest) return { answers, skipped, mention: { id, text: rest } }
  }
  return { answers, skipped }
}

// "Q3 2", "Q3.2, Q4 1" or the pane's "Q3 2 (<label>)" pick an option; "Q3 2 looks risky" or "not Q3 2" is free text
function isBareRef(b: Board, m: RegExpExecArray, tail: string): boolean {
  const label = b.items.find(q => q.id === `Q${m[1]}`)?.options?.[Number(m[2]) - 1]
  const rest = label !== undefined && tail.trimStart().startsWith(`(${label})`) ? tail.trimStart().slice(label.length + 2) : tail
  return /^[\s,;.&]*(?:and\b[\s,;.]*)?$/i.test(rest)
}

export function applyAnswers(b: Board, answers: Resolved[], at: string): Board {
  if (answers.length === 0) return b
  const byId = new Map(answers.map(a => [a.id, a]))
  return {
    ...b,
    items: b.items.map(q => {
      const a = byId.get(q.id)
      if (!a) return q
      const { answer: _a, declined: _d, autoAt: _t, pending: _p, later: _l, unsent: _u, ...rest } = q
      return a.declined
        ? { ...rest, status: 'declined', declined: { at } }
        : { ...rest, status: 'answered', answer: { option: a.option, text: a.text, at, ...(a.auto ? { auto: true as const } : {}) } }
    }),
  }
}

const POLITE = ['let me know if', 'let me know when', 'feel free to', "if you'd like any", 'if you want any', 'happy to help', "don't hesitate", 'just let me know']
const STARTERS = ['which ', 'what ', 'how ', 'should i ', 'do you ', 'want me to ', 'shall i ', 'would you ']
const LEAN_LINE = /^\W*lean\s+(?:Q\d+[.\s])?\d+\b/im
const UNRESOLVED_HEAD = /^\W*unresolved questions?\W*(.*)$/im
const EMPTY_LIST = /^\W*(?:none|n\/a|nothing|no)\b/i
const OPTION_LINE = /^\s*(?:Q\d+\.)?\d+[.)]\s+\S/
const SAYS_ON_BOARD = /\bQ\d+ (?:explained )?on board\b/i

function endsWithQuestion(text: string): boolean {
  const parts = text.split(/[.!?\n]/).map(p => p.trim()).filter(p => p !== '')
  const last = (parts.at(-1) ?? '').toLowerCase()
  if (last === '' || POLITE.some(p => last.includes(p))) return false
  return text.endsWith('?') || (!last.includes(':') && STARTERS.some(s => last.startsWith(s)))
}

function endsWithOptionList(text: string): boolean {
  const lines = text.split('\n').map(l => l.trim())
  let i = lines.length
  while (i > 0 && OPTION_LINE.test(lines[i - 1]!)) i--
  return lines.length - i >= 2 && (lines[i - 1] ?? '').endsWith('?')
}

function hasUnresolvedList(text: string): boolean {
  const head = UNRESOLVED_HEAD.exec(text)
  if (!head) return false
  const rest = `${head[1] ?? ''}\n${text.slice(head.index + head[0].length)}`.trim()
  return rest !== '' && !EMPTY_LIST.test(rest)
}

export function asksInChat(answer: string): boolean {
  const text = answer.trim()
  if (text === '' || SAYS_ON_BOARD.test(text)) return false
  return hasUnresolvedList(text) || LEAN_LINE.test(text) || endsWithOptionList(text) || endsWithQuestion(text)
}

const REMINDER_MARK = 'qboard reminder:'

export function reminderText(isFollower: boolean): string {
  const fix = `Put it on the board with mcp__qboard__ask, then in chat write only "Q<n> on board" and your lean with its reason.${isFollower ? ' You are a follower: the leader\'s pane shows your board, so the user answers there.' : ''}`
  return `${REMINDER_MARK} your last reply ends on a question for the user written in chat. ${fix} If it was not a question for the user, reply "no question" and stop.`
}

const SKIP_LINE: Record<Skip['why'], (id: string, q?: Question) => string> = {
  unknown: id => `qboard: ${id} is not on the board.`,
  answered: (id, q) => `qboard: ${id} is already answered: ${q ? recorded(q) : ''}. Left unchanged. If the user meant to change the answer, call mcp__qboard__answer.`,
  declined: id => `qboard: ${id} is already declined, left unchanged. If the user now answers it, call mcp__qboard__answer.`,
  closed: id => `qboard: ${id} is closed, left unchanged.`,
  list: id => `qboard: ${id} is named with several options, read as a pasted list, left open.`,
  pasted: id => `qboard: "${id} on board" read as pasted chat text, ${id} left open.`,
  heading: id => `qboard: "${id}. ..." read as a pasted heading, left open. If the user meant it as an answer, call mcp__qboard__answer.`,
}

export function mentionLine(q: Question, text: string): string {
  return `qboard: the user wrote about ${q.id} "${q.text}": "${text}". The card is still open. If it answers ${q.id}, record it with mcp__qboard__answer (option if it names one, else text); if it asks about ${q.id}, reply with mcp__qboard__explain; if it changes the question, use mcp__qboard__edit.`
}

export function declinedLine(q: Question): string {
  return `qboard: the user declined ${q.id} "${q.text}" (skip): no option fits or they will not answer. Re-ask with other options (mcp__qboard__ask), ask what they want, or go on with your lean or your own pick and say so in chat.`
}

export function contextLines(b: Board, answers: Resolved[], skipped: Skip[]): string[] {
  const lines = answers.map(a => {
    const q = b.items.find(x => x.id === a.id)!
    if (a.declined) return declinedLine(q)
    const what = a.option !== undefined ? `option ${a.option} "${q.options![a.option - 1]}"` : `"${a.text}"`
    const how = a.bare ? ` (bare "${a.option}" read as the oldest open question)` : ''
    return `qboard: ${q.id} "${q.text}" answered: ${what}${how}.`
  })
  return [...lines, ...skipped.map(x => SKIP_LINE[x.why](x.id, b.items.find(q => q.id === x.id)))]
}

const FOLLOW_UP = /^Q(\d+)\b[ \t:.=-]*(?:\?[ \t]*([^\n]*)|explain(?: more)?\b[^\n]*|(discuss)\b[^\n]*)/i

export type FollowUp = { id: string; text?: string; isDiscuss?: true }

export function parseFollowUp(text: string): (FollowUp & { rest: string }) | undefined {
  const t = text.trim()
  const m = FOLLOW_UP.exec(t)
  if (!m) return undefined
  const rest = t.slice(m[0].length).trim()
  const asked = m[2]?.trim()
  if (asked) return { id: `Q${m[1]}`, text: asked, rest }
  return m[3] ? { id: `Q${m[1]}`, isDiscuss: true, rest } : { id: `Q${m[1]}`, rest }
}

export function followUpLine(q: Question, f: FollowUp): string {
  const reply = `Reply with mcp__qboard__explain for ${q.id} (or rewrite the question with mcp__qboard__edit if it was unclear), then write only "${q.id} explained on board" in chat.`
  if (f.text) return `qboard: the user asks about ${q.id} "${q.text}": "${f.text}". ${reply}`
  if (f.isDiscuss) return `qboard: the user is not sure about ${q.id} "${q.text}" and wants to talk it over together in chat. The card stays open. Reply in chat, not on the board: in plain words weigh each option (what it gives, what it costs), say your lean and why, and ask what worries them. Keep talking in chat as they reply; questions in chat are fine while you discuss ${q.id}. Once they settle, record it with mcp__qboard__answer, or rewrite the question with mcp__qboard__edit.`
  return `qboard: the user wants ${q.id} "${q.text}" explained. ${reply}`
}

export function doneFollowUpLine(q: Question): string {
  return `qboard: ${q.id} "${q.text}" is ${q.status} (done): ${recorded(q)}. Left unchanged. Answer the user in chat, reply with mcp__qboard__explain to reopen the card, or ask a new question with mcp__qboard__ask.`
}

function recorded(q: Question): string {
  const a = q.answer
  const picked = a?.option !== undefined ? `option ${a.option} "${q.options?.[a.option - 1] ?? ''}"` : `"${a?.text ?? ''}"`
  const what = q.status === 'answered' ? `${picked}${a?.auto ? ' (auto)' : ''}` : outcomeLine(q)
  const at = a?.at ?? q.declined?.at ?? q.closed?.at
  return at ? `${what} at ${at}` : what
}

function outcomeLine(q: Question): string {
  if (q.status === 'declined') return 'declined (skip)'
  if (q.status === 'closed') return q.closed?.reason ? `closed: ${q.closed.reason}` : 'closed'
  const a = q.answer
  const what = a?.option !== undefined ? `answered: ${a.option} "${q.options?.[a.option - 1] ?? ''}"` : `answered: "${a?.text ?? ''}"`
  return a?.auto ? `${what} (auto)` : what
}

export function reopen(b: Board, id: string, at: string): Board {
  return {
    ...b,
    items: b.items.map(q => {
      if (q.id !== id || q.status === 'open') return q
      const { answer: _a, declined: _d, closed: _c, autoAt: _t, unsent: _u, ...rest } = q
      return { ...rest, status: 'open', reopenedAt: at, thread: [...(q.thread ?? []), { who: 'claude', text: `reopened, was ${outcomeLine(q)}`, at }] }
    }),
  }
}

export const EXPLAIN_ENTRY = 'explain'
export const REWROTE = 'rewrote the question'
// claude may never call explain => the wait ends on its own so the button cannot stay stuck
const PENDING_MS = 5 * 60_000

// a follower that never takes the answer (dropped prompt, gone) => the card unlocks for a resend
export const isRelayPending = (r: Relayed | undefined, now: number) => r !== undefined && now - r.at < PENDING_MS

export function isAwaitingReply(q: Question, now: number): boolean {
  const last = q.thread?.at(-1)
  return last?.who === 'user' && now - Date.parse(last.at) < PENDING_MS
}

export function addThread(b: Board, id: string, entry: ThreadEntry): Board {
  const unparked = unpark(b, id, entry.at)
  const touched = entry.who === 'user' ? stopAuto(unparked, id) : unparked
  return { ...touched, items: touched.items.map(q => (q.id === id ? { ...q, thread: [...(q.thread ?? []), entry] } : q)) }
}

export const AUTO_DEFAULT_MIN = 2
// the undo row outlives a night away, then the pick is old news
const AUTO_SHOWN_MS = 12 * 3_600_000

export const autoMinutes = (q: Question) => (q.autoAt ? (q.autoAfter ?? Math.round((Date.parse(q.autoAt) - Date.parse(q.at)) / 60_000)) : 0)

export const autoLeft = (q: Question, now: number) => (q.autoAt ? Math.max(Math.ceil((Date.parse(q.autoAt) - now) / 60_000), 0) : 0)

export const isAutoDue = (q: Question, now: number) => q.status === 'open' && !q.later && q.lean !== undefined && q.autoAt !== undefined && Date.parse(q.autoAt) <= now

export const isAutoUndoable = (q: Question, now: number) => q.status === 'answered' && q.answer?.auto === true && !q.answer.dismissed && now - Date.parse(q.answer.at) < AUTO_SHOWN_MS

export const autoAnswers = (b: Board, now: number) => b.items.filter(q => isAutoUndoable(q, now))

// the user engaged with the card (asked, discussed, undid) => it waits for them, the lean never runs on its own
export function stopAuto(b: Board, id: string): Board {
  if (!b.items.some(q => q.id === id && q.autoAt)) return b
  return { ...b, items: b.items.map(q => (q.id === id && q.autoAt ? (({ autoAt: _t, ...rest }) => rest)(q) : q)) }
}

// a parked card waits for the user => its lean never runs; back on the board it gets the full time again
export function park(b: Board, id: string, at: string): Board {
  if (!b.items.some(q => q.id === id && q.status === 'open' && !q.later)) return b
  return { ...b, items: b.items.map(q => (q.id === id ? { ...q, later: { at } } : q)) }
}

export function unpark(b: Board, id: string, at: string): Board {
  if (!b.items.some(q => q.id === id && q.later)) return b
  return {
    ...b,
    items: b.items.map(q => {
      if (q.id !== id || !q.later) return q
      const { later: _l, ...rest } = q
      if (!q.autoAt) return rest
      const min = autoMinutes(q)
      return { ...rest, autoAt: new Date(Date.parse(at) + min * 60_000).toISOString(), autoAfter: min }
    }),
  }
}

export function undoAuto(b: Board, id: string, at: string): Board {
  const q = b.items.find(x => x.id === id)
  return q && isAutoUndoable(q, Date.parse(at)) ? reopen(b, id, at) : b
}

export function dismissAuto(b: Board, id: string, at: string): Board {
  const q = b.items.find(x => x.id === id)
  if (!q?.answer || !isAutoUndoable(q, Date.parse(at))) return b
  return { ...b, items: b.items.map(x => (x === q ? { ...q, answer: { ...q.answer!, dismissed: at } } : x)) }
}

export function autoLine(q: Question): string {
  return `${pressLine(q, { id: q.id, option: q.lean })} (auto: no answer in ${autoMinutes(q)} min)`
}

export function undoLine(q: Question): string {
  return `${q.id} undo (auto pick ${q.answer?.option ?? ''} "${q.options?.[(q.answer?.option ?? 0) - 1] ?? ''}"): revert it, then wait for my answer`
}

export function undoneLine(q: Question): string {
  return `qboard: the user undid the auto pick of ${q.id} "${q.text}" (it was option ${q.answer?.option} "${q.options?.[(q.answer?.option ?? 0) - 1] ?? ''}"). The card is open again with no timer. Revert what you did for that pick if you can, say in chat what you reverted, then wait for their answer on the card.`
}

export const UNDO = /^Q(\d+)[ \t]+undo\b/i

export type EditInput = { id: string; text?: string; context?: string; options?: string[]; notes?: string[]; lean?: number }

// new options => old notes and lean no longer line up, so they reset unless given again
export function editQuestion(q: Question, input: EditInput): Question | string {
  const options = input.options ?? q.options
  const notes = (input.notes ?? (input.options ? undefined : q.notes))?.map(n => n.trim())
  const lean = input.lean ?? (input.options ? undefined : q.lean)
  if (lean !== undefined && (!options || lean < 1 || lean > options.length)) return 'qboard: lean must point at one of the options.'
  if (notes && notes.length > (options?.length ?? 0)) return 'qboard: notes must not outnumber the options.'
  const context = input.context === undefined ? q.context : input.context.trim()
  const { options: _o, notes: _n, lean: _l, context: _c, ...rest } = q
  return {
    ...rest,
    text: input.text?.trim() || q.text,
    ...(context ? { context } : {}),
    ...(options?.length ? { options } : {}),
    ...(options?.length && notes?.some(n => n.trim()) ? { notes } : {}),
    ...(lean ? { lean } : {}),
  }
}

export function editOrKeep(q: Question, input: EditInput): Question {
  const edited = editQuestion(q, input)
  return typeof edited === 'string' ? q : edited
}

export type AskInput = { text: string; context?: string; options?: string[]; notes?: string[]; lean?: number; reversible?: boolean; default_after?: number }

export function addQuestion(b: Board, input: AskInput, at: string): [Board, Question] {
  const q: Question = {
    kind: 'q',
    id: `Q${b.next}`,
    text: input.text,
    ...(input.context?.trim() ? { context: input.context.trim() } : {}),
    ...(input.options?.length ? { options: input.options } : {}),
    ...(input.options?.length && input.notes?.some(n => n.trim()) ? { notes: input.notes.map(n => n.trim()) } : {}),
    ...(input.lean ? { lean: input.lean } : {}),
    ...(input.lean && input.reversible ? { autoAt: new Date(Date.parse(at) + (input.default_after ?? AUTO_DEFAULT_MIN) * 60_000).toISOString() } : {}),
    status: 'open',
    at,
  }
  return [{ ...b, next: b.next + 1, items: [...b.items, q] }, q]
}

async function boardDir($: EngineInterface) {
  return `${(await $.env.get('HOME')) ?? ''}/.local/state/qboard`
}

async function boardPath($: EngineInterface, session: string) {
  return `${await boardDir($)}/${session}.json`
}

const DAY_MS = 86_400_000
const IDLE_KEEP_MS = 7 * DAY_MS
const OPEN_KEEP_MS = 30 * DAY_MS
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const BOARD_FILE = new RegExp(`^${UUID}\\.json$`)
const INBOX_FILE = new RegExp(`^${UUID}\\.inbox\\.jsonl$`)

export function isPrunable(b: Board, ageMs: number): boolean {
  return ageMs > OPEN_KEEP_MS || (ageMs > IDLE_KEEP_MS && openQuestions(b).length === 0)
}

function asBoard(text: string): Board | undefined {
  try {
    const b = JSON.parse(text) as Board
    return typeof b?.session === 'string' && Array.isArray(b.items) ? b : undefined
  } catch {
    return undefined
  }
}

// a live session whose file goes still keeps its board in the atom => its next write recreates it
export async function pruneBoards($: EngineInterface, keep: string) {
  const dir = await boardDir($)
  if (!(await $.fs.exists(dir))) return
  const now = Date.now()
  for (const f of await $.fs.list(dir)) {
    const ageMs = now - f.mtimeMs
    const isInbox = INBOX_FILE.test(f.name)
    if (f.kind !== 'file' || !(isInbox || BOARD_FILE.test(f.name)) || f.name.startsWith(`${keep}.`) || ageMs <= IDLE_KEEP_MS) continue
    const path = `${dir}/${f.name}`
    try {
      const b = isInbox ? undefined : asBoard((await $.fs.read(path)) as string)
      if (!isInbox && (!b || !isPrunable(b, ageMs))) continue
      const rm = await $.process.run(['rm', '-f', '--', path])
      if (rm.exitCode !== 0) $.ui.log(`qboard: could not delete ${path}: ${rm.stderr}`)
    } catch (err) {
      $.ui.log(`qboard: prune skipped ${path}: ${String(err)}`)
    }
  }
}

async function loadFile($: EngineInterface, path: string): Promise<Board | undefined> {
  if (!(await $.fs.exists(path))) return undefined
  try {
    return JSON.parse((await $.fs.read(path)) as string) as Board
  } catch (err) {
    $.ui.log(`qboard: unreadable ${path}, starting empty: ${String(err)}`)
    return undefined
  }
}

let clearedBoard: Board | undefined
let clearedQueue: Record<string, Queued> | undefined
let isFirstSession = true

// board follows the user across /clear (clearedBoard, kept by session.end before the atom
// resets) and across wt here / fork (new process, QBOARD_FROM=<old session id> set by
// bin/wt; it names the process's first session only, never a /resume target).
// links follow wt here / fork only: /clear starts a new piece of work
export async function current($: EngineInterface): Promise<Board> {
  const session = await $.session.id()
  const b = await read($, board)
  if (b.session === session) return b
  const carry = clearedBoard?.session && clearedBoard.session !== session ? clearedBoard : undefined
  if (carry) clearedBoard = undefined
  const from = isFirstSession ? await $.env.get('QBOARD_FROM') : undefined
  const own = await loadFile($, await boardPath($, session))
  const cleared = own ? undefined : carry?.session ? carry : undefined
  const handedOff = own || cleared || !from || from === session ? undefined : await loadFile($, await boardPath($, from))
  const prev = own ?? cleared ?? handedOff
  const loaded: Board = {
    session,
    next: prev?.next ?? 1,
    items: (cleared ? prev?.items : prev?.items.map(withoutPending)) ?? [],
    ...(prev?.session === session && prev.inboxDone ? { inboxDone: prev.inboxDone } : {}),
    ...(prev?.folds ? { folds: prev.folds } : {}),
    ...(!cleared && prev?.links?.length ? { links: prev.links } : {}),
    ...(!cleared && prev?.panel ? { panel: prev.panel } : {}),
  }
  // a change() that loaded and wrote during the awaits above wins over this older snapshot
  const b2 = await update($, board, cur => (cur.session === session ? cur : loaded))
  if (b2 === loaded && prev && (prev.session !== session || prev.items.some(q => q.pending))) await persist($, loaded)
  const resends = b2 === loaded && handedOff ? loaded.items.flatMap(q => resendOf(q, session) ?? []) : []
  if (resends.length > 0) await update($, queued, m => ({ ...Object.fromEntries(resends.map(item => [queueKey(item), item])), ...m }))
  return b2
}

// a press or auto pick is saved before its prompt starts a turn => wt here can end the old process in
// between, so the new session sends it again; turn.start clears the mark
function resendOf(q: Question, session: string): Queued | undefined {
  if (!q.unsent || q.status === 'open' || q.status === 'closed') return undefined
  if (q.status === 'declined') return { id: q.id, session, declined: true, tries: 0 }
  const a = q.answer!
  return a.auto ? { id: q.id, session, option: a.option, text: q.unsent.text, isAuto: true, tries: 0 } : { id: q.id, session, option: a.option, text: a.text, tries: 0 }
}

const withoutUnsent = ({ unsent: _u, ...rest }: Question): Question => rest

export async function markTurnSeen($: EngineInterface, text: string) {
  const lines = new Set(text.split('\n').map(l => l.trim()))
  const isSeen = (q: Question) => q.unsent !== undefined && lines.has(q.unsent.text)
  if ((await current($)).items.some(isSeen)) await change($, b => ({ ...b, items: b.items.map(q => (isSeen(q) ? withoutUnsent(q) : q)) }))
}

// engine 2.1.326: /clear and /resume reset the atom and switch $.session.id() up to ~600 ms
// session.start also fires on a reload or worker respawn => a pane the user hid stays hidden
// herdr mode => herdr/mods/qboard draws the board and answers only via the inbox, so poll must read it
let isHerdrRender = false

export async function readRenderMode($: EngineInterface) {
  const mode = await $.env.get('QBOARD_RENDER')
  // tmux started in a Herdr terminal inherits HC_TERMINAL_ID => a tmux session keeps its pane
  const inHerdr = Boolean(await $.env.get('HC_TERMINAL_ID')) && !(await $.env.get('TMUX'))
  isHerdrRender = mode === 'herdr' || ((!mode || mode === 'auto') && inHerdr)
}

export async function ensurePane($: EngineInterface) {
  try {
    if (isHerdrRender || (await read($, paneHidden))) return
    if (!(await $.ui.panes()).some(p => p.id === PANE)) await $.ui.open({ id: PANE, title: 'qboard' })
  } catch (err) {
    $.ui.log(`qboard: could not open the pane: ${String(err)}`)
  }
}

export async function showPane($: EngineInterface) {
  await update($, paneHidden, () => false)
  await $.ui.open({ id: PANE, title: 'qboard', focus: true })
}

// after session.end, with no session.start => wait for the new id, then load. /resume of the
// current session keeps the id but still resets the atom => load once the wait runs out
export function loadAfterSwitch($: EngineInterface, from: string, triesLeft = SWITCH_TRIES) {
  $.clock.after(SWITCH_STEP_MS, async () => {
    if ((await $.session.id()) === from && triesLeft > 1) loadAfterSwitch($, from, triesLeft - 1)
    else {
      const b = await current($)
      const carried = clearedQueue
      clearedQueue = undefined
      if (carried) await update($, queued, m => ({ ...Object.fromEntries(Object.entries(carried).map(([k, v]) => [k, { ...v, session: b.session }])), ...m }))
      await update($, paneHidden, () => false)
      await ensurePane($)
    }
  })
}

// $.fs.write is writeFile in place => two overlapping writes to one path leave NUL bytes in it.
// one write at a time per file, each takes the newest board => a slow older write never lands last
const boardWrites = new Map<string, Promise<unknown>>()

async function persist($: EngineInterface, b: Board) {
  const path = await boardPath($, b.session)
  const write = async () => {
    const cur = await read($, board)
    const out = cur.session === b.session ? cur : b
    // herdr/mods/qboard shows only boards marked herdr => a press never lands in an inbox nobody reads
    await $.fs.write(path, `${JSON.stringify(isHerdrRender ? { ...out, render: 'herdr' } : out, null, 2)}\n`)
  }
  const done = (boardWrites.get(path) ?? Promise.resolve()).then(write, write)
  boardWrites.set(path, done)
  await done
}

// transform inside update => a pane press and a tool call never overwrite each other
export async function change($: EngineInterface, f: (b: Board) => Board): Promise<Board> {
  await current($)
  const b = await update($, board, f)
  await persist($, b)
  return b
}

export function pressLine(q: Question, a: Resolved): string {
  if (a.declined) return `${q.id} skip (declined: no option fits)`
  return a.option !== undefined ? `${q.id} ${a.option} (${q.options![a.option - 1]})` : `${q.id} ${a.text}`
}

// own prompt.submit hook never sees this plugin's $.prompt.submit => onSend does the hook's board work
async function submit($: EngineInterface, sendText: string, onSend: () => Promise<unknown>): Promise<string | undefined> {
  const sent = await $.prompt.submit({ text: sendText, asUser: true })
  if (sent.drop !== undefined) return sent.drop
  await onSend()
  return undefined
}

// a pane text answer in fill mode reaches the prompt.submit hook as typed "Q3 <text>" => still an answer,
// matched whole so text like "2 workers" or "explain later" is not parsed as an option or follow-up
export const filledAnswers = new Map<string, Resolved>()

async function fill($: EngineInterface, typed: string): Promise<boolean> {
  const filled = await $.prompt.fill({ text: typed })
  $.ui.toast(filled.isFilled ? `in the prompt: ${typed}` : `could not send: ${typed}`)
  return filled.isFilled
}

async function fillTyped($: EngineInterface, q: Question, item: Queued) {
  const typed = typedLine(q, item)
  const isFilled = await fill($, typed)
  if (isFilled && !item.isAsk && item.option === undefined && item.text) filledAnswers.set(typed.trim(), { id: q.id, text: item.text.trim() })
}

export function filledAnswer(b: Board, a: Resolved): ReturnType<typeof parseAnswers> {
  const q = openOrSkip(b, a.id)
  return 'why' in q ? { answers: [], skipped: [q] } : { answers: [a], skipped: [] }
}

export function typedLine(q: Question, item: Queued): string {
  if (item.isUndo) return `${q.id} undo`
  if (item.isAsk) return item.text ? `${q.id} ? ${item.text}` : `${q.id} ${item.isDiscuss ? 'discuss' : 'explain'}`
  if (item.declined) return `${q.id} skip`
  return item.option !== undefined ? `${q.id} ${item.option}` : `${q.id} ${item.text}`
}

function sendLine(q: Question, item: Queued): string {
  if (item.isAuto) return item.text!
  if (item.isUndo) return undoLine(q)
  return item.isAsk ? typedLine(q, item) : pressLine(q, { id: q.id, option: item.option, text: item.text, declined: item.declined })
}

function onSent($: EngineInterface, q: Question, item: Queued): () => Promise<unknown> {
  const at = new Date().toISOString()
  if (item.isAuto) return async () => undefined
  if (item.isUndo) return () => change($, b => undoAuto(b, q.id, at))
  if (item.isDiscuss)
    return async () => {
      startDiscuss(q.id)
      await change($, b => stopAuto(b, q.id))
    }
  return item.isAsk ? () => change($, b => addThread(b, q.id, { who: 'user', text: item.text ?? EXPLAIN_ENTRY, at })) : async () => undefined
}

const isPress = (item: Queued) => !item.isAsk && !item.isUndo && !item.isAuto

function isOwnPress(q: Question, item: Queued): boolean {
  if (item.declined) return q.status === 'declined'
  return q.status === 'answered' && !q.answer?.auto && q.answer?.option === item.option && q.answer?.text === item.text
}

// saved before the send => a reload that loses the submit continuation still leaves the card answered
function savePress(b: Board, item: Queued): Board {
  const q = b.items.find(x => x.id === item.id)
  if (!q || isOwnPress(q, item)) return b
  return applyAnswers(b, [{ id: item.id, option: item.option, text: item.text, declined: item.declined }], new Date().toISOString())
}

function reopenPress(b: Board, item: Queued): Board {
  const q = b.items.find(x => x.id === item.id)
  return q && isOwnPress(q, item) ? reopen(b, item.id, new Date().toISOString()) : b
}

// a Stop drops queued plugin prompts and holds new ones until the person sends input => retry at turn end
const MAX_TRIES = 5

const withoutPending = (q: Question): Question => (q.pending ? (({ pending: _p, ...rest }) => rest)(q) : q)

// herdr/mods/qboard locks a card on this => a follow-up waiting behind a busy turn still shows after a Herdr reload
export function markPending(b: Board, id: string, text: string, at: string): Board {
  return { ...b, items: b.items.map(q => (q.id === id && q.status === 'open' ? { ...q, pending: { text, at } } : q)) }
}

export function clearPending(b: Board, id: string, text: string): Board {
  if (!b.items.some(q => q.id === id && q.pending?.text === text)) return b
  return { ...b, items: b.items.map(q => (q.id === id && q.pending?.text === text ? withoutPending(q) : q)) }
}

async function deliver($: EngineInterface, q: Question, item: Queued, isSendForced = false) {
  const key = queueKey(item)
  const unqueue = () => update($, queued, ({ [key]: _, ...rest }) => rest)
  if (!isSendForced && (await read($, sendMode)) === 'fill') return fillTyped($, q, item)
  const line = sendLine(q, item)
  const isShown = item.isAsk === true
  if (isPress(item)) await change($, b => savePress(b, item))
  if (isPress(item) || item.isAuto) await change($, b => ({ ...b, items: b.items.map(x => (x.id === q.id && x.status !== 'open' ? { ...x, unsent: { text: line, at: new Date().toISOString() } } : x)) }))
  if (isShown) await change($, b => markPending(b, q.id, line, new Date().toISOString()))
  const unpend = () => (isShown ? change($, b => clearPending(b, q.id, line)) : undefined)
  let drop: string | undefined
  try {
    drop = await submit($, line, onSent($, q, item))
  } catch (err) {
    await unpend()
    if (isPress(item)) await change($, b => reopenPress(b, item))
    throw err
  }
  if (drop === undefined) {
    await unpend()
    return unqueue()
  }
  $.ui.log(`qboard: ${typedLine(q, item)} dropped (${drop}), try ${item.tries + 1} of ${MAX_TRIES}`)
  if (item.tries + 1 >= MAX_TRIES) {
    await unpend()
    await unqueue()
    if (item.isAuto) return change($, b => undoAuto(b, q.id, new Date().toISOString()))
    if (isPress(item)) await change($, b => reopenPress(b, item))
    return fillTyped($, q, item)
  }
  await update($, queued, m => ({ ...m, [key]: { ...item, tries: item.tries + 1 } }))
}

const queueKey = (item: Queued) => (item.isAsk ? `${item.id}?` : item.isUndo ? `${item.id}!` : item.id)

// a press or auto pick is saved before its prompt is sent => it stays queued only while that answer stands
function isQueuedLive(b: Board, item: Queued): Question | undefined {
  const q = item.session === b.session ? b.items.find(x => x.id === item.id) : undefined
  if (!q) return undefined
  if (item.isUndo) return isAutoUndoable(q, Date.now()) ? q : undefined
  if (item.isAuto) return q.status === 'answered' && q.answer?.auto && q.answer.option === item.option ? q : undefined
  if (isPress(item)) return isOwnPress(q, item) ? q : undefined
  return q.status === 'open' ? q : undefined
}

export const QUEUED_NOTE = 'queued, sends after the turn'

// /resume leaves the queue behind => a saved press it holds was never sent, so its card opens again
async function reopenQueuedPresses($: EngineInterface) {
  const items = Object.values(await read($, queued)).filter(isPress)
  if (items.length > 0) await change($, b => items.reduce((cur, item) => (isQueuedLive(cur, item) ? reopenPress(cur, item) : cur), b))
}

// a dropped press has not reached claude => a typed answer to its card still counts and replaces it
export async function withQueuedPressesOpen($: EngineInterface, b: Board): Promise<{ view: Board; held: Set<string> }> {
  const held = new Set(Object.values(await read($, queued)).filter(item => isPress(item) && isQueuedLive(b, item)).map(item => item.id))
  if (held.size === 0) return { view: b, held }
  const asOpen = ({ answer: _a, declined: _d, ...rest }: Question): Question => ({ ...rest, status: 'open' })
  return { view: { ...b, items: b.items.map(q => (held.has(q.id) ? asOpen(q) : q)) }, held }
}

export async function dropQueued($: EngineInterface, id: string) {
  await change($, b => ({ ...b, items: b.items.map(x => (x.id === id ? withoutPending(x) : x)) }))
  return update($, queued, ({ [id]: _, [`${id}?`]: _ask, ...rest }) => rest)
}

let flushing: Promise<unknown> = Promise.resolve()

// an item stays in the queue until its send settles => its card stays locked, no second answer races it
export function flushQueued($: EngineInterface) {
  const run = async () => {
    for (const key of Object.keys(await read($, queued))) {
      const item = (await read($, queued))[key]
      if (!item) continue
      const q = isQueuedLive(await current($), item)
      if (!q) {
        await change($, b => ({ ...b, items: b.items.map(x => (x.id === item.id ? withoutPending(x) : x)) }))
        await update($, queued, ({ [key]: _, ...rest }) => rest)
        continue
      }
      await deliver($, q, item, true)
    }
  }
  flushing = flushing.then(run, run)
  return flushing
}

async function send($: EngineInterface, q: Question, a: Resolved, isRelay = false) {
  const session = (await current($)).session
  await deliver($, q, { id: q.id, session, option: a.option, text: a.text, ...(a.declined ? { declined: true } : {}), tries: 0 }, isRelay)
}

async function sendFollowUp($: EngineInterface, q: Question, f: { text?: string; isDiscuss?: true }, isRelay = false) {
  const session = (await current($)).session
  await deliver($, q, { id: q.id, session, ...f, isAsk: true, tries: 0 }, isRelay)
}

const autoFired = new Set<string>()
let isFiring = false

// the pick is saved before the prompt goes out => a press, relay or typed answer meanwhile sees a done card
// and overwrites it, instead of the lean landing after the user's answer; once per question per process
async function fireDue($: EngineInterface) {
  if (!isInteractive || isFiring) return
  isFiring = true
  try {
    const b = await current($)
    const now = Date.now()
    const held = await read($, queued)
    const pickedOf = await read($, picked)
    const sendingOf = await read($, sending)
    for (const q of b.items) {
      const key = `${b.session}/${q.id}`
      if (!isAutoDue(q, now) || autoFired.has(key) || held[q.id] || held[`${q.id}?`] || pickedOf[q.id] !== undefined || sendingOf[q.id] !== undefined || pressing.has(q.id)) continue
      autoFired.add(key)
      const line = autoLine(q)
      let isSaved = false
      await change($, cur => {
        const c = cur.items.find(x => x.id === q.id)
        if (!c || !isAutoDue(c, Date.now())) return cur
        isSaved = true
        return applyAnswers(cur, [{ id: q.id, option: q.lean, auto: true }], new Date().toISOString())
      })
      if (isSaved) await deliver($, q, { id: q.id, session: b.session, option: q.lean, text: line, isAuto: true, tries: 0 }, true)
      else autoFired.delete(key)
    }
  } finally {
    isFiring = false
  }
}

async function sendUndo($: EngineInterface, q: Question, isRelay = false) {
  const session = (await current($)).session
  await deliver($, q, { id: q.id, session, isUndo: true, tries: 0 }, isRelay)
}

// a pending undo checks isAutoUndoable before it reopens the card => a dismiss meanwhile would drop it unseen
async function dismissUnlessUndoing($: EngineInterface, id: string) {
  if (pressing.has(`${id}!`) || (await read($, queued))[`${id}!`]) return
  await change($, b => dismissAuto(b, id, new Date().toISOString()))
}

async function whileSending($: EngineInterface, id: string, text: string, work: () => Promise<unknown>) {
  await update($, sending, s => ({ ...s, [id]: text }))
  try {
    await work()
  } finally {
    await update($, sending, ({ [id]: _, ...rest }) => rest)
  }
}

const MAX_DRAFT_ROWS = 6
// rows 1 => single-line field that drops typed newlines; 2+ => textarea
const MIN_DRAFT_ROWS = 2

export function draftRows(draft: string | undefined): number {
  return Math.min(MAX_DRAFT_ROWS, Math.max(MIN_DRAFT_ROWS, (draft ?? '').split('\n').length))
}

// pane body minus card border + padding (4) and the focus hint "⏎ send · \⏎ new line" the Input draws beside its text (20)
const INPUT_CHROME_COLUMNS = 24
const MIN_INPUT_WIDTH = 10

// upstream: Input clips a line wider than the field with an ellipsis instead of wrapping
export function needsDraftPreview(draft: string | undefined, bodyColumns: number): boolean {
  const width = Math.max(MIN_INPUT_WIDTH, bodyColumns - INPUT_CHROME_COLUMNS)
  return (draft ?? '').split('\n').some(l => [...l].length > width)
}

// update() is not atomic across two concurrent presses => the claim is a sync check-and-set
const pressing = new Set<string>()

async function whilePicked($: EngineInterface, key: string, option: number, work: () => Promise<unknown>) {
  if (pressing.has(key)) return
  pressing.add(key)
  try {
    await update($, picked, p => ({ ...p, [key]: option }))
    await work()
  } finally {
    pressing.delete(key)
    await update($, picked, ({ [key]: _, ...rest }) => rest)
  }
}

async function whileClaimed(key: string, work: () => Promise<unknown>) {
  if (pressing.has(key)) return
  pressing.add(key)
  try {
    await work()
  } finally {
    pressing.delete(key)
  }
}

export async function takeDraft($: EngineInterface, id: string): Promise<string> {
  let text = ''
  await update($, drafts, d => {
    text = d[id]?.trim() ?? ''
    return { ...d, [id]: '' }
  })
  return text
}

const FILE_PATH = /(?<![\w./~-])((?:~\/|\.{1,2}\/|\/)?[\w.@+-]+(?:\/[\w.@+-]+)*\.(?:html?|md|svg|png|jpe?g|gif|webp|pdf|txt))(?![\w/-]|\.\w)/gi

export function filePaths(text: string): string[] {
  return [...new Set([...text.matchAll(FILE_PATH)].map(m => m[1]!))]
}

export function resolvePath(path: string, cwd: string, home: string): string {
  const full = path === '~' ? home : path.startsWith('~/') ? `${home}/${path.slice(2)}` : path.startsWith('/') ? path : `${cwd}/${path}`
  const parts: string[] = []
  for (const part of full.split('/')) {
    if (part === '..') parts.pop()
    else if (part && part !== '.') parts.push(part)
  }
  return `/${parts.join('/')}`
}

export const cardTexts = (q: Question) => [q.text, ...(q.context ? [q.context] : []), ...(q.notes ?? []), ...(q.thread ?? []).map(t => t.text)]

async function existingFiles($: EngineInterface, texts: readonly string[], cwdOf?: string): Promise<Map<string, string>> {
  const cwd = cwdOf ?? (await $.session.cwd())
  const home = (await $.env.get('HOME')) ?? ''
  const paths = [...new Set(texts.flatMap(filePaths))].map(path => [path, resolvePath(path, cwd, home)] as const)
  const exists = await Promise.all(paths.map(([, abs]) => $.fs.exists(abs)))
  return new Map(paths.filter((_, i) => exists[i]))
}

// E1: `open` runs .command, .app, .webloc and scripts => a non-URL target must be a viewer type.
const VIEWER_FILE = /\.(?:html?|md|svg|png|jpe?g|gif|webp|pdf|txt|json|csv|log)$/i
export const isViewerFile = (path: string) => VIEWER_FILE.test(path)

export async function openFile($: EngineInterface, path: string) {
  if (!isUrl(path) && !isViewerFile(path)) return $.ui.toast(`qboard: will not open ${path}`)
  const r = await $.process.run(['open', path])
  if (r.exitCode !== 0) $.ui.toast(`could not open ${path}`)
}

const LINKS_MAX = 20
const LINK_LABEL_MAX = 24
export const STRIP_SHOWN = 4
const FRESH_MS = 10 * 60 * 1000

export const isUrl = (target: string) => /^https?:\/\/\S+$/i.test(target)

export function linkLabel(label: string): string {
  const flat = label.trim().replace(/\s+/g, ' ')
  return flat.length > LINK_LABEL_MAX ? `${flat.slice(0, LINK_LABEL_MAX - 1)}…` : flat
}

const PANEL_STATUS: readonly string[] = ['pending', 'in_progress', 'complete', 'error']
const PANEL_MAX_SECTIONS = 8
const PANEL_MAX_ROWS = 20
const PANEL_MAX_BUTTONS = 6
const PANEL_MAX_PILLS = 4
const PANEL_MAX_ID = 64
const PANEL_ACTION = /^[a-z0-9][a-z0-9-]{0,31}$/
const PANEL_MAX_CHARS = 120
const PANEL_MAX_DATA = 16 * 1024
const HISTORY_MAX = 100
const HISTORY_MS = 24 * 3600_000

const isPanelStatus = (v: unknown): v is PanelStatus => typeof v === 'string' && PANEL_STATUS.includes(v)

function capPanelValue(v: unknown, key = ''): unknown {
  if (typeof v === 'string') return v.slice(0, PANEL_MAX_CHARS)
  if (Array.isArray(v)) return v.slice(0, key === 'buttons' ? PANEL_MAX_BUTTONS : PANEL_MAX_ROWS).map(x => capPanelValue(x))
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === 'id' ? x : capPanelValue(x, k)]))
  return v
}

const BUTTONS_RULE = 'qboard: actions buttons need a label and an action of a-z, 0-9 and -, up to 32 chars; a tip must be a string.'

const PILL_RULE = 'qboard: actions pill needs a text; a tip must be a string.'

const isPill = (v: unknown) => isObject(v) && typeof v.text === 'string' && (v.tip === undefined || typeof v.tip === 'string')

const isButtons = (v: unknown): v is Button[] => Array.isArray(v) && v.every(b => typeof b?.action === 'string' && PANEL_ACTION.test(b.action) && typeof b.label === 'string' && (b.tip === undefined || typeof b.tip === 'string'))

const isObject = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v)

type Button = { action: string; label: string; context?: unknown; tip?: string }

function panelButtons(panel: Panel | undefined): Button[] {
  const fromSections = (panel?.sections ?? []).flatMap(x => (x.type === 'actions' && Array.isArray(x.buttons) ? (x.buttons as Button[]) : []))
  return [...fromSections, ...(Array.isArray(panel?.data?.buttons) ? (panel.data.buttons as Button[]) : [])]
}

// unknown types pass => a newer skill never breaks an older mod; the renderer draws them as unsupported
export function panelSection(s: unknown): PanelSection | string {
  const sec = s as PanelSection | undefined
  if (!sec || typeof sec !== 'object' || Array.isArray(sec)) return 'qboard: section must be an object.'
  if (typeof sec.id !== 'string' || !sec.id.trim() || sec.id.length > PANEL_MAX_ID) return `qboard: section needs a non-empty id of up to ${PANEL_MAX_ID} chars.`
  if (typeof sec.type !== 'string' || !sec.type.trim()) return 'qboard: section needs a type.'
  if (sec.type === 'steps' && !(Array.isArray(sec.items) && sec.items.every(i => typeof i?.label === 'string' && isPanelStatus(i.status)))) {
    return `qboard: steps items need a label and a status (${PANEL_STATUS.join(', ')}).`
  }
  if (sec.type === 'actions' && !isButtons(sec.buttons)) return BUTTONS_RULE
  if (sec.type === 'actions' && sec.pill !== undefined && !isPill(sec.pill)) return PILL_RULE
  if (sec.type === 'kv' && !(Array.isArray(sec.rows) && sec.rows.every(Array.isArray))) return 'qboard: kv rows must be a list of [key, value, tone?] lists.'
  if (sec.type === 'badge' && !(Array.isArray(sec.items) && sec.items.every(i => typeof i?.text === 'string'))) return 'qboard: badge items need a text.'
  const capped = capPanelValue(sec) as PanelSection
  return capped.type === 'badge' && Array.isArray(capped.items) ? { ...capped, items: capped.items.slice(0, PANEL_MAX_PILLS) } : capped
}

const toastedPanelErrors = new Set<string>()

// history is the session's state log, not content => clear and an emptied panel keep it
export function applyPanel(panel: Panel | undefined, op: PanelOp): Panel | undefined | string {
  const keys = Object.keys(op).filter(k => op[k as keyof PanelOp] !== undefined)
  if (keys.length === 0) return 'qboard: give title, status, section, remove, clear, view or data.'
  const history = panel?.history?.length ? { history: panel.history } : undefined
  if (op.clear) return keys.length === 1 ? (history && { sections: [], ...history }) : 'qboard: clear takes no other key.'
  if (op.title !== undefined && typeof op.title !== 'string') return 'qboard: title must be a string.'
  if (op.status !== undefined && !isPanelStatus(op.status)) return `qboard: status must be one of ${PANEL_STATUS.join(', ')}.`
  if (op.view !== undefined && op.view !== null && !(typeof op.view === 'string' && PANEL_ACTION.test(op.view))) return 'qboard: view must be null or a name of a-z, 0-9 and -, up to 32 chars.'
  if (op.view === null && op.data !== undefined) return 'qboard: view null drops the data; send data with a view name.'
  if (op.data !== undefined && !isObject(op.data)) return 'qboard: data must be an object; data keys merge, null deletes a key.'
  if (op.data !== undefined && Object.hasOwn(op.data, '__proto__')) return 'qboard: data cannot have a __proto__ key.'
  let sections = panel?.sections ?? []
  if (op.remove !== undefined) {
    if (!sections.some(x => x.id === op.remove)) return `qboard: no panel section ${op.remove}.`
    sections = sections.filter(x => x.id !== op.remove)
  }
  if (op.section !== undefined) {
    const sec = panelSection(op.section)
    if (typeof sec === 'string') return sec
    const at = sections.findIndex(x => x.id === sec.id)
    if (at < 0 && sections.length >= PANEL_MAX_SECTIONS) return `qboard: the panel holds ${PANEL_MAX_SECTIONS} sections; remove one first.`
    sections = at < 0 ? [...sections, sec] : sections.map((x, i) => (i === at ? sec : x))
  }
  const view = op.view === undefined ? panel?.view : (op.view ?? undefined)
  const data: Record<string, unknown> = { ...(op.view !== null && view === panel?.view ? panel?.data : undefined) }
  for (const [k, v] of Object.entries(op.data ?? {})) {
    if (v === null) delete data[k]
    else data[k] = v
  }
  if (data.buttons !== undefined && !isButtons(data.buttons)) return BUTTONS_RULE.replace('actions buttons', 'data.buttons')
  const size = new TextEncoder().encode(JSON.stringify(data)).length
  if (size > PANEL_MAX_DATA) return `qboard: data is ${size} bytes after the merge, over ${PANEL_MAX_DATA}.`
  const hasData = Object.keys(data).length > 0
  const next: Panel = { sections, ...(view ? { view } : {}), ...(hasData ? { data } : {}) }
  const actions = panelButtons(next).map(x => x.action)
  if (new Set(actions).size !== actions.length) return 'qboard: each button action must be unique on the panel; put the difference in the action name.'
  const title = op.title !== undefined ? op.title.trim().slice(0, PANEL_MAX_CHARS) : panel?.title
  const status = op.status ?? panel?.status
  if (!title && !status && sections.length === 0 && !view && !hasData) return history && { sections: [], ...history }
  return { ...(title ? { title } : {}), ...(status ? { status } : {}), ...next, ...history }
}

export function withPanel(b: Board, panel: Panel | undefined): Board {
  const { panel: _, ...rest } = b
  return panel ? { ...rest, panel } : rest
}

export const isPanelShown = (p: Panel | undefined): p is Panel => Boolean(p && (p.title || p.status || p.sections.length || p.view || p.data))

export function panelAction(b: Board, action: string): Button | undefined {
  return panelButtons(b.panel).find(x => x.action === action)
}

export function withHistory(b: Board, state: PanelState, at: string): Board {
  const h = b.panel?.history ?? []
  if (h.at(-1)?.state === state) return b
  const since = Date.parse(at) - HISTORY_MS
  const history = [...h, { at, state }].filter(x => Date.parse(x.at) >= since).slice(-HISTORY_MAX)
  return { ...b, panel: { ...(b.panel ?? { sections: [] }), history } }
}

export async function recordState($: EngineInterface, state: PanelState) {
  if ((await current($)).panel?.history?.at(-1)?.state === state) return
  await change($, b => withHistory(b, state, new Date().toISOString()))
}

export function actionLine(button: { action: string; label: string; context?: unknown }): string {
  const label = button.label.replace(/\s+/g, ' ').trim()
  return `panel action: ${button.action} (${label})${button.context === undefined ? '' : ` ${JSON.stringify(button.context)}`}`
}

export function addLink(b: Board, link: Link): Board {
  const rest = (b.links ?? []).filter(l => l.target !== link.target)
  return { ...b, links: [link, ...rest].slice(0, LINKS_MAX) }
}

const PASTED_MAX = 5
const URL_IN_TEXT = /https?:\/\/[^\s<>"'`]+/gi
const SECRET_PARAM = /token|secret|passw|pwd|sig|key|auth|code|credential|session|jwt|^x-amz-/i
const SECRET_PATH = /^hooks\.slack\.com\/services\/|\/api\/webhooks\/|^api\.telegram\.org\/bot/i

function trimUrl(raw: string): string {
  let url = raw.split('](')[0]!
  for (;;) {
    const last = url.at(-1) ?? ''
    const unbalanced = (open: string) => url.split(open).length < url.split(last).length
    if (/[.,;:!?*_]/.test(last) || (last === ')' && unbalanced('(')) || (last === ']' && unbalanced('['))) url = url.slice(0, -1)
    else return url
  }
}

export function carriesSecret(url: URL): boolean {
  if (url.username || url.password || SECRET_PATH.test(url.hostname + url.pathname)) return true
  const params = `${url.search.slice(1)}&${url.hash.slice(1)}`.split('&').map(p => p.split('=')[0]!)
  return params.some(k => SECRET_PARAM.test(k))
}

function slackTime(p: string): string {
  const d = new Date(Number(p.slice(1, 11)) * 1000)
  const two = (n: number) => String(n).padStart(2, '0')
  return `${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`
}

function decodePart(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

export function urlLabel(url: URL): string {
  const host = url.hostname.replace(/^www\./, '')
  const parts = url.pathname.split('/').filter(Boolean).map(decodePart)
  if (host === 'github.com' && parts.length >= 2) {
    const [, repo, kind, ref] = parts
    if (kind === 'pull' && ref) return `PR #${ref} ${repo}`
    if (kind === 'issues' && ref) return `issue #${ref} ${repo}`
    if (kind === 'commit' && ref) return `${repo} ${ref.slice(0, 7)}`
    if (!kind) return `${parts[0]}/${repo}`
    return `${repo} ${parts.at(-1)}`
  }
  if (host.endsWith('.slack.com') && parts[0] === 'archives') {
    const p = parts[2]
    return p && /^p\d{10}/.test(p) ? `Slack ${slackTime(p)}` : 'Slack channel'
  }
  if (host === 'linear.app') {
    const at = parts.indexOf('issue')
    if (at >= 0 && parts[at + 1]) return parts[at + 1]!.toUpperCase()
  }
  if (host === 'docs.google.com' && parts[0] === 'document') return 'Google Doc'
  if (host === 'docs.google.com' && parts[0] === 'spreadsheets') return 'Google Sheet'
  if (/(^|\.)youtube\.com$/.test(host) && parts[0] === 'watch') return 'YouTube video'
  const tail = parts.at(-1)
  return linkLabel(tail ? `${host} ${tail}` : host)
}

export function pastedLinks(text: string): { target: string; label: string }[] {
  const seen = new Set<string>()
  const out: { target: string; label: string }[] = []
  for (const m of text.matchAll(URL_IN_TEXT)) {
    const target = trimUrl(m[0]).replace(/^https?:/i, scheme => scheme.toLowerCase())
    if (seen.has(target)) continue
    seen.add(target)
    const url = URL.canParse(target) ? new URL(target) : undefined
    if (!url || carriesSecret(url)) continue
    out.push({ target, label: linkLabel(urlLabel(url)) })
    if (out.length === PASTED_MAX) break
  }
  return out
}

// a pin the agent labelled keeps its label; the first URL in the prompt ends on top
export function addPastedLinks(b: Board, pasted: readonly { target: string; label: string }[], at: string): Board {
  return pasted.reduceRight((cur, l) => addLink(cur, { ...l, label: cur.links?.find(x => x.target === l.target)?.label ?? l.label, at }), b)
}

export function restoreLink(b: Board, link: Link, index: number): Board {
  const links = b.links ?? []
  if (links.some(l => l.target === link.target)) return b
  return { ...b, links: [...links.slice(0, index), link, ...links.slice(index)].slice(0, LINKS_MAX) }
}

export function editLink(b: Board, target: string, patch: Partial<Link>): Board {
  return { ...b, links: (b.links ?? []).map(l => (l.target === target ? { ...l, ...patch } : l)) }
}

type Pinned = { target: string; deny?: undefined } | { deny: string; target?: undefined }

export async function pinTarget($: EngineInterface, raw: string): Promise<Pinned> {
  if (isUrl(raw)) return { target: raw.replace(/^https?:/i, scheme => scheme.toLowerCase()) }
  const abs = resolvePath(raw, await $.session.cwd(), (await $.env.get('HOME')) ?? '')
  const st = await $.fs.stat(abs).catch(() => undefined)
  if (st?.kind !== 'file') {
    if (!st && /^[a-z][\w+.-]*:/i.test(raw)) return { deny: `qboard: target must be an http(s) URL or a file path, got ${raw}.` }
    return { deny: `qboard: no file at ${abs}.` }
  }
  if (!isViewerFile(abs)) return { deny: 'qboard: a file pin must be a page, doc, image or data file (html md svg png jpg gif webp pdf txt json csv log).' }
  return { target: abs }
}

export async function pinnedTarget($: EngineInterface, raw: string | undefined): Promise<Pinned> {
  const want = raw?.trim()
  if (!want) return { deny: 'qboard: target is required.' }
  const links = (await current($)).links ?? []
  const key = isUrl(want) ? want.replace(/^https?:/i, scheme => scheme.toLowerCase()) : resolvePath(want, await $.session.cwd(), (await $.env.get('HOME')) ?? '')
  const hit = links.find(l => l.target === want || l.target === key)
  return hit ? { target: hit.target } : { deny: `qboard: no link pinned at ${want}.` }
}

export function removeLink(b: Board, target: string): Board {
  return { ...b, links: (b.links ?? []).filter(l => l.target !== target) }
}

export function shortTarget(target: string, home: string): string {
  if (isUrl(target)) return target.replace(/^https?:\/\//i, '')
  return home && target.startsWith(`${home}/`) ? `~${target.slice(home.length)}` : target
}

export function targetParts(target: string, home: string): { dir: string; name: string } {
  const short = shortTarget(target, home)
  if (isUrl(target)) return { dir: short, name: '' }
  const cut = short.lastIndexOf('/') + 1
  return { dir: short.slice(0, cut), name: short.slice(cut) }
}

type UrlKind = 'pr' | 'issue' | 'commit' | 'github' | 'slack' | 'datadog' | 'grafana' | 'linear' | 'notion' | 'gdoc' | 'gsheet' | 'youtube' | 'facebook' | 'tiktok' | 'local' | 'web'

const EMOJI: Record<UrlKind, string> = { pr: '🔀', issue: '🐛', commit: '🔖', github: '🐙', slack: '💬', datadog: '🐶', grafana: '📈', linear: '🎫', notion: '📓', gdoc: '📃', gsheet: '📊', youtube: '📺', facebook: '👥', tiktok: '🎵', local: '🏠', web: '🌐' }

// nerd glyphs draw 1 cell, emoji 2 => the pad keeps labels in one column; terminal only, the desktop app has no Nerd Font
// no google docs or tiktok logo in nerd fonts => file-document and music-note glyphs
const NERD: Record<UrlKind, string> = { pr: '\uf407 ', issue: '\uf41b ', commit: '\uf417 ', github: '\uf09b ', slack: '\ue8a4 ', datadog: '\u{f0a43} ', grafana: '\ue7f3 ', linear: '\u{f0516} ', notion: '\ue848 ', gdoc: '\u{f0219} ', gsheet: '\u{f09f7} ', youtube: '\u{f05c3} ', facebook: '\uf09a ', tiktok: '\u{f0387} ', local: '\u{f02dc} ', web: '\uf0ac ' }

function urlKind(target: string): UrlKind {
  const url = URL.canParse(target) ? new URL(target) : undefined
  const host = url?.hostname.replace(/^www\./, '') ?? ''
  if (host === 'github.com') {
    const kind = url!.pathname.split('/')[3]
    return kind === 'pull' ? 'pr' : kind === 'issues' ? 'issue' : kind === 'commit' ? 'commit' : 'github'
  }
  if (host.endsWith('.slack.com')) return 'slack'
  if (/(^|\.)datadoghq\.(com|eu)$/.test(host)) return 'datadog'
  if (host.includes('grafana')) return 'grafana'
  if (host === 'linear.app') return 'linear'
  if (/(^|\.)notion\.(so|site)$/.test(host)) return 'notion'
  if (host === 'docs.google.com') {
    const app = url!.pathname.split('/')[1]
    if (app === 'document') return 'gdoc'
    if (app === 'spreadsheets') return 'gsheet'
  }
  if (/(^|\.)youtube\.com$/.test(host) || host === 'youtu.be') return 'youtube'
  if (/(^|\.)(facebook|fb)\.com$/.test(host)) return 'facebook'
  if (/(^|\.)tiktok\.com$/.test(host)) return 'tiktok'
  if (host === 'localhost' || host === '127.0.0.1') return 'local'
  return 'web'
}

export function linkIcon(target: string, isNerd = false): string {
  if (isUrl(target)) return (isNerd ? NERD : EMOJI)[urlKind(target)]
  const ext = target.slice(target.lastIndexOf('.') + 1).toLowerCase()
  if (ext === 'html' || ext === 'htm') return '📄'
  if (ext === 'md') return '📝'
  if (['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp'].includes(ext)) return '📷'
  return '📎'
}

export const linkKey = (l: Link) => `link:${l.target}`

// same ranks as linkRole in herdr/mods/qboard/views/links.js; qboard-format.test.mjs checks the list
const LINK_RANK = ['ticket', 'pr', 'ci', 'page']

function linkRole(target: string): string {
  const url = URL.canParse(target) ? new URL(target) : undefined
  if (url?.hostname === 'linear.app') return 'ticket'
  if (url?.hostname.replace(/^www\./, '') === 'github.com') {
    const kind = url.pathname.split('/')[3]
    if (url.pathname.endsWith('/checks')) return 'ci'
    return kind === 'pull' ? 'pr' : kind === 'actions' || kind === 'runs' || kind === 'checks' ? 'ci' : ''
  }
  return !url && /\.(?:html?|md)$/i.test(target) ? 'page' : ''
}

const rankOf = (l: Link) => {
  const i = LINK_RANK.indexOf(linkRole(l.target))
  return i < 0 ? LINK_RANK.length : i
}

// board links are stored newest first => a stable sort keeps the rest newest first
export const orderLinks = (links: readonly Link[]) => links.map((l, i) => [rankOf(l), i, l] as const).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(([, , l]) => l)

export const isFresh = (l: Link, now: number) => now - Date.parse(l.at) < FRESH_MS

export function stripLinks(links: readonly Link[], now: number, isExpanded: boolean): { shown: Link[]; more: number } {
  const all = orderLinks(links)
  if (isExpanded) return { shown: all, more: 0 }
  const shown = all.filter((l, i) => i < STRIP_SHOWN || isFresh(l, now))
  return { shown, more: all.length - shown.length }
}

function distinctPart(target: string): string {
  if (!isUrl(target)) return target.split('/').filter(Boolean).at(-2) ?? target
  const url = URL.canParse(target) ? new URL(target) : undefined
  const parts = url?.pathname.split('/').filter(Boolean) ?? []
  const n = /^\/[^/]+\/[^/]+\/(?:pull|issues)\/(\d+)/.exec(url?.pathname ?? '')?.[1]
  if (n) return `#${n}`
  if (parts[2] === 'commit' && parts[3]) return parts[3].slice(0, 7)
  return parts.at(-1) ?? url?.hostname ?? target
}

export function chipLabels(links: readonly Link[]): string[] {
  const count = new Map<string, number>()
  for (const l of links) count.set(l.label, (count.get(l.label) ?? 0) + 1)
  return links.map(l => (count.get(l.label)! > 1 ? `${l.label} ${distinctPart(l.target)}` : l.label))
}

export async function withUpdatedAt($: EngineInterface, links: readonly Link[]): Promise<Link[]> {
  return Promise.all(links.map(async l => {
    if (isUrl(l.target)) return l
    const st = await $.fs.stat(l.target).catch(() => undefined)
    return st ? { ...l, at: new Date(st.mtimeMs).toISOString() } : l
  }))
}

export function dropLink($: EngineInterface, target: string) {
  return change($, b => removeLink(b, target))
}

function shellSegments(command: string): string[][] {
  const segments: string[][] = [[]]
  let word: string | undefined
  let quote = ''
  const end = () => {
    if (word !== undefined) segments.at(-1)!.push(word)
    word = undefined
  }
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!
    if (quote) {
      if (c === quote) quote = ''
      else word = (word ?? '') + c
    } else if (c === '"' || c === "'") {
      quote = c
      word ??= ''
    } else if (c === '#' && word === undefined) {
      while (i + 1 < command.length && command[i + 1] !== '\n') i++
    } else if (c === '\\' && i + 1 < command.length) word = (word ?? '') + command[++i]
    else if (/\s/.test(c) && c !== '\n') end()
    else if (c === ';' || c === '&' || c === '|' || c === '\n') {
      end()
      if (segments.at(-1)!.length) segments.push([])
    } else word = (word ?? '') + c
  }
  end()
  return segments.filter(s => s.length > 0)
}

export type Move = { from: string; to: string }
type FileOp = { op: 'mv' | 'rm'; paths: string[] }

function withoutRedirects(words: readonly string[]): string[] {
  const kept: string[] = []
  for (let i = 0; i < words.length; i++) {
    if (!/^\d*[<>]/.test(words[i]!)) kept.push(words[i]!)
    else if (/^\d*[<>]+$/.test(words[i]!)) i++
  }
  return kept
}

function fileOps(command: string, cwd: string, home: string): FileOp[] {
  const ops: FileOp[] = []
  let dir = cwd
  for (const words of shellSegments(command)) {
    const args = words.slice(Math.max(0, words.findIndex(w => !/^\w+=/.test(w))))
    if (args[0] === 'cd') dir = resolvePath(args[1] ?? '~', dir, home)
    let at = dir
    let op: FileOp['op'] | undefined
    let rest: string[] = []
    if (args[0] === 'mv' || args[0] === 'rm') {
      op = args[0]
      rest = args.slice(1)
    } else if (args[0] === 'git') {
      const sub = args.findIndex((a, i) => i > 0 && args[i - 1] !== '-C' && (a === 'mv' || a === 'rm'))
      const c = args.indexOf('-C')
      if (c > 0 && c < sub && args[c + 1]) at = resolvePath(args[c + 1]!, dir, home)
      if (sub > 0 && args.slice(1, sub).every((a, i) => a.startsWith('-') || args[i] === '-C')) {
        op = args[sub] as FileOp['op']
        rest = args.slice(sub + 1)
      }
    }
    if (!op) continue
    const paths = withoutRedirects(rest)
      .filter(a => !a.startsWith('-'))
      .map(p => resolvePath(p, at, home))
    if (paths.length >= (op === 'mv' ? 2 : 1)) ops.push({ op, paths })
  }
  return ops
}

export function movesIn(command: string, cwd: string, home: string): Move[] {
  return fileOps(command, cwd, home).flatMap(({ op, paths }) => {
    if (op !== 'mv') return []
    const to = paths.at(-1)!
    return paths.slice(0, -1).map(from => ({ from, to }))
  })
}

// paths a command rm / git rm / mv takes away: a stash, checkout or rebuild names none => its pins stay
export function removedIn(command: string, cwd: string, home: string): string[] {
  return fileOps(command, cwd, home).flatMap(({ op, paths }) => (op === 'mv' ? paths.slice(0, -1) : paths))
}

const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1)

export function movedCandidates(target: string, moves: readonly Move[]): string[] {
  return moves.flatMap(({ from, to }) => {
    if (target !== from && !target.startsWith(`${from}/`)) return []
    const tail = target.slice(from.length)
    return [`${to}/${baseName(from)}${tail}`, `${to}${tail}`]
  })
}

type EditDiffFile = { filePath: string; created?: true }

export async function followMovedLinks($: EngineInterface, cwd: string, command: string, diffFiles: readonly EditDiffFile[]) {
  const pinned = ((await current($)).links ?? []).filter(l => !isUrl(l.target))
  if (pinned.length === 0) return
  const isFile = async (path: string) => (await $.fs.stat(path).catch(() => undefined))?.kind === 'file'
  const gone = (await Promise.all(pinned.map(async l => ((await isFile(l.target)) ? undefined : l.target)))).filter(t => t !== undefined)
  if (gone.length === 0) return
  const home = (await $.env.get('HOME')) ?? ''
  const moves = movesIn(command, cwd, home)
  const removed = removedIn(command, cwd, home)
  const created = diffFiles.filter(f => f.created).map(f => f.filePath)
  const moved = new Map<string, string | undefined>()
  for (const target of gone) {
    const byName = created.filter(p => baseName(p) === baseName(target))
    const candidates = [...movedCandidates(target, moves), ...(byName.length === 1 ? byName : [])]
    let found: string | undefined
    for (const path of candidates) if (!found && (await isFile(path))) found = path
    if (found || removed.some(p => target === p || target.startsWith(`${p}/`))) moved.set(target, found)
  }
  await change($, b => {
    const taken = new Set((b.links ?? []).map(l => l.target))
    const links = (b.links ?? []).flatMap(l => {
      if (!moved.has(l.target)) return [l]
      const to = moved.get(l.target)
      if (!to || taken.has(to)) return []
      taken.add(to)
      return [{ ...l, target: to }]
    })
    return { ...b, links }
  })
}

// the mirror only reads files: Elastic EDR scans each exec, `qflow role ls` every 2 s cost a full core
const POLL_MS = 2000
const LIST_EVERY = 15

type Member = { role?: string; group?: string }
export type CardSource = {
  key: string
  label: string
  files: Map<string, string>
  sentTo?: string
  pick: (option: number) => void
  answer: (text: string) => void
  ask: (text?: string) => void
  discuss: () => void
  decline: () => void
  undo: () => void
  dismiss: () => void
  later: (isLater: boolean) => void
}
type Follower = { sid: string; name: string; cwd: string }

let pollTimer: { cancel: () => void } | undefined
let tickTimer: { cancel: () => void } | undefined
let isPolling = false
let polls = 0
let followers: Follower[] | undefined
let inboxSeen = ''
let isInteractive = false
let isBoardTouched = false
let isReminderTurn = false
// a discuss talks in chat => no chat-question reminder until that card is settled (answered, declined, closed or edited) or the session switches
const discussing = new Set<string>()

async function readJson<T>($: EngineInterface, path: string): Promise<T | undefined> {
  try {
    return JSON.parse((await $.fs.read(path)) as string) as T
  } catch {
    return undefined
  }
}

async function qroleDir($: EngineInterface, kind: 'members' | 'groups' = 'members') {
  return `${(await $.env.get('HOME')) ?? ''}/.local/state/qrole/${kind}`
}

export async function followerAskDeny($: EngineInterface): Promise<string | undefined> {
  const sid = await $.session.id()
  if (!/^[A-Za-z0-9-]+$/.test(sid)) return undefined
  const me = await readJson<{ role?: string; group?: string }>($, `${await qroleDir($)}/${sid}.json`)
  if (me?.role !== 'follower' || !me.group) return undefined
  return (
    `You are a follower of group ${me.group}; an AskUserQuestion dialog here is not mirrored to the leader's pane. ` +
    'Put the question on your own board with `mcp__qboard__ask` (one line, short options, your lean); ' +
    "the leader's pane mirrors it and the answer arrives here as a prompt. In chat write only `Q<n> on board` and stop. " +
    'Send `[<task id>] QUESTION:` to the leader (`qflow role leader`, then SendMessage) only for scope, merge order or rules, or when qboard is not loaded.'
  )
}

// `qflow role lead --force` keeps the old leader's member file => only groups/<group>.json names the leader
async function isGroupLeader($: EngineInterface, session: string, me: Member | undefined): Promise<boolean> {
  if (me?.role !== 'leader' || !me.group) return false
  const g = await readJson<{ leader_sid?: string }>($, `${await qroleDir($, 'groups')}/${me.group}.json`)
  return g?.leader_sid === session
}

async function inboxPath($: EngineInterface, session: string) {
  return `${await boardDir($)}/${session}.inbox.jsonl`
}

async function liveSessions($: EngineInterface): Promise<Map<string, { name?: string; cwd?: string }>> {
  const dir = `${(await $.env.get('HOME')) ?? ''}/.claude/sessions`
  const live = new Map<string, { name?: string; cwd?: string }>()
  if (!(await $.fs.exists(dir))) return live
  for (const f of await $.fs.list(dir)) {
    if (f.kind !== 'file' || !f.name.endsWith('.json')) continue
    const s = await readJson<{ sessionId?: string; name?: string; cwd?: string }>($, `${dir}/${f.name}`)
    if (s?.sessionId) live.set(s.sessionId, { name: s.name, cwd: s.cwd })
  }
  return live
}

async function listFollowers($: EngineInterface, group: string): Promise<Follower[]> {
  const dir = await qroleDir($)
  if (!(await $.fs.exists(dir))) return []
  const sids: string[] = []
  for (const f of await $.fs.list(dir)) {
    if (f.kind !== 'file' || !f.name.endsWith('.json')) continue
    const m = await readJson<Member>($, `${dir}/${f.name}`)
    if (m?.role === 'follower' && m.group === group) sids.push(f.name.slice(0, -'.json'.length))
  }
  if (sids.length === 0) return []
  const live = await liveSessions($)
  return sids.flatMap(sid => {
    const s = live.get(sid)
    return s ? [{ sid, name: s.name ?? sid.slice(0, 8), cwd: s.cwd ?? '/' }] : []
  })
}

export const mirrorKey = (m: Pick<Mirrored, 'sid'>, q: Pick<Question, 'id'>) => `${m.sid.slice(0, 8)}-${q.id}`

async function refreshMirror($: EngineInterface, group: string, isListDue: boolean) {
  if (isListDue || !followers) followers = await listFollowers($, group)
  const prev = await read($, mirror)
  if (followers.length === 0) {
    if (prev.length > 0) await update($, mirror, () => [])
    return
  }
  const next: Mirrored[] = []
  for (const f of followers) {
    const path = await boardPath($, f.sid)
    const st = await $.fs.stat(path).catch(() => undefined)
    if (!st) continue
    const old = prev.find(m => m.sid === f.sid)
    if (old && old.mtimeMs === st.mtimeMs) {
      next.push({ ...old, name: f.name, cwd: f.cwd })
      continue
    }
    const b = asBoard((await $.fs.read(path).catch(() => '')) as string)
    if (b) next.push({ ...f, mtimeMs: st.mtimeMs, questions: openQuestions(b), autos: autoAnswers(b, Date.now()) })
    else if (old) next.push(old)
  }
  if (JSON.stringify(next) !== JSON.stringify(prev)) await update($, mirror, () => next)
  const openKeys = new Set(next.flatMap(m => m.questions.map(q => mirrorKey(m, q))))
  await update($, relayed, r => (Object.keys(r).every(k => openKeys.has(k)) ? r : Object.fromEntries(Object.entries(r).filter(([k]) => openKeys.has(k)))))
}

export function parseInbox(text: string): (InboxLine | undefined)[] {
  return text
    .split('\n')
    .slice(0, -1)
    .map(line => {
      try {
        const l = JSON.parse(line) as InboxLine
        return typeof l?.id === 'string' || typeof l?.unlink === 'string' || typeof l?.relink?.target === 'string' || typeof l?.action === 'string' || l?.handoff === true || (typeof l?.panel === 'object' && l.panel !== null) ? l : undefined
      } catch {
        return undefined
      }
    })
}

// at most once: inboxDone moves past a line before it is sent, so a crash mid-send never resends
async function applyInbox($: EngineInterface, session: string) {
  const path = await inboxPath($, session)
  const st = await $.fs.stat(path).catch(() => undefined)
  const doneBefore = (await current($)).inboxDone ?? 0
  if (!st) {
    if (doneBefore > 0) await change($, b => ({ ...b, inboxDone: 0 }))
    return
  }
  const seen = `${st.size}:${st.mtimeMs}`
  if (seen === inboxSeen) return
  const lines = parseInbox((await $.fs.read(path)) as string)
  const done = lines.length < doneBefore ? 0 : doneBefore
  for (let i = done; i < lines.length; i++) {
    await change($, b => ({ ...b, inboxDone: i + 1 }))
    const line = lines[i]
    if (!line) {
      $.ui.log(`qboard: inbox line ${i + 1} of ${path} unreadable, skipped`)
      continue
    }
    if (line.unlink !== undefined) {
      await dropLink($, line.unlink)
      continue
    }
    if (line.relink !== undefined) {
      const { index, ...link } = line.relink
      await change($, b => restoreLink(b, link, index))
      continue
    }
    if (line.panel !== undefined) {
      let err = ''
      await change($, b => {
        const next = applyPanel(b.panel, line.panel!)
        if (typeof next === 'string') {
          err = next
          return b
        }
        return withPanel(b, next)
      })
      if (err) {
        $.ui.log(`qboard: inbox line ${i + 1} panel skipped: ${err}`)
        if (!toastedPanelErrors.has(err)) {
          toastedPanelErrors.add(err)
          $.ui.toast(`panel update refused: ${err.replace(/^qboard: /, '')}`)
        }
      }
      continue
    }
    if (line.handoff) {
      // not awaited: the run lasts the whole /wt here turn, which ends this process
      void $.command.run({ command: 'wt', args: HANDOFF_ARGS }).catch((e: unknown) => {
        $.ui.log(`qboard: inbox line ${i + 1}: /wt here failed: ${String(e)}`)
        $.ui.toast(`/wt here from the sidebar failed: ${String(e)}`)
      })
      continue
    }
    if (line.action !== undefined) {
      const button = panelAction(await current($), line.action)
      if (!button) {
        $.ui.log(`qboard: inbox line ${i + 1}: no panel button ${line.action}, skipped`)
        continue
      }
      const sent = await $.prompt.submit({ text: actionLine(button), asUser: true })
      if (sent.drop !== undefined) $.ui.log(`qboard: panel action ${line.action} dropped (${sent.drop})`)
      continue
    }
    const q = answerable(await current($), line.id!)
    if (line.later !== undefined) {
      const at = new Date().toISOString()
      if (q?.status === 'open') await change($, b => (line.later ? park(b, q.id, at) : unpark(b, q.id, at)))
      continue
    }
    if (line.undo) {
      if (q && isAutoUndoable(q, Date.now())) await sendUndo($, q, true)
      continue
    }
    if (line.dismiss) {
      if (q) await dismissUnlessUndoing($, q.id)
      continue
    }
    const isPress = line.decline || line.option !== undefined || line.text !== undefined
    if (!q || (q.status !== 'open' && !(isPress && isAutoUndoable(q, Date.now())))) continue
    // a follower on an older mod has no discuss branch => the line also carries explain: true as its fallback
    if (line.discuss) await sendFollowUp($, q, { isDiscuss: true }, true)
    else if (line.explain || line.ask !== undefined) await sendFollowUp($, q, { text: line.ask?.trim() || undefined }, true)
    else if (line.decline) await send($, q, { id: q.id, declined: true }, true)
    else if (line.option !== undefined && q.options && line.option >= 1 && line.option <= q.options.length) await send($, q, { id: q.id, option: line.option }, true)
    else if (line.text?.trim()) await send($, q, { id: q.id, text: line.text.trim() }, true)
  }
  inboxSeen = seen
}

// $.fs has no append => read + rewrite; an overlapping relay or `qflow qboard send` append to one inbox would drop a line
const relayChain = new Map<string, Promise<unknown>>()

async function relay($: EngineInterface, m: Mirrored, line: Omit<InboxLine, 'at'>) {
  const path = await inboxPath($, m.sid)
  const append = async () => {
    const old = (await $.fs.exists(path)) ? ((await $.fs.read(path)) as string) : ''
    await $.fs.write(path, `${old}${JSON.stringify({ ...line, at: new Date().toISOString() })}\n`)
  }
  const done = (relayChain.get(path) ?? Promise.resolve()).then(append, append)
  relayChain.set(path, done)
  await done
}

// a mod cannot block a turn end (classic.Stop never reaches a user-tier mod) => re-prompt right after it
export async function remindIfAsked($: EngineInterface, reason: string, answer: string) {
  try {
    if (!isInteractive || reason !== 'answer' || isReminderTurn || isBoardTouched || !asksInChat(answer)) return
    if ((await pruneDiscussing($)) > 0) return
    if (Object.keys(await read($, queued)).length > 0) return
    const me = await readJson<Member>($, `${await qroleDir($)}/${await $.session.id()}.json`)
    const sent = await $.prompt.submit({ text: reminderText(me?.role === 'follower') })
    if (sent.drop !== undefined) $.ui.log(`qboard: question reminder dropped (${sent.drop})`)
  } catch (err) {
    $.ui.log(`qboard: question reminder failed: ${String(err)}`)
  }
}

async function poll($: EngineInterface) {
  if (isPolling) return
  isPolling = true
  try {
    const session = await $.session.id()
    const me = await readJson<Member>($, `${await qroleDir($)}/${session}.json`)
    if (me?.role === 'follower' || isHerdrRender) await applyInbox($, session)
    void fireDue($)
    if (await isGroupLeader($, session, me)) await refreshMirror($, me!.group!, polls++ % LIST_EVERY === 0)
    else {
      followers = undefined
      if ((await read($, mirror)).length > 0) await update($, mirror, () => [])
    }
  } catch (err) {
    $.ui.log(`qboard: poll failed: ${String(err)}`)
  } finally {
    isPolling = false
  }
}

export async function resetLocks($: EngineInterface) {
  await update($, picked, () => ({}))
  await update($, sending, () => ({}))
}

export function startTimers($: EngineInterface) {
  tickTimer?.cancel()
  tickTimer = $.clock.every(60_000, () => void update($, tick, n => n + 1))
  pollTimer?.cancel()
  pollTimer = $.clock.every(POLL_MS, () => void poll($))
}

export async function markPaneHidden($: EngineInterface) {
  await update($, paneHidden, () => true)
}

export async function bandCounts($: EngineInterface) {
  const b = await read($, board)
  const now = Date.now()
  const shown = await read($, laterShown)
  const open = activeQuestions(b)
  let later = openQuestions(b).length - open.length
  let mirrored = 0
  for (const m of await read($, mirror)) {
    const parked = m.questions.filter(q => isParked(q, shown[mirrorKey(m, q)], now)).length
    later += parked
    mirrored += m.questions.length - parked
  }
  const strip = stripLinks(b.links ?? [], now, false)
  return { open, later, mirrored, links: strip.shown, more: strip.more }
}

// a relayed park lands on the follower's board 2-4 s later => the leader shows the press at once until then
const LATER_SHOWN_MS = 10_000

export const isParked = (q: Question, shown: Later | undefined, now: number) => (shown && now - shown.at < LATER_SHOWN_MS ? shown.later : Boolean(q.later))

export function setDraft($: EngineInterface, id: string, value: string) {
  return update($, drafts, d => ({ ...d, [id]: value }))
}

export function toggleDone($: EngineInterface) {
  return update($, showDone, v => !v)
}

export function setFold($: EngineInterface, sid: string, fold: Fold | undefined) {
  return change($, b => {
    const { [sid]: _, ...rest } = b.folds ?? {}
    return { ...b, folds: fold ? { ...rest, [sid]: fold } : rest }
  })
}

export function toggleThread($: EngineInterface, key: string) {
  return update($, threadsOpen, t => {
    const { [key]: was, ...rest } = t
    return was ? rest : { ...rest, [key]: true as const }
  })
}

export const THREAD_SHOWN = 2

export function toggleCard($: EngineInterface, key: string) {
  return update($, cardsOpen, t => {
    const { [key]: was, ...rest } = t
    return was ? rest : { ...rest, [key]: true as const }
  })
}

export function toggleLinks($: EngineInterface) {
  return update($, linksOpen, v => !v)
}

export function toggleMode($: EngineInterface) {
  return update($, sendMode, m => (m === 'send' ? 'fill' : 'send'))
}

export function setInteractive(value: boolean) {
  isInteractive = value
}

export function startDiscuss(id: string) {
  discussing.add(id)
}

export function endDiscuss(id: string) {
  discussing.delete(id)
}

// run at each turn start too => a card settled since is dropped before an explain can reopen it under the same id
export async function pruneDiscussing($: EngineInterface): Promise<number> {
  if (discussing.size === 0) return 0
  const open = new Set(openQuestions(await current($)).map(q => q.id))
  for (const id of discussing) if (!open.has(id)) discussing.delete(id)
  return discussing.size
}

export function markBoardTouched() {
  isBoardTouched = true
}

export function startTurn(text: string) {
  isReminderTurn = text.includes(REMINDER_MARK)
  isBoardTouched = false
}

export async function holdForSwitch($: EngineInterface, isClear: boolean) {
  discussing.clear()
  clearedBoard = isClear ? await read($, board) : undefined
  clearedQueue = isClear ? await read($, queued) : undefined
  if (!isClear) await reopenQueuedPresses($)
  isFirstSession = false
}

export async function paneState($: EngineInterface) {
  const b = await read($, board)
  const mode = await read($, sendMode)
  const isDoneShown = await read($, showDone)
  const draftOf = await read($, drafts)
  const sendingOf = await read($, sending)
  const pickedOf = await read($, picked)
  await read($, tick)
  const open = openQuestions(b)
  const done = b.items.filter(q => q.status !== 'open').slice(-DONE_SHOWN).reverse()
  const relayedOf = await read($, relayed)
  const queuedOf = await read($, queued)
  const now = Date.now()
  const shown = await read($, laterShown)
  const gone = await read($, dismissing)
  const mirrored = (await read($, mirror))
    .map(m => {
      const parked = m.questions.filter(q => isParked(q, shown[mirrorKey(m, q)], now))
      return { ...m, questions: m.questions.filter(q => !parked.includes(q)), parked, autos: (m.autos ?? []).filter(q => isAutoUndoable(q, now) && !gone[mirrorKey(m, q)]) }
    })
    .filter(m => m.questions.length > 0 || m.parked.length > 0 || m.autos.length > 0)
  const autos = autoAnswers(b, now)
  const parked = open.filter(q => q.later)
  const active = open.filter(q => !q.later)
  const files = await existingFiles($, active.flatMap(cardTexts))
  const mirroredFiles = await Promise.all(mirrored.map(m => existingFiles($, m.questions.flatMap(cardTexts), m.cwd)))
  const foldOf = b.folds ?? {}
  const threadOpenOf = await read($, threadsOpen)
  const cardOpenOf = await read($, cardsOpen)
  const isLinksOpen = await read($, linksOpen)
  const strip = stripLinks(b.links ?? [], now, isLinksOpen)
  const home = (await $.env.get('HOME')) ?? ''
  const links = await withUpdatedAt($, strip.shown)
  return { home, links, fresh: new Set(strip.shown.filter(l => isFresh(l, now)).map(l => l.target)), more: strip.more, isLinksOpen, cardOpenOf, b, mode, isDoneShown, draftOf, sendingOf, pickedOf, relayedOf, queuedOf, mirrored, open: active, parked, autos, done, files, mirroredFiles, foldOf, threadOpenOf }
}

export function ownSource($: EngineInterface, q: Question, files: Map<string, string>): CardSource {
  return {
    key: q.id,
    label: q.id,
    files,
    pick: n => void whilePicked($, q.id, n, () => send($, q, { id: q.id, option: n })),
    answer: text => void whileSending($, q.id, text, () => send($, q, { id: q.id, text })),
    ask: text => void (text ? whileSending($, q.id, text, () => sendFollowUp($, q, { text })) : whileClaimed(`${q.id}?`, () => sendFollowUp($, q, {}))),
    discuss: () => void whileClaimed(`${q.id}?`, () => sendFollowUp($, q, { isDiscuss: true })),
    decline: () => void whileClaimed(q.id, () => whileSending($, q.id, `${q.id} skip`, () => send($, q, { id: q.id, declined: true }))),
    undo: () =>
      void whileClaimed(`${q.id}!`, async () => {
        const cur = (await current($)).items.find(x => x.id === q.id)
        if (cur && isAutoUndoable(cur, Date.now())) await sendUndo($, cur)
      }),
    dismiss: () => void dismissUnlessUndoing($, q.id),
    later: isLater => void change($, b => (isLater ? park : unpark)(b, q.id, new Date().toISOString())),
  }
}

export function followerSource($: EngineInterface, m: Mirrored, q: Question, files: Map<string, string>): CardSource {
  const key = mirrorKey(m, q)
  const sent = (text: string) => update($, relayed, r => ({ ...r, [key]: { text, at: Date.now() } }))
  return {
    key,
    label: `${m.name} ${q.id}`,
    files,
    sentTo: m.name,
    pick: n =>
      void whilePicked($, key, n, async () => {
        await relay($, m, { id: q.id, option: n })
        await sent(`${q.id}.${n} ${q.options?.[n - 1] ?? ''}`)
      }),
    answer: text =>
      void whileSending($, key, text, async () => {
        await relay($, m, { id: q.id, text })
        await sent(text)
      }),
    ask: text => void whileClaimed(`${key}?`, () => relay($, m, text ? { id: q.id, ask: text } : { id: q.id, explain: true })),
    discuss: () => void whileClaimed(`${key}?`, () => relay($, m, { id: q.id, discuss: true, explain: true })),
    decline: () =>
      void whileClaimed(key, () =>
        whileSending($, key, `${q.id} skip`, async () => {
          await relay($, m, { id: q.id, decline: true })
          await sent(`${q.id} skip`)
        }),
      ),
    undo: () => void whileClaimed(`${key}!`, () => relay($, m, { id: q.id, undo: true })),
    dismiss: () =>
      void (async () => {
        await update($, dismissing, d => ({ ...d, [key]: true }))
        await relay($, m, { id: q.id, dismiss: true })
      })(),
    later: isLater =>
      void (async () => {
        const at = Date.now()
        await update($, laterShown, s => ({ ...s, [key]: { later: isLater, at } }))
        $.clock.after(LATER_SHOWN_MS, () => void update($, laterShown, s => (s[key]?.at === at ? (({ [key]: _, ...rest }) => rest)(s) : s)))
        await relay($, m, { id: q.id, later: isLater })
      })(),
  }
}

export const QBOARD_TOOL = /^mcp__qboard__/
const QUIET_MAX = 72

export function quietLine(tool: string, input: unknown, output: unknown): string {
  const name = tool.replace(QBOARD_TOOL, '')
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const askedId = name === 'ask' ? /\bQ\d+\b/.exec(typeof output === 'string' ? output : JSON.stringify(output ?? ''))?.[0] : undefined
  const section = i.section && typeof i.section === 'object' ? (i.section as { id?: unknown }).id : undefined
  const subject = [askedId ?? i.id, [i.label, i.title, i.text, i.target, section].find(x => typeof x === 'string' && x.trim())]
    .filter(x => typeof x === 'string' && x.trim())
    .map(x => String(x).replace(/\s+/g, ' ').trim())
    .join(' ')
  const chars = Array.from(`qboard ${name}${subject ? ` ${subject}` : ''}`)
  return chars.length > QUIET_MAX ? `${chars.slice(0, QUIET_MAX - 1).join('')}…` : chars.join('')
}
