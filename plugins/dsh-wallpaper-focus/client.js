window.__ModuleLoader__.load({
  id: 'dsh-wallpaper-focus',
  factory(require) {
    const React = require('react');
    const { createPortal } = require('react-dom');
    const h = React.createElement;
    // Inline beside the Client factory. The fragment registers no slot or global style.
    // summary: concise, non-interactive React node; children: dashboard mounted only when open.
    // Mirror the rc.5 WorkspaceBrowser projection. Sidebar data and preferences
    // stay authoritative; this renderer never writes the sidebar's store.
    function focusSessionTree(list, workspace, view, current, toRow, t) {
      const items = workspace?.items ?? [];
      const ids = list?.ids ?? [];
      const byId = list?.byId ?? {};
      const archived = new Set(workspace?.archivedSessionIds);
      const pins = workspace?.pinnedSessionIds ?? [];
      const pinned = new Set(pins);
      const filter = view?.archivedFilter;
      const visible = (row) => row && row.origin !== 'subagent' && (!row.blank || row.id === current)
        && (filter === 'show' || archived.has(row.id) === (filter === 'only'));
      function accountRows(account, memberIds) {
        const known = [...new Set(memberIds)].filter((id) => Object.hasOwn(byId, id));
        const newest = [...known].sort((a, b) => (byId[b].updatedAt ?? 0) - (byId[a].updatedAt ?? 0) || (a < b ? -1 : 1));
        const manual = view?.sessionOrderByAccount;
        let order = newest;
        if (view?.orderBy === 'manual') {
          const members = new Set(known);
          const saved = manual && Object.hasOwn(manual, account) && Array.isArray(manual[account]) ? manual[account] : [];
          const kept = new Set(saved.filter((id) => members.has(id)));
          const newPins = pins.filter((id) => members.has(id) && !kept.has(id) && !archived.has(id));
          const added = new Set(newPins);
          const rest = newest.filter((id) => !kept.has(id) && !added.has(id));
          order = [...newPins, ...kept, ...rest.filter((id) => !archived.has(id)), ...rest.filter((id) => archived.has(id))];
        }
        const sections = [[], [], []];
        for (const id of order) {
          const row = byId[id];
          if (!visible(row)) continue;
          const isArchived = archived.has(id);
          const isPinned = !isArchived && pinned.has(id);
          sections[row.blank ? 0 : isPinned ? 1 : 2].push(toRow(row, isArchived, isPinned));
        }
        return sections.flat();
      }
      if (view?.groupBy === 'flat') return { groups: null, sessions: accountRows('__flat_session_order__', ids) };
      const parents = new Map();
      if (view?.groupBy === 'workspace-tree') {
        const paths = items.map(({ workspaceId, path }) => [workspaceId, path && (
          /^[A-Za-z]:[/\\]/.test(path) || path.startsWith('\\\\') ? path.replaceAll('\\', '/') : path
        ).replace(/\/+$/, '')]);
        for (const [key, path] of paths) {
          if (path === undefined) continue;
          let length = -1;
          for (const [parent, ancestor] of paths) {
            if (ancestor !== undefined && ancestor.length > length && path !== ancestor && path.startsWith(`${ancestor}/`)) {
              parents.set(key, parent);
              length = ancestor.length;
            }
          }
        }
      }
      const accounts = items.flatMap(({ workspaceId, path, title, sessionIds }) => workspaceId === undefined ? [] : [{
        key: workspaceId, label: title === 'default-workspace' ? t('floating.defaultWorkspace') : title || path,
        ids: sessionIds,
      }]);
      const accounted = new Set(accounts.flatMap((group) => group.ids));
      const loose = ids.filter((id) => !accounted.has(id));
      if (loose.length) accounts.push({ key: '', label: t('floating.ungrouped'), ids: loose });
      const currentGroup = accounts.find((entry) => entry.ids.includes(current))?.key;
      const parentKeys = new Set(parents.values());
      const expansion = view?.groupExpansion ?? {};
      const indexed = new Map();
      for (const account of accounts) {
        const { key, label } = account;
        const sessions = accountRows(key, account.ids);
        if (!sessions.length && (key === '' || filter === 'only')) continue;
        const expanded = Object.hasOwn(expansion, key) ? expansion[key] === true : parentKeys.has(key) || key === currentGroup;
        indexed.set(key, { key, label, sessions, expanded, children: [] });
      }
      const groups = [];
      for (const group of indexed.values()) {
        let parent = parents.get(group.key);
        while (parent !== undefined && !indexed.has(parent)) parent = parents.get(parent);
        (indexed.get(parent)?.children ?? groups).push(group);
      }
      return { groups, sessions: [...indexed.values()].flatMap((group) => group.sessions) };
    }

    const focusFloatingGeometry = (() => {
      const ORB = 72;
      const CAPSULE_SHORT = 24;
      const CAPSULE_LONG = 76;
      const clamp = (value, max) => Math.min(Math.max(0, value), Math.max(0, max));

      function placeOrb(point, view) {
        const size = Math.min(ORB, view.width, view.height);
        const start = point ?? { x: view.width - size - 28, y: view.height - size - 56 };
        return { x: clamp(start.x, view.width - size), y: clamp(start.y, view.height - size), size };
      }

      function nearestEdge(point, view) {
        const { x, y, size } = placeOrb(point, view);
        // Distance from the orb's bounding box to each viewport edge. Ties are stable.
        const edges = [['left', x], ['right', view.width - x - size], ['top', y], ['bottom', view.height - y - size]];
        const [edge, distance] = edges.reduce((a, b) => b[1] < a[1] ? b : a);
        return { edge, distance };
      }

      function dockRect(dock, view) {
        const vertical = dock.edge === 'left' || dock.edge === 'right';
        const width = Math.min(view.width, vertical ? CAPSULE_SHORT : CAPSULE_LONG);
        const height = Math.min(view.height, vertical ? CAPSULE_LONG : CAPSULE_SHORT);
        return {
          x: vertical ? (dock.edge === 'left' ? 0 : view.width - width) : clamp(dock.anchor * view.width - width / 2, view.width - width),
          y: vertical ? clamp(dock.anchor * view.height - height / 2, view.height - height) : (dock.edge === 'top' ? 0 : view.height - height),
          width, height,
        };
      }

      function makeDock(edge, point, view) {
        const { x, y, size } = placeOrb(point, view);
        return { edge, anchor: edge === 'left' || edge === 'right'
          ? (y + size / 2) / Math.max(1, view.height)
          : (x + size / 2) / Math.max(1, view.width) };
      }

      function undock(dock, view) {
        const { x, y, width, height } = dockRect(dock, view);
        const size = Math.min(ORB, view.width, view.height);
        const vertical = dock.edge === 'left' || dock.edge === 'right';
        return placeOrb({
          x: vertical ? (dock.edge === 'left' ? 0 : view.width - size) : x + (width - size) / 2,
          y: vertical ? y + (height - size) / 2 : (dock.edge === 'top' ? 0 : view.height - size),
        }, view);
      }

      function panelRect(orb, view) {
        const gap = Math.min(12, view.width / 4, view.height / 4);
        const width = Math.min(440, view.width - 2 * gap);
        const maxHeight = Math.min(560, view.height - 2 * gap);
        const right = orb.x + orb.size + gap;
        const left = orb.x - width - gap;
        if (right + width <= view.width - gap || left >= gap) {
          const x = right + width <= view.width - gap ? right : left;
          return { x, y: Math.max(gap, Math.min(orb.y, view.height - maxHeight - gap)), width, maxHeight };
        }
        // In a narrow viewport, leave the ball reachable above or below the panel.
        const below = view.height - orb.y - orb.size - 2 * gap;
        const above = orb.y - 2 * gap;
        const x = gap + clamp(orb.x + orb.size / 2 - width / 2 - gap, view.width - 2 * gap - width);
        if (Math.max(above, below) >= 80) {
          const height = Math.min(maxHeight, Math.max(above, below));
          return { x, y: below >= above ? orb.y + orb.size + gap : orb.y - gap - height, width, maxHeight: height };
        }
        return { x, y: gap, width, maxHeight };
      }

      function slideDock(dock, dx, dy, view) {
        const vertical = dock.edge === 'left' || dock.edge === 'right';
        const delta = vertical ? dy : dx;
        if (!delta) return dock;
        const rect = dockRect(dock, view);
        const extent = vertical ? view.height : view.width;
        const length = vertical ? rect.height : rect.width;
        const offset = vertical ? rect.y : rect.x;
        return { edge: dock.edge, anchor: (clamp(offset + delta, extent - length) + length / 2) / Math.max(1, extent) };
      }

      return { placeOrb, nearestEdge, dockRect, makeDock, slideDock, undock, panelRect };
    })();

    function makeFloating(React, useT) {
      const h = React.createElement;
      const { useEffect, useId, useRef, useState } = React;
      const geo = focusFloatingGeometry;
      const prefix = 'dsh-wfocus-float';
      const cx = (part) => `${prefix}__${part}`;
      const viewport = () => ({ width: window.innerWidth, height: window.innerHeight });
      const pos = (rect) => ({ left: rect.x, top: rect.y });
      const directions = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

      return function Floating({ active, onRestore, hasActiveSession, sessions = [], groups = null, onSelectSession, renderSession }) {
        const t = useT();
        const uid = useId();
        const [view, setView] = useState(viewport);
        const [point, setPoint] = useState(null);
        const [behavior, setBehavior] = useState('fade');
        const [idleSeconds, setIdleSeconds] = useState(15);
        const [ballTransparency, setBallTransparency] = useState(90);
        const [panelTransparency, setPanelTransparency] = useState(0);
        const [page, setPage] = useState(null);
        const [selection, setSelection] = useState(null);
        const [selectionFailed, setSelectionFailed] = useState(false);
        const [dock, setDock] = useState(null);
        const [idle, setIdle] = useState(false);
        const [dragging, setDragging] = useState(false);
        const orbRef = useRef(null);
        const capsuleRef = useRef(null);
        const headingRef = useRef(null);
        const focusNext = useRef(null);
        const gesture = useRef(null);
        const suppressClick = useRef(false);
        const orb = geo.placeOrb(point, view);
        const idleMs = idleSeconds * 1000;

        useEffect(() => {
          if (!active) {
            setPage(null);
            setSelection(null);
            setSelectionFailed(false);
            setDock(null);
            setIdle(false);
            setDragging(false);
            focusNext.current = null;
            gesture.current = null;
            suppressClick.current = false;
            return;
          }
          const resize = () => {
            const next = viewport();
            setView(next);
            setPoint((previous) => previous == null ? null : geo.placeOrb(previous, next));
          };
          resize();
          window.addEventListener('resize', resize);
          return () => window.removeEventListener('resize', resize);
        }, [active]);

        useEffect(() => {
          const refs = { orb: orbRef, capsule: capsuleRef, heading: headingRef };
          const target = refs[focusNext.current]?.current;
          if (target) {
            focusNext.current = null;
            target.focus({ preventScroll: true });
          }
        }, [active, page, dock]);

        useEffect(() => {
          setIdle(false);
          if (!active || page || dock || dragging || behavior === 'off') return;
          let last = window.performance.now();
          let timer = 0;
          let faded = false;
          const events = ['pointermove', 'pointerdown', 'keydown', 'wheel', 'focusin'];
          const options = { capture: true, passive: true };
          const activity = () => {
            last = window.performance.now();
            if (faded) {
              faded = false;
              setIdle(false);
            }
            if (!timer) timer = window.setTimeout(check, idleMs);
          };
          function check() {
            timer = 0;
            const remaining = idleMs - (window.performance.now() - last);
            if (remaining > 0) timer = window.setTimeout(check, remaining);
            else if (gesture.current || orbRef.current?.matches(':focus-visible')) timer = window.setTimeout(check, idleMs);
            else if (behavior === 'fade') {
              faded = true;
              setIdle(true);
            } else {
              setDock(geo.makeDock(geo.nearestEdge(point, view).edge, point, view));
            }
          }
          for (const event of events) window.addEventListener(event, activity, options);
          timer = window.setTimeout(check, idleMs);
          return () => {
            window.clearTimeout(timer);
            for (const event of events) window.removeEventListener(event, activity, options);
          };
        }, [active, behavior, dock, dragging, idleMs, page, point, view]);

        if (!active) return null;

        function show(next) {
          focusNext.current = next ? 'heading' : 'orb';
          setPage(next);
          setSelectionFailed(false);
          if (next !== 'session') setSelection(null);
        }

        function manualDock() {
          show(null);
          focusNext.current = 'capsule';
          setDock(geo.makeDock(geo.nearestEdge(orb, view).edge, orb, view));
        }

        function activateControl(event) {
          if (suppressClick.current && event.detail !== 0) {
            suppressClick.current = false;
            return;
          }
          if (!dock) show(page ? null : 'sessions');
          else {
            focusNext.current = 'orb';
            setPoint(geo.undock(dock, view));
            setDock(null);
          }
        }

        function endDrag(event, cancelled) {
          const start = gesture.current;
          if (!start || start.id !== event.pointerId) return;
          gesture.current = null;
          suppressClick.current = start.moved || cancelled;
          if (cancelled && start.moved) {
            if (start.dock) setDock(start.dock);
            else setPoint(geo.placeOrb(start.orb, view));
          }
          if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
          setDragging(false);
        }

        const controlHandlers = {
          onPointerDown(event) {
            if (!event.isPrimary || event.button !== 0 || gesture.current) return;
            suppressClick.current = false;
            gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, orb, dock, moved: false };
            event.currentTarget.setPointerCapture(event.pointerId);
          },
          onPointerMove(event) {
            const start = gesture.current;
            if (!start || start.id !== event.pointerId) return;
            const dx = event.clientX - start.x;
            const dy = event.clientY - start.y;
            if (!start.moved && Math.hypot(dx, dy) < 5) return;
            if (!start.moved) {
              start.moved = true;
              setDragging(true);
            }
            if (start.dock) setDock(geo.slideDock(start.dock, dx, dy, view));
            else setPoint(geo.placeOrb({ x: start.orb.x + dx, y: start.orb.y + dy }, view));
          },
          onPointerUp: (event) => endDrag(event, false),
          onPointerCancel: (event) => endDrag(event, true),
          onLostPointerCapture: (event) => endDrag(event, true),
          onKeyDown(event) {
            if (!Object.hasOwn(directions, event.key) || event.altKey || event.ctrlKey || event.metaKey || gesture.current) return;
            event.preventDefault();
            event.stopPropagation();
            const [dx, dy] = directions[event.key];
            const step = event.shiftKey ? 48 : 16;
            if (dock) setDock((previous) => previous && geo.slideDock(previous, dx * step, dy * step, view));
            else setPoint((previous) => {
              const from = geo.placeOrb(previous, view);
              return geo.placeOrb({ x: from.x + dx * step, y: from.y + dy * step }, view);
            });
          },
          onClick: activateControl,
        };

        function button(key, onClick) {
          return h('button', { type: 'button', className: cx('button'), onClick }, t(key));
        }

        function range(key, value, setValue, min, max, unit) {
          return h('label', { className: cx('range') }, h('span', null, `${t(key)} · ${value}${unit}`),
            h('input', { type: 'range', min, max, value, onChange: (event) => setValue(Number(event.target.value)) }));
        }

        function renderRows(rows) {
          if (!rows.length) return null;
          return h('ul', { className: cx('session-list') }, rows.map((item) => h('li', { key: item.id },
            h('button', {
              type: 'button', className: cx('session'), disabled: item.archived,
              'aria-current': item.current ? 'true' : undefined,
              onClick: () => {
                if (item.archived) return;
                if (!onSelectSession(item.id)) return setSelectionFailed(true);
                setSelection(item.id);
                show('session');
              },
            }, h('span', { className: cx('session-title') }, item.pinned
              ? h('span', { 'aria-label': t('floating.pinned'), role: 'img' }, '📌 ') : null, item.title),
            h('span', { className: cx('badge') }, item.archived ? t('floating.archived') : item.status)))));
        }
        function renderGroup(group) {
          // Native disclosure may be explored locally until the sidebar's
          // persisted expansion changes or the floating list is reopened.
          return h('details', { key: `${group.key}:${group.expanded}`, open: group.expanded, className: cx('group') },
            h('summary', { className: cx('group-header') }, group.label,
              h('span', { className: cx('meta') }, ` · ${group.sessions.length}`)),
            h('div', { className: cx('group-contents') }, group.children.map(renderGroup), renderRows(group.sessions)));
        }

        let control;
        if (dock) {
          const rect = geo.dockRect(dock, view);
          control = h('button', {
            type: 'button', ref: capsuleRef, className: cx('capsule'), 'data-edge': dock.edge,
            'data-dragging': dragging ? '' : undefined,
            style: { ...pos(rect), width: rect.width, height: rect.height },
            title: t('floating.undock'), 'aria-label': t('floating.undock'), ...controlHandlers,
          });
        } else if (page) {
          const rect = geo.panelRect(orb, view);
          const row = sessions.find((item) => item.id === selection);
          const title = page === 'settings' ? t('floating.settings')
            : page === 'session' ? row?.title ?? t('floating.title') : t('floating.title');
          let content;
          if (page === 'settings') {
            content = h('div', { className: cx('settings') },
              range('floating.panelTransparency', panelTransparency, setPanelTransparency, 0, 90, '%'),
              h('label', { className: cx('range') }, t('floating.idleBehavior'), h('select', {
                value: behavior, onChange: (event) => setBehavior(event.target.value),
              }, ['fade', 'dock', 'off'].map((value) => h('option', { value, key: value }, t(`floating.${value}`))))),
              behavior !== 'off' ? range('floating.idleSeconds', idleSeconds, setIdleSeconds, 10, 20, t('floating.seconds')) : null,
              behavior === 'fade' ? range('floating.ballTransparency', ballTransparency, setBallTransparency, 0, 90, '%') : null,
              button('floating.dock', manualDock));
          } else if (page === 'session') {
            content = row ? renderSession(row.id) : h('p', { className: cx('empty') }, t('floating.selectionUnavailable'));
          } else {
            content = h(React.Fragment, null,
              selectionFailed ? h('p', { role: 'status', className: cx('empty') }, t('floating.selectionUnavailable')) : null,
              (groups ? groups.length : sessions.length)
                ? groups ? groups.map(renderGroup) : renderRows(sessions)
                : h('p', { className: cx('empty') }, t('noSession')));
          }
          control = h('section', {
            className: cx('panel'), 'aria-labelledby': `${uid}-title`, 'data-page': page,
            style: { ...pos(rect), width: rect.width, maxHeight: rect.maxHeight,
              '--dsh-wfocus-panel-opacity': (100 - panelTransparency) / 100 },
            onKeyDownCapture(event) {
              const inApproval = event.target?.closest?.('[data-approval-key]');
              const escape = event.key === 'Escape';
              if (inApproval && (escape || (event.key === 'Enter'
                && !event.target.closest('button, a[href], [role="button"]')))
                && (event.nativeEvent.isComposing || !escape)) {
                event.stopPropagation();
                return;
              }
              if (event.defaultPrevented || event.nativeEvent.isComposing || !escape) return;
              event.preventDefault();
              event.stopPropagation();
              show(page === 'sessions' ? null : 'sessions');
            },
          }, h('header', { className: cx('header') },
            page !== 'sessions' ? button('floating.back', () => show('sessions')) : null,
            h('h2', { id: `${uid}-title`, ref: headingRef, tabIndex: -1, className: cx('title') }, title),
            page === 'sessions' ? h('button', { type: 'button', className: cx('gear'), onClick: () => show('settings'),
              title: t('floating.settings'), 'aria-label': t('floating.settings') },
            h('svg', { width: 17, height: 17, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6,
              'aria-hidden': true }, h('path', { d: 'M10 3h4l.7 2.6 2 .9 2.5-1.1 2 3.5-2 1.8v2.6l2 1.8-2 3.5-2.5-1.1-2 .9L14 21h-4l-.7-2.6-2-.9-2.5 1.1-2-3.5 2-1.8v-2.6l-2-1.8 2-3.5 2.5 1.1 2-.9z' }),
            h('circle', { cx: 12, cy: 12, r: 3 }))) : null,
            page === 'sessions' ? button('floating.restore', onRestore) : null),
          h('div', { className: `${cx('scroll')} ${cx('dashboard')}` }, content));
        }
        const ballLabel = t(page ? 'floating.collapse' : 'floating.open');
        const ball = dock ? null : h(React.Fragment, null,
          h('span', { id: `${uid}-move`, className: cx('sr-only') }, t('floating.moveHint')),
          h('button', {
            type: 'button', ref: orbRef, className: cx('orb'),
            style: { ...pos(orb), width: orb.size, height: orb.size,
              '--dsh-wfocus-idle-opacity': (100 - ballTransparency) / 100 },
            'aria-expanded': !!page, 'aria-label': ballLabel, 'aria-describedby': `${uid}-move`,
            title: ballLabel, 'data-session-active': hasActiveSession ? '' : undefined,
            'data-faded': behavior === 'fade' && idle && !page ? '' : undefined, 'data-dragging': dragging ? '' : undefined,
            ...controlHandlers,
          }));
        return h('div', { className: prefix }, h('style', null, floatingCss), ball, control);
      };
    }

    const floatingCss = `
    .dsh-wfocus-float {
      --dsh-wfocus-float-bg: var(--dsw-alias-bg-layer-1, Canvas);
      --dsh-wfocus-float-text: var(--dsw-alias-text-1, CanvasText);
      --dsh-wfocus-float-muted: var(--dsw-alias-text-2, CanvasText);
      --dsh-wfocus-float-border: var(--dsw-alias-border-1, currentColor);
      --dsh-wfocus-float-shadow: 0 8px 28px color-mix(in srgb, var(--dsh-wfocus-float-text) 18%, transparent);
      position: fixed; inset: 0; z-index: 2147483647; pointer-events: none;
      color: var(--dsh-wfocus-float-text); font: inherit;
    }
    .dsh-wfocus-float *, .dsh-wfocus-float *::before { box-sizing: border-box; }
    .dsh-wfocus-float__orb, .dsh-wfocus-float__capsule, .dsh-wfocus-float__panel {
      position: absolute; pointer-events: auto; -webkit-app-region: no-drag;
      color: var(--dsh-wfocus-float-text); font: inherit;
    }
    .dsh-wfocus-float__orb, .dsh-wfocus-float__capsule {
      appearance: none; padding: 0; transition: opacity 160ms ease;
    }
    .dsh-wfocus-float__orb {
      display: block; z-index: 1; border: 0; border-radius: 50%;
      background: radial-gradient(ellipse at 27% 18%, #f2f5ff75, transparent 55%),
        radial-gradient(ellipse at 78% 91%, #b9c9e352, transparent 60%),
        linear-gradient(145deg, #a7afb286, #7279839c 65%, #404753a0);
      box-shadow: inset 0 2px 5px #f3f7ff60, inset 0 -4px 12px #161d2e55, 0 7px 22px #0006;
      backdrop-filter: blur(11px) saturate(.76);
      cursor: grab; touch-action: none; user-select: none;
    }
    .dsh-wfocus-float__orb::before, .dsh-wfocus-float__orb::after {
      position: absolute; pointer-events: none; content: ''; border-radius: inherit;
    }
    .dsh-wfocus-float__orb::before {
      inset: 4px; background: linear-gradient(153deg, #fff5, transparent 37%, #fff0 71%, #dce8ff2e);
    }
    .dsh-wfocus-float__orb::after {
      inset: 0; border: 1.5px solid #62baff;
      box-shadow: inset 0 0 7px #65baff6e, 0 0 8px #268bff99, 0 0 17px #307eff40;
      opacity: .76;
    }
    .dsh-wfocus-float__orb[data-session-active]::after { animation: dsh-wfocus-blue-ring 3.6s ease-in-out infinite; }
    @keyframes dsh-wfocus-blue-ring { 0%, 100% { opacity: .57; } 50% { opacity: 1; } }
    .dsh-wfocus-float__orb[data-faded] { opacity: var(--dsh-wfocus-idle-opacity, .1); }
    .dsh-wfocus-float__capsule { opacity: .2; }
    .dsh-wfocus-float__orb[data-faded]:is(:focus-visible, [data-dragging]),
    .dsh-wfocus-float__capsule:is(:hover, :focus-visible) { opacity: 1; }
    .dsh-wfocus-float__orb[data-dragging], .dsh-wfocus-float__capsule[data-dragging] { cursor: grabbing; }
    .dsh-wfocus-float__capsule {
      display: grid; place-items: center; background: transparent; border: 0; cursor: grab;
      touch-action: none; user-select: none;
    }
    .dsh-wfocus-float__capsule::before {
      content: ''; width: max(0px, calc(100% - 8px)); height: max(0px, calc(100% - 8px)); border-radius: 999px;
      background: var(--dsh-wfocus-float-bg); border: 1px solid var(--dsh-wfocus-float-text);
      box-shadow: var(--dsh-wfocus-float-shadow);
    }
    .dsh-wfocus-float__orb:focus-visible, .dsh-wfocus-float__capsule:focus-visible {
      outline: 2px solid var(--dsh-wfocus-float-text); outline-offset: -3px;
    }
    .dsh-wfocus-float__panel {
      min-width: 0; overflow: auto; overscroll-behavior: contain; border-radius: 14px;
      background: var(--dsh-wfocus-float-bg);
      background: color-mix(in srgb, var(--dsh-wfocus-float-bg) calc(100% * var(--dsh-wfocus-panel-opacity, 1)), transparent);
      border: 1px solid var(--dsh-wfocus-float-border);
      box-shadow: var(--dsh-wfocus-float-shadow);
    }
    .dsh-wfocus-float__header {
      display: flex; align-items: center; flex-wrap: wrap; gap: 6px; padding: 10px 12px;
      border-bottom: 1px solid var(--dsh-wfocus-float-border);
    }
    .dsh-wfocus-float__title { flex: 1; min-width: 60px; margin: 0; font-size: 16px; line-height: 1.35; overflow-wrap: anywhere; }
    .dsh-wfocus-float__gear {
      display: grid; place-items: center; color: inherit; background: none;
      border: 1px solid var(--dsh-wfocus-float-border); border-radius: 6px;
      width: 30px; height: 30px; padding: 0; cursor: pointer;
    }
    .dsh-wfocus-float__scroll { padding: 10px 12px; }
    .dsh-wfocus-float__settings { display: grid; gap: 12px; min-width: 0; }
    .dsh-wfocus-float__range { display: grid; gap: 3px; }
    .dsh-wfocus-float__range input[type=range] { width: 100%; accent-color: #55a9ff; }
    .dsh-wfocus-float__dashboard, .dsh-wfocus-float__session-list { display: grid; gap: 8px; min-width: 0; }
    .dsh-wfocus-float__session, .dsh-wfocus-float__composer {
      display: grid; gap: 6px; min-width: 0; padding: 8px; border-radius: 8px;
      border: 1px solid var(--dsh-wfocus-float-border); overflow-wrap: anywhere;
    }
    .dsh-wfocus-float__session-list { list-style: none; margin: 0; padding: 0; }
    .dsh-wfocus-float__group { min-width: 0; }
    .dsh-wfocus-float__group-header { padding: 5px 7px; cursor: pointer; overflow-wrap: anywhere; font-weight: 600; }
    .dsh-wfocus-float__group-header:focus-visible { outline: 2px solid currentColor; outline-offset: -2px; }
    .dsh-wfocus-float__group-contents { display: grid; gap: 6px; padding-inline-start: 8px; border-inline-start: 1px solid var(--dsh-wfocus-float-border); }
    .dsh-wfocus-float__session[aria-current=true] { border-color: #55a9ff; }
    .dsh-wfocus-float__dashboard button.dsh-wfocus-float__session {
      width: 100%; grid-template-columns: minmax(0, 1fr) auto; align-items: center; padding: 8px; text-align: start;
    }
    .dsh-wfocus-float__session:hover, .dsh-wfocus-float__gear:hover { filter: brightness(1.16); }
    .dsh-wfocus-float__session-title { margin: 0; min-width: 0; overflow-wrap: anywhere; font-weight: 600; }
    .dsh-wfocus-float__meta, .dsh-wfocus-float__empty { font-size: 12px; color: var(--dsh-wfocus-float-muted); }
    .dsh-wfocus-float__badge {
      display: inline-block; max-width: 100%; padding: 1px 5px; border-radius: 999px;
      border: 1px solid var(--dsh-wfocus-float-border); font-size: 11px;
    }
    .dsh-wfocus-float__actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
    .dsh-wfocus-float__button, .dsh-wfocus-float__settings select,
    .dsh-wfocus-float__dashboard :is(button, select, input:not([type=checkbox]):not([type=radio]), textarea) {
      min-width: 0; max-width: 100%; min-height: 28px; padding: 3px 7px;
      color: inherit; font: inherit; background: var(--dsh-wfocus-float-bg);
      border: 1px solid var(--dsh-wfocus-float-border); border-radius: 6px;
    }
    .dsh-wfocus-float__button, .dsh-wfocus-float__dashboard button { cursor: pointer; overflow-wrap: anywhere; }
    .dsh-wfocus-float__dashboard button:disabled { opacity: .55; cursor: default; }
    .dsh-wfocus-float__dashboard textarea { display: block; width: 100%; min-height: 54px; resize: vertical; }
    .dsh-wfocus-float__panel :is(button, select, input, textarea):focus-visible {
      outline: 2px solid var(--dsh-wfocus-float-text); outline-offset: 1px;
    }
    .dsh-wfocus-float__sr-only {
      position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
      overflow: hidden; clip-path: inset(50%); white-space: nowrap;
    }
    @media (prefers-reduced-motion: reduce) {
      .dsh-wfocus-float__orb, .dsh-wfocus-float__capsule { transition: none; }
      .dsh-wfocus-float__orb[data-session-active]::after { animation: none; }
    }
    `;
    const id = 'dsh-wallpaper-focus';
    const headerSlot = 'conversation.session.header.utilities';
    const overlaySlot = 'shell.overlay';
    const actionFactory = `${id}.session-actions`;
    const modeAttribute = 'data-dsh-wallpaper-focus';
    const exitSelector = '[data-dsh-wallpaper-focus-exit]';
    const portalSelector = '[data-dsh-wallpaper-focus-portal]';
    const mode = `body[${modeAttribute}]`;
    const wallpaperMode = `${mode}[data-we-wallpaper="on"]`;
    // Wallpaper Engine 1.4.3: compat web iframe, or the web (not scene) live renderer.
    const webFrame = ':is(iframe.we-iframe:not(.we-live-iframe), iframe.we-live-iframe[src^="/wallpaper-engine/scene-live/index.html?type=web&"])';
    const layer = `${wallpaperMode} > #dsh-wallpaper-engine-layer.we-layer`;
    const css = `
      ${mode} { background: var(--dsw-alias-bg-base, Canvas) !important; }
      ${wallpaperMode} { background: transparent !important; }
      ${mode} > :not(#dsh-wallpaper-engine-layer.we-layer):not(${exitSelector}):not(${portalSelector}),
      ${mode} > [data-windows-menu] { display: none !important; }
      ${portalSelector} {
        position: fixed; inset: 0; z-index: 2147483646; pointer-events: none;
      }
      ${portalSelector} > .dsh-wfocus-caption {
        position: absolute; pointer-events: auto; -webkit-app-region: no-drag;
        transform: translateY(-50%);
      }
      ${layer}:has(> ${webFrame}) { z-index: 0 !important; }
      ${layer} > ${webFrame} { pointer-events: auto !important; }
      ${mode} > ${exitSelector} {
        position: fixed; bottom: 0; left: 0; width: 16px; height: 16px;
        z-index: 2147483647; pointer-events: auto; -webkit-app-region: no-drag;
      }
      ${mode} > ${exitSelector} > button {
        position: absolute; bottom: 0; left: 0; white-space: nowrap;
        visibility: hidden; opacity: 0; pointer-events: none; cursor: pointer;
        padding: 6px 10px; border: 1px solid var(--dsw-alias-border-1, currentColor); border-radius: 6px;
        background: var(--dsw-alias-bg-layer-1, Canvas); color: var(--dsw-alias-text-1, CanvasText);
      }
      ${mode} > ${exitSelector}:hover > button { visibility: visible; opacity: 1; pointer-events: auto; }
    `;

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const t = ctx.locale.bind(id);
        ctx.effect(() => ctx.locale.register(id, 'en', {
          enter: 'View wallpaper / hide interface', exit: 'Show DSH interface (Esc)',
          noSession: 'No active conversation', untitled: 'Untitled conversation', running: 'Running',
          waiting: 'Needs your input', idle: 'Idle', ended: 'Finished · unread', unknown: 'Status unavailable',
          lastEnded: 'Latest turn ended', approval: 'Approval required', otherInteraction: 'Restore DSH to answer this request.',
          input: 'Message or /command', send: 'Send via DSH',
          sendUnavailable: 'This conversation cannot accept a message here. Check its draft or status in DSH.',
          notSent: 'The conversation changed. Nothing was sent.', handedOff: 'Submitted to the DSH composer.',
          'floating.title': 'Sessions', 'floating.open': 'Open focus dashboard', 'floating.collapse': 'Collapse focus dashboard',
          'floating.moveHint': 'Drag or use arrow keys to move. Press Enter to open.', 'floating.settings': 'Settings',
          'floating.back': 'Back to sessions', 'floating.panelTransparency': 'Open-window transparency',
          'floating.ballTransparency': 'Idle ball transparency', 'floating.idleBehavior': 'When the ball is idle',
          'floating.idleSeconds': 'Idle delay', 'floating.seconds': ' s',
          'floating.fade': 'Fade the ball', 'floating.dock': 'Hide at the nearest edge', 'floating.off': 'Do nothing',
          'floating.undock': 'Restore floating ball; drag to move along the edge', 'floating.restore': 'Show DSH interface',
          'floating.selectionUnavailable': 'This session is unavailable.', 'floating.connecting': 'Connecting to session…',
          'floating.defaultWorkspace': 'Default workspace', 'floating.ungrouped': 'Ungrouped',
          'floating.newSession': 'New session', 'floating.pinned': 'Pinned', 'floating.archived': 'Archived',
        }));
        ctx.effect(() => ctx.locale.register(id, 'zh', {
          enter: '只看壁纸／收起界面', exit: '恢复 DSH 界面（Esc）',
          noSession: '没有活跃会话', untitled: '未命名会话', running: '运行中',
          waiting: '待你处理', idle: '空闲', ended: '已结束 · 未读', unknown: '状态待同步',
          lastEnded: '最近一轮已结束', approval: '需要批准', otherInteraction: '请恢复 DSH 界面处理这项请求。',
          input: '输入消息或 / 命令', send: '通过 DSH 发送',
          sendUnavailable: '当前无法从浮窗发送，请在原会话中检查权限、草稿或会话状态。',
          notSent: '会话状态已变化，未发送。', handedOff: '已交给 DSH 输入框处理。',
          'floating.title': '会话列表', 'floating.open': '展开专注控制台', 'floating.collapse': '收起专注控制台',
          'floating.moveHint': '拖拽或使用方向键移动，按 Enter 展开。', 'floating.settings': '设置',
          'floating.back': '返回列表', 'floating.panelTransparency': '展开窗口透明度',
          'floating.ballTransparency': '闲置悬浮球透明度', 'floating.idleBehavior': '悬浮球闲置时',
          'floating.idleSeconds': '闲置时间', 'floating.seconds': ' 秒',
          'floating.fade': '悬浮球变透明', 'floating.dock': '吸附最近边缘并隐藏', 'floating.off': '不处理',
          'floating.undock': '点击恢复悬浮球，拖动可沿边缘移动', 'floating.restore': '返回 DSH 界面',
          'floating.selectionUnavailable': '该会话暂不可用。', 'floating.connecting': '正在连接会话…',
          'floating.defaultWorkspace': '默认工作区', 'floating.ungrouped': '未分组',
          'floating.newSession': '新会话', 'floating.pinned': '已置顶', 'floating.archived': '已归档',
        }));

        const body = document.body;
        const root = document.documentElement;
        const subscribeLocale = (read) => ctx.locale.subscribe(read);
        const localeSnapshot = () => ctx.locale.getSnapshot();
        const useT = () => { React.useSyncExternalStore(subscribeLocale, localeSnapshot); return t; };
        const modeReaders = new Set();
        const subscribeMode = (read) => { modeReaders.add(read); return () => { modeReaders.delete(read); }; };
        const modeSnapshot = () => exit !== null;
        const notifyMode = () => { for (const read of modeReaders) read(); };
        let exit = null;
        let portal;
        let previousFocus = null;
        let ownsFullscreen = false;
        let fullscreenTransition = false;

        function releaseFullscreen() {
          if (document.fullscreenElement !== root) return;
          fullscreenTransition = true;
          void document.exitFullscreen().catch(() => {}).finally(() => { fullscreenTransition = false; });
        }

        function onFullscreenChange() {
          if (!ownsFullscreen || document.fullscreenElement) return;
          // The system can consume Escape itself, even when a wallpaper iframe owns focus.
          ownsFullscreen = false;
          leave();
        }

        function onKey(event) {
          if (!exit || event.key !== 'Escape' || event.isComposing
            || event.target?.closest?.('.dsh-wfocus-float__panel')) return;
          event.preventDefault();
          event.stopImmediatePropagation();
          leave();
        }

        function leave() {
          if (!exit) return;
          body.removeAttribute(modeAttribute);
          window.removeEventListener('keydown', onKey, true);
          exit.remove();
          exit = null;
          notifyMode();
          if (ownsFullscreen) {
            ownsFullscreen = false;
            releaseFullscreen();
          }
          if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
          previousFocus = null;
        }

        function enter(event) {
          if (exit || fullscreenTransition) return;
          previousFocus = event.currentTarget;
          exit = document.createElement('div');
          exit.setAttribute('data-dsh-wallpaper-focus-exit', '');
          const button = document.createElement('button');
          button.type = 'button';
          button.textContent = t('exit');
          // Clicks elsewhere belong to the wallpaper. This separate control also works when
          // the sandboxed wallpaper iframe owns keyboard focus and the parent cannot see Esc.
          button.onclick = (click) => { click.stopPropagation(); leave(); };
          exit.append(button);
          body.append(exit);
          body.setAttribute(modeAttribute, '');
          notifyMode();
          window.addEventListener('keydown', onKey, true);
          // The native Windows caption is outside the DOM. Use the existing desktop
          // fullscreen behavior rather than altering the host or its window settings.
          if (!root.hasAttribute('data-windows-titlebar') || !document.fullscreenEnabled
            || document.fullscreenElement || root.dataset.fullscreen === 'true') return;
          fullscreenTransition = true;
          void root.requestFullscreen({ navigationUI: 'hide' }).then(() => {
            fullscreenTransition = false;
            if (document.fullscreenElement !== root) return;
            if (exit) ownsFullscreen = true;
            else releaseFullscreen();
          }, () => { fullscreenTransition = false; });
        }

        ctx.effect(() => {
          const style = document.createElement('style');
          style.textContent = css;
          document.head.append(style);
          portal = document.createElement('div');
          portal.setAttribute('data-dsh-wallpaper-focus-portal', '');
          body.append(portal);
          document.addEventListener('fullscreenchange', onFullscreenChange);
          return () => {
            document.removeEventListener('fullscreenchange', onFullscreenChange);
            leave();
            portal.remove();
            style.remove();
          };
        });

        function WallpaperButton({ caption } = {}) {
          const t = useT();
          const label = t('enter');
          return h('button', {
            type: 'button', title: label, 'aria-label': label,
            'data-dsh-wallpaper-focus-trigger': '', onClick: enter,
            className: caption ? 'dsh-wfocus-caption' : undefined,
            style: {
              ...caption,
              display: 'inline-grid', placeItems: 'center', width: 28, height: 28, flex: '0 0 auto',
              padding: 0, border: 0, borderRadius: 6, background: 'transparent', color: 'inherit',
              cursor: 'pointer', WebkitAppRegion: 'no-drag',
            },
          }, h('svg', { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
            h('rect', { x: 3, y: 3, width: 18, height: 18, rx: 3 }),
            h('circle', { cx: 8.5, cy: 8.5, r: 1.5 }),
            h('path', { d: 'm3 17 5-5 3 3 4-5 6 7' })));
        }

        const Floating = makeFloating(React, useT);
        const dashClass = (part) => `dsh-wfocus-float__${part}`;
        const identity = (value) => value;
        const emptyBlock = () => undefined;
        const emptySubscribe = () => () => {};
        const primary = (list) => Object.values(list?.byId ?? {}).find((row) => (row.retainedBy?.mainView ?? 0) > 0);
        const statusKey = (state) => state?.pendingInteraction ? 'waiting' : state?.running ? 'running'
          : state?.completionUnread ? 'ended' : state?.running === false ? 'idle' : 'unknown';
        const sessionList = () => ctx.get('sessions')?.list.getSnapshot();
        const currentStatus = (sessionId) => ctx.get('uiSession')?.sessionStatus.getSnapshot().get(sessionId);

        function HeaderButton() {
          // Windows has a real caption; use the entry alongside its desktop menu instead.
          return root.hasAttribute('data-windows-titlebar') ? null : h(WallpaperButton);
        }

        function CaptionButton({ windows }) {
          const [position, setPosition] = React.useState(null);
          React.useLayoutEffect(() => {
            if (!windows) return;
            let menu;
            const observeSize = new ResizeObserver(update);
            function update() {
              const next = body.querySelector(':scope > [data-windows-menu]');
              if (next !== menu) {
                observeSize.disconnect();
                menu = next;
                if (menu) observeSize.observe(menu);
              }
              const rect = menu?.getBoundingClientRect();
              // Leave the native right-hand caption controls alone. Collapse to the
              // normal session header position in an unusually narrow window.
              const nextPosition = rect?.height > 0 && rect.right + 28 + 160 < window.innerWidth
                ? { left: Math.ceil(rect.right) + 6, top: rect.top + rect.height / 2 }
                : { right: 14, top: rect?.height > 0 ? Math.ceil(rect.bottom) + 16 : 56 };
              setPosition((old) => old?.left === nextPosition.left && old?.right === nextPosition.right
                && old?.top === nextPosition.top ? old : nextPosition);
            }
            const observer = new MutationObserver(update);
            observer.observe(body, { childList: true });
            window.addEventListener('resize', update);
            document.addEventListener('fullscreenchange', update);
            update();
            return () => {
              observer.disconnect();
              observeSize.disconnect();
              window.removeEventListener('resize', update);
              document.removeEventListener('fullscreenchange', update);
            };
          }, [windows]);
          return h(WallpaperButton, { caption: windows ? position ?? { right: 14, top: 56 } : { right: 14, top: 22 } });
        }

        const inWorkspace = (workspaces, sessionId) => workspaces?.phase === 'ready'
          && workspaces.items.some((workspace) => workspace.sessionIds.includes(sessionId));
        const canSendIn = (session) => session?.openState === 'open' && session.running === false
          && !session.removed && !session.subagent && session.pendingSubmissions?.length === 0;

        function SessionActions({ sessionId, expectedId, useSession, useInput, useAccess, useConversation,
          useWorkspaces, inputActions, renderFactorySlot }) {
          const t = useT();
          const session = useSession(identity);
          const input = useInput(identity);
          const allowed = useAccess('session/prompt');
          const hasWorkspace = useWorkspaces((list) => inWorkspace(list, sessionId));
          const bindingAtRender = ctx.get('sessions')?.binding(sessionId);
          const lastEnded = useConversation((state) => {
            const chat = state.views.get('chat');
            const latest = chat?.timeline.turnOrder.at(-1);
            return latest !== undefined && chat.legacy.turnEnds.has(latest);
          });
          const blocks = ctx.get('conversation')?.blocks?.storeFor(sessionId);
          const block = React.useSyncExternalStore(blocks ? (listener) => blocks.subscribe(listener) : emptySubscribe,
            blocks ? () => blocks.getSnapshot() : emptyBlock);
          const snapshot = ctx.get('uiSession')?.sessionStatus;
          const state = React.useSyncExternalStore(snapshot ? (listener) => snapshot.subscribe(listener) : emptySubscribe,
            snapshot ? () => snapshot.getSnapshot().get(sessionId) : emptyBlock);
          const [draft, setDraft] = React.useState('');
          const [feedback, setFeedback] = React.useState('');
          const attached = (input?.attachmentIds?.length ?? 0) > 0;
          const safe = sessionId === expectedId && allowed === true && hasWorkspace && canSendIn(session)
            && !!bindingAtRender && !!blocks && !block && state?.running === false && !state.pendingInteraction
            && input?.phase === 'plain' && !input.draft && !attached && !!inputActions;
          const request = state?.pendingInteraction;
          const toolbar = h('p', { className: dashClass('meta'), 'aria-live': 'polite' },
            t(state?.running ? 'running' : lastEnded ? 'lastEnded' : statusKey(state)));
          if (sessionId !== expectedId) return null;
          if (request?.kind === 'approval' && request.sessionId === sessionId && typeof request.answer === 'function') {
            const live = () => modeSnapshot() && primary(sessionList())?.id === sessionId
              && currentStatus(sessionId)?.pendingInteraction === request && request.answerable === true;
            const answer = async (decision) => { if (live()) await request.answer(decision); };
            const title = request.displayReason === undefined ? request.reason : ctx.locale.resolveText(request.displayReason);
            return h(React.Fragment, null, toolbar, renderFactorySlot('conversation.approval.card', {
              requestKey: request.key, title: title ?? `${t('approval')}: ${request.toolName}`,
              ...(request.callId === undefined ? {} : { callId: request.callId }),
              canAnswer: live, onAllow: () => answer('allowed-once'), onReject: () => answer('rejected'),
            }));
          }
          if (request) return h('p', { className: dashClass('meta') }, t('otherInteraction'));
          function send(event) {
            event.preventDefault();
            if (!safe || !draft.trim() || !modeSnapshot() || primary(sessionList())?.id !== sessionId) return;
            const access = ctx.get('remoteAccess')?.source('session', sessionId, 'session/prompt');
            const binding = ctx.get('sessions')?.binding(sessionId);
            const workspaces = ctx.get('workspaces')?.list.getSnapshot();
            const liveStatus = currentStatus(sessionId);
            if (access?.getSnapshot() !== true || binding !== bindingAtRender || !canSendIn(binding.session.getSnapshot())
              || !inWorkspace(workspaces, sessionId) || blocks.getSnapshot() || liveStatus?.running !== false
              || liveStatus.pendingInteraction) return setFeedback(t('notSent'));
            const liveInput = ctx.get('conversation')?.input.for(binding.ctx).state.getSnapshot();
            if (liveInput?.phase !== 'plain' || liveInput.draft || liveInput.attachmentIds.length
              || liveInput.draftRev !== input.draftRev) return setFeedback(t('notSent'));
            // This is the native revision-guarded draft and queue/slash submit state
            // machine, not a terminal call. Never overwrite the main composer's draft.
            if (!inputActions.insertText(draft, inputActions.captureInsertion())) return setFeedback(t('notSent'));
            inputActions.submit();
            setDraft('');
            setFeedback(t('handedOff'));
          }
          return h(React.Fragment, null, toolbar,
            h('form', { className: dashClass('composer'), onSubmit: send },
              h('textarea', { rows: 3, maxLength: 32000, value: draft, placeholder: t('input'),
                'aria-label': t('input'), onChange: (event) => { setDraft(event.target.value); setFeedback(''); } }),
              h('button', { type: 'submit', disabled: !safe || !draft.trim() }, t('send')),
              !safe ? h('small', null, block?.reason ?? t('sendUnavailable')) : null,
              feedback ? h('small', { role: 'status' }, feedback) : null));
        }

        const sidebarSlot = 'sidebar.workspaces';
        const absentSource = { getSnapshot: () => undefined, subscribe: () => () => {} };
        const subscribeSidebarSlot = (fn) => ctx.slots.subscribe?.(sidebarSlot, fn) ?? (() => {});
        const sidebarVersion = () => ctx.slots.getVersion?.(sidebarSlot);
        function sidebarSource(handle) {
          // The shipped v5 handle returns the exact instance already created
          // by ui-workspace. Do not instantiate an unknown replacement store.
          if (handle?.spec?.persist !== 'dsh.workspace.view.v5') return absentSource;
          try {
            const instance = handle.create?.();
            if (typeof instance?.getSnapshot === 'function' && typeof instance?.subscribe === 'function') {
              return { getSnapshot: () => instance.getSnapshot(), subscribe: (fn) => instance.subscribe(fn) };
            }
          } catch {
            // An incompatible view store must not take down the floating controls.
          }
          return absentSource;
        }

        function Overlay({ useSessions, useSessionStatus, usePanelInfo, useWorkspaces, renderFactorySlot }) {
          const locale = React.useSyncExternalStore(subscribeLocale, localeSnapshot);
          const active = React.useSyncExternalStore(subscribeMode, modeSnapshot);
          const windows = root.hasAttribute('data-windows-titlebar');
          const panel = usePanelInfo((info) => info.activePanelId);
          const sessions = useSessions((value) => active ? value : undefined);
          const selected = useSessions(primary);
          const states = useSessionStatus((value) => active ? value : undefined);
          const workspace = useWorkspaces((value) => active ? value : undefined);
          React.useSyncExternalStore(active ? subscribeSidebarSlot : absentSource.subscribe, sidebarVersion);
          const handle = active ? ctx.slots.entriesOfSlot?.(sidebarSlot)?.[0]?.store : undefined;
          const source = React.useMemo(() => sidebarSource(handle), [handle]);
          const view = React.useSyncExternalStore(source.subscribe, source.getSnapshot);
          const tree = React.useMemo(() => active ? focusSessionTree(sessions, workspace, view, selected?.id, (row, archived, pinned) => ({
            id: row.id, title: row.blank ? t('floating.newSession') : row.title?.trim() || t('untitled'),
            status: t(statusKey(states?.get(row.id) ?? (row.running ? { running: true } : undefined))),
            archived, pinned, current: selected?.id === row.id,
          }), t) : null, [active, sessions, workspace, view, selected?.id, states, locale]);
          if (!portal) return null;
          if (!active) return createPortal(h(React.Fragment, null,
            windows || !selected || panel != null ? h(CaptionButton, { windows, key: 'caption' }) : null,
            h(Floating, { key: 'floating', active: false, onRestore: leave })), portal);
          // The ring reflects activity independently of the sidebar's list filter.
          const archived = new Set(workspace?.archivedSessionIds);
          const hasActiveSession = Object.values(sessions?.byId ?? {}).some((row) => {
            const state = states?.get(row.id);
            return !archived.has(row.id) && (row.id === selected?.id || state?.pendingInteraction || (state?.running ?? row.running));
          });
          function selectSession(target) {
            const list = sessionList();
            const row = list?.byId[target];
            const liveArchives = ctx.get('workspaces')?.list.getSnapshot()?.archivedSessionIds;
            if (!modeSnapshot() || !row || row.origin === 'subagent' || (liveArchives ? liveArchives.includes(target) : archived.has(target))) return false;
            if (primary(list)?.id === target) return true;
            const navigation = ctx.get('uiWorkspace');
            if (!navigation) return false;
            try { navigation.openSession(target); return true; }
            catch { return false; }
          }
          return createPortal(h(React.Fragment, null, null, h(Floating, {
            key: 'floating', active, onRestore: leave, hasActiveSession,
            ...tree, onSelectSession: selectSession,
            renderSession: (target) => selected && selected.id === target && selected.origin !== 'subagent' && !archived.has(target)
              ? renderFactorySlot(actionFactory, { key: target, expectedId: target })
              : h('p', { className: dashClass('meta'), role: 'status' }, t('floating.connecting')),
          })), portal);
        }

        ctx.slots.registerFactory({ name: actionFactory, scope: 'session' }, SessionActions);
        ctx.slots.inject(headerSlot, () => ctx.slots.register({ name: headerSlot, id, order: 40, label: () => t('enter') }, HeaderButton));
        ctx.slots.inject(overlaySlot, () => ctx.slots.register({ name: overlaySlot, id, order: 60, label: () => t('enter') }, Overlay));
      },
    };
  },
});
