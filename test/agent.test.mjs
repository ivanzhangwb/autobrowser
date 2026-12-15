import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright';
import { startAgent } from 'autobrowser';
import { runPostcardDemo } from '../examples/postcard.mjs';

let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

const fast = { move: 110, dwell: 60, character: 25, scroll: 20 };
async function open(t, timing = {}) {
  const errors = [];
  const agent = await startAgent({
    browser, viewport: { width: 1100, height: 540 }, timing: { ...fast, ...timing },
    onPageError: () => errors.push('页面异常')
  });
  agent.page.setDefaultTimeout(4500);
  t.after(async () => {
    await agent.close();
    assert.deepEqual(errors, []);
  });
  return agent;
}

const find = (snapshot, name) => snapshot.elements.find(item => item.name === name).ref;
const button = (agent, name) => agent.page.getByRole('button', { name, exact: true });

test('SDK 通过快照填写、滚动和跨页收藏，结果快照不包含表单内容', { timeout: 15000 }, async t => {
  const agent = await open(t);
  const { page } = agent;
  const first = await agent.snapshot();
  assert.deepEqual(first.elements.map(el => el.name), ['收件人', '寄语', '山间晨雾', '海岸落日', '预览明信片']);
  await agent.fill(find(first, '收件人'), '纸飞机');
  const second = await agent.snapshot();
  assert.equal(find(second, '收件人'), find(first, '收件人'));
  assert.ok(!JSON.stringify(second).includes('纸飞机'));
  await agent.scroll(160);
  assert.ok(await page.evaluate(() => scrollY > 0));
  await agent.click(find(first, '海岸落日'));
  assert.equal(await page.locator('#coast').getAttribute('aria-pressed'), 'true');
  await agent.click(find(first, '预览明信片'));
  await page.waitForURL('**/result.html');
  await assert.rejects(agent.click(find(first, '海岸落日')), { code: 'STALE_REF' });
  await agent.click(find(await agent.snapshot(), '收藏明信片'));
  assert.equal(await page.locator('#count').textContent(), '1');
  assert.equal(await page.locator('#to').textContent(), '纸飞机');
});

test('编号作用域、非法参数、替换和刷新，不误点且错误后可以继续', { timeout: 11000 }, async t => {
  const agent = await open(t);
  const { page } = agent;
  const ref = find(await agent.snapshot(), '海岸落日');
  const other = await open(t);
  await assert.rejects(other.click(ref), { code: 'INVALID_REF' });
  await assert.rejects(agent.click('button'), { code: 'INVALID_REF' });
  await assert.rejects(agent.fill(ref, 1234), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(agent.scroll(0), { code: 'INVALID_ARGUMENT' });
  await page.evaluate(() => {
    const element = document.querySelector('#coast');
    element.replaceWith(element.cloneNode(true));
  });
  await assert.rejects(agent.click(ref), { code: 'STALE_REF' });
  const changed = find(await agent.snapshot(), '海岸落日');
  assert.notEqual(changed, ref);
  await page.reload();
  await assert.rejects(agent.click(changed), { code: 'STALE_REF' });
  assert.equal(await page.locator('body').getAttribute('data-scene'), 'alpine');
  await agent.click(find(await agent.snapshot(), '海岸落日'));
  assert.equal(await page.locator('body').getAttribute('data-scene'), 'coast');
});

test('操作中接管，人工修改优先，新动作不会在后台排队', { timeout: 11000 }, async t => {
  const agent = await open(t, { character: 140 });
  const { page } = agent;
  const first = await agent.snapshot();
  const filling = agent.fill(find(first, '寄语'), '今晚的月亮像一枚邮票。');
  await assert.rejects(agent.click(find(first, '海岸落日')), { code: 'AGENT_BUSY' });
  await page.waitForFunction(() => document.querySelector('#message').value.length > 0);
  await button(agent, '接管').click();
  await button(agent, '继续').waitFor();
  await page.locator('#message').fill('手动编辑');
  await sleep(340);
  await button(agent, '继续').click();
  await filling;
  assert.equal(await page.locator('#message').inputValue(), '手动编辑');
  assert.equal(await page.locator('body').getAttribute('data-scene'), 'alpine');
  await button(agent, '接管').click();
  await button(agent, '继续').waitFor();
  await assert.rejects(agent.scroll(40), { code: 'PAUSED' });
});

test('终止中断当前预览，新调用与刷新均无法重启', { timeout: 10000 }, async t => {
  const agent = await open(t, { move: 30_000 });
  const { page } = agent;
  await page.setViewportSize({ width: 1180, height: 900 });
  const coast = find(await agent.snapshot(), '海岸落日');
  const interrupted = assert.rejects(agent.click(coast), { code: 'STOPPED' });
  await page.locator('[data-target="coast"]').waitFor();
  await button(agent, '终止任务').click();
  await interrupted;
  await page.locator('#autobrowser').waitFor({ state: 'detached' });
  assert.equal(await page.locator('body').getAttribute('data-scene'), 'alpine');
  await page.reload();
  await assert.rejects(agent.snapshot(), { code: 'STOPPED' });
  await assert.rejects(agent.click(coast), { code: 'STOPPED' });
  assert.equal(await page.locator('#autobrowser').count(), 0);
  await agent.close();
  assert.equal(page.isClosed(), true);
  assert.equal(browser.isConnected(), true);
});

test('本地 SDK 示例可以从空表单执行到收藏，且只收藏一次', { timeout: 15000 }, async t => {
  const agent = await open(t);
  const state = await runPostcardDemo(agent);
  assert.equal(state.reason, 'completed');
  assert.equal(await agent.page.locator('#count').textContent(), '1');
  assert.equal(await agent.page.locator('body').getAttribute('data-scene'), 'coast');
  assert.equal(await agent.page.locator('#to').textContent(), '远方的旅人');
  assert.match(await agent.page.locator('#note').textContent(), /海风/);
});

test('宿主主动终止逐字输入，不再补字或排队执行，页面可手动编辑', { timeout: 10000 }, async t => {
  const agent = await open(t, { character: 140 });
  const { page } = agent;
  const ref = find(await agent.snapshot(), '寄语');
  const interrupted = assert.rejects(agent.fill(ref, '一封没有寄出的明信片'), { code: 'STOPPED' });
  await page.waitForFunction(() => document.querySelector('#message').value.length > 0);
  await agent.stop();
  await interrupted;
  const field = page.locator('#message');
  const count = (await field.inputValue()).length;
  await sleep(450);
  assert.equal((await field.inputValue()).length, count);
  await assert.rejects(agent.scroll(50), { code: 'STOPPED' });
  await field.fill('我来完成');
  assert.equal(await field.inputValue(), '我来完成');
  assert.equal(await page.locator('#autobrowser').count(), 0);
});

test('接管中刷新后保留人工改写，原操作失效，重新快照可继续', { timeout: 10000 }, async t => {
  const agent = await open(t, { character: 125 });
  const { page } = agent;
  const old = find(await agent.snapshot(), '寄语');
  const stale = assert.rejects(agent.fill(old, '携一缕海风回家'), { code: 'STALE_REF' });
  await page.waitForFunction(() => document.querySelector('#message').value.length > 0);
  await button(agent, '接管').click();
  await button(agent, '继续').waitFor();
  await page.locator('#message').fill('人工草稿');
  await page.reload();
  await button(agent, '继续').click();
  await stale;
  assert.equal(await page.locator('#message').inputValue(), '人工草稿');
  const next = await agent.snapshot();
  assert.notEqual(find(next, '寄语'), old);
  await agent.click(find(next, '海岸落日'));
  assert.equal(await page.locator('body').getAttribute('data-scene'), 'coast');
});

test('SDK 演示遇到意外刷新会停止并保留页面，避免重放旧操作', { timeout: 10000 }, async t => {
  const agent = await open(t, { move: 30_000 });
  const { page } = agent;
  const done = runPostcardDemo(agent);
  await page.locator('[data-target="recipient"]').waitFor();
  await button(agent, '接管').click();
  await button(agent, '继续').waitFor();
  await page.locator('#recipient').fill('留在此页');
  await page.reload();
  await button(agent, '继续').click();
  const state = await done;
  assert.equal(state.status, 'STOPPED');
  assert.equal(state.reason, 'target-changed');
  await page.locator('#autobrowser').waitFor({ state: 'detached' });
  assert.equal(await page.locator('#recipient').inputValue(), '留在此页');
  assert.equal(await page.locator('#message').inputValue(), '');
});

test('同页下一次预览从上次目标出发，等待指令时隐藏光标', { timeout: 10000 }, async t => {
  const agent = await open(t, { move: 700 });
  const { page } = agent;
  await page.setViewportSize({ width: 1180, height: 900 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const editor = await agent.snapshot();
  await agent.click(find(editor, '海岸落日'));
  const cursor = page.locator('#autobrowser .cursor');
  assert.equal(await cursor.evaluate(el => getComputedStyle(el).opacity), '0');
  const previous = await cursor.boundingBox();
  const click = agent.click(find(editor, '山间晨雾'));
  await page.locator('[data-target="alpine"]').waitFor();
  const start = await cursor.evaluate(el => {
    const transition = el.getAnimations().find(a => a.transitionProperty === 'transform');
    if (!transition) return null;
    const current = transition.currentTime;
    transition.currentTime = 0;
    const { x, y } = el.getBoundingClientRect();
    transition.currentTime = current;
    return { x, y };
  });
  await click;
  assert.ok(start && Math.hypot(start.x - previous.x, start.y - previous.y) < 1);
});
