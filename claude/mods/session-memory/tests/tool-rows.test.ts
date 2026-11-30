import { expect, test } from 'claude-code/testing'

import { quietLine } from '../hooks/tool-rows.tsx'

const row = (tool: string, isExpanded: boolean | undefined, extra: Record<string, unknown> = {}) =>
  ({
    plugin: 'session-memory',
    component: 'ToolUse',
    surface: 'terminal',
    requestId: 'tu-1',
    props: { tool_use_id: 'tu-1', tool, input: { query: 'deploy   rules' }, isRunning: false, isErrored: false, isInterrupted: false, isExpanded, output: 'items', ...extra },
  }) as const

const result = (isExpanded: boolean | undefined, isErrored = false) =>
  ({ plugin: 'session-memory', component: 'ToolResult', surface: 'terminal', requestId: 'tu-1', props: { tool_use_id: 'tu-1', tool: 'mcp__session-memory__memory_search', output: 'items', isErrored, isExpanded } }) as const

test('a collapsed memory tool row draws one dim line, ctrl+o, errors and other tools keep the stock row', async $ => {
  const quiet = await $.ui.mount(row('mcp__session-memory__memory_search', false))
  expect(await quiet.find({ type: 'Text', text: 'memory search deploy rules' })).toBeDefined()
  await quiet.unmount()
  for (const r of [row('mcp__session-memory__memory_search', true), row('mcp__session-memory__memory_search', undefined), row('mcp__session-memory__memory_search', false, { isErrored: true }), row('mcp__session-memory__memory_search', false, { isInterrupted: true }), row('Bash', false)]) {
    const ui = await $.ui.mount(r)
    expect((await ui.drawn()).type).toBe('engine')
    await ui.unmount()
  }
})

test('a collapsed memory result draws nothing, an expanded or errored one keeps the stock result', async $ => {
  const quiet = await $.ui.mount(result(false))
  expect(await quiet.drawn()).toEqual({ type: 'Box', part: { plugin: 'session-memory' } })
  await quiet.unmount()
  for (const r of [result(true), result(undefined), result(false, true)]) {
    const ui = await $.ui.mount(r)
    expect((await ui.drawn()).type).toBe('engine')
    await ui.unmount()
  }
})

test('quietLine names the memory tool and its subject, cut at 72 characters', () => {
  expect(quietLine('mcp__session-memory__memory_open', { node: 'group/topic' })).toBe('memory open group/topic')
  expect(quietLine('mcp__session-memory__memory_refs', { item: 'i-12' })).toBe('memory refs i-12')
  expect(quietLine('mcp__session-memory__memory_forget', { items: 'i-1 i-2', reason: 'stale' })).toBe('memory forget i-1 i-2')
  expect(quietLine('mcp__session-memory__memory_search', 'odd')).toBe('memory search')
  expect(Array.from(quietLine('mcp__session-memory__memory_search', { query: '😀'.repeat(100) }))).toHaveLength(72)
})
