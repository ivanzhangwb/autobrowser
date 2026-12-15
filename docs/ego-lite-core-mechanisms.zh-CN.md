# ego-lite 核心机制调研纪要

2026 年 12 月 16 日 · macOS / arm64 · 本地授权样本的调研记录

**最影响原型设计的发现是，网页输入、光标显示和任务控制走三条不同的路径。** 本机运行版通过 CDP 派发真实输入，通过原生接口显示指针和动作说明，由浏览器维护任务空间的控制权。点击函数可以先于光标动画完成。为了让人看清过程并有机会打断，演示需要自己安排可取消的预览时间，并在派发输入前重新检查状态。

## 一、调查范围和证据等级

**高**表示可在本机文件、反汇编指令或指定测试中直接核对。**中**表示多条证据支持的解释。**未确认**表示证据不足，尤其是跨组件的因果关系。离线测试只说明被测函数的行为。

| 样本 | 本机结果 | 用途 |
| --- | --- | --- |
| 实际运行的 ego lite | `0.6.4.33`，内嵌 Node `v26.13.0`，`ego-browser skill` 返回 v2.2.1 | 主要样本。默认 CLI 的真实路径、Node Helper 进程路径和 `ego.getBrowserVersion()` 一致 |
| 应用包 `Versions/Current` | `0.6.5.30`，对应 Helper 打印 v2.3.1 | 仅静态对照和读取使用指南，未切换运行中的浏览器 |
| 本地仓库 | `aa6659c`，入口 Skill 元数据为 v2.3.0 | 解释公开 SDK，不能据此确定本机正在执行的版本 |
| REA | `rea-agents@7.1.0`，本地 CLI 调用 | Mach-O 检查、函数起点检查、JS 包结构和选定函数分析 |

调研使用 REA CLI 和独立的 Node 24.24.0。Node 发行文件经过 SHA-256 校验。分析只读进行，未修改客户端或注册 MCP。下文用 `V` 表示应用包内所选的框架版本目录，用 `S` 表示 ego-lite 仓库 `aa6659c` 的 `package/ego-browser/src`。所有位置均相对于样本或源代码仓库。表中 SHA-256 仅列前 16 位。

| 简记 | 位置及依据 | SHA-256 前缀 |
| --- | --- | --- |
| CLI | `V/Helpers/ego-browser`，REA `inspect-macho` | `715e5be9f1b54675` |
| FW | `V/ego Framework`，REA `inspect-macho`、`inspect-macho-function-starts`，系统 `strings` 和 `objdump` | `215af7f8d392aeca` |
| Node Helper | `V/Helpers/ego Helper (Node).app/Contents/MacOS/ego Helper (Node)` | `edccd909befa5d7c` |
| SDK | `V/Resources/resources.pak` 的资源 61450，按包索引取出后读取 JS，行号从 1 开始 | `44a1f07c32995672` |
| 守护进程 | `V/Resources/local-ego-daemon/runtime/run-Wkm_BdgF.mjs`，压缩文件用函数名和行号定位 | `81428b00a94d21da` |
| 原生文案 | `V/Resources/zh_CN.lproj/locale.pak`，按资源 ID 对照反汇编 | `c3927758f7d244a6` |

REA 识别出 CLI 和 Node Helper 是 arm64 Mach-O 可执行文件，FW 是 arm64 动态库。FW 只列出三个对外导出符号，含 `_ChromeMain`，且缺少 `LC_FUNCTION_STARTS`。本次没有得到完整 C++ 源码或可直接按名称追踪的内部函数表。下文的原生地址都是这份 FW 的静态地址。

REA 对守护进程选择 `index.mjs` 和上述 `run-*.mjs` 做结构分析。SDK 整包语义分析返回部分覆盖，不能据此判定某个调用不存在。改用临时目录，仅将 SDK 的 9031–9102、14759–14845、15510–15607、15734–15755、15897–15957、17860–18030 行和守护进程的两段控制权判断函数交给 `analyze-javascript-application`。此次遍历 2,552 个语法树节点，解析失败 0 次。下列调用顺序另经原文件逐段核对。仓库只保留调研记录。

## 二、Agent 如何连接和驱动浏览器

```mermaid
flowchart LR
    A["Agent 读取 Skill"] --> B["ego-browser nodejs"]
    B --> C["客户端内嵌 Node 和 JS SDK"]
    C --> D["globalThis.ego 原生绑定"]
    D --> E["TaskSpace 控制权及快照"]
    D --> F["CDP 会话"]
    F --> G["Chromium 页面输入"]
    D --> H["浏览器原生光标及状态视图"]
    I["本地守护进程"] -->|"查询及操作任务空间"| B
    I -->|"有条件中断或续跑"| J["Agent 对话轮次"]
```

- **高 · 入口。** 入口 Skill `skills/ego-browser/SKILL.md` 引导 Agent 读取安装版指南。Agent 将 JS 交给 `ego-browser nodejs`，脚本运行在内嵌 Node 中。普通网页中的脚本通过 `page.evaluate()` 执行。仓库的 `S/index.ts` 区分直接执行的 `runMain()` 与嵌入模式的 `installEgoSdk()`。SDK 22341、22423–22436 行也有这两个分支。
- **高 · 分工。** TypeScript 编译出的 JS 包装 `TaskSpace`、`Page`、定位、等待和回执。宿主提供 `globalThis.ego`。本次运行时确认了 `snapshot`、`sendCDPMessage`、两个显示接口和三个控制接口确实是函数。CLI 内可见 `ego_cli_main.cc`、`ego.mojom.EgoCliBootstrap` 和 `EgoCliBridge`。FW 内可见 `ego.mojom.NodeService`、`NodeClient`、`NodeRuntime`、`NodeCdpChannel` 和 `NodeCdpChannelClient`。
- **中 · 进程通信。** 上述接口名、Mojo 消息提示和 Node Helper 进程共同支持 CLI 通过浏览器内部 Mojo 服务连接嵌入式运行时。没有跟踪每个进程之间的消息顺序。此工作流无需用户开启远程调试端口。
- **高 · CDP 往返。** SDK 8193–8194、8283、8370–8410 行以及 `S/browser-runtime.ts` 的 `ensureSession` 显示，SDK 对目标页执行 `Target.attachToTarget`，用会话 ID 发送指令。`ego.sendCDPMessage` 发送 JSON，`onCDPMessage` 按请求 ID 分发回复，发送失败走 `onSendCDPMessageError`。

## 三、页面感知、编号和输入

| 环节 | 证据与结论 | 置信度 |
| --- | --- | --- |
| 快照 | SDK 19851–19937、12243 行和 `S/driver/observe.ts` 显示，`page.snapshot()` 默认请求视口、动作标记、稳定定位提示。浏览器的 `ego.snapshot()` 提供文本和引用，另支持全页和子树 | 高 |
| 编号 | SDK 17860–18025、21003–21011 行和 `S/page-ref-registry.ts` 显示，Page 按 target 管理编号，按 frame、backendNodeId、documentId 识别节点，能沿用可用的原生编号。局部快照合并，全页快照替换，文档改变时旧引用失效 | 高 |
| 定位 | SDK 10008–10044、10143 行和 `S/element-resolver.ts` 显示，引用可以由 `DOM.resolveNode` 换成对象句柄。角色定位等路径可调用 `Accessibility.getFullAXTree`。CSS、文本等另有 DOM 查找路径 | 高 |
| 坐标 | SDK 15510–15607、15734 起。读取 `getBoundingClientRect()`，必要时滚动，检查可见、启用和遮挡。iframe 路径会结合 `DOM.getFrameOwner` 与 `DOM.getBoxModel` 换算坐标。跨进程 iframe 可单独计算用于顶层光标的坐标 | 高，iframe 仅静态核对 |
| 输入 | SDK 14759–14845、14946–14954、15113–15136 行和 `S/driver/page-actions.ts` 显示，普通点击派发移动、按下、抬起，按下前复核命中。填充会处理焦点、选区和控件类型，常规文本路径可用 `Input.insertText` | 高 |

**仍未确认**　可访问性角色和节点 ID 有实际对应关系，但这些证据不足以还原原生快照遍历 DOM、布局树和无障碍树的具体顺序与裁剪规则。

## 四、光晕、虚拟鼠标与控制条

**高 · 视觉反馈由宿主参与绘制。** FW 内保留了 `ego/browser/ui/views/agent_task_overlay/` 下的文件名和视图名。这些路径来自构建产物，机器上没有对应的完整 C++ 源文件。

| 视觉部分 | FW 内的名称 | 交叉证据 |
| --- | --- | --- |
| 边缘光晕和点阵 | `AgentAmbientView`，`ego.agent_task.ambient_enabled` | 中文资源 60171–60172 描述光晕和点阵可动态流动，关闭动态效果时保留静态光晕 |
| 指针和操作提示 | `AgentCursorView`、`ShowPointerEvent`、`AgentPresenceView` | 60173–60176 描述动作提示和停顿时的鼠标浮动，另有 `cursor_enabled` 和 `cursor_float_enabled` 两个设置名 |
| 状态和控制按钮 | `AgentTaskControlsView`、`AgentTaskOverlayContainerView` | 60082–60086 包含控制者、接管、交还和终止文案。指令引用及回调见下一节 |

**高 · 普通点击的同步顺序。** SDK 14780–14836、15909–15948、19104–19114 行与 `S/page-model.ts` 的显示适配器相互印证。

1. `showAgentActionLabel` 发起 `ego.setAgentTaskState(label)`，随即发送 `mouseMoved`。
2. 移动指令返回后，`showAgentCursor` 发起 `ego.animationHighlightMouseToPosition(x, y)`。
3. 两项显示请求均异步发出，显示失败不会阻断网页动作。普通顶层点击复核命中后派发按下和抬起。`click({ delay })` 在按下和抬起之间等待，不提供指针抵达前的预览。

**中 · 动画时间。** FW 静态地址 `0x464f678` 附近引用 `ShowPointerEvent` 和 `agent_cursor_view.cc`。非零事件分支在 `0x464f708` 附近组合常量 220000，关联的回调 `0x464fa1c` 清掉事件状态。若这里使用 Chromium `base/time/time.h` 中 `TimeDelta` 的微秒单位，约为 220 ms，可能表示短暂的事件反馈。未确认参数类型、移动曲线或帧耗时，不能把此值当作点击延迟。

**高 · 本次页面内未发现 Agent 遮罩节点。** 结合原生视图、文案以及第六节的 DOM 观测，主要显示层位于浏览器 UI 的判断有较强支撑。尚未确认光晕的实际着色器、合成层级、是否还有其他页面类型采用注入，以及是否存在通用的目标元素描边。本项目的目标描边属于原型设计。

## 五、接管、交还与终止

### 5.1 原生控制条

**高 · 按钮配对。** FW 的 `0x8fb4ed0` 和 `0x8fb4f88` 分别引用资源 60084「接管」和 60086「终止任务」，并调用相同的构建例程。相邻指令分别装入回调地址 `0x46518c8` 和 `0x4651974`。在 `0x4651b20` 与 `0x4651b8c` 附近，同一状态比较分别切换 60082/60083「你正在控制 / Agent 正在控制」及 60084/60085「接管 / 交还给 Agent」。

**中 · 事件分发。** 前一个回调使用视图保存的状态值，后一个回调传入常量 2，两者均间接调用共同的处理对象。这支持“切换控制者”和“终止”各有独立操作的判断。未追至最终 C++ 接收者，无法据此给内部枚举命名，也未证明原生按钮会直接请求守护进程的 HTTP 接口。

### 5.2 宿主和 SDK 的控制边界

| 场景 | 行为和依据 |
| --- | --- |
| Agent 控制 | `ownership = agent`，允许当前任务执行页面动作 |
| 人工临时控制 | `agentDelegatedToUser`。SDK 的 `task.handOff()` 调用 `ego.handOffTaskSpace()`。用户在 UI 接管也能形成此状态。手动接管原因键为 `manual_takeover`，权限提示有其他原因键 |
| 交还 Agent | `takeOverTaskSpace()` 方向是 **Agent 重新获得控制**。产品上的「接管」按钮方向与这个方法名容易混淆 |
| 结束 | `completeTaskSpace()` 撤销 Agent 任务状态并保留空间给用户，`closeTaskSpace()` 关闭空间。SDK 的 `task.finish({ keep })` 会结合保留页和页面归属选用相应操作 |

**高 · 合约和代码。** 见 ego-lite 仓库 `docs/native-bindings-api.md` 的 Runtime Model、Task Control 和 Chrome DevTools Protocol，SDK 9031–9091、19080–19098、19332–19404、21916–21926 行。用户控制时，宿主拒绝受控命令。原始 CDP 发送失败走 `onSendCDPMessageError`。收到 `EGO_TASK_SPACE_USER_IN_CONTROL` 后，SDK 会核实原因，仍由用户控制时，`stopForUserControl` 拒绝待处理的 CDP 请求。`markHardStop` 处理本轮输出。该机制没有证明任意 Node 循环都能被立即杀掉，也不能撤回已到达页面的输入。

### 5.3 本地守护进程的两种处理方式

**高 · 主动操作。** `run-Wkm_BdgF.mjs` 3220、3223 行有 `runBrowserTaskAction` 和 `POST threads/:threadId/browser-tasks/:spaceId`。3207–3208 行的 `BrowserTaskCoordinator.runAction` 串行处理操作，通过 `createEgoBrowserCli` 启动 `ego-browser nodejs` 并从标准输入执行相应命令。

| 操作 | 调用和后续行为 |
| --- | --- |
| `takeover` | 调用 `handOffTaskSpace` 并更新为人工控制。线程正在运行且没有在途浏览器命令时，记录接管并请求 `thread.turn.interrupt` |
| `return` | 调用 `takeOverTaskSpace` 并改回 Agent 控制。线程空闲时可通过 `thread.turn.start` 发起续跑 |
| `end` | 此命令分支先调用 `takeOverTaskSpace`，成功后调用 `completeTaskSpace`，解除绑定并记录结束。该分支没有无条件发出线程中断 |

**高 · 观察控制权变化。** 有绑定时 `ensurePolling` 启动间隔 1,000 ms 的任务空间查询。这里的 `snapshot` 调用 `listTaskSpaces`，不读取网页快照。`attributeChange` 根据命令是否在途或刚结束推断操作方。`decideOwnershipChange` 综合操作方、原因、状态和线程是否在运行作决定。有命令在途时，`onUserInControlFailure` 另有在命令被拒绝后确认手动接管的处理。用户结束或空间消失时可解除绑定并有条件中断。该轮询周期不能用来推算原生按钮响应时间。

守护进程还提供 `browserTasks.subscribeThreadChanges`。客户端 `Resources/local-ego-daemon/client/assets/chatbot-layout-D5Ys1Egq.js` 有 `openBrowserTaskHints` 和任务列表刷新逻辑。此证据只覆盖本地对话客户端与守护进程的通信。

## 六、行为复核与盲区

| 试验 | 实际结果 | 能证明的范围 |
| --- | --- | --- |
| 新建临时任务空间，在 `about:blank` 构造输入框、按钮和计数器 | 视口快照给出输入框 `@1` 和按钮 `@2`。原生按钮 `refId = 2`、`backendNodeId = 6`，后者同时匹配 DOM 和 AX 节点 | 这次编号与底层节点不同，三种观察能对应同一按钮 |
| 用 `fill`、`hover`、`click` 操作 | 输入值校验通过，计数从 0 到 1。按钮中心约为 (198.20, 20.75)，页面收到 (198, 20) 附近的移动、按下、抬起、点击，观测事件的 `isTrusted` 均为真 | 页面确实收到浏览器输入 |
| 移动前后查看文档及 `DOM.getDocument({depth: -1, pierce: true})` | 普通元素数量维持 7，开放 Shadow Root 为 0。穿透查看时仅发现 INPUT 的 `user-agent` 根，目标点仍命中按钮 | 此页未观察到 Agent 遮罩 DOM，不能排除所有页面上的其他路径 |
| 将按钮替换为同名新节点并重新快照 | 新按钮为 `@4`，点击旧 `@2` 返回 `Stale ref`，计数保持 1 | 同名新节点没有被旧操作误点 |
| 离线运行随包点击函数，模拟 CDP 和目标，两个显示 Promise 始终未完成 | 依次记录标签、移动、光标、命中复核、按下、抬起，函数正常返回 | 显示没有阻塞普通顶层点击，不代表实测动画时长 |
| 离线提取两版 `decideOwnershipChange` | 两版函数文本相同。手动接管、权限提示、在途命令、交还、结束等 10 组断言均通过 | 验证决策分支，未测试真实 GUI 与守护进程的端到端时序 |

仅操作新建的本地测试页，已用 `finish({ keep: [] })` 结束临时空间。未读取已有标签页内容、账户资料、Cookie 或令牌，未更新或改写应用包。未实际点击原生控制条，也未人为终止正在运行的对话。原生按钮到最终控制权写入的完整调用链、在途输入的最坏中断时延仍待验证。

## 七、调研如何影响原型

原型的浏览器输入、视觉反馈和控制权分别由 [动作循环](../src/actions.mjs)、[页面浮层](../src/overlay.js) 和 [宿主状态机](../src/controller.mjs) 管理。[会话模块](../src/session.mjs) 负责本地服务和页面通信。这一分工受到上面三条路径的启发。原型独立运行，不加载原应用的任何代码或用户资料。

| 调研发现 | 原型决定 |
| --- | --- |
| 原生显示请求可以晚于输入完成 | 在点击前加入可中断的移动与停留。派发前复核位置、命中和当前运行信号 |
| 原产品有原生浏览器视图 | 在受控顶层页面用 Shadow DOM 和 CSS 绘制边缘光晕、指针和按钮。无法覆盖浏览器工具栏 |
| 快照引用与文档相关 | 演示只需要已知 DOM 元素。每次预览重新定位，页面重载用新文档标识握手，不沿用旧坐标 |
| 控制权和线程中断有不同的条件 | Node 宿主直接维护 `RUNNING`、`PAUSED`、`STOPPED`。每次暂停或停止取消当前运行信号，已经交付浏览器的单次输入无法撤销 |

原型不实现通用的 AX 快照、任务空间和 Agent 对话协调。演示流程、验证方法与停止边界详见 [README](../README.md)。
