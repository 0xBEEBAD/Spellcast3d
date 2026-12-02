// What the page says when its program cannot start (the plain script in static/index.html, ahead of app.js): which
// file the browser could not load, or the error's own words, and nothing on a page that starts.
//   node --test code/tests/web/nostart.test.mjs
// (code/tests/test_web.py runs every code/tests/web/*.test.mjs when Node.js is installed)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mock, test } from 'node:test';
import vm from 'node:vm';

const page = readFileSync(new URL('../../spellcast/static/index.html', import.meta.url), 'utf8');
const watcher = [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((s) => s.includes("'no-start'"));
const APP_JS = 'http://127.0.0.1:7770/static/app.js';

// The page as far as that script touches it: a body, a header that is empty until the program has drawn it.
function openPage({ body = true } = {}) {
  const listeners = {};
  const listen = (type, fn) => { (listeners[type] ??= []).push(fn); };
  const header = [];
  const shown = [];
  const theBody = { append: (el) => shown.push(el) };
  const document = {
    body: body ? theBody : null,
    querySelector: (selector) => { assert.equal(selector, '#topbar > *'); return header[0] ?? null; },
    createElement: () => ({ style: {}, remove() { shown.splice(shown.indexOf(this), 1); } }),
    addEventListener: listen,
  };
  vm.runInNewContext(watcher, {
    document, String, addEventListener: listen,
    setTimeout: (...a) => setTimeout(...a), setInterval: (...a) => setInterval(...a), clearInterval: (id) => clearInterval(id),
  });
  return {
    shown, document, theBody,
    fire: (type, event = {}) => (listeners[type] ?? []).forEach((fn) => fn(event)),
    draw: () => header.push({}),
    words: () => shown[0]?.textContent ?? '',
  };
}

const clock = (t) => { t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] }); return (ms) => t.mock.timers.tick(ms); };

test('the script that watches the start is a plain one, ahead of the program it watches', () => {
  assert.ok(watcher);
  assert.ok(page.indexOf(watcher) < page.indexOf('<script type="module" src="/static/app.js">'));
});

test('a script the browser could not load: the page says which, at once, and what to do', (t) => {
  const tick = clock(t);
  const p = openPage();
  p.fire('error', { target: { src: APP_JS, tagName: 'SCRIPT' } });
  tick(0);
  assert.equal(p.shown.length, 1);
  assert.equal(p.shown[0].id, 'no-start');
  assert.deepEqual(p.words().split('\n'), [
    'Spellcast3D’s page could not start.',
    `The browser could not load ${APP_JS} or a file it needs.`,
    '',
    'Close Spellcast3D (its black window), start it again and reload this page with Ctrl+F5.',
    'Still like this? Send a screenshot of this page to the Discord: discord.gg/yg4dABJpyZ',
  ]);
});

test('the Discord it names is the one the page links to', () => {
  const common = readFileSync(new URL('../../spellcast/static/js/stages/common.js', import.meta.url), 'utf8');
  const link = common.match(/DISCORD_URL = 'https:\/\/([^']+)'/)[1];
  assert.ok(watcher.includes(`to the Discord: ${link}'`), link);
});

test('an error in the program: its own words, once 3 s have passed with nothing drawn', (t) => {
  const tick = clock(t);
  const p = openPage();
  p.fire('error', { target: {}, message: 'Uncaught SyntaxError: Unexpected token' });
  p.fire('unhandledrejection', { reason: new Error('a later one') });
  tick(2999);
  assert.equal(p.shown.length, 0);
  tick(1);
  assert.equal(p.shown.length, 1);
  assert.match(p.words(), /could not start\.\nUncaught SyntaxError: Unexpected token\n/);
  assert.doesNotMatch(p.words(), /a later one/);
});

test('a promise nobody caught: the reason, an Error or not', (t) => {
  const tick = clock(t);
  for (const [reason, words] of [[new Error('no such export'), 'no such export'], ['plain words', 'plain words']]) {
    const p = openPage();
    p.fire('unhandledrejection', { reason });
    tick(3000);
    assert.ok(p.words().includes(`\n${words}\n`), p.words());
  }
});

test('a page that started says nothing, whatever fails on it later', (t) => {
  const tick = clock(t);
  const p = openPage();
  p.fire('error', { target: {}, message: 'early, and the page drew itself all the same' });
  p.draw();
  tick(3000);
  p.fire('error', { target: { src: 'http://127.0.0.1:7770/files/p/picture.png', tagName: 'IMG' } });
  p.fire('error', { target: { src: APP_JS, tagName: 'SCRIPT' } });
  p.fire('unhandledrejection', { reason: new Error('a render that failed') });
  tick(60000);
  assert.equal(p.shown.length, 0);
});

test('a picture or a stylesheet that did not load is given the 3 s too: only a script is certain', (t) => {
  const tick = clock(t);
  const p = openPage();
  p.fire('error', { target: { href: 'http://127.0.0.1:7770/static/shell.css', tagName: 'LINK' } });
  tick(2999);
  assert.equal(p.shown.length, 0);
  tick(1);
  assert.match(p.words(), /could not load http:\/\/127\.0\.0\.1:7770\/static\/shell\.css or a file it needs\./);
});

test('the message goes by itself when the page starts after all', (t) => {
  const tick = clock(t);
  const p = openPage();
  p.fire('error', { target: { src: APP_JS, tagName: 'SCRIPT' } });
  tick(0);
  assert.equal(p.shown.length, 1);
  tick(5000);
  assert.equal(p.shown.length, 1);
  p.draw();
  tick(500);
  assert.equal(p.shown.length, 0);
  p.fire('error', { target: { src: APP_JS, tagName: 'SCRIPT' } });
  tick(60000);
  assert.equal(p.shown.length, 0);
});

test('before the page has a body, the message waits for it; it is shown once', (t) => {
  const tick = clock(t);
  const p = openPage({ body: false });
  p.fire('error', { target: { src: APP_JS, tagName: 'SCRIPT' } });
  p.fire('error', { target: { src: APP_JS, tagName: 'SCRIPT' } });
  tick(0);
  assert.equal(p.shown.length, 0);
  p.document.body = p.theBody;
  p.fire('DOMContentLoaded');
  assert.equal(p.shown.length, 1);
  tick(0);
  assert.equal(p.shown.length, 1);
});
