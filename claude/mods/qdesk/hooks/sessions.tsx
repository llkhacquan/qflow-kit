import { atom, read, update } from 'claude-code'
import type { EngineInterface, RenderInputOf } from 'claude-code'

import type { DesktopSession, Rollup, Snapshot, SnapshotFile, SnapshotRow, Tier } from '../types'

export const PANE = 'qdesk-sessions'
export const POLL_MS = 2000
export const STALE_MS = 30_000
export const RESPAWN_MS = 60_000

export const snapshot = atom({ plugin: 'qdesk', key: 'snapshot' } as const, {} as { file?: SnapshotFile; isStale?: boolean })

// same order as internal/sidebarstate Dir(): the daemon and this reader must agree
export async function snapshotPath($: EngineInterface): Promise<string> {
  const dir = await $.env.get('TMUX_SIDEBAR_STATE_DIR')
  if (dir) return `${dir}/snapshot.json`
  const xdg = await $.env.get('XDG_STATE_HOME')
  if (xdg) return `${xdg}/tmux-sidebar/snapshot.json`
  return `${await $.env.get('HOME')}/.local/state/tmux-sidebar/snapshot.json`
}

const daemon = atom({ plugin: 'qdesk', key: 'daemon' } as const, {} as { spawnedAt?: number })

// module scope, not state: a hot reload stops `every` and must also reset this
let isPolling = false

// the flock elects one daemon, a loser exits 0; TMUX inherited from a tmux-launched app would aim it at the live server
async function spawnDaemon($: EngineInterface, now: number) {
  const { spawnedAt } = await read($, daemon)
  if (spawnedAt !== undefined && now - spawnedAt < RESPAWN_MS) return
  await update($, daemon, d => ({ ...d, spawnedAt: now }))
  const bin = `${await $.env.get('HOME')}/.local/bin/qflow`
  const r = await $.process.run(['sh', '-c', 'exec env -u TMUX -u TMUX_PANE "$0" serve </dev/null >/dev/null 2>&1 &', bin])
  if (r.exitCode !== 0) $.ui.log(`qdesk: daemon spawn failed: ${r.stderr}`)
}

async function readSnapshot($: EngineInterface): Promise<SnapshotFile | undefined> {
  try {
    const f = JSON.parse((await $.fs.read(await snapshotPath($))) as string) as SnapshotFile
    return typeof f?.ts === 'number' && f.d ? f : undefined
  } catch {
    return undefined
  }
}

export async function liveSnapshot($: EngineInterface) {
  const { file, isStale } = await read($, snapshot)
  return isStale ? undefined : file
}

export async function poll($: EngineInterface, onSnapshot?: () => Promise<void>) {
  const now = await $.clock.now()
  const f = await readSnapshot($)
  if (!f || now - f.ts > STALE_MS) await spawnDaemon($, now)
  const isStale = !f || now - f.ts > STALE_MS
  const cur = await read($, snapshot)
  const file = f ?? cur.file
  if (file?.ts === cur.file?.ts && isStale === !!cur.isStale) return
  await update($, snapshot, () => ({ file, isStale }))
  await onSnapshot?.()
}

export async function startDesktop($: EngineInterface, onSnapshot?: () => Promise<void>) {
  if (isPolling) return
  isPolling = true
  const tick = () => poll($, onSnapshot).catch(err => $.ui.log(`qdesk: poll failed: ${String(err)}`))
  $.clock.every(POLL_MS, () => void tick())
  await tick()
}

const TIER_COLOR: Record<Tier, string> = { green: 'success', yellow: 'warning', red: 'error' }

const shortId = (id: string) => id.slice(0, 8)
const base = (path?: string) => path?.split('/').filter(Boolean).at(-1)

export function rollupText(r: Rollup): string {
  const parts = [r.asking && `${r.asking} asking`, r.working && `${r.working} working`, r.waiting && `${r.waiting} waiting`, r.idle && `${r.idle} idle`].filter(Boolean)
  return [`${r.followers} follower${r.followers === 1 ? '' : 's'}`, ...parts].join(' · ')
}

export const doingText = (s: { verb?: string; tool?: DesktopSession['tool'] }) =>
  [s.verb, s.tool?.name && [s.tool.name, s.tool.target].filter(Boolean).join(' ')].filter(Boolean).join(' · ')

type Card = { key: string; label: string; title: string; status?: string; doing: string; asking?: boolean; tier?: Tier; note?: string }

export function cards(snap: Snapshot): Card[] {
  const desk = (snap.desktop_sessions ?? []).map(
    (s): Card => ({ key: `d-${s.session_id}`, label: 'desktop', title: s.title || base(s.cwd) || shortId(s.session_id), status: s.status, doing: doingText(s), asking: s.asking, tier: s.context_tier }),
  )
  const rows = (snap.rows ?? [])
    .filter((r): r is SnapshotRow & { pane_id: string } => r.kind === 'intent' && !!r.pane_id)
    .map((r): Card => {
      const roll = snap.rollup?.[r.pane_id]
      return {
        key: `t-${r.pane_id}`,
        label: [r.session, r.window_name].filter(Boolean).join(' / ') || 'tmux',
        title: r.text || r.title || r.pane_id,
        status: r.status,
        doing: doingText(r),
        asking: r.asking,
        tier: r.context_tier,
        note: roll && rollupText(roll),
      }
    })
  return [...desk, ...rows]
}

export async function sessionsPane($: EngineInterface, e: RenderInputOf<'Pane', 'desktop'>) {
  const { Box, Text } = $.ui.resolve(e)
  const { file, isStale } = await read($, snapshot)
  const list = file && !isStale ? cards(file.d) : []
  const pill = (text: string, bg: string) => (
    <Text size="caption" weight="semibold" color="inverseText" backgroundColor={bg}>{` ${text} `}</Text>
  )
  return (
    <Box flexDirection="column" gap={1}>
      <Text size="heading" weight="semibold">sessions</Text>
      {(!file || isStale) && <Text dimColor>waiting for the qflow daemon...</Text>}
      {file && !isStale && list.length === 0 && <Text dimColor>no live sessions</Text>}
      {list.map(c => (
        <Box key={c.key} flexDirection="column" gap={1} borderStyle="round" borderColor={c.asking ? 'warning' : 'secondaryBorder'} padding={1}>
          <Box flexDirection="row" gap={1} alignItems="center">
            <Text size="caption" dimColor>{c.label}</Text>
            <Box flexGrow={1} />
            {c.asking && pill('asking', 'warning')}
            {c.tier && pill(c.tier, TIER_COLOR[c.tier])}
          </Box>
          <Text weight="semibold">{c.title}</Text>
          {(c.status || c.doing) && <Text dimColor>{[c.status, c.doing].filter(Boolean).join(' · ')}</Text>}
          {c.note && <Text size="caption">{c.note}</Text>}
        </Box>
      ))}
    </Box>
  )
}
