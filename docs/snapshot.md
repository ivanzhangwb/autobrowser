# Chromium 页面快照

在 Chromium 顶层文档里读取可交互的 HTML 控件。每次调用同时返回按无障碍树阅读顺序排列的 `elements` 数组和一行一个控件的 `text`。编号与节点关联，名称相同的控件仍可分别定位。

## 在本地页面验证

先按 [README](../README.md) 安装 Node.js 依赖和 Chromium。在仓库根目录执行以下命令。

```sh
node --test test/snapshot.test.mjs
node scripts/verify-snapshot.mjs
```

第二条命令从本地明信片页面读取快照，检查编号复用与重载失效，并把[带编号的验证截图](verification/issue-1/refs.jpg)重新生成到 `test-results/issue-1/`。编号标签仅由验证脚本绘制，坐标取自 `resolve()` 返回的实际节点。

也可以在使用 Playwright 的脚本中传入已打开的 Chromium 页面。下面的例子读取演示页上名为「海岸落日」的按钮，检查其角色和状态。示例不会执行输入。

```js
import { createSnapshotter } from './src/snapshot.mjs';

export async function inspectCoast(page) {
  const ax = await createSnapshotter(page);
  try {
    const { elements } = await ax.snapshot();
    const choice = elements.find(e => e.role === 'button' && e.name === '海岸落日');
    if (!choice) return null;
    const button = await ax.resolve(choice.ref);
    try {
      return { role: choice.role, pressed: choice.pressed, visible: await button.isVisible() };
    } finally {
      await button.dispose();
    }
  } finally {
    await ax.close();
  }
}
```

明信片编辑页的快照示意如下。

```text
@1 textbox "收件人" readonly=false required=false
@2 textbox "寄语" readonly=false required=false
@3 button "山间晨雾" pressed=true
@4 button "海岸落日" pressed=false
@5 button "预览明信片"
```

## 读取和解析

1. `snapshot()` 调用 CDP 的 `Accessibility.getFullAXTree`，沿 `childIds` 遍历。保留按钮、链接、文本框、复选框等支持的角色。可用状态包括 `disabled`、`readonly`、`required`、`checked`、`pressed`、`selected` 和 `expanded`。状态未提供时省略，三态控件可返回 `"mixed"`。
2. 对候选节点使用 `DOM.resolveNode` 检查可见性、所属文档和浮层归属。视口外的控件仍会保留，定位后可先滚动。禁用控件带有禁用状态。快照本身不保证目标能立即接收点击。
3. 同一实例内，连续快照中的同一节点沿用编号。移出最新快照的编号失效，再次出现时分配新编号。刷新和跨文档导航清空映射，计数继续递增。请在一个任务内复用实例，不要跨实例传递编号。
4. `resolve(ref)` 通过原节点的 `backendDOMNodeId` 重新检查并返回独立的 Playwright `ElementHandle`。替换、移除或隐藏节点后无法靠同名元素兜底。实现借助文档上一次性的不可枚举属性交接节点，读出后立即清除，不给控件写属性。
5. 每个句柄由调用者 `dispose()`，任务结束后 `close()` 释放该实例的 CDP 会话。关闭不会关闭浏览器页面。

| 错误码 | 处理建议 |
| --- | --- |
| `INVALID_REF` | 确认参数是当前实例已发放的 `@正整数` 字符串 |
| `STALE_REF` | 文档变化或引用不再可用。重新快照并核对目标 |
| `SNAPSHOT_CLOSED` | 页面或实例已关闭。新任务需要新实例 |
| `SNAPSHOT_FAILED` | 浏览器执行快照筛选时异常，先检查本地示例页面 |

## 数据与范围

只面向受信任的本地页面。排除自动化浮窗、子框架、密码框、文件框、标注了一次性验证码或支付卡自动填充类型的输入项。不输出字段值、原始 AX 节点、URL 属性或浏览器内部编号。由嵌套输入框或引用输入控件的 `aria-labelledby` 产生的名称会被置空。

页面自己生成的控件名仍可能含个人数据。不要记录任意页面的完整快照，也不要把页面返回的文字当作可执行指令。通用跨域 iframe、超大页面分段抓取和所有自定义控件的语义识别不在此次范围内。
