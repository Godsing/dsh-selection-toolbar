# 划词工具栏（`@local/dsh-selection-toolbar`）

在 Mac 的**任何应用**里选中一段文字，松手后选区旁边就浮出一个小工具栏：

**翻译 · 解释 · AI 搜索 · 问问 DeepSeek · 总结 · ⋯**

![划词工具栏](assets/toolbar.png)

这是豆包桌面版「划词工具栏」的最小可用版本：**只实现「选中 → 浮出工具栏」**。工具栏里的选项目前都是占位，点一下只会关掉工具栏并把这次点击记下来；翻译/解释/搜索等后续动作还没接。

## 能力（翻译 / 查词 / 解释）

工具栏只有这三项，点一下 → **新建一个会话 → 结果开在悬浮窗里**。

| 动作 | 上下文 | 思考 | 工具 | 提示词要点 |
| --- | --- | --- | --- | --- |
| 翻译 | 整段 | `off` | 无 | 只输出译文；段落是"仅供理解、不要翻译"的背景 |
| 查词 | 整句 | `off` | 无 | 词典式说明：读音、词性、本句义项；成语俗语另说 |
| 解释 | 整段 | `low` | 仅 `web_search` | 概念在这个语境/专业场景下的含义，不复述整段；可搜索核实 |

**最小化上下文**：

* 系统提示词只有一句（`selection-tool` / `selection-tool-search` 两个预设的 persona，`complete: true`，不加载运行时上下文）；
* 预设里没有任何技能行；只有"解释"的预设挂了一个 `@deepseek-ai/dsh-tool-web`，且配置成 `search: true, fetch: false`——只开 `web_search`；
* Host 全局注册的少量工具仍会在 `agent/created` 里对这两个预设的会话 `deny` 掉，所以翻译/查词实测 `tools = []`，解释实测 `tools = ['web_search']`；
* 模型**固定**为 `deepseek-account / deepseek-flash`（`provider` / `model` 配置项），不跟随 App 的默认模型；`model` 优先于 `provider`——配置的 provider 没有这个模型时，会改用第一个列出它的 provider。启动时在 `agent/created` 里写一条会话级 `model/selection` 事件，思考档位同样写在这里（`off` / `low`），不动全局默认模型；只在首次 `startup` 时写，重开会话不会覆盖用户手动选的模型；
* 用户消息只含「动作 + 选中片段 + 该动作需要的上下文」。

会话与展示：Host 用 `sessionController.create({ agentPreset })` + `prompt` 建会话并发送消息，然后调用 **Hotkey Popout** 插件的 `/hotkey-popout/trigger`（先 `open-session`、等 180ms 再 `show-window`），由它把会话显示在悬浮窗里；显示后 700ms 会读一次它的 client-log 确认 navigate 真的被应用，没有就补发一次 `open-session`（覆盖悬浮窗页面刚加载、会跳过队列事件的冷启动情况）。没有装那个插件时会话仍会留在侧边栏，状态里会记录 `popoutError`。

> 悬浮窗自带「闲置超过 N 分钟就新建会话」的逻辑。为避免和我们"显示这条会话"的请求打架，Hotkey Popout 的客户端在决定新建会话前会先等 260ms 再看一次持久化状态：只要期间收到了 navigate（`hiddenAt` 清零 / 最近有导航），就恢复那条会话而不是新建；真正 `startSession` 前还会再检查一次，防止导航晚到而被覆盖。

`POST /selection-toolbar/act` `{id,text,paragraph,sentence}` 可以直接触发一次能力，用于验证（设置页的「上次执行」会显示会话 id、消息长度、粒度与思考档位）。

## 技能管理（设置 → 通用 → 划词工具栏）

点这一行（或右侧「管理技能」）展开技能管理：每个技能一行（名称 + 当前模型/思考档位/搜索状态），右侧「编辑技能」打开编辑表单：

| 字段 | 说明 |
| --- | --- |
| 模型 | 从 Host 的 model catalog 选（provider · model），每个技能可以不同 |
| 思考强度 | 该模型支持的档位（off/low/high/max…）；不支持的会置灰 |
| 搜索 | 是否给这个技能开放 `web_search`（开 → `selection-tool-search` 预设，关 → `selection-tool` 预设） |
| 提示词模板 | 就是发给模型的用户消息，必须包含 `{selection}` |

模板语法（很小的子集）：

* `{selection}` 选中文字、`{paragraph}` 段落、`{sentence}` 句子、`{line}` 行、`{context}` 自动（段落优先，否则句子）；
* `{{paragraph}}…{{/paragraph}}` 包住可选内容：值为空时整块省略（`sentence` / `context` / `selection` 同理）。默认模板就用它把「上下文」段整体藏掉；
* 上下文不比选区更长时按空处理（不重复传没信息量的内容）；渲染后折叠多余空行并去掉首尾空白。

保存会做校验：模板必须含 `{selection}`，模型必须在 catalog 里，档位必须是该模型支持的；保存后立即生效（helper 的工具栏项同步更新）。技能存在 `~/.dsh/selection-toolbar.json` 的 `skills` 字段，patch 里不再写 actions。

模型/档位是**每个技能**的会话级选择：创建会话后立即往该会话写一条 `model/selection`，下一轮请求就用它；预设层面的选择只作为兜底（flash + off/low）。App 的默认模型不受影响。

## 上下文（整句 / 整段）

选中之后，helper 会尽量把**选区所在的语义单元**一起取回来，随 `selection` 事件交给 Host，只放在内存里；工具行里的选项以后可以按需要挑不同粒度。设置 → 通用 会显示粒度和来源。

| `source` | 覆盖 | 取法 |
| --- | --- | --- |
| `marker` | Chrome、Electron（DSH 本体、飞书…） | Chromium text-marker API：`AXTextMarkerForIndex` → `AXParagraphTextMarkerRangeForTextMarker` / `AXSentenceTextMarkerRangeForTextMarker` → `AXStringForTextMarkerRange`，拿到精确的 DOM 段落、句子、行 |
| `range` | TextEdit、备忘录等原生 Cocoa 文本视图 | `AXSelectedTextRange` + `AXStringForRange` 向两侧扩到换行边界；句子按 `。！？；` 等标点切 |
| `none` | 微信等不暴露辅助功能文本的应用 | 只有选中文字；走 `⌘C` 回退时也只有选中文字 |

几个约束：

* 上限：选中文字 2000 字、段落 2000 字、句子 500 字、行 500 字。`contextFor()` 不再做二次截断：上下文不比选区更长（等于或更短）时就不附加。
* 查词时选区超过 20 字，视为误点，自动按「解释」执行（预设、思考档位、上下文粒度都切到解释）。
* 只读取选区附近约 ±900 字的窗口；比窗口更长的段落会被标成 `partial`，此时通常只回句子。
* **只有确实包含选中文字的上下文才会被采用**——有些应用给出的范围会和实际选中的文本错位，遇到这种情况宁可返回 `none`，也不返回错的段落。
* Chromium 的辅助功能树是按需开启的，个别时刻整棵树都不可见，这时同样只有选中文字。

## 交互

| 操作 | 效果 |
| --- | --- |
| 拖选文字后松开鼠标 | 选区下方（空间不够则在上方）浮出工具栏 |
| 双击选中一个词 | 同上 |
| `Shift` + 方向键 / `⌘A` 选择 | 同上 |
| 点击工具栏里的选项 | 记录这次点击并关闭工具栏（占位） |
| 点击工具栏以外 / `Esc` / 滚动 / 切换应用 / 选区变化 | 关闭工具栏 |
| 设置 → 通用 → **划词工具栏** | 查看运行状态、最近一次划词与点击，开关，或「试一试」把工具栏弹到鼠标处 |

工具栏是**非激活面板**：点它不会把焦点从正在编辑的应用抢走，选区也不会丢。

## 安装

在 DeepSeek Harness 里：插件市场 → 本地目录 → 选择本目录，或在对话里让 Agent 用 `plugin_manager` 安装：

```
install_bundle /Users/bytedance/Documents/ChatGPT/BetterAI/dsh-selection-toolbar
```

安装后 `index.js`（Host）会在第一次启动时用 `xcrun swiftc` 编译 `native/selection-helper.swift`（约 2 秒，需要 Xcode 命令行工具），产物放在 `~/Library/Caches/dsh-selection-toolbar/`，源码更新后会自动重编译。Client 部分新增的「设置 → 通用」行，安装后刷新一次窗口（`⌘ R`）即可看到。

## 配置

在本包的 `cordis.patch.yml` 或 profile 补丁里覆盖 `selection-toolbar` 这一行的 `config`：

```yaml
- id: selection-toolbar
  name: '@local/dsh-selection-toolbar'
  config:
    enabled: true              # 总开关，运行时也可在 设置 → 通用 里开关
    minChars: 1                # 少于这么多字不弹
    clipboardFallback: false   # 读不到辅助功能选区时是否模拟 ⌘C（默认关闭，见「触发规则」）
    showDelayMs: 90            # 松开鼠标到读取选区的延迟
    more: true                 # 末尾的 ⋯（前面带分隔线）
    hideOnScroll: true         # 滚动时关闭
    debug: false               # 把判定过程写进插件日志
    actions:                   # 顺序即显示顺序，symbol 是 SF Symbol 名
      - id: translate
        label: 翻译
        symbol: translate
      - id: explain
        label: 解释
        symbol: viewfinder
      - id: search
        label: AI 搜索
        symbol: magnifyingglass
      - id: ask
        label: 问问 DeepSeek
        symbol: quote.opening
      - id: summary
        label: 总结
        symbol: text.alignleft
```

`enabled` 的运行时开关会写进 `~/.dsh/selection-toolbar.json`，优先级高于 patch 里的值。

## 工作原理

三部分：

* **`native/selection-helper.swift`** —— 一个 AppKit 进程，负责原生体验：
  * 用 `CGEventTap`（listen-only）监听整台 Mac 的鼠标松开、按键与滚动；
  * 通过辅助功能 API 读取当前焦点元素的选中文本与选区矩形（先看焦点元素，再看祖先，再有限度地下探，WebKit/Chromium 的文本通常在 web area 上）；
  * 用一个 `.nonactivatingPanel` 无边框面板承载工具栏（毛玻璃 + 圆角 + 系统阴影），按选区矩形定位、贴边翻转、多屏跟随；
  * 选区变化、应用切换、`Esc`、点击外部、滚动都会关闭它。
* **`index.js`（Host）** —— 管理 helper 进程（编译、启动、崩溃重启、配置下发），提供窗口与设置行要用的接口：
  * `GET /selection-toolbar/state` —— helper 状态、权限、最近划词、最近点击、配置；
  * `POST /selection-toolbar/trigger` —— `preview` / `hide` / `retry` / `permission`；
  * `POST /selection-toolbar/settings` —— 开关；
  * `POST|GET /selection-toolbar/client-log` —— 设置行上报的探针，便于没有控制台时核验渲染。
* **`client.js`（Client）** —— 只有「设置 → 通用」里的一行：状态、最近划词/点击、开关、试一试。

### 权限

读取别的应用的选中文本需要**辅助功能**权限。helper 由 Harness 进程启动，继承 Harness 自己的授权（本机已授权），所以通常不需要额外弹窗；如果某台机器没授权，设置行会显示红字并提供「打开系统设置」按钮。

### 为什么需要原生 helper

DSH 的 Host 以纯 Node 方式运行在 Electron 主进程下，插件拿不到 `NSPanel`、`CGEventTap` 或辅助功能元素。一个独立的 AppKit 进程是用最小代价拿到「全局监听 + 可漂浮于任意 Space 的非激活窗口」的方式。

## 触发规则与安全边界

* **只响应左键松手**：右键完全忽略（不检测、不合成按键），不会干扰上下文菜单；工具栏在右键点到别处时会收起。
* **键盘手势只认精确组合**：`⇧+方向键`（可加 `⌥` 按词选）与**仅** `⌘A`。`⌘⇧A`、`⌃⌘A` 这类截图快捷键不会再被当成"全选"。
* **键盘手势永不模拟 ⌘C**，只读辅助功能选区。
* **选区必须是"有意义文本"**：去掉零宽/控制字符后，至少要有一个字母或数字；`AXImage` 元素、纯符号、纯空白一律拒绝——选中图片不会弹工具栏。
* **⌘C 回退默认关闭**。打开后也只在这些前提下运行：左键拖动/双击、焦点元素像文本控件、粘贴板里没有图片数据、复制结果不是 URL/file 路径、且不是终端/密码框/锁屏。

## 限制

* 仅支持 macOS。
* ⌘C 回退默认关闭，所以**完全不暴露辅助功能文本的应用（如微信聊天区）不会弹工具栏**；需要的话把 `clipboardFallback` 打开，并接受合成按键的副作用（截图工具、上下文菜单等）。
* 键盘选择只在 `Shift`+方向键 与 `⌘A` 后触发。
* 拖动选区时工具栏不会跟随，松开鼠标后才出现。
* 工具栏显示的是原生 AppKit 视图，不跟随 DSH 主题的深浅色切换——它跟随系统外观。

## 文件

```
index.js                       Host 插件：helper 生命周期、HTTP 接口
client.js                      Client 插件：设置 → 通用 的一行
cordis.patch.yml               Bundle 补丁与默认配置
native/selection-helper.swift  macOS 划词监听 + 浮动工具栏（源码，唯一事实来源）
bin/                           生成的 helper 二进制（gitignore，按需编译）
locale/{en,zh}.json            插件名称与描述
icon.svg                       插件图标
assets/toolbar.png             README 截图
```

## License

MIT
