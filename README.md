# AutoBrowser

在真实 Chromium 里看自动化写一张明信片。蓝色光晕表示自动操作正在运行，虚拟鼠标会先移到目标并停一下，再执行点击或输入。右下角的 **接管** 和 **终止任务** 直接控制 Node.js 中的任务循环。

演示使用独立的本地页面和虚构内容。它不会寄送明信片，也无需安装 ego-lite、REA 或配置模型密钥。[ego-lite 核心机制调研纪要](docs/ego-lite-core-mechanisms.zh-CN.md) 记录了实现依据与未确认的部分。

## 启动

准备 Node.js 22 或更高版本、npm 和可用的桌面环境。首次安装需要下载依赖和浏览器。

```sh
git clone git@github.com:ivanzhangwb/autobrowser.git
cd autobrowser
npm ci
npx playwright install chromium
npm start
```

已在仓库目录时从 `npm ci` 开始。后续运行只需 `npm start`。一次正常演示约 24 秒。完成和终止都会移除浮层，保留浏览器供检查。关闭演示窗口或在终端按 `Ctrl+C`，即可退出进程并关闭本地服务。

### 用 Agent SDK 操作

运行 `npm run agent`，可以看到同一张明信片由 [JavaScript 示例](examples/postcard.mjs) 根据页面快照完成。示例通过 Chromium CDP 读取无障碍树，按角色和名称选出 `@编号`，使用 Playwright 执行填写、滚动和点击。跳转到预览页后，它重新获取收藏按钮的编号。示例使用固定步骤，无需模型服务。

想自己编排操作，见 [SDK 快速上手](docs/agent.md)。另有[快照与编号](docs/snapshot.md)和[可中断执行器](docs/executor.md)的接口说明。

## 亲手验证

每一轮从 `npm start` 开始。接管后可以一直停留在页面上，不会倒计时自动恢复。

| 要看什么 | 如何操作 | 预期结果 |
| --- | --- | --- |
| 完整流程 | 第一轮先不碰按钮 | 依次填写收件人、输入寄语、选择海岸落日、跳转预览、收藏。蓝色指针到达后才操作。第二页重新出现浮窗，收藏数从 0 变为 1 |
| 先接管再继续 | 在指针移动期间点「接管」，等 5 秒再点「继续」 | 光晕、指针和目标框隐藏，浮窗显示「手动接管中」。等待期间不会点击原目标。继续后重新定位 |
| 人工改写 | 在逐字输入寄语期间接管，自己替换内容，再点「继续」 | 人工寄语保留到预览页。若没有改字，则从断点继续输入 |
| 刷新 | 在运行中刷新一次，接管后再刷新一次 | 始终只有一个浮窗。运行时重新定位，暂停时仍可手动编辑 |
| 直接终止 | 在输入中点「终止任务」，等 5 秒再刷新 | 自动输入不再增长，后续步骤不再发生，浮层消失，页面仍可编辑，刷新不重启 |
| 暂停中终止 | 在预览页看到「收藏明信片」提示时接管，再点「终止任务」 | 收藏数保持 0，之后手动点击收藏仍然有效 |

按钮支持 `Tab` 聚焦和 `Enter` 或空格激活。浮窗默认在右下角，与目标重叠时会换到上方。系统开启「减少动态效果」时保留提示和预览时间，指针直接移至目标。

## 实现

- **宿主控制。** 每个连续运行周期持有独立的 `AbortSignal`。接管和停止会同时打断计时和旧动作。暂停的循环等待继续或终止，不会在后台排队输入。状态带递增版本号。
- **页面通信。** `addInitScript` 在顶层文档初始化注入脚本。`exposeBinding` 接收就绪、接管、继续和终止请求。宿主校验页面、主框架、允许的本地地址和文档标识，推送状态并返回回执。刷新后新文档重新握手。
- **视觉与输入。** Shadow DOM 隔离样式。装饰层允许点击穿透，只有控制按钮接收指针事件。每步根据 DOM 边界框预览目标，派发前复核文档、节点、坐标和命中。实际输入使用 Playwright 的 `mouse.click` 和逐字符的 `keyboard.insertText`，每个字符前再检查焦点和字段内容。

| 当前状态 | 事件 | 下一状态 |
| --- | --- | --- |
| `RUNNING` | 接管、目标持续不可用或点击效果无法确认 | `PAUSED` |
| `PAUSED` | 继续 | `RUNNING`，使用新的运行信号 |
| `RUNNING` / `PAUSED` | 终止或关闭页面 | `STOPPED` |
| `RUNNING` | 全部完成 | `STOPPED`，原因为 `completed` |
| `STOPPED` | 刷新、旧消息或继续 | 保持终态 |

**停止的边界**　点击接管或终止会先在页面冻结预览。宿主处理请求后，不再派发新的自动输入。已经交给浏览器的一次点击、一个字符或一次滚动增量可能完成，无法撤销。如果页面主线程卡住，可在终端按 `Ctrl+C` 退出。

**刷新与未确认的点击**　`npm start` 认识演示页的固定控件，刷新后可以重新定位。选风景、跳转和收藏都要验证页面效果。若点击已经发出却未看到预期结果，任务会暂停并提示「请核对目标后继续」。可以手动完成当前动作再继续，或直接终止。

`npm run agent` 使用文档内的编号。意外刷新或替换目标可能让正在使用的编号失效，示例会停止并保留页面。自写脚本收到 `STALE_REF` 后可以重新快照，核对页面效果再决定下一步。两种演示都不会自动重放已派发的点击。

## 文件清单

| 文件 | 用途 |
| --- | --- |
| [demo.mjs](demo.mjs) | 启动有界面 Chromium，等待窗口关闭，处理退出信号 |
| [src/session.mjs](src/session.mjs) | 本地 HTTP 服务、临时浏览器上下文、双向通信和清理 |
| [src/controller.mjs](src/controller.mjs) | 状态机、运行信号、暂停与唤醒 |
| [src/actions.mjs](src/actions.mjs) | 固定五步演示与效果确认 |
| [src/snapshot.mjs](src/snapshot.mjs) | 无障碍树快照、控件编号和节点解析 |
| [src/executor.mjs](src/executor.mjs) | 两种演示共用的预览、点击、输入、滚动和中断 |
| [src/agent.mjs](src/agent.mjs) · [examples/postcard.mjs](examples/postcard.mjs) | SDK 入口和按编号操作的完整示例 |
| [src/overlay.js](src/overlay.js) · [src/overlay.css](src/overlay.css) | 注入、动画、目标提示与控制浮窗 |
| [fixture/index.html](fixture/index.html) · [fixture/result.html](fixture/result.html) | 本地编辑页与跨文档预览页 |
| [fixture/studio.js](fixture/studio.js) · [fixture/studio.css](fixture/studio.css) | 草稿、收藏和响应式布局 |
| [fixture/alpine.svg](fixture/alpine.svg) · [fixture/coast.svg](fixture/coast.svg) | 两幅本地风景插图 |
| [test/controller.test.mjs](test/controller.test.mjs) · [test/browser.test.mjs](test/browser.test.mjs) | Node.js 单元测试与真实 Chromium 交互测试 |
| [快照测试](test/snapshot.test.mjs) · [执行器测试](test/executor.test.mjs) · [SDK 测试](test/agent.test.mjs) | 编号失效、动作中断和跨页流程 |
| [快照验证](scripts/verify-snapshot.mjs) · [执行器验证](scripts/verify-executor.mjs) · [SDK 验证](scripts/verify-agent.mjs) | 可复现的验证脚本和截图 |
| [package.json](package.json) · [package-lock.json](package-lock.json) · [.gitignore](.gitignore) | npm 命令、依赖版本与忽略规则 |
| [README.md](README.md) · [调研纪要](docs/ego-lite-core-mechanisms.zh-CN.md) | 运行指南、证据和局限 |

## 测试与调试

```sh
npm test
npm run test:unit
npm run test:browser
npm run test:agent
```

`npm test` 运行全部测试。`test:browser` 使用无界面 Chromium 和缩短的预览时间，包含 `test:agent`。可以单独运行某条用例，例如 `node --test --test-name-pattern=遮挡 test/browser.test.mjs`。

在仓库根目录运行以下脚本可重现验证过程，截图写入已忽略的 `test-results/issue-*/`。仓库内保留了[编号](docs/verification/issue-1/refs.jpg)、[滚动中接管](docs/verification/issue-2/paused.jpg)和[人工改写后的结果](docs/verification/issue-3/result.jpg)等示例。

```sh
node scripts/verify-snapshot.mjs
node scripts/verify-executor.mjs
node scripts/verify-agent.mjs
```

可以通过 `timing` 调整速度，单位为毫秒。[执行器](src/executor.mjs) 的 `move` 是移动时间，`dwell` 是抵达后停留，`character` 是逐字间隔，`scroll` 是滚动增量间隔。[固定演示](src/actions.mjs) 还有启动等待 `lead` 和步骤间隔 `gap`。开发者工具的 Elements 面板中可以展开 `#autobrowser` 的 Shadow Root。宿主状态可在 `Controller` 的 `#update` 处设断点查看。

## 数据与适用范围

- 本地服务只监听 `127.0.0.1` 的随机端口，仅读取列出的演示资源。临时上下文限制页面网络请求到该服务，不连接已有浏览器或使用个人登录资料。
- 为支持刷新和跨页预览，示例把称呼、寄语、图案和收藏标志存入当前标签页的 `sessionStorage`。演示不把字段内容写入日志或仓库。请使用虚构文字，关闭演示窗口后清空临时上下文。
- SDK 仅开放两张本地示例页，处理顶层文档和顶层滚动。跨域 iframe、嵌套滚动、浏览器原生控件和第三方网站未覆盖。Shadow DOM 仅隔离样式，不能作为权限边界。
