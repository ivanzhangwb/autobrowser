import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright';
import { startDemo } from '../src/session.mjs';

let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

const fast = { lead: 40, move: 150, dwell: 90, character: 35, gap: 50 };
async function open(t, timing = {}, viewport = { width: 1280, height: 800 }) {
  const errors = [];
  const demo = await startDemo({ browser, viewport, timing: { ...fast, ...timing },
    onPageError: () => errors.push('页面或控制台异常') });
  const { page } = demo;
  t.after(async () => {
    await demo.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(5000);
  const button = name => page.getByRole('button', { name, exact: true });
  const overlay = page.locator('#autobrowser');
  return { ...demo, overlay, button };
}

async function stopped(demo, reason = 'stopped') {
  const state = await demo.done;
  assert.equal(state.status, 'STOPPED');
  assert.equal(state.reason, reason);
  await demo.overlay.waitFor({ state: 'detached' });
}

test('实际输入、切换、跨文档重新挂载、保存一次、清理', { timeout: 15000 }, async t => {
  const demo = await open(t);
  const { page, overlay } = demo;
  await overlay.locator('[data-target="recipient"]').waitFor();
  assert.equal(await overlay.count(), 1);
  assert.equal(await page.evaluate(() => {
    const box = document.querySelector('#recipient').getBoundingClientRect();
    return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2).id;
  }), 'recipient');
  await page.waitForURL('**/result.html');
  await overlay.locator('[data-target="save"]').waitFor();
  await stopped(demo, 'completed');
  assert.equal(await page.locator('#count').textContent(), '1');
  assert.equal(await page.locator('#to').textContent(), '远方的旅人');
  assert.match(await page.locator('#note').textContent(), /把海风/);
  assert.equal(await page.locator('body').getAttribute('data-scene'), 'coast');
});

test('移动中接管和刷新，原字段未收到点击，人工内容在继续后保留', { timeout: 17000 }, async t => {
  const demo = await open(t, { move: 520 });
  const { page, button, overlay, controller } = demo;
  await overlay.locator('[data-target="recipient"]').waitFor();
  await page.evaluate(() => {
    window.hits = 0;
    document.querySelector('#recipient').addEventListener('click', () => window.hits++);
  });
  await button('接管').click();
  await button('继续').waitFor();
  assert.equal(controller.state.status, 'PAUSED');
  await sleep(750);
  assert.equal(await page.evaluate(() => window.hits), 0);
  await page.reload();
  await button('继续').waitFor();
  assert.equal(await overlay.count(), 1);
  await page.locator('#recipient').fill('山海');
  await button('继续').click();
  await stopped(demo, 'completed');
  assert.equal(await page.locator('#to').textContent(), '山海');
  assert.equal(await page.locator('#count').textContent(), '1');
});

test('逐字输入中接管，修改并继续，未排队补字', { timeout: 15000 }, async t => {
  const demo = await open(t, { character: 95 });
  const { page, button } = demo;
  await page.waitForFunction(() => document.querySelector('#message')?.value.length >= 2);
  await button('接管').click();
  await button('继续').waitFor();
  const field = page.locator('#message');
  const snapshot = await field.inputValue();
  await sleep(500);
  assert.equal(await field.inputValue(), snapshot);
  await field.fill('人工改写的内容');
  await button('继续').click();
  await stopped(demo, 'completed');
  assert.equal(await page.locator('#note').textContent(), '人工改写的内容');
});

test('输入时接管，未改动的字段从原位置续写', { timeout: 12000 }, async t => {
  const demo = await open(t, { character: 110 });
  const { page, button } = demo;
  await page.waitForFunction(() => document.querySelector('#recipient')?.value.length > 0);
  await button('接管').click();
  await button('继续').click();
  await stopped(demo, 'completed');
  assert.equal(await page.locator('#to').textContent(), '远方的旅人');
});

for (const stage of ['移动中', '输入中', '暂停中']) {
  test(stage + '终止后保持静止，刷新不重启，页面仍可操作', { timeout: 10000 }, async t => {
    const demo = await open(t, { move: 420, character: 120 });
    const { page, button, overlay } = demo;
    await overlay.locator('[data-target="recipient"]').waitFor();
    if (stage === '输入中') {
      await page.waitForFunction(() => document.querySelector('#recipient')?.value.length > 0);
    } else if (stage === '暂停中') {
      await button('接管').click();
      await button('继续').waitFor();
    }
    await button('终止任务').click();
    await stopped(demo);
    const value = await page.locator('#recipient').inputValue();
    if (stage !== '输入中') assert.equal(value, '');
    await sleep(750);
    assert.equal(await page.locator('#recipient').inputValue(), value);
    assert.equal(await page.locator('#message').inputValue(), '');
    await page.reload();
    await sleep(150);
    assert.equal(await overlay.count(), 0);
    await page.locator('#coast').click();
    assert.equal(await page.locator('#coast').getAttribute('aria-pressed'), 'true');
  });
}

test('运行时刷新重新定位，输入不重复，预览页接管后停止不会保存', { timeout: 16000 }, async t => {
  const demo = await open(t, { move: 430, character: 65 });
  const { page, overlay, button } = demo;
  await page.waitForFunction(() => document.querySelector('#recipient')?.value.length >= 2);
  await page.reload();
  await overlay.waitFor();
  assert.equal(await overlay.count(), 1);
  await page.waitForURL('**/result.html');
  assert.equal(await page.locator('#to').textContent(), '远方的旅人');
  await overlay.locator('[data-target="save"]').waitFor();
  await button('接管').click();
  await button('继续').waitFor();
  await button('终止任务').click();
  await stopped(demo);
  await sleep(700);
  assert.equal(await page.locator('#count').textContent(), '0');
});

test('320px 窄屏可以键盘接管，旧文档和子框架命令无效', { timeout: 9000 }, async t => {
  const demo = await open(t, { lead: 3000 }, { width: 320, height: 640 });
  const { page, button, controller } = demo;
  await button('接管').waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  const bounds = await button('终止任务').boundingBox();
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 320);
  const old = await page.evaluate(() => window.__autobrowser.id);
  await page.reload();
  await button('接管').waitFor();
  await page.evaluate(async id => {
    await window.__autobrowserRequest({ id, command: 'stop' });
    const child = document.createElement('iframe');
    const loaded = new Promise(resolve => { child.onload = resolve; });
    document.body.append(child);
    await loaded;
    await child.contentWindow.__autobrowserRequest({ id: window.__autobrowser.id, command: 'stop' });
    child.remove();
  }, old);
  assert.equal(controller.state.status, 'RUNNING');
  await button('接管').press('Enter');
  await button('继续').waitFor();
  await button('终止任务').press('Space');
  await stopped(demo);
});

test('宿主主动暂停会同步到浮窗，终止可取消很长的预览', { timeout: 9000 }, async t => {
  const demo = await open(t, { move: 60_000 });
  const { controller, overlay, button } = demo;
  const outline = overlay.locator('[data-target="recipient"]');
  await outline.waitFor();
  controller.pause();
  await button('继续').waitFor({ timeout: 1500 });
  assert.equal(await outline.count(), 0);
  controller.resume();
  await outline.waitFor();
  await button('终止任务').click();
  await stopped(demo);
});

test('预览后目标被遮挡，不把点击派发给遮挡物', { timeout: 9500 }, async t => {
  const demo = await open(t, { move: 350 });
  const { page, button, overlay } = demo;
  await overlay.locator('[data-target="recipient"]').waitFor();
  await page.evaluate(() => {
    const block = document.createElement('div');
    block.style.cssText = 'position:fixed;inset:0;z-index:1';
    window.blockHits = 0;
    block.onclick = () => window.blockHits++;
    document.body.append(block);
  });
  await button('继续').waitFor();
  assert.equal(demo.controller.state.reason, 'check-target');
  assert.equal(await page.evaluate(() => window.blockHits), 0);
  await button('终止任务').click();
  await stopped(demo);
});

test('光标实际移动，同名元素被替换后先重新预览', { timeout: 9000 }, async t => {
  const demo = await open(t, { lead: 250, move: 900, dwell: 380 });
  const { page, overlay, button } = demo;
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await overlay.locator('[data-target="recipient"]').waitFor();
  const cursor = overlay.locator('.cursor');
  const start = await cursor.boundingBox();
  await sleep(340);
  const middle = await cursor.boundingBox();
  assert.ok(middle.x > start.x);
  await page.evaluate(() => {
    const element = document.getElementById('recipient');
    const replacement = element.cloneNode();
    window.hits = 0;
    replacement.onclick = () => window.hits++;
    element.replaceWith(replacement);
  });
  await sleep(1150);
  assert.equal(await page.evaluate(() => window.hits), 0);
  await button('终止任务').click();
  await stopped(demo);
});

test('人工接管时关闭演示页会结束运行', { timeout: 6000 }, async t => {
  const demo = await open(t, { lead: 20_000 });
  await demo.button('接管').click();
  await demo.button('继续').waitFor();
  await demo.page.close();
  assert.equal((await demo.done).reason, 'closed');
});

test('点击未产生预期效果时，刷新及继续都不会再次点击', { timeout: 14000 }, async t => {
  const demo = await open(t, { move: 240 });
  const { page, button, overlay } = demo;
  await overlay.locator('[data-target="coast"]').waitFor();
  await page.evaluate(() => {
    document.getElementById('coast').onclick = e => {
      if (e.isTrusted) sessionStorage.setItem('hits', String(Number(sessionStorage.getItem('hits')) + 1));
    };
  });
  await page.waitForFunction(() => sessionStorage.getItem('hits') === '1');
  await page.reload();
  await button('继续').waitFor({ timeout: 6500 });
  await button('继续').click();
  await button('接管').waitFor();
  await sleep(650);
  assert.equal(await page.locator('#coast').getAttribute('aria-pressed'), 'false');
  assert.equal(await page.evaluate(() => sessionStorage.getItem('hits')), '1');
  await page.locator('#coast').click();
  await stopped(demo, 'completed');
  assert.equal(await page.locator('#count').textContent(), '1');
});
