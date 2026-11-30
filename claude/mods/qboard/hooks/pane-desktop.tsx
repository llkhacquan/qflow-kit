import type { EngineInterface, RenderInputOf } from 'claude-code'

import type { Mirrored, Question } from '../types'
import { BLUE, QUEUED_NOTE, age, autoLeft, cardTexts, chipLabels, draftRows, dropLink, filePaths, followerSource, isAwaitingReply, isRelayPending, linkIcon, linkKey, openFile, ownSource, paneState, setDraft, setFold, targetParts, THREAD_SHOWN, toggleCard, toggleLinks, toggleThread, takeDraft, toggleDone, toggleMode, typedLine } from './core'
import type { CardSource } from './core'

export async function desktopPane($: EngineInterface, e: RenderInputOf<'Pane', 'desktop'>) {
  const { Box, Text, Button, Input } = $.ui.resolve(e)
  const { home, links, fresh, more, isLinksOpen, cardOpenOf, b, mode, isDoneShown, draftOf, sendingOf, pickedOf, relayedOf, queuedOf, mirrored, open, parked, autos, done, files, mirroredFiles, foldOf, threadOpenOf } = await paneState($)
  const own = (q: Question) => ownSource($, q, files)
  const targetLine = (target: string) => {
    const { dir, name } = targetParts(target, home)
    return (
      <Box flexDirection="row">
        <Text size="caption" dimColor wrap="truncate-middle">{dir}</Text>
        {name && <Box flexShrink={0}><Text size="caption">{name}</Text></Box>}
      </Box>
    )
  }
  const follower = (m: Mirrored, q: Question, files: Map<string, string>) => followerSource($, m, q, files)

  const pill = (text: string, bg: string) => (
    <Text size="caption" weight="semibold" color="inverseText" backgroundColor={bg}>{` ${text} `}</Text>
  )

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
      <Box flexDirection="row" flexWrap="wrap" gap={1}>
        {[...byAbs].map(([abs, typed], i) => (
          <Button key={`${src.key}-file-${i + 1}`} variant="secondary" onPress={() => void openFile($, abs)}>
            {`Open ${bases.filter(b => b === base(abs)).length > 1 ? typed : base(abs)}`}
          </Button>
        ))}
      </Box>
    )
  }

  const compactLine = (q: Question, src: CardSource) => {
    const k = src.key
    const edge = src.sentTo ? BLUE : 'warning'
    const lean = q.lean !== undefined ? q.options?.[q.lean - 1] : undefined
    return (
      <Box key={`${k}-line`} flexDirection="row" gap={1} alignItems="center" borderStyle="round" borderDimColor padding={1}>
        {pill(src.label, edge)}
        <Box flexGrow={1}>
          <Button key={`${k}-expand`} variant="secondary" onPress={() => void toggleCard($, k)}>
            {q.text}
          </Button>
        </Box>
        {lean !== undefined && pickedOf[k] === undefined && sendingOf[k] === undefined && (
          <Button key={`${k}-lean`} variant="primary" onPress={() => src.pick(q.lean!)}>
            {`${q.id}.${q.lean}  ${lean}`}
          </Button>
        )}
      </Box>
    )
  }

  let isFullDrawn = false
  const cardOrLine = (q: Question, src: CardSource) => {
    if (isFullDrawn && cardOpenOf[src.key] !== true) return compactLine(q, src)
    const canFold = isFullDrawn
    isFullDrawn = true
    return card(q, src, canFold)
  }

  const labels = chipLabels(links)
  const linkStrip = links.length > 0 && (
    isLinksOpen ? (
      <Box key="links" flexDirection="column" gap={1}>
        {links.map((l, i) => (
          <Box key={`link-row:${l.target}`} flexDirection="row" gap={1} alignItems="center">
            <Box flexGrow={1} flexDirection="column">
              <Button key={linkKey(l)} variant="secondary" onPress={() => void openFile($, l.target)}>
                {`${linkIcon(l.target)} ${labels[i]}${fresh.has(l.target) ? ' •' : ''}`}
              </Button>
              {targetLine(l.target)}
            </Box>
            <Box flexShrink={0}><Text size="caption" dimColor>{age(l.at)}</Text></Box>
            <Button key={`link-x:${l.target}`} variant="secondary" onPress={() => void dropLink($, l.target)}>
              Remove
            </Button>
          </Box>
        ))}
        <Button key="links-less" variant="secondary" onPress={() => void toggleLinks($)}>
          Show fewer links
        </Button>
      </Box>
    ) : (
      <Box key="links" flexDirection="row" flexWrap="wrap" gap={1} alignItems="center">
        {links.map((l, i) => (
          <Button key={linkKey(l)} variant="secondary" onPress={() => void openFile($, l.target)}>
            {`${linkIcon(l.target)} ${labels[i]}${fresh.has(l.target) ? ' •' : ''}`}
          </Button>
        ))}
        <Button key="links-more" variant="secondary" onPress={() => void toggleLinks($)}>
          {more > 0 ? `+${more}` : 'Edit'}
        </Button>
      </Box>
    )
  )

  const card = (q: Question, src: CardSource, canFold = false) => {
    const k = src.key
    const isOpen = threadOpenOf[k] === true
    const edge = src.sentTo ? BLUE : 'warning'
    const sent = isRelayPending(relayedOf[k], Date.now()) ? relayedOf[k]!.text : undefined
    const held = src.sentTo ? undefined : queuedOf[k]
    const heldAsk = src.sentTo ? undefined : queuedOf[`${k}?`]
    const isLocked = pickedOf[k] !== undefined || sendingOf[k] !== undefined || sent !== undefined || held !== undefined
    const lockText = sendingOf[k] ?? sent ?? (held ? typedLine(q, held) : `${q.id}.${pickedOf[k]}`)
    const lockNote = sendingOf[k] !== undefined || pickedOf[k] !== undefined ? 'sending...' : sent !== undefined ? `sent to ${src.sentTo}` : QUEUED_NOTE
    return (
      <Box key={k} flexDirection="column" gap={1} borderStyle="round" borderColor={edge} padding={1}>
        <Box flexDirection="row" gap={1} alignItems="center">
          {pill(src.label, edge)}
          <Box flexGrow={1} />
          <Text size="caption" dimColor>{age(q.at)}</Text>
          {canFold && (
            <Button key={`${k}-fold`} variant="secondary" onPress={() => void toggleCard($, k)}>
              Fold
            </Button>
          )}
        </Box>
        <Text weight="semibold">{q.text}</Text>
        {q.context && (
          <Box key={`${k}-context`} flexDirection="row" gap={1}>
            <Text color="warning">▎</Text>
            <Box flexGrow={1}>
              <Text size="footnote" dimColor>{q.context}</Text>
            </Box>
          </Box>
        )}
        {q.autoAt && q.lean !== undefined && (
          <Text key={`${k}-auto`} size="caption" color="warning">{`Option ${q.lean} runs in ${autoLeft(q, Date.now())} min if no answer`}</Text>
        )}
        {fileButtons(q, src)}
        {q.options?.map((opt, i) => {
          const label = `${q.id}.${i + 1}  ${opt}${q.lean === i + 1 ? '  (recommended)' : ''}`
          return (
            <Box key={`${k}-row-${i + 1}`} flexDirection="column">
              {pickedOf[k] === i + 1 ? (
                <Text key={`${k}-${i + 1}-picked`} color="success" weight="semibold">{`✓ ${label}`}</Text>
              ) : isLocked ? (
                <Text key={`${k}-${i + 1}-off`} dimColor>{label}</Text>
              ) : (
                <Button key={`${k}-${i + 1}`} variant={q.lean === i + 1 ? 'primary' : 'secondary'} onPress={() => src.pick(i + 1)}>
                  {label}
                </Button>
              )}
              {q.notes?.[i] && (
                <Box paddingLeft={1}>
                  <Text size="footnote" dimColor>{q.notes[i]}</Text>
                </Box>
              )}
            </Box>
          )
        })}
        {(q.thread?.length ?? 0) > THREAD_SHOWN && (
          <Button key={`${k}-thread`} variant="secondary" onPress={() => void toggleThread($, k)}>
            {isOpen ? 'Hide earlier' : `Show ${q.thread!.length - THREAD_SHOWN} earlier`}
          </Button>
        )}
        {(isOpen ? q.thread : q.thread?.slice(-THREAD_SHOWN))?.map((t, i) => (
          <Box key={`${k}-thread-${i}`} flexDirection="row" gap={1}>
            <Text size="caption" weight="semibold" color={t.who === 'user' ? BLUE : 'success'}>{t.who === 'user' ? 'you' : 'claude'}</Text>
            <Box flexGrow={1}>
              <Text>{t.text}</Text>
            </Box>
          </Box>
        ))}
        {isLocked ? (
          <Text key={`${k}-sending`} dimColor>{`${lockText}  (${lockNote})`}</Text>
        ) : (
          <Input
            key={`${k}-input`}
            value={draftOf[k] ?? ''}
            rows={draftRows(draftOf[k])}
            placeholder="Type an answer and press Enter, or a question and press Ask Claude"
            submitLabel={src.sentTo || mode === 'send' ? 'Answer' : 'Fill'}
            onInput={v => void setDraft($, k, v)}
            onSubmit={v => {
              void takeDraft($, k)
              if (v.trim()) src.answer(v.trim())
            }}
          />
        )}
        <Box flexDirection="row" gap={1} alignItems="center">
          {!heldAsk && (
            <Button key={`${k}-ask`} variant="secondary" onPress={() => void takeDraft($, k).then(text => (text ? src.ask(text) : undefined))}>
              Ask Claude
            </Button>
          )}
          {heldAsk ? (
            <Text key={`${k}-queued`} dimColor>
              {`${typedLine(q, heldAsk)} (${QUEUED_NOTE})`}
            </Text>
          ) : isAwaitingReply(q, Date.now()) ? (
            <Text key={`${k}-waiting`} dimColor>
              waiting for claude...
            </Text>
          ) : (
            <Button key={`${k}-more`} variant="secondary" onPress={() => src.ask()}>
              Explain
            </Button>
          )}
          {!heldAsk && !isAwaitingReply(q, Date.now()) && (
            <Button key={`${k}-discuss`} variant="secondary" onPress={() => src.discuss()}>
              Discuss
            </Button>
          )}
          {!isLocked && (
            <Button key={`${k}-later`} variant="secondary" onPress={() => src.later(true)}>
              Later
            </Button>
          )}
          {!isLocked && (
            <Button key={`${k}-skip`} variant="secondary" onPress={() => src.decline()}>
              Skip
            </Button>
          )}
        </Box>
      </Box>
    )
  }

  const autoRow = (q: Question, src: CardSource) => (
    <Box key={`${src.key}-autorow`} flexDirection="row" gap={1} alignItems="center" borderStyle="round" borderColor="success" padding={1}>
      {pill(src.label, src.sentTo ? BLUE : 'success')}
      <Box flexGrow={1} flexShrink={1} flexDirection="column">
        <Text>{`Auto picked ${q.answer?.option}: ${q.options?.[(q.answer?.option ?? 0) - 1] ?? ''}`}</Text>
        <Text size="caption" dimColor wrap="truncate">{q.text}</Text>
      </Box>
      <Text size="caption" dimColor>{age(q.answer!.at)}</Text>
      <Button key={`${src.key}-undo`} variant="secondary" onPress={() => src.undo()}>
        Undo
      </Button>
      <Button key={`${src.key}-dismiss`} variant="secondary" onPress={() => src.dismiss()}>
        Dismiss
      </Button>
    </Box>
  )

  const laterLine = (key: string, items: { q: Question; src: CardSource }[]) =>
    items.length > 0 && (
      <Box key={`${key}-later`} flexDirection="row" flexWrap="wrap" gap={1} alignItems="center">
        <Text size="caption" dimColor>Later:</Text>
        {items.map(({ q, src }) => (
          <Button key={`${src.key}-unpark`} variant="secondary" onPress={() => src.later(false)}>
            {q.id}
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
      <Box key={q.id} flexDirection="column">
        <Box flexDirection="row" gap={1}>
          <Text size="caption" weight="semibold" dimColor>{q.id}</Text>
          <Box flexGrow={1}>
            <Text dimColor strikethrough={q.status === 'closed'}>{q.text}</Text>
          </Box>
          <Text size="caption" dimColor>{age(q.answer?.at ?? q.declined?.at ?? q.closed?.at ?? q.at)}</Text>
        </Box>
        <Text size="footnote" color={isDim ? undefined : 'success'} dimColor={isDim}>{what}</Text>
      </Box>
    )
  }

  return (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="row" gap={1} alignItems="center">
        <Text size="heading" weight="semibold">qboard</Text>
        {open.length > 0 ? pill(`${open.length} open`, 'warning') : parked.length === 0 && <Text size="caption" color="success">all answered</Text>}
        {parked.length > 0 && <Text size="caption" dimColor>{`${parked.length} later`}</Text>}
        <Box flexGrow={1} />
        <Button key="mode" variant="secondary" onPress={() => void toggleMode($)}>
          {mode === 'send' ? 'Answers: send now' : 'Answers: fill prompt'}
        </Button>
      </Box>
      {linkStrip}
      {open.length === 0 && parked.length === 0 && autos.length === 0 && mirrored.length === 0 && (
        <Box flexDirection="column" borderStyle="round" borderDimColor padding={1}>
          <Text weight="semibold">Nothing waits for you.</Text>
          <Text dimColor>New questions show up here when Claude asks.</Text>
        </Box>
      )}
      {open.map(q => cardOrLine(q, own(q)))}
      {autos.map(q => autoRow(q, own(q)))}
      {laterLine('own', parked.map(q => ({ q, src: own(q) })))}
      {mirrored.length > 0 && <Text size="caption" weight="semibold" color={BLUE}>From followers</Text>}
      {mirrored.map((m, i) => {
        const p = m.sid.slice(0, 8)
        const isCollapsed = foldOf[m.sid] === 'collapsed'
        if (foldOf[m.sid] === 'hidden') return undefined
        return (
          <Box key={`${p}-section`} flexDirection="column" gap={1}>
            <Box flexDirection="row" gap={1} alignItems="center">
              <Text weight="semibold" color={BLUE}>{m.name}</Text>
              {pill(`${m.questions.length} open`, BLUE)}
              {m.parked.length > 0 && <Text size="caption" dimColor>{`${m.parked.length} later`}</Text>}
              {m.autos.length > 0 && pill(`${m.autos.length} auto`, 'success')}
              {isCollapsed && <Text size="caption" dimColor>{m.questions.map(q => q.id).join(' ')}</Text>}
              <Box flexGrow={1} />
              <Button key={`${p}-fold`} variant="secondary" onPress={() => void setFold($, m.sid, isCollapsed ? undefined : 'collapsed')}>
                {isCollapsed ? 'Expand' : 'Collapse'}
              </Button>
              <Button key={`${p}-hide`} variant="secondary" onPress={() => void setFold($, m.sid, 'hidden')}>
                Hide
              </Button>
            </Box>
            {!isCollapsed && m.questions.map(q => cardOrLine(q, follower(m, q, mirroredFiles[i]!)))}
            {!isCollapsed && m.autos.map(q => autoRow(q, follower(m, q, new Map())))}
            {!isCollapsed && laterLine(p, m.parked.map(q => ({ q, src: follower(m, q, new Map()) })))}
          </Box>
        )
      })}
      {mirrored.some(m => foldOf[m.sid] === 'hidden') && (
        <Box flexDirection="row" flexWrap="wrap" gap={1} alignItems="center">
          <Text size="caption" dimColor>Hidden:</Text>
          {mirrored.filter(m => foldOf[m.sid] === 'hidden').map(m => (
            <Button key={`${m.sid.slice(0, 8)}-show`} variant="secondary" onPress={() => void setFold($, m.sid, undefined)}>
              {`Show ${m.name} (${m.questions.length})`}
            </Button>
          ))}
        </Box>
      )}
      {done.length > 0 && (
        <Box flexDirection="column" gap={1}>
          <Button key="done" variant="secondary" onPress={() => void toggleDone($)}>
            {`${isDoneShown ? 'Hide' : 'Show'} answered and closed (${b.items.length - open.length - parked.length})`}
          </Button>
          {isDoneShown && done.map(doneRow)}
        </Box>
      )}
    </Box>
  )
}
