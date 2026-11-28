import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8');
const start = source.indexOf('const focusFloatingGeometry');
const end = source.indexOf('const headerSlot', start);
function fixture() {
  const events = new Map(), timers = new Map();
  const hooks = [], effects = [];
  let cursor = 0, now = 0, nextTimer = 0;
  const window = { innerWidth: 800, innerHeight: 600, performance: { now: () => now },
    addEventListener: (key, fn) => events.set(key, fn), removeEventListener: (key) => events.delete(key),
    setTimeout: (fn, delay) => { const id = ++nextTimer; timers.set(id, { fn, at: now + delay }); return id; },
    clearTimeout: (id) => timers.delete(id) };
  const React = {
    createElement: (tag, props, ...children) => ({ tag, props, children }), Fragment: Symbol(), useId: () => 'floating',
    useRef: (value) => hooks[cursor++] ?? (hooks[cursor - 1] = { current: value }),
    useState(initial) {
      const index = cursor++;
      if (!Object.hasOwn(hooks, index)) hooks[index] = typeof initial === 'function' ? initial() : initial;
      return [hooks[index], (next) => { hooks[index] = typeof next === 'function' ? next(hooks[index]) : next; }];
    },
    useEffect(effect, deps) {
      const index = cursor++;
      const old = hooks[index];
      if (old && deps.every((dep, i) => Object.is(dep, old.deps[i]))) return;
      effects.push(() => { old?.cleanup?.(); hooks[index] = { deps, cleanup: effect() }; });
    },
  };
  const factory = runInNewContext(`${source.slice(start, end)}\nmakeFloating`, { window });
  const Floating = factory(React, () => (key) => key);
  const props = { active: true, onRestore() {}, hasActiveSession: true, sessions: [{ id: 's1', title: 'Session 1', status: 'idle' }],
    onSelectSession: (id) => id === 's1', renderSession: () => React.createElement('output', null, 'native session actions') };
  const render = () => {
    cursor = 0;
    const tree = Floating(props);
    for (const node of walk(tree)) {
      if (node.props?.ref) node.props.ref.current = { focus() {}, matches: () => false };
    }
    effects.splice(0).forEach((run) => run());
    return tree;
  };
  function walk(tree) {
    return tree && typeof tree === 'object' ? Array.isArray(tree) ? tree.flatMap(walk)
      : [tree, ...(tree.children ?? []).flatMap(walk)] : [];
  }
  const find = (predicate) => walk(render()).find(predicate);
  const part = (suffix) => find((node) => node.props?.className === `dsh-wfocus-float__${suffix}`);
  const text = (copy) => find((node) => node.tag === 'button' && node.children.includes(copy));
  const tick = (ms) => {
    const end = now + ms;
    while (true) {
      const next = [...timers].filter(([, item]) => item.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      timers.delete(next[0]);
      now = next[1].at;
      next[1].fn();
    }
    now = end;
  };
  const click = (node, detail = 1) => node.props.onClick({ detail });
  return { props, events, part, text, find, render, tick, click };
}

test('ball has no visible text; preferences and operations are separate pages', () => {
  const app = fixture();
  const { click, part, find, text } = app;
  assert.equal(part('orb').children.length, 0);
  assert.equal(part('orb').props['data-session-active'], '');
  app.props.hasActiveSession = false;
  assert.equal(part('orb').props['data-session-active'], undefined);
  click(part('orb'));
  assert.equal(part('panel').props['data-page'], 'sessions');
  assert.ok(part('session-list'));
  assert.equal(part('settings'), undefined);
  assert.equal(find((node) => node.tag === 'output'), undefined);
  click(part('session'));
  assert.equal(part('panel').props['data-page'], 'session');
  assert.equal(find((node) => node.tag === 'output').children[0], 'native session actions');
  click(text('floating.back'));
  click(part('gear'));
  assert.equal(part('panel').props['data-page'], 'settings');
  assert.equal(part('session-list'), undefined);
  const panelSlider = find((node) => node.tag === 'input' && node.props.value === 0);
  panelSlider.props.onChange({ target: { value: '40' } });
  assert.equal(part('panel').props.style['--dsh-wfocus-panel-opacity'], 0.6);
  assert.equal(find((node) => node.tag === 'input' && node.props.value === 90).props.max, 90);
  assert.doesNotMatch(source, /opacity: var\(--dsh-wfocus-panel-opacity/);
  click(part('orb'));
  assert.equal(part('panel'), undefined);
});

test('grouped view renders nested disclosure and keeps archived sessions disabled', () => {
  const { props, click, part, find } = fixture();
  const [session] = props.sessions;
  const archived = { id: 's2', title: 'Archived', archived: true };
  props.sessions = [session, archived];
  props.groups = [{ key: 'root', label: 'Workspace', expanded: true, sessions: [archived],
    children: [{ key: 'child', label: 'Nested workspace', expanded: false, sessions: [session], children: [] }] }];
  click(part('orb'));
  assert.ok(find((node) => node.tag === 'details' && node.props.key === 'root:true').props.open);
  assert.equal(find((node) => node.tag === 'details' && node.props.key === 'child:false').props.open, false);
  const archivedButton = find((node) => node.tag === 'button' && node.props.disabled);
  assert.ok(archivedButton);
  click(archivedButton);
  assert.equal(part('panel').props['data-page'], 'sessions');
  click(find((node) => node.props?.className === 'dsh-wfocus-float__session' && !node.props.disabled));
  assert.equal(part('panel').props['data-page'], 'session');
});

test('manual docking works away from an edge; dragging the capsule does not undock it', () => {
  const app = fixture();
  const { click, part, text } = app;
  // Move the free orb into the centre using its real keyboard handler.
  const key = (name) => ({ key: name, shiftKey: true, preventDefault() {}, stopPropagation() {} });
  for (let i = 0; i < 6; i++) part('orb').props.onKeyDown(key('ArrowLeft'));
  for (let i = 0; i < 4; i++) part('orb').props.onKeyDown(key('ArrowUp'));
  click(part('orb'));
  click(part('gear'));
  click(text('floating.dock'));
  const capsule = part('capsule');
  assert.equal(capsule.props['data-edge'], 'bottom');
  const initial = capsule.props.style;
  const target = { setPointerCapture() {}, hasPointerCapture: () => true, releasePointerCapture() {} };
  const evt = (x, y) => ({ pointerId: 1, isPrimary: true, button: 0, clientX: x, clientY: y, currentTarget: target });
  capsule.props.onPointerDown(evt(0, 0));
  capsule.props.onPointerMove(evt(60, -220));
  part('capsule').props.onPointerUp(evt(60, -220));
  click(part('capsule'));
  assert.equal(part('capsule').props.style.top, initial.top);
  assert.ok(Math.abs(part('capsule').props.style.left - initial.left - 60) < 1e-8);
  assert.equal(part('orb'), undefined);
  click(part('capsule'), 0);
  assert.ok(part('orb'));
});

test('idle delay and ball opacity are configurable; auto-dock replaces rather than fades the ball', () => {
  const { click, part, find, tick, events } = fixture();
  const close = () => part('panel').props.onKeyDownCapture({ key: 'Escape', nativeEvent: {}, preventDefault() {}, stopPropagation() {} });
  click(part('orb'));
  click(part('gear'));
  const delay = find((node) => node.tag === 'input' && node.props.min === 10);
  assert.equal(delay.props.max, 20);
  delay.props.onChange({ target: { value: '10' } });
  find((node) => node.tag === 'input' && node.props.value === 90).props.onChange({ target: { value: '65' } });
  close();
  close();
  assert.equal(part('orb').props.style['--dsh-wfocus-idle-opacity'], 0.35);
  tick(9999);
  assert.equal(part('orb').props['data-faded'], undefined);
  tick(1);
  assert.equal(part('orb').props['data-faded'], '');
  events.get('pointermove')();
  assert.equal(part('orb').props['data-faded'], undefined);
  click(part('orb'));
  click(part('gear'));
  find((node) => node.tag === 'select').props.onChange({ target: { value: 'dock' } });
  close();
  close();
  part('orb');
  tick(10000);
  assert.ok(part('capsule'));
});
