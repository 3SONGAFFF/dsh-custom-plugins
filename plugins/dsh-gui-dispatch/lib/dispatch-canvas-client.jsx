import React, { useEffect, useRef, useState } from 'react'
import { DispatchCanvas } from './dispatch-canvas.jsx'

const SECTION = 'gui-dispatch-console'
const EVENTS = '/api/gui-dispatch/events'
const chrome = {
  padding: 10, borderRadius: 8, color: 'var(--dsw-alias-label-primary, CanvasText)',
  border: '1px solid var(--dsw-alias-border-l1, GrayText)', overflowWrap: 'anywhere',
}
const button = { padding: '5px 9px', cursor: 'pointer', color: 'inherit', background: 'transparent', border: '1px solid currentColor', borderRadius: 6 }
const labels = {
  zh: { title: '会话关系画布', orders: '工单', canvas: '关系图', unavailable: '目录暂不可用；授权操作由宿主校验。', disabled: '当前没有启用显式派单。', loading: '正在读取…', reload: '重新读取', empty: '没有工单', relationships: '派单关系', incoming: '可接收派单', outgoing: '可发起派单', none: '没有已授权的直接关系', direct: '直发', review: '逐单审批', stale: '已失效', open: '入口：设置 → 会话关系画布。', missing: '宿主返回的数据格式不符。', draft: '待审批', approved: '已获批', sending: '已提交或正在处理', done: '完成', rejected: '未放行', failed: '失败', revoked: '已撤销', uncertain: '状态待核对', inspection: '只有全局画布可以改授权。' },
  en: { title: 'Session relations canvas', orders: 'Orders', canvas: 'Relations', unavailable: 'Session directory unavailable. The Host validates permissions.', disabled: 'Explicit dispatch is not enabled.', loading: 'Loading…', reload: 'Reload', empty: 'No orders', relationships: 'Dispatch relations', incoming: 'Incoming dispatch', outgoing: 'Outgoing dispatch', none: 'No direct grants', direct: 'Direct', review: 'Review each order', stale: 'Inactive', open: 'Open Settings → Session relations canvas.', missing: 'Unexpected Host response.', draft: 'Awaiting review', approved: 'Approved', sending: 'Submitting or running', done: 'Done', rejected: 'Not allowed', failed: 'Failed', revoked: 'Revoked', uncertain: 'Unconfirmed', inspection: 'Edit grants on the global canvas only.' },
}

function useLabels() {
  const language = typeof document === 'undefined' ? 'zh' : document.documentElement.lang
  const pack = language && !language.toLowerCase().startsWith('zh') ? labels.en : labels.zh
  return (key) => pack[key === 'boardDirectoryUnavailable' ? 'unavailable' : key] ?? key
}

function isBoard(snapshot) {
  return snapshot?.ok === true && (snapshot.enabled === false || (snapshot.enabled === true
    && Number.isSafeInteger(snapshot.canvas?.revision) && snapshot.canvas?.positions
    && Array.isArray(snapshot.state?.orders) && Array.isArray(snapshot.state?.edges)
    && Array.isArray(snapshot.roster?.rows) && Array.isArray(snapshot.roster?.groups)))
}
function isRelation(snapshot) {
  return snapshot?.ok === true && (snapshot.enabled === false || (snapshot.enabled === true && typeof snapshot.available === 'boolean'
    && Array.isArray(snapshot.rows) && snapshot.rows.every((row) => typeof row?.peerId === 'string')))
}

function useHostSnapshot(call, path, accepts) {
  const t = useLabels()
  const [view, setView] = useState({ data: null, error: '', loading: true, busy: false })
  const owner = useRef(null)

  useEffect(() => {
    const scope = { live: true, sequence: 0, current: null, busy: false, controller: new AbortController() }
    owner.current = scope
    let stream
    function accept(data) {
      if (!accepts(data)) throw new Error(t('missing'))
      scope.current = data
      setView({ data, error: '', loading: false, busy: scope.busy })
      return data
    }
    async function refresh() {
      if (!scope.live || scope.busy) return
      const index = ++scope.sequence
      try {
        const data = await call(path, { signal: scope.controller.signal })
        if (scope.live && index === scope.sequence) accept(data)
      } catch (error) {
        if (!scope.live || index !== scope.sequence) return
        scope.current = null
        setView((old) => ({ ...old, error: String(error?.message || error), loading: false }))
      }
    }
    scope.refresh = refresh
    scope.command = async (body) => {
      if (!scope.live || scope.busy || scope.current?.enabled !== true || !Number.isSafeInteger(body.revision)) {
        throw new Error(t('missing'))
      }
      // POST the revision the user actually saw, not a newer SSE response
      // that React may not have rendered yet.
      scope.busy = true
      scope.sequence += 1
      setView((old) => ({ ...old, busy: true, error: '' }))
      try {
        const result = await call('/board/command', { method: 'POST', body: JSON.stringify(body), signal: scope.controller.signal })
        if (!scope.live) return undefined
        return accept(result)
      } finally {
        scope.busy = false
        if (scope.live) {
          setView((old) => ({ ...old, busy: false }))
          await refresh()
        }
      }
    }
    if (typeof EventSource === 'function') {
      try {
        stream = new EventSource(EVENTS)
        stream.addEventListener('sessions-changed', refresh)
        stream.addEventListener('open', refresh)
      } catch { /* manual refresh still works */ }
    }
    void refresh()
    return () => { scope.live = false; scope.controller.abort(); stream?.close() }
    // Translation is only used for malformed responses; changing the text must
    // not restart the directory subscription on every render.
  }, [call, path, accepts])
  return { ...view, refresh: () => owner.current?.refresh(), command: (body) => owner.current?.command(body) }
}

export function SettingsCanvas({ call, css, focusSessionId }) {
  const t = useLabels()
  const view = useHostSnapshot(call, '/board', isBoard)
  const [error, setError] = useState('')
  const command = async (body) => {
    setError('')
    try { return await view.command({ ...body, revision: body.revision ?? view.data?.canvas.revision }) }
    catch (failure) { setError(String(failure?.message || failure)); throw failure }
  }
  return <section className="gui-dispatch-canvas-root" aria-label={t('title')} data-role="gui-dispatch-graph">
    <style>{css}</style>
    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginBottom: 8 }}>
      <h3 style={{ margin: 0, marginRight: 'auto' }}>{t('title')}</h3>
      <button type="button" style={button} disabled={view.busy} onClick={view.refresh}>{t('reload')}</button>
    </div>
    {view.loading && <p role="status">{t('loading')}</p>}
    {view.error && <p role="alert">{view.error}</p>}
    {view.data?.enabled === false && <p>{t('disabled')}</p>}
    {view.data?.enabled === true && <DispatchCanvas snapshot={view.data} command={command} t={t} busy={view.busy || Boolean(view.error)} error={error} focusSessionId={focusSessionId} />}
  </section>
}

export function SessionRelations({ call, sessionId }) {
  const t = useLabels()
  const view = useHostSnapshot(call, `/board/relations?sessionId=${encodeURIComponent(sessionId)}`, isRelation)
  const status = (link) => link.stale ? t('stale') : t(link.requiresApproval ? 'review' : 'direct')
  return <section aria-label={t('relationships')} style={{ ...chrome, margin: 8 }}>
    <h4 style={{ marginTop: 0 }}>{t('relationships')}</h4>
    {view.loading && <p role="status">{t('loading')}</p>}
    {view.error && <p role="alert">{view.error}</p>}
    {view.data?.enabled === false && <p>{t('disabled')}</p>}
    {view.data?.enabled === true && !view.data.available && <p role="status">{t('unavailable')}</p>}
    {view.data?.enabled === true && (view.data.rows.length ? <ul aria-label={t('relationships')} style={{ paddingInlineStart: 18 }}>
      {view.data.rows.map((row) => <li key={row.peerId} style={{ marginBottom: 8 }}>
        <strong>{row.title || row.peerId}</strong>{row.workspaceTitle ? ` · ${row.workspaceTitle}` : ''}
        {row.outgoing && <div>→ {t('outgoing')} · {status(row.outgoing)}</div>}
        {row.incoming && <div>← {t('incoming')} · {status(row.incoming)}</div>}
      </li>)}
    </ul> : <p>{t('none')}</p>)}
    <small>{t('inspection')} {t('open')}</small>
    <div style={{ marginTop: 7 }}><button type="button" style={button} onClick={view.refresh}>{t('reload')}</button></div>
  </section>
}

export function installCanvasClient(ctx, call, css) {
  const tabType = 'dsh-gui-dispatch:relations'
  const title = () => '派单关系'
  ctx.effect(() => ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: SECTION, order: 60, label: '会话关系画布',
  }, () => <SettingsCanvas call={call} css={css} />)), 'gui-dispatch canvas settings')
  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: tabType, kind: tabType, title, guide: [{ id: 'relations', order: 55, title }],
  }), 'gui-dispatch relations tab type')
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab', key: tabType,
  }, ({ sessionId, useTabInfo }) => {
    const info = useTabInfo()
    return info.tab.visible && sessionId ? <SessionRelations key={sessionId} call={call} sessionId={sessionId} /> : null
  })), 'gui-dispatch read-only relations')
}
