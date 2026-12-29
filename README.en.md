# Selection toolbar (`dsh-selection-toolbar-macos`)

English | **[简体中文](README.md)**

Select text in **any app** on your Mac and a small toolbar pops up next to the selection. One click **translates, looks up, or explains** it (automatically starting a new session, shown in the floating panel when the Hotkey Popout plugin is installed), or use the **Copy** button on the far right to put the selected text straight on the pasteboard.

![The toolbar appearing below a paragraph selected in TextEdit](assets/selection-in-context.png)

![Platform](https://img.shields.io/badge/platform-macOS%2013%2B-555)
![Type](https://img.shields.io/badge/DSH-bundle-blue)
![Build](https://img.shields.io/badge/build-no%20build%20step%2C%20compiled%20on%20demand-success)
![Permissions](https://img.shields.io/badge/permissions-Accessibility%20required-orange)

## Table of contents

- [What it does](#what-it-does)
- [Install](#install)
- [Usage](#usage)
- [Configuration](#configuration)
- [How it works](#how-it-works)
- [Trigger rules and safety bounds](#trigger-rules-and-safety-bounds)
- [Limits](#limits)
- [Troubleshooting](#troubleshooting)
- [Files](#files)
- [Developing](#developing)
- [License](#license)

## What it does

- Select text in any app and the toolbar appears next to the selection (flips above when there is no room). It is a **non-activating panel**: clicking it never steals focus or loses the selection.
- Three built-in skills; each click starts a new session and sends a prepared prompt. On the far right (after a divider) is a **Copy** button that writes the selected text to the pasteboard without stealing focus or creating a session:

| Skill | Context | Thinking | Web access | What it does |
| --- | --- | --- | --- | --- |
| Translate (`translate`) | paragraph | `off` | none | Outputs the translation only; the paragraph is context for understanding |
| Lookup (`lookup`) | sentence | `off` | none | Dictionary-style entry: pronunciation, part of speech, the meaning in this sentence; selections over 20 characters fall back to Explain |
| Explain (`explain`) | paragraph | `low` | `web_search` only | Explains the concept in its context, optionally verifying online |

- Each skill has its own model, thinking level, web access, and prompt template, managed under **Settings → General → Selection toolbar**.
- **Every button has its own switch:** the three skills and the Copy button can each be toggled independently. A switched-off skill disappears from the toolbar but stays in settings so you can turn it back on; when all skills are off no empty panel appears, while Copy is unaffected.

## Install

**Requirements:**

- macOS 13 or newer. The npm package includes prebuilt helpers for both Apple Silicon (arm64) and Intel (x64), ad-hoc signed, so **Xcode is normally not required**.
- **DeepSeek Harness 0.2.2+**; on the 0.3 line, **0.3.0-rc.2+** is required, and on the 0.4 line, **0.4.0-rc.1+**. Verified on 0.4.0-rc.1.
- Xcode command line tools are needed only to rebuild after changing the Swift source or when the prebuilt binary is unusable (**the full Xcode app is not required**): verify with `xcrun --find swiftc`; if missing, run `xcode-select --install`.
- This plugin needs the **Accessibility permission** (see below).

Plain ESM with no install scripts. It uses the bundled prebuilt helper first; after a source change it tries to rebuild into `~/Library/Caches/dsh-selection-toolbar/`, falling back to the bundled binary when no toolchain is available or compilation fails.

Pick any of these install paths:

1. **Prebuilt package (recommended, most reliable right now):** download `dsh-selection-toolbar-macos-0.1.2.tgz` from [GitHub Release v0.1.2](https://github.com/Godsing/dsh-selection-toolbar/releases/tag/v0.1.2). In **Plugins → Add plugin**, select the archive (or enter its absolute local path), then enable it immediately. You can also install the Release URL from the CLI:

   ```sh
   dsh plugin add https://github.com/Godsing/dsh-selection-toolbar/releases/download/v0.1.2/dsh-selection-toolbar-macos-0.1.2.tgz
   # For a named profile:
   dsh plugin --profile <profile> add https://github.com/Godsing/dsh-selection-toolbar/releases/download/v0.1.2/dsh-selection-toolbar-macos-0.1.2.tgz
   ```

2. **npm:** the package name is `dsh-selection-toolbar-macos`. During the first-publish delay, the registry may temporarily report the `0.0.0-stage` placeholder. Check that `npm view dsh-selection-toolbar-macos version` returns `0.1.2`, then run `dsh plugin add dsh-selection-toolbar-macos@0.1.2`. If it still reports the placeholder, use the Release archive above.
3. **Local development:** clone this repository, then select its folder under **Plugins → Add plugin**, or ask an agent to install that absolute directory through `plugin_manager`.

If the settings row does not appear in an already-open window, press `⌘R`; restart the app if the Host half did not load.

**Verify:** under **Settings → General → Selection toolbar** the status row shows “running” with healthy permissions; clicking “Try it” pops a preview toolbar with sample text at the mouse without needing a real selection.

### Accessibility permission

Reading selected text in other apps requires the **Accessibility** permission; Screen Recording is not needed. The helper is launched by Harness and inherits its grant, so there is usually no extra prompt. If ungranted, the settings row shows a red hint with an “Open System Settings” button that opens the Accessibility pane directly.

## Usage

### How to trigger it

![The toolbar itself: Translate, Lookup, Explain, and the Copy button on the far right](assets/toolbar.png)

| Action | Effect |
| --- | --- |
| Left-button drag then release / double-click a word | Toolbar appears near the selection |
| `Shift` + arrow keys (add `⌥` for word selection) | Same |
| Plain `⌘A` (select all) | Same |
| Click the **Copy** button | Writes the selected text to the pasteboard without stealing focus or creating a session, then closes the toolbar |
| Click outside / `Esc` / scroll / switch app / selection changes | Close the toolbar |

### Skill manager

![Settings → General → Selection toolbar: two master switches and a switch per skill](assets/settings-row.svg)

Under **Settings → General → Selection toolbar**:

- Two master switches at the top: **Show the toolbar when text is selected** (master) and **Copy button** (shows/hides the far-right Copy button); both are written to `~/.dsh/selection-toolbar.json`.
- Open **Manage skills**: each skill is one row with its own **switch** at the front (turning it off removes the button from the toolbar but keeps its config); click “Edit skill” to edit:

| Field | Description |
| --- | --- |
| Model | Chosen from the Host model catalog (provider · model); can differ per skill |
| Thinking level | Levels supported by that model (`off`/`low`/`high`/`max`); unsupported ones are disabled |
| Search | Whether to enable `web_search` (on → `selection-tool-search` preset, off → `selection-tool` preset) |
| Prompt template | The user message sent to the model; must contain `{selection}` |

Template syntax (a small subset):

- Placeholders: `{selection}` selected text, `{paragraph}`, `{sentence}`, `{line}`, `{context}` automatic (paragraph first, then sentence).
- Optional blocks: `{{paragraph}}…{{/paragraph}}`; the whole block is dropped when the value is empty.
- Context no longer than the selection is treated as empty, so no low-signal content is sent.

Skills (including each skill’s `enabled` switch) live in the `skills` field of `~/.dsh/selection-toolbar.json`, and the copy switch in the same file’s `copy` field; saving applies immediately and syncs the helper toolbar.

Model-catalog reads use DSH 0.4’s `modelController.catalog()` and fall back to `sessionController.modelCatalog()` on older releases, so the model selector keeps working across upgrades.

## Configuration

Override under `config` in this package’s `cordis.patch.yml` or the profile patch `~/.dsh/profiles/<profile>/cordis.patch.yml` (on desktop, `<profile>` is usually `desktop`). For a local link plugin, editing the package’s own `cordis.patch.yml` is simplest. Toolbar items are driven by skills, so **do not put actions in the patch**.

| Key | Default | Description |
| --- | --- | --- |
| `enabled` | `true` | Master switch; runtime toggles are persisted and take precedence over the patch |
| `copy` | `true` | Whether to show the Copy button on the far right of the toolbar; toggleable at runtime |
| `minChars` | `1` | Selections shorter than this are ignored |
| `clipboardFallback` | `false` | Simulate `⌘C` when no accessibility selection is available (off by default; subject to blocklists) |
| `showDelayMs` | `90` | Delay between mouse-up and reading the selection, clamped to 0–1000 |
| `more` | `false` | Add a trailing `⋯` item after a divider |
| `hideOnScroll` | `true` | Dismiss the toolbar on scroll |
| `popout` | `true` | Whether to present results in the Hotkey Popout floating panel |
| `debug` | `false` | Advanced: write decision diagnostics to the helper log |
| `helperPath` | `''` | Advanced: explicit helper binary; empty compiles on demand |
| `provider` | `deepseek-account` | Advanced: fallback route for capability sessions; per-skill models are set in “Manage skills” |
| `model` | `deepseek-flash` | Advanced: fallback model for capability sessions, independent of the app default |
| `agentPreset` | `selection-tool` | Advanced: agent preset used by capability sessions |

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

> **Note:** the runtime `enabled` and `copy` toggles, plus the skills (each with its `enabled`), are written to `~/.dsh/selection-toolbar.json` and take precedence over the patch. For an npm install, override settings in the profile's `cordis.patch.yml`; for a local link checkout, editing the package's own `cordis.patch.yml` is simplest.

## How it works

The plugin has three parts. The full context pipeline, capability-session mechanics, and protocol are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) (Chinese only for now).

- **`native/selection-helper.swift` (native helper):** listens to mouse/keyboard/scroll through a listen-only `CGEventTap`, reads the focused element’s selected text, rectangle, and context via Accessibility, and hosts the toolbar in a `.nonactivatingPanel` frosted panel positioned at the selection. It renders only the enabled buttons pushed by the Host: a skill click reports its id back to the Host, while **Copy** writes the pasteboard locally (no session) and emits a `copied` event.
- **`index.js` (Host):** manages the helper (compile, launch, crash restart, config push), registers seven local HTTP routes, registers two minimal agent presets at runtime, filters toolbar buttons by `enabled`, and creates capability sessions, assembles prompts, and hands results to the popout.
- **`client.js` (Client):** only registers the **Settings → General** row: status, latest selection/copy/run, the master and copy switches, “Try it”, and the skill-manager form (with a per-skill switch).

### Integration with Hotkey Popout

![Clicking Translate opens the result as a new session in the floating panel](assets/result-in-popout.svg)

When `popout: true` and `dsh-hotkey-popout` is installed, after a capability session is created it calls that plugin’s in-process service `hotkeyPopout.showSession(sessionId)` to present the result in the floating panel; the service navigates, confirms the page applied it, and retries once. The service is used instead of HTTP because the `/hotkey-popout/*` routes require browser authentication, so a Host-side `fetch` would answer 401; the HTTP path remains only as a fallback. Without that plugin (or when disabled), the session is still created and stays in the main window sidebar, with `popoutError` recorded in the state.

### Why a native helper

The DSH Host runs as plain Node under the Electron main process, where a plugin cannot reach `CGEventTap`, Accessibility elements, or `NSPanel`. A separate AppKit process is the smallest way to get global monitoring plus a non-activating floating window across every Space.

## Trigger rules and safety bounds

- **Selection detection is triggered only by left-button release:** right-click never triggers detection or synthetic keys; however, when the toolbar is already open, right-clicking outside it dismisses the toolbar (system context menus are unaffected).
- **Exact keyboard gestures only:** `Shift+arrows` and plain `⌘A`; screenshot shortcuts like `⌘⇧A` or `⌃⌘A` are never mistaken for select-all.
- **Keyboard gestures never synthesize `⌘C`**; they only read the accessibility selection.
- **The selection must be meaningful text:** at least one letter or digit; `AXImage`, `AXSecureTextField`, pure symbols, and whitespace are rejected.
- **The `⌘C` fallback is off by default;** when enabled it only runs for left drag/double-click on text-like controls, with no image/URL/file on the pasteboard, excluding terminals, secure fields, the lock screen, and system settings, and the pasteboard is fully restored afterwards.

## Limits

- macOS only, and the Accessibility permission is required.
- Apps that expose no accessibility text (e.g. the WeChat chat area, `source=none`) do not show the toolbar by default; you can enable `clipboardFallback`, accepting the side effects of synthetic key presses.
- The toolbar is a native AppKit view that follows the **system** appearance, not the DSH theme.
- The toolbar does not follow an in-progress drag; it appears only after mouse-up.

## Troubleshooting

| Symptom | Cause / check | Fix |
| --- | --- | --- |
| No toolbar after selecting | Missing permission / app has no AX text / selection too short / master off | Check the status row and permission hint; grant Harness Accessibility; review `minChars` and `enabled` |
| `clipboardFallback` still does not copy | Hit a terminal/secure-field/lock-screen/image blocklist — by design | Use an app with accessibility text, or adjust the selection |
| Skill click errors or no session | See the “last run” error and client-log | Check model catalog availability; the plugin falls back to the default route and logs it |
| Session created but no floating panel | Popout plugin missing/disabled or `popout:false` | Expected; the session is in the sidebar, reason recorded in `popoutError` |
| Helper exits repeatedly | Crash auto-restart has reached its cap | Click “Restart” in the settings row and enable `debug:true` for helper logs |

## Files

```text
index.js                       Host plugin: helper lifecycle, capability sessions, HTTP routes
client.js                      Client plugin: Settings → General status row and skill manager
cordis.patch.yml               Bundle patch and default configuration
native/selection-helper.swift  macOS selection monitor + floating toolbar (source of truth)
bin/                           Prebuilt arm64/x64 helpers (included in the npm package; gitignored locally, buildable from source)
docs/ARCHITECTURE.md           In-depth architecture, context pipeline, and protocol reference
locale/{en,zh}.json            Plugin name and description
icon.svg                       Plugin icon
assets/                        README images (screenshots and diagrams)
```

## Developing

- Edit `client.js` → refresh with `⌘R`; edit `index.js` → restart the app; edit Swift → recompiles automatically.
- Adding a skill, changing trigger gestures / sensitive-app blocklists, swapping the presentation channel, the marker/range/none context pipeline, and the capability-session presets/tool denial are covered in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## License

[MIT](LICENSE)
