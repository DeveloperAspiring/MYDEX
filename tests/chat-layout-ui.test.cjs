'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { test } = require('node:test');
const { WebService } = require('../src/web-tools.cjs');

const runtimeRoot = path.resolve(process.env.MYDEX_WEB_RUNTIME_DIR || path.join(__dirname, '../.build/inputs/web'));
const indexUrl = pathToFileURL(path.join(__dirname, '../ui/index.html')).href;

async function readLayout(page) {
  return page.evaluate(() => {
    const bounds = selector => {
      const node = document.querySelector(selector);
      const { x, y, width, height, right, bottom } = node.getBoundingClientRect();
      const onTop = node.contains(document.elementFromPoint(x + width / 2, y + height / 2));
      return { width, height, right, bottom, top: y, onTop, scrollHeight: node.scrollHeight,
        clientHeight: node.clientHeight, scrollTop: node.scrollTop };
    };
    return {
      width: innerWidth, height: innerHeight,
      documentWidth: document.scrollingElement.scrollWidth, documentHeight: document.scrollingElement.scrollHeight,
      transcript: bounds('#messages'), composer: bounds('#chat-form'), prompt: bounds('#prompt'), send: bounds('#send-button'),
      approvals: bounds('#approvals'),
    };
  });
}

function assertChatFits(layout) {
  assert.ok(layout.documentWidth <= layout.width + 1, JSON.stringify(layout));
  assert.ok(layout.documentHeight <= layout.height + 1, JSON.stringify(layout));
  assert.ok(layout.transcript.height >= 100);
  assert.ok(layout.transcript.scrollHeight > layout.transcript.clientHeight);
  assert.ok(layout.transcript.bottom <= layout.composer.top + 1);
  assert.ok(layout.composer.bottom <= layout.height);
  assert.ok(layout.prompt.onTop && layout.prompt.width >= 150, JSON.stringify(layout));
  assert.ok(layout.send.onTop && layout.send.right <= layout.width, JSON.stringify(layout));
}

async function openLayoutFixture(t) {
  const runtime = new WebService({ enabled: true, browserEnabled: true, runtimeModules: path.join(runtimeRoot, 'node_modules') });
  const { chromium } = runtime.dependency('playwright-core');
  const browser = await chromium.launch({ executablePath: runtime.browserExecutable(), headless: true,
    args: ['--disable-background-networking'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));

  await page.addInitScript(() => {
    const workspace = 'C:/fixture/isolated-project';
    const chat = { id: 'fixture-thread', projectId: 'fixture-project', title: 'Layout fixture', status: 'completed' };
    const otherChat = { ...chat, id: 'other-thread', title: 'Other fixture conversation' };
    const chats = [chat, otherChat];
    const messages = Array.from({ length: 25 }, (_, index) => ({
      role: index % 2 === 0 ? 'user' : 'assistant',
      text: 'Fixture transcript line ' + (index + 1) + '. A long conversation makes the center lane independently scrollable.',
    }));
    const settings = { workspace, model: 'fixture-local-model', baseUrl: 'http://127.0.0.1:1/v1' };
    const project = { id: chat.projectId, name: 'Layout fixture', path: workspace };
    const flow = { mode: 'default', queue: [], memories: [] };
    const results = {
      'settings:get': settings,
      'projects:list': { projects: [project], selectedProjectId: project.id, selectedThreadId: chat.id },
      'chats:list': { chats },
      'chats:recent': { chats: chats.map(item => ({ ...item, projectName: project.name })) },
      'conversation-flow:get': flow,
      'role-agents:list': { jobs: [] },
    };
    const listeners = new Set();
    window.mydex = {
      invoke: async (method, params) => {
        if (method === 'chat:resume') {
          const conversation = chats.find(candidate => candidate.id === params.threadId);
          return { conversation: { ...conversation, messages } };
        }
        if (method === 'chats:get') {
          const conversation = chats.find(candidate => candidate.id === params.threadId);
          return { conversation: { ...conversation, messages }, project: { ...project, available: true } };
        }
        if (method === 'chat:send') {
          window.layoutFixtureSent = params.text;
          return { turn: { id: 'fixture-turn', status: 'completed' } };
        }
        return results[method] ?? {};
      },
      onEvent: listener => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    window.emitLayoutFixtureEvent = event => { for (const listener of listeners) listener(event); };
  });

  await page.goto(indexUrl);
  await page.locator('.chat-button[data-thread-id="fixture-thread"]').click();
  await page.locator('#history-continue').click();
  await page.waitForFunction(() => window.MydexLocal?.context().threadId === 'fixture-thread' && !window.MydexLocal.context().busy);
  return { page, pageErrors };
}

test('composer grows for wrapped text and line breaks, caps with its own scroll, and collapses after changes', {
  timeout: 30000,
}, async t => {
  const { page, pageErrors } = await openLayoutFixture(t);
  const prompt = page.locator('#prompt');
  const wrappedText = '여러 줄로 자동 줄바꿈되는 한국어 초안을 확인합니다. '.repeat(8).trim();
  const longDraft = Array.from({ length: 30 }, (_, index) => `${index + 1}번째 줄을 입력했습니다.`).join('\n');

  for (const viewport of [{ width: 1440, height: 900 }, { width: 820, height: 560 }]) {
    await page.setViewportSize(viewport);
    const empty = await readLayout(page);
    await prompt.fill('짧은 초안');
    assert.equal((await readLayout(page)).prompt.height, empty.prompt.height);

    for (let line = 0; line < 4; line++) {
      await prompt.press('Shift+Enter');
      await page.keyboard.insertText('다음 줄');
    }
    assert.equal((await prompt.inputValue()).split('\n').length, 5);
    assert.ok((await readLayout(page)).prompt.height > empty.prompt.height);

    await prompt.fill(wrappedText);
    assert.ok((await readLayout(page)).prompt.height > empty.prompt.height, 'A Korean draft without newlines should grow when it wraps.');

    await page.locator('#messages').evaluate(node => { node.scrollTop = 160; });
    const latest = page.locator('#messages-latest');
    await latest.waitFor({ state: 'visible' });
    const readingPosition = (await readLayout(page)).transcript.scrollTop;
    await prompt.fill(longDraft);
    const capped = await readLayout(page);
    assertChatFits(capped);
    assert.ok(capped.prompt.height > empty.prompt.height);
    assert.ok(capped.prompt.scrollHeight > capped.prompt.clientHeight);
    assert.equal(capped.transcript.scrollTop, readingPosition);
    await prompt.fill(longDraft + '\n' + longDraft);
    assert.equal((await readLayout(page)).prompt.height, capped.prompt.height);
    await prompt.press('Control+Home');
    const { x, y, width, height } = await prompt.boundingBox();
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.mouse.wheel(0, 100);
    await page.waitForFunction(() => document.querySelector('#prompt').scrollTop > 0);

    await prompt.press('Control+a');
    await prompt.press('Backspace');
    assert.equal(await prompt.inputValue(), '');
    assert.equal((await readLayout(page)).prompt.height, empty.prompt.height);

    await latest.click();
    await prompt.fill(longDraft);
    await page.waitForFunction(() => {
      const transcript = document.querySelector('#messages');
      return transcript.scrollHeight - transcript.clientHeight - transcript.scrollTop <= 2;
    });
    await prompt.fill('');
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  const empty = await readLayout(page);
  await prompt.fill(longDraft);
  const expanded = await readLayout(page);
  const selectChat = async id => {
    await page.locator(`.chat-button[data-thread-id="${id}"]`).click();
    await page.locator('#history-continue').click();
    await page.waitForFunction(threadId => window.MydexLocal.context().threadId === threadId && !window.MydexLocal.context().busy, id);
  };
  await selectChat('other-thread');
  assert.equal(await prompt.inputValue(), '');
  assert.equal((await readLayout(page)).prompt.height, empty.prompt.height);
  await selectChat('fixture-thread');
  assert.equal(await prompt.inputValue(), longDraft);
  assert.equal((await readLayout(page)).prompt.height, expanded.prompt.height);

  await page.locator('#send-button').click();
  await page.waitForFunction(draft => window.layoutFixtureSent === draft && !document.querySelector('#prompt').value, longDraft);
  assert.equal((await readLayout(page)).prompt.height, empty.prompt.height);
  assert.deepEqual(pageErrors, []);
});

test('conversation stays usable at desktop and compact sizes with long history, side tools, and approvals', {
  timeout: 30000,
}, async t => {
  const { page, pageErrors } = await openLayoutFixture(t);
  const inspector = page.locator('#conversation-tools-panel');
  const toggle = page.locator('#conversation-tools-toggle');

  for (const viewport of [{ width: 1440, height: 900 }, { width: 1100, height: 760 }, { width: 900, height: 600 }, { width: 480, height: 460 }]) {
    await page.setViewportSize(viewport);
    assertChatFits(await readLayout(page));

    await toggle.click();
    await inspector.waitFor({ state: 'visible' });
    const queueTab = inspector.getByRole('tab', { name: '대기열', exact: false });
    const roleTab = inspector.getByRole('tab', { name: '역할 작업', exact: false });
    if (viewport.width === 1440) {
      await queueTab.focus();
      await page.keyboard.press('ArrowRight');
      assert.equal(await roleTab.getAttribute('aria-selected'), 'true');
      const launcher = inspector.locator('#conversation-tools-role-launch');
      const dialog = page.locator('#role-agents-dialog');
      await launcher.focus();
      await page.keyboard.press('Enter');
      await dialog.waitFor({ state: 'visible' });
      await page.waitForFunction(() => document.activeElement?.id === 'role-agents-role');
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      assert.equal(await inspector.isVisible(), true);
      await page.waitForFunction(() => document.activeElement?.id === 'conversation-tools-role-launch');
    }
    await queueTab.click();
    await inspector.getByRole('textbox', { name: '대기 요청', exact: true }).fill('Unsent queue entry');
    await inspector.getByRole('tab', { name: '프로젝트 메모', exact: false }).click();
    await inspector.getByRole('tab', { name: '대기열', exact: false }).click();
    assert.equal(await inspector.getByRole('textbox', { name: '대기 요청', exact: true }).inputValue(), 'Unsent queue entry');
    const withInspector = await readLayout(page);
    assertChatFits(withInspector);

    await page.keyboard.press('Escape');
    await inspector.waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.activeElement?.id === 'conversation-tools-toggle');
  }

  await page.setViewportSize({ width: 820, height: 560 });
  await page.evaluate(() => {
    for (let index = 0; index < 6; index++) {
      window.emitLayoutFixtureEvent({
        type: 'approval', method: 'item/commandExecution/requestApproval', id: 'layout-fixture-' + index,
        executionPermission: { eligible: true, threadId: 'fixture-thread' },
        params: {
          threadId: 'fixture-thread',
          reason: 'Review the requested command before granting permission.',
          command: Array.from({ length: 15 }, (_, line) => 'fixture approval content line ' + line).join('\n'),
        },
      });
    }
  });
  for (const width of [820, 900]) {
    await page.setViewportSize({ width, height: width === 820 ? 560 : 600 });
    const dense = await readLayout(page);
    assertChatFits(dense);
    assert.ok(dense.approvals.scrollHeight > dense.approvals.clientHeight);
    const first = page.locator('#approvals .approval-card').first();
    const detail = first.locator('.approval-detail');
    const detailVisible = await detail.evaluate(node => {
      const text = node.firstChild;
      const phrase = 'Review the requested command';
      const start = text.textContent.indexOf(phrase);
      if (start < 0 || node.scrollTop !== 0) return false;
      const range = document.createRange();
      range.setStart(text, start);
      range.setEnd(text, start + phrase.length);
      const { x, y, width, height } = range.getBoundingClientRect();
      return node.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    });
    assert.ok(detailVisible, 'First approval reason should be readable before scrolling at ' + width + 'px.');
    for (const name of ['거절', '이번 작업 허용', '이 채팅에서 모두 허용']) {
      const button = first.getByRole('button', { name, exact: true });
      assert.ok(await button.evaluate(node => {
        const panel = node.closest('#approvals');
        const button = node.getBoundingClientRect();
        const visible = panel.getBoundingClientRect();
        const hit = document.elementFromPoint(button.x + button.width / 2, button.y + button.height / 2);
        return panel.scrollTop === 0 && node.contains(hit) && button.left >= visible.left && button.right <= visible.right
          && button.top >= visible.top && button.bottom <= visible.bottom;
      }), 'First approval action should be reachable before scrolling at ' + width + 'px: ' + name);
    }
  }
  assert.deepEqual(pageErrors, []);
});







