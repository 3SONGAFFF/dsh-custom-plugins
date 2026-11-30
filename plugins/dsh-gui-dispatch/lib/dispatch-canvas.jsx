import React, { memo, useEffect, useMemo, useRef, useState } from 'react'
import {
  Background, BackgroundVariant, BaseEdge, ConnectionMode, Handle, Position, ReactFlow,
  ReactFlowProvider, SelectionMode, getBezierPath, useReactFlow, useViewport,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import './dispatch-canvas.css'
import {
  CARD_HEIGHT, CARD_WIDTH, IN_PORT, OUT_PORT, connectionFeedback, freePlacement,
  projectDispatchCanvas, relationshipDirections, selectedDeletion,
} from './dispatch-canvas-model.js'

// Keys can be overridden through the parent translator. Defaults cover both existing console locales.
const MESSAGES = {
  canvasTitle: ['会话关系画布', 'Session relationship canvas'],
  canvasHelp: ['拖动空白处平移 · 滚轮缩放 · Shift + 拖动框选 · 从派单端口拖到接收端口连线', 'Drag to pan · Scroll to zoom · Shift + drag to select · Drag from an output to an input to connect'],
  canvasDefault: ['没有连线的方向不授予派单权；主管角色本身不授权。', 'Only drawn directions grant dispatch; lead roles do not grant access on their own.'],
  canvasDefaultApproval: ['新方向默认直发，不逐单审批；可在连线属性开启逐单审批。已有连线保留原审批设置。', 'New directions send directly by default. Turn on approval per order in the link settings. Existing links keep their approval settings.'],
  canvasRoster: ['会话目录', 'Session roster'],
  canvasFilter: ['搜索会话或工作区', 'Search sessions or workspaces'],
  canvasNoResults: ['没有匹配的会话', 'No matching sessions'],
  canvasUnassigned: ['未分配工作区', 'No workspace'],
  canvasFit: ['适应画布', 'Fit view'],
  canvasZoomIn: ['放大', 'Zoom in'],
  canvasZoomOut: ['缩小', 'Zoom out'],
  canvasSelection: ['已选 {nodes} 个节点、{edges} 条连线', '{nodes} nodes and {edges} links selected'],
  canvasEdit: ['编辑所选项', 'Edit selected'],
  canvasDelete: ['移除所选项', 'Remove selected'],
  canvasEmpty: ['从目录点击或拖入一个会话，开始布置画布。', 'Click or drag a session from the roster to get started.'],
  canvasUnavailable: ['宿主会话目录不可用；已保存的关系仍可查看或移除。', 'Session roster unavailable. Saved relationships can still be viewed or removed.'],
  canvasGlobal: ['大总管', 'Global lead'],
  canvasWorkspace: ['工作区主管', 'Workspace lead'],
  canvasNormal: ['普通会话', 'Session'],
  canvasArchived: ['已归档', 'Archived'],
  canvasMissing: ['会话不在目录中', 'Session missing from roster'],
  canvasUnknown: ['未核验', 'Unverified'],
  canvasMoved: ['主管工作区已变更', 'Lead workspace changed'],
  canvasIn: ['接收', 'Receive'],
  canvasOut: ['派单', 'Dispatch'],
  canvasPortIn: ['{name}：接收派单', '{name}: receive dispatch'],
  canvasPortOut: ['{name}：发出派单', '{name}: send dispatch'],
  canvasMore: ['编辑 {name}', 'Edit {name}'],
  canvasAdd: ['添加 {name} 到画布', 'Add {name} to the canvas'],
  canvasLocate: ['在画布定位 {name}', 'Locate {name} on the canvas'],
  canvasDirection: ['连线方向', 'Link direction'],
  canvasBoth: ['{a} ↔ {b}（双向）', '{a} ↔ {b} (both directions)'],
  canvasOne: ['{a} → {b}', '{a} → {b}'],
  canvasApproval: ['逐方向审批', 'Approval per direction'],
  canvasApprovalFor: ['{a} → {b} 需要人工审批', '{a} → {b} requires human approval'],
  canvasStale: ['连线已失效，请移除后重新连接。', 'This link is stale. Remove it before reconnecting.'],
  canvasRole: ['会话角色', 'Session role'],
  canvasRemoveNode: ['从画布移除会话', 'Remove session from canvas'],
  canvasRemoveLink: ['移除此方向的连线', 'Remove this direction'],
  canvasConfirmTitle: ['移除画布节点及其连线？', 'Remove canvas nodes and their links?'],
  canvasConfirmText: ['将移除 {nodes} 个画布节点和 {edges} 条连线，撤销这些方向的派单授权。不会删除宿主会话。', 'This removes {nodes} canvas nodes and {edges} links and revokes the corresponding dispatch grants. It does not delete host sessions.'],
  canvasConfirm: ['确认移除', 'Remove'],
  canvasCancel: ['取消', 'Cancel'],
  canvasDismiss: ['关闭', 'Close'],
  canvasInvalidPorts: ['只能从派单输出端口连接到接收输入端口。', 'Connect a dispatch output to a receive input.'],
  canvasInvalidSelf: ['不能连接到同一个会话。', 'A session cannot connect to itself.'],
  canvasInvalidDuplicate: ['这个方向已经有一条连线。', 'This direction already has a link.'],
  canvasInvalidStale: ['这个方向已有失效连线，请先移除。', 'This direction has a stale link. Remove it first.'],
  canvasApprovedLabel: ['需审批', 'Approval'],
  canvasNoApprovalLabel: ['免审批', 'No approval'],
  canvasStaleLabel: ['失效', 'Stale'],
  canvasSaveError: ['画布更改未保存。', 'The canvas change was not saved.'],
}

function translator(t) {
  const zh = /\p{Script=Han}/u.test(t?.('boardDirectoryUnavailable') ?? '')
  return (key, vars = {}) => {
    const translated = t?.(key, vars)
    const template = translated && translated !== key ? translated : MESSAGES[key]?.[zh ? 0 : 1] ?? key
    return template.replace(/\{(\w+)\}/g, (match, name) => name in vars ? String(vars[name]) : match)
  }
}
const roleKey = { global: 'canvasGlobal', workspace: 'canvasWorkspace', normal: 'canvasNormal' }
const endpointKey = { archived: 'canvasArchived', missing: 'canvasMissing', unknown: 'canvasUnknown' }
const DRAG_TYPE = 'application/x-dsh-dispatch-session'
const FIT = { padding: 0.22, maxZoom: 1, duration: 180 }

const SessionCard = memo(function SessionCard({ data, selected, isConnectable }) {
  const { session, tr, onMenu, connectable } = data
  const { title, role, endpoint, moved, workspaceTitle } = session
  return (
    <article className="dsh-dispatch-card" data-role={role} data-selected={selected} data-endpoint={endpoint}>
      <header className="dsh-dispatch-card-head">
        <strong title={title}>{title}</strong>
        <button className="dsh-dispatch-icon nodrag nopan" type="button" aria-label={tr('canvasMore', { name: title })}
          aria-haspopup="dialog" onClick={(event) => onMenu(event, session.id)}>⋯</button>
      </header>
      <div className="dsh-dispatch-card-body">
        <div className="dsh-dispatch-workspace" title={workspaceTitle ?? undefined}>{workspaceTitle ?? tr('canvasUnassigned')}</div>
        <div className="dsh-dispatch-tags">
          <span className="dsh-dispatch-role">{tr(roleKey[role])}</span>
          {endpoint !== 'live' || moved ? <span className="dsh-dispatch-state" title={tr(endpointKey[endpoint] ?? 'canvasMoved')}>{tr(endpointKey[endpoint] ?? 'canvasMoved')}</span> : null}
        </div>
        <div className="dsh-dispatch-port-labels" aria-hidden="true"><span>{tr('canvasIn')}</span><span>{tr('canvasOut')}</span></div>
      </div>
      <Handle id={IN_PORT} type="target" position={Position.Left} isConnectable={isConnectable && connectable}
        isConnectableStart={false} title={tr('canvasPortIn', { name: title })} />
      <Handle id={OUT_PORT} type="source" position={Position.Right} isConnectable={isConnectable && connectable}
        isConnectableEnd={false} title={tr('canvasPortOut', { name: title })} />
    </article>
  )
})

function GrantEdge(props) {
  const { id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, markerEnd, data, selected } = props
  let [path, labelX, labelY] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition })
  if (data.split) {
    // Reciprocal directions have independent hit targets, arrows and approval states.
    const bend = (data.lowFirst ? -1 : 1) * 56
    const span = Math.min(160, Math.max(68, Math.abs(targetX - sourceX) * 0.35))
    path = `M ${sourceX},${sourceY} C ${sourceX + span},${sourceY + bend} ${targetX - span},${targetY + bend} ${targetX},${targetY}`
    labelX = (sourceX + targetX) / 2
    labelY = ((sourceY + targetY) / 2) + (bend * 0.75)
  }
  return <BaseEdge id={id} path={path} markerEnd={markerEnd} labelX={labelX} labelY={labelY} label={data.label}
    className={`dsh-dispatch-grant${selected ? ' is-selected' : ''}`} interactionWidth={20}
    labelShowBg labelBgPadding={[5, 3]} labelBgBorderRadius={4}
    labelStyle={{ fill: 'var(--dispatch-text-secondary)', fontSize: 10 }}
    labelBgStyle={{ fill: 'var(--dispatch-base)', fillOpacity: 0.95 }}
    style={{ stroke: data.color, strokeWidth: selected ? 3 : 1.75, strokeDasharray: data.dash }} />
}

const NODE_TYPES = { dispatchSession: SessionCard }
const EDGE_TYPES = { dispatchGrant: GrantEdge }

function FadingGrid() {
  const { zoom } = useViewport()
  return <Background variant={BackgroundVariant.Dots} gap={22} size={1.4}
    color="var(--dispatch-grid)" style={{ opacity: Math.min(0.7, Math.max(0, (zoom - 0.18) * 1.35)) }} />
}

function ConfirmRemoval({ tr, request, canEdit, onCancel, onConfirm }) {
  const dialog = useRef(null)
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal()
  }, [])
  return (
    <dialog className="dsh-dispatch-confirm" ref={dialog} aria-label={tr('canvasConfirmTitle')}
      onCancel={(event) => { event.preventDefault(); onCancel() }}>
      <h3>{tr('canvasConfirmTitle')}</h3>
      <p>{tr('canvasConfirmText', { nodes: request.sessionIds.length, edges: request.totalEdges })}</p>
      <div>
        <button type="button" autoFocus onClick={onCancel}>{tr('canvasCancel')}</button>
        <button type="button" className="dsh-dispatch-danger" disabled={!canEdit} onClick={onConfirm}>{tr('canvasConfirm')}</button>
      </div>
    </dialog>
  )
}

function Roster({ graph, shown, tr, canPlace, filter, setFilter, focusSessionId, onPlace, onLocate }) {
  const groups = new Map()
  const query = filter.trim().toLocaleLowerCase()
  for (const row of graph.rows.values()) {
    if (row.archived) continue
    const workspace = graph.groups.get(row.workspaceId) ?? row.workspaceId ?? tr('canvasUnassigned')
    if (query && !`${row.title ?? ''}\n${row.id}\n${workspace}`.toLocaleLowerCase().includes(query)) continue
    const group = groups.get(row.workspaceId) ?? { workspace, rows: [] }
    group.rows.push(row)
    groups.set(row.workspaceId, group)
  }
  return (
    <aside className="dsh-dispatch-roster" aria-label={tr('canvasRoster')}>
      <div className="dsh-dispatch-roster-heading"><strong>{tr('canvasRoster')}</strong>
        <input type="search" value={filter} onChange={(event) => setFilter(event.target.value)}
          placeholder={tr('canvasFilter')} aria-label={tr('canvasFilter')} disabled={!graph.available} />
      </div>
      <div className="dsh-dispatch-roster-groups">
        {!graph.available ? <p>{tr('canvasUnavailable')}</p> : null}
        {graph.available && !groups.size ? <p>{tr('canvasNoResults')}</p> : null}
        {graph.available ? [...groups.entries()].sort(([, a], [, b]) => a.workspace.localeCompare(b.workspace))
          .map(([workspaceId, { workspace, rows }]) => (
            <div className="dsh-dispatch-roster-group" key={workspaceId ?? ':unassigned'}>
              <h3 title={workspace}>{workspace}</h3>
              {rows.sort((a, b) => (a.title || a.id).localeCompare(b.title || b.id)).map((row) => {
                const onCanvas = shown.has(row.id)
                const name = row.title || row.id
                const label = tr(onCanvas ? 'canvasLocate' : 'canvasAdd', { name })
                return <button type="button" key={row.id} title={label} aria-label={label}
                  aria-current={row.id === focusSessionId ? 'true' : undefined} disabled={!onCanvas && !canPlace}
                  draggable={canPlace && !onCanvas} onDragStart={(event) => {
                    event.dataTransfer.setData(DRAG_TYPE, row.id)
                    event.dataTransfer.effectAllowed = 'copy'
                  }} onClick={() => onCanvas ? onLocate(row.id) : onPlace(row.id)}>
                  <span>{name}</span><span aria-hidden="true">{onCanvas ? '⌖' : '+'}</span>
                </button>
              })}
            </div>
          )) : null}
      </div>
    </aside>
  )
}

function updateSelection(previous, changes) {
  if (!changes.some((change) => change.type === 'select')) return previous
  const next = new Set(previous)
  for (const change of changes) {
    if (change.type === 'select') {
      if (change.selected) next.add(change.id)
      else next.delete(change.id)
    }
  }
  return next
}

function CanvasEditor({ snapshot, command, t, busy, error, focusSessionId }) {
  const tr = useMemo(() => translator(t), [t])
  const graph = useMemo(() => projectDispatchCanvas(snapshot), [snapshot])
  const shown = useMemo(() => new Map(graph.nodes.map((node) => [node.id, node])), [graph.nodes])
  const flow = useReactFlow()
  const surface = useRef(null)
  const root = useRef(null)
  const menuRef = useRef(null)
  const menuTrigger = useRef(null)
  const requestPending = useRef(false)
  const dragActive = useRef(false)
  const dragRevision = useRef(undefined)
  const connectionRevision = useRef(undefined)
  const appliedFocus = useRef(null)
  const [flowReady, setFlowReady] = useState(false)
  const [filter, setFilter] = useState('')
  const [nodeSelection, setNodeSelection] = useState(() => new Set())
  const [edgeSelection, setEdgeSelection] = useState(() => new Set())
  const [dragPosition, setDragPosition] = useState(() => new Map())
  const [connecting, setConnecting] = useState(null)
  const [menu, setMenu] = useState(null)
  const [confirm, setConfirm] = useState(null)
  const [feedback, setFeedback] = useState(null)
  const [saveError, setSaveError] = useState(null)
  const [pending, setPending] = useState(false)
  const ready = !!snapshot && typeof command === 'function' && !busy && !pending
  const canPlace = ready && graph.available
  const selection = selectedDeletion(graph.nodes, graph.edges, nodeSelection, edgeSelection)
  const selectionCount = selection.sessionIds.length + selection.edgeIds.length

  async function run(body) {
    if (!ready || requestPending.current) return false
    requestPending.current = true
    setPending(true)
    setFeedback(null)
    setSaveError(null)
    try {
      await command(body)
      return true
    } catch (failure) {
      setSaveError(failure?.message || tr('canvasSaveError'))
      return false
    } finally {
      requestPending.current = false
      setPending(false)
    }
  }

  function centerAt(id, { x, y }) {
    void flow.setCenter(x + CARD_WIDTH / 2, y + CARD_HEIGHT / 2, { zoom: Math.max(0.75, Math.min(1.25, flow.getZoom())), duration: 180 })
    setNodeSelection(new Set([id]))
    setEdgeSelection(new Set())
  }
  function locate(id) {
    const node = shown.get(id)
    if (node) centerAt(id, node.position)
  }
  useEffect(() => {
    if (!focusSessionId) appliedFocus.current = null
    if (!flowReady || !focusSessionId || appliedFocus.current === focusSessionId || !shown.has(focusSessionId)) return
    appliedFocus.current = focusSessionId
    locate(focusSessionId)
  }, [flowReady, focusSessionId, shown])

  function closeMenu(restore = false) {
    setMenu(null)
    if (restore) menuTrigger.current?.focus?.()
  }
  useEffect(() => {
    if (menu) menuRef.current?.focus()
  }, [menu])

  function showMenu(event, kind, id) {
    if (!root.current) return
    event?.preventDefault()
    event?.stopPropagation()
    const bounds = root.current.getBoundingClientRect()
    const trigger = event?.currentTarget
    const rect = trigger?.getBoundingClientRect?.()
    const keyboard = !event || event.detail === 0 && event.type !== 'contextmenu'
    const width = Math.min(330, bounds.width - 16)
    const height = Math.min(320, bounds.height - 16)
    const anchorX = keyboard ? rect?.left ?? bounds.left + 12 : event.clientX
    const anchorY = keyboard ? rect?.bottom ?? bounds.top + 40 : event.clientY
    menuTrigger.current = trigger instanceof HTMLElement ? trigger : root.current.ownerDocument.activeElement
    const edge = kind === 'edge' ? graph.edges.find((item) => item.id === id) : null
    setMenu({ kind, id, pairKey: edge?.pairKey, from: edge?.from, width, height,
      x: Math.max(8, Math.min(anchorX - bounds.left, bounds.width - width - 8)),
      y: Math.max(8, Math.min(anchorY - bounds.top, bounds.height - height - 8)) })
  }

  function requestDeletion(nodeIds, edgeIds) {
    const selected = selectedDeletion(graph.nodes, graph.edges, nodeIds, edgeIds)
    if (!ready || (!selected.sessionIds.length && !selected.edgeIds.length)) return
    closeMenu(true)
    if (selected.incidentEdgeIds.length) {
      setConfirm({ ...selected, revision: snapshot.canvas?.revision, totalEdges: new Set([...selected.edgeIds, ...selected.incidentEdgeIds]).size })
    } else {
      void run({ type: 'delete', sessionIds: selected.sessionIds, edgeIds: selected.edgeIds })
    }
  }
  function confirmDeletion() {
    const request = confirm
    setConfirm(null)
    const latest = selectedDeletion(graph.nodes, graph.edges, new Set(request.sessionIds), new Set(request.edgeIds))
    if (snapshot.canvas?.revision !== request.revision || latest.incidentEdgeIds.some((id) => !request.incidentEdgeIds.includes(id))) {
      requestDeletion(new Set(request.sessionIds), new Set(request.edgeIds))
      return
    }
    void run({ type: 'delete', sessionIds: latest.sessionIds, edgeIds: latest.edgeIds, revision: request.revision })
  }

  const nodes = graph.nodes.map((session) => ({
    id: session.id, type: 'dispatchSession', width: CARD_WIDTH, height: CARD_HEIGHT,
    position: dragPosition.get(session.id) ?? session.position,
    selected: nodeSelection.has(session.id), connectable: canPlace,
    draggable: canPlace && session.endpoint === 'live',
    ariaLabel: `${session.title} · ${tr(roleKey[session.role])}`,
    data: { session, tr, onMenu: (event, id) => showMenu(event, 'node', id), connectable: canPlace && session.endpoint === 'live' },
  }))
  const edges = graph.edges.map((edge) => {
    const split = (graph.byPair.get(edge.pairKey)?.length ?? 0) > 1
    const status = edge.status === 'stale' ? 'canvasStaleLabel' : edge.status === 'unknown' ? 'canvasUnknown'
      : edge.requiresApproval !== false ? 'canvasApprovedLabel' : 'canvasNoApprovalLabel'
    const color = edge.status === 'stale' ? 'var(--dispatch-warning)' : edge.status === 'unknown' ? 'var(--dispatch-text-secondary)' : 'var(--dispatch-brand)'
    const label = tr(status)
    return {
      id: edge.id, source: edge.from, target: edge.to, sourceHandle: OUT_PORT, targetHandle: IN_PORT,
      selected: edgeSelection.has(edge.id), type: 'dispatchGrant',
      ariaLabel: `${tr('canvasOne', { a: shown.get(edge.from)?.title ?? edge.from, b: shown.get(edge.to)?.title ?? edge.to })} · ${label}`,
      markerEnd: { type: 'arrowclosed', color, width: 19, height: 19 },
      data: { split, lowFirst: edge.from < edge.to, label, dash: edge.status === 'active' ? undefined : '5 4', color },
    }
  })

  function startMove() {
    if (dragActive.current || !canPlace) return
    dragActive.current = true
    dragRevision.current = snapshot.canvas?.revision
  }
  function cancelMove() {
    if (!dragActive.current) return
    dragActive.current = false
    dragRevision.current = undefined
    setDragPosition(new Map())
  }
  function updateNodes(changes) {
    setNodeSelection((previous) => updateSelection(previous, changes))
    if (!dragActive.current || !changes.some((change) => change.type === 'position' && change.position)) return
    setDragPosition((previous) => {
      const next = new Map(previous)
      for (const change of changes) if (change.type === 'position' && change.position) next.set(change.id, change.position)
      return next
    })
  }
  function finishMove(items) {
    if (!dragActive.current) return
    dragActive.current = false
    const revision = dragRevision.current
    dragRevision.current = undefined
    const positions = items.filter((node) => {
      const old = shown.get(node.id)?.position
      return old && (old.x !== node.position.x || old.y !== node.position.y)
    }).map(({ id, position: { x, y } }) => ({ sessionId: id, x, y }))
    if (!positions.length) { setDragPosition(new Map()); return }
    void run({ type: 'move', positions, revision }).finally(() => setDragPosition(new Map()))
  }
  function keyDown(event) {
    if (menu || confirm || event.defaultPrevented) return
    if (event.target.closest?.('button, input, textarea, select, [contenteditable="true"]')) return
    if ((event.key === 'Delete' || event.key === 'Backspace') && selectionCount && ready && surface.current?.contains(event.target)) {
      event.preventDefault()
      event.stopPropagation()
      requestDeletion(nodeSelection, edgeSelection)
    }
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return
    const id = event.target.closest?.('.react-flow__node')?.getAttribute('data-id')
    const isSelectionBox = event.target.classList?.contains('react-flow__nodesselection-rect')
    if (!id && !isSelectionBox) return
    event.preventDefault()
    event.stopPropagation()
    if (!canPlace) return
    const step = event.shiftKey ? 64 : 16
    const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0
    const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0
    const ids = isSelectionBox || nodeSelection.has(id) ? nodeSelection : new Set([id])
    const positions = graph.nodes.filter((node) => ids.has(node.id) && node.endpoint === 'live')
      .map(({ id: sessionId, position }) => ({ sessionId, x: position.x + dx, y: position.y + dy }))
    if (positions.length) void run({ type: 'move', positions })
  }

  function place(id, clientPoint, avoidOverlap = false) {
    if (!canPlace || shown.has(id) || !graph.rows.has(id) || graph.rows.get(id).archived) return
    const bounds = surface.current?.getBoundingClientRect()
    if (!bounds || !flowReady) return
    const viewportPoint = clientPoint ?? { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 }
    const position = flow.screenToFlowPosition(viewportPoint)
    const centered = { x: Math.round(position.x - CARD_WIDTH / 2), y: Math.round(position.y - CARD_HEIGHT / 2) }
    const result = avoidOverlap ? freePlacement(centered, graph.nodes) : centered
    void run({ type: 'place', sessionId: id, ...result }).then((saved) => {
      if (saved && avoidOverlap) centerAt(id, result)
    })
  }

  function connect(connection) {
    const hint = connectionFeedback(connection, graph)
    if (hint) { setFeedback(hint); return }
    if (!canPlace) return
    const { source: a, target: b } = connection
    void run({ type: 'directions', a, b, ab: true, ba: graph.edges.some((edge) => edge.from === b && edge.to === a),
      revision: connectionRevision.current })
  }
  function startConnection(_event, { nodeId }) {
    connectionRevision.current = snapshot.canvas?.revision
    setConnecting(nodeId)
    setFeedback(null)
  }
  function endConnection(event, connection) {
    connectionRevision.current = undefined
    setConnecting(null)
    if (connection?.isValid === true) return
    const touch = event.changedTouches?.[0]
    const target = touch ? root.current?.ownerDocument.elementFromPoint(touch.clientX, touch.clientY) : event.target
    const handle = target?.closest?.('.react-flow__handle')
    const to = connection?.toHandle
    const from = connection?.fromHandle
    if (!to && !handle && !target?.closest?.('.react-flow__node')) return
    setFeedback(connectionFeedback({ source: from?.nodeId ?? connecting,
      target: to?.nodeId ?? handle?.getAttribute('data-nodeid'), sourceHandle: from?.id ?? OUT_PORT,
      targetHandle: to?.id ?? handle?.getAttribute('data-handleid') }, graph) ?? 'canvasInvalidPorts')
  }

  const menuNode = menu?.kind === 'node' ? shown.get(menu.id) : null
  const menuPair = menu?.kind === 'edge' ? graph.byPair.get(menu.pairKey) : null
  const menuEdge = menuPair?.find((entry) => entry.from === menu.from) ?? menuPair?.[0]
  useEffect(() => {
    if (menu && !menuNode && !menuEdge) setMenu(null)
  }, [menu, menuNode, menuEdge])
  function edgeMenu(edge) {
    const a = menu.from
    const b = edge.from === a ? edge.to : edge.from
    const { ab, ba } = relationshipDirections(menuPair, a, b)
    const aTitle = shown.get(a)?.title ?? a
    const bTitle = shown.get(b)?.title ?? b
    const names = aTitle !== bTitle ? { a: aTitle, b: bTitle } : { a: `${aTitle} (${a})`, b: `${bTitle} (${b})` }
    const reverse = { a: names.b, b: names.a }
    const modes = [
      { id: 'forward', ab: true, ba: false, label: tr('canvasOne', names) },
      { id: 'backward', ab: false, ba: true, label: tr('canvasOne', reverse) },
      { id: 'both', ab: true, ba: true, label: tr('canvasBoth', names) },
    ]
    const stale = menuPair.some((entry) => entry.status === 'stale')
    return <>
      <strong>{tr('canvasDirection')}</strong>
      {stale ? <p>{tr('canvasStale')}</p> : null}
      <div className="dsh-dispatch-menu-options">
        {modes.map((mode) => <button key={mode.id} type="button"
          aria-pressed={Boolean(ab) === mode.ab && Boolean(ba) === mode.ba}
          disabled={!canPlace || ((mode.ab && !ab || mode.ba && !ba) && (shown.get(a)?.endpoint !== 'live' || shown.get(b)?.endpoint !== 'live'))}
          onClick={() => { if (Boolean(ab) !== mode.ab || Boolean(ba) !== mode.ba) void run({ type: 'directions', a, b, ab: mode.ab, ba: mode.ba }) }}>{mode.label}</button>)}
      </div>
      <strong>{tr('canvasApproval')}</strong>
      {[[ab, names], [ba, reverse]].map(([grant, direction]) => grant ? <label key={grant.id}>
        <input type="checkbox" checked={grant.requiresApproval !== false} disabled={!canPlace || grant.status !== 'active'}
          onChange={(event) => { void run({ type: 'approval', edgeId: grant.id, required: event.target.checked }) }} />
        <span>{tr('canvasApprovalFor', direction)}</span>
      </label> : null)}
      <button type="button" className="dsh-dispatch-danger" disabled={!ready}
        onClick={() => requestDeletion(new Set(), new Set([edge.id]))}>{tr('canvasRemoveLink')}</button>
    </>
  }

  return (
    <section className="dsh-dispatch-canvas" ref={root} aria-label={tr('canvasTitle')} onKeyDownCapture={keyDown}>
      <div className="dsh-dispatch-intro"><strong>{tr('canvasTitle')}</strong><span>{tr('canvasDefault')}</span></div>
      <div className="dsh-dispatch-layout">
        <Roster graph={graph} shown={shown} tr={tr} canPlace={canPlace && flowReady} filter={filter} setFilter={setFilter}
          focusSessionId={focusSessionId} onPlace={(id) => place(id, undefined, true)} onLocate={locate} />
        <div className="dsh-dispatch-main">
          <div className="dsh-dispatch-toolbar">
            <div>
              <button className="dsh-dispatch-icon" type="button" aria-label={tr('canvasZoomOut')} title={tr('canvasZoomOut')} onClick={() => { void flow.zoomOut() }}>−</button>
              <button className="dsh-dispatch-icon" type="button" aria-label={tr('canvasZoomIn')} title={tr('canvasZoomIn')} onClick={() => { void flow.zoomIn() }}>+</button>
              <button type="button" disabled={!nodes.length} onClick={() => { void flow.fitView(FIT) }}>{tr('canvasFit')}</button>
            </div>
            {selectionCount ? <div>
              <small>{tr('canvasSelection', { nodes: selection.sessionIds.length, edges: selection.edgeIds.length })}</small>
              {selectionCount === 1 ? <button type="button" aria-haspopup="dialog" onClick={(event) => selection.sessionIds.length
                ? showMenu(event, 'node', selection.sessionIds[0]) : showMenu(event, 'edge', selection.edgeIds[0])}>{tr('canvasEdit')}</button> : null}
              <button type="button" disabled={!ready} onClick={() => requestDeletion(nodeSelection, edgeSelection)}>{tr('canvasDelete')}</button>
            </div> : null}
          </div>
          <div className="dsh-dispatch-surface" ref={surface} data-connecting={connecting || undefined}
            onTouchCancel={() => { cancelMove(); connectionRevision.current = undefined; setConnecting(null) }}
            onDragOver={(event) => {
              if (!canPlace || !event.dataTransfer.types.includes(DRAG_TYPE)) return
              event.preventDefault()
              event.dataTransfer.dropEffect = 'copy'
            }} onDrop={(event) => {
              if (!event.dataTransfer.types.includes(DRAG_TYPE)) return
              event.preventDefault()
              place(event.dataTransfer.getData(DRAG_TYPE), { x: event.clientX, y: event.clientY })
            }}>
            <ReactFlow nodes={nodes} edges={edges} nodeTypes={NODE_TYPES} edgeTypes={EDGE_TYPES}
              onInit={() => setFlowReady(true)} onNodesChange={updateNodes}
              onEdgesChange={(changes) => setEdgeSelection((previous) => updateSelection(previous, changes))}
              onNodeDragStart={startMove} onNodeDragStop={(_event, node, items) => finishMove(items?.length ? items : [node])}
              onSelectionDragStart={startMove} onSelectionDragStop={(_event, items) => finishMove(items ?? [])}
              onNodeContextMenu={(event, node) => showMenu(event, 'node', node.id)}
              onEdgeContextMenu={(event, edge) => showMenu(event, 'edge', edge.id)}
              onEdgeDoubleClick={(event, edge) => showMenu(event, 'edge', edge.id)}
              onPaneClick={() => { closeMenu(); setFeedback(null) }}
              onConnect={connect} onConnectStart={startConnection}
              onConnectEnd={endConnection} isValidConnection={(connection) => canPlace && !connectionFeedback(connection, graph)}
              connectionMode={ConnectionMode.Strict} connectOnClick={false} edgesReconnectable={false}
              nodesDraggable={canPlace} nodesConnectable={canPlace} deleteKeyCode={null}
              selectionKeyCode="Shift" multiSelectionKeyCode={['Control', 'Meta']} selectionMode={SelectionMode.Partial}
              panOnDrag panOnScroll={false} zoomOnScroll zoomOnDoubleClick={false} minZoom={0.12} maxZoom={2.5}
              fitView={nodes.length > 0} fitViewOptions={FIT}>
              <FadingGrid />
            </ReactFlow>
            {!nodes.length && graph.available ? <div className="dsh-dispatch-empty">{tr('canvasEmpty')}</div> : null}
            {feedback ? <div className="dsh-dispatch-feedback" role="status"><span>{tr(feedback)}</span>
              <button className="dsh-dispatch-icon" type="button" aria-label={tr('canvasDismiss')} onClick={() => setFeedback(null)}>×</button></div> : null}
          </div>
          <small className="dsh-dispatch-help">{tr('canvasHelp')}</small>
          <small className="dsh-dispatch-help">{tr('canvasDefaultApproval')}</small>
        </div>
      </div>
      {error || saveError ? <p className="dsh-dispatch-error" role="alert">{String(error?.message || error || saveError)}</p> : null}
      {menu && (menuNode || menuEdge) ? <>
        <div className="dsh-dispatch-menu-scrim" onPointerDown={() => closeMenu(true)} />
        <div className="dsh-dispatch-menu" role="dialog" aria-label={menuNode ? tr('canvasMore', { name: menuNode.title }) : tr('canvasDirection')}
          tabIndex={-1} ref={menuRef} style={{ left: menu.x, top: menu.y, width: menu.width, maxHeight: menu.height }}
          onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); closeMenu(true) } }}>
          <button type="button" className="dsh-dispatch-icon dsh-dispatch-menu-close" aria-label={tr('canvasDismiss')} onClick={() => closeMenu(true)}>×</button>
          {menuNode ? <>
            <strong title={menuNode.title}>{menuNode.title}</strong>
            <small>{tr('canvasRole')}</small>
            <div className="dsh-dispatch-menu-options">{Object.keys(roleKey).map((role) => <button key={role} type="button"
              aria-pressed={menuNode.role === role}
              disabled={!canPlace || menuNode.endpoint !== 'live' || (role === 'workspace' && !menuNode.workspaceId)}
              onClick={() => { void run({ type: 'role', sessionId: menuNode.id, role }) }}>{tr(roleKey[role])}</button>)}</div>
            <button type="button" className="dsh-dispatch-danger" disabled={!ready}
              onClick={() => requestDeletion(new Set([menuNode.id]), new Set())}>{tr('canvasRemoveNode')}</button>
          </> : edgeMenu(menuEdge)}
        </div>
      </> : null}
      {confirm ? <ConfirmRemoval tr={tr} request={confirm} canEdit={ready} onCancel={() => setConfirm(null)} onConfirm={confirmDeletion} /> : null}
    </section>
  )
}

export function DispatchCanvas(props) {
  return <ReactFlowProvider><CanvasEditor {...props} /></ReactFlowProvider>
}
