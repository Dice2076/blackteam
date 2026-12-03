'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const INDEX_PATH = path.join(ROOT, 'index.html');
const MIGRATIONS_DIR = path.join(ROOT, 'supabase', 'migrations');

function readIndex() {
  return fs.readFileSync(INDEX_PATH, 'utf8');
}

/** Returns [{ attrs, code }] for every <script> element without a src attribute. */
function extractInlineScripts(html) {
  const out = [];
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    if (/\bsrc\s*=/.test(m[1])) continue;
    out.push({ attrs: m[1], code: m[2] });
  }
  return out;
}

function findSecureMigration() {
  const files = fs.readdirSync(MIGRATIONS_DIR).filter(f => /_secure_rls\.sql$/.test(f));
  if (files.length !== 1) throw new Error(`expected exactly one *_secure_rls.sql, found ${files.length}`);
  return { name: files[0], sql: fs.readFileSync(path.join(MIGRATIONS_DIR, files[0]), 'utf8') };
}

/* ---------------- Minimal browser sandbox for the app script ---------------- */

function makeElement(id) {
  const classes = new Set();
  return {
    id,
    value: '',
    innerHTML: '',
    textContent: '',
    className: '',
    checked: false,
    disabled: false,
    style: {},
    dataset: {},
    classList: {
      add: (...c) => c.forEach(x => classes.add(x)),
      remove: (...c) => c.forEach(x => classes.delete(x)),
      toggle: (c, force) => {
        const on = force === undefined ? !classes.has(c) : !!force;
        if (on) classes.add(c); else classes.delete(c);
        return on;
      },
      contains: c => classes.has(c)
    },
    focus() {},
    select() {},
    setSelectionRange() {},
    appendChild() {},
    removeChild() {},
    addEventListener() {},
    querySelectorAll: () => [],
    querySelector: () => null
  };
}

/**
 * Fake supabase-js v2 client. `opts.isAdmin` controls the RPC answer,
 * `opts.signInOk` controls signInWithPassword, `opts.requests` seeds rows
 * returned from blackteam_requests selects.
 */
function makeFakeSupabase(opts = {}) {
  const calls = [];
  let authCb = null;
  const session = { user: { id: '11111111-1111-1111-1111-111111111111' }, access_token: 'x' };

  function builder(table) {
    const op = { table, kind: 'select', filters: [] };
    calls.push(op);
    const result = () => {
      if (op.kind === 'select' && table === 'blackteam_store') {
        return { data: opts.storePayload ? { payload: opts.storePayload } : null, error: opts.storePayload ? null : { code: 'PGRST116' } };
      }
      if (op.kind === 'select' && table === 'blackteam_requests') {
        return { data: opts.requests || [], error: null };
      }
      return { data: null, error: null };
    };
    const b = {
      select() { return b; },
      eq(col, val) { op.filters.push([col, val]); return b; },
      order() { return b; },
      limit() { return b; },
      single() { return b; },
      insert(row) { op.kind = 'insert'; op.row = row; return b; },
      update(row) { op.kind = 'update'; op.row = row; return b; },
      upsert(row) { op.kind = 'upsert'; op.row = row; return b; },
      delete() { op.kind = 'delete'; return b; },
      then(res, rej) { return Promise.resolve(result()).then(res, rej); }
    };
    return b;
  }

  const client = {
    calls,
    from: builder,
    rpc(name) {
      calls.push({ kind: 'rpc', name });
      return Promise.resolve({ data: name === 'is_blackteam_admin' ? !!opts.isAdmin : null, error: null });
    },
    channel() {
      const ch = { on() { return ch; }, subscribe() { return ch; } };
      return ch;
    },
    auth: {
      onAuthStateChange(cb) {
        authCb = cb;
        setTimeout(() => cb('INITIAL_SESSION', opts.initialSession ? session : null), 0);
        return { data: { subscription: { unsubscribe() {} } } };
      },
      async signInWithPassword({ email, password }) {
        calls.push({ kind: 'signIn', email, hasPassword: !!password });
        if (opts.signInOk === false) return { data: { session: null }, error: { message: 'bad' } };
        setTimeout(() => authCb && authCb('SIGNED_IN', session), 0);
        return { data: { session, user: session.user }, error: null };
      },
      async signOut() {
        calls.push({ kind: 'signOut' });
        setTimeout(() => authCb && authCb('SIGNED_OUT', null), 0);
        return { error: null };
      }
    }
  };
  return client;
}

/** Boots the app script from index.html inside a vm context. */
function bootApp({ supabase, localStorageSeed = {}, confirmAnswer = true } = {}) {
  const html = readIndex();
  const scripts = extractInlineScripts(html);
  const appScript = scripts.find(s => s.code.includes('DEFAULT_STATE'));
  if (!appScript) throw new Error('app script not found');

  const elements = new Map();
  const store = new Map(Object.entries(localStorageSeed));
  const toasts = [];
  const body = makeElement('body');

  const document = {
    body,
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, makeElement(id));
      return elements.get(id);
    },
    querySelectorAll: () => [],
    querySelector: () => null,
    createElement: tag => makeElement(tag),
    execCommand() {}
  };

  const fakeClient = supabase || makeFakeSupabase();
  const ctx = {
    console,
    setTimeout,
    clearTimeout,
    Promise,
    Date,
    Math,
    JSON,
    document,
    navigator: { userAgent: 'node-test', clipboard: { writeText: () => Promise.resolve() } },
    localStorage: {
      getItem: k => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: k => store.delete(k)
    },
    confirm: () => confirmAnswer,
    alert: () => {},
    supabase: { createClient: () => fakeClient }
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  // Capture toasts by wrapping the toast element's textContent writes.
  const toastEl = document.getElementById('toast');
  Object.defineProperty(toastEl, 'textContent', {
    get() { return toasts[toasts.length - 1] || ''; },
    set(v) { toasts.push(v); }
  });

  new vm.Script(appScript.code, { filename: 'index.html#app' }).runInContext(ctx);
  const evalIn = code => new vm.Script(code).runInContext(ctx);
  return { ctx, evalIn, document, store, toasts, client: fakeClient };
}

const flush = async (n = 5) => {
  for (let i = 0; i < n; i++) await new Promise(r => setTimeout(r, 0));
};

module.exports = {
  ROOT,
  readIndex,
  extractInlineScripts,
  findSecureMigration,
  makeFakeSupabase,
  bootApp,
  flush
};
