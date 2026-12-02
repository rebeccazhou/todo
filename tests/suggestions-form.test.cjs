const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function formFixture({ vault, invoke, savedStore, workspace = false } = {}) {
  class Element {
    value = ''; textContent = ''; disabled = false; listeners = {}; open = false;
    addEventListener(event, callback) { this.listeners[event] = callback; }
    setAttribute(name, value) { this[name] = value; }
    append() {} replaceChildren() {} focus() { this.focused = true; }
    showModal() { this.open = true; } close() { this.open = false; }
    async fire(event = 'click') { return this.listeners[event]?.({ target: this }); }
  }
  const nodes = new Map();
  const get = (selector) => {
    if (selector === '[data-view="granola"]') return null;
    if (!nodes.has(selector)) nodes.set(selector, new Element());
    return nodes.get(selector);
  };
  const saved = savedStore || new Map();
  const requests = [];
  const events = {};
  const nativeCalls = [];
  const state = { user: { id: 'owner' }, workspace: workspace ? { id: 'workspace' } : null, tasks: [], categories: [], snapshot: new Map() };
  let response = { data: { suggestions: [], scanned: 2, cursor: null } };
  const context = {
    GranolaSuggestions: require('../granola.js'), state,
    ...(vault || invoke ? { __TAURI__: { core: { invoke: async (command, args) => {
      nativeCalls.push({ command, args });
      if (invoke) return invoke(command, args);
      if (command === 'granola_key_load') return vault.get(args.account) ?? null;
      if (command === 'granola_key_save') { vault.set(args.account, args.apiKey); return; }
      if (command === 'granola_key_clear') { vault.delete(args.account); return; }
      throw new Error('Unexpected credential command');
    } } } } : {}),
    document: { querySelector: get, createElement: () => new Element(), addEventListener: (event, callback) => { events[event] = callback; } },
    localStorage: { getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) },
    window: { addEventListener: (event, callback) => { events[event] = callback; } },
    elements: { content: new Element() }, MutationObserver: class { observe() {} },
    setInterval: callback => { events.timer = callback; },
    supabaseClient: { functions: { invoke: async (name, options) => { requests.push({ name, body: options.body }); return response; } } },
  };
  vm.runInNewContext(fs.readFileSync('suggestions.js', 'utf8'), context);
  return { get, saved, requests, nativeCalls, state, events, render: () => context.GranolaInbox.render(), ready: () => new Promise(setImmediate), setResponse: value => { response = value; } };
}

test('checking with a missing name retains the masked key and retry uses it', async () => {
  const f = formFixture();
  f.get('#granolaKey').value = 'fake-session-key';
  await f.get('#granolaSync').fire();
  assert.equal(f.get('#granolaKey').value, 'fake-session-key');
  assert.match(f.get('#suggestionsStatus').textContent, /Enter your name/);
  assert.equal(f.get('#granolaNames').focused, true);
  assert.equal(f.requests.length, 0);
  f.get('#granolaNames').value = 'Rebecca, Rebecca Zhou';
  await f.get('#granolaSync').fire();
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].body.apiKey, 'fake-session-key');
  assert.equal(f.get('#granolaKey').value, 'fake-session-key');
  assert.equal(f.get('#suggestionsStatus').textContent, '');
  assert.equal([...f.saved.values()].some(value => value.includes('fake-session-key')), false);
});

test('save is explicit, failures retain the key, clear prevents reuse', async () => {
  const f = formFixture();
  f.get('#granolaKey').value = 'fake-saved-key';
  await f.get('#granolaSaveKey').fire();
  assert.match(f.get('#granolaKeyStatus').textContent, /saved for this session/);
  f.get('#granolaNames').value = 'Rebecca';
  f.setResponse({ data: { error: 'API key was rejected' } });
  await f.get('#granolaSync').fire();
  assert.match(f.get('#suggestionsStatus').textContent, /API key was rejected/);
  assert.equal(f.get('#granolaKey').value, 'fake-saved-key');
  assert.equal(f.get('#granolaSync').disabled, false);
  await f.get('#granolaClearKey').fire();
  assert.equal(f.get('#granolaKey').value, '');
  assert.equal(f.get('#granolaClearKey').disabled, true);
  await f.get('#granolaSync').fire();
  assert.equal(f.requests.length, 1);
  assert.match(f.get('#suggestionsStatus').textContent, /Enter your Granola API key/);
});

test('switching accounts clears the session key and reopening the form does not', async () => {
  const f = formFixture();
  f.get('#granolaKey').value = 'fake-owner-key';
  await f.get('#granolaSaveKey').fire();
  f.render();
  f.events.focus();
  assert.equal(f.get('#granolaKey').value, 'fake-owner-key');
  f.state.user = { id: 'other-account' };
  f.events.focus();
  assert.equal(f.get('#granolaKey').value, '');
  assert.match(f.get('#granolaKeyStatus').textContent, /No saved key/);
});

test('Mac save restores the key in a fresh app session and clear removes it persistently', async () => {
  const vault = new Map();
  const first = formFixture({ vault });
  await first.ready();
  first.get('#granolaKey').value = 'fake-persistent-key';
  await first.get('#granolaSaveKey').fire();
  assert.match(first.get('#granolaKeyStatus').textContent, /Saved in macOS Keychain/);
  assert.equal(vault.get('owner'), 'fake-persistent-key');
  const restarted = formFixture({ vault });
  await restarted.ready();
  assert.equal(restarted.get('#granolaKey').value, 'fake-persistent-key');
  assert.match(restarted.get('#granolaKeyStatus').textContent, /Saved in macOS Keychain/);
  restarted.get('#granolaNames').value = 'Rebecca';
  await restarted.get('#granolaSync').fire();
  assert.equal(restarted.requests[0].body.apiKey, 'fake-persistent-key');
  assert.equal(restarted.nativeCalls.filter(call => call.command === 'granola_key_save').length, 0, 'Checking does not rewrite an unchanged saved key');
  assert.equal([...restarted.saved.values()].some(value => value.includes('fake-persistent-key')), false);
  await restarted.get('#granolaClearKey').fire();
  const afterClear = formFixture({ vault });
  await afterClear.ready();
  assert.equal(afterClear.get('#granolaKey').value, '');
  assert.equal(vault.size, 0);
});

test('Keychain failures preserve the entered key without claiming it was saved', async () => {
  const f = formFixture({ invoke: async command => {
    if (command === 'granola_key_load') return null;
    throw new Error('Keychain is locked');
  } });
  await f.ready();
  f.get('#granolaKey').value = 'fake-unsaved-key';
  await f.get('#granolaSaveKey').fire();
  assert.equal(f.get('#granolaKey').value, 'fake-unsaved-key');
  assert.match(f.get('#granolaKeyStatus').textContent, /Keychain is locked/);
  assert.doesNotMatch(f.get('#granolaKeyStatus').textContent, /Saved in macOS Keychain/);
  assert.equal(f.get('#granolaSaveKey').disabled, false);
});

test('a late Keychain load cannot overwrite a typed replacement or another account', async () => {
  let resolveLoad;
  const f = formFixture({ invoke: command => command === 'granola_key_load' ? new Promise(resolve => { resolveLoad = resolve; }) : Promise.resolve() });
  await f.ready();
  f.get('#granolaKey').value = 'fake-replacement';
  resolveLoad('fake-old-key');
  await f.ready();
  assert.equal(f.get('#granolaKey').value, 'fake-replacement');
  await f.get('#granolaSaveKey').fire();
  assert.match(f.get('#granolaKeyStatus').textContent, /Saved in macOS Keychain/);
  f.state.user = { id: 'another-user' };
  f.render();
  await f.ready();
  resolveLoad(null);
  await f.ready();
  assert.equal(f.get('#granolaKey').value, '');
});

test('a saved connection syncs on reopen when due, without repeated requests on focus or polling', async () => {
  const vault = new Map([['owner', 'fake-hourly-key']]);
  const savedStore = new Map([['granola-suggestions-v1:owner:names', 'Rebecca']]);
  const f = formFixture({ vault, savedStore, workspace: true });
  await f.ready();
  assert.equal(f.requests.length, 1);
  f.events.focus(); f.events.timer();
  await f.ready();
  assert.equal(f.requests.length, 1);
  const reopened = formFixture({ vault, savedStore, workspace: true });
  await reopened.ready();
  assert.equal(reopened.requests.length, 0);
  const metadata = JSON.parse(savedStore.get('granola-suggestions-v1:owner:sync'));
  metadata.lastSuccess = Date.now() - 3600001;
  metadata.lastAttempt = Date.now() - 3600001;
  savedStore.set('granola-suggestions-v1:owner:sync', JSON.stringify(metadata));
  const later = formFixture({ vault, savedStore, workspace: true });
  await later.ready();
  assert.equal(later.requests.length, 1);
});

test('pausing auto sync prevents background requests after reconnecting', async () => {
  const f = formFixture({ vault: new Map([['owner', 'fake-paused-key']]), workspace: true, savedStore: new Map([
    ['granola-suggestions-v1:owner:names', 'Rebecca'], ['granola-suggestions-v1:owner:auto', 'false'],
  ]) });
  await f.ready(); f.events.timer(); f.events.focus();
  await f.ready();
  assert.equal(f.requests.length, 0);
});
