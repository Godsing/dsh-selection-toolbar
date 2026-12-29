/**
 * Host half of dsh-selection-toolbar-macos.
 *
 * Owns the macOS selection helper (./native/selection-helper.swift) and the
 * HTTP surface the settings row uses:
 *
 *   GET  /selection-toolbar/state     helper status + last selection/action
 *   POST /selection-toolbar/trigger   preview | hide | retry | permission
 *   POST /selection-toolbar/settings  { enabled }
 *   POST /selection-toolbar/client-log  client beacons (verification)
 *
 * The helper is a small AppKit process: it watches the session for a completed
 * selection in *any* app through the Accessibility API and floats a
 * non-activating panel with the toolbar next to it. The buttons are
 * placeholders — a click reports its id back here and the panel hides.
 *
 * Nothing in this plugin sends the selected text anywhere. It is kept in memory
 * so a future action can use it, and the last few entries are visible in
 * Settings → General for verification.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE_DIR = dirname(fileURLToPath(import.meta.url));
const ROUTE_STATE = '/selection-toolbar/state';
const ROUTE_TRIGGER = '/selection-toolbar/trigger';
const ROUTE_SETTINGS = '/selection-toolbar/settings';
const ROUTE_CLIENT_LOG = '/selection-toolbar/client-log';
const ROUTE_ACT = '/selection-toolbar/act';
const ROUTE_SKILLS = '/selection-toolbar/skills';
const ROUTE_MODELS = '/selection-toolbar/models';

/**
 * The skills behind the toolbar items. Each skill carries its own route,
 * thinking level, search switch and user-message template; the system prompt
 * stays a single sentence in the agent preset.
 *
 * Template syntax (deliberately small):
 *   {selection}  {paragraph}  {sentence}  {line}  {context}
 *   {{paragraph}} ... {{/paragraph}}   render the block only when non-empty
 * `context` is the paragraph, falling back to the sentence; a context that is
 * not longer than the selection adds nothing and renders as empty.
 */
const DEFAULT_SKILLS = [
  {
    id: 'translate',
    label: '翻译',
    symbol: 'translate',
    enabled: true,
    provider: 'deepseek-account',
    model: 'deepseek-flash',
    reasoningEffort: 'off',
    search: false,
    template: `翻译下面这段文字，只输出译文：
{selection}

{{paragraph}}
上下文（原文段落，仅供理解，不要翻译）：
{paragraph}
{{/paragraph}}`,
  },
  {
    id: 'lookup',
    label: '查词',
    symbol: 'character.book.closed',
    enabled: true,
    provider: 'deepseek-account',
    model: 'deepseek-flash',
    reasoningEffort: 'off',
    search: false,
    template: `以下是词汇查询的回答规则：
如果是英文，按照以下模板回答(中括号[]部分是占位，需要替换为其所要求的内容；括号（）内的部分是示例，你应该替换掉这些部分，包括 “[]” 和 “（）” 符号)：

**[还原后的词形]**

▶ 美语音标：[IPA 国际音标]

▶ 词根词缀分析

- **词根**：[若有，标注来源及含义，如希腊/拉丁词根]
- **词缀**：[前缀/后缀，标注含义；例如，否定前缀un-=不， un-（不）+ happiness（快乐）→ 不快乐]

▶ 常见含义

- **[常用含义1（如果用户提供了上下文，那么该词在上文中的含义必须列在这里作为第一个），格式上先写词性，如果该词性发音特殊，这词性后注明音标，否则不需要，然后给出翻译成中文时的常见表达，可以有多个，用“，”分隔]**
    - **使用场景**：[用生活化语言、类似于柯林斯词典的风格，一句大白话说清楚何时用它]
    - **例句**：[例：The company plans to upgrade its software system. 这个公司计划升级其软件系统。]
- [如果有其他常用含义，继续列出，非常见含义不用列出]

▶ 易混淆词汇

| 类型 | 词汇 | 关联或区别 |
|---|----|---|
| 相同词根 | [相同词根的常见词，例：portable(adj.便携的/可移植的)、transport(v.运输；n.交通工具/交通运输系统)；若没有，本行表格可以跳过] | [一句话教如何记忆] |
| 相同词缀 | [相同词缀的常见词；若没有，本行表格可以跳过] | [一句话教如何记忆] |
| 字形相似 | [指的是词根字符和当前词形似，但排列不同或某个字符不同；若没有，本行表格可以跳过] | [一句话教如何辨别、记忆] |
| 同近义词 | [若没有，本行表格可以跳过] | [一句话教如何辨别、使用] |  


如果是中文，按以下格式回答：

- 拼音：单个字时需给出；多个字时，只给出生僻字或易读错字的读音
- 含义：先说明含义，然后说明什么场景下使用，再给出例句；常见含义有多个的话，分点列出
- 来源：如果是成语或俗语或网络用语，给出出处；否则不用给出

---

以下是待查询词汇：
{selection}

{{sentence}}
所在句子（仅供辅助理解）：
{sentence}
{{/sentence}}`,
  },
  {
    id: 'explain',
    label: '解释',
    symbol: 'text.magnifyingglass',
    enabled: true,
    provider: 'deepseek-account',
    model: 'deepseek-flash',
    reasoningEffort: 'low',
    search: true,
    template: `解释这个概念/术语/句子：{selection}

{{paragraph}}
上下文（用于辅助你理解我看到这个概念时所在的语境，不要直接翻译）：
{paragraph}
{{/paragraph}}`,
  },
];

const EFFORT_IDS = ['off', 'low', 'high', 'max'];
const SKILL_ID_PATTERN = /^[a-z][a-z0-9-]{1,31}$/;

/** Normalize one skill; unknown ids are dropped by {@link normalizeSkills}. */
function normalizeSkill(entry) {
  if (entry === null || typeof entry !== 'object') return undefined;
  const id = typeof entry.id === 'string' ? entry.id.trim() : '';
  if (!SKILL_ID_PATTERN.test(id)) return undefined;
  const fallback = DEFAULT_SKILLS.find((skill) => skill.id === id);
  const effort = typeof entry.reasoningEffort === 'string' ? entry.reasoningEffort : '';
  return {
    id,
    enabled: entry.enabled !== false,
    label: typeof entry.label === 'string' && entry.label.trim() !== ''
      ? entry.label.trim().slice(0, 12)
      : (fallback?.label ?? id),
    symbol: typeof entry.symbol === 'string' && entry.symbol !== ''
      ? entry.symbol
      : (fallback?.symbol ?? 'circle'),
    provider: typeof entry.provider === 'string' && entry.provider !== ''
      ? entry.provider
      : (fallback?.provider ?? 'deepseek-account'),
    model: typeof entry.model === 'string' && entry.model !== ''
      ? entry.model
      : (fallback?.model ?? 'deepseek-flash'),
    reasoningEffort: EFFORT_IDS.includes(effort) ? effort : '',
    search: entry.search === true,
    template: typeof entry.template === 'string' && entry.template.trim() !== ''
      ? entry.template.slice(0, 8000)
      : (fallback?.template ?? '{selection}'),
  };
}

/** Keep the built-in three (in order), then any extra configured skills. */
function normalizeSkills(value) {
  const source = Array.isArray(value) && value.length > 0 ? value : DEFAULT_SKILLS;
  const byId = new Map();
  for (const entry of source) {
    const skill = normalizeSkill(entry);
    if (skill !== undefined && !byId.has(skill.id)) byId.set(skill.id, skill);
  }
  const ordered = [];
  for (const skill of DEFAULT_SKILLS) {
    ordered.push(byId.get(skill.id) ?? { ...skill });
    byId.delete(skill.id);
  }
  for (const skill of byId.values()) ordered.push(skill);
  return ordered;
}

/** The context values a template may use, with the no-redundancy rule applied. */
function templateValues(selection, context) {
  const source = context !== null && typeof context === 'object' ? context : {};
  const text = (value) => (typeof value === 'string' ? value.trim() : '');
  const needle = selection.trim();
  const useful = (value) => {
    const trimmed = text(value);
    if (trimmed === '') return '';
    if (needle !== '' && trimmed.length <= needle.length) return '';
    return trimmed;
  };
  const paragraph = useful(source.paragraph);
  const sentence = useful(source.sentence);
  return {
    selection,
    paragraph,
    sentence,
    line: text(source.line),
    context: paragraph !== '' ? paragraph : sentence,
  };
}

/** Render a skill template; blocks whose value is empty disappear entirely. */
export function renderTemplate(template, values) {
  const lines = String(template ?? '').replace(/\r\n?/g, '\n').split('\n');
  const output = [];
  let skipping = null;
  for (const line of lines) {
    const start = /^\s*\{\{\s*(paragraph|sentence|context|selection)\s*\}\}\s*$/.exec(line);
    const end = /^\s*\{\{\s*\/\s*(paragraph|sentence|context|selection)\s*\}\}\s*$/.exec(line);
    if (start !== null) {
      skipping = (values[start[1]] ?? '') === '' ? start[1] : null;
      continue;
    }
    if (end !== null) { skipping = null; continue; }
    if (skipping !== null) continue;
    output.push(line);
  }
  let text = output.join('\n');
  for (const [name, value] of Object.entries(values)) {
    text = text.split(`{${name}}`).join(value ?? '');
  }
  return text.replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
}

const DEFAULTS = {
  /** Master switch; also persisted at runtime in ~/.dsh/selection-toolbar.json. */
  enabled: true,
  /** Selections shorter than this are ignored. */
  minChars: 1,
  /**
   * Simulate ⌘C when an app exposes no accessibility selection. Off by default:
   * the synthetic copy can collide with screenshot tools and context menus.
   */
  clipboardFallback: false,
  /** Delay between mouse-up and reading the selection, in milliseconds. */
  showDelayMs: 90,
  /** Add the trailing ⋯ item after a divider. */
  more: false,
  /** Add the copy button on the far right of the toolbar. */
  copy: true,
  /** Dismiss the toolbar when the user scrolls. */
  hideOnScroll: true,
  /** Emit protocol diagnostics to the client log. */
  debug: false,
  /** Explicit helper binary; empty compiles ./native on demand. */
  helperPath: '',

  /** Provider route used for capability sessions (independent of the app default). */
  provider: 'deepseek-account',
  /** Model id used for capability sessions, whatever the app default is. */
  model: 'deepseek-flash',
  /** Agent preset for capability sessions (one sentence of system prompt, no tools). */
  agentPreset: 'selection-tool',
  /** Show results in the Hotkey Popout window when that plugin is installed. */
  popout: true,
};

/**
 * The two minimal presets the capability sessions run on. Neither carries a
 * skill row; the search variant adds only `web_search` (no `web_fetch`) for
 * "explain", which is the one action that may need to check a fact.
 */
const PRESET_PLAIN = 'selection-tool';
const PRESET_SEARCH = 'selection-tool-search';

const PRESETS = [
  {
    id: PRESET_PLAIN,
    name: '划词助手',
    description: '划词工具栏使用的精简 Agent：只有一句系统提示词，不加载工具与技能。',
    order: 90,
    plugins: [
      {
        id: 'persona',
        name: '@deepseek-ai/dsh-persona',
        config: {
          prefix: '你是划词助手，只做翻译、查词和解释。直接给出答案，简洁准确，不寒暄，不使用工具。',
          complete: true,
          includeRuntimeContext: false,
        },
      },
    ],
  },
  {
    id: PRESET_SEARCH,
    name: '划词助手（可搜索）',
    description: '解释用的精简 Agent：一句系统提示词，只开放 web_search，没有技能。',
    order: 91,
    plugins: [
      {
        id: 'persona',
        name: '@deepseek-ai/dsh-persona',
        config: {
          prefix: '你是划词助手，只做解释：解释概念在语境中的含义，需要核对事实时可用 web_search。直接给出答案，简洁准确。',
          complete: true,
          includeRuntimeContext: false,
        },
      },
      {
        id: 'tool-web',
        name: '@deepseek-ai/dsh-tool-web',
        config: { search: true, fetch: false },
      },
    ],
  },
];

const PRESET_PLANS = {
  [PRESET_PLAIN]: { reasoningEffort: 'off' },
  [PRESET_SEARCH]: { reasoningEffort: 'low' },
};

/** The settings row only needs a glimpse; the full text never leaves this process. */
function shortPreview(text, limit = 60) {
  return String(text ?? '').replaceAll('\n', ' ').replace(/\s+/g, ' ').trim().slice(0, limit);
}

/**
 * The helper reports the paragraph/sentence around the selection when the app
 * allows it. Keep the full text in memory for future actions and expose only
 * lengths and previews over the local HTTP route.
 */
function contextSummary(context) {
  if (context === null || typeof context !== 'object') return null;
  const paragraph = typeof context.paragraph === 'string' ? context.paragraph : '';
  const sentence = typeof context.sentence === 'string' ? context.sentence : '';
  const line = typeof context.line === 'string' ? context.line : '';
  if (paragraph === '' && sentence === '' && line === '') {
    return { source: String(context.source ?? 'none'), paragraphLength: 0, sentenceLength: 0, lineLength: 0 };
  }
  return {
    source: String(context.source ?? 'none'),
    partial: context.partial === true,
    paragraphLength: paragraph.length,
    sentenceLength: sentence.length,
    lineLength: line.length,
    paragraphPreview: shortPreview(paragraph, 80),
    sentencePreview: shortPreview(sentence, 80),
  };
}

function stateFilePath() {
  const home = process.env.DSH_HOME && process.env.DSH_HOME !== ''
    ? process.env.DSH_HOME
    : `${homedir()}/.dsh`;
  return `${home}/selection-toolbar.json`;
}

function readStateFile() {
  try {
    const parsed = JSON.parse(readFileSync(stateFilePath(), 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch { return {}; }
}

function writeStateFile(patch) {
  const next = { ...readStateFile(), ...patch };
  try {
    const file = stateFilePath();
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(next, null, 2));
  } catch { /* a read-only home must not break the toolbar */ }
  return next;
}

function helperCacheDir() {
  const home = process.env.HOME && process.env.HOME !== '' ? process.env.HOME : homedir();
  return join(home, 'Library', 'Caches', 'dsh-selection-toolbar');
}

/**
 * Locate the helper binary, compiling the Swift source when needed.
 *
 * The source is the single source of truth: a prebuilt binary is reused only
 * while it is at least as new as `native/selection-helper.swift`. Builds land
 * in ~/Library/Caches so a read-only package directory still works, with the
 * package's `bin/` as a fallback.
 */
export function resolveHelper(config, logger) {
  if (typeof config.helperPath === 'string' && config.helperPath !== '') {
    return existsSync(config.helperPath) ? config.helperPath : undefined;
  }
  const arch = process.arch === 'arm64' ? 'arm64' : process.arch === 'x64' ? 'x64' : process.arch;
  const source = join(PACKAGE_DIR, 'native', 'selection-helper.swift');
  const sourceTime = existsSync(source) ? statSync(source).mtimeMs : 0;
  const fresh = (candidate) => existsSync(candidate)
    && (sourceTime === 0 || statSync(candidate).mtimeMs >= sourceTime);

  const bundled = join(PACKAGE_DIR, 'bin', `dsh-selection-helper-${arch}`);
  if (fresh(bundled)) return bundled;
  if (!existsSync(source)) return undefined;

  let hash = 'unknown';
  try {
    hash = createHash('sha256').update(readFileSync(source)).digest('hex').slice(0, 12);
  } catch { /* keep the placeholder */ }
  const cached = join(helperCacheDir(), `dsh-selection-helper-${arch}-${hash}`);
  if (fresh(cached)) return cached;

  for (const target of [cached, bundled]) {
    try {
      mkdirSync(dirname(target), { recursive: true });
    } catch (error) {
      logger?.warn?.('[selection-toolbar] cannot create helper directory:', error);
      continue;
    }
    const result = spawnSync('xcrun', ['swiftc', '-O', '-o', target, source], {
      stdio: 'pipe',
      timeout: 180_000,
    });
    if (result.status === 0 && existsSync(target)) return target;
    const detail = String(result.stderr ?? '').trim().slice(0, 500);
    logger?.warn?.(`[selection-toolbar] helper build failed in ${target}:`, detail || `exit ${String(result.status)}`);
  }
  // Published packages may carry normalized mtimes, and machines without
  // Xcode cannot rebuild. Keep the bundled binary as the last resort.
  if (existsSync(bundled)) {
    logger?.warn?.('[selection-toolbar] using the bundled helper after rebuild failure');
    return bundled;
  }
  return undefined;
}

export const inject = ['webServer'];

/**
 * Read the deployment-wide model catalog across supported DSH versions.
 * DSH 0.4 exposes it through modelController; older releases keep the method
 * on sessionController. Optional chaining alone is not enough here because the
 * old call silently returns undefined when the newer service is available.
 */
async function requestModelCatalog(ctx) {
  const controller = ctx?.get?.('modelController');
  if (controller !== undefined && controller !== null && typeof controller.catalog === 'function') {
    return await controller.catalog();
  }
  const legacy = ctx?.get?.('sessionController');
  if (legacy !== undefined && legacy !== null && typeof legacy.modelCatalog === 'function') {
    return await legacy.modelCatalog();
  }
  return null;
}

export function apply(ctx, rawConfig) {
  const logger = typeof ctx.logger === 'function' ? ctx.logger('selection-toolbar') : console;
  const config = { ...DEFAULTS, ...(rawConfig && typeof rawConfig === 'object' ? rawConfig : {}) };
  const saved = readStateFile();
  let enabled = typeof saved.enabled === 'boolean' ? saved.enabled : config.enabled !== false;
  let copyEnabled = typeof saved.copy === 'boolean' ? saved.copy : config.copy !== false;
  // Saved skills win over the built-in defaults; the patch only seeds them.
  let skills = normalizeSkills(Array.isArray(saved.skills) ? saved.skills : DEFAULT_SKILLS);

  /** Mutable helper state reported to the settings row. */
  const helperState = {
    running: false,
    error: '',
    permission: null,
    monitoring: false,
    pid: 0,
  };
  /** Last detected selection; kept in memory only, and exposed as a short preview. */
  let lastSelection = null;
  /** Full paragraph/sentence of the last selection. */
  let lastContext = null;
  /** Full selected text of the last selection (the event carries a preview only). */
  let lastSelectionText = '';
  /** The last capability run, surfaced in Settings for verification. */
  let lastRun = null;
  /** Last placeholder action the user clicked. */
  let lastAction = null;
  /** Last copy the user triggered from the toolbar. */
  let lastCopy = null;
  let lastHidden = null;
  const clientLog = [];
  const diagnostics = [];

  let helper = null;
  let stdoutBuffer = '';
  let disposed = false;
  let restarts = 0;
  let restartTimer = null;

  const recordClientLog = (event, detail) => {
    clientLog.push({ time: Date.now(), event: String(event), detail: String(detail ?? '').slice(0, 600) });
    if (clientLog.length > 40) clientLog.shift();
  };

  const configurePayload = () => ({
    enabled,
    minChars: Number(config.minChars) || 1,
    clipboardFallback: config.clipboardFallback !== false,
    showDelayMs: Number(config.showDelayMs) || 90,
    more: config.more !== false,
    copy: copyEnabled,
    hideOnScroll: config.hideOnScroll !== false,
    debug: config.debug === true,
    actions: skills
      .filter((skill) => skill.enabled !== false)
      .map((skill) => ({ id: skill.id, label: skill.label, symbol: skill.symbol })),
  });

  const sendConfigure = () => {
    if (helper === null) return;
    try {
      helper.stdin?.write(`${JSON.stringify({ cmd: 'configure', ...configurePayload() })}\n`);
    } catch { /* the helper is going away */ }
  };

  const handleLine = (line) => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    switch (message?.type) {
      case 'ready':
        helperState.permission = message.permission === true;
        helperState.running = true;
        helperState.error = '';
        break;
      case 'permission':
        helperState.permission = message.trusted === true;
        break;
      case 'monitor':
        helperState.monitoring = message.active === true;
        break;
      case 'selection': {
        const text = String(message.text ?? '');
        lastSelectionText = text;
        lastContext = message.context && typeof message.context === 'object' ? message.context : null;
        lastSelection = {
          preview: shortPreview(text),
          length: text.length,
          app: String(message.app ?? ''),
          source: String(message.source ?? ''),
          test: message.preview === true,
          hasRect: message.hasRect === true,
          context: contextSummary(lastContext),
          at: Date.now(),
        };
        break;
      }
      case 'action': {
        const text = String(message.text ?? '');
        const actionId = String(message.id ?? '');
        if (skills.some((skill) => skill.id === actionId) && message.preview !== true) {
          void runCapability(actionId, lastSelectionText !== '' ? lastSelectionText : text);
        }
        lastAction = {
          id: String(message.id ?? ''),
          label: String(message.label ?? ''),
          preview: shortPreview(text),
          test: message.preview === true,
          context: contextSummary(message.context),
          at: Date.now(),
        };
        break;
      }
      case 'copied': {
        const text = String(message.text ?? '');
        lastCopy = {
          preview: shortPreview(text),
          length: Number.isFinite(Number(message.length)) ? Number(message.length) : text.length,
          at: Date.now(),
        };
        recordClientLog('copied', `${lastCopy.length} chars`);
        break;
      }
      case 'hidden':
        lastHidden = { reason: String(message.reason ?? ''), at: Date.now() };
        break;
      case 'error':
        helperState.error = String(message.message ?? 'helper error');
        break;
      case 'log':
        recordClientLog('helper', message.message ?? '');
        break;
      case 'preview':
        break;
      default:
        break;
    }
  };

  const startHelper = () => {
    if (helper !== null || disposed) return;
    if (process.platform !== 'darwin') {
      helperState.error = 'the selection toolbar is macOS only';
      return;
    }
    const binary = resolveHelper(config, logger);
    if (binary === undefined) {
      helperState.error = 'helper binary is unavailable — run `xcrun swiftc -O -o bin/dsh-selection-helper-arm64 native/selection-helper.swift`';
      return;
    }
    try {
      helper = spawn(binary, [], { stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (error) {
      helperState.error = error instanceof Error ? error.message : String(error);
      helper = null;
      return;
    }
    helperState.running = true;
    helperState.pid = helper.pid ?? 0;

    helper.on('error', (error) => {
      helperState.running = false;
      helperState.error = error instanceof Error ? error.message : String(error);
    });
    helper.on('exit', (code, signal) => {
      helperState.running = false;
      helperState.monitoring = false;
      helperState.pid = 0;
      helper = null;
      if (disposed) return;
      if (code !== 0 && code !== null) {
        helperState.error = `helper exited with code ${String(code)}${signal ? ` (${signal})` : ''}`;
      }
      if (restarts < 5) {
        restarts += 1;
        restartTimer = setTimeout(() => {
          restartTimer = null;
          if (!disposed) startHelper();
        }, 800);
      }
    });
    helper.stderr?.setEncoding('utf8');
    helper.stderr?.on('data', (chunk) => {
      const text = String(chunk).trim();
      if (text !== '') logger.debug('helper:', text.slice(0, 400));
    });
    helper.stdout?.setEncoding('utf8');
    helper.stdout?.on('data', (chunk) => {
      stdoutBuffer += String(chunk);
      let index = stdoutBuffer.indexOf('\n');
      while (index >= 0) {
        const line = stdoutBuffer.slice(0, index).trim();
        stdoutBuffer = stdoutBuffer.slice(index + 1);
        if (line !== '') handleLine(line);
        index = stdoutBuffer.indexOf('\n');
      }
    });
    sendConfigure();
  };

  const stopHelper = () => {
    if (restartTimer !== null) { clearTimeout(restartTimer); restartTimer = null; }
    const child = helper;
    if (child === null) return;
    helper = null;
    helperState.running = false;
    try { child.stdin?.write('{"cmd":"quit"}\n'); } catch { /* ignore */ }
    setTimeout(() => {
      try { if (child.exitCode === null) child.kill('SIGTERM'); } catch { /* ignore */ }
    }, 400).unref?.();
  };

  const readJsonBody = (req) => new Promise((resolve) => {
    let body = '';
    req.setEncoding?.('utf8');
    req.on('data', (chunk) => { body += chunk; if (body.length > 262_144) body = body.slice(0, 262_144); });
    req.on('end', () => resolve(body));
    req.on('error', () => resolve(''));
  });

  const json = (res, status, payload) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(payload));
  };

  const statePayload = () => ({
    platform: process.platform,
    helper: { ...helperState },
    config: {
      enabled,
      copy: copyEnabled,
      minChars: configurePayload().minChars,
      clipboardFallback: configurePayload().clipboardFallback,
      more: config.more !== false,
      helperPath: String(config.helperPath ?? ''),
      agentPreset: String(config.agentPreset ?? 'selection-tool'),
      provider: String(config.provider ?? 'deepseek-account'),
      model: String(config.model ?? 'deepseek-flash'),
      popout: config.popout !== false,
    },
    skills,
    defaults: DEFAULT_SKILLS,
    lastSelection,
    lastAction,
    lastCopy,
    lastHidden,
    lastRun,
    context: contextSummary(lastContext),
    log: clientLog.slice(-12),
    diagnostics,
  });

  /* ------------------------------------------------------- capabilities -- */

  const localOrigin = () => {
    try {
      const server = ctx.get('webServer');
      if (typeof server?.getOrigin === 'function') {
        const origin = server.getOrigin();
        if (typeof origin === 'string' && origin !== '') return origin.replace(/\/$/, '');
      }
      if (server && Number.isInteger(Number(server.port))) return `http://127.0.0.1:${String(server.port)}`;
    } catch { /* fall through */ }
    return '';
  };

  /** Whether the popup reported applying a navigation to this session. */
  async function navigatedInPopout(origin, sessionId) {
    try {
      const response = await fetch(`${origin}/hotkey-popout/client-log`, { cache: 'no-store' });
      if (!response.ok) return false;
      const body = await response.json();
      const entries = Array.isArray(body?.entries) ? body.entries : [];
      return entries.some((entry) => entry?.event === 'navigate' && String(entry?.detail ?? '') === sessionId);
    } catch {
      return false;
    }
  }

  /** Ask the Hotkey Popout plugin to show a session in its floating window. */
  async function openInPopout(sessionId) {
    if (config.popout === false) return { ok: false, reason: 'popout disabled' };
    // Prefer the in-process bridge the Hotkey Popout plugin provides. Its HTTP
    // trigger requires browser authentication, and a Host-side fetch carries no
    // credential, so that route answers 401.
    const bridge = ctx.get('hotkeyPopout');
    if (bridge !== undefined && typeof bridge?.showSession === 'function') {
      try {
        const result = await bridge.showSession(sessionId);
        if (result !== null && typeof result === 'object' && result.ok === true) return { ok: true };
        return { ok: false, reason: String(result?.reason ?? 'the popout did not show the session') };
      } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : String(error) };
      }
    }
    const origin = localOrigin();
    if (origin === '') return { ok: false, reason: 'the web server origin is unknown' };
    const post = async (body) => {
      const response = await fetch(`${origin}/hotkey-popout/trigger`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error(`hotkey-popout answered ${String(response.status)}`);
    };
    try {
      // Navigate first: the popout page records the session, then opening the
      // window restores exactly that one. The short pause gives the hidden
      // page's event channel time to apply the navigation before the window
      // gains focus (its focus handler also decides what to display).
      await post({ type: 'open-session', sessionId });
      await new Promise((resolve) => setTimeout(resolve, 180));
      await post({ type: 'show-window' });
      // A popup page that was still loading when the event was broadcast skips
      // queued history on connect, so confirm the navigation landed and repeat
      // it once if it did not.
      await new Promise((resolve) => setTimeout(resolve, 700));
      if (!(await navigatedInPopout(origin, sessionId))) {
        try {
          await post({ type: 'open-session', sessionId });
          recordClientLog('popout-retry', sessionId);
        } catch { /* leave it to the next action */ }
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : String(error) };
    }
  }

  /**
   * Run one skill: create a session on its preset, send the rendered template,
   * then surface it in the popout window. The preset's persona is the whole
   * system prompt; tool access comes from the search flag.
   */
  async function runCapability(actionId, selectionText) {
    let selection = String(selectionText ?? '').trim().slice(0, 2000);
    if (selection === '') {
      lastRun = { action: actionId, ok: false, error: 'the selection is empty', at: Date.now() };
      return { ok: false, error: 'the selection is empty' };
    }
    let skill = skills.find((entry) => entry.id === actionId);
    if (skill === undefined) return { ok: false, error: 'unknown skill' };

    // A dictionary lookup is word-level: a long selection means the user meant
    // to explain it, so switch skills instead of failing.
    let switchedFrom = '';
    if (skill.id === 'lookup' && selection.length > 20) {
      const explain = skills.find((entry) => entry.id === 'explain');
      if (explain !== undefined) { switchedFrom = 'lookup'; skill = explain; }
    }

    const message = renderTemplate(skill.template, templateValues(selection, lastContext));
    if (message === '') {
      lastRun = { action: skill.id, label: skill.label, ok: false, error: 'the template rendered an empty message', at: Date.now() };
      return { ok: false, error: 'the template rendered an empty message' };
    }
    try {
      const probe = ctx.get('sessionController');
      if (!probe) throw new Error('the session service is unavailable on this Host');
      const presetId = skill.search === true ? PRESET_SEARCH : PRESET_PLAIN;
      const created = await probe.create({ agentPreset: presetId });
      const sessionId = String(created?.sessionId ?? '');
      if (sessionId === '') throw new Error('the session service returned no session id');
      // create() already announced the Agent, so the route is written straight
      // into the new Session as its own `model/selection` event; the later
      // request reads the latest selection. The agent/created listener only
      // provides a preset-level fallback.
      try {
        const sessions = ctx.get('sessions');
        const live = sessions?.get?.(sessionId);
        if (live !== undefined && typeof live.append === 'function') {
          live.append('model/selection', {
            provider: skill.provider,
            model: skill.model,
            ...(skill.reasoningEffort === '' ? {} : { reasoningEffort: skill.reasoningEffort }),
          });
          recordClientLog('plan', `${sessionId}: ${skill.provider}/${skill.model} ${skill.reasoningEffort || 'default'}`);
        } else {
          recordClientLog('plan', `${sessionId}: no live session, kept the preset route`);
        }
      } catch (error) {
        recordClientLog('plan', `${sessionId}: append failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      const controller = new AbortController();
      await probe.prompt({
        requestId: `selection-toolbar-${Date.now().toString(36)}`,
        sessionId,
        mode: 'queue',
        content: [{ type: 'text', text: message }],
      }, controller.signal);
      const popout = await openInPopout(sessionId);
      lastRun = {
        action: skill.id,
        label: skill.label,
        ok: true,
        sessionId,
        messageLength: message.length,
        granularity: skill.id === 'lookup' ? 'sentence' : 'paragraph',
        preset: presetId,
        provider: skill.provider,
        model: skill.model,
        reasoningEffort: skill.reasoningEffort,
        search: skill.search === true,
        switchedFrom,
        popout: popout.ok === true,
        popoutError: popout.ok === true ? '' : String(popout.reason ?? ''),
        at: Date.now(),
      };
      return { ok: true, sessionId, message, skill: skill.id, preset: presetId, popout };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      lastRun = { action: skill.id, label: skill.label, ok: false, error: detail, switchedFrom, at: Date.now() };
      logger.warn(`skill ${skill.id} failed:`, detail);
      return { ok: false, error: detail };
    }
  }

  const stateHandler = (req, res) => {
    try {
      json(res, 200, statePayload());
    } catch (error) {
      json(res, 500, { error: error instanceof Error ? error.message : String(error) });
    }
  };

  const triggerHandler = async (req, res) => {
    const body = await readJsonBody(req);
    let type = 'preview';
    let x;
    let y;
    try {
      const parsed = JSON.parse(body || '{}');
      if (typeof parsed.type === 'string' && parsed.type !== '') type = parsed.type;
      if (Number.isFinite(Number(parsed.x))) x = Number(parsed.x);
      if (Number.isFinite(Number(parsed.y))) y = Number(parsed.y);
    } catch { /* default to preview */ }

    if (type === 'permission') {
      const child = spawn('open', ['x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'], {
        stdio: 'ignore', detached: true,
      });
      child.on('error', () => {});
      child.unref();
      json(res, 200, { ok: true, action: 'permission' });
      return;
    }
    if (helper === null) {
      if (type === 'retry') {
        restarts = 0;
        startHelper();
        json(res, 200, { ok: true, action: 'retry', helper: { ...helperState } });
        return;
      }
      json(res, 503, { ok: false, error: helperState.error || 'the helper is not running' });
      return;
    }
    const command = { cmd: type === 'hide' ? 'hide' : type === 'retry' ? 'retry' : 'preview' };
    if (x !== undefined && y !== undefined) { command.x = x; command.y = y; }
    try {
      helper.stdin?.write(`${JSON.stringify(command)}\n`);
    } catch (error) {
      json(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
      return;
    }
    json(res, 200, { ok: true, action: type });
  };

  const settingsHandler = async (req, res) => {
    if (req.method !== 'POST') {
      json(res, 200, { enabled, copy: copyEnabled });
      return;
    }
    const body = await readJsonBody(req);
    let patch;
    try {
      patch = JSON.parse(body || '{}');
    } catch {
      json(res, 400, { error: 'invalid JSON' });
      return;
    }
    const next = {};
    if (patch.enabled !== undefined) {
      if (typeof patch.enabled !== 'boolean') {
        json(res, 400, { error: 'enabled must be a boolean' });
        return;
      }
      enabled = patch.enabled;
      next.enabled = enabled;
    }
    if (patch.copy !== undefined) {
      if (typeof patch.copy !== 'boolean') {
        json(res, 400, { error: 'copy must be a boolean' });
        return;
      }
      copyEnabled = patch.copy;
      next.copy = copyEnabled;
    }
    if (Object.keys(next).length > 0) {
      writeStateFile(next);
      sendConfigure();
    }
    json(res, 200, { enabled, copy: copyEnabled });
  };

  /** Read or replace the toolbar skills. */
  const skillsHandler = async (req, res) => {
    if (req.method !== 'POST') {
      json(res, 200, { skills, defaults: DEFAULT_SKILLS });
      return;
    }
    const body = await readJsonBody(req);
    let patch;
    try { patch = JSON.parse(body || '{}'); } catch {
      json(res, 400, { error: 'invalid JSON' });
      return;
    }
    if (!Array.isArray(patch.skills)) {
      json(res, 400, { error: 'skills must be an array' });
      return;
    }
    const next = normalizeSkills(patch.skills);
    const catalog = await modelCatalog();
    for (const skill of next) {
      if (!skill.template.includes('{selection}')) {
        json(res, 400, { error: `skill '${skill.id}': the template must contain {selection}` });
        return;
      }
      if (catalog === null) continue;
      const group = (catalog.groups ?? []).find((entry) => entry.id === skill.provider);
      const model = (group?.models ?? []).find((entry) => entry.id === skill.model);
      if (model === undefined) {
        json(res, 400, { error: `skill '${skill.id}': model '${skill.provider}/${skill.model}' is unavailable` });
        return;
      }
      if (skill.reasoningEffort !== ''
        && !(model.reasoning?.efforts ?? []).some((effort) => effort.id === skill.reasoningEffort)) {
        json(res, 400, { error: `skill '${skill.id}': '${skill.model}' does not support effort '${skill.reasoningEffort}'` });
        return;
      }
    }
    skills = next;
    writeStateFile({ skills });
    sendConfigure();
    json(res, 200, { skills });
  };

  /** The routable models for the edit form, with each model's efforts. */
  const modelsHandler = async (req, res) => {
    const catalog = await modelCatalog();
    if (catalog === null) {
      json(res, 503, { error: 'the model catalog is unavailable' });
      return;
    }
    json(res, 200, { default: catalog.default ?? null, groups: catalog.groups ?? [] });
  };

  /** Fire one capability with explicit text, for verification and future UI. */
  const actHandler = async (req, res) => {
    if (req.method !== 'POST') {
      json(res, 405, { error: 'POST required' });
      return;
    }
    const body = await readJsonBody(req);
    let request;
    try { request = JSON.parse(body || '{}'); } catch {
      json(res, 400, { error: 'invalid JSON' });
      return;
    }
    try {
      const id = String(request.id ?? '');
      if (!skills.some((skill) => skill.id === id)) {
        json(res, 400, { error: `unknown skill '${id}'` });
        return;
      }
      if (request.paragraph !== undefined || request.sentence !== undefined) {
        lastContext = {
          source: 'test',
          paragraph: typeof request.paragraph === 'string' ? request.paragraph : '',
          sentence: typeof request.sentence === 'string' ? request.sentence : '',
          line: '',
        };
      }
      lastSelectionText = String(request.text ?? '');
      const result = await runCapability(id, lastSelectionText);
      json(res, result.ok === true ? 200 : 500, result);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      lastRun = { action: String(request.id ?? ''), ok: false, error: detail, at: Date.now() };
      json(res, 500, { error: detail });
    }
  };

  const clientLogHandler = async (req, res) => {
    if (req.method === 'POST') {
      const body = await readJsonBody(req);
      try {
        const entry = JSON.parse(body || '{}');
        recordClientLog(entry.event ?? '', entry.detail ?? '');
      } catch { /* ignore malformed beacons */ }
      res.writeHead(204);
      res.end();
      return;
    }
    json(res, 200, { entries: clientLog, helper: helperState });
  };

  ctx.effect(() => {
    const offState = ctx.webServer.register({ kind: 'exact', path: ROUTE_STATE, handler: stateHandler });
    const offTrigger = ctx.webServer.register({ kind: 'exact', path: ROUTE_TRIGGER, handler: triggerHandler });
    const offSettings = ctx.webServer.register({ kind: 'exact', path: ROUTE_SETTINGS, handler: settingsHandler });
    const offLog = ctx.webServer.register({ kind: 'exact', path: ROUTE_CLIENT_LOG, handler: clientLogHandler });
    const offAct = ctx.webServer.register({ kind: 'exact', path: ROUTE_ACT, handler: actHandler });
    const offSkills = ctx.webServer.register({ kind: 'exact', path: ROUTE_SKILLS, handler: skillsHandler });
    const offModels = ctx.webServer.register({ kind: 'exact', path: ROUTE_MODELS, handler: modelsHandler });
    return () => {
      offState?.();
      offTrigger?.();
      offSettings?.();
      offLog?.();
      offAct?.();
      offSkills?.();
      offModels?.();
    };
  }, 'selection-toolbar: http surface');

  ctx.effect(() => {
    const disposers = [];
    let cancelled = false;
    void (async () => {
      try {
        const registry = ctx.get('agentPresets');
        if (!registry) throw new Error('the agent preset registry is unavailable');
        for (const definition of PRESETS) {
          const off = await registry.register(definition);
          if (cancelled) { await off(); continue; }
          disposers.push(off);
        }
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        diagnostics.push(`preset: ${detail}`);
        logger.warn('could not register the capability presets:', detail);
      }
    })();
    return () => {
      cancelled = true;
      for (const off of disposers) {
        try { void off(); } catch { /* already disposed */ }
      }
      disposers.length = 0;
    };
  }, 'selection-toolbar: presets');

  let catalogCache = { at: 0, value: null };

  /** The routable-model catalog, cached briefly; used to validate an effort. */
  async function modelCatalog() {
    const now = Date.now();
    if (catalogCache.value !== null && now - catalogCache.at < 60_000) return catalogCache.value;
    try {
      const value = await requestModelCatalog(ctx);
      catalogCache = { at: now, value: value ?? null };
    } catch { /* keep the previous cache */ }
    return catalogCache.value;
  }

  /**
   * The configured capability route. The model id wins over the provider: when
   * the configured provider does not list it, the first provider that does is
   * used. Null when no provider lists the model.
   */
  async function pinnedModel() {
    const catalog = await modelCatalog();
    const wantedProvider = String(config.provider ?? 'deepseek-account');
    const wantedModel = String(config.model ?? 'deepseek-flash');
    const groups = catalog?.groups ?? [];
    const preferred = groups.find((group) => group.id === wantedProvider
      && (group.models ?? []).some((model) => model.id === wantedModel));
    if (preferred !== undefined) return { provider: wantedProvider, model: wantedModel };
    for (const group of groups) {
      if ((group.models ?? []).some((model) => model.id === wantedModel)) {
        return { provider: String(group.id), model: wantedModel };
      }
    }
    return null;
  }

  /** The effort id when the current model advertises it, otherwise ''. */
  async function supportedEffort(selection, effort) {
    const catalog = await modelCatalog();
    const group = catalog?.groups?.find((entry) => entry.id === selection.provider);
    const model = group?.models?.find((entry) => entry.id === selection.model);
    const efforts = model?.reasoning?.efforts ?? [];
    return efforts.some((entry) => entry.id === effort) ? effort : '';
  }

  // Capability sessions run without tools: the preset carries no tool rows, but
  // a few host-registered global tools would still leak in, so deny them for
  // sessions on our preset. Scoped registrations are unaffected.
  ctx.effect(() => {
    const off = ctx.on('agent/created', async ({ agent, source }) => {
      try {
        const preset = agent?.session?.header?.agentPreset;
        const plan = preset === undefined ? undefined : PRESET_PLANS[preset];
        if (plan === undefined) return;

        // Capability sessions always run on the pinned route, never the app
        // default, with a session-local thinking level (off / low). Only on the
        // first start, so reopening a session keeps any model the user picked.
        const agentModel = agent?.model;
        if (source === 'startup' && agentModel?.select) {
          const route = await pinnedModel();
          if (route === null) {
            recordClientLog('model', `${preset}: pinned model unavailable, using the default route`);
          } else {
            const effort = await supportedEffort(route, plan.reasoningEffort);
            agentModel.select({
              provider: route.provider,
              model: route.model,
              ...(effort === '' ? {} : { reasoningEffort: effort }),
            });
            recordClientLog('model', `${preset}: ${route.provider}/${route.model} effort=${effort === '' ? 'default' : effort}`);
          }
        }

        // A few host-registered global tools would leak into the preset scope;
        // deny them. Scoped registrations (web_search in the search preset) stay.
        const agentCtx = agent?.ctx;
        const toolService = agentCtx?.get?.('tools');
        if (!toolService) return;
        const names = (toolService.definitions?.() ?? [])
          .map((tool) => tool?.name)
          .filter((name) => typeof name === 'string' && name !== '');
        if (names.length === 0) return;
        agentCtx.effect(() => toolService.restrict({ deny: names }), 'selection-toolbar: no tools');
        recordClientLog('preset-tools', `deny=${names.join(',')}`);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        diagnostics.push(`tools: ${detail}`);
        logger.warn('could not prepare the capability session:', detail);
      }
    });
    return () => { if (typeof off === 'function') off(); };
  }, 'selection-toolbar: preset sessions');

  ctx.effect(() => {
    startHelper();
    return () => {
      disposed = true;
      stopHelper();
    };
  }, 'selection-toolbar: helper');

  if (process.platform !== 'darwin') {
    diagnostics.push('the selection toolbar is macOS only');
  }
  logger.info(`listening; enabled=${String(enabled)} copy=${String(copyEnabled)} skills=${skills.filter((skill) => skill.enabled !== false).map((skill) => skill.id).join(',')} presets=${PRESETS.map((preset) => preset.id).join(',')}`);
}

export { DEFAULTS, DEFAULT_SKILLS, requestModelCatalog };
