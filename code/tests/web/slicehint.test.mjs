// The hint after a render in the Images workbench (static/js/stages/slicehint.js): when a render counts as
// having delivered a picture, how long the hint stays, when the slicer's buttons are asked for attention, and
// "Got it" ending it for good.
//   node --test code/tests/web/slicehint.test.mjs
// (code/tests/test_web.py runs every code/tests/web/*.test.mjs when Node.js is installed)
import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

const saved = new Map();
let storageWorks = true;
globalThis.localStorage = {
  getItem: (k) => { if (!storageWorks) throw new Error('blocked'); return saved.get(k) ?? null; },
  setItem: (k, v) => { if (!storageWorks) throw new Error('blocked'); saved.set(k, String(v)); },
};
// An element as far as the hint's words are made of them (its bold words); ui.js is loaded for its toast, which these
// tests replace.
globalThis.Node ??= class {};
class FakeEl extends Node {
  constructor(tag) { super(); this.tagName = tag.toUpperCase(); this.children = []; }
  append(...nodes) { this.children.push(...nodes); }
  get textContent() { return this.children.join(''); }
}
globalThis.document ??= { createElement: (tag) => new FakeEl(tag) };

const {
  ATTENTION_MS, HINT_MS, HINT_TEXT, createSliceHint, hintWanted, renderWatch,
} = await import(new URL('../../spellcast/static/js/stages/slicehint.js', import.meta.url));

const pic = (n) => `images/000${n}.png`;
const images = (n, chosen = n) => ({ chosen: pic(chosen), candidates: Array.from({ length: n }, (_, i) => pic(i + 1)) });

test('the words, and the times the artist asked for: 12 s on screen, the buttons 2 s after it shows', () => {
  assert.deepEqual(HINT_TEXT.split('\n'), [
    'Does image contain multiple views/figures?',
    'If yes, slice it into separate views, above viewport.',
    '',
    'Confirm that front is front, left is left, and no duplicates.',
    'Usually front + left works well. More views is better.',
  ]);
  assert.equal(HINT_MS, 12000);
  assert.equal(ATTENTION_MS, 2000);
});

test('a render has delivered a picture: its job is over and the chosen picture is one the prop did not have', () => {
  const seen = renderWatch(4000);
  assert.equal(seen(false, images(1), 0), false, 'nothing runs');
  assert.equal(seen(false, images(2), 10), false, 'a picture that was imported: no render');
  assert.equal(seen(true, images(2), 20), false, 'the render runs');
  assert.equal(seen(true, images(2), 500), false);
  assert.equal(seen(false, images(3), 600), true, 'over, with its picture chosen');
  assert.equal(seen(false, images(3), 700), false, 'once');
  assert.equal(seen(false, images(3, 1), 800), false, 'another of its pictures chosen: no render');
  // several pictures at once: the hub chooses the first new one
  assert.equal(seen(true, images(3), 1000), false);
  assert.equal(seen(false, { chosen: pic(4), candidates: [1, 2, 3, 4, 5].map(pic) }, 1100), true);
  // the picture reaches the page a moment after the job ended
  assert.equal(seen(true, images(5), 2000), false);
  assert.equal(seen(false, images(5), 2100), false, 'the job is over, the prop not read again yet');
  assert.equal(seen(false, images(6), 2600), true);
});

test('a render that failed or was stopped delivers none, and a picture chosen afterwards is not its picture', () => {
  const seen = renderWatch(4000);
  assert.equal(seen(true, images(3), 0), false);
  assert.equal(seen(false, images(3), 100), false);
  assert.equal(seen(false, images(3, 1), 1000), false, 'one the prop had before');
  assert.equal(seen(false, images(3), 5000), false, 'the wait for a late picture is over');
  assert.equal(seen(false, images(4), 5100), false, 'an import after it');
  // the workbench opened while the render already ran
  const late = renderWatch(4000);
  assert.equal(late(true, images(2), 0), false);
  assert.equal(late(false, images(3), 50), true);
  // nothing chosen (the prop's last picture was removed meanwhile)
  const none = renderWatch(4000);
  assert.equal(none(true, images(1), 0), false);
  assert.equal(none(false, { chosen: null, candidates: [] }, 10), false);
  assert.equal(none(false, undefined, 20), false);
});

test('the hint shows for HINT_MS after a render, from its start at the next one; the buttons are asked ATTENTION_MS in', () => {
  saved.clear();
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const shown = [];
    let asked = 0;
    const show = (message, kind, timeout, action) => {
      const one = { message, kind, timeout, action, gone: false, dismiss() { one.gone = true; } };
      shown.push(one);
      return one;
    };
    const hint = createSliceHint({ attention: () => { asked += 1; }, show });
    hint.rendered();
    assert.equal(shown.length, 1);
    const words = shown[0].message;
    assert.equal(words.map((w) => (typeof w === 'string' ? w : w.textContent)).join(''), HINT_TEXT);
    assert.deepEqual(words.filter((w) => typeof w !== 'string').map((w) => [w.tagName, w.textContent]),
      [['B', 'front'], ['B', 'left'], ['B', 'no duplicates']], 'the first "front", the first "left" and "no duplicates" in bold');
    assert.deepEqual([shown[0].kind, shown[0].timeout, shown[0].action.label], ['warn', 0, 'Got it'],
      'a warning that stays until this module takes it away, with its own button');
    mock.timers.tick(ATTENTION_MS - 1);
    assert.equal(asked, 0);
    mock.timers.tick(1);
    assert.equal(asked, 1, 'the slicing buttons, so the two are seen as one');
    mock.timers.tick(HINT_MS - ATTENTION_MS - 1);
    assert.equal(shown[0].gone, false);
    mock.timers.tick(1);
    assert.equal(shown[0].gone, true, 'gone by itself');
    // the next render while it still shows: one hint, from its start
    hint.rendered();
    mock.timers.tick(HINT_MS - 500);
    hint.rendered();
    assert.deepEqual(shown.map((s) => s.gone), [true, true, false]);
    mock.timers.tick(HINT_MS - 500);
    assert.equal(shown[2].gone, false, 'the earlier one\'s time does not end it');
    assert.equal(asked, 3);
    // taken away from outside (the artist slices, another render began, the workbench goes): no call afterwards
    hint.rendered();
    hint.hide();
    mock.timers.tick(HINT_MS);
    assert.equal(asked, 3);
    assert.deepEqual(shown.map((s) => s.gone), [true, true, true, true]);
  } finally {
    mock.timers.reset();
  }
});

test('"Got it" ends it for good, in this browser: no hint at the next render, of any prop or project', () => {
  saved.clear();
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const shown = [];
    let asked = 0;
    const show = (message, kind, timeout, action) => {
      const one = { action, gone: false, dismiss() { one.gone = true; } };
      shown.push(one);
      return one;
    };
    assert.equal(hintWanted(), true);
    const hint = createSliceHint({ attention: () => { asked += 1; }, show });
    hint.rendered();
    shown[0].action.onclick();
    assert.equal(shown[0].gone, true);
    assert.equal(saved.get('spellcast3d.sliceHint'), 'off');
    assert.equal(hintWanted(), false);
    mock.timers.tick(HINT_MS);
    assert.equal(asked, 0, 'the buttons are not asked for a hint that is gone');
    hint.rendered();
    createSliceHint({ show }).rendered();     // another prop's workbench
    assert.equal(shown.length, 1);
    // a browser that keeps nothing: the hint at every render, and "Got it" still takes it away
    saved.clear();
    storageWorks = false;
    assert.equal(hintWanted(), true);
    hint.rendered();
    shown[1].action.onclick();
    assert.equal(shown[1].gone, true);
    hint.rendered();
    assert.equal(shown.length, 3);
  } finally {
    storageWorks = true;
    mock.timers.reset();
  }
});
