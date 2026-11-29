import test from 'node:test'
import assert from 'node:assert/strict'
import { loadDispatchRoster } from '../lib/dispatch-roster.js'

test('directory joins native cold sessions, workspace membership, and archive metadata', async () => {
  const registry = {
    archivedSessionIds: ['session-cold-01'],
    list: () => [{ id: 'ws-a', title: 'Alpha', sessionIds: ['session-cold-01', 'session-child', 'session-blank-01'] }],
  }
  const controller = { list: async () => ({ items: [
    { sessionId: 'session-cold-01', projections: { values: { title: 'Cold' } } },
    { sessionId: 'session-child', origin: 'subagent' },
    { sessionId: 'session-blank-01', blank: true },
    { sessionId: 'session-unassigned', running: true },
    { sessionId: 'im:private' },
  ] }) }
  const { rows } = await loadDispatchRoster(registry, controller, new AbortController().signal)
  assert.deepEqual([...rows.values()].map(({ id, workspaceId, archived, title, running }) => ({ id, workspaceId, archived, title, running })), [
    { id: 'session-cold-01', workspaceId: 'ws-a', archived: true, title: 'Cold', running: false },
    { id: 'session-blank-01', workspaceId: 'ws-a', archived: false, title: 'session-blank-01', running: false },
    { id: 'session-unassigned', workspaceId: null, archived: false, title: 'session-unassigned', running: true },
  ])
})

test('missing authoritative catalog or archive status refuses by default', async () => {
  const controller = { list: async () => ({ items: [] }) }
  await assert.rejects(loadDispatchRoster({ list: () => [] }, controller), { code: 'board/directory-unavailable' })
  await assert.rejects(loadDispatchRoster({ list: () => [], archivedSessionIds: [] }, { list: async () => ({}) }), { code: 'board/directory-unavailable' })
})
