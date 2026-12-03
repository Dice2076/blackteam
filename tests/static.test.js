'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readIndex, extractInlineScripts } = require('./helpers');

const html = readIndex();
const scripts = extractInlineScripts(html);

test('index.html has inline scripts and every one parses', () => {
  assert.ok(scripts.length >= 2, 'expected tailwind config + app script');
  scripts.forEach((s, i) => {
    assert.doesNotThrow(() => new vm.Script(s.code, { filename: `inline-script-${i}.js` }), `inline script #${i} must parse`);
  });
});

test('no admin password stored or compared in the frontend', () => {
  assert.ok(!html.includes('adminPassword'), 'index.html must not mention adminPassword');
  assert.ok(!html.includes('state.adminPassword'), 'no state.adminPassword');
  assert.ok(!/changeAdminPassword|newAdminPasswordInput|adminPasswordInput/.test(html), 'old password UI must be gone');
  // No comparison of an input value against something password-like.
  assert.ok(!/===?\s*state\.\w*pass/i.test(html), 'no browser-side comparison against state.*pass*');
  assert.ok(!/\bpass(word|wd|code)?\s*[:=]\s*['"`][^'"`\s]+['"`]/i.test(html), 'no password literal assignment');
  // DEFAULT_STATE must not carry any password-ish key.
  const m = html.match(/const DEFAULT_STATE = \{([\s\S]*?)\n    \};/);
  assert.ok(m, 'DEFAULT_STATE found');
  assert.ok(!/pass/i.test(m[1]), 'DEFAULT_STATE has no password key');
});

test('admin auth uses Supabase Auth and the admin check', () => {
  assert.ok(html.includes('auth.signInWithPassword'), 'signInWithPassword used');
  assert.ok(html.includes('auth.signOut'), 'signOut used');
  assert.ok(html.includes('onAuthStateChange'), 'session restored via onAuthStateChange');
  assert.ok(html.includes("rpc('is_blackteam_admin')"), 'admin check via is_blackteam_admin RPC');
});

test('in-app SQL helper no longer hands out an allow-all policy', () => {
  assert.ok(!/using\s*\(\s*true\s*\)\s*with\s+check\s*\(\s*true\s*\)/i.test(html));
});

test('pushStateToSupabase is gated on isAdmin', () => {
  const fn = html.match(/async function pushStateToSupabase\(\) \{([\s\S]*?)\n    \}/);
  assert.ok(fn, 'pushStateToSupabase found');
  assert.match(fn[1], /!isAdmin/);
});
