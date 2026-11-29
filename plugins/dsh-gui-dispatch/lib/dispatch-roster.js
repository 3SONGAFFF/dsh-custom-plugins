import { normalizeSessionId } from './core.js'

/** @typedef {{id:string, workspaceId:string|null, title:string, archived:boolean, running:boolean}} RosterRow */
function unavailable() {
  return Object.assign(new Error('宿主会话目录暂不可用，未授权派单。'), { code: 'board/directory-unavailable' })
}

/** Join the Host's current durable views without activating sessions or storing a second directory. */
export async function loadDispatchRoster(registry, controller, signal = new AbortController().signal) {
  if (typeof registry?.list !== 'function' || typeof controller?.list !== 'function') throw unavailable()
  const summaries = await controller.list({}, signal)
  const workspaces = registry.list()
  const archived = registry.archivedSessionIds
  if (!Array.isArray(summaries?.items) || !Array.isArray(workspaces) || !Array.isArray(archived)) throw unavailable()

  const archivedSet = new Set(archived)
  /** @type {Map<string, string>} */
  const owner = new Map()
  const conflicted = new Set()
  /** @type {Array<{id:string,title:string}>} */
  const groups = []
  for (const ws of workspaces) {
    if (typeof ws?.id !== 'string' || !Array.isArray(ws.sessionIds)) throw unavailable()
    groups.push({ id: ws.id, title: typeof ws.title === 'string' ? ws.title : ws.id })
    for (const id of ws.sessionIds) {
      if (owner.has(id) && owner.get(id) !== ws.id) conflicted.add(id)
      else owner.set(id, ws.id)
    }
  }
  /** @type {Map<string, RosterRow>} */
  const rows = new Map()
  for (const entry of summaries.items) {
    const id = normalizeSessionId(entry?.sessionId)
    if (!id?.startsWith('session-') || entry.origin === 'subagent' || conflicted.has(id)) continue
    const nativeTitle = entry.projections?.values?.title
    const title = typeof nativeTitle === 'string' ? nativeTitle : nativeTitle?.title
    rows.set(id, {
      id, workspaceId: owner.get(id) ?? null,
      title: typeof title === 'string' && title.trim() ? title : id,
      archived: archivedSet.has(id), running: entry.running === true,
    })
  }
  return { groups, rows }
}
