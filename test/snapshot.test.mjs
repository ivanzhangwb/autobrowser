import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { startDemo } from '../src/session.mjs';
import { createSnapshotter } from '../src/snapshot.mjs';

let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

async function open(t, html) {
  const page = await browser.newPage();
  await page.setContent(html);
  const ax = await createSnapshotter(page);
  t.after(async () => {
    await ax.close();
    await page.close();
  });
  return { page, ax };
}

test('本地页面按无障碍树顺序编号，忽略浮窗，跨页或刷新后拒绝旧引用', async t => {
  const demo = await startDemo({ browser, timing: { lead: 60_000 } });
  const { page } = demo;
  const ax = await createSnapshotter(page);
  t.after(async () => {
    await ax.close();
    await demo.close();
  });

  await page.getByRole('button', { name: '接管' }).waitFor();
  const first = await ax.snapshot();
  assert.deepEqual(first.elements.map(x => [x.ref, x.role, x.name]), [
    ['@1', 'textbox', '收件人'],
    ['@2', 'textbox', '寄语'],
    ['@3', 'button', '山间晨雾'],
    ['@4', 'button', '海岸落日'],
    ['@5', 'button', '预览明信片']
  ]);
  assert.equal(first.elements[2].pressed, true);
  assert.equal(first.elements[3].pressed, false);
  assert.match(first.text, /@1 textbox "收件人"/);
  const handle = await ax.resolve('@4');
  await handle.click();
  await handle.dispose();
  assert.equal((await ax.snapshot()).elements[3].pressed, true);

  await page.reload();
  await assert.rejects(ax.resolve('@4'), { code: 'STALE_REF' });
  const second = await ax.snapshot();
  assert.equal(second.elements[0].ref, '@6');
  await page.locator('#next').click();
  await page.waitForURL('**/result.html');
  await assert.rejects(ax.resolve('@6'), { code: 'STALE_REF' });
  const third = await ax.snapshot();
  assert.deepEqual(third.elements.map(x => x.name), ['收藏明信片', '返回编辑']);
  assert.equal(third.elements[0].ref, '@11');
});

test('同名控件各自定位，移动后保留引用，替换和移除后失效', async t => {
  const { page, ax } = await open(t, '<button id="a">选择</button><button id="b">选择</button>');
  const first = await ax.snapshot();
  assert.deepEqual(first.elements.map(x => x.ref), ['@1', '@2']);
  await page.evaluate(() => document.body.prepend(document.querySelector('#b')));
  const reordered = await ax.snapshot();
  assert.deepEqual(reordered.elements.map(x => x.ref), ['@2', '@1']);
  const handle = await ax.resolve('@2');
  assert.equal(await handle.getAttribute('id'), 'b');
  await handle.dispose();
  await page.evaluate(() => {
    const previous = document.getElementById('b');
    previous.replaceWith(previous.cloneNode(true));
    document.getElementById('a').remove();
  });
  await assert.rejects(ax.resolve('@2'), { code: 'STALE_REF' });
  assert.deepEqual((await ax.snapshot()).elements.map(x => x.ref), ['@3']);
  await assert.rejects(ax.resolve('@1'), { code: 'STALE_REF' });
  await assert.rejects(ax.resolve('@2'), { code: 'STALE_REF' });
});

test('不返回字段值、密码框、隐藏项、子框架、内部 ID 或原始 AX 属性', async t => {
  const { ax } = await open(t, `
    <input type="password" aria-label="密码" value="fixture-password">
    <input autocomplete="one-time-code" aria-label="验证码">
    <input type="text" aria-label="称呼" value="fixture-recipient" readonly>
    <textarea aria-label="留言">fixture-message</textarea>
    <input type="checkbox" aria-label="接收" checked>
    <button disabled>不可用</button>
    <button hidden>不可见</button><button style="opacity:0">透明</button>
    <button aria-hidden="true">已忽略</button>
    <iframe srcdoc="<button>子文档</button>"></iframe>
    <button style="margin-top:2000px">视口下方</button>`);
  const result = await ax.snapshot();
  assert.deepEqual(result.elements.map(x => x.name), ['称呼', '留言', '接收', '不可用', '视口下方']);
  assert.equal(result.elements[0].readonly, true);
  assert.equal(result.elements[2].checked, true);
  assert.equal(result.elements[3].disabled, true);
  assert.doesNotMatch(JSON.stringify(result), /fixture-|密码|验证码|backendDOMNodeId|nodeId|value|properties/);
});

test('引用格式和关闭状态有独立错误，重复关闭安全', async t => {
  const { ax } = await open(t, '<button>选择</button>');
  await ax.snapshot();
  for (const invalid of ['@0', '@01', '@2', 'button', undefined, 1]) {
    await assert.rejects(ax.resolve(invalid), { code: 'INVALID_REF' });
  }
  await ax.close();
  await ax.close();
  await assert.rejects(ax.resolve('@1'), { code: 'SNAPSHOT_CLOSED' });
  await assert.rejects(ax.snapshot(), { code: 'SNAPSHOT_CLOSED' });
});

test('无障碍名称借用其他输入框的内容时隐藏该名称', async t => {
  const { ax } = await open(t, `
    <input id="draft" aria-label="草稿" value="fixture-note">
    <button aria-labelledby="draft"></button>
    <button>预览 <input value="fixture-nested"></button>`);
  const result = await ax.snapshot();
  assert.doesNotMatch(JSON.stringify(result), /fixture-/);
  assert.equal(result.elements[0].name, '草稿');
});

test('上下文销毁时拒绝引用并清理临时句柄，浏览器关闭后可安全释放', async t => {
  const { page, ax } = await open(t, '<button>选择</button>');
  await ax.snapshot();
  const keys = () => page.evaluate(() => Object.getOwnPropertyNames(document));
  const before = await keys();
  t.mock.method(page, 'evaluateHandle', async () => {
    throw new Error('Execution context was destroyed, most likely because of a navigation');
  });
  await assert.rejects(ax.resolve('@1'), { code: 'STALE_REF' });
  assert.deepEqual(await keys(), before);
  await Promise.all([page.close(), ax.close()]);
});
