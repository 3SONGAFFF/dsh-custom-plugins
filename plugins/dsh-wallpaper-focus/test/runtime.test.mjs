import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8');
const nodes = (node) => node && typeof node === 'object'
  ? [node, ...((node.children ?? []).flatMap((child) => Array.isArray(child) ? child.flatMap(nodes) : nodes(child)))] : [];

function fixture({ fullscreen = false } = {}) {
  function element(tag) {
    const attrs = new Map();
    return { tag, children: [], attrs, dataset: {}, isConnected: true, append(n) { this.children.push(n); },
      setAttribute(name, value) { attrs.set(name, value); }, removeAttribute(name) { attrs.delete(name); },
      hasAttribute(name) { return attrs.has(name); }, remove() { this.isConnected = false; }, focus() { this.focused = true; } };
  }
  const body = element('body');
  const root = element('html');
  const head = element('head');
  const docEvents = new Map();
  const winEvents = new Map();
  const actions = [];
  const cleanups = [];
  const components = new Map();
  const statuses = new Map([['session-a', { running: false }]]);
  const snapshots = { list: { ids: ['session-a', 'session-b'], byId: {
    'session-a': { id: 'session-a', title: 'A', retainedBy: { mainView: 1 } }, 'session-b': { id: 'session-b', title: 'B' },
  } }, allowed: true,
    workspaces: { phase: 'ready', archivedSessionIds: [], pinnedSessionIds: [], items: [
      { workspaceId: 'project', title: 'Project', path: 'A:\\Project', sessionIds: ['session-a', 'session-b'] },
    ] },
    sidebarView: { groupBy: 'flat', orderBy: 'updated', groupExpansion: {}, sessionOrderByAccount: {} },
    session: { openState: 'open', running: false, pendingSubmissions: [] },
    input: { draft: '', draftRev: 1, phase: 'plain', attachmentIds: [] } };
  const document = { body, documentElement: root, head, fullscreenEnabled: fullscreen, fullscreenElement: null,
    addEventListener: (name, fn) => docEvents.set(name, fn), removeEventListener: (name) => docEvents.delete(name),
    createElement: element,
    exitFullscreen: async () => { document.fullscreenElement = null; actions.push('exitFullscreen'); } };
  if (fullscreen) root.setAttribute('data-windows-titlebar', '');
  root.requestFullscreen = async () => { document.fullscreenElement = root; actions.push('fullscreen'); };
  let registration;
  const window = { __ModuleLoader__: { load: (entry) => { registration = entry; } },
    addEventListener: (name, fn) => winEvents.set(name, fn), removeEventListener: (name) => winEvents.delete(name) };
  const observed = [];
  const React = { createElement: (tag, props, ...children) => ({ tag, props, children }), Fragment: Symbol(),
    useSyncExternalStore: (subscribe, snapshot) => { observed.push(subscribe); return snapshot(); },
    useState: (initial) => [initial === '' ? 'test message' : initial, () => {}],
    useLayoutEffect() {}, useMemo: (compute) => compute() };
  const store = (getSnapshot) => ({ getSnapshot, subscribe() { return () => {}; } });
  const nativeView = { ...store(() => snapshots.sidebarView), subscribe(fn) {
    snapshots.sidebarListener = fn;
    return () => { delete snapshots.sidebarListener; };
  } };
  const nativeHandle = { spec: { persist: 'dsh.workspace.view.v5' }, create: () => nativeView };
  snapshots.sidebarHandle = nativeHandle;
  const makeBinding = () => ({ ctx: {}, session: store(() => snapshots.session) });
  snapshots.binding = makeBinding();
  const services = {
    sessions: { list: store(() => snapshots.list), binding: () => snapshots.binding },
    workspaces: { list: store(() => snapshots.workspaces) },
    uiSession: { sessionStatus: store(() => statuses) },
    conversation: { blocks: { storeFor: () => store(() => undefined) }, input: { for: () => ({ state: store(() => snapshots.input) }) } },
    remoteAccess: { source: () => store(() => snapshots.allowed) },
    uiWorkspace: { openSession: (id) => {
      actions.push(`open:${id}`);
      for (const row of Object.values(snapshots.list.byId)) row.retainedBy = { mainView: Number(row.id === id) };
    } },
  };
  runInNewContext(source, { document, window });
  registration.factory((name) => name === 'react' ? React : { createPortal: (child) => child }).apply({
    get: (name) => services[name],
    effect: (effect) => { const done = effect(); if (done) cleanups.push(done); },
    locale: { bind: () => (key) => key, register: () => {}, resolveText: (text) => text.en, getSnapshot: () => 'en', subscribe() {} },
    slots: { inject: (_slot, fn) => fn(), register: (info, component) => components.set(info.name, component),
      registerFactory: (info, component) => components.set(info.name, component),
      entriesOfSlot: (key) => key === 'sidebar.workspaces' ? [{ store: snapshots.sidebarHandle }] : [],
      getVersion: () => 1, subscribe(key, fn) {
        assert.equal(key, 'sidebar.workspaces');
        snapshots.slotListener = fn;
        return () => { delete snapshots.slotListener; };
      } },
  });
  const trigger = element('button');
  const overlay = () => {
    observed.length = 0;
    return components.get('shell.overlay')({ useSessions: (f) => f(snapshots.list), useSessionStatus: (f) => f(statuses),
      usePanelInfo: (f) => f({ activePanelId: null }), useWorkspaces: (f) => f(snapshots.workspaces),
      renderFactorySlot: (tag, props) => ({ tag, props }) });
  };
  function enter() {
    const entry = fullscreen ? overlay().children[0].tag({ windows: true }).tag({ caption: {} })
      : components.get('conversation.session.header.utilities')().tag();
    entry.props.onClick({ currentTarget: trigger });
  }
  function renderActions() {
    return components.get('dsh-wallpaper-focus.session-actions')({
      sessionId: 'session-a', expectedId: 'session-a', useSession: (f) => f(snapshots.session),
      useWorkspaces: (f) => f(snapshots.workspaces), useInput: (f) => f(snapshots.input), useAccess: () => snapshots.allowed,
      useConversation: (f) => f({ views: new Map() }),
      renderFactorySlot: (name, props) => ({ tag: name, props }),
      inputActions: { captureInsertion: () => ({}), insertText: (message) => { actions.push(message); return true; }, submit: () => actions.push('nativeSubmit') },
    });
  }
  return { body, root, document, snapshots, statuses, actions, renderActions, enter, overlay, observed, winEvents, docEvents, trigger,
    cleanup: () => { for (const fn of cleanups.reverse()) fn(); } };
}

test('enters focus without a wallpaper and restores with Escape', () => {
  const app = fixture();
  app.enter();
  assert.equal(app.body.hasAttribute('data-dsh-wallpaper-focus'), true);
  assert.ok(app.overlay());
  app.winEvents.get('keydown')({ key: 'Escape', preventDefault() {}, stopImmediatePropagation() {} });
  assert.equal(app.body.hasAttribute('data-dsh-wallpaper-focus'), false);
  assert.equal(app.trigger.focused, true);
  app.cleanup();
  assert.equal(app.docEvents.has('fullscreenchange'), false);
});

test('does not exit fullscreen owned by the host', async () => {
  const app = fixture({ fullscreen: true });
  app.root.dataset.fullscreen = 'true';
  app.enter();
  assert.deepEqual(app.actions, []);
  app.cleanup();
  assert.deepEqual(app.actions, []);
});

test('restoring releases only the fullscreen requested by focus mode', async () => {
  const app = fixture({ fullscreen: true });
  app.enter();
  await Promise.resolve();
  assert.deepEqual(app.actions, ['fullscreen']);
  app.cleanup();
  assert.deepEqual(app.actions, ['fullscreen', 'exitFullscreen']);
});

test('approval card delegates only the current live request, and never persistent approvals', async () => {
  const app = fixture();
  app.enter();
  const request = { kind: 'approval', key: 'approval:1', sessionId: 'session-a', answerable: true,
    answer: async (choice) => app.actions.push(choice) };
  app.statuses.set('session-a', { pendingInteraction: request });
  const card = nodes(app.renderActions()).find((node) => node.tag === 'conversation.approval.card');
  assert.ok(card);
  assert.equal(card.props.onAlways, undefined);
  app.statuses.set('session-a', { pendingInteraction: { ...request, key: 'approval:2' } });
  await card.props.onAllow();
  assert.deepEqual(app.actions, []);
  app.statuses.set('session-a', { pendingInteraction: request });
  await card.props.onAllow();
  assert.deepEqual(app.actions, ['allowed-once']);
  app.cleanup();
});

test('send rechecks rights and draft without replacing an existing one', () => {
  const app = fixture();
  app.enter();
  const form = nodes(app.renderActions()).find((node) => node.tag === 'form');
  const event = { preventDefault() {} };
  app.snapshots.allowed = false;
  form.props.onSubmit(event);
  app.snapshots.allowed = true;
  app.snapshots.input = { ...app.snapshots.input, draft: 'do not overwrite' };
  form.props.onSubmit(event);
  assert.deepEqual(app.actions, []);
  app.snapshots.input = { ...app.snapshots.input, draft: '' };
  app.snapshots.session.running = true;
  form.props.onSubmit(event);
  app.snapshots.session.running = false;
  const workspaces = app.snapshots.workspaces;
  app.snapshots.workspaces = { phase: 'ready', items: [] };
  form.props.onSubmit(event);
  app.snapshots.workspaces = workspaces;
  const binding = app.snapshots.binding;
  app.snapshots.binding = { ...binding };
  form.props.onSubmit(event);
  assert.deepEqual(app.actions, []);
  app.snapshots.binding = binding;
  form.props.onSubmit(event);
  assert.deepEqual(app.actions, ['test message', 'nativeSubmit']);
  app.cleanup();
});

test('only the explicitly selected and current session gets an action surface', () => {
  const app = fixture();
  app.enter();
  function floating() { return app.overlay().children[1].props; }
  const before = floating();
  assert.equal(before.sessions.length, 2);
  assert.equal(before.hasActiveSession, true);
  assert.equal(before.renderSession('session-b').tag, 'p');
  assert.equal(before.onSelectSession('session-b'), true);
  assert.deepEqual(app.actions, ['open:session-b']);
  assert.equal(floating().renderSession('session-b').props.expectedId, 'session-b');
  assert.equal(floating().renderSession('session-a').tag, 'p');
  app.snapshots.workspaces.archivedSessionIds = ['session-a'];
  assert.equal(floating().onSelectSession('session-a'), false);
  app.snapshots.list.byId['session-b'].retainedBy = {};
  assert.equal(floating().hasActiveSession, false);
  app.statuses.set('session-b', { running: true });
  assert.equal(floating().hasActiveSession, true);
  app.cleanup();
});

test('the floating list hides catalogued and retained subagents but keeps ordinary forks', () => {
  const app = fixture();
  const list = app.snapshots.list;
  list.byId['session-b'].parentId = 'session-a';
  list.ids.push('child-catalog');
  list.byId['child-catalog'] = { id: 'child-catalog', parentId: 'session-a', origin: 'subagent' };
  list.byId['child-retained'] = { id: 'child-retained', origin: 'subagent', retainedBy: { mainView: 1 } };
  list.byId['session-a'].retainedBy = {};
  app.statuses.set('child-catalog', { running: true });
  app.enter();
  const floating = app.overlay().children[1].props;
  assert.deepEqual(Array.from(floating.sessions, (row) => row.id), ['session-a', 'session-b']);
  assert.equal(floating.onSelectSession('child-catalog'), false);
  assert.equal(floating.renderSession('child-retained').tag, 'p');
  assert.deepEqual(app.actions, []);
  app.cleanup();
});

test('the focus list follows the live sidebar grouping, fold state, pin/order and archive filter', () => {
  const app = fixture();
  const { list, workspaces } = app.snapshots;
  workspaces.items.push({ workspaceId: 'branch', title: 'Worktree', path: 'A:/Project/branch', sessionIds: ['session-c'] });
  for (const [id, updatedAt, extra] of [
    ['session-a', 1], ['session-b', 2], ['session-c', 4], ['loose', 3], ['blank', 8, { blank: true }],
  ]) {
    if (!list.ids.includes(id)) list.ids.push(id);
    list.byId[id] = { id, title: id, updatedAt, ...list.byId[id], ...extra };
  }
  workspaces.pinnedSessionIds = ['session-a'];
  app.enter();
  const props = () => app.overlay().children[1].props;
  const ids = (rows) => Array.from(rows, (row) => row.id);
  app.snapshots.sidebarView = { groupBy: 'workspace-tree', orderBy: 'manual',
    groupExpansion: { project: true, branch: false, '': true }, sessionOrderByAccount: { project: ['session-b', 'session-a'] } };
  assert.deepEqual(Array.from(props().groups, ({ key }) => key), ['project', '']);
  const [project, ungrouped] = props().groups;
  assert.deepEqual(ids(project.sessions), ['session-a', 'session-b']);
  assert.equal(project.children[0].key, 'branch');
  assert.equal(project.children[0].expanded, false);
  assert.deepEqual(ids(ungrouped.sessions), ['loose']);
  workspaces.pinnedSessionIds = [];
  assert.deepEqual(ids(props().groups[0].sessions), ['session-b', 'session-a']);
  workspaces.archivedSessionIds = ['session-b'];
  assert.deepEqual(ids(props().groups[0].sessions), ['session-a']);
  app.snapshots.sidebarView = { ...app.snapshots.sidebarView, archivedFilter: 'only' };
  assert.deepEqual(Array.from(props().groups, ({ key }) => key), ['project']);
  assert.equal(props().groups[0].sessions[0].archived, true);
  assert.equal(props().onSelectSession('session-b'), false);
  app.snapshots.sidebarView = { ...app.snapshots.sidebarView, groupBy: 'workspace', archivedFilter: 'show' };
  assert.deepEqual(Array.from(props().groups, ({ key }) => key), ['project', 'branch', '']);
  app.snapshots.sidebarView = { ...app.snapshots.sidebarView, groupBy: 'flat', orderBy: 'updated' };
  assert.equal(props().groups, null);
  assert.deepEqual(ids(props().sessions), ['session-c', 'loose', 'session-b', 'session-a']);
  app.snapshots.sidebarHandle = { spec: { persist: 'other' }, create: () => assert.fail('unknown store touched') };
  assert.deepEqual(Array.from(props().groups, ({ key }) => key), ['project', 'branch', '']);
  app.cleanup();
});

test('focus overlay connects to both sidebar change sources only when active', () => {
  const app = fixture();
  const listener = () => {};
  app.overlay();
  const inactive = app.observed.map((subscribe) => subscribe(listener));
  assert.equal(app.snapshots.slotListener, undefined);
  assert.equal(app.snapshots.sidebarListener, undefined);
  inactive.forEach((unsubscribe) => unsubscribe?.());
  app.enter();
  app.overlay();
  const active = app.observed.map((subscribe) => subscribe(listener));
  assert.equal(app.snapshots.slotListener, listener);
  assert.equal(app.snapshots.sidebarListener, listener);
  active.forEach((unsubscribe) => unsubscribe?.());
  assert.equal(app.snapshots.slotListener, undefined);
  assert.equal(app.snapshots.sidebarListener, undefined);
  app.cleanup();
});

test('float clamps geometry and preserves a four-edge dock on resize', () => {
  const start = source.indexOf('const focusFloatingGeometry');
  const end = source.indexOf('function makeFloating', start);
  const geom = runInNewContext(source.slice(start, end) + '\nfocusFloatingGeometry');
  for (const view of [{ width: 2560, height: 1600 }, { width: 640, height: 480 }, { width: 32, height: 45 }]) {
    for (const edge of ['left', 'right', 'top', 'bottom']) {
      const dock = geom.makeDock(edge, { x: view.width / 2, y: view.height / 2 }, view);
      const r = geom.dockRect(dock, view);
      const orb = geom.undock(dock, view);
      assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.width <= view.width && r.y + r.height <= view.height);
      assert.ok(orb.x >= 0 && orb.y >= 0 && orb.x + orb.size <= view.width && orb.y + orb.size <= view.height);
      if (view.width > 72) assert.equal(geom.nearestEdge(orb, view).edge, edge);
    }
  }
  const view = { width: 800, height: 600 };
  for (const edge of ['left', 'right', 'top', 'bottom']) {
    const dock = { edge, anchor: 0.5 };
    const rect = geom.dockRect(dock, view);
    const vertical = edge === 'left' || edge === 'right';
    const cross = geom.slideDock(dock, vertical ? 500 : 0, vertical ? 0 : 500, view);
    assert.equal(cross.edge, edge);
    assert.equal(cross.anchor, dock.anchor);
    const along = geom.slideDock(dock, vertical ? 300 : 85, vertical ? 85 : 300, view);
    const moved = geom.dockRect(along, view);
    assert.equal(along.edge, edge);
    assert.equal(vertical ? moved.x : moved.y, vertical ? rect.x : rect.y);
    assert.ok(Math.abs((vertical ? moved.y - rect.y : moved.x - rect.x) - 85) < 1e-8);
    const limit = geom.dockRect(geom.slideDock(dock, 9999, 9999, view), view);
    assert.equal(vertical ? limit.y + limit.height : limit.x + limit.width, vertical ? view.height : view.width);
  }
  const center = { x: 320, y: 240 };
  assert.equal(geom.makeDock(geom.nearestEdge(center, view).edge, center, view).edge, 'top');
});
