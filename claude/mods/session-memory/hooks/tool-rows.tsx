import type { Register } from 'claude-code'

const MEMORY_TOOL = /^mcp__session-memory__memory_/
const QUIET_MAX = 72

export function quietLine(tool: string, input: unknown): string {
  const name = tool.replace(MEMORY_TOOL, '')
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const subject = [i.query, i.node, i.item, i.items].find(x => typeof x === 'string' && x.trim())
  const chars = Array.from(`memory ${name}${typeof subject === 'string' ? ` ${subject.replace(/\s+/g, ' ').trim()}` : ''}`)
  return chars.length > QUIET_MAX ? `${chars.slice(0, QUIET_MAX - 1).join('')}…` : chars.join('')
}

export const registerToolRows: Register = on => {
  on('ui.render', { component: 'ToolUse', props: { tool: MEMORY_TOOL } }, ($, e, next) => {
    if (e.props.isExpanded !== false || e.props.isErrored || e.props.isInterrupted) return next(e)
    const { Text } = $.ui.resolve(e)
    return <Text dimColor>{quietLine(e.props.tool, e.props.input)}</Text>
  })

  on('ui.render', { component: 'ToolResult', props: { tool: MEMORY_TOOL } }, ($, e, next) => {
    if (e.props.isExpanded !== false || e.props.isErrored) return next(e)
    const { Box } = $.ui.resolve(e)
    return <Box />
  })
}
