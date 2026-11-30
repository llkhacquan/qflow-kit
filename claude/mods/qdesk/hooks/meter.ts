import type { Meter, Tier } from '../types'

export type Logo = 'claude' | 'zai'

// same palette as sidebar-rust/src/ui/pixel/context_bar.rs => keep in step; tier edges come from the daemon (contextTier)
export const SEGMENTS = 20
const COLOR: Record<Tier, string> = { green: '#a6e3a1', yellow: '#f9e2af', red: '#f38ba8' }
const EMPTY = '#3a3f47'
const PLAIN = '#9399b2'
const DOT: Record<Tier, string> = { green: '🟢', yellow: '🟡', red: '🔴' }

const SEG_W = 6
const SEG_GAP = 2
const H = 16
const LOGO_GAP = 8

export const fmtTokens = (n: number) => (n >= 1_000_000 ? `${Math.round(n / 1_000_000)}M` : `${Math.floor(n / 1000)}k`)

const FAMILY = /^claude-(opus|sonnet|haiku|fable)-(\d+)-(\d+)/

export function modelName(raw: string): string {
  const id = raw.replace(/\[[^\]]*\]$/, '').replace(/ \(.*$/, '').trim()
  const [, family = '', major, minor] = FAMILY.exec(id) ?? []
  if (family) return `${family.charAt(0).toUpperCase()}${family.slice(1)} ${major}.${minor}`
  return id.split('/').pop() ?? id
}

export function logoFor(model: string): Logo | undefined {
  const m = model.toLowerCase()
  if (m.includes('glm')) return 'zai'
  if (/opus|sonnet|haiku|fable|claude/.test(m)) return 'claude'
  return undefined
}

export const usedText = (m: Meter) => `${m.tokens === undefined ? '?' : fmtTokens(m.tokens)}/${fmtTokens(m.window)}`

export function contextLine(m: Meter): string | undefined {
  if (m.tokens === undefined || m.window <= 0) return undefined
  return `context: ${usedText(m)} (${Math.round((m.tokens * 100) / m.window)}%)`
}

export const meterText = (m: Meter) => [usedText(m), m.model && modelName(m.model)].filter(Boolean).join(' · ')

export const statusText = (m: Meter) => (m.tier ? `${DOT[m.tier]} ${meterText(m)}` : meterText(m))

export function filled(m: Meter): number {
  if (!m.tokens || m.window <= 0) return 0
  const pct = Math.min(100, Math.round((m.tokens * 100) / m.window))
  return Math.floor((pct * SEGMENTS + 50) / 100)
}

const CLAUDE_MARK = (() => {
  const spokes = Array.from({ length: 12 }, (_, i) => {
    const a = (i * Math.PI) / 6
    const r = i % 2 === 0 ? 7 : 5
    return `<line x1="8" y1="8" x2="${(8 + r * Math.cos(a)).toFixed(2)}" y2="${(8 + r * Math.sin(a)).toFixed(2)}"/>`
  }).join('')
  return `<g stroke="#d97757" stroke-width="2" stroke-linecap="round">${spokes}</g>`
})()

const ZAI_MARK = '<rect x="1" y="1" width="14" height="14" rx="3" fill="#2d2d2d"/><path d="M4.5 4.5h7l-7 7h7" fill="none" stroke="#ffffff" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/>'

export function bandSvg(m: Meter): string {
  const logo = logoFor(m.model)
  const x0 = logo ? H + LOGO_GAP : 0
  const on = filled(m)
  const color = m.tier ? COLOR[m.tier] : PLAIN
  const segs = Array.from({ length: SEGMENTS }, (_, i) => `<rect x="${x0 + i * (SEG_W + SEG_GAP)}" y="4" width="${SEG_W}" height="8" rx="1" fill="${i < on ? color : EMPTY}"/>`).join('')
  const width = x0 + SEGMENTS * (SEG_W + SEG_GAP) - SEG_GAP
  const mark = logo === 'claude' ? CLAUDE_MARK : logo === 'zai' ? ZAI_MARK : ''
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${H}" viewBox="0 0 ${width} ${H}">${mark}${segs}</svg>`
}
