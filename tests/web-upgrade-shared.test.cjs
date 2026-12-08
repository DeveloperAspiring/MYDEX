'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const { SharedBrowserTab } = require('../src/shared-browser-tab.cjs');

const extensionOrigin = 'chrome-extension://' + 'a'.repeat(32);
const otherExtension = 'chrome-extension://' + 'b'.repeat(32);
const origin = 'https://fixture.example';
const click = { selector: 'shared-0123456789abcdef-1', kind: 'click', label: 'Fixture action' };
const fill = { selector: 'shared-0123456789abcdef-2', kind: 'fill', label: 'Fixture field' };
const page = {
  url: origin + '/account?private=MYDEX_TEST_QUERY#fragment',
  title: 'Owned account fixture',
  text: 'Signed-in fixture view',
  controls: [click, fill],
};

function post(code, message, sender = extensionOrigin, token) {
  const [port, key] = code.split('.');
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(message);
    const req = http.request({ hostname: '127.0.0.1', port, path: '/share', method: 'POST', agent: false, headers: {
      origin: sender,
      authorization: 'Bearer ' + (token || key),
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(body),
    } }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, body: JSON.parse(Buffer.concat(chunks).toString()) }));
      response.on('error', reject);
    });
    req.on('error', reject);
    req.end(body);
  });
}

async function paired(t, options) {
  const sharing = new SharedBrowserTab(options);
  t.after(() => sharing.revoke());
  const { code } = await sharing.pair();
  const connected = await post(code, { type: 'connect', origin });
  assert.equal(connected.status, 200);
  assert.match(connected.body.session, /^[a-f0-9]{48}$/);
  return { sharing, code, sync: message => post(code, message, extensionOrigin, connected.body.session), session: connected.body.session };
}

test('shared browser pairs only an extension, rotates the code, enforces site and extension, and redacts URL query', async t => {
  const sharing = new SharedBrowserTab();
  t.after(() => sharing.revoke());
  assert.deepEqual(sharing.status(), { paired: false, waiting: false });
  assert.throws(() => sharing.tool('browser_read', {}), { code: 'BROWSER_SHARED_NOT_READY' });
  const { code } = await sharing.pair();
  assert.deepEqual(sharing.status(), { paired: false, waiting: true });
  assert.equal((await post(code, { type: 'connect', origin }, 'https://fixture.example')).status, 403);
  assert.equal((await post(code, { type: 'connect', origin: origin + '/page' })).status, 400);
  const { body } = await post(code, { type: 'connect', origin });
  assert.deepEqual(sharing.status(), { paired: true, waiting: false });
  assert.equal((await post(code, { type: 'sync', page })).status, 403);
  assert.equal((await post(code, { type: 'sync', page }, otherExtension, body.session)).status, 403);
  assert.equal((await post(code, { type: 'sync', page: { ...page, url: 'https://other.example/' } }, extensionOrigin, body.session)).status, 403);
  assert.throws(() => sharing.tool('browser_read', {}), { code: 'BROWSER_SHARED_NOT_READY' });
  const badControl = { selector: '#password', kind: 'fill', label: 'Do not use' };
  const valid = await post(code, { type: 'sync', page: { ...page, controls: [...page.controls, badControl] } }, extensionOrigin, body.session);
  assert.equal(valid.status, 200);
  const observed = sharing.tool('browser_read', {});
  assert.deepEqual(observed.controls, [click, fill]);
  assert.equal(observed.sourceURL, origin + '/account');
  assert.equal(observed.text, page.text);
  assert.doesNotMatch(JSON.stringify(observed), /MYDEX_TEST_QUERY|#fragment/);
});

test('external click requires one claim; a declined fill and stale element cannot run', async t => {
  const { sharing, sync } = await paired(t);
  assert.equal((await sync({ type: 'sync', page })).status, 200);
  const action = sharing.tool('browser_click', { selector: click.selector });
  assert.equal(action.status, 'awaiting_user');
  assert.equal(action.actionPerformed, false);
  assert.throws(() => sharing.tool('browser_click', { selector: click.selector }), { code: 'BROWSER_SHARED_PENDING' });
  assert.deepEqual(sharing.tool('browser_read', {}).pending, { id: action.id, status: 'awaiting_user' });
  const proposal = (await sync({ type: 'sync', page })).body.proposal;
  assert.equal(proposal.id, action.id);
  assert.equal(proposal.selector, click.selector);
  await sync({ type: 'sync', page, result: { id: action.id, status: 'performed' } });
  assert.deepEqual(sharing.tool('browser_read', {}).pending, { id: action.id, status: 'awaiting_user' });
  assert.equal(sharing.tool('browser_read', {}).lastAction, null);
  assert.equal((await sync({ type: 'claim', id: 'different-action' })).status, 409);
  const claimed = await Promise.all([sync({ type: 'claim', id: action.id }), sync({ type: 'claim', id: action.id })]);
  assert.deepEqual(claimed.map(value => value.status).sort(), [200, 409]);
  assert.equal((await sync({ type: 'sync', page })).body.proposal, null);
  await sync({ type: 'sync', page, result: { id: action.id, status: 'performed' } });
  assert.deepEqual(sharing.tool('browser_read', {}).lastAction, { id: action.id, status: 'performed' });

  const insertion = sharing.tool('browser_fill', { selector: fill.selector, text: 'Fixture insertion' });
  await sync({ type: 'sync', page, result: { id: insertion.id, status: 'declined' } });
  assert.deepEqual(sharing.tool('browser_read', {}).lastAction, { id: insertion.id, status: 'declined' });
  await sync({ type: 'sync', page: { ...page, controls: [] } });
  assert.throws(() => sharing.tool('browser_click', { selector: click.selector }), { code: 'BROWSER_STALE_OBSERVATION' });
});

test('external sharing expires and an explicit unpair removes observed content and pending permission', async t => {
  let timestamp = 10_000;
  const { sharing, sync } = await paired(t, { now: () => timestamp });
  await sync({ type: 'sync', page });
  sharing.tool('browser_click', { selector: click.selector });
  timestamp += 20_001;
  assert.throws(() => sharing.tool('browser_read', {}), { code: 'BROWSER_SHARED_NOT_READY' });
  assert.equal((await sync({ type: 'sync', page })).status, 403);
  sharing.revoke();
  assert.deepEqual(sharing.status(), { paired: false, waiting: false });
  assert.throws(() => sharing.tool('browser_read', {}), { code: 'BROWSER_SHARED_NOT_READY' });
  await assert.rejects(sync({ type: 'sync', page }), { code: 'ECONNREFUSED' });
});
