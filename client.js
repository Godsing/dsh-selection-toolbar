/**
 * Client half of @local/dsh-selection-toolbar.
 *
 * The toolbar itself is a native macOS panel owned by the Host half. Here:
 * the Settings → General row (status, master switch, "try it") plus the
 * skill manager: one row per toolbar item, and an editor for its model,
 * thinking level, search switch and prompt template.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-selection-toolbar',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const NS = 'selection-toolbar';
    const BUILD = 'w3';
    const STATE_PATH = '/selection-toolbar/state';
    const TRIGGER_PATH = '/selection-toolbar/trigger';
    const SETTINGS_PATH = '/selection-toolbar/settings';
    const SKILLS_PATH = '/selection-toolbar/skills';
    const MODELS_PATH = '/selection-toolbar/models';
    const LOG_PATH = '/selection-toolbar/client-log';

    const DICT = {
      en: {
        title: 'Selection toolbar',
        hint: 'Select text in any app, then pick a skill. Results open in the floating window.',
        manage: 'Manage skills',
        collapse: 'Collapse',
        enabled: 'On',
        disabled: 'Off',
        test: 'Try it',
        retry: 'Restart',
        grant: 'Open System Settings',
        running: 'Running',
        notRunning: 'Not running',
        needsPermission: 'Accessibility permission is required',
        off: 'Turned off',
        lastSelection: 'Last selection · {app}',
        lastRun: 'Last run · {action} → {session} ({length} chars, thinking {effort})',
        switched: ' (switched from 查词)',
        lastRunFailed: 'Last run failed · {action}: {reason}',
        chars: '{count} chars',
        none: 'Nothing selected yet',
        problem: 'Selection toolbar unavailable: {reason}',
        showLabel: 'Show the toolbar when text is selected',
        skillsTitle: 'Skills',
        skillsHint: 'These {count} skills appear on the toolbar. Edit one to change its model, thinking level, search access and prompt template.',
        editSkill: 'Edit skill',
        back: 'All skills',
        model: 'Model',
        thinking: 'Thinking level',
        thinkingDefault: 'Default',
        thinkingUnsupported: 'This model has no thinking level.',
        search: 'Search',
        searchHint: 'Allow this skill to call web_search',
        template: 'Prompt template',
        templateNeedsSelection: 'The template must contain {selection}.',
        templateHint: 'Placeholders: {selection} selected text, {paragraph}, {sentence}, {context} (paragraph, else sentence). Wrap optional text in {{paragraph}}…{{/paragraph}} to drop it when empty. The template must contain {selection}.',
        reset: 'Restore default',
        cancel: 'Cancel',
        save: 'Save',
        saving: 'Saving…',
        saveFailed: 'Save failed: {reason}',
        loadedModels: 'Models unavailable: {reason}',
        skillMeta: '{model} · thinking {effort} · search {search}',
        on: 'on',
        offShort: 'off',
        noSkills: 'No skills yet.',
        copyToggle: 'Copy button',
        copyHint: 'Show a Copy button on the far right of the toolbar.',
        lastCopy: 'Last copy · {count} chars',
      },
      zh: {
        title: '划词工具栏',
        hint: '在任意应用里选中文字，再选一个技能；结果会开在悬浮窗里。',
        manage: '管理技能',
        collapse: '收起',
        enabled: '开启',
        disabled: '关闭',
        test: '试一试',
        retry: '重启',
        grant: '打开系统设置',
        running: '运行中',
        notRunning: '未运行',
        needsPermission: '需要辅助功能权限',
        off: '已关闭',
        lastSelection: '上次划词 · {app}',
        lastRun: '上次执行 · {action} → 会话 {session}（{length} 字，思考 {effort}）',
        switched: '（由查词自动切换）',
        lastRunFailed: '上次执行失败 · {action}：{reason}',
        chars: '{count} 字',
        none: '还没有划过词',
        problem: '划词工具栏不可用：{reason}',
        showLabel: '当选中文本时显示工具栏',
        skillsTitle: '技能管理',
        skillsHint: '这 {count} 个技能会显示在工具栏上。编辑可以改模型、思考强度、搜索开关和提示词模板。',
        editSkill: '编辑技能',
        back: '全部技能',
        model: '模型',
        thinking: '思考强度',
        thinkingDefault: '默认',
        thinkingUnsupported: '该模型没有思考档位。',
        search: '搜索',
        searchHint: '允许该技能调用 web_search',
        template: '提示词模板',
        templateNeedsSelection: '模板必须包含 {selection}。',
        templateHint: '占位符：{selection} 选中文字、{paragraph} 段落、{sentence} 句子、{context} 自动（段落优先，否则句子）。用 {{paragraph}}…{{/paragraph}} 包住可选内容，值为空时整块省略。模板必须包含 {selection}。',
        reset: '恢复默认',
        cancel: '取消',
        save: '保存',
        saving: '保存中…',
        saveFailed: '保存失败：{reason}',
        loadedModels: '模型列表不可用：{reason}',
        skillMeta: '{model} · 思考 {effort} · 搜索 {search}',
        on: '开',
        offShort: '关',
        noSkills: '还没有技能。',
        copyToggle: '复制按钮',
        copyHint: '在工具栏最右侧显示「复制」按钮。',
        lastCopy: '上次复制 · {count} 字',
      },
    };

    function makeT(ctx) {
      return (key, vars) => {
        let id = 'en';
        try {
          const snapshot = ctx.locale.getSnapshot();
          const active = String(snapshot?.active ?? snapshot?.id ?? 'en');
          id = active.slice(0, 2).toLowerCase() === 'zh' ? 'zh' : 'en';
        } catch { /* default */ }
        let text = DICT[id]?.[key] ?? DICT.en[key] ?? key;
        for (const [name, value] of Object.entries(vars ?? {})) text = text.replaceAll(`{${name}}`, String(value));
        return text;
      };
    }

    function report(event, detail) {
      try {
        void fetch(LOG_PATH, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ event, detail: detail === undefined ? '' : String(detail) }),
          credentials: 'same-origin',
        }).catch(() => {});
      } catch { /* never let telemetry break the row */ }
    }

    async function readJson(path) {
      try {
        const response = await fetch(path, { credentials: 'same-origin', cache: 'no-store' });
        if (!response.ok) return null;
        return await response.json();
      } catch { return null; }
    }

    async function postJson(path, payload) {
      try {
        const response = await fetch(path, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload ?? {}),
          credentials: 'same-origin',
        });
        const body = await response.json().catch(() => null);
        return { ok: response.ok, status: response.status, body };
      } catch (error) {
        return { ok: false, status: 0, body: { error: error instanceof Error ? error.message : String(error) } };
      }
    }

    const muted = { color: 'var(--dsw-alias-label-secondary)' };

    function Switch(props) {
      const { checked, disabled, onToggle, label } = props;
      return h('button', {
        type: 'button',
        role: 'switch',
        'aria-checked': checked === true,
        'aria-label': label,
        disabled: disabled === true,
        onClick: () => { if (disabled !== true) onToggle(!checked); },
        style: {
          flex: '0 0 auto',
          position: 'relative',
          width: 38, height: 22, padding: 0, border: 'none', borderRadius: 11,
          background: checked ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-border-l2)',
          cursor: disabled === true ? 'default' : 'pointer',
          opacity: disabled === true ? 0.45 : 1,
          transition: 'background .16s ease',
        },
      }, h('span', {
        'aria-hidden': true,
        style: {
          position: 'absolute', top: 3, left: checked ? 19 : 3,
          width: 16, height: 16, borderRadius: 8, background: '#fff',
          boxShadow: '0 1px 2px rgba(0,0,0,.28)',
          transition: 'left .16s ease',
        },
      }));
    }

    const buttonStyle = {
      border: '1px solid var(--dsw-alias-border-l1)',
      background: 'transparent',
      color: 'inherit',
      font: 'inherit',
      fontSize: 12,
      lineHeight: 1.2,
      padding: '5px 10px',
      borderRadius: 8,
      cursor: 'pointer',
      whiteSpace: 'nowrap',
    };

    const primaryButtonStyle = {
      ...buttonStyle,
      background: 'var(--dsw-alias-brand-primary)',
      borderColor: 'transparent',
      color: 'var(--dsw-alias-label-primary-foreground, #fff)',
    };

    const fieldStyle = {
      width: '100%',
      boxSizing: 'border-box',
      border: '1px solid var(--dsw-alias-border-l1)',
      borderRadius: 8,
      padding: '6px 8px',
      font: 'inherit',
      fontSize: 12,
      color: 'inherit',
      background: 'transparent',
    };

    const labelStyle = { fontSize: 11.5, ...muted, marginBottom: 4, display: 'block' };

    /** The catalog entry for the skill's provider/model, when available. */
    function findModel(models, provider, model) {
      if (models === null) return null;
      const group = (models.groups ?? []).find((entry) => entry.id === provider);
      const entry = (group?.models ?? []).find((item) => item.id === model);
      return entry === undefined ? null : { group, model: entry };
    }

    function effortsOf(models, provider, model) {
      return findModel(models, provider, model)?.model.reasoning?.efforts ?? [];
    }

    function modelName(models, provider, model) {
      return findModel(models, provider, model)?.model.name ?? model;
    }

    function effortName(models, provider, model, effort, t) {
      if (effort === '') return t('thinkingDefault');
      const found = effortsOf(models, provider, model).find((entry) => entry.id === effort);
      return found?.name ?? effort;
    }

    function SelectionToolbarRow(props) {
      const { ctx } = props;
      const [snapshot, setSnapshot] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const [panelOpen, setPanelOpen] = React.useState(false);
      const [editingId, setEditingId] = React.useState('');
      const [draft, setDraft] = React.useState(null);
      const [models, setModels] = React.useState(null);
      const [modelsError, setModelsError] = React.useState('');
      const [formError, setFormError] = React.useState('');
      const [localeRevision, setLocaleRevision] = React.useState(0);

      React.useEffect(() => {
        let alive = true;
        let timer = null;
        const load = async () => {
          const next = await readJson(STATE_PATH);
          if (!alive) return;
          if (next !== null) setSnapshot(next);
          timer = window.setTimeout(load, 2000);
        };
        void load();
        return () => { alive = false; if (timer !== null) window.clearTimeout(timer); };
      }, []);

      React.useEffect(() => {
        try {
          return ctx.locale.subscribe(() => setLocaleRevision((value) => value + 1));
        } catch { return undefined; }
      }, []);

      const t = React.useMemo(() => makeT(ctx), [ctx, localeRevision]);

      React.useEffect(() => {
        const node = document.querySelector('[data-dst-row="1"]');
        if (node === null) return undefined;
        const rect = node.getBoundingClientRect();
        report('row-rect', `top=${Math.round(rect.top)} left=${Math.round(rect.left)} w=${Math.round(rect.width)} h=${Math.round(rect.height)}`);
        return undefined;
      }, []);

      const ready = snapshot !== null;
      const enabled = snapshot?.config?.enabled !== false;
      const helper = snapshot?.helper ?? {};
      const lastSelection = snapshot?.lastSelection ?? null;
      const lastRun = snapshot?.lastRun ?? null;
      const lastCopy = snapshot?.lastCopy ?? null;
      const copyEnabled = snapshot?.config?.copy !== false;
      const skills = Array.isArray(snapshot?.skills) ? snapshot.skills : [];
      const defaults = Array.isArray(snapshot?.defaults) ? snapshot.defaults : [];
      const permission = helper.permission;

      const loadModels = React.useCallback(async () => {
        if (models !== null) return;
        const value = await readJson(MODELS_PATH);
        if (value === null) { setModelsError('catalog'); return; }
        setModels(value);
        setModelsError('');
      }, [models]);

      const openPanel = () => {
        setPanelOpen(true);
        void loadModels();
      };

      const toggle = async (next) => {
        setBusy(true);
        setSnapshot((current) => current === null ? current : { ...current, config: { ...current.config, enabled: next } });
        const result = await postJson(SETTINGS_PATH, { enabled: next });
        if (!result.ok) report('toggle-failed', result.body?.error ?? result.status);
        const fresh = await readJson(STATE_PATH);
        if (fresh !== null) setSnapshot(fresh);
        setBusy(false);
      };

      const toggleCopy = async (next) => {
        setBusy(true);
        setSnapshot((current) => current === null ? current : { ...current, config: { ...current.config, copy: next } });
        const result = await postJson(SETTINGS_PATH, { copy: next });
        if (!result.ok) report('copy-toggle-failed', result.body?.error ?? result.status);
        const fresh = await readJson(STATE_PATH);
        if (fresh !== null) setSnapshot(fresh);
        setBusy(false);
      };

      const toggleSkillEnabled = async (skill, next) => {
        setBusy(true);
        const updated = skills.map((entry) => (entry.id === skill.id ? { ...entry, enabled: next } : entry));
        setSnapshot((current) => current === null ? current : { ...current, skills: updated });
        const result = await postJson(SKILLS_PATH, { skills: updated });
        if (!result.ok) {
          report('skill-toggle-failed', result.body?.error ?? result.status);
          const fresh = await readJson(STATE_PATH);
          if (fresh !== null) setSnapshot(fresh);
        } else {
          setSnapshot((current) => current === null ? current : { ...current, skills: result.body?.skills ?? updated });
        }
        setBusy(false);
      };

      const test = async () => {
        setBusy(true);
        const result = await postJson(TRIGGER_PATH, { type: 'preview' });
        if (!result.ok) report('preview-failed', result.body?.error ?? result.status);
        window.setTimeout(async () => {
          const fresh = await readJson(STATE_PATH);
          if (fresh !== null) setSnapshot(fresh);
          setBusy(false);
        }, 260);
      };

      const startEdit = (skill) => {
        setEditingId(skill.id);
        setDraft({ ...skill });
        setFormError('');
        void loadModels();
      };

      const changeModel = (value) => {
        const [provider, model] = value.split('\u0000');
        setDraft((current) => {
          if (current === null) return current;
          const efforts = effortsOf(models, provider, model).map((entry) => entry.id);
          const effort = efforts.includes(current.reasoningEffort) ? current.reasoningEffort : '';
          return { ...current, provider, model, reasoningEffort: effort };
        });
      };

      const save = async () => {
        if (draft === null) return;
        if (!String(draft.template ?? '').includes('{selection}')) {
          setFormError(t('templateNeedsSelection'));
          return;
        }
        setFormError('');
        setBusy(true);
        const next = skills.map((skill) => (skill.id === draft.id ? { ...skill, ...draft } : skill));
        const result = await postJson(SKILLS_PATH, { skills: next });
        if (!result.ok) {
          const reason = result.body?.error ?? String(result.status);
          setFormError(t('saveFailed', { reason }));
          report('skills-save-failed', reason);
          setBusy(false);
          return;
        }
        setSnapshot((current) => current === null ? current : { ...current, skills: result.body?.skills ?? next });
        setEditingId('');
        setDraft(null);
        setBusy(false);
      };

      const statusText = () => {
        if (!ready) return '…';
        if (!enabled) return t('off');
        if (permission === false) return t('needsPermission');
        if (helper.running !== true) return `${t('notRunning')}${helper.error ? ` · ${helper.error}` : ''}`;
        return t('running');
      };

      const statusColor = !ready
        ? 'var(--dsw-alias-label-secondary)'
        : (!enabled
          ? 'var(--dsw-alias-label-secondary)'
          : (permission === false || helper.running !== true
            ? 'var(--dsw-alias-state-error-primary)'
            : 'var(--dsw-alias-state-success-primary)'));

      const preview = typeof lastSelection?.preview === 'string' ? lastSelection.preview : '';
      const length = Number.isFinite(Number(lastSelection?.length)) ? Number(lastSelection.length) : preview.length;
      const selectionLine = preview === ''
        ? t('none')
        : `${t('lastSelection', { app: lastSelection?.app || '—' })}「${preview}」· ${t('chars', { count: length })}`;

      const runLine = lastRun === null || lastRun === undefined
        ? ''
        : (lastRun.ok === true
          ? t('lastRun', {
            action: lastRun.label || lastRun.action || '',
            session: String(lastRun.sessionId || '').slice(-6),
            length: Number(lastRun.messageLength) || 0,
            effort: lastRun.reasoningEffort || 'default',
          }) + (lastRun.switchedFrom === 'lookup' ? t('switched') : '')
          : t('lastRunFailed', {
            action: lastRun.label || lastRun.action || '',
            reason: lastRun.error || 'unknown error',
          }) + (lastRun.switchedFrom === 'lookup' ? t('switched') : ''));

      const copyLine = lastCopy === null || lastCopy === undefined
        ? ''
        : t('lastCopy', { count: Number(lastCopy.length) || 0 });

      /* ------------------------------------------------------------ panel -- */

      const skillRows = skills.map((skill) => {
        const effort = effortName(models, skill.provider, skill.model, skill.reasoningEffort, t);
        const search = skill.search === true ? t('on') : t('offShort');
        const skillOn = skill.enabled !== false;
        return h('div', {
          key: skill.id,
          style: {
            display: 'flex', alignItems: 'center', gap: 10,
            padding: '9px 0',
            borderTop: '1px solid var(--dsw-alias-border-l1)',
            opacity: skillOn ? 1 : 0.55,
          },
        }, [
          h(Switch, {
            key: 'switch',
            checked: skillOn,
            disabled: busy,
            label: skill.label,
            onToggle: (value) => { void toggleSkillEnabled(skill, value); },
          }),
          h('div', { key: 'meta', style: { flex: 1, minWidth: 0 } }, [
            h('div', { key: 'label', style: { fontSize: 12.5, lineHeight: 1.5 } }, skill.label),
            h('div', { key: 'detail', style: { fontSize: 11, lineHeight: 1.6, ...muted } },
              t('skillMeta', {
                model: modelName(models, skill.provider, skill.model),
                effort,
                search,
              })),
          ]),
          h('button', {
            key: 'edit',
            type: 'button',
            style: buttonStyle,
            onClick: () => startEdit(skill),
          }, t('editSkill')),
        ]);
      });

      const supportedEfforts = draft === null
        ? []
        : effortsOf(models, draft.provider, draft.model);

      const editForm = draft === null ? null : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } }, [
        h('div', { key: 'head', style: { display: 'flex', alignItems: 'center', gap: 8 } }, [
          h('button', {
            key: 'back',
            type: 'button',
            style: { ...buttonStyle, border: 'none', padding: '2px 6px', ...muted },
            onClick: () => { setEditingId(''); setDraft(null); setFormError(''); },
          }, `‹ ${t('back')}`),
          h('div', { key: 'title', style: { fontSize: 12.5, fontWeight: 500 } }, `${t('editSkill')} · ${draft.label}`),
        ]),
        h('div', { key: 'model' }, [
          h('label', { key: 'l', style: labelStyle }, t('model')),
          h('select', {
            key: 's',
            value: `${draft.provider}\u0000${draft.model}`,
            onChange: (event) => changeModel(event.target.value),
            style: fieldStyle,
          }, (models?.groups ?? []).flatMap((group) => (group.models ?? []).map((model) => h('option', {
            key: `${group.id}/${model.id}`,
            value: `${group.id}\u0000${model.id}`,
          }, `${group.name || group.id} · ${model.name || model.id}`)))),
          modelsError !== '' ? h('div', { key: 'e', style: { fontSize: 11, marginTop: 4, color: 'var(--dsw-alias-state-error-primary)' } },
            t('loadedModels', { reason: modelsError })) : null,
        ]),
        h('div', { key: 'effort' }, [
          h('label', { key: 'l', style: labelStyle }, t('thinking')),
          h('select', {
            key: 's',
            value: draft.reasoningEffort || '',
            disabled: supportedEfforts.length === 0,
            onChange: (event) => setDraft((current) => current === null ? current : { ...current, reasoningEffort: event.target.value }),
            style: { ...fieldStyle, opacity: supportedEfforts.length === 0 ? 0.55 : 1 },
          }, [h('option', { key: 'default', value: '' }, t('thinkingDefault'))].concat(
            supportedEfforts.map((effort) => h('option', { key: effort.id, value: effort.id }, effort.name || effort.id)),
          )),
          supportedEfforts.length === 0
            ? h('div', { key: 'hint', style: { fontSize: 11, marginTop: 4, ...muted } }, t('thinkingUnsupported'))
            : null,
        ]),
        h('div', { key: 'search', style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 } }, [
          h('div', { key: 'text' }, [
            h('div', { key: 'l', style: { fontSize: 12.5 } }, t('search')),
            h('div', { key: 'h', style: { fontSize: 11, lineHeight: 1.6, ...muted } }, t('searchHint')),
          ]),
          h(Switch, {
            key: 's',
            checked: draft.search === true,
            label: t('search'),
            onToggle: (value) => setDraft((current) => current === null ? current : { ...current, search: value }),
          }),
        ]),
        h('div', { key: 'template' }, [
          h('label', { key: 'l', style: labelStyle }, t('template')),
          h('textarea', {
            key: 't',
            value: draft.template,
            rows: 10,
            spellCheck: false,
            onChange: (event) => setDraft((current) => current === null ? current : { ...current, template: event.target.value }),
            style: {
              ...fieldStyle,
              minHeight: 170,
              resize: 'vertical',
              lineHeight: 1.55,
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
            },
          }),
          h('div', { key: 'hint', style: { fontSize: 11, lineHeight: 1.6, marginTop: 4, ...muted } }, t('templateHint')),
        ]),
        formError !== '' ? h('div', { key: 'error', role: 'status', style: { fontSize: 11.5, color: 'var(--dsw-alias-state-error-primary)' } }, formError) : null,
        h('div', { key: 'actions', style: { display: 'flex', alignItems: 'center', gap: 8 } }, [
          h('button', {
            key: 'reset',
            type: 'button',
            style: { ...buttonStyle, ...muted },
            onClick: () => {
              const fallback = defaults.find((skill) => skill.id === draft?.id);
              if (fallback !== undefined) { setDraft({ ...fallback }); setFormError(''); }
            },
          }, t('reset')),
          h('div', { key: 'spacer', style: { flex: 1 } }),
          h('button', {
            key: 'cancel',
            type: 'button',
            style: buttonStyle,
            onClick: () => { setEditingId(''); setDraft(null); setFormError(''); },
          }, t('cancel')),
          h('button', {
            key: 'save',
            type: 'button',
            style: { ...primaryButtonStyle, opacity: busy ? 0.6 : 1 },
            disabled: busy,
            onClick: () => { void save(); },
          }, busy ? t('saving') : t('save')),
        ]),
      ]);

      const panel = !panelOpen ? null : h('div', {
        style: {
          border: '1px solid var(--dsw-alias-border-l1)',
          borderRadius: 12,
          padding: '12px 14px',
          marginBottom: 14,
          background: 'var(--dsw-alias-bg-layer-2)',
        },
      }, [
        h('div', { key: 'toggle', style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 } }, [
          h('div', { key: 'l', style: { fontSize: 12.5 } }, t('showLabel')),
          h(Switch, {
            key: 's',
            checked: enabled,
            disabled: busy,
            label: enabled ? t('enabled') : t('disabled'),
            onToggle: (next) => { void toggle(next); },
          }),
        ]),
        h('div', { key: 'copyToggle', style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginTop: 12 } }, [
          h('div', { key: 'l' }, [
            h('div', { key: 't', style: { fontSize: 12.5 } }, t('copyToggle')),
            h('div', { key: 'h', style: { fontSize: 11, lineHeight: 1.6, ...muted } }, t('copyHint')),
          ]),
          h(Switch, {
            key: 's',
            checked: copyEnabled,
            disabled: busy,
            label: t('copyToggle'),
            onToggle: (value) => { void toggleCopy(value); },
          }),
        ]),
        h('div', { key: 'divider', style: { margin: '12px 0 0', borderTop: '1px solid var(--dsw-alias-border-l1)' } }),
        h('div', { key: 'title', style: { fontSize: 12.5, fontWeight: 600, marginTop: 12 } }, t('skillsTitle')),
        h('div', { key: 'hint', style: { fontSize: 11, lineHeight: 1.6, marginTop: 2, ...muted } }, t('skillsHint', { count: skills.length })),
        h('div', { key: 'body', style: { marginTop: 8 } }, editingId === '' ? skillRows : editForm),
      ]);

      return h('div', { 'data-dst-row': '1', style: { display: 'block' } }, [
        h('div', {
          key: 'summary',
          style: {
            display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between',
            gap: 16, padding: '14px 0', color: 'inherit',
          },
        }, [
          h('div', {
            key: 'text',
            style: { minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3, cursor: 'pointer' },
            onClick: () => { if (panelOpen) setPanelOpen(false); else openPanel(); },
            role: 'button',
            tabIndex: 0,
            onKeyDown: (event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                if (panelOpen) setPanelOpen(false); else openPanel();
              }
            },
          }, [
            h('div', { key: 'title', style: { fontSize: 13, lineHeight: 1.4 } }, t('title')),
            h('div', { key: 'hint', style: { fontSize: 11.5, lineHeight: 1.6, ...muted } }, t('hint')),
            h('div', { key: 'status', style: { fontSize: 11.5, lineHeight: 1.6, color: statusColor } }, [
              h('span', {
                key: 'dot',
                'aria-hidden': true,
                style: {
                  display: 'inline-block', width: 6, height: 6, borderRadius: 3,
                  marginRight: 6, verticalAlign: 'middle', background: 'currentColor',
                },
              }),
              statusText(),
            ]),
            h('div', { key: 'selection', style: { fontSize: 11.5, lineHeight: 1.6, ...muted } }, selectionLine),
            runLine === '' ? null : h('div', {
              key: 'run',
              role: 'status',
              style: {
                fontSize: 11.5, lineHeight: 1.6,
                color: lastRun?.ok === true ? muted.color : 'var(--dsw-alias-state-error-primary)',
              },
            }, runLine),
            copyLine === '' ? null : h('div', {
              key: 'copyLine',
              role: 'status',
              style: { fontSize: 11.5, lineHeight: 1.6, ...muted },
            }, copyLine),
            helper.running !== true && helper.error
              ? h('div', { key: 'error', role: 'status', style: { fontSize: 11.5, lineHeight: 1.6, color: 'var(--dsw-alias-state-error-primary)' } },
                t('problem', { reason: String(helper.error) }))
              : null,
          ]),
          h('div', {
            key: 'control',
            style: { display: 'flex', alignItems: 'center', gap: 8, flex: '0 0 auto', paddingTop: 2 },
          }, [
            permission === false
              ? h('button', {
                key: 'grant',
                type: 'button',
                style: buttonStyle,
                onClick: () => { void postJson(TRIGGER_PATH, { type: 'permission' }); },
              }, t('grant'))
              : null,
            helper.running === false
              ? h('button', {
                key: 'retry',
                type: 'button',
                style: buttonStyle,
                onClick: async () => {
                  const result = await postJson(TRIGGER_PATH, { type: 'retry' });
                  if (!result.ok) report('retry-failed', result.body?.error ?? result.status);
                  const fresh = await readJson(STATE_PATH);
                  if (fresh !== null) setSnapshot(fresh);
                },
              }, t('retry'))
              : null,
            h('button', {
              key: 'manage',
              type: 'button',
              style: buttonStyle,
              onClick: () => { if (panelOpen) setPanelOpen(false); else openPanel(); },
            }, panelOpen ? t('collapse') : t('manage')),
            h('button', {
              key: 'test',
              type: 'button',
              style: { ...buttonStyle, opacity: enabled ? 1 : 0.5 },
              disabled: enabled !== true,
              onClick: () => { void test(); },
            }, t('test')),
            h(Switch, {
              key: 'switch',
              checked: enabled,
              disabled: busy,
              label: enabled ? t('enabled') : t('disabled'),
              onToggle: (next) => { void toggle(next); },
            }),
          ]),
        ]),
        panel,
      ]);
    }

    function apply(ctx) {
      report('build', `${BUILD}-row`);
      try {
        ctx.locale.register(NS, {
          en: { title: 'Selection toolbar' },
          zh: { title: '划词工具栏' },
        });
      } catch { /* the namespace may exist after a hot reload */ }

      ctx.effect(() => ctx.slots.inject('settings.general.item', () => ctx.slots.register({
        name: 'settings.general.item',
        id: 'selection-toolbar',
        order: 32,
      }, () => h(SelectionToolbarRow, { ctx }))), 'selection-toolbar: settings row');
    }

    return {
      inject: ['slots', 'locale'],
      apply,
    };
  },
});
