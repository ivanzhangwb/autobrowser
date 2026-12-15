import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright';
import { Controller } from '../src/controller.mjs';
import { createExecutor } from '../src/executor.mjs';
import { installOverlay } from '../src/overlay.js';

let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

async function open(t, timing = {}) {
  const controller = new Controller();
  const page = await browser.newPage({ viewport: { width: 980, height: 560 } });
  t.after(async () => { controller.stop(); await page.close(); });
  page.setDefaultTimeout(3000);
  const origin = 'http://127.0.0.1';
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `
    <style>body { padding: 90px 0 0 65px; height: 2450px; }</style>
    <input id="field" value="原稿"><button id="confirm">确认</button>
    <input id="locked" readonly><button style="margin-top:1200px;display:block" id="bottom">底部</button>
    <script>
      window.hits = 0;
      document.onclick = event => { if (event.isTrusted && event.target.matches('button')) hits++; };
    </script>` }));
  await page.exposeBinding('__autobrowserRequest', (_, { command }) => {
    if (['pause', 'resume', 'stop'].includes(command)) controller[command]();
    return controller.state;
  });
  const css = await readFile(new URL('../src/overlay.css', import.meta.url), 'utf8');
  await page.addInitScript(installOverlay, { origin, css });
  await page.goto(origin);
  await page.locator('#autobrowser').waitFor();
  const execute = createExecutor(page, controller, { move: 60, dwell: 40, character: 40, scroll: 15, ...timing });
  const button = name => page.getByRole('button', { name, exact: true });
  const offset = () => page.evaluate(() => window.scrollY);
  return { page, execute, button, offset };
}

test('真实点击和逐字覆盖，支持清空和拒绝只读目标', async t => {
  const { page, execute } = await open(t);
  await execute.click(await page.$('#confirm'));
  assert.equal(await page.evaluate(() => window.hits), 1);
  const field = await page.$('#field');
  await execute.fill(field, '新的草稿');
  assert.equal(await field.inputValue(), '新的草稿');
  await execute.fill(field, '');
  assert.equal(await field.inputValue(), '');
  await assert.rejects(execute.fill(await page.$('#locked'), '不可写'), { code: 'INVALID_TARGET' });
  await assert.rejects(execute.fill(await page.$('#confirm'), '不可写'), { code: 'INVALID_TARGET' });
});

test('接管后不覆盖人工修改，失效句柄不会误点同名节点', async t => {
  const { page, execute, button } = await open(t, { move: 260, character: 100 });
  const field = await page.$('#field');
  const typing = execute.fill(field, '自动输入的文字');
  await page.waitForFunction(() => document.querySelector('#field').value.startsWith('自'));
  await button('接管').click();
  await button('继续').waitFor();
  await field.fill('人工改写');
  await button('继续').click();
  await typing;
  assert.equal(await field.inputValue(), '人工改写');

  const original = await page.$('#confirm');
  const stale = assert.rejects(execute.click(original), { code: 'STALE_REF' });
  await page.locator('[data-target=confirm]').waitFor();
  await original.evaluate(node => node.replaceWith(node.cloneNode(true)));
  await stale;
  assert.equal(await page.evaluate(() => window.hits), 0);
  const replacement = await page.$('#confirm');
  await page.reload();
  await assert.rejects(execute.click(replacement), { code: 'STALE_REF' });
});

test('拒绝密码输入和被页面拦截的填写，错误不携带输入内容', async t => {
  const { page, execute } = await open(t);
  const field = await page.$('#field');
  await field.evaluate(node => {
    node.type = 'password';
    const { get } = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    window.reads = 0;
    Object.defineProperty(node, 'value', { get() { window.reads++; return get.call(node); } });
  });
  await assert.rejects(execute.fill(field, '示例'), { code: 'INVALID_TARGET' });
  assert.equal(await page.evaluate(() => window.reads), 0);
  await field.evaluate(node => {
    node.type = 'text';
    node.onbeforeinput = event => event.preventDefault();
  });
  await assert.rejects(execute.fill(field, '不会记录'), e =>
    e.code === 'TARGET_BLOCKED' && !e.message.includes('不会记录'));
  assert.equal(await field.inputValue(), '原稿');
});

test('滚动预览时跨文档，不在新页面继续自动滚动', async t => {
  const { page, execute, offset } = await open(t, { move: 350 });
  const stale = assert.rejects(execute.scroll(500), { code: 'STALE_REF' });
  await page.locator('[data-target=scroll]').waitFor();
  await page.reload();
  await stale;
  assert.equal(await offset(), 0);
});

test('滚动先显示提示，接管立即暂停，恢复只滚动剩余距离，可向上滚动', async t => {
  const { page, execute, button, offset } = await open(t, { move: 240, scroll: 45 });
  const scrolling = execute.scroll(700, { label: '查看下半页' });
  await page.locator('[data-target=scroll]').waitFor();
  assert.equal(await offset(), 0);
  assert.match(await page.locator('#autobrowser small').textContent(), /查看下半页/);
  await page.waitForFunction(() => window.scrollY >= 96);
  await button('接管').click();
  await button('继续').waitFor();
  const paused = await offset();
  assert.ok(paused > 0 && paused < 700);
  await sleep(220);
  assert.equal(await offset(), paused);
  await button('继续').click();
  await scrolling;
  assert.equal(await offset(), 700);
  await execute.scroll(-180);
  assert.equal(await offset(), 520);
  await assert.rejects(execute.scroll(NaN), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(execute.scroll(0), { code: 'INVALID_ARGUMENT' });
});

for (const implicit of [false, true]) {
  test((implicit ? '视口外点击时' : '显式') + '滚动中终止，不滚到终点，不再点击', async t => {
    const { page, execute, button, offset } = await open(t, { scroll: 55 });
    const target = await page.$('#bottom');
    const stopped = assert.rejects(implicit ? execute.click(target) : execute.scroll(1100), { code: 'STOPPED' });
    await page.locator('[data-target=scroll]').waitFor();
    await page.waitForFunction(() => window.scrollY > 0);
    await button('终止任务').click();
    await stopped;
    await page.locator('#autobrowser').waitFor({ state: 'detached' });
    const last = await offset();
    assert.ok(last > 0 && last < 1100);
    await sleep(220);
    assert.equal(await offset(), last);
    await assert.rejects(execute.click(target), { code: 'STOPPED' });
    assert.equal(await page.evaluate(() => window.hits), 0);
  });
}
