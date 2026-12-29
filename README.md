# 划词工具栏（`dsh-selection-toolbar-macos`）

**[English](README.en.md)** | 简体中文

在 Mac 的**任何应用**里选中一段文字，松手后选区旁边浮出一个小工具栏：一键 **翻译 / 查词 / 解释**（结果自动开成新会话，装了悬浮窗插件时直接弹在悬浮窗里），或点最右侧的**复制**直接把选中文本放进剪贴板。

![在 TextEdit 里选中一段文字后，工具栏出现在选区下方](assets/selection-in-context.png)

![平台](https://img.shields.io/badge/platform-macOS%2013%2B-555)
![类型](https://img.shields.io/badge/DSH-bundle-blue)
![构建](https://img.shields.io/badge/build-%E6%97%A0%E6%9E%84%E5%BB%B6%E6%AD%A5%EF%BC%8C%E9%A6%96%E8%BF%90%E8%A1%8C%E6%8C%89%E9%9C%80%E7%BC%96%E8%AF%91-success)
![权限](https://img.shields.io/badge/%E6%9D%83%E9%99%90-%E9%9C%80%E8%BE%85%E5%8A%A9%E5%8A%9F%E8%83%BD-orange)

## 目录

- [它能做什么](#它能做什么)
- [安装](#安装)
- [使用指南](#使用指南)
- [配置](#配置)
- [工作原理](#工作原理)
- [触发规则与安全边界](#触发规则与安全边界)
- [限制](#限制)
- [故障排查](#故障排查)
- [文件](#文件)
- [二次开发](#二次开发)
- [License](#license)

## 它能做什么

- 在任意 App 选中文本，工具栏自动出现在选区附近（空间不足时翻到上方），是**非激活面板**：点击不抢焦点、选区不丢失。
- 内置三个技能，点一下即新建会话并发送处理后的 prompt；最右侧还有一个**复制**按钮（带分隔线），点一下把选中文本写入剪贴板，不抢焦点、不新建会话：

| 技能 | 上下文粒度 | 思考强度 | 联网 | 做什么 |
| --- | --- | --- | --- | --- |
| 翻译（translate） | 整段 | `off` | 否 | 只输出译文，段落仅作理解背景 |
| 查词（lookup） | 整句 | `off` | 否 | 词典式说明：读音、词性、本句义项；选区超 20 字自动转「解释」 |
| 解释（explain） | 整段 | `low` | 仅 `web_search` | 解释概念在当前语境下的含义，可联网核实 |

- 每个技能可独立配置模型、思考强度、是否联网与提示词模板，在 **设置 → 通用 → 划词工具栏** 管理。
- **每个按钮都能单独开关**：三个技能与复制按钮各有一个独立开关，关掉的按钮不会出现在工具栏上（技能仍保留在设置里，可随时重新打开）；所有技能都关掉时不会弹出空面板，复制按钮不受影响。

## 安装

**前置条件**：

- macOS 13 或更高版本。npm 包同时附带 Apple Silicon（arm64）与 Intel（x64）的预编译 helper，并做了 ad-hoc 签名；通常**不需要安装 Xcode**。
- 需要 **DeepSeek Harness 0.2.2+**；0.3 系列需 **0.3.0-rc.2+**，0.4 系列需 **0.4.0-rc.1+**。当前版本在 0.4.0-rc.1 上验证。
- 只有修改 Swift 源码后重新编译、或预编译二进制不可用时才需要 Xcode 命令行工具（**无需完整 Xcode**）：用 `xcrun --find swiftc` 验证，缺失则运行 `xcode-select --install`。
- 本插件需要**辅助功能权限**（见下）。

纯 ESM、无 install 脚本。优先使用包内预编译 helper；源码更新后会尝试重新编译到 `~/Library/Caches/dsh-selection-toolbar/`，没有编译工具链或编译失败时回退到包内二进制。

三种安装方式任选其一：

1. **预构建包（推荐，当前最稳妥）**：从 [GitHub Release v0.1.2](https://github.com/Godsing/dsh-selection-toolbar/releases/tag/v0.1.2) 下载 `dsh-selection-toolbar-macos-0.1.2.tgz`，在 **插件 → 添加插件** 中选择该压缩包（或填入它的本地绝对路径），安装后选择立即启用。也可以直接用命令行安装 Release 地址：

   ```sh
   dsh plugin add https://github.com/Godsing/dsh-selection-toolbar/releases/download/v0.1.2/dsh-selection-toolbar-macos-0.1.2.tgz
   # 使用命名 profile 时：
   dsh plugin --profile <profile> add https://github.com/Godsing/dsh-selection-toolbar/releases/download/v0.1.2/dsh-selection-toolbar-macos-0.1.2.tgz
   ```

2. **npm**：包名为 `dsh-selection-toolbar-macos`。首次发布期间 registry 可能暂时显示 `0.0.0-stage` 占位版；请先确认 `npm view dsh-selection-toolbar-macos version` 返回 `0.1.2`，再执行 `dsh plugin add dsh-selection-toolbar-macos@0.1.2`。若仍是占位版，请使用上面的 Release 包。
3. **本地开发**：克隆本仓库后，在 **插件 → 添加插件** 中选择仓库目录；或让 Agent 用 `plugin_manager` 安装该目录的绝对路径。

若已打开的窗口没有出现设置行，按 `⌘R` 刷新；Host 半区未加载时重启 App。

**验证安装**：进入 **设置 → 通用 → 划词工具栏**，状态行显示「运行中」且权限正常；点「试一试」会在鼠标处弹出一个含示例文本的预览工具栏，无需真实选区即可验证。

### 辅助功能权限

读取其他应用的选中文本需要**辅助功能（Accessibility）**权限，不需要屏幕录制。helper 由 Harness 进程拉起、继承 Harness 的授权，通常无额外弹窗；未授权时设置行显示红字并提供「打开系统设置」按钮，点击直达辅助功能面板授权 Harness。

## 使用指南

### 触发方式

![工具栏本体：翻译、查词、解释，以及最右侧的复制按钮](assets/toolbar.png)

| 操作 | 效果 |
| --- | --- |
| 鼠标左键拖选后松开 / 双击选词 | 选区附近浮出工具栏 |
| `Shift` + 方向键（可加 `⌥` 按词选） | 同上 |
| 纯 `⌘A` 全选 | 同上 |
| 点击工具栏的**复制**按钮 | 把选中文本写入剪贴板，不抢焦点、不新建会话，然后关闭工具栏 |
| 点击工具栏以外 / `Esc` / 滚动 / 切换应用 / 选区变化 | 关闭工具栏 |

### 技能管理

![设置 → 通用 → 划词工具栏：两个总开关，以及每个技能的独立开关](assets/settings-row.svg)

在 **设置 → 通用 → 划词工具栏** 里：

- 顶部两个总开关：**当选中文本时显示工具栏**（总开关）与**复制按钮**（控制最右侧复制按钮的显隐），都写入 `~/.dsh/selection-toolbar.json`。
- 展开**管理技能**后，每个技能一行，行首是它的**独立开关**（关闭后该按钮从工具栏移除，但配置保留）；点「编辑技能」逐技能编辑：

| 字段 | 说明 |
| --- | --- |
| 模型 | 从 Host 的 model catalog 选择（provider · model），每个技能可不同 |
| 思考强度 | 该模型支持的档位（`off`/`low`/`high`/`max`），不支持的置灰 |
| 搜索 | 是否开放 `web_search`（开 → 用 `selection-tool-search` 预设，关 → `selection-tool` 预设） |
| 提示词模板 | 发给模型的用户消息，必须包含 `{selection}` |

模板语法（小子集）：

- 占位符：`{selection}` 选中文字、`{paragraph}` 段落、`{sentence}` 句子、`{line}` 行、`{context}` 自动（段落优先，否则句子）。
- 可选块：`{{paragraph}}…{{/paragraph}}`，值为空时整块省略。
- 上下文不比选区更长时按空处理，避免传入无信息量内容。

技能（含各自的 `enabled` 开关）保存在 `~/.dsh/selection-toolbar.json` 的 `skills` 字段，复制开关保存在同文件的 `copy` 字段，保存即生效并同步到 helper 工具栏。

模型目录读取兼容 DSH 0.4 的 `modelController.catalog()`；旧版自动回退到 `sessionController.modelCatalog()`，避免升级后模型下拉框为空。

## 配置

在本包 `cordis.patch.yml` 或 profile 补丁 `~/.dsh/profiles/<profile>/cordis.patch.yml` 的 `config` 下覆盖（桌面端 `<profile>` 通常是 `desktop`）；本地 link 插件直接改包内 `cordis.patch.yml` 最简单。工具栏项目由技能（skills）驱动，**不在补丁里写 actions**。

| 配置键 | 默认值 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 总开关，运行时切换写入状态文件、优先级高于补丁 |
| `copy` | `true` | 是否在工具栏最右侧显示「复制」按钮，运行时可切换 |
| `minChars` | `1` | 短于此长度的选区不弹 |
| `clipboardFallback` | `false` | 读不到辅助功能选区时是否模拟 `⌘C`（默认关，受多重黑名单约束） |
| `showDelayMs` | `90` | 松手到读取选区的延迟（毫秒），限制在 0–1000 |
| `more` | `false` | 是否在末尾加带分隔线的 `⋯` 项 |
| `hideOnScroll` | `true` | 滚动时关闭工具栏 |
| `popout` | `true` | 结果是否交给悬浮窗插件展示 |
| `debug` | `false` | 高级：把判定过程写入 helper 日志 |
| `helperPath` | `''` | 高级：显式 helper 二进制；留空按需编译 |
| `provider` | `deepseek-account` | 高级：能力会话兜底路由；单个技能的模型在「管理技能」里改 |
| `model` | `deepseek-flash` | 高级：能力会话兜底模型，不跟随 App 默认 |
| `agentPreset` | `selection-tool` | 高级：能力会话使用的 agent 预设 |

```yaml
- id: selection-toolbar
  name: 'dsh-selection-toolbar-macos'
  config:
    enabled: true
    minChars: 1
    clipboardFallback: false
    more: false
    copy: true
    provider: deepseek-account
    model: deepseek-flash
    agentPreset: selection-tool
    popout: true
```

> **注意：**`enabled`、`copy` 的运行时开关与技能（skills，含每个技能的 `enabled`）都写入 `~/.dsh/selection-toolbar.json`，优先级高于补丁。通过 npm 安装时，请在 profile 的 `cordis.patch.yml` 中覆盖配置；本地 link 开发时可直接改包内的 `cordis.patch.yml`。

## 工作原理

插件由三部分组成，完整的上下文管线、能力会话机制与协议见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

- **`native/selection-helper.swift`（原生 helper）**：用 `CGEventTap`（listen-only）监听鼠标/键盘/滚动，通过辅助功能 API 读取焦点元素的选中文本、矩形与上下文，用 `.nonactivatingPanel` 毛玻璃面板承载工具栏并按选区定位。工具栏只渲染 Host 下发的已启用按钮；点技能把 id 回传 Host，点**复制**则在本地直接写剪贴板（不经过 Host 建会话）并回一条 `copied` 事件。
- **`index.js`（Host）**：管理 helper（编译、启动、崩溃重启、配置下发），注册 7 条本地 HTTP 路由，运行时注册两个极简 agent 预设，按 `enabled` 过滤工具栏按钮，并负责创建能力会话、组装 prompt、调用悬浮窗展示。
- **`client.js`（Client）**：只在 **设置 → 通用** 注册一行：运行状态、最近划词/复制/执行、总开关与复制开关、「试一试」与技能管理表单（含每技能开关）。

### 与悬浮窗插件的联动

![点「翻译」后，结果开成一个新会话并出现在悬浮窗里](assets/result-in-popout.svg)

`popout: true` 且安装了 `dsh-hotkey-popout` 时，能力会话创建后会调用它暴露的进程内服务 `hotkeyPopout.showSession(sessionId)`，把结果弹在悬浮窗（该服务内部完成导航与「确认已应用、未应用补发一次」）。走服务而不是 HTTP，是因为 `/hotkey-popout/*` 路由要求浏览器认证，Host 侧 `fetch` 没有凭据会得到 401；没有该服务时才回退到 HTTP。未安装或关闭时，会话仍会正常创建并留在主窗口侧边栏，状态里记录 `popoutError`。

### 为什么需要原生 helper

DSH Host 以纯 Node 方式运行在 Electron 主进程下，插件拿不到 `CGEventTap`、辅助功能元素或 `NSPanel`。独立 AppKit 进程是用最小代价获得「全局监听 + 跨 Space 非激活悬浮窗」的方式。

## 触发规则与安全边界

- **只由左键松手触发选区检测**：右键不会触发检测、也不会模拟按键；但工具栏已经打开时，在它之外点右键会关闭工具栏（不影响系统上下文菜单）。
- **键盘手势只认精确组合**：`Shift+方向键` 与**纯** `⌘A`；`⌘⇧A`、`⌃⌘A` 等截图快捷键不会被误判成全选。
- **键盘手势永不模拟 `⌘C`**，只读辅助功能选区。
- **选区必须是有意义文本**：至少含一个字母或数字；`AXImage`、`AXSecureTextField`、纯符号、纯空白一律拒绝。
- **`⌘C` 回退默认关闭**；开启后也仅限左键拖选/双击、焦点像文本控件、剪贴板无图片/URL/file，且排除终端类 App、密码框、锁屏与系统设置，复制后完整还原剪贴板。

## 限制

- 仅支持 macOS，且必须授予辅助功能权限。
- 不暴露辅助功能文本的应用（如微信聊天区，`source=none`）默认不弹工具栏；可按需开启 `clipboardFallback`，但需接受合成按键的副作用。
- 工具栏是原生 AppKit 视图，跟随**系统外观**深浅色，不跟随 DSH 主题。
- 拖选过程中工具栏不跟随，松开鼠标后才出现。

## 故障排查

| 现象 | 原因 / 排查 | 处理 |
| --- | --- | --- |
| 选中文字但不弹工具栏 | 权限缺失 / 应用无 AX 文本 / 选区过短 / 总开关关闭 | 看设置行状态与权限提示；授权 Harness 辅助功能；检查 `minChars` 与 `enabled` |
| 开了 `clipboardFallback` 仍不复制 | 命中终端/密码框/锁屏/图片等黑名单，属设计行为 | 改用支持辅助功能文本的应用，或调整选区 |
| 点技能后报错或没开会话 | 看设置行「上次执行」的 error 与 client-log | 检查模型 catalog 可用性；插件会回退默认路由并记录日志 |
| 会话建了但悬浮窗没弹 | 未装/停用悬浮窗插件或 `popout:false` | 属正常，会话在侧边栏；`popoutError` 记录原因 |
| helper 反复退出 | 崩溃自动重启达到上限 | 点设置行「重启」，开 `debug:true` 查 helper 日志 |

## 文件

```text
index.js                       Host 插件：helper 生命周期、能力会话、HTTP 路由
client.js                      Client 插件：设置 → 通用 的状态行与技能管理
cordis.patch.yml               Bundle 补丁与默认配置
native/selection-helper.swift  macOS 划词监听 + 浮动工具栏（源码，唯一事实来源）
bin/                           预编译 arm64/x64 helper（npm 包内含；本地被 gitignore，可由源码构建）
docs/ARCHITECTURE.md           深入架构、上下文管线与协议参考
locale/{en,zh}.json            插件名称与描述
icon.svg                       插件图标
assets/                        README 配图（真实截图 + 示意图）
```

## 二次开发

- 改 `client.js` → 窗口 `⌘R`；改 `index.js` → 重启 App；改 Swift → 自动重编译。
- 加一个技能、改触发手势/敏感应用黑名单、换展示通道、上下文三源（marker/range/none）管线、能力会话的预设与工具 deny 等，见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

## License

[MIT](LICENSE)
