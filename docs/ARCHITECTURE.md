# 架构与二次开发参考（dsh-selection-toolbar）

本文面向需要读懂、调试、修改本插件的工程师。用户向内容见 [../README.md](../README.md)。所有行为细节以源码为唯一事实来源。

## 1. 三个部件与一次划词的全链路

| 部件 | 运行位置 | 职责 |
| --- | --- | --- |
| `native/selection-helper.swift` | 独立 AppKit 进程（accessory） | `CGEventTap` 全局监听、辅助功能读选区与上下文、`NSPanel` 工具栏 |
| `index.js` | DSH Host（Node） | helper 生命周期、7 条 HTTP 路由、两个 agent 预设、能力会话与 prompt 组装 |
| `client.js` | Web Client | 仅 **设置 → 通用** 的一行：状态、最近划词/执行、开关、技能管理表单 |

一次划词：

```text
左键松开 / 键盘手势
  → CGEventTap 判定触发 → 辅助功能读取选区文本、矩形、上下文
  → helper stdout 输出 {"type":"selection",...} 与 {"type":"shown",...}
  → Host 记入内存（仅内存，HTTP 只暴露 60–80 字预览）
  → 用户点技能 → helper 输出 {"type":"action","id":...}
  → Host runCapability：建会话 + 发 prompt →（可选）交给悬浮窗展示
```

## 2. HTTP 路由（7 条，均 `kind: 'exact'`）

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/selection-toolbar/state` | helper 状态与权限、最近划词/执行、配置、diagnostics、日志 |
| POST | `/selection-toolbar/trigger` | `preview` / `hide` / `retry` / `permission` |
| POST/GET | `/selection-toolbar/settings` | 读写 `enabled` |
| POST/GET | `/selection-toolbar/client-log` | 设置行探针日志 |
| POST | `/selection-toolbar/act` | 直接触发一次能力（`{id,text,paragraph,sentence}`），用于端到端验证 |
| GET/POST | `/selection-toolbar/skills` | 读取/校验/保存技能列表 |
| GET | `/selection-toolbar/models` | model catalog（60 秒缓存） |

## 3. helper 双向协议（JSON-line）

### helper → Host（stdout）

`ready`、`permission`、`monitor`、`selection`、`shown`、`hidden`、`action`、`copied`、`error`、`log`、`preview`、`inspect`。

- `action`：点了某个技能（id 在已启用技能内且非 preview 才会触发 `runCapability`）。
- `copied`：点了复制按钮，helper 已把选中文本写入剪贴板；载荷 `{text(短预览), length}`，Host 记入 `lastCopy` 与 client-log，不建会话。

### Host → helper（stdin）

`configure`（下发 `actions`（仅含 `enabled !== false` 的技能）/`more`/`copy`/`minChars`/`showDelayMs`/`hideOnScroll`/`debug`）、`preview`（可选屏幕坐标）、`hide`、`retry`、`inspect`、`quit`。

> helper 收到 `configure` 后重建整条工具栏：技能按钮来自 `actions`，`copy:true` 时在最右侧加分隔线与「复制」按钮（SF Symbol `doc.on.doc`）。所有按钮都关闭时 `actions` 为空，`show()` 直接跳过、不弹空面板。

> Host 实际会下发 `configure`/`preview`/`hide`/`retry`/`quit`（停止 helper 时写 `quit`）；`inspect` 仅 helper 支持，Host 暂未使用。

## 4. 选区上下文管线（三源）

| `source` | 适用 | 取法 |
| --- | --- | --- |
| `marker` | Chromium / Electron（Chrome、DSH、飞书等） | text-marker API：`AXTextMarkerForIndex` → 段落/句子 marker range → `AXStringForTextMarkerRange` |
| `range` | 原生 Cocoa 文本视图（TextEdit、备忘录） | `AXSelectedTextRange` + `AXStringForRange`，向两侧扩到换行边界；句子按标点切 |
| `none` | 不暴露辅助功能文本的应用（如微信聊天区） | 仅选中文字 |

约束：

- 上限：选区 2000 字、段落 2000 字、句子 500 字、行 500 字；只读取选区附近约 ±900 字窗口，超窗口的段落标记 `partial`。
- **上下文必须真正包含选中文字**，否则宁可返回 `none`，也不返回错位段落。
- 选区探测顺序：焦点元素 → 最多 3 层祖先 → 有限 BFS 下探（≤48 节点、≤3 层），拒绝 `AXSecureTextField`/`AXImage`/无字母数字内容。
- 查词选区超过 20 字视为误点，自动按「解释」执行（预设、思考档位、上下文粒度一并切换）。

## 5. 能力会话（capability session）

- 运行时注册两个极简预设：`selection-tool`（无工具）与 `selection-tool-search`（仅 `dsh-tool-web`，配置 `search: true, fetch: false`）。persona 只有一句、`complete: true`、不加载技能。
- `agent/created` 时对全局注册的工具 definitions 全量 `deny`，因此翻译/查词 `tools=[]`，解释 `tools=['web_search']`。
- 模型与思考档位分两层：主路径在每次 `runCapability` 建会话后**无条件**向该会话 append 一条 `model/selection` 事件（`sessions.get(id).append(...)`，每次能力运行都先新建会话）；`agent/created` 监听器里的 `agentModel.select(...)` 仅在 `source === 'startup'` 时做预设级兜底，重开会话不覆盖用户手选。
- 模型钉选：`model` 优先于 `provider`；配置的 provider 没有该模型时，改用第一个列出它的 provider。catalog 缓存 60 秒；DSH 0.4 通过 `modelController.catalog()` 读取，旧版回退到 `sessionController.modelCatalog()`。
- 建会话：`sessionController.create({ agentPreset })` + `prompt({ mode: 'queue' })`。
- 模板渲染：5 个占位符 + `{{block}}` 可选块；上下文不比选区更长时丢弃；渲染后折叠空行。

## 6. 与 Hotkey Popout 的跨插件契约

- 依赖对方两条 trigger 语义：`open-session`、`show-window`。
- 时序：`open-session` → 约 180ms → `show-window` → 约 700ms 后读取对方 `/hotkey-popout/client-log`，确认出现 `navigate` 事件，否则补发一次 `open-session`（覆盖对方页面刚加载、跳过队列事件的冷启动）。
- 失败处理：对方未安装或未启用时，会话仍创建并留在侧边栏，`lastRun.popoutError` 记录原因。
- **升级风险**：任一方重命名这些路由或事件名，联动会静默失效（仅剩 `popoutError`）。

## 7. 触发与安全边界（实现细节）

- `CGEventTap` 为 `.listenOnly`，监听左右键、键按下、滚轮与 `tapDisabledByTimeout`，失效后自动重新启用。
- 触发判定：仅左键（双击，或移动 ≥5px 的拖选）；键盘仅 `Shift+方向键`（禁 `⌘`/`⌃`）与纯 `⌘A`；键盘手势永不合成 `⌘C`。
- `⌘C` 回退（默认关）前置条件：文本类 role、粘贴板无图片/URL/file、非终端（内置 10 个 bundle id 黑名单）、非安全输入框、非锁屏；复制后完整还原剪贴板。
- 面板：`.nonactivatingPanel`、`canBecomeKey=false`、`.menu` 毛玻璃、`allSpaces + transient`；选区变化按 0.35 秒轮询关闭。
- 按钮：mouseDown 只切按下态（更深的高亮），mouseUp 且仍在按钮内才上报动作，并保留 120ms 高亮后收起面板——点击手感与「松开才生效」的预期一致。

## 8. 状态与持久化

`$DSH_HOME/selection-toolbar.json`（默认 `~/.dsh/`）：

- `enabled`：运行时开关，优先级高于补丁。
- `copy`：复制按钮开关，缺省取补丁/默认值（默认 `true`）。
- `skills`：技能数组，字段 `enabled`/`id`/`label`/`symbol`/`provider`/`model`/`reasoningEffort`/`search`/`template`。
  - `enabled` 缺省按 `true` 处理（向后兼容旧配置）；为 `false` 时该技能不进工具栏 `actions`，但仍保留在技能列表里可重新打开。
  - `id` 需匹配 `^[a-z][a-z0-9-]{1,31}$`，`label` ≤12 字，`template` ≤8000 字且必须含 `{selection}`，`reasoningEffort` ∈ `off|low|high|max`。

仅内存、不落盘：`lastSelectionText`、`lastContext`、`lastRun`、`lastAction`、`lastCopy`（HTTP 只暴露短预览）。

## 9. 本地调试

- 看状态：`GET /state`（`helper.permission`、`helper.monitoring`、`lastSelection`、`lastRun`、`diagnostics`、`log`）。
- 设置行「试一试」= 触发 `preview`（helper 内置示例文本，无需真实选区）；「重启」= `retry`。
- `debug: true` 打开判定过程日志。
- 端到端验证技能：`POST /act`，随后看 `lastRun` 的会话 id、消息长度、粒度与思考档位。
- 验证复制：点工具栏复制或在 preview 后点复制，看 `lastCopy` 与 client-log 的 `copied` 事件；复制只写剪贴板、不建会话。
- helper 崩溃自动重启：最多 5 次、间隔 800ms。

## 10. 常见扩展任务

- **加一个技能**：在 `DEFAULT_SKILLS` 增项（带 `enabled: true`）并确认 JSON 规范化规则；`symbol` 用 SF Symbol 名；模板必须含 `{selection}`。也可直接在设置页新增，写入 JSON。
- **加一个工具栏按钮（如复制这类本地动作）**：Swift 的 `ToolbarController.configure` 加内置项（带分隔线）并在 `onAction` 本地处理、回一条 stdout 事件；Host 的 `handleLine` 加对应 case；`configurePayload` 加开关并在 `DEFAULTS`/patch 暴露。
- **改触发手势 / 加敏感应用黑名单**：Swift 侧 `Monitor.handle` 与相关 blocklist 常量。
- **换展示通道**：`popout: false`，或改 `openInPopout` 的时序与校验逻辑。
- **注入点**：Client 仅 `slots.inject('settings.general.item', ...)`（order 32），inject 服务为 `slots`/`locale`。

## 11. 依赖的 DSH 表面（升级检查清单）

- Host：`agentPresets.register`、`sessionController.create/prompt`、`modelController.catalog()`（旧版回退 `sessionController.modelCatalog()`）、`sessions.get().append('model/selection')`、`tools.restrict`、`agent/created` 事件。
- Client：仅注入 `slots`、`locale`；model catalog 与设置读写都通过普通 `fetch` 调本地路由，不注入 `remote`。
- 跨插件：`ctx.get('hotkeyPopout')?.showSession(sessionId)`（进程内服务，首选）；没有该服务时回退到 `/hotkey-popout/trigger` 的 `open-session`/`show-window` 与 client-log 的 `navigate` 事件名。
