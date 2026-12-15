# 按页面快照操作本地 Chromium

在仓库根目录执行 `npm run agent` 可以观看完整演示。它先获取编辑页的控件列表，按角色和名称选择目标，逐字写入内容、滚动、切换风景和跳转，再从新快照选出收藏按钮。右下角可以随时接管、继续或终止。演示结束后浏览器仍可操作。

[完整示例](../examples/postcard.mjs) 使用固定的操作顺序。你可以在自己的脚本里根据 `snapshot()` 的结果决定下一步，无需模型或外部服务。

## 最短可运行示例

先完成 [安装](../README.md)。在仓库根目录用 Bash 或 Zsh 运行下方命令。`autobrowser` 通过本地 `package.json` 的 `exports` 引用。这个短示例在执行结束后关闭窗口。

```sh
node --input-type=module <<'JS'
import { chromium } from 'playwright';
import { startAgent } from 'autobrowser';

const browser = await chromium.launch({ headless: false });
let agent;
try {
  agent = await startAgent({ browser, viewport: { width: 1100, height: 540 } });
  const { elements } = await agent.snapshot();
  function ref(role, name) {
    const hits = elements.filter(el => el.role === role && el.name === name);
    if (hits.length !== 1) throw new Error('请核对目标');
    return hits[0].ref;
  }
  await agent.fill(ref('textbox', '寄语'), '在海边见');
  await agent.scroll(160);
  await agent.click(ref('button', '海岸落日'));
  await agent.click(ref('button', '预览明信片'));
  await agent.page.waitForURL('**/result.html', { timeout: 5000 });
  const result = await agent.snapshot();
  const save = result.elements.find(el => el.role === 'button' && el.name === '收藏明信片');
  if (!save || save.disabled) throw new Error('请核对收藏按钮');
  await agent.click(save.ref);
  console.log('完成一次跨页操作');
} catch (error) {
  if (error.code !== 'STOPPED') {
    console.error(error.code ?? '请核对本地演示');
    process.exitCode = 1;
  }
} finally {
  try { await agent?.close(); }
  finally { await browser.close(); }
}
JS
```

## 会话和动作

`startAgent({ browser, viewport, timing, onPageError })` 接收调用方启动的 Playwright Chromium。仅 `browser` 必填。每个实例启动单独的本地服务和临时浏览器上下文，打开明信片编辑页。默认使用窗口大小，可指定 `viewport`。动作速度见[执行器文档](executor.md)。可选的 `onPageError()` 只通知页面错误，不传原始日志。

| 接口 | 作用 |
| --- | --- |
| `await agent.snapshot()` | 返回 `{ elements, text }`。每个控件包含 `ref`、`role`、`name` 及可用状态。见[快照格式和筛选规则](snapshot.md) |
| `await agent.click(ref)` | 预览并复核实际节点后点击一次。调用方负责确认点击效果 |
| `await agent.fill(ref, text)` | 逐字替换普通文本框或多行输入框。接管时手动改写会保留，继续后跳过剩余输入 |
| `await agent.scroll(deltaY)` | 非零安全整数，单位为 CSS 像素。正数向下，负数向上。到达顶层文档边缘即结束 |
| `agent.page` | Playwright 页面，可等待已知的导航或核对结果。直接使用页面执行动作不会经过可中断执行器 |
| `agent.controller.state` | 可读取 `status`、`label`、`reason` 和递增的 `revision`。浮窗和 SDK 使用同一控制器 |
| `await agent.stop()` | 终止任务并清理浮层，保留页面供人工操作。已交给浏览器的一次输入或滚动增量可能完成 |
| `await agent.close()` | 终止任务、释放 CDP 会话、临时上下文和本地服务。外层浏览器仍由调用方关闭。重复关闭安全 |

**编号只在当前实例中解释。** 例如 `@2` 是字符串，不同会话可能都发放过这个编号。不要跨实例传递。刷新或跳转后先等待新页面就绪，再获取快照。旧编号不会自动指向同名控件。确认某次点击的效果后再决定后续动作，避免重复点击。

**每次只运行一条指令。** 用 `await` 串行调用。正在执行的动作遇到接管会等待，继续后复核目标。指令之间接管时，[完整示例](../examples/postcard.mjs) 用 `await agent.controller.whenRunning()` 等待继续或终止。短示例遇到错误直接清理退出。

| `error.code` | 处理方式 |
| --- | --- |
| `AGENT_BUSY` | 已有未结束的操作。新操作不会排队，先等待上一条指令 |
| `PAUSED` | 空闲时已被接管。等待继续或终止 |
| `STOPPED` | 终态。停止后续自动操作并清理资源 |
| `INVALID_REF` | 检查当前会话是否已发放该编号，不能传 CSS 或数字 |
| `STALE_REF` | 目标已移除、被替换或文档发生变化。核对当前效果，重新快照并选择目标 |
| `INVALID_ARGUMENT`、`INVALID_TARGET`、`TARGET_BLOCKED` | 检查文本类型、滚动距离、目标状态或遮挡。详见[执行器限制](executor.md) |

仅在本地演示页的顶层文档中验证。请使用虚构数据。控件名称仍可能含用户输入的文字，避免把完整快照、表单值和浏览器错误详情写入日志。

## 重现验证

运行 `npm run test:agent` 可检查跨页、并发、暂停、终止、刷新和指针移动。运行 `node scripts/verify-agent.mjs` 会在 `test-results/issue-3/` 生成以下三个阶段的截图。

1. [逐字输入](verification/issue-3/writing.jpg)时，观察目标编号、虚拟鼠标与提示。
2. [点击接管并替换寄语](verification/issue-3/takeover.jpg)，等待后继续。原脚本不会补写余下内容。
3. [预览页收藏一次](verification/issue-3/result.jpg)，核对人工寄语和收藏数。终止后再次调用返回 `STOPPED`，浮层消失。
