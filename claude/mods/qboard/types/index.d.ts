export type QuestionStatus = 'open' | 'answered' | 'declined' | 'closed'

export type Answer = { option?: number; text?: string; at: string; auto?: true; dismissed?: string }

export type ThreadEntry = { who: 'user' | 'claude'; text: string; at: string }

export type Question = {
  kind: 'q'
  id: string
  text: string
  context?: string
  options?: string[]
  notes?: string[]
  lean?: number
  autoAt?: string
  autoAfter?: number
  later?: { at: string }
  status: QuestionStatus
  at: string
  reopenedAt?: string
  answer?: Answer
  declined?: { at: string }
  closed?: { reason?: string; at: string }
  thread?: ThreadEntry[]
  pending?: { text: string; at: string }
  unsent?: { text: string; at: string }
}

export type Fold = 'collapsed' | 'hidden'

export type Link = { target: string; label: string; at: string }

export type PanelStatus = 'pending' | 'in_progress' | 'complete' | 'error'

export type PanelSection = { id: string; type: string; [key: string]: unknown }

export type PanelState = 'working' | 'asking' | 'idle'

export type PanelHistory = { at: string; state: PanelState }

export type Panel = { title?: string; status?: PanelStatus; sections: PanelSection[]; view?: string; data?: Record<string, unknown>; history?: PanelHistory[] }

export type PanelOp = { title?: string; status?: PanelStatus; section?: PanelSection; remove?: string; clear?: true; view?: string | null; data?: Record<string, unknown> }

export type Board = { session: string; next: number; items: Question[]; inboxDone?: number; folds?: Record<string, Fold>; links?: Link[]; panel?: Panel }

export type InboxLine = { id?: string; panel?: PanelOp; action?: string; unlink?: string; relink?: Link & { index: number }; option?: number; text?: string; ask?: string; explain?: true; discuss?: true; decline?: true; undo?: true; dismiss?: true; later?: boolean; handoff?: true; at: string }

export type Mirrored = { sid: string; name: string; cwd: string; mtimeMs: number; questions: Question[]; autos: Question[] }

export type Relayed = { text: string; at: number }

export type Later = { later: boolean; at: number }

export type SendMode = 'send' | 'fill'

export type Queued = { id: string; session: string; option?: number; text?: string; declined?: true; isAsk?: true; isDiscuss?: true; isAuto?: true; isUndo?: true; tries: number }

declare module 'claude-code' {
  interface PluginState {
    qboard: { board: Shaped<Board>; send: SendMode; showDone: boolean; drafts: Record<string, string>; sending: Record<string, string>; picked: Record<string, number>; paneHidden: boolean; tick: number; mirror: Mirrored[]; relayed: Record<string, Relayed>; queued: Record<string, Queued>; threadsOpen: Record<string, true>; cardsOpen: Record<string, true>; linksOpen: boolean; laterShown: Record<string, Later>; dismissing: Record<string, true> }
  }
}
