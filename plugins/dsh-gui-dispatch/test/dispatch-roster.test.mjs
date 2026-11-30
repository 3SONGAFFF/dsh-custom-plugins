import test from 'node:test'
import assert from 'node:assert/strict'
import { loadDispatchRoster } from '../lib/dispatch-roster.js'

test('directory joins native cold sessions, workspace membership, and archive metadata', async () => {
  const registry = {
    archivedSessionIds: ['session-archived'],
    list: () => [{ id: 'ws-a', title: 'Alpha', sessionIds: ['session-cold-01', 'session-nameless', 'session-cold-unknown', 'session-archived', 'session-child', 'session-blank-01', 'session-conflict', 'session-orphan'] },
      { id: 'ws-b', title: 'Beta', sessionIds: ['session-conflict'] }],
  }
  const projections = { values: { title: 'Cold', sessionListMetadata: { blank: false } } }
  const controller = { list: async () => ({ items: [
    { sessionId: 'session-cold-01', blank: false, projections },
    { sessionId: 'session-nameless', blank: false, projections: { values: { sessionListMetadata: { blank: false } } } },
    { sessionId: 'session-cold-unknown', blank: false },
    { sessionId: 'session-archived', blank: false, projections },
    { sessionId: 'session-child', blank: false, projections, origin: 'subagent' },
    { sessionId: 'session-blank-01', blank: true, projections: { values: { sessionListMetadata: { blank: true } } } },
    { sessionId: 'session-conflict', blank: false, projections },
    { sessionId: 'session-unassigned', blank: false, projections, running: true },
    { sessionId: 'im:private', blank: false, projections },
  ] }) }
  const { rows } = await loadDispatchRoster(registry, controller, new AbortController().signal)
  assert.deepEqual([...rows.values()].map(({ id, workspaceId, archived, title, running }) => ({ id, workspaceId, archived, title, running })), [
    { id: 'session-cold-01', workspaceId: 'ws-a', archived: false, title: 'Cold', running: false },
    { id: 'session-nameless', workspaceId: 'ws-a', archived: false, title: 'session-nameless', running: false },
  ])
})

test('only exact workspace-linked, unarchived, proven nonblank Feishu DMs enter the roster', async () => {
  const dm = (n) => `im:feishu_example:dm:${n}:oc_example`
  const ids = [dm(1), dm(2), dm(3), dm(4), dm(5), 'im:feishu_example:group:123:oc_example', `${dm(6)}\n`]
  const registry = {
    archivedSessionIds: [dm(2)],
    list: () => [{ id: 'ws-a', title: 'Alpha', sessionIds: ids.filter((id) => id !== dm(4)) }],
  }
  const controller = { list: async () => ({ items: ids.map((sessionId) => ({
    sessionId, blank: sessionId === dm(3), projections: sessionId === dm(5) ? undefined : {
      values: { title: 'Native DM', sessionListMetadata: { blank: sessionId === dm(3) } },
    },
  })) }) }
  const { rows } = await loadDispatchRoster(registry, controller)
  assert.deepEqual([...rows.keys()], [dm(1)])
  assert.equal(rows.get(dm(1)).title, 'Native DM')
})

test('missing authoritative catalog or archive status refuses by default', async () => {
  const controller = { list: async () => ({ items: [] }) }
  await assert.rejects(loadDispatchRoster({ list: () => [] }, controller), { code: 'board/directory-unavailable' })
  await assert.rejects(loadDispatchRoster({ list: () => [], archivedSessionIds: [] }, { list: async () => ({}) }), { code: 'board/directory-unavailable' })
})
