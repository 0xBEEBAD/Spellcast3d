// The 3D-Refine stage on a fake page, with a stand-in viewer (standin_viewer3d.mjs): the props the artist ticks, the
// corner's "3D-Refine the chosen" and the 3D job it asks for, "Original | Refined" over the viewport, the brushes on
// the prop's model alone, and "Back to the original", after which the viewport loads the model's file anew.
//   node --test code/tests/web/refine.test.mjs
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

// ---- a page, as far as these modules use one: elements with a parent, attributes, children, classes, text ----

class FakeNode {}
class FakeEl extends FakeNode {
  constructor(tag) {
    super();
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.attrs = {};
    this.className = '';
    this.style = { setProperty(k, v) { this[k] = v; } };
    this.dataset = {};
    this.listeners = {};
    this.hidden = false;
    this.disabled = false;
    this.parentNode = null;
    this.offsetWidth = this.offsetHeight = 0;
  }

  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter((f) => f !== fn); }
  fire(type, event = {}) { for (const fn of this.listeners[type] || []) fn({ preventDefault() {}, stopPropagation() {}, target: this, ...event }); }
  click() { this.fire('click'); }
  showModal() { this.open = true; }   // (a <dialog>, as far as the page's windows use one)
  close() { this.open = false; this.fire('close'); }
  remove() {
    const siblings = this.parentNode?.children;
    if (siblings) siblings.splice(siblings.indexOf(this), 1);
    this.parentNode = null;
  }

  adopt(node) {
    if (node instanceof FakeEl) {
      node.remove();
      node.parentNode = this;
    }
    return node;
  }

  append(...nodes) { for (const n of nodes) this.children.push(this.adopt(n)); }
  prepend(...nodes) { this.children.unshift(...nodes.map((n) => this.adopt(n))); }
  replaceChildren(...nodes) {
    for (const c of [...this.children]) if (c instanceof FakeEl) c.remove();
    this.children = [];
    this.append(...nodes);
  }

  replaceWith(node) {
    const parent = this.parentNode;
    if (!parent) return;
    parent.children.splice(parent.children.indexOf(this), 1, parent.adopt(node));
    this.parentNode = null;
  }

  get firstChild() { return this.children[0] ?? null; }
  get isConnected() { return true; }
  get textContent() { return this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join(''); }
  set textContent(v) { this.replaceChildren(String(v)); }
  get title() { return this.attrs.title ?? ''; }
  set title(v) { this.attrs.title = String(v); }
  get classList() {
    const el = this;
    const list = () => el.className.split(/\s+/).filter(Boolean);
    return {
      contains: (c) => list().includes(c),
      add: (c) => { if (!list().includes(c)) el.className = [...list(), c].join(' '); },
      remove: (c) => { el.className = list().filter((x) => x !== c).join(' '); },
      toggle: (c, on = !list().includes(c)) => {
        el.className = on ? [...new Set([...list(), c])].join(' ') : list().filter((x) => x !== c).join(' ');
        return on;
      },
    };
  }

  animate() { return { finished: Promise.resolve(), playState: 'finished', cancel() {}, finish() {} }; }
  getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
  focus() {}
  blur() {}
  matches() { return false; }
  // (a canvas, as far as the mask's picture is made on one)
  getContext() { return { createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }), putImageData() {} }; }
  toBlob(done) { done({ arrayBuffer: async () => new ArrayBuffer(8) }); }

  /** Every element in it (itself first) that `pick` accepts. */
  all(pick) {
    const out = pick(this) ? [this] : [];
    for (const c of this.children) if (c instanceof FakeEl) out.push(...c.all(pick));
    return out;
  }

  byClass(name) { return this.all((e) => e.classList.contains(name)); }
  querySelectorAll(sel) {
    const classes = sel.trim().split(/\s+/).at(-1).split('.').filter(Boolean);
    return this.all((e) => e !== this && classes.every((c) => e.classList.contains(c)));
  }

  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
}
class FakeTemplate extends FakeEl {
  set innerHTML(html) { this.html = html; }
  get content() { return { firstChild: new FakeEl('svg') }; }
}
const pageKeys = [];
globalThis.Node = FakeNode;
globalThis.addEventListener ??= () => {};
globalThis.document = {
  addEventListener: (type, fn) => { if (type === 'keydown') pageKeys.push(fn); },
  removeEventListener: (type, fn) => { if (pageKeys.includes(fn)) pageKeys.splice(pageKeys.indexOf(fn), 1); },
  hidden: false, activeElement: null, documentElement: { dataset: {} }, body: new FakeEl('body'),
  querySelector: () => null,
  getElementById: () => new FakeEl('div'),
  createElement: (tag) => (tag === 'template' ? new FakeTemplate(tag) : new FakeEl(tag)),
  createElementNS: (ns, tag) => new FakeEl(tag),
};
// The page's polls and toasts wait a second or more: here they never come.
const realTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...rest) => (ms >= 1000 ? 0 : realTimeout(fn, ms, ...rest));

/** A key pressed on the page, as far as its listeners let it go. */
function keyDown(key, mods = {}) {
  let stopped = false;
  const e = { type: 'keydown', key, ...mods, preventDefault() {}, stopImmediatePropagation() { stopped = true; } };
  for (const fn of [...pageKeys]) {
    if (stopped) break;
    fn(e);
  }
}

// viewer3d.js is the stand-in viewer here.
const VIEWER = new URL('./standin_viewer3d.mjs', import.meta.url).href;
registerHooks({
  resolve: (specifier, context, next) => {
    const found = next(specifier, context);
    return found.url.endsWith('/static/js/viewer3d.js') ? { url: VIEWER, shortCircuit: true } : found;
  },
});
const { viewer } = await import(VIEWER);
const load = (path) => import(new URL(`../../spellcast/static/js/${path}`, import.meta.url));
const { store } = await load('store.js');
const { flushSettings } = await load('actions.js');
const { default: REFINE, cannotRefine, refineBatch } = await load('stages/refine.js');
const { hubJob } = await import('./hub_job.mjs');

const ORIGINAL = 'mesh/unrefined.glb';
const NAMES = ['Barrel', 'Lantern', 'Chest', 'Anvil', 'Well'];
/** The prop p_<n>: with its 3D model unless `made` is false, refined in `refined` passes at 1536, ticked when `chosen`. */
const prop = (n, { made = true, refined = 0, chosen = false, mesh = {}, images = {} } = {}) => ({
  id: `p_${n}`, name: NAMES[n - 1],
  images: { chosen: 'images/0001.png', candidates: ['images/0001.png'], views: [], ...images },
  mesh: {
    settings: { refine_chosen: chosen }, glb: made ? 'mesh/mesh.glb' : null,
    ...(made ? { source: 'images/0001.png', stats: { seconds: 190, seed: 7 } } : {}),
    ...(refined ? { refined: { passes: Array(refined).fill(1536) }, unrefined: ORIGINAL } : {}), ...mesh,
  },
  omnitexture: { settings: {} }, retopo: { obj: null, settings: {} },
});

const hub = { calls: [], bodies: [], examples: [] };     // examples: what the hub says the panel's slots show
const answer = (body) => ({ status: 200, text: async () => JSON.stringify(body) });
globalThis.fetch = async (path, init = {}) => {
  const method = init.method || 'GET';
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : null;
  hub.calls.push(`${method} ${path}`);
  if (method !== 'GET') hub.bodies.push(body);
  if (path === '/api/jobs' && method === 'POST') {
    return answer(hubJob({ id: 'j_1', stage: 'mesh', tool: 'pixal3d', status: 'queued', prop_ids: body.prop_ids, progress: {} }));
  }
  if (method === 'GET' && path.endsWith('/omnitexture/examples')) return answer({ examples: hub.examples });
  if (path.includes('/mesh/unrefine')) {      // the hub's answer: the prop with the model it had before
    const { refined, unrefined, ...mesh } = store.project.props[0].mesh;
    return answer({ ...store.project.props[0], mesh: { ...mesh, stats: { seconds: 130, seed: 7 } } });
  }
  return answer(path.startsWith('/api/jobs') ? [] : {});
};
const changes = () => hub.calls.filter((c) => !c.startsWith('GET'));
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((resolve) => realTimeout(resolve, 0)); };
const dialog = () => document.body.children.find((d) => d.open);
const press = (label) => dialog().querySelectorAll('.modal-actions .btn').find((b) => b.textContent === label).click();

let opened = 0;
/** The stage on `props`, the first one on the workbench with its model in the viewer; `examples`: the slots' pictures. */
async function mount(props, hi3d = { available: true, code: true }, examples = []) {
  REFINE.unmount();
  store.connected = true;
  store.jobs = [];
  store.jobErrors = {};
  store.status = {
    tools: { pixal3d: { state: 'stopped', message: '', installed: true, supported: true, uses_gpu: true } },
    stage_tools: { mesh: ['pixal3d'] }, install: { running: false, components: {} }, hi3d,
  };
  store.project = { id: 'Props', name: 'Props', props, ui: {} };
  store.bust = {};
  store.openStamp = ++opened;          // a model of its own for each test
  hub.calls = [];
  hub.bodies = [];
  hub.examples = examples;
  const host = new FakeEl('div');
  const ctx = { selectedId: 'p_1', stageId: 'refine', project: store.project, select() {}, goto() {}, moving: false };
  REFINE.mount(host, ctx);
  await settle();
  const update = async () => {
    REFINE.update(ctx);
    await settle();
  };
  // "Original | Refined 1 | …": built anew for each list of refinements, so asked for each time
  const buttons = () => host.byClass('rf-sides')[0].byClass('seg-btn');
  const button = (label) => buttons().find((b) => b.textContent === label);
  return {
    host, ctx, update, button,
    pick: (label) => button(label).click(),
    switchSays: () => buttons().map((b) => `${b.textContent}${b.classList.contains('on') ? '*' : ''}${b.disabled ? ' (off)' : ''}`),
    go: host.byClass('ms-go')[0],
    brushes: () => !host.byClass('pt-layer')[0].hidden,
    side: (words) => host.byClass('sv-foot')[0].all((e) => e.tagName === 'BUTTON' && e.textContent.includes(words))[0],
    chip: () => host.byClass('sv-badges')[0]?.textContent ?? '',
  };
}

test('which models can be refined, what a tile says, and its Skip | 1024 | 1536 in place of a box beside it', async () => {
  const imported = prop(4, { mesh: { imported: { materials: [] } } });
  imported.omnitexture.settings.examples = { front: 'omnitexture/given/front-0a1b2c.png' };
  const texture = prop(5, { images: { settings: { tileable: true } } });
  const props = [prop(1), prop(2, { refined: 2, chosen: true }), prop(3, { made: false, chosen: true }), imported, texture];
  await mount(props);
  assert.deepEqual(props.map(cannotRefine), ['', '', 'No 3D model yet: it is made in 3D first', '',
    'A tileable texture: it has no 3D model'], 'the artist\'s own model too, with a Front picture given');
  const bare = prop(4, { mesh: { imported: { materials: [] } } });
  assert.equal(cannotRefine(bare), 'Your own model needs a Front picture to be refined by');
  assert.equal(REFINE.status(bare).state, 'unreachable');
  // A model of another picture than the prop has now is made again first: no refinement.
  const older = prop(1, { chosen: true, images: { chosen: 'images/0002.png', candidates: ['images/0001.png', 'images/0002.png'] } });
  assert.equal(cannotRefine(older), 'Made from an older picture: make it again in 3D first');
  assert.deepEqual(refineBatch([older]), []);
  assert.deepEqual(props.slice(0, 4).map((p) => REFINE.status(p)), [
    { state: 'idle', message: 'Not chosen: stays as it was made' }, { state: 'done', message: 'Refined at 1536 → 1536' },
    { state: 'unreachable', message: 'No 3D model yet: it is made in 3D first' },
    { state: 'idle', message: 'Not chosen: stays as it was made' }]);
  // No box beside the tiles: the choice is on every tile with a 3D model, always.
  assert.equal(REFINE.tileCheck, undefined);
  const value = (p) => REFINE.tileChoice(p)?.value ?? null;
  assert.deepEqual(props.map(value), ['skip', '1536', null, 'skip', null]);
  assert.deepEqual(REFINE.tileChoice(props[0]).options.map((o) => o.label), ['Skip', '1536'], 'made at 1536: no 1024');
  assert.equal(REFINE.tileChoice({ ...props[0], draft: true }), null);
  // A pick chooses the prop at that grid, saved as settings of its 3D stage (never the job's parameter "refine"); Skip
  // leaves it out again.
  REFINE.chooseTile('p_1', '1536');
  assert.equal(value(store.project.props[0]), '1536');
  assert.deepEqual(REFINE.status(store.project.props[0]), { state: 'idle', message: 'Chosen: waits for “3D-Refine more”' });
  await flushSettings();
  assert.deepEqual([changes(), hub.bodies], [['PATCH /api/projects/Props/props/p_1'],
    [{ mesh: { settings: { refine_chosen: true, refine_passes: [1536] } } }]]);
  REFINE.chooseTile('p_1', 'skip');
  assert.equal(value(store.project.props[0]), 'skip');
  REFINE.chooseTile('p_4', '1024');
  assert.deepEqual(store.project.props[3].mesh.settings, { refine_chosen: true, refine_passes: [1024] },
    'the artist\'s own model at either grid');
  assert.deepEqual([REFINE.enter.label, typeof REFINE.enter.run], ['3D-Refine', 'undefined'], 'the way in queues nothing');
});

test('"3D-Refine more" asks the 3D stage for a job of the chosen props as they are now: a refined one is refined once more', async () => {
  const props = [prop(1), prop(2, { chosen: true }), prop(3, { refined: 1, chosen: true }), prop(4, { made: false, chosen: true })];
  const v = await mount(props);
  assert.deepEqual(refineBatch(props).map((p) => p.id), ['p_2', 'p_3'], 'the chosen models, refined or not');
  assert.deepEqual([v.go.textContent, v.go.disabled], ['3D-Refine more2', false]);
  REFINE.chooseTile('p_1', '1536');
  await settle();
  assert.equal(v.go.textContent, '3D-Refine more3');
  v.go.click();
  await settle();
  assert.equal(dialog(), undefined, 'nothing asked first');
  assert.deepEqual(hub.bodies.at(-1), { stage: 'mesh', project: 'Props', prop_ids: ['p_1', 'p_2', 'p_3'], params: { refine: true } },
    'each prop at its own grid: the job names none');
  // Their models are being made: the buttons wait, nothing leads on, and they are not asked for again.
  store.jobs = [hubJob({ id: 'j_1', stage: 'mesh', tool: 'pixal3d', status: 'running', prop_ids: ['p_1', 'p_2', 'p_3'], progress: { done: 0, total: 3, fraction: 0.1 } })];
  await v.update();
  assert.deepEqual(refineBatch(store.project.props).map((p) => p.id), []);
  assert.deepEqual(v.host.byClass('ms-go').map((b) => [b.textContent, b.disabled]), [['Refining…', true]]);
  assert.deepEqual([v.side('Refining…').disabled, v.side('Reset to the original mesh')?.hidden ?? true], [true, true]);
  assert.deepEqual(REFINE.ctaEnabled(), { enabled: false, blocked: true, hint: 'The 3D models are being made. Wait until they are done.' });
  assert.equal(viewer.shown.length > 0 && v.host.byClass('sv-viewer-msg')[0].hidden, false, 'no model shows while models are made');
  store.jobs = [];
  assert.deepEqual(REFINE.ctaEnabled(), { enabled: true });
  // While a refined model is refined once more, there is no going back to its original.
  const again = await mount([prop(1, { refined: 1, chosen: true }), prop(2)]);
  assert.equal(again.side('Reset to the original mesh').hidden, false);
  store.jobs = [hubJob({ id: 'j_1', stage: 'mesh', tool: 'pixal3d', status: 'running', prop_ids: ['p_1'], progress: { done: 0, total: 1, fraction: 0.1 } })];
  await again.update();
  assert.deepEqual([again.side('Reset to the original mesh').hidden, again.side('Refining…').disabled], [true, true]);
  store.jobs = [];
  // "Textures now: NO", beside it: the same props' shapes alone (the job's own choice, as in 3D), the panel's button too;
  // the project keeps the choice for this stage alone.
  const plainly = await mount([prop(1, { chosen: true })]);
  const [textures] = plainly.host.byClass('ms-textures');
  assert.equal(textures.textContent, 'Textures now:YESNO');
  store.project.ui = { textures: { mesh: false } };
  textures.byClass('seg-btn')[1].click();
  assert.deepEqual(store.project.ui.textures, { mesh: false, refine: false }, 'the 3D stage keeps its own');
  plainly.go.click();
  await settle();
  assert.deepEqual(hub.bodies.at(-1), { stage: 'mesh', project: 'Props', prop_ids: ['p_1'], params: { refine: true, textured: false } });
  store.jobs = [];
  plainly.side('Refine this model').click();
  await settle();
  assert.deepEqual(hub.bodies.at(-1), { stage: 'mesh', project: 'Props', prop_ids: ['p_1'], params: { refine: true, textured: false } });
  await new Promise((resolve) => realTimeout(resolve, 450));          // (the project's saved, after its pause)
  assert.deepEqual(hub.bodies.at(-1), { ui: { textures: { mesh: false, refine: false } } });
  // Nothing chosen: the button says what to do.
  const none = await mount([prop(1), prop(2)]);
  assert.deepEqual([none.go.textContent, none.go.disabled, none.go.title],
    ['3D-Refine more', true, 'Pick 1024 or 1536 on a prop’s tile on the left to choose it, then press “3D-Refine more”.']);
  assert.equal(none.host.byClass('seg-btn').find((b) => b.textContent === 'YES').classList.contains('on'), true,
    'another project: textures YES');
});

test('Hi3D’s AI models still on their way: the panel follows the download, and a refinement waits for it', async () => {
  const downloading = { available: false, code: true, downloading: true, done_bytes: 5_682_456_630, total_bytes: 11_364_913_260 };
  const v = await mount([prop(1, { chosen: true })], downloading);
  const [note] = v.host.byClass('sv-mv-note');
  assert.equal(note.hidden, false);
  assert.match(note.textContent, /Downloading Hi3D’s AI models \(11\.4 GB\)… 50%/);
  assert.ok(v.host.byClass('hi3d')[0].textContent === 'Powered by Hi3D 1.0', 'the credit Hi3D’s licence asks for');
  v.go.click();
  await settle();
  assert.match(dialog().textContent, /Hi3D is still downloading/);
  press('OK');
  await settle();
  assert.deepEqual(changes(), [], 'no job is asked for');
  store.status.hi3d = { available: true, code: true };
  await v.update();
  assert.equal(note.hidden, true);
});

test('"Original | Refined 1 | Refined 2 | …": the latest refinement shows first, the original and each earlier one a click away; the brushes work on the prop’s model alone', async () => {
  const v = await mount([prop(1, { refined: 1 })]);
  assert.deepEqual(v.switchSays(), ['Original', 'Refined 1*']);
  assert.ok(viewer.shown.at(-1).includes('mesh/mesh.glb'), 'the refined model: the prop’s own');
  assert.equal(v.brushes(), true);
  v.pick('Original');
  await settle();
  assert.ok(viewer.shown.at(-1).includes(ORIGINAL), 'the model as it was, kept beside the refined one');
  assert.deepEqual([v.switchSays(), v.brushes()], [['Original*', 'Refined 1'], false], 'the kept original is never sculpted');
  v.pick('Refined 1');
  await settle();
  assert.ok(viewer.shown.at(-1).includes('mesh/mesh.glb'));
  assert.deepEqual([v.switchSays(), v.brushes()], [['Original', 'Refined 1*'], true]);
  // Refined three times: a button for each, the earlier ones' kept models a click away, never sculpted.
  const kept = (n) => `mesh/refined-${n}.glb`;
  const thrice = await mount([prop(1, { mesh: { unrefined: ORIGINAL, refined: { passes: [1536, 1536, 1536], kept: [kept(1), kept(2)] } } })]);
  assert.deepEqual(thrice.switchSays(), ['Original', 'Refined 1', 'Refined 2', 'Refined 3*']);
  for (const [label, file, brushes] of [['Refined 2', kept(2), false], ['Refined 1', kept(1), false],
    ['Original', ORIGINAL, false], ['Refined 3', 'mesh/mesh.glb', true]]) {
    thrice.pick(label);
    await settle();
    assert.ok(viewer.shown.at(-1).includes(file), label);
    assert.equal(thrice.brushes(), brushes, label);
  }
  assert.match(thrice.button('Refined 2').title, /refinement 2 made it/);
  // A refinement from before they were kept has no button; the others keep their numbers.
  assert.deepEqual((await mount([prop(1, { refined: 2 })])).switchSays(), ['Original', 'Refined 2*']);
  // A model not refined yet is the original, with the brushes; "Refined 1" cannot be picked.
  const plain = await mount([prop(1)]);
  assert.deepEqual(plain.switchSays(), ['Original*', 'Refined 1 (off)']);
  assert.ok(viewer.shown.at(-1).includes('mesh/mesh.glb'));
  assert.equal(plain.brushes(), true);
  assert.equal(plain.chip(), 'Not chosen: stays as it was made');
  assert.equal(plain.side('Reset to the original mesh').hidden, true);
  assert.equal(plain.side('Refine this model').disabled, false);
  // A click on "Original" there changes nothing - and the refinement that follows shows itself, not the kept original.
  plain.pick('Original');
  await settle();
  store.project.props[0] = prop(1, { refined: 1 });
  store.bust['mesh:p_1'] = 12345;         // (a finished job's: the file is another one)
  await plain.update();
  assert.ok(viewer.shown.at(-1).includes('mesh/mesh.glb'));
  assert.deepEqual(plain.switchSays(), ['Original', 'Refined 1*']);
  assert.equal(plain.brushes(), true);
  // ... as one more refinement does while the artist looks at the original.
  plain.pick('Original');
  await settle();
  assert.ok(viewer.shown.at(-1).includes(ORIGINAL));
  store.project.props[0] = prop(1, { mesh: { unrefined: ORIGINAL, refined: { passes: [1536, 1536], kept: ['mesh/refined-1.glb'] } } });
  store.bust['mesh:p_1'] = 12346;
  await plain.update();
  assert.ok(viewer.shown.at(-1).includes('mesh/mesh.glb'));
  assert.deepEqual(plain.switchSays(), ['Original', 'Refined 1', 'Refined 2*'], 'a button more, the new one on');
  // Smooth or Sharpen taken up: the model shows its bare shape (the map view None).
  viewer.setView('all');
  plain.host.byClass('pt-tool').find((b) => b.getAttribute('aria-label') === 'Smooth').click();
  await settle();
  assert.equal(viewer.view, 'none');
  // A model without its texture says that it stays so.
  const bare = await mount([prop(1, { mesh: { textured: false } })]);
  const said = (view) => view.host.byClass('hint').filter((e) => !e.hidden).map((e) => e.textContent);
  assert.ok(said(bare).includes('This model has no texture, and a refinement gives it none: its shape alone is refined.'));
  assert.equal(said(plain).some((words) => /no texture/.test(words)), false);
  // A model that cannot be refined: nothing to compare, no switch, the reason said once, under its name.
  const none = await mount([prop(1, { images: { chosen: 'images/0002.png', candidates: ['images/0001.png', 'images/0002.png'] } })]);
  assert.equal(none.host.byClass('rf-sides')[0].hidden, true);
  assert.equal(none.side('Refine this model').disabled, true);
  const reason = 'Made from an older picture: make it again in 3D first';
  assert.equal(none.host.all((e) => !e.hidden && e.children.length === 1 && typeof e.children[0] === 'string'
    && e.textContent.startsWith(reason)).length, 1);
});

test('the artist’s own model is refined by the Front picture given in the panel: either grid, 1536 at first, its shape alone without a map of its own', async () => {
  const own = (maps = [], front = 'omnitexture/given/front-0a1b2c.png') => {
    const p = prop(1, { chosen: true, mesh: { source: 'mesh/import_001/dragon.obj', stats: { seconds: 0.5 },
      settings: { refine_chosen: true }, imported: { materials: [{ name: 'default', maps }] } } });
    if (front) p.omnitexture.settings.examples = { front };
    return p;
  };
  // without a Front picture: the panel's slot asks for one, and nothing can be refined yet
  const none = await mount([own([], null)]);
  const [slot] = none.host.byClass('ot-given');
  assert.deepEqual([slot.hidden, slot.byClass('ot-slot').map((e) => e.getAttribute('data-view'))], [false, ['front', 'back']],
    'the Front and the Back slot');
  assert.match(slot.textContent, /^Hi3D refines the shape by these pictures:/);
  assert.equal(none.side('Refine this model').disabled, true);
  assert.deepEqual(refineBatch(store.project.props), [], 'chosen, but not refined until it has one');
  const v = await mount([own()]);
  const said = () => v.host.byClass('hint').filter((e) => !e.hidden).map((e) => e.textContent);
  assert.equal(v.side('Refine this model').disabled, false);
  assert.ok(said().includes('This model has no texture, and a refinement gives it none: its shape alone is refined.'));
  const offer = REFINE.tileChoice(store.project.props[0]);
  assert.deepEqual(offer.options.map((o) => o.label), ['Skip', '1024', '1536'], 'either grid');
  assert.equal(offer.value, '1536', '1536 at first');
  v.side('Refine this model').click();
  await settle();
  assert.deepEqual(hub.bodies.at(-1), { stage: 'mesh', project: 'Props', prop_ids: ['p_1'], params: { refine: true } },
    'the hub sends the Front picture and has the 3D generator draw the model for its texture');
  store.jobs = [];
  // with a base colour map, its texture is made again on the new shape
  const mapped = await mount([own([{ key: 'm0', role: 'basecolor' }])]);
  assert.equal(mapped.host.byClass('hint').some((e) => !e.hidden && /has no texture/.test(e.textContent)), false);
});

test('"Reset to the original mesh": asked first, then the prop has its model as it was and the viewport loads the file anew', async () => {
  const v = await mount([prop(1, { refined: 1 })]);
  const refinedUrl = viewer.shown.at(-1);
  const back = v.side('Reset to the original mesh');
  assert.equal(back.hidden, false);
  assert.equal(v.side('Refine it once more').disabled, false);
  back.click();
  await settle();
  assert.match(dialog().textContent, /Reset to the original mesh\?/);
  press('Cancel');
  await settle();
  assert.deepEqual(changes(), [], 'not agreed: nothing changes');
  back.click();
  await settle();
  press('Reset to the original mesh');
  await settle();
  assert.deepEqual(changes(), ['POST /api/projects/Props/props/p_1/mesh/unrefine?glb=mesh%2Fmesh.glb']);
  assert.equal(store.project.props[0].mesh.refined, undefined);
  const now = viewer.shown.at(-1);
  assert.ok(now.includes('mesh/mesh.glb') && now !== refinedUrl, 'the same file name holds another model: it is loaded anew');
  assert.deepEqual([v.switchSays(), back.hidden], [['Original*', 'Refined 1 (off)'], true]);
  assert.equal(v.brushes(), true, 'the brushes are on the model that is back');
  assert.equal(REFINE.status(store.project.props[0]).message, 'Not chosen: stays as it was made');
});

test('"Skip | 1024 | 1536" on every tile with a model: the model\'s own grid when chosen, no 1024 for a model made at 1536', async () => {
  const at = (resolution, settings = {}) => prop(1, { mesh: { stats: { seconds: 190, seed: 7, resolution },
    settings: { refine_chosen: false, ...settings } } });
  const shown = (p) => {
    const offer = REFINE.tileChoice(p);
    return offer.options.map((o) => `${o.label}${o.value === offer.value ? '*' : ''}`);
  };
  // made at 1024: either grid; picked, it is chosen at that grid; Skip leaves it out
  await mount([at(1024)]);
  assert.deepEqual(shown(store.project.props[0]), ['Skip*', '1024', '1536']);
  assert.match(REFINE.tileChoice(store.project.props[0]).options[2].title, /at the 1536 grid/);
  REFINE.chooseTile('p_1', '1536');
  assert.deepEqual(store.project.props[0].mesh.settings, { refine_chosen: true, refine_passes: [1536] });
  await flushSettings();
  assert.deepEqual(hub.bodies.at(-1), { mesh: { settings: { refine_chosen: true, refine_passes: [1536] } } });
  assert.deepEqual(shown(store.project.props[0]), ['Skip', '1024', '1536*']);
  REFINE.chooseTile('p_1', 'skip');
  assert.deepEqual(shown(store.project.props[0]), ['Skip*', '1024', '1536']);
  // chosen with no grid picked: its model's own; made at 1536: no 1024, and one picked earlier does not count
  assert.deepEqual(shown(at(1024, { refine_chosen: true })), ['Skip', '1024*', '1536']);
  assert.deepEqual(shown(at(1536, { refine_chosen: true, refine_passes: [1024] })), ['Skip', '1536*']);
  assert.deepEqual(shown(at(1536, { refine_chosen: true, refine_passes: [1536, 1536] })), ['Skip', '1536*'],
    'two passes picked before: one at the model\'s grid');
  // a model from before its grid was noted: its prop's Quality - but never for the artist's own, which starts at 1536
  assert.deepEqual(shown(prop(1, { mesh: { settings: { refine_chosen: true, resolution: 1024 } } })), ['Skip', '1024*', '1536']);
  assert.deepEqual(shown(prop(1, { mesh: { imported: { materials: [] }, settings: { refine_chosen: true, resolution: 1024 } } })),
    ['Skip', '1024', '1536*']);
  // none where there is no model, and the panel has no passes of its own
  assert.equal(REFINE.tileChoice(prop(3, { made: false })), null);
  const v = await mount([at(1536)]);
  assert.equal(v.host.textContent.includes('Passes'), false);
  assert.equal(v.side('Refine this model').title, 'Hi3D refines this model at the 1536 grid, by its Front picture.',
    'the grid of a tile that says Skip');
});

test('"Original" stays on while the prop is read again; only another refinement shows the refined model', async () => {
  const v = await mount([prop(1, { refined: 1 })]);
  v.pick('Original');
  await settle();
  // The project read again (a job done anywhere), the artist's own pick on the tile answered: the same model, new objects.
  store.project = { ...store.project, props: JSON.parse(JSON.stringify(store.project.props)) };
  v.ctx.project = store.project;
  await v.update();
  REFINE.chooseTile('p_1', '1536');
  await flushSettings();
  await v.update();
  assert.deepEqual(v.switchSays(), ['Original*', 'Refined 1']);
  assert.ok(viewer.shown.at(-1).includes(ORIGINAL));
  store.project.props[0] = prop(1, { refined: 2 });
  store.bust['mesh:p_1'] = 777;
  await v.update();
  assert.deepEqual(v.switchSays(), ['Original', 'Refined 2*'], 'refined once more');
});

test('a prop a 3D job has offers no pick on its tile and takes none; nor does one without a model, or a PC that makes no 3D', async () => {
  const v = await mount([prop(1, { chosen: true, mesh: { settings: { refine_chosen: true, refine_passes: [1536] } } }),
    prop(2, { made: false })]);
  assert.equal(REFINE.tileChoice(store.project.props[0]).value, '1536');
  store.jobs = [hubJob({ id: 'j_1', stage: 'mesh', tool: 'pixal3d', status: 'queued', prop_ids: ['p_1'], progress: {} })];
  await v.update();
  assert.equal(REFINE.tileChoice(store.project.props[0]), null, 'the job reads the pick as it starts on the prop');
  REFINE.chooseTile('p_1', 'skip');
  REFINE.chooseTile('p_2', '1536');
  await flushSettings();
  assert.deepEqual([store.project.props[0].mesh.settings, store.project.props[1].mesh.settings, changes()],
    [{ refine_chosen: true, refine_passes: [1536] }, { refine_chosen: false }, []]);
  store.jobs = [];
  store.status.tools.pixal3d.supported = false;
  assert.equal(REFINE.tileChoice(store.project.props[0]), null);
});

test('what the hub would refuse is not offered: the reset and the Front picture while a job has the prop; the corner button says why it waits', async () => {
  const job = (stage) => [hubJob({ id: 'j_9', stage, status: 'running', prop_ids: ['p_1'], progress: { fraction: 0.2, message: '' }, errors: {} })];
  const v = await mount([prop(1, { refined: 1 })]);
  const back = v.side('Reset to the original mesh');
  const slot = () => v.host.byClass('ot-slot-zone')[0];
  const slots = () => v.host.byClass('ot-slot-zone').map((zone) => zone.disabled);
  assert.deepEqual([back.disabled, slot().disabled], [false, false]);
  store.jobs = job('omnitexture');
  await v.update();
  assert.deepEqual([back.hidden, back.disabled, slot().disabled], [false, true, true]);
  assert.match(back.title, /being worked on/);
  store.jobs = job('retopo');           // (reads the model: no reset; its Front picture is free)
  await v.update();
  assert.deepEqual([back.disabled, slot().disabled], [true, false]);
  store.jobs = job('mesh');             // (a refinement reads the shape by the Front or the Back picture)
  await v.update();
  assert.deepEqual([back.hidden, slots()], [true, [true, true]]);
  // The artist's own model, chosen, without a Front picture: the button says what is missing.
  const own = await mount([prop(1, { chosen: true, mesh: { imported: { materials: [] }, settings: { refine_chosen: true } } })]);
  assert.deepEqual([own.go.disabled, own.go.title],
    [true, 'The chosen props cannot be refined yet. Your own model needs a Front picture to be refined by.']);
});

test('a model refined once more is read by its Back picture where the prop has one, then by its Front again: the slot whose turn is next says so', async () => {
  const both = [{ side: 'front', path: 'mesh/views/0_front.png', given: false }, { side: 'back', path: 'mesh/views/1_back.png', given: false }];
  /** What the panel says of the prop: the slot marked "next", the side in the button's tooltip, the sides its passes read. */
  const said = async (p, examples = both) => {
    const v = await mount([p], undefined, examples);
    const marked = v.host.byClass('ot-slot').filter((e) => e.classList.contains('next'));
    assert.deepEqual(marked.map((e) => e.byClass('ot-slot-next').length), marked.map(() => 1), 'the mark stands by the slot’s name');
    const button = v.side(p.mesh.refined ? 'Refine it once more' : 'Refine this model');
    const read = v.host.byClass('sv-side-scroll')[0].textContent.match(/Read by((?:Front|Back| → )+)/)?.[1] ?? null;
    return [marked.map((e) => e.getAttribute('data-view')), button.title.match(/by its (\w+) picture/)?.[1] ?? null, read];
  };
  assert.deepEqual(await said(prop(1)), [['front'], 'Front', null], 'never refined: by its front');
  assert.deepEqual(await said(prop(1, { refined: 1 })), [['back'], 'Back', 'Front'], 'refined once (before the sides were noted)');
  const sided = (...sides) => prop(1, { mesh: { refined: { passes: sides.map(() => 1536), sides }, unrefined: ORIGINAL } });
  assert.deepEqual(await said(sided('front')), [['back'], 'Back', 'Front']);
  assert.deepEqual(await said(sided('front', 'back')), [['front'], 'Front', 'Front → Back'], 'in turn');
  assert.deepEqual(await said(sided('front', 'back', 'front')), [['back'], 'Back', 'Front → Back → Front']);
  // without a picture of its back every refinement reads the front; one given later is read at the next turn
  assert.deepEqual(await said(sided('front'), both.slice(0, 1)), [['front'], 'Front', 'Front']);
  assert.deepEqual(await said(sided('front', 'front')), [['back'], 'Back', 'Front → Front']);
  // a model that cannot be refined has no next turn
  const older = prop(1, { refined: 1, mesh: { source: 'images/0000.png' } });
  assert.match(cannotRefine(older), /older picture/);
  assert.deepEqual((await said(older))[0], []);
  // the job of "Refine it once more" names no side: the hub picks it by the same rule as it starts on the prop
  const v = await mount([prop(1, { refined: 1 })], undefined, both);
  v.side('Refine it once more').click();
  await settle();
  assert.deepEqual(hub.bodies.at(-1), { stage: 'mesh', project: 'Props', prop_ids: ['p_1'], params: { refine: true } });
  store.jobs = [];
});

test('"Texture from: Front | All sides" for the artist\'s own textured model where the multi-view models are here: the front at first', async () => {
  const own = (maps) => {
    const p = prop(1, { mesh: { imported: { materials: [{ name: 'default', maps }] } } });
    p.omnitexture.settings.examples = { front: 'omnitexture/given/front-0a1b2c.png' };
    return p;
  };
  const row = (v) => v.host.all((e) => e.className === 'field' && e.textContent.startsWith('Texture from'))[0];
  const v = await mount([own([{ key: 'm0', role: 'basecolor' }])]);
  assert.equal(row(v).hidden, true, 'no multi-view models on this PC: the front alone');
  store.status.multiview = { available: true };
  await v.update();
  const [front, all] = row(v).byClass('seg-btn');
  const paler = () => row(v).byClass('hint')[0];
  assert.deepEqual([row(v).hidden, front.classList.contains('on'), all.textContent, paler().hidden], [false, true, 'All sides', true]);
  assert.match(all.title, /paler/);
  all.click();
  await flushSettings();
  assert.deepEqual(hub.bodies.at(-1), { mesh: { settings: { refine_all_round: true } } });
  assert.deepEqual([all.classList.contains('on'), paler().hidden], [true, false], 'what it costs is said while it is on');
  store.jobs = [hubJob({ id: 'j_1', stage: 'mesh', tool: 'pixal3d', status: 'running', prop_ids: ['p_1'], progress: {}, errors: {} })];
  await v.update();
  assert.deepEqual([front.disabled, all.disabled], [true, true]);
  store.jobs = [];
  // none for a model without a map of its own (its shape alone is refined), nor for one made here
  const bare = await mount([own([])]);
  store.status.multiview = { available: true };
  await bare.update();
  assert.equal(row(bare).hidden, true);
  const made = await mount([prop(1)]);
  store.status.multiview = { available: true };
  await made.update();
  assert.equal(row(made).hidden, true);
});

test('a model made from the front view alone is refined as it is, also once the multi-view models are here (as the hub has it)', async () => {
  const { meshSource } = await load('stages/rules.js');
  const images = { chosen: 'images/0001.png', candidates: ['images/0001.png', 'images/0002.png'],
    views: [{ view: 'front', src: 'images/0001.png' }, { view: 'back', src: 'images/0002.png' }] };
  const p = prop(1, { images, mesh: { source: meshSource(images), stats: { seconds: 1, seed: 7, mode: 'single', resolution: 1536 } } });
  await mount([p]);
  store.status.multiview = { available: true };
  assert.equal(cannotRefine(store.project.props[0]), '');
});
