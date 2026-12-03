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

const hub = { calls: [], bodies: [] };
const answer = (body) => ({ status: 200, text: async () => JSON.stringify(body) });
globalThis.fetch = async (path, init = {}) => {
  const method = init.method || 'GET';
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : null;
  hub.calls.push(`${method} ${path}`);
  if (method !== 'GET') hub.bodies.push(body);
  if (path === '/api/jobs' && method === 'POST') {
    return answer(hubJob({ id: 'j_1', stage: 'mesh', tool: 'pixal3d', status: 'queued', prop_ids: body.prop_ids, progress: {} }));
  }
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
/** The stage on `props`, the first one on the workbench with its model in the viewer. */
async function mount(props, hi3d = { available: true, code: true }) {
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
  const host = new FakeEl('div');
  const ctx = { selectedId: 'p_1', stageId: 'refine', project: store.project, select() {}, goto() {}, moving: false };
  REFINE.mount(host, ctx);
  await settle();
  const update = async () => {
    REFINE.update(ctx);
    await settle();
  };
  const [original, refined] = host.byClass('sv-viewer-tools')[0].byClass('seg-btn');
  return {
    host, ctx, update, original, refined,
    go: host.byClass('ms-go')[0],
    brushes: () => !host.byClass('pt-layer')[0].hidden,
    side: (words) => host.byClass('sv-foot')[0].all((e) => e.tagName === 'BUTTON' && e.textContent.includes(words))[0],
    chip: () => host.byClass('sv-badges')[0]?.textContent ?? '',
  };
}

test('which models can be refined, what a tile says, and the box beside it', async () => {
  const imported = prop(4, { mesh: { imported: { materials: [] } } });
  imported.omnitexture.settings.examples = { front: 'omnitexture/given/front-0a1b2c.png' };
  const texture = prop(5, { images: { settings: { tileable: true } } });
  const props = [prop(1), prop(2, { refined: 2, chosen: true }), prop(3, { made: false, chosen: true }), imported, texture];
  await mount(props);
  assert.deepEqual(props.map(cannotRefine), ['', '', 'No 3D model yet: it is made in 3D first', '',
    'A tileable texture: it has no 3D model'], 'the artist\'s own model too, with a Front picture given');
  const bare = prop(4, { mesh: { imported: { materials: [] } } });
  assert.equal(cannotRefine(bare), 'Your own model needs a Front picture to be refined by');
  assert.deepEqual([REFINE.tileCheck(bare), REFINE.status(bare).state], [null, 'unreachable']);
  // A model of another picture than the prop has now is made again first: no box, no refinement.
  const older = prop(1, { chosen: true, images: { chosen: 'images/0002.png', candidates: ['images/0001.png', 'images/0002.png'] } });
  assert.equal(cannotRefine(older), 'Made from an older picture: make it again in 3D first');
  assert.deepEqual([REFINE.tileCheck(older), refineBatch([older])], [null, []]);
  assert.deepEqual(props.slice(0, 4).map((p) => REFINE.status(p)), [
    { state: 'idle', message: 'Not chosen: stays as it was made' }, { state: 'done', message: 'Refined at 1536 → 1536' },
    { state: 'unreachable', message: 'No 3D model yet: it is made in 3D first' },
    { state: 'idle', message: 'Not chosen: stays as it was made' }]);
  // A box only where a model can be refined, ticked for the chosen.
  assert.deepEqual(props.map((p) => REFINE.tileCheck(p)?.on ?? null), [false, true, null, false, null]);
  assert.equal(REFINE.tileCheck(props[0]).title, 'Choose it for 3D-Refine');
  assert.equal(REFINE.tileCheck({ ...props[0], draft: true }), null);
  // A click on the box chooses the prop, saved as a setting of its 3D stage (never the job's parameter "refine").
  REFINE.checkTile('p_1');
  assert.equal(REFINE.tileCheck(store.project.props[0]).on, true);
  assert.deepEqual(REFINE.status(store.project.props[0]), { state: 'idle', message: 'Chosen: waits for “3D-Refine the chosen”' });
  await flushSettings();
  assert.deepEqual([changes(), hub.bodies], [['PATCH /api/projects/Props/props/p_1'], [{ mesh: { settings: { refine_chosen: true } } }]]);
  REFINE.checkTile('p_1');
  assert.equal(REFINE.tileCheck(store.project.props[0]).on, false);
  REFINE.checkTile('p_3');
  assert.equal(store.project.props[2].mesh.settings.refine_chosen, true, 'a model that cannot be refined stays as it was');
  REFINE.checkTile('p_4');
  assert.equal(store.project.props[3].mesh.settings.refine_chosen, true, 'the artist\'s own model is chosen');
  assert.deepEqual([REFINE.enter.label, typeof REFINE.enter.run], ['3D-Refine', 'undefined'], 'the way in queues nothing');
});

test('"3D-Refine the chosen" asks the 3D stage for a job of the ticked props with the passes; once all are refined, again', async () => {
  const props = [prop(1), prop(2, { chosen: true }), prop(3, { refined: 1, chosen: true }), prop(4, { made: false, chosen: true })];
  const v = await mount(props);
  assert.deepEqual(refineBatch(props).map((p) => p.id), ['p_2'], 'the chosen models not refined yet');
  assert.deepEqual(refineBatch(props, { again: true }).map((p) => p.id), ['p_3']);
  assert.deepEqual([v.go.textContent, v.go.disabled], ['3D-Refine the chosen1', false]);
  REFINE.checkTile('p_1');
  await settle();
  assert.equal(v.go.textContent, '3D-Refine the chosen2');
  v.go.click();
  await settle();
  assert.deepEqual(hub.bodies.at(-1), { stage: 'mesh', project: 'Props', prop_ids: ['p_1', 'p_2'], params: { refine: true } },
    'each prop in its own passes: the job names none');
  // Their models are being made: the buttons wait, nothing leads on, and they are not asked for again.
  store.jobs = [hubJob({ id: 'j_1', stage: 'mesh', tool: 'pixal3d', status: 'running', prop_ids: ['p_1', 'p_2'], progress: { done: 0, total: 2, fraction: 0.1 } })];
  await v.update();
  assert.deepEqual(refineBatch(store.project.props).map((p) => p.id), []);
  assert.deepEqual(v.host.byClass('ms-go').map((b) => [b.textContent, b.disabled]), [['Refining…', true]]);
  assert.deepEqual([v.side('Refining…').disabled, v.side('Back to the original')?.hidden ?? true], [true, true]);
  assert.deepEqual(REFINE.ctaEnabled(), { enabled: false, blocked: true, hint: 'The 3D models are being made. Wait until they are done.' });
  assert.equal(viewer.shown.length > 0 && v.host.byClass('sv-viewer-msg')[0].hidden, false, 'no model shows while models are made');
  store.jobs = [];
  assert.deepEqual(REFINE.ctaEnabled(), { enabled: true });
  // Every chosen model refined: once more, asked first.
  const again = await mount([prop(1, { refined: 1, chosen: true }), prop(2)]);
  assert.deepEqual([again.go.textContent, again.go.disabled], ['3D-Refine the chosen again1', false]);
  again.go.click();
  await settle();
  assert.match(dialog().textContent, /Refine 1 prop once more\?/);
  press('Refine them again');
  await settle();
  assert.deepEqual(hub.bodies.at(-1), { stage: 'mesh', project: 'Props', prop_ids: ['p_1'], params: { refine: true } });
  // While the refined model is refined once more, there is no going back to its original.
  assert.equal(again.side('Back to the original').hidden, false);
  store.jobs = [hubJob({ id: 'j_1', stage: 'mesh', tool: 'pixal3d', status: 'running', prop_ids: ['p_1'], progress: { done: 0, total: 1, fraction: 0.1 } })];
  await again.update();
  assert.deepEqual([again.side('Back to the original').hidden, again.side('Refining…').disabled], [true, true]);
  store.jobs = [];
  // "Textures: OFF", beside it: the same props' shapes alone (the job's own choice, as in 3D), the panel's button too;
  // the project keeps the choice for this stage alone.
  const plainly = await mount([prop(1, { chosen: true })]);
  const [textures] = plainly.host.byClass('ms-textures');
  assert.equal(textures.textContent, 'Textures:ONOFF');
  textures.byClass('seg-btn')[1].click();
  assert.deepEqual(store.project.ui.textures, { refine: false });
  plainly.go.click();
  await settle();
  assert.deepEqual(hub.bodies.at(-1), { stage: 'mesh', project: 'Props', prop_ids: ['p_1'], params: { refine: true, textured: false } });
  store.jobs = [];
  plainly.side('Refine this model').click();
  await settle();
  assert.deepEqual(hub.bodies.at(-1), { stage: 'mesh', project: 'Props', prop_ids: ['p_1'], params: { refine: true, textured: false } });
  await new Promise((resolve) => realTimeout(resolve, 450));          // (the project's saved, after its pause)
  assert.deepEqual(hub.bodies.at(-1), { ui: { textures: { refine: false } } });
  // Nothing chosen: the button says what to do.
  const none = await mount([prop(1), prop(2)]);
  assert.deepEqual([none.go.textContent, none.go.disabled, none.go.title],
    ['3D-Refine the chosen', true, 'Choose props first: tick the boxes beside them on the left.']);
  assert.equal(none.host.byClass('seg-btn').find((b) => b.textContent === 'ON').classList.contains('on'), true,
    'another project: textures ON');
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

test('"Original | Refined": the refined model shows first, the kept original a click away; the brushes work on the prop’s model alone', async () => {
  const v = await mount([prop(1, { refined: 1 })]);
  const on = () => [v.original, v.refined].map((b) => b.classList.contains('on'));
  assert.deepEqual([v.original.textContent, v.refined.textContent], ['Original', 'Refined']);
  assert.deepEqual([on(), v.refined.disabled], [[false, true], false]);
  assert.ok(viewer.shown.at(-1).includes('mesh/mesh.glb'), 'the refined model: the prop’s own');
  assert.equal(v.brushes(), true);
  v.original.click();
  await settle();
  assert.ok(viewer.shown.at(-1).includes(ORIGINAL), 'the model as it was, kept beside the refined one');
  assert.deepEqual([on(), v.brushes()], [[true, false], false], 'the kept original is never sculpted');
  v.refined.click();
  await settle();
  assert.ok(viewer.shown.at(-1).includes('mesh/mesh.glb'));
  assert.deepEqual([on(), v.brushes()], [[false, true], true]);
  // A model not refined yet is the original, with the brushes; "Refined" cannot be picked.
  const plain = await mount([prop(1)]);
  assert.deepEqual([[plain.original, plain.refined].map((b) => b.classList.contains('on')), plain.refined.disabled], [[true, false], true]);
  assert.ok(viewer.shown.at(-1).includes('mesh/mesh.glb'));
  assert.equal(plain.brushes(), true);
  assert.equal(plain.chip(), 'Not chosen: stays as it was made');
  assert.equal(plain.side('Back to the original').hidden, true);
  assert.equal(plain.side('Refine this model').disabled, false);
  // A click on "Original" there changes nothing - and the refinement that follows shows itself, not the kept original.
  plain.original.click();
  await settle();
  store.project.props[0] = prop(1, { refined: 1 });
  store.bust['mesh:p_1'] = 12345;         // (a finished job's: the file is another one)
  await plain.update();
  assert.ok(viewer.shown.at(-1).includes('mesh/mesh.glb'));
  assert.deepEqual([plain.original, plain.refined].map((b) => b.classList.contains('on')), [false, true]);
  assert.equal(plain.brushes(), true);
  // ... as one more refinement does while the artist looks at the original.
  plain.original.click();
  await settle();
  assert.ok(viewer.shown.at(-1).includes(ORIGINAL));
  store.project.props[0] = prop(1, { refined: 2 });
  store.bust['mesh:p_1'] = 12346;
  await plain.update();
  assert.ok(viewer.shown.at(-1).includes('mesh/mesh.glb'));
  // A model without its texture says that it stays so.
  const bare = await mount([prop(1, { mesh: { textured: false } })]);
  const said = (view) => view.host.byClass('hint').filter((e) => !e.hidden).map((e) => e.textContent);
  assert.ok(said(bare).includes('This model has no texture, and a refinement gives it none: its shape alone is refined.'));
  assert.equal(said(plain).some((words) => /no texture/.test(words)), false);
  // A model that cannot be refined: nothing to compare, no switch, the reason said once, under its name.
  const none = await mount([prop(1, { images: { chosen: 'images/0002.png', candidates: ['images/0001.png', 'images/0002.png'] } })]);
  assert.equal(none.original.parentNode.hidden, true);
  assert.equal(none.side('Refine this model').disabled, true);
  const reason = 'Made from an older picture: make it again in 3D first';
  assert.equal(none.host.all((e) => !e.hidden && e.children.length === 1 && typeof e.children[0] === 'string'
    && e.textContent.startsWith(reason)).length, 1);
});

test('the artist’s own model is refined by the Front picture given in the panel: any passes, 1.5K at first, its shape alone without a map of its own', async () => {
  const own = (maps = [], front = 'omnitexture/given/front-0a1b2c.png') => {
    const p = prop(1, { chosen: true, mesh: { source: 'mesh/import_001/dragon.obj', stats: { seconds: 0.5 },
      settings: { refine_chosen: true }, imported: { materials: [{ name: 'default', maps }] } } });
    if (front) p.omnitexture.settings.examples = { front };
    return p;
  };
  // without a Front picture: the panel's slot asks for one, and nothing can be refined yet
  const none = await mount([own([], null)]);
  const [slot] = none.host.byClass('ot-given');
  assert.deepEqual([slot.hidden, slot.byClass('ot-slot').length], [false, 1], 'the Front slot alone');
  assert.match(slot.textContent, /^Hi3D refines the shape by this front picture:/);
  assert.equal(none.side('Refine this model').disabled, true);
  assert.equal(REFINE.tileChoice(store.project.props[0]), null);
  const v = await mount([own()]);
  const said = () => v.host.byClass('hint').filter((e) => !e.hidden).map((e) => e.textContent);
  assert.equal(v.side('Refine this model').disabled, false);
  assert.ok(said().some((words) => words.startsWith('Your own model was made from no picture')));
  assert.ok(said().includes('This model has no texture, and a refinement gives it none: its shape alone is refined.'));
  const offer = REFINE.tileChoice(store.project.props[0]);
  assert.deepEqual(offer.options.map((o) => o.label), ['1K', '1.5K', '1K+1.5K', '1.5K+1.5K']);
  assert.equal(offer.value, '1536');
  v.side('Refine this model').click();
  await settle();
  assert.deepEqual(hub.bodies.at(-1), { stage: 'mesh', project: 'Props', prop_ids: ['p_1'], params: { refine: true } },
    'the hub sends the Front picture and has the 3D generator draw the model for its texture');
  store.jobs = [];
  // with a base colour map, its texture is made again on the new shape
  const mapped = await mount([own([{ key: 'm0', role: 'basecolor' }])]);
  assert.equal(mapped.host.byClass('hint').some((e) => !e.hidden && /has no texture/.test(e.textContent)), false);
});

test('"Back to the original": asked first, then the prop has its model as it was and the viewport loads the file anew', async () => {
  const v = await mount([prop(1, { refined: 1 })]);
  const refinedUrl = viewer.shown.at(-1);
  const back = v.side('Back to the original');
  assert.equal(back.hidden, false);
  assert.equal(v.side('Refine it once more').disabled, false);
  back.click();
  await settle();
  assert.match(dialog().textContent, /Go back to the original 3D model\?/);
  press('Cancel');
  await settle();
  assert.deepEqual(changes(), [], 'not agreed: nothing changes');
  back.click();
  await settle();
  press('Back to the original');
  await settle();
  assert.deepEqual(changes(), ['POST /api/projects/Props/props/p_1/mesh/unrefine?glb=mesh%2Fmesh.glb']);
  assert.equal(store.project.props[0].mesh.refined, undefined);
  const now = viewer.shown.at(-1);
  assert.ok(now.includes('mesh/mesh.glb') && now !== refinedUrl, 'the same file name holds another model: it is loaded anew');
  assert.deepEqual([v.refined.disabled, v.original.classList.contains('on'), back.hidden], [true, true, true]);
  assert.equal(v.brushes(), true, 'the brushes are on the model that is back');
  assert.equal(REFINE.status(store.project.props[0]).message, 'Not chosen: stays as it was made');
});

test('the passes are the prop’s own, on its tile while it is chosen: the one at its model’s grid at first, no 1K shown for a model made at 1536', async () => {
  const at = (resolution, picked = null) => prop(1, { mesh: { stats: { seconds: 190, seed: 7, resolution }, settings: { refine_chosen: true, refine_passes: picked } } });
  assert.equal(REFINE.tileChoice(prop(1)), null, 'not chosen: no passes on its tile');
  const shown = (p) => {
    const offer = REFINE.tileChoice(p);
    return offer.options.map((o) => `${o.label}${o.value === offer.value ? '*' : ''}`);
  };
  // made at 1024: every choice, and it stays at 1024 unless the artist picks another
  await mount([at(1024)]);
  assert.deepEqual(shown(store.project.props[0]), ['1K*', '1.5K', '1K+1.5K', '1.5K+1.5K']);
  assert.match(REFINE.tileChoice(store.project.props[0]).options[1].title, /^One pass at the 1536 grid/);
  REFINE.chooseTile('p_1', '1024,1536');
  assert.deepEqual(store.project.props[0].mesh.settings.refine_passes, [1024, 1536]);
  await flushSettings();
  assert.deepEqual(hub.bodies.at(-1), { mesh: { settings: { refine_passes: [1024, 1536] } } });
  assert.deepEqual(shown(store.project.props[0]), ['1K', '1.5K', '1K+1.5K*', '1.5K+1.5K']);
  // made at 1536: the choices with 1K in them are not offered, and one picked earlier does not count
  await mount([at(1536, [1024, 1536])]);
  assert.deepEqual(shown(store.project.props[0]), ['1.5K*', '1.5K+1.5K']);
  REFINE.chooseTile('p_1', '1536,1536');
  assert.deepEqual(shown(store.project.props[0]), ['1.5K', '1.5K+1.5K*']);
  // a model from before its grid was noted: its prop's Quality
  assert.deepEqual(shown(prop(1, { mesh: { settings: { refine_chosen: true, resolution: 1024 } } })), ['1K*', '1.5K', '1K+1.5K', '1.5K+1.5K']);
  // none where the model cannot be refined, and the panel has no passes of its own any more
  assert.equal(REFINE.tileChoice(prop(3, { made: false })), null);
  const v = await mount([at(1536)]);
  assert.equal(v.host.textContent.includes('Passes'), false);
});
