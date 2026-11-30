export type Meter = { tokens?: number; window: number; model: string; tier?: Tier }

export type Handoff = { queued?: string; carry?: string; note?: string }

export type Tier = 'green' | 'yellow' | 'red'

// hand-written mirror of the Go snapshot (schema/snapshot.schema.json), only the fields read here
export type SnapshotRow = {
  kind: string
  text: string
  pane_id?: string
  session?: string
  window_name?: string
  title?: string
  status?: string
  verb?: string
  asking?: boolean
  context_tier?: Tier
}

export type Rollup = { followers: number; asking?: number; working?: number; waiting?: number; idle?: number; open?: number }

export type DesktopSession = {
  session_id: string
  title?: string
  cwd?: string
  status?: string
  verb?: string
  tool: { name: string; target: string; subagentType: string }
  asking?: boolean
  context_used?: number
  context_tier?: Tier
}

export type Snapshot = { rows?: SnapshotRow[]; rollup?: Record<string, Rollup>; desktop_sessions?: DesktopSession[] }

export type SnapshotFile = { v: number; ts: number; d: Snapshot }

declare module 'claude-code' {
  interface PluginState {
    qdesk: { meter: Meter; handoff: Handoff; snapshot: { file?: SnapshotFile; isStale?: boolean }; daemon: { spawnedAt?: number } }
  }
}
