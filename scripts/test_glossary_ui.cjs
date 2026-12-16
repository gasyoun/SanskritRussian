const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setImmediate } = require('node:timers/promises');
const { test } = require('node:test');
const vm = require('node:vm');

// Run the actual browser script against a small DOM and manually gated TSVs.
const html = fs.readFileSync(process.env.GLOSSARY_HTML || path.join(__dirname, '..', 'index.html'), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
const header = 'key\tru\tn\tn_total\tn_forms\tupos\n';
const TSV = {
  root_glossary: header + 'gam\tидти\t1\t1\t1\tVERB\nBU\tбыть\t1\t1\t1\tVERB\n',
  lemma_glossary: header + 'mitra\tдруг\t1\t1\t1\tNOUN\n',
  root_provenance: '', lemma_provenance: '', lemma_ambiguity: '',
};

function element() {
  const handlers = {};
  let markup = '';
  return {
    textContent: '', value: '', checked: false,
    get innerHTML() { return markup; },
    set innerHTML(value) { markup = value; this.child = null; },
    dataset: {}, classList: { add() {}, remove() {} },
    addEventListener(kind, fn) { (handlers[kind] ||= []).push(fn); },
    fire(kind) { for (const fn of handlers[kind] || []) fn(); },
    setAttribute() {},
    appendChild(node) { this.child = node; },
  };
}

function app() {
  const pending = {};
  const nodes = Object.fromEntries(['out', 'status', 'count', 'q', 'ru'].map(id => [id, element()]));
  const tabs = ['root', 'lemma'].map(layer => Object.assign(element(), { dataset: { layer } }));
  const timers = [];
  const doc = {
    getElementById(id) { return nodes[id]; },
    createElement: element,
    querySelectorAll() { return tabs; },
    createDocumentFragment() {
      return { children: [], appendChild(node) { this.children.push(node); } };
    },
  };
  const fetch = url => new Promise(resolve => {
    const key = url.replace(/\.tsv$/, '');
    assert.ok(Object.hasOwn(TSV, key), 'expected a local fixture URL');
    (pending[key] ||= []).push(() => resolve({ ok: true, text: async () => TSV[key] }));
  });
  vm.runInNewContext(script, {
    document: doc, fetch, clearTimeout() {}, setTimeout(fn) { timers.push(fn); },
  });
  return {
    nodes,
    tab(layer) { tabs.find(button => button.dataset.layer === layer).fire('click'); },
    type(query) { nodes.q.value = query; nodes.q.fire('input'); timers.shift()(); },
    async release(layer) {
      for (const key of Object.keys(pending).filter(key => key.startsWith(layer + '_'))) {
        for (const resolve of pending[key].splice(0)) resolve();
      }
      await setImmediate();
    },
    cards() { return Array.from(nodes.out.child?.children || [], card => card.innerHTML); },
  };
}

test('typing during the initial load is safe and filters once results arrive', async () => {
  const ui = app();
  assert.doesNotThrow(() => ui.type('gam'));
  assert.match(ui.nodes.status.textContent, /Loading roots/);
  await ui.release('root');
  assert.equal(ui.nodes.count.textContent, '1 roots');
  assert.match(ui.cards()[0], /√gam/);
});

test('a late root response cannot replace the visible lemma results', async () => {
  const ui = app();
  ui.tab('lemma');
  await ui.release('lemma');
  assert.equal(ui.nodes.count.textContent, '1 lemmas');
  assert.match(ui.cards()[0], />mitra</);
  await ui.release('root');
  assert.equal(ui.nodes.count.textContent, '1 lemmas');
  assert.match(ui.cards()[0], />mitra</);
});

test('search while a new tab is pending cannot show cards from the old layer', async () => {
  const ui = app();
  await ui.release('root');
  ui.tab('lemma');
  ui.type('mitra');
  assert.match(ui.nodes.status.textContent, /Loading lemmas/);
  assert.equal(ui.nodes.count.textContent, '');
  assert.equal(ui.cards().length, 0);
  await ui.release('lemma');
  assert.equal(ui.nodes.count.textContent, '1 lemmas');
  assert.match(ui.cards()[0], />mitra</);
});

test('a late lemma response cannot overwrite already cached root results', async () => {
  const ui = app();
  await ui.release('root');
  ui.tab('lemma');
  ui.tab('root');
  ui.nodes.ru.checked = true;
  ui.type('быть');
  assert.match(ui.cards()[0], /√BU/);
  await ui.release('lemma');
  assert.equal(ui.nodes.count.textContent, '1 roots');
  assert.match(ui.cards()[0], /√BU/);
});
