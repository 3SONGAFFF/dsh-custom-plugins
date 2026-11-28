import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('DSH loader id, module exports and bundle patch agree', async () => {
  const manifest = JSON.parse(await read('package.json'));
  let registration;
  runInNewContext(await read('client.js'), {
    window: { __ModuleLoader__: { load: (entry) => { registration = entry; } } },
  });
  assert.equal(registration.id, manifest.name);
  assert.equal(typeof registration.factory, 'function');
  assert.equal(manifest.dsh.client.platform, 'web');
  assert.ok(manifest.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-slots'));
  assert.equal(typeof (await import('../index.js')).apply, 'function');
  assert.match(await read('cordis.patch.yml'), /^- insert:\n    - id: wallpaper-focus\n      name: dsh-wallpaper-focus\n$/);
});

test('entry and exit are reversible by design and wallpaper nodes are excluded', async () => {
  const source = await read('client.js');
  assert.doesNotMatch(source, /sidebar\.footer\.action|activeWallpaper\(\)|wallpaperSelector/);
  assert.match(source, /const mode = `body\[\$\{modeAttribute\}\]`/);
  assert.doesNotMatch(source, /object-fit|dsh-focus-web-width|dsh-wallpaper-focus-web-native/);
  assert.match(source, /const overlaySlot = 'shell\.overlay'/);
  assert.match(source, /dsh-wallpaper-engine-layer/);
  assert.match(source, /> :not\(#dsh-wallpaper-engine-layer\.we-layer\):not\(\$\{exitSelector\}\):not\(\$\{portalSelector\}\)/);
  assert.match(source, /event\.key !== 'Escape'/);
  assert.doesNotMatch(source, /exit\.onclick/);
  assert.match(source, /z-index: 2147483646; pointer-events: none/);
  assert.match(source, /button\.onclick = /);
  assert.match(source, /\$\{exitSelector\}:hover > button/);
  assert.match(source, /iframe\.we-iframe:not\(\.we-live-iframe\)/);
  assert.match(source, /type=web&/);
  assert.match(source, /\$\{webFrame\} \{ pointer-events: auto !important; \}/);
  assert.match(source, /body\.removeAttribute\(modeAttribute\)/);
  assert.match(source, /style\.remove\(\)/);
  assert.doesNotMatch(source, /\b(?:fetch|localStorage|sessionStorage|setInterval)\b/);
});

test('restore is revealed only by hover, and desktop fullscreen is owned and cleaned up', async () => {
  const source = await read('client.js');
  assert.doesNotMatch(source, /button\.focus\(/);
  assert.match(source, /\$\{exitSelector\}:hover > button \{ visibility: visible; opacity: 1; pointer-events: auto; \}/);
  assert.match(source, /\$\{mode\} > \[data-windows-menu\] \{ display: none !important; \}/);
  assert.match(source, /root\.hasAttribute\('data-windows-titlebar'\)/);
  assert.match(source, /document\.fullscreenElement \|\| root\.dataset\.fullscreen === 'true'/);
  assert.match(source, /root\.requestFullscreen\(/);
  assert.match(source, /document\.exitFullscreen\(/);
  assert.match(source, /document\.addEventListener\('fullscreenchange', onFullscreenChange\)/);
  assert.match(source, /document\.removeEventListener\('fullscreenchange', onFullscreenChange\)/);
});

test('bilingual plugin metadata explains the same single feature', async () => {
  for (const language of ['en', 'zh']) {
    const locale = JSON.parse(await read(`locale/${language}.json`));
    assert.ok(locale.meta.title);
    assert.match(locale.meta.description, /Esc/);
  }
});
