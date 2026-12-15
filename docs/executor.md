# 可中断动作执行器

[执行器](../src/executor.mjs) 供本地明信片流程和 Agent 共用。它要求顶层 Chromium 页面已安装 [控制浮层](../src/overlay.js) 并与同一个 [Controller](../src/controller.mjs) 连接。调用方负责逐个等待动作完成、释放传入的 Playwright ElementHandle，并在任务结束时终止或关闭会话。

```js
import { createExecutor } from './src/executor.mjs';

const actions = createExecutor(page, controller, { move: 900, dwell: 400 });
const field = await page.$('#message');
try {
  await actions.fill(field, '海边见', { label: '填写寄语' });
  await actions.scroll(300);
  await actions.scroll(-150);
} finally {
  await field?.dispose();
}
```

| 方法 | 行为 |
| --- | --- |
| `click(element, { label })` | 预览并复核当前节点、控件状态和实际命中。只派发一次鼠标点击 |
| `fill(element, text, { label })` | 支持普通文本、搜索、电话、网址输入框和 textarea。逐字替换已有文本，空字符串表示清空。手动改写后跳过剩余输入 |
| `scroll(deltaY, { label })` | 顶层窗口按非零整数 CSS 像素滚动，正数向下、负数向上，抵达文档边缘即结束 |

所有方法的最后一个选项对象均可省略。标签仅用于显示动作说明，避免包含表单内容。滚动会先展示方向，随后每次推进至多 48 个像素，暂停后从未派发的剩余距离继续。视口外的控件也使用分段滚动，之后重新定位。当前不处理嵌套滚动容器。

计时项的单位均为毫秒。默认 `move` 为 1250，`dwell` 为 800，`character` 为 350，`scroll` 为 50。示例流程额外设置了启动等待 `lead` 和步骤间隔 `gap`。

## 暂停、终止与错误

每轮动作绑定当前的 `AbortSignal`。暂停会唤醒计时并等待继续。恢复后重新预览。终止会拒绝尚未完成的动作。已经交给浏览器的一次输入或滚动增量可能完成。动作不会在后台排队重试。

| `error.code` | 处理建议 |
| --- | --- |
| `STOPPED` | 任务已终止，退出流程 |
| `STALE_REF` | 节点已被替换、移除或文档切换，重新获取快照和句柄 |
| `INVALID_TARGET` | 检查控件类型和可编辑性，密码框、只读控件和超长输入不支持填写 |
| `INVALID_ARGUMENT` | 检查文本类型和滚动距离 |
| `TARGET_BLOCKED` | 核对目标遮挡、焦点、是否拒绝输入，必要时人工接管 |

[示例流程](../src/actions.mjs) 单独处理已知的页面业务效果。切换风景、跳转和收藏之后必须验证页面状态。若已派发的点击没有预期效果，示例会暂停并等待人工核对，不自动重放。普通 Agent 动作仅操作指定句柄，调用方负责核对结果。

运行 `node --test test/executor.test.mjs` 可在本地 Chromium 中检查显式与自动滚动、暂停、继续、终止、句柄失效、人工编辑和输入限制。运行 `npm test` 可同时验证原有演示流程。

运行 `node scripts/verify-executor.mjs` 可以重新生成[滚动预览](verification/issue-2/scroll.jpg)和[手动接管](verification/issue-2/paused.jpg)的截图，输出到 `test-results/issue-2/`。该脚本把示例停在启动等待期间，单独执行一次 260 像素的滚动，在移动期间接管，再从暂停状态终止，并断言暂停及终止后位置均保持不变。
