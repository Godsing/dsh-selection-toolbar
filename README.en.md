# Selection toolbar (`@local/dsh-selection-toolbar`)

Select text in **any** macOS app, release the mouse, and a small toolbar floats next to the selection:

**翻译 · 解释 · AI 搜索 · 问问 DeepSeek · 总结 · ⋯**

![Selection toolbar](assets/toolbar.png)

This is the smallest useful version of Doubao's desktop "selection toolbar": it implements **selecting text → the toolbar appears**, nothing more. The items are placeholders for now; a click dismisses the toolbar and records which one you picked.

## Capabilities (translate / lookup / explain)

The toolbar has exactly these three items; one click creates a session and opens it in the floating window.

| Action | Context | Thinking | Tools | Prompt |
| --- | --- | --- | --- | --- |
| Translate | paragraph | `off` | none | Output the translation only; the paragraph is context |
| Lookup | sentence | `off` | none | Dictionary entry: pronunciation, part of speech, the sense used here |
| Explain | paragraph | `low` | `web_search` only | What the concept means here; may search to verify |

**Minimal context**:

* The system prompt is one sentence (the persona of the `selection-tool` / `selection-tool-search` presets, `complete: true`, runtime context off);
* Neither preset carries a skill row; the explain preset adds only `@deepseek-ai/dsh-tool-web` with `search: true, fetch: false`;
* The few host-registered global tools are denied for both presets from `agent/created`, so translate/lookup report `tools = []` and explain reports `tools = ['web_search']`;
* The model is **pinned** to `deepseek-account / deepseek-flash` (`provider` / `model` config) and does not follow the app default; the model id wins over the provider, so if the configured provider does not list it the first provider that does is used. A session-local `model/selection` event carries the route and the thinking level (`off` / `low`) and is written from `agent/created` on first start only, so reopening a session never overwrites a model the user picked;
* The user message carries only the action, the selection and the context that action needs.

Sessions and display: the Host creates the session with `sessionController.create({ agentPreset })`, sends the message with `prompt`, then calls the **Hotkey Popout** plugin's `/hotkey-popout/trigger` (`open-session`, a 180 ms pause, then `show-window`). 700 ms after showing it reads the popup's client log to confirm the navigation was applied and repeats `open-session` once if not (a page that was still loading skips queued events on connect). Without that plugin the session still lands in the sidebar and `popoutError` records why.

> The popup has its own "start a new session after idling for N minutes" rule. To keep it from fighting the "show this session" request, the Hotkey Popout client waits 260 ms before deciding to start a new conversation and re-reads the persisted state: a navigation that arrived meanwhile (cleared `hiddenAt`, or a recent `navigatedAt`) makes it restore that session instead. It also checks once more right before `startSession`, so a late navigation cannot be overwritten.

`POST /selection-toolbar/act` `{id,text,paragraph,sentence}` runs one capability for testing; Settings shows the last run with its session id, message length, granularity and thinking level.

## Skill manager (Settings → General → Selection toolbar)

Opening that row (or **Manage skills**) shows one row per skill (name plus its model, thinking level and search state); **Edit skill** opens the form:

| Field | Meaning |
| --- | --- |
| Model | Any model from the Host catalog (provider · model); each skill may differ |
| Thinking level | The efforts that model supports; disabled when it has none |
| Search | Whether this skill may call `web_search` (on → `selection-tool-search` preset, off → `selection-tool`) |
| Prompt template | The user message; must contain `{selection}` |

Template syntax (a deliberately small subset):

* `{selection}`, `{paragraph}`, `{sentence}`, `{line}`, `{context}` (paragraph, else sentence);
* `{{paragraph}}…{{/paragraph}}` renders only when the value is non-empty (same for the others). The default templates use it to drop the whole context block;
* a context that is not longer than the selection counts as empty; rendered text collapses blank runs and is trimmed.

Saving validates the template, the model and the effort; the change applies immediately and the toolbar items follow. Skills live in `~/.dsh/selection-toolbar.json` under `skills`; the patch no longer carries actions.

Each skill's model, thinking level and search are session-local: a `model/selection` event is written into the new session right after creation and the next request uses it; the preset-level selection is only a fallback. The app default model is untouched.

## Context (sentence / paragraph)

After a selection the helper also tries to capture the **semantic unit around it** and hands it to the Host in the `selection` event (memory only). Toolbar items can choose a different granularity later. Settings → General shows the granularity and its source.

| `source` | Coverage | How |
| --- | --- | --- |
| `marker` | Chrome, Electron (Harness itself, Feishu, …) | Chromium text markers: `AXTextMarkerForIndex` → `AXParagraphTextMarkerRangeForTextMarker` / `AXSentenceTextMarkerRangeForTextMarker` → `AXStringForTextMarkerRange`, giving the exact DOM paragraph, sentence and line |
| `range` | TextEdit, Notes and other Cocoa text views | `AXSelectedTextRange` plus `AXStringForRange`, expanded to newline boundaries; sentences cut at `。！？；` and other punctuation |
| `none` | Apps without accessible text (WeChat, …) | Only the selected words; the `⌘C` fallback also carries only the selection |

Limits:

* Caps: selection 2000 characters, paragraph 2000, sentence 500, line 500. `contextFor()` no longer truncates a second time: a context that is not longer than the selection is dropped.
* A lookup with a selection over 20 characters counts as a misclick and runs as "explain" instead (preset, thinking level and context granularity).
* Only a ±900 character window around the selection is read; a longer paragraph is marked `partial` and usually only the sentence is returned.
* **A context is only accepted when it actually contains the selected words.** Some apps report a range that does not match their text; the helper then returns `none` instead of a wrong paragraph.
* Chromium's accessibility tree is enabled on demand, so at times the whole tree is invisible and only the selection is available.

## Interaction

| Action | Result |
| --- | --- |
| Drag-select text, then release | Toolbar appears below the selection (above it when there is no room) |
| Double-click a word | Same |
| `Shift` + arrows, or `⌘A` | Same |
| Click a toolbar item | Records the click and dismisses (placeholder) |
| Click outside / `Esc` / scroll / app switch / selection change | Dismisses |
| Settings → General → **Selection toolbar** | Status, last selection and click, on/off switch, and "Try it" |

The panel is **non-activating**: clicking it never takes keyboard focus away from the app you are editing, so the selection survives.

## Install

In DeepSeek Harness: Plugin Marketplace → local directory → this folder, or ask the agent to install it with `plugin_manager`:

```
install_bundle /Users/bytedance/Documents/ChatGPT/BetterAI/dsh-selection-toolbar
```

On first start the Host half compiles `native/selection-helper.swift` with `xcrun swiftc` (about 2 seconds, needs the Xcode command line tools) into `~/Library/Caches/dsh-selection-toolbar/`; the source is the single source of truth and is recompiled whenever it changes. Refresh the window (`⌘ R`) once to load the new Settings row.

## Configuration

Override the `selection-toolbar` row's `config` in this package's `cordis.patch.yml` or in your profile patch:

```yaml
- id: selection-toolbar
  name: '@local/dsh-selection-toolbar'
  config:
    enabled: true              # master switch; also toggled at runtime from Settings
    minChars: 1                # shorter selections are ignored
    clipboardFallback: false   # simulate ⌘C when no accessible selection (off by default)
    showDelayMs: 90            # delay between mouse-up and reading the selection
    more: true                 # the trailing ⋯ after a divider
    hideOnScroll: true         # dismiss on scroll
    debug: false               # log decisions to the plugin log
    actions:                   # display order; `symbol` is an SF Symbol name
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

The runtime switch is persisted to `~/.dsh/selection-toolbar.json` and overrides the patched `enabled`.

## How it works

Three parts:

* **`native/selection-helper.swift`** — an AppKit process that owns the native experience:
  * a listen-only `CGEventTap` watches mouse-up, keys and scrolling across the whole Mac;
  * the Accessibility API reads the focused element's selected text and selection rect (focused element, then ancestors, then a bounded walk down — WebKit/Chromium keep the text on the web area);
  * a borderless `.nonactivatingPanel` with a vibrancy card, rounded corners and the system window shadow hosts the toolbar, positioned against the selection, flipped at screen edges, and following the active display;
  * selection changes, app switches, `Esc`, outside clicks and scrolling dismiss it.
* **`index.js` (Host)** — owns the helper process (compile, spawn, restart on crash, push config) and serves what the window needs:
  * `GET /selection-toolbar/state` — helper status, permission, last selection, last action, config;
  * `POST /selection-toolbar/trigger` — `preview` / `hide` / `retry` / `permission`;
  * `POST /selection-toolbar/settings` — the switch;
  * `POST|GET /selection-toolbar/client-log` — beacons from the Settings row, so rendering can be verified without a console.
* **`client.js` (Client)** — only the Settings → General row: status, last selection/click, switch, "Try it".

### Permission

Reading another app's selected text needs the **Accessibility** permission. The helper is spawned by Harness and inherits Harness's own grant (already present on this Mac), so there is normally no extra prompt. Without it, the Settings row explains the problem and offers a button that opens the right System Settings pane.

### Why a native helper

Harness's Host runs as plain Node inside the Electron main process, so a plugin cannot reach `NSPanel`, `CGEventTap` or Accessibility elements. A separate AppKit process is the cheapest way to get both a true global watcher and a non-activating panel that floats over any Space.

## Trigger rules and safety bounds

* **Left mouse button only.** Right clicks are ignored entirely (no detection, no synthetic keys), so context menus are left alone; a right click elsewhere just dismisses the toolbar.
* **Exact keyboard shortcuts only**: `⇧`+arrows (optionally `⌥` for word-wise) and `⌘A` alone. Screenshot shortcuts such as `⌘⇧A` / `⌃⌘A` are no longer mistaken for "select all".
* **Keyboard gestures never simulate ⌘C**; they only read the accessibility selection.
* **Selections must be meaningful text**: after removing zero-width/control characters at least one letter or digit is required; `AXImage` elements, punctuation-only and blank selections are rejected, so selecting an image does not open the toolbar.
* **The ⌘C fallback is off by default.** When enabled it still requires a left drag/double-click, a text-like focused element, no image data on the pasteboard, a result that is not a URL/file path, and not a terminal, password field or the lock screen.

## Limitations

* macOS only.
* With the ⌘C fallback off by default, an app that exposes no accessible text at all (e.g. the WeChat chat pane) will not show the toolbar. Enable `clipboardFallback` if you want it and accept the synthetic-key side effects (screenshot tools, context menus).
* Keyboard selection is limited to `⇧`+arrows and `⌘A`.
* The toolbar does not follow the drag; it appears after the mouse is released.
* The toolbar is a native AppKit view, so it follows the system appearance rather than the Harness theme.

## Files

```
index.js                       Host plugin: helper lifecycle and HTTP surface
client.js                      Client plugin: the Settings → General row
cordis.patch.yml               Bundle patch and default config
native/selection-helper.swift  macOS selection watcher + floating toolbar (source of truth)
bin/                           Generated helper binaries (gitignored, built on demand)
locale/{en,zh}.json            Plugin title and description
icon.svg                       Plugin icon
assets/toolbar.png             README screenshot
```

## License

MIT
