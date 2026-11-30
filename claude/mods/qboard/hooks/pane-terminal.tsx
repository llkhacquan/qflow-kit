import type { EngineInterface, RenderInputOf } from 'claude-code'

import type { Mirrored, Question } from '../types'
import { AMBER, BLUE, GREEN, QUEUED_NOTE, age, autoLeft, cardTexts, chipLabels, draftRows, dropLink, filePaths, followerSource, isAwaitingReply, isRelayPending, linkIcon, linkKey, needsDraftPreview, openFile, ownSource, paneState, setDraft, setFold, targetParts, THREAD_SHOWN, toggleCard, toggleLinks, toggleThread, takeDraft, toggleDone, toggleMode, typedLine } from './core'
import type { CardSource } from './core'

export async function terminalPane($: EngineInterface, e: RenderInputOf<'Pane', 'terminal'>) {
  const { Box, Text, Button, Input } = $.ui.resolve(e)
  const chip = (icon: string, label: string) => `[${icon} ${label}]`
  const { home, links, fresh, more, isLinksOpen, cardOpenOf, b, mode, isDoneShown, draftOf, sendingOf, pickedOf, relayedOf, queuedOf, mirrored, open, parked, autos, done, files, mirroredFiles, foldOf, threadOpenOf } = await paneState($)
  const own = (q: Question) => ownSource($, q, files)
  const targetLine = (target: string) => {
    const { dir, name } = targetParts(target, home)
    return (
      <Box paddingLeft={3} flexDirection="row">
        <Text dimColor wrap="truncate-middle">{dir}</Text>
        {name && <Box flexShrink={0}><Text>{name}</Text></Box>}
      </Box>
    )
  }
  const follower = (m: Mirrored, q: Question, files: Map<string, string>) => followerSource($, m, q, files)

  const fileButtons = (q: Question, src: CardSource) => {
    const byAbs = new Map<string, string>()
    for (const p of cardTexts(q).flatMap(filePaths)) {
      const abs = src.files.get(p)
      if (abs && !byAbs.has(abs)) byAbs.set(abs, p)
    }
    if (byAbs.size === 0) return undefined
    const base = (abs: string) => abs.split('/').at(-1)!
    const bases = [...byAbs.keys()].map(base)
    return (
      <Box flexDirection="row" flexWrap="wrap" columnGap={2} paddingLeft={1}>
        {[...byAbs].map(([abs, typed], i) => (
          <Button key={`${src.key}-file-${i + 1}`} plain onPress={() => void openFile($, abs)}>
            {chip('\uf15b', bases.filter(b => b === base(abs)).length > 1 ? typed : base(abs))}
          </Button>
        ))}
      </Box>
    )
  }

  const compactLine = (q: Question, src: CardSource) => {
    const k = src.key
    const lean = q.lean !== undefined ? q.options?.[q.lean - 1] : undefined
    return (
      <Box key={`${k}-line`} flexDirection="row" gap={1} paddingX={1}>
        <Text inverse bold color={src.sentTo ? BLUE : AMBER}>{` ${src.label} `}</Text>
        <Box flexGrow={1}>
          <Button key={`${k}-expand`} plain onPress={() => void toggleCard($, k)}>
            {`> ${q.text}`}
          </Button>
        </Box>
        {lean !== undefined && pickedOf[k] === undefined && sendingOf[k] === undefined && (
          <Button key={`${k}-lean`} plain onPress={() => src.pick(q.lean!)}>
            {`* ${q.id}.${q.lean} ${lean}`}
          </Button>
        )}
      </Box>
    )
  }

  let isFullDrawn = false
  const cardOrLine = (q: Question, hasHotkeys: boolean, src: CardSource) => {
    if (isFullDrawn && cardOpenOf[src.key] !== true) return compactLine(q, src)
    const isFirst = !isFullDrawn
    isFullDrawn = true
    return card(q, isFirst && hasHotkeys, src, !isFirst)
  }

  const labels = chipLabels(links)
  const chips = links.map((l, i) => ({ l, label: labels[i]! }))
  const linkStrip = links.length > 0 && (
    isLinksOpen ? (
      <Box key="links" flexDirection="column">
        {chips.map(({ l, label }) => (
          <Box key={`link-row:${l.target}`} flexDirection="row" gap={1}>
            <Box flexGrow={1} flexDirection="column">
              <Box flexDirection="row" gap={1}>
                <Button key={linkKey(l)} plain onPress={() => void openFile($, l.target)}>
                  {`${linkIcon(l.target, true)} ${label}`}
                </Button>
                {fresh.has(l.target) && <Text color={AMBER}>•</Text>}
              </Box>
              {targetLine(l.target)}
            </Box>
            <Box flexShrink={0}><Text dimColor>{age(l.at)}</Text></Box>
            <Button key={`link-x:${l.target}`} plain onPress={() => void dropLink($, l.target)}>
              [x]
            </Button>
          </Box>
        ))}
        <Button key="links-less" plain onPress={() => void toggleLinks($)}>
          [less]
        </Button>
      </Box>
    ) : (
      <Box key="links" flexDirection="row" flexWrap="wrap" columnGap={1}>
        <Text color={BLUE}>↗</Text>
        {chips.map(({ l, label }) => (
          <Box key={`${linkKey(l)}:box`} flexDirection="row">
            <Text color={BLUE}>[</Text>
            <Button key={linkKey(l)} plain onPress={() => void openFile($, l.target)}>
              {`${linkIcon(l.target, true)} ${label}`}
            </Button>
            {fresh.has(l.target) && <Text color={AMBER}>•</Text>}
            <Text color={BLUE}>]</Text>
          </Box>
        ))}
        <Button key="links-more" plain onPress={() => void toggleLinks($)}>
          {more > 0 ? `[+${more}]` : '[edit]'}
        </Button>
      </Box>
    )
  )

  const card = (q: Question, isFirst: boolean, src: CardSource, canFold = false) => {
    const k = src.key
    const isOpen = threadOpenOf[k] === true
    const sent = isRelayPending(relayedOf[k], Date.now()) ? relayedOf[k]!.text : undefined
    const held = src.sentTo ? undefined : queuedOf[k]
    const heldAsk = src.sentTo ? undefined : queuedOf[`${k}?`]
    const isLocked = pickedOf[k] !== undefined || sendingOf[k] !== undefined || sent !== undefined || held !== undefined
    const lockText = sendingOf[k] ?? sent ?? (held ? typedLine(q, held) : `${q.id}.${pickedOf[k]}`)
    const lockNote = sendingOf[k] !== undefined || pickedOf[k] !== undefined ? 'sending...' : sent !== undefined ? `sent to ${src.sentTo}` : QUEUED_NOTE
    return (
      <Box key={k} flexDirection="column" borderStyle="round" borderColor={isFirst ? AMBER : undefined} borderDimColor={!isFirst} paddingX={1}>
        <Box flexDirection="row" gap={1}>
          <Text inverse bold color={src.sentTo ? BLUE : AMBER}>{` ${src.label} `}</Text>
          <Box flexGrow={1}>
            <Text bold>{q.text}</Text>
          </Box>
          <Text dimColor>{age(q.at)}</Text>
          {canFold && (
            <Button key={`${k}-fold`} plain onPress={() => void toggleCard($, k)}>
              [fold]
            </Button>
          )}
        </Box>
        {q.context && (
          <Box key={`${k}-context`} flexDirection="row" gap={1}>
            <Text color={AMBER}>▎</Text>
            <Box flexGrow={1}>
              <Text dimColor>{q.context}</Text>
            </Box>
          </Box>
        )}
        {q.autoAt && q.lean !== undefined && (
          <Text key={`${k}-auto`} color={AMBER} dimColor>{`auto ${q.id}.${q.lean} in ${autoLeft(q, Date.now())}m if no answer`}</Text>
        )}
        {fileButtons(q, src)}
        {q.options?.map((opt, i) => (
          <Box key={`${k}-row-${i + 1}`} flexDirection="column">
            <Box flexDirection="row" gap={1}>
              {q.lean === i + 1 ? <Text color={AMBER} bold>*</Text> : <Text> </Text>}
              {pickedOf[k] === i + 1 ? (
                <Text key={`${k}-${i + 1}-picked`} color={GREEN} bold>{`✓ ${q.id}.${i + 1} ${opt}`}</Text>
              ) : isLocked ? (
                <Text key={`${k}-${i + 1}-off`} dimColor>{`${q.id}.${i + 1} ${opt}`}</Text>
              ) : (
                <Button key={`${k}-${i + 1}`} plain hotkey={isFirst && i < 9 ? String(i + 1) : undefined} onPress={() => src.pick(i + 1)}>
                  {`${q.id}.${i + 1} ${opt}`}
                </Button>
              )}
            </Box>
            {q.notes?.[i] && (
              <Box paddingLeft={4}>
                <Text dimColor>{q.notes[i]}</Text>
              </Box>
            )}
          </Box>
        ))}
        {(q.thread?.length ?? 0) > THREAD_SHOWN && (
          <Button key={`${k}-thread`} plain onPress={() => void toggleThread($, k)}>
            {isOpen ? '[fold thread]' : `[${q.thread!.length - THREAD_SHOWN} earlier]`}
          </Button>
        )}
        {(isOpen ? q.thread : q.thread?.slice(-THREAD_SHOWN))?.map((t, i) => (
          <Box key={`${k}-thread-${i}`} flexDirection="row" gap={1} paddingLeft={1}>
            <Text color={t.who === 'user' ? BLUE : GREEN}>{t.who === 'user' ? 'you' : 'claude'}</Text>
            <Box flexGrow={1}>
              <Text>{t.text}</Text>
            </Box>
          </Box>
        ))}
        <Box flexDirection="row" columnGap={2}>
          {heldAsk ? (
            <Text key={`${k}-queued`} dimColor>
              {chip('\uf05a', `${typedLine(q, heldAsk)} (${QUEUED_NOTE})`)}
            </Text>
          ) : isAwaitingReply(q, Date.now()) ? (
            <Text key={`${k}-waiting`} dimColor>
              {chip('\uf05a', 'waiting for claude...')}
            </Text>
          ) : (
            <Button key={`${k}-more`} plain onPress={() => src.ask()}>
              {chip('\uf05a', 'explain')}
            </Button>
          )}
          {!heldAsk && !isAwaitingReply(q, Date.now()) && (
            <Button key={`${k}-discuss`} plain onPress={() => src.discuss()}>
              {chip('\uf086', 'discuss')}
            </Button>
          )}
          {!isLocked && (
            <Button key={`${k}-later`} plain onPress={() => src.later(true)}>
              {chip('\uf017', 'later')}
            </Button>
          )}
          {!isLocked && (
            <Button key={`${k}-skip`} plain hotkey={isFirst ? '0' : undefined} onPress={() => src.decline()}>
              {chip('\uf05e', 'skip')}
            </Button>
          )}
        </Box>
        <Box flexDirection="column">
          <Box flexGrow={1} flexDirection="column">
            {!isLocked && needsDraftPreview(draftOf[k], e.props.bodyColumns) && <Text key={`${k}-preview`} dimColor>{draftOf[k]}</Text>}
            {isLocked ? (
              <Text key={`${k}-sending`} dimColor>{`${lockText}  (${lockNote})`}</Text>
            ) : (
              <Input
                key={`${k}-input`}
                value={draftOf[k] ?? ''}
                rows={draftRows(draftOf[k])}
                placeholder="answer (Enter), or a question ([ask claude])"
                submitLabel={src.sentTo || mode === 'send' ? 'answer' : 'fill'}
                onInput={v => void setDraft($, k, v)}
                onSubmit={v => {
                  void takeDraft($, k)
                  if (v.trim()) src.answer(v.trim())
                }}
              />
            )}
          </Box>
          {!heldAsk && (
            <Button key={`${k}-ask`} plain onPress={() => void takeDraft($, k).then(text => (text ? src.ask(text) : undefined))}>
              {chip('\uf059', 'ask claude')}
            </Button>
          )}
        </Box>
      </Box>
    )
  }

  const autoRow = (q: Question, src: CardSource) => (
    <Box key={`${src.key}-autorow`} flexDirection="row" gap={1} borderStyle="round" borderColor={GREEN} paddingX={1}>
      <Text inverse bold color={src.sentTo ? BLUE : GREEN}>{` ${src.label} `}</Text>
      <Box flexGrow={1} flexShrink={1} flexDirection="column">
        <Text>{`auto: ${q.id}.${q.answer?.option} ${q.options?.[(q.answer?.option ?? 0) - 1] ?? ''}`}</Text>
        <Text dimColor wrap="truncate">{q.text}</Text>
      </Box>
      <Text dimColor>{age(q.answer!.at)}</Text>
      <Button key={`${src.key}-undo`} plain onPress={() => src.undo()}>
        [undo]
      </Button>
      <Button key={`${src.key}-dismiss`} plain onPress={() => src.dismiss()}>
        [x]
      </Button>
    </Box>
  )

  const laterLine = (key: string, items: { q: Question; src: CardSource }[]) =>
    items.length > 0 && (
      <Box key={`${key}-later`} flexDirection="row" flexWrap="wrap" columnGap={1} paddingX={1}>
        <Text dimColor>later:</Text>
        {items.map(({ q, src }) => (
          <Button key={`${src.key}-unpark`} plain onPress={() => src.later(false)}>
            {`[${q.id}]`}
          </Button>
        ))}
      </Box>
    )

  const doneRow = (q: Question) => {
    const isDim = q.status === 'closed' || q.status === 'declined'
    const what = q.status === 'closed'
      ? `closed${q.closed?.reason ? `: ${q.closed.reason}` : ''}`
      : q.status === 'declined'
        ? 'declined (skip)'
        : `${q.answer?.option !== undefined ? `${q.id}.${q.answer.option} ${q.options?.[q.answer.option - 1] ?? ''}` : (q.answer?.text ?? '')}${q.answer?.auto ? ' (auto)' : ''}`
    return (
      <Box key={q.id} flexDirection="row" gap={1}>
        <Text dimColor bold>{q.id.padEnd(4)}</Text>
        <Box flexGrow={1} flexDirection="column">
          <Text dimColor strikethrough={q.status === 'closed'}>{q.text}</Text>
          <Text color={isDim ? undefined : GREEN} dimColor={isDim}>{`=> ${what}`}</Text>
        </Box>
        <Text dimColor>{age(q.answer?.at ?? q.declined?.at ?? q.closed?.at ?? q.at)}</Text>
      </Box>
    )
  }

  return (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="row" gap={1}>
        <Text bold>qboard</Text>
        {open.length > 0
          ? <Text color={AMBER} bold>{`${open.length} open`}</Text>
          : parked.length === 0 && <Text color={GREEN}>all answered</Text>}
        {parked.length > 0 && <Text dimColor>{`${open.length > 0 ? '· ' : ''}${parked.length} later`}</Text>}
        <Box flexGrow={1} />
        <Button key="mode" plain onPress={() => void toggleMode($)}>
          {mode === 'send' ? 'send now' : 'fill prompt'}
        </Button>
      </Box>
      {linkStrip}
      {open.length === 0 && parked.length === 0 && autos.length === 0 && mirrored.length === 0 && (
        <Box flexDirection="column" borderStyle="round" borderDimColor paddingX={1}>
          <Text bold>Nothing waits for you.</Text>
          <Text dimColor>New questions show up here when Claude asks.</Text>
        </Box>
      )}
      {open.map(q => cardOrLine(q, true, own(q)))}
      {autos.map(q => autoRow(q, own(q)))}
      {laterLine('own', parked.map(q => ({ q, src: own(q) })))}
      {mirrored.length > 0 && <Text color={BLUE} bold>followers</Text>}
      {mirrored.map((m, i) => {
        const p = m.sid.slice(0, 8)
        const isCollapsed = foldOf[m.sid] === 'collapsed'
        if (foldOf[m.sid] === 'hidden') return undefined
        return (
          <Box key={`${p}-section`} flexDirection="column" gap={1}>
            <Box flexDirection="row" gap={2}>
              <Button key={`${p}-fold`} plain onPress={() => void setFold($, m.sid, isCollapsed ? undefined : 'collapsed')}>
                {`${isCollapsed ? '>' : 'v'} ${m.name}  ${m.questions.length} open${m.parked.length > 0 ? `, ${m.parked.length} later` : ''}${m.autos.length > 0 ? `, ${m.autos.length} auto` : ''}${isCollapsed ? `  ${m.questions.map(q => q.id).join(' ')}` : ''}`}
              </Button>
              <Box flexGrow={1} />
              <Button key={`${p}-hide`} plain onPress={() => void setFold($, m.sid, 'hidden')}>
                [hide]
              </Button>
            </Box>
            {!isCollapsed && m.questions.map(q => cardOrLine(q, false, follower(m, q, mirroredFiles[i]!)))}
            {!isCollapsed && m.autos.map(q => autoRow(q, follower(m, q, new Map())))}
            {!isCollapsed && laterLine(p, m.parked.map(q => ({ q, src: follower(m, q, new Map()) })))}
          </Box>
        )
      })}
      {mirrored.some(m => foldOf[m.sid] === 'hidden') && (
        <Box flexDirection="row" flexWrap="wrap" columnGap={2}>
          <Text dimColor>hidden:</Text>
          {mirrored.filter(m => foldOf[m.sid] === 'hidden').map(m => (
            <Button key={`${m.sid.slice(0, 8)}-show`} plain onPress={() => void setFold($, m.sid, undefined)}>
              {`[${m.name} (${m.questions.length})]`}
            </Button>
          ))}
        </Box>
      )}
      {done.length > 0 && (
        <Box flexDirection="column">
          <Button key="done" plain hotkey="d" onPress={() => void toggleDone($)}>
            {`${isDoneShown ? 'v' : '>'} Answered and closed (${b.items.length - open.length - parked.length})`}
          </Button>
          {isDoneShown && done.map(doneRow)}
        </Box>
      )}
      <Text dimColor>{`ctrl+x tab focus  ${open[0] ? `1-9 answer ${open[0].id}  0 skip  ` : ''}d done`}</Text>
    </Box>
  )
}
