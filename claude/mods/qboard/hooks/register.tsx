import type { Register } from 'claude-code'

import type { Board, PanelOp, Question } from '../types'
import { AMBER, applyPanel, isPanelShown, openQuestions, recordState, withHistory, withPanel, AUTO_DEFAULT_MIN, BLUE, EXPLAIN_ENTRY, UNDO, isAutoUndoable, stopAuto, undoAuto, undoneLine, unpark, PANE, REWROTE, addLink, addPastedLinks, addQuestion, addThread, age, answerable, applyAnswers, bandCounts, chipLabels, isFresh, change, contextLines, current, dropLink, dropQueued, doneFollowUpLine, editLink, editOrKeep, editQuestion, endDiscuss, ensurePane, filledAnswer, filledAnswers, flushQueued, followMovedLinks, followUpLine, followerAskDeny, holdForSwitch, linkIcon, linkKey, linkLabel, loadAfterSwitch, markBoardTouched, markTurnSeen, markPaneHidden, mentionLine, openFile, parseAnswers, parseFollowUp, pastedLinks, pinTarget, pinnedTarget, pruneBoards, pruneDiscussing, QBOARD_TOOL, quietLine, remindIfAsked, reopen, readRenderMode, resetLocks, setInteractive, showPane, startDiscuss, startTimers, startTurn, withQueuedPressesOpen, withUpdatedAt } from './core'
import type { AskInput, EditInput, Resolved } from './core'
import { desktopPane } from './pane-desktop'
import { terminalPane } from './pane-terminal'

const ASK = 'mcp__qboard__ask'
const CLOSE = 'mcp__qboard__close'
const ANSWER = 'mcp__qboard__answer'
const EXPLAIN = 'mcp__qboard__explain'
const EDIT = 'mcp__qboard__edit'
const LINK = 'mcp__qboard__link'
const LINKS = 'mcp__qboard__links'
const LINK_EDIT = 'mcp__qboard__link_edit'
const UNLINK = 'mcp__qboard__unlink'
const PANEL = 'mcp__qboard__panel'

const PANEL_DESCRIPTION = [
  'Set the small live panel at the top of this session\'s pane: the skill, the step it is on, a few key facts.',
  'Fields left out stay: title, status, one section upserted by id, remove a section by id, or clear the whole panel.',
  'Section types: steps {items: [{label, status}]}, kv {rows: [[key, value, tone?]]}, text {text}, badge {items: [{text, tone?}]}, progress {label, value?, max?}, actions {buttons: [{action, label, context?, tip?}], pill?: {text, tone?, tip?}}. Optional on any: tone (ok, warn, error, info, accent, muted), icon name, style {mono, weight, dim, italic}.',
  'status words: pending, in_progress, complete, error. Update it once per phase, not per small step.',
  'Each button action is unique on the panel; a press comes back as a prompt "panel action: <action> (<label>) <context>".',
  'view names a Herdr view that draws data instead of sections (sections stay the fallback); a new view name drops the old data, view null drops both.',
  'data keys merge, null deletes a key; data.buttons [{action, label, context?}] are buttons like an actions section; at most 16 KB.',
].join(' ')

const FILE_HINT ='Name a file by absolute path or a path relative to the session cwd: an existing file shows as a button on the card that opens it.'

const ASK_DESCRIPTION = [
  'Put a question for the user on the session board and get its stable id (Q<n>).',
  'Ask every question for the user through this tool, a single one too.',
  'The user reads it on the board, cold: one plain line of question, short option labels, and in notes one line per option that says what it does or costs, unless the options are a plain yes/no.',
  'Name a ticket, PR or code name only together with what it is, e.g. "stuck upload (ABC-107)".',
  'Add context when the question names a design term, a ticket or PR, or a choice whose reason is not in the question: one or two lines, what the problem is and what changes with the answer. Skip it for plain yes/no gates (push, spawn, merge).',
  'In chat do not repeat the question or its options: write only "Q<n> on board" and your lean with its reason.',
  'The user answers "Q7 2" or "Q7.2"; a bare number answers the oldest open question.',
  'When the user answers, the prompt carries a "qboard: ..." line naming the question and the chosen option: trust it.',
  'Free text "Q7 <words>" typed in chat leaves the card open and comes with a "qboard: the user wrote about Q7" line: judge whether it answers (mcp__qboard__answer), asks (mcp__qboard__explain) or changes the question (mcp__qboard__edit).',
  'No such line but the user clearly answered (a typo like "q 2 .1", or plain words): call mcp__qboard__answer.',
  'The user asks for more with "Q7 explain" or "Q7 ? <question>": reply with mcp__qboard__explain, or fix the question with mcp__qboard__edit.',
  'The user sends "Q7 discuss" when they are not sure and want to talk it over: the card stays open; talk it through in chat (weigh the options, give your lean, ask back), then record the answer with mcp__qboard__answer or rewrite with mcp__qboard__edit once they settle.',
  `Set reversible: true only when running the lean unasked is cheap to undo: spawn a follower, close or clean up a finished one, relink, fold unpushed commits, install. Never for push, merge to master, posts to Slack or GitHub, or deleting work that is not yours. A reversible question with a lean gets it applied after default_after minutes (default ${AUTO_DEFAULT_MIN}) with no answer: you then get "Q7 2 (<label>) (auto: no answer in N min)" as a prompt; act on it like a press.`,
  'The user may undo an auto pick with "Q7 undo": the card is open again; revert what you did for the pick, then wait for their answer.',
  'The user may decline with "Q7 skip" or "Q7 0" (the card\'s skip button sends "Q7 skip (declined: no option fits)"): no option fits or they will not answer. The card is marked declined; re-ask with other options, ask what they want, or go on with your lean or your own pick and say so in chat.',
  'Keep the board true without being told: an open question answered another way (the user said it in chat or another pane, a follower reported the decision, the work is done) => mcp__qboard__answer or mcp__qboard__close in that same turn; a fact in it changed (sha, file, an option no longer valid) => mcp__qboard__edit. Name tasks in a card, not commit ids: a rebase changes them.',
  FILE_HINT,
].join(' ')

const EXPLAIN_DESCRIPTION = [
  'Add your reply to a board question\'s thread, shown under the question in the pane.',
  'Use it when the user writes "Q7 explain" or "Q7 ? <question>" (the pane\'s explain and ask buttons send these).',
  'Reply there in a few plain lines, not in chat; in chat write only "Q7 explained on board". On an answered, declined or closed question it reopens the card: the old answer stays in the thread and the user answers again.',
  FILE_HINT,
].join(' ')

const EDIT_DESCRIPTION = [
  'Rewrite a board question in place, same id: clearer text, context, other options, notes or lean.',
  'Use it when the question was unclear, a follow-up showed a better option, or the facts changed.',
  'Fields left out stay; context "" clears it; new options reset notes and lean unless given too. On an answered, declined or closed question it reopens the card with the new text, the old answer kept in the thread; to only change a recorded answer, use the answer tool.',
  FILE_HINT,
].join(' ')

const ANSWER_DESCRIPTION =
  'Mark a board question answered when the user answered it but no "qboard: ..." line came with the prompt (a typo, or the answer in plain words). Give option for a chosen option, else text. Unsure which question or option they meant => ask, do not guess.'

const LINK_DESCRIPTION = [
  'Pin a file or URL the user will likely open next: a page or report you built, a PR or issue you opened, a findings file, a screenshot. Common targets: PR, ticket, Slack thread, plan or report page; pin each in the turn it exists.',
  'It shows on the qboard pane, as a button above the prompt and in tmux prefix u, one click to open.',
  'Not for files you only read or edited along the way. Pinning the same target again moves it to the top with the new label.',
  'Still name the path or URL in chat as usual.',
  'One pin per thing: a page with a .md source next to its .html (plan.md + plan.html) => pin only the .html.',
  'mcp__qboard__links lists the pins, mcp__qboard__link_edit changes one in place, mcp__qboard__unlink removes one.',
  'Keep the pins true without being told: a pin whose target is done, merged, deleted or replaced => mcp__qboard__unlink or mcp__qboard__link_edit in that same turn; a test or demo pin => unlink it when the check ends.',
].join(' ')

const TARGET_PROP = { type: 'string', description: 'An http(s) URL, or a file path: absolute, ~/..., or relative to the session cwd. The file must exist.' }
const LABEL_PROP = { type: 'string', description: '2-4 words that say what it is, e.g. "qlinks plan", "PR #12", "bench findings". Never a bare file name.' }
const PINNED_PROP = { type: 'string', description: 'The pinned target, as mcp__qboard__links shows it or as it was pinned.' }

const CLOSE_DESCRIPTION =
  'Take a question off the board without an answer, e.g. it no longer matters or the user answered it in other words. Answered or declined questions need no close.'

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.tool.register({
      name: 'ask',
      description: ASK_DESCRIPTION,
      isDeferred: false,
      inputSchema: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'The question, one line.' },
          context: { type: 'string', description: 'One or two plain lines under the question: what the problem is and what changes with the answer.' },
          options: { type: 'array', items: { type: 'string' }, description: 'Short option labels, in order. Leave out for a free-text question.' },
          notes: { type: 'array', items: { type: 'string' }, description: 'One short line per option, same order as options: what it does or costs; "" for an option that needs none.' },
          lean: { type: 'integer', minimum: 1, description: '1-based index of the option you recommend.' },
          reversible: { type: 'boolean', description: 'True only for a cheap-to-undo choice (see the tool description): the lean then runs on its own after default_after minutes with no answer. Needs lean.' },
          default_after: { type: 'integer', minimum: 1, description: `Minutes before the lean runs on a reversible question. Default ${AUTO_DEFAULT_MIN}.` },
        },
        required: ['text'],
      },
    })
    await $.tool.register({
      name: 'link',
      description: LINK_DESCRIPTION,
      isDeferred: false,
      inputSchema: {
        type: 'object',
        properties: {
          target: TARGET_PROP,
          label: LABEL_PROP,
        },
        required: ['target', 'label'],
      },
    })
    await $.tool.register({
      name: 'links',
      description: 'List the links pinned on this session\'s board, newest first: label, target, age.',
      isDeferred: true,
      inputSchema: { type: 'object', properties: {} },
    })
    await $.tool.register({
      name: 'link_edit',
      description: 'Change a pinned link in place: a new target (the file moved, a new PR) or a new label. The pin keeps its place.',
      isDeferred: true,
      inputSchema: {
        type: 'object',
        properties: { target: PINNED_PROP, to: TARGET_PROP, label: LABEL_PROP },
        required: ['target'],
      },
    })
    await $.tool.register({
      name: 'unlink',
      description: 'Remove a pinned link from this session\'s board.',
      isDeferred: true,
      inputSchema: { type: 'object', properties: { target: PINNED_PROP }, required: ['target'] },
    })
    await $.tool.register({
      name: 'close',
      description: CLOSE_DESCRIPTION,
      isDeferred: false,
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', pattern: '^Q\\d+$' },
          reason: { type: 'string' },
        },
        required: ['id'],
      },
    })
    await $.tool.register({
      name: 'answer',
      description: ANSWER_DESCRIPTION,
      isDeferred: false,
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', pattern: '^Q\\d+$' },
          option: { type: 'integer', minimum: 1, description: '1-based option the user chose.' },
          text: { type: 'string', description: 'The answer in the user\'s words, when it is not an option.' },
        },
        required: ['id'],
      },
    })
    await $.tool.register({
      name: 'explain',
      description: EXPLAIN_DESCRIPTION,
      isDeferred: false,
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', pattern: '^Q\\d+$' },
          text: { type: 'string', description: 'Your reply, a few plain lines.' },
        },
        required: ['id', 'text'],
      },
    })
    await $.tool.register({
      name: 'edit',
      description: EDIT_DESCRIPTION,
      isDeferred: false,
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', pattern: '^Q\\d+$' },
          text: { type: 'string', description: 'The new question, one line.' },
          context: { type: 'string', description: 'New context lines under the question; "" clears it.' },
          options: { type: 'array', items: { type: 'string' }, description: 'The new option labels, in order.' },
          notes: { type: 'array', items: { type: 'string' }, description: 'One short line per option, same order as options.' },
          lean: { type: 'integer', minimum: 1, description: '1-based index of the option you recommend.' },
        },
        required: ['id'],
      },
    })
    await $.tool.register({
      name: 'panel',
      description: PANEL_DESCRIPTION,
      isDeferred: false,
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Short title, e.g. "task-flow  ABC-1234".' },
          status: { type: 'string', enum: ['pending', 'in_progress', 'complete', 'error'] },
          section: { type: 'object', description: 'One section {id, type, ...}; replaces the section with the same id.', properties: { id: { type: 'string' }, type: { type: 'string' } }, required: ['id', 'type'] },
          remove: { type: 'string', description: 'Id of a section to remove.' },
          clear: { type: 'boolean', description: 'True drops the whole panel.' },
          view: { type: ['string', 'null'], description: 'View name (a-z, 0-9, -); null drops the view and its data.' },
          data: { type: 'object', description: 'View data; keys merge, null deletes a key.' },
        },
      },
    })
    await $.command.register({ name: 'qboard', description: 'Show or hide the qboard pane: open questions and answers', immediate: true })
    await readRenderMode($)
    const b = await current($)
    await pruneBoards($, b.session).catch(err => $.ui.log(`qboard: prune failed: ${String(err)}`))
    await resetLocks($)
    await ensurePane($)
    startTimers($)
    setInteractive(e.isInteractive)
    return next(e)
  })

  on('tool.run', { tool: ASK }, async ($, e) => {
    const input = e as unknown as Partial<AskInput>
    if (!input.text?.trim()) return { deny: 'qboard: text is required.' }
    if (input.lean !== undefined && (!input.options || input.lean < 1 || input.lean > input.options.length)) {
      return { deny: 'qboard: lean must point at one of the options.' }
    }
    if (input.notes && input.notes.length > (input.options?.length ?? 0)) {
      return { deny: 'qboard: notes must not outnumber the options.' }
    }
    if (input.reversible && input.lean === undefined) return { deny: 'qboard: reversible needs a lean to apply.' }
    if (input.default_after !== undefined && (!input.reversible || !Number.isInteger(input.default_after) || input.default_after < 1)) {
      return { deny: 'qboard: default_after must be whole minutes >= 1, on a reversible question.' }
    }
    const at = new Date().toISOString()
    let q!: Question
    await change($, b => {
      const [next, added] = addQuestion(b, { ...input, text: input.text!.trim() }, at)
      q = added
      return withHistory(next, 'asking', at)
    })
    markBoardTouched()
    const opts = q.options?.map((o, i) => `${q.id}.${i + 1} ${o}`).join(', ')
    const auto = q.autoAt ? ` Option ${q.lean} runs on its own at ${q.autoAt} if the user does not answer.` : ''
    return { result: `${q.id} is on the board.${opts ? ` Options: ${opts}.` : ''}${auto} In chat write only "${q.id} on board" and your lean.` }
  })

  on('tool.run', { tool: LINK }, async ($, e) => {
    const { target, label } = e as unknown as { target?: string; label?: string }
    const raw = target?.trim()
    const name = label ? linkLabel(label) : ''
    if (!raw) return { deny: 'qboard: target is required.' }
    if (!name) return { deny: 'qboard: label is required.' }
    const abs = await pinTarget($, raw)
    if (abs.target === undefined) return abs
    await change($, b => addLink(b, { target: abs.target, label: name, at: new Date().toISOString() }))
    return { result: `pinned "${name}".` }
  })

  on('tool.run', { tool: LINKS }, async $ => {
    const links = await withUpdatedAt($, (await current($)).links ?? [])
    if (links.length === 0) return { result: 'no links pinned.' }
    return { result: links.map(l => `${l.label} | ${l.target} | ${age(l.at)}`).join('\n') }
  })

  on('tool.run', { tool: LINK_EDIT }, async ($, e) => {
    const { target, to, label } = e as unknown as { target?: string; to?: string; label?: string }
    const pinned = await pinnedTarget($, target)
    if (pinned.target === undefined) return pinned
    const name = label === undefined ? undefined : linkLabel(label)
    if (name === '') return { deny: 'qboard: label must not be empty.' }
    const moved = to?.trim() ? await pinTarget($, to.trim()) : undefined
    if (moved && moved.target === undefined) return moved
    if (!moved && name === undefined) return { deny: 'qboard: give a new target (to) or a new label.' }
    const newTarget = moved?.target ?? pinned.target
    if (newTarget !== pinned.target && (await current($)).links?.some(l => l.target === newTarget)) return { deny: `qboard: ${newTarget} is pinned already.` }
    await change($, b => editLink(b, pinned.target, { target: newTarget, ...(name !== undefined ? { label: name } : {}) }))
    return { result: `link updated: ${newTarget}.` }
  })

  on('tool.run', { tool: UNLINK }, async ($, e) => {
    const pinned = await pinnedTarget($, (e as unknown as { target?: string }).target)
    if (pinned.target === undefined) return pinned
    await dropLink($, pinned.target)
    return { result: `unpinned ${pinned.target}.` }
  })

  on('tool.run', { tool: PANEL }, async ($, e) => {
    const { title, status, section, remove, clear, view, data } = e as unknown as PanelOp
    const op: PanelOp = { title, status, section, remove, view, data, ...(clear ? { clear: true as const } : {}) }
    let err = ''
    await change($, b => {
      const next = applyPanel(b.panel, op)
      if (typeof next === 'string') {
        err = next
        return b
      }
      return withPanel(b, next)
    })
    if (err) return { deny: err }
    const p = (await current($)).panel
    if (!isPanelShown(p)) return { result: 'panel cleared.' }
    const viewNote = p.view ? ` view ${p.view}${p.data ? ` (data: ${Object.keys(p.data).join(', ')})` : ''};` : ''
    return { result: `panel:${viewNote} ${p.sections.map(x => x.id).join(', ') || 'no sections'}.` }
  })

  on('tool.call', { tool: 'AskUserQuestion' }, async ($, e, next) => {
    const deny = await followerAskDeny($)
    return deny ? { deny } : next(e)
  }).catch(($, e, next) => next(e))

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const cwd = await $.session.cwd()
    const r = await next(e)
    const diff = (r.result as { bashEditDiff?: { files: { filePath: string; created?: true }[] } } | undefined)?.bashEditDiff
    await followMovedLinks($, cwd, e.command ?? '', diff?.files ?? []).catch(err => $.ui.log(`qboard: links not followed: ${String(err)}`))
    return r
  })

  on('tool.run', { tool: CLOSE }, async ($, e) => {
    const { id, reason } = e as unknown as { id: string; reason?: string }
    const b = await current($)
    const q = b.items.find(x => x.id === id)
    if (!q) return { deny: `qboard: ${id} is not on the board.` }
    if (q.status !== 'open') return { result: `${id} is already ${q.status}.` }
    const closed = { reason, at: new Date().toISOString() }
    await change($, cur => {
      const c = stopAuto(cur, id)
      return { ...c, items: c.items.map(x => (x.id === id ? (({ later: _l, ...rest }) => ({ ...rest, status: 'closed' as const, closed }))(x) : x)) }
    })
    return { result: `${id} closed.` }
  })

  on('tool.run', { tool: ANSWER }, async ($, e) => {
    const { id, option, text } = e as unknown as { id: string; option?: number; text?: string }
    const b = await current($)
    const q = answerable(b, id)
    if (!q) return { deny: `qboard: ${id} is not an open or answered question on the board.` }
    if (option !== undefined && !(q.options && option >= 1 && option <= q.options.length)) return { deny: `qboard: ${id} has no option ${option}.` }
    if (option === undefined && !text?.trim()) return { deny: 'qboard: give option or text.' }
    const a: Resolved = option !== undefined ? { id, option } : { id, text: text!.trim() }
    await change($, cur => applyAnswers(cur, [a], new Date().toISOString()))
    return { result: option !== undefined ? `${id} answered: option ${option} "${q.options![option - 1]}".` : `${id} answered.` }
  })

  on('tool.run', { tool: EXPLAIN }, async ($, e) => {
    const { id, text } = e as unknown as { id: string; text?: string }
    if (!(await current($)).items.some(x => x.id === id)) return { deny: `qboard: ${id} is not on the board.` }
    if (!text?.trim()) return { deny: 'qboard: text is required.' }
    const at = new Date().toISOString()
    let wasOpen = true
    await change($, cur => {
      wasOpen = cur.items.find(x => x.id === id)?.status === 'open'
      return addThread(reopen(cur, id, at), id, { who: 'claude', text: text.trim(), at })
    })
    if (!wasOpen) await dropQueued($, id)
    return { result: `${id} ${wasOpen ? 'thread updated' : 'reopened and thread updated'}. In chat write only "${id} explained on board".` }
  })

  on('tool.run', { tool: EDIT }, async ($, e) => {
    const input = e as unknown as EditInput
    const q = (await current($)).items.find(x => x.id === input.id)
    if (!q) return { deny: `qboard: ${input.id} is not on the board.` }
    const edited = editQuestion(q, input)
    if (typeof edited === 'string') return { deny: edited }
    markBoardTouched()
    endDiscuss(q.id)
    const at = new Date().toISOString()
    let wasOpen: boolean | undefined
    await change($, cur => {
      const was = cur.items.find(x => x.id === q.id)
      if (!was || typeof editQuestion(was, input) === 'string') return cur
      wasOpen = was.status === 'open'
      const back = unpark(reopen(cur, q.id, at), q.id, at)
      const reopened = input.options || input.lean !== undefined ? stopAuto(back, q.id) : back
      const next = { ...reopened, items: reopened.items.map(x => (x.id === q.id ? editOrKeep(x, input) : x)) }
      return was.thread?.at(-1)?.who === 'user' ? addThread(next, q.id, { who: 'claude', text: REWROTE, at }) : next
    })
    if (wasOpen === undefined) return { deny: `qboard: ${q.id} changed during the edit; try again.` }
    if (!wasOpen) await dropQueued($, q.id)
    return { result: wasOpen ? `${q.id} updated.` : `${q.id} reopened and updated.` }
  })

  on('session.end', async ($, e, next) => {
    if (e.reason !== 'clear' && e.reason !== 'resume') return next(e)
    await holdForSwitch($, e.reason === 'clear')
    const r = await next(e)
    loadAfterSwitch($, e.sessionId)
    return r
  })

  on('command.run', { command: 'qboard' }, async $ => {
    if ((await $.ui.panes()).find(p => p.id === PANE)?.isShown) {
      await $.ui.close({ id: PANE })
      return { text: 'qboard pane closed.' }
    }
    await showPane($)
    return { text: 'qboard pane opened.' }
  })

  on('ui.close', async ($, e, next) => {
    if (e.id === PANE && e.origin.kind !== 'unload') await markPaneHidden($)
    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      startTurn(e.text)
      await markTurnSeen($, e.text)
      await pruneDiscussing($)
      await recordState($, 'working').catch(err => $.ui.log(`qboard: history write failed: ${String(err)}`))
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId === undefined) {
      await recordState($, openQuestions(await current($)).length ? 'asking' : 'idle').catch(err => $.ui.log(`qboard: history write failed: ${String(err)}`))
      void flushQueued($)
      void remindIfAsked($, e.reason, e.answer)
    }
    return r
  })

  on('prompt.submit', async ($, e, next) => {
    if (e.isMeta) return next(e)
    const pasted = e.text.includes('<cross-session-message') ? [] : pastedLinks(e.text)
    if (pasted.length > 0) await change($, cur => addPastedLinks(cur, pasted, new Date().toISOString()))
    if (e.command) return next(e)
    let b = await current($)
    if (!b.items.some(q => q.status !== 'closed')) return next(e)
    const at = new Date().toISOString()
    const lines: string[] = []
    const filled = filledAnswers.get(e.text.trim())
    filledAnswers.delete(e.text.trim())
    const undo = filled ? undefined : UNDO.exec(e.text.trim())
    const undone = undo ? b.items.find(x => x.id === `Q${undo[1]}` && isAutoUndoable(x, Date.now())) : undefined
    if (undone) {
      b = await change($, cur => undoAuto(cur, undone.id, at))
      lines.push(undoneLine(undone))
    }
    const body = undone ? e.text.trim().split('\n').slice(1).join('\n') : e.text
    const f = filled ? undefined : parseFollowUp(body)
    if (f) {
      const q = b.items.find(x => x.id === f.id)
      if (!q) lines.push(`qboard: ${f.id} is not on the board.`)
      else if (q.status !== 'open') lines.push(doneFollowUpLine(q))
      else {
        if (f.isDiscuss) {
          startDiscuss(f.id)
          await change($, cur => stopAuto(cur, f.id))
        }
        else await change($, cur => addThread(cur, f.id, { who: 'user', text: f.text ?? EXPLAIN_ENTRY, at }))
        lines.push(followUpLine(q, f))
      }
    }
    const isBare = /^\d+$/.test((f ? f.rest : body).trim())
    const { view, held } = filled || isBare ? { view: b, held: new Set<string>() } : await withQueuedPressesOpen($, b)
    const { answers, skipped, mention: m } = filled ? filledAnswer(b, filled) : parseAnswers(f ? f.rest : body, view)
    for (const a of answers) if (held.has(a.id)) await dropQueued($, a.id)
    if (answers.length > 0) await change($, cur => applyAnswers(cur, answers, at))
    lines.push(...contextLines(view, answers, skipped))
    if (m) {
      await change($, cur => addThread(cur, m.id, { who: 'user', text: m.text, at }))
      lines.push(mentionLine(b.items.find(q => q.id === m.id)!, m.text))
    }
    if (lines.length === 0) return next(e)
    return next({ ...e, context: [...(e.context ?? []), ...lines] })
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const { open, later, mirrored, links, more } = await bandCounts($)
    if (open.length === 0 && later === 0 && mirrored === 0 && links.length === 0) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    const isTerminal = e.surface === 'terminal'
    const hasQuestions = open.length > 0 || later > 0 || mirrored > 0
    const labels = chipLabels(links)
    return (
      <Box flexDirection="column">
        {links.length > 0 && (
          <Box key="links" flexDirection="row" flexWrap="wrap" columnGap={1}>
            <Text color={BLUE}>↗</Text>
            {links.map((l, i) => (isTerminal ? (
              <Box key={`${linkKey(l)}:box`} flexDirection="row">
                <Text color={BLUE}>[</Text>
                <Button key={linkKey(l)} plain onPress={() => void openFile($, l.target)}>
                  {`${linkIcon(l.target, true)} ${labels[i]}`}
                </Button>
                {isFresh(l, Date.now()) && <Text color={AMBER}>•</Text>}
                <Text color={BLUE}>]</Text>
              </Box>
            ) : (
              <Button key={linkKey(l)} variant="secondary" onPress={() => void openFile($, l.target)}>
                {`${linkIcon(l.target)} ${labels[i]}${isFresh(l, Date.now()) ? ' •' : ''}`}
              </Button>
            )))}
            {more > 0 && (isTerminal ? (
              <Button key="links-more" plain onPress={() => void showPane($)}>
                {`[+${more}]`}
              </Button>
            ) : (
              <Button key="links-more" variant="secondary" onPress={() => void showPane($)}>
                {`+${more}`}
              </Button>
            ))}
          </Box>
        )}
        {hasQuestions && (
          <Box key="questions" flexDirection="row" flexWrap="wrap" columnGap={1}>
            <Text color={AMBER}>●</Text>
            {open.length > 0 && <Text bold>{`${open.length} open:`}</Text>}
            {open.length > 0 && <Text color={AMBER} bold>{open.map(q => q.id).join(' ')}</Text>}
            {later > 0 && <Text dimColor>{`${open.length > 0 ? '· ' : ''}${later} later`}</Text>}
            {mirrored > 0 && <Text color={BLUE} bold>{`+${mirrored} followers`}</Text>}
            {isTerminal ? (
              <Button key="open-pane" plain onPress={() => void showPane($)}>
                [open]
              </Button>
            ) : (
              <Button key="open-pane" variant="secondary" onPress={() => void showPane($)}>
                Open board
              </Button>
            )}
          </Box>
        )}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, ($, e) => (e.surface === 'terminal' ? terminalPane($, e) : desktopPane($, e as never)))

  on('ui.render', { component: 'ToolUse', props: { tool: QBOARD_TOOL } }, ($, e, next) => {
    if (e.props.isExpanded !== false || e.props.isErrored || e.props.isInterrupted) return next(e)
    const { Text } = $.ui.resolve(e)
    return <Text dimColor>{quietLine(e.props.tool, e.props.input, e.props.output)}</Text>
  })

  on('ui.render', { component: 'ToolResult', props: { tool: QBOARD_TOOL } }, ($, e, next) => {
    if (e.props.isExpanded !== false || e.props.isErrored) return next(e)
    const { Box } = $.ui.resolve(e)
    return <Box />
  })
}
