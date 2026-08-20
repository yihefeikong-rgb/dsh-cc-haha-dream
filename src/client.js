/**
 * dsh-dream browser half: one plugin settings card contributed into the
 * Plugins settings section (`settings.plugin.item`, keyed by the `dsh-dream`
 * settings namespace).
 *
 * The card binds the `dsh-dream` namespace through `ctx.settingsScope`, stages
 * the user's edits, and writes them only when they press Save (one field
 * write per staged edit). Clearing a field lets it re-inherit the patch
 * default; the "已覆盖/Overridden" badge marks fields the user layer carries.
 *
 * The bundle is self-contained: it depends only on platform modules the
 * browser module table serves (react, react/jsx-runtime) plus the client
 * services provided through cordis (`slots`, `locale`, `settingsScope`).
 */
window.__ModuleLoader__.load({
  id: "dsh-dream",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
    var React = require("react");
    var jsxRuntime = require("react/jsx-runtime");
    var jsx = jsxRuntime.jsx;
    var jsxs = jsxRuntime.jsxs;

    //#region DreamSettingsCard.css
    const css = "" +
      ".ddm_card{border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-3);border-radius:10px;min-width:0;overflow:hidden}" +
      ".ddm_card[data-open=true]{border-color:var(--dsw-alias-border-l1);box-shadow:var(--dsw-shadow-lv1)}" +
      ".ddm_header{box-sizing:border-box;width:100%;min-height:52px;color:inherit;font:inherit;text-align:left;cursor:pointer;background:0 0;border:0;justify-content:space-between;align-items:center;gap:12px;padding:12px 14px;display:flex}" +
      ".ddm_header:hover,.ddm_card[data-open=true]>.ddm_header{background:var(--dsw-alias-interactive-bg-hover)}" +
      ".ddm_header:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:-2px}" +
      ".ddm_headText{text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:1}" +
      ".ddm_name{display:block;text-overflow:ellipsis;white-space:nowrap;min-width:0;font-size:14px;font-weight:600;line-height:20px;overflow:hidden}" +
      ".ddm_desc{display:block;text-overflow:ellipsis;white-space:nowrap;min-width:0;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;overflow:hidden}" +
      ".ddm_chevron{color:var(--dsw-alias-label-tertiary);flex:none}" +
      ".ddm_card[data-open=true] .ddm_chevron{transform:rotate(180deg)}" +
      ".ddm_body{border-top:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-module-platform);padding:10px 14px 12px}" +
      ".ddm_note{color:var(--dsw-alias-label-tertiary);margin:2px 0 6px;font-size:12px;line-height:18px}" +
      ".ddm_readonly{color:var(--dsw-alias-label-tertiary);margin:0 0 6px;font-size:12px;line-height:18px}" +
      ".ddm_field{flex-direction:column;gap:6px;padding:12px 0;display:flex}" +
      ".ddm_field+.ddm_field{border-top:1px solid var(--dsw-alias-border-l2)}" +
      ".ddm_head{align-items:center;gap:8px;display:flex}" +
      ".ddm_label{min-width:0;color:var(--dsw-alias-label-primary);flex:1;font-size:13px;font-weight:500;line-height:1.5}" +
      ".ddm_badges{align-items:center;gap:8px;display:inline-flex}" +
      ".ddm_badge{white-space:nowrap;background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-secondary);border-radius:999px;padding:1px 8px;font-size:11px;font-weight:500;line-height:17px}" +
      ".ddm_reset{font:inherit;color:var(--dsw-alias-label-secondary);cursor:pointer;background:0 0;border:none;padding:0;font-size:12px;line-height:1.5}" +
      ".ddm_reset:hover:not(:disabled){color:var(--dsw-alias-label-primary)}" +
      ".ddm_reset:disabled{cursor:default;opacity:.5}" +
      ".ddm_input{border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-3);height:34px;font:inherit;color:var(--dsw-alias-label-primary);border-radius:8px;padding:0 12px;font-size:13px;line-height:1.5}" +
      ".ddm_input:focus-visible{border-color:var(--dsw-alias-brand-primary);outline:none}" +
      ".ddm_input:disabled{color:var(--dsw-alias-label-tertiary);cursor:default}" +
      ".ddm_inputInvalid{border-color:var(--dsw-alias-label-error)}" +
      ".ddm_invalid{color:var(--dsw-alias-label-error);margin:0;font-size:12px;line-height:1.5}" +
      ".ddm_hint{color:var(--dsw-alias-label-tertiary);margin:0;font-size:12px;line-height:1.5}" +
      ".ddm_switch{position:relative;width:36px;height:20px;flex:none;display:inline-block}" +
      ".ddm_switch input{position:absolute;inset:0;opacity:0;margin:0;cursor:pointer}" +
      ".ddm_switch input:disabled{cursor:default}" +
      ".ddm_switchTrack{position:absolute;inset:0;border-radius:999px;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);transition:background .15s var(--ds-ease-in-out)}" +
      ".ddm_switch input:checked+.ddm_switchTrack{background:var(--dsw-alias-state-business-primary);border-color:transparent}" +
      ".ddm_switchThumb{position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:999px;background:var(--dsw-alias-label-primary);transition:transform .15s var(--ds-ease-in-out)}" +
      ".ddm_switch input:checked+.ddm_switchTrack .ddm_switchThumb{transform:translateX(16px);background:#fff}" +
      ".ddm_select{border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-3);height:34px;font:inherit;color:var(--dsw-alias-label-primary);border-radius:8px;padding:0 8px;font-size:13px;line-height:1.5}" +
      ".ddm_select:focus-visible{border-color:var(--dsw-alias-brand-primary);outline:none}" +
      ".ddm_select:disabled{color:var(--dsw-alias-label-tertiary);cursor:default}" +
      ".ddm_footer{border-top:1px solid var(--dsw-alias-border-l2);align-items:center;gap:10px;margin-top:4px;padding-top:12px;display:flex}" +
      ".ddm_failed{color:var(--dsw-alias-state-error-primary);flex:1;margin:0;font-size:12px;line-height:18px}" +
      ".ddm_discard{font:inherit;color:var(--dsw-alias-label-secondary);cursor:pointer;background:0 0;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;padding:6px 12px;font-size:13px;line-height:1.5}" +
      ".ddm_discard:hover:not(:disabled){color:var(--dsw-alias-label-primary)}" +
      ".ddm_discard:disabled{cursor:default;opacity:.5}" +
      ".ddm_save{font:inherit;color:#fff;cursor:pointer;background:var(--dsw-alias-state-business-primary);border:none;border-radius:8px;padding:6px 16px;font-size:13px;font-weight:500;line-height:1.5}" +
      ".ddm_save:hover:not(:disabled){filter:brightness(1.08)}" +
      ".ddm_save:disabled{cursor:default;opacity:.5}" +
      "@media (prefers-reduced-motion:no-preference){.ddm_chevron{transition:transform .14s var(--ds-ease-in-out)}}";
    const tagId = "dsh-dream/DreamSettingsCard.css";
    if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=" + JSON.stringify(tagId) + "]") === null) {
      const tag = document.createElement("style");
      tag.dataset.plugin = "dsh-dream";
      tag.dataset.pluginCss = tagId;
      tag.textContent = css;
      document.head.appendChild(tag);
    }
    //#endregion

    /** Dictionary namespace owned by this card. */
    const NS = "dsh-dream";

    /** Simplified Chinese copy. */
    const zh = {
      "card.title": "自动做梦",
      "card.desc": "后台定期回顾近期会话与记忆，整合去重、更新过时、修剪索引。",
      "card.restart": "更改将在重启 DSH 后生效。",
      "card.readonly": "本部署的设置只读，无法保存。",
      "card.expand": "展开设置",
      "card.collapse": "收起设置",
      "unsaved": "未保存",
      "overridden": "已覆盖",
      "reset": "恢复默认",
      "opt.hybrid": "hybrid（混合：时间或内容量先到先触发）",
      "opt.gates": "gates（固定间隔）",
      "opt.volume": "volume（仅内容量）",
      "save": "保存",
      "saving": "保存中…",
      "discard": "放弃修改",
      "saveFailed": "本部署没有接受这些值，已保留供你修改。",
      "invalidNumber": "请填数字；留空表示使用默认值。",
      "f.enabled": "启用自动做梦",
      "h.enabled": "关闭后不会自动触发，仍可用 /dream 手动执行。",
      "f.triggerMode": "触发策略",
      "h.triggerMode": "hybrid=时间或内容量先到先触发；gates=仅按固定间隔；volume=仅按内容量。",
      "f.minHours": "最小间隔（小时）",
      "h.minHours": "距离上次做梦至少间隔的小时数。",
      "f.minSessions": "最少回顾会话数",
      "h.minSessions": "近期待整合会话低于此数时不触发。",
      "f.minVolumeChars": "内容量阈值（字符）",
      "h.minVolumeChars": "hybrid/volume 模式下，近期会话文本达到该估算字符数即触发。",
      "f.scanIntervalMinutes": "检查间隔（分钟）",
      "h.scanIntervalMinutes": "后台定时检查触发条件的频率。",
      "f.scopes": "作用域",
      "h.scopes": "auto=近期活跃项目+通用；current=当前项目+通用；all=全部项目。",
      "f.maxTokens": "输出上限（token）",
      "h.maxTokens": "0 表示不设上限。",
      "f.maxDigestChars": "摘要上限（字符）",
      "h.maxDigestChars": "子代理可写入的单条摘要最大字符数。",
      "f.maxMemoryChars": "记忆上限（字符）",
      "h.maxMemoryChars": "子代理可写入的单条记忆最大字符数。",
      "f.timeoutMs": "子代理超时（毫秒）",
      "h.timeoutMs": "做梦子代理单次运行的超时。",
      "f.agentTimeoutMs": "总超时（毫秒）",
      "h.agentTimeoutMs": "整个做梦流程的总超时。",
      "f.provider": "模型提供方",
      "h.provider": "留空继承当前会话模型提供方。",
      "f.model": "模型名",
      "h.model": "留空继承当前会话模型。",
      "f.reasoningEffort": "推理强度",
      "h.reasoningEffort": "留空/off 由会话模型自行决定。",
      "f.manualOnly": "仅手动触发",
      "h.manualOnly": "开启后只允许 /dream 手动执行，关闭自动触发。",
      "f.storageDir": "记忆存储目录",
      "h.storageDir": "留空使用默认 ~/.dsh/memory。"
    };
    /** English copy. */
    const en = {
      "card.title": "Auto dream",
      "card.desc": "Periodically reviews recent sessions and memories: dedupe, refresh, prune.",
      "card.restart": "Changes take effect after restarting DSH.",
      "card.readonly": "This deployment stores settings read-only.",
      "card.expand": "Show settings",
      "card.collapse": "Hide settings",
      "unsaved": "Unsaved",
      "overridden": "Overridden",
      "reset": "Reset to default",
      "opt.hybrid": "hybrid (time or volume first)",
      "opt.gates": "gates (fixed interval)",
      "opt.volume": "volume (content volume only)",
      "save": "Save",
      "saving": "Saving…",
      "discard": "Discard",
      "saveFailed": "The deployment did not accept these values; they were left for you to correct.",
      "invalidNumber": "Enter a number, or leave blank to use the default.",
      "f.enabled": "Enable auto dream",
      "h.enabled": "When off, no automatic runs; /dream still works.",
      "f.triggerMode": "Trigger strategy",
      "h.triggerMode": "hybrid=time or volume first; gates=fixed interval only; volume=content volume only.",
      "f.minHours": "Min interval (hours)",
      "h.minHours": "Minimum hours between runs.",
      "f.minSessions": "Min sessions to review",
      "h.minSessions": "Do not trigger while recent sessions are below this.",
      "f.minVolumeChars": "Volume threshold (chars)",
      "h.minVolumeChars": "In hybrid/volume mode, trigger once estimated session text reaches this.",
      "f.scanIntervalMinutes": "Check interval (minutes)",
      "h.scanIntervalMinutes": "How often the background timer checks trigger conditions.",
      "f.scopes": "Scopes",
      "h.scopes": "auto=recent active projects+general; current=current project+general; all=every project.",
      "f.maxTokens": "Max tokens",
      "h.maxTokens": "0 means no limit.",
      "f.maxDigestChars": "Digest cap (chars)",
      "h.maxDigestChars": "Max chars of one digest the subagent may write.",
      "f.maxMemoryChars": "Memory cap (chars)",
      "h.maxMemoryChars": "Max chars of one memory the subagent may write.",
      "f.timeoutMs": "Subagent timeout (ms)",
      "h.timeoutMs": "Timeout of a single dream subagent run.",
      "f.agentTimeoutMs": "Total timeout (ms)",
      "h.agentTimeoutMs": "Total timeout of the whole dream flow.",
      "f.provider": "Model provider",
      "h.provider": "Leave blank to inherit the current session provider.",
      "f.model": "Model name",
      "h.model": "Leave blank to inherit the current session model.",
      "f.reasoningEffort": "Reasoning effort",
      "h.reasoningEffort": "Leave blank/off to let the session model decide.",
      "f.manualOnly": "Manual only",
      "h.manualOnly": "When on, only /dream runs; auto triggers are off.",
      "f.storageDir": "Memory storage dir",
      "h.storageDir": "Leave blank for the default ~/.dsh/memory."
    };

    /** Card field declarations (order = render order). */
    const FIELDS = [
      { key: "enabled", kind: "toggle", labelKey: "f.enabled", hintKey: "h.enabled" },
      { key: "triggerMode", kind: "select", labelKey: "f.triggerMode", hintKey: "h.triggerMode", options: [["hybrid", "hybrid"], ["gates", "gates"], ["volume", "volume"]] },
      { key: "minHours", kind: "number", labelKey: "f.minHours", hintKey: "h.minHours" },
      { key: "minSessions", kind: "number", labelKey: "f.minSessions", hintKey: "h.minSessions" },
      { key: "minVolumeChars", kind: "number", labelKey: "f.minVolumeChars", hintKey: "h.minVolumeChars" },
      { key: "scanIntervalMinutes", kind: "number", labelKey: "f.scanIntervalMinutes", hintKey: "h.scanIntervalMinutes" },
      { key: "scopes", kind: "text", labelKey: "f.scopes", hintKey: "h.scopes" },
      { key: "maxTokens", kind: "number", labelKey: "f.maxTokens", hintKey: "h.maxTokens" },
      { key: "maxDigestChars", kind: "number", labelKey: "f.maxDigestChars", hintKey: "h.maxDigestChars" },
      { key: "maxMemoryChars", kind: "number", labelKey: "f.maxMemoryChars", hintKey: "h.maxMemoryChars" },
      { key: "timeoutMs", kind: "number", labelKey: "f.timeoutMs", hintKey: "h.timeoutMs" },
      { key: "agentTimeoutMs", kind: "number", labelKey: "f.agentTimeoutMs", hintKey: "h.agentTimeoutMs" },
      { key: "provider", kind: "text", labelKey: "f.provider", hintKey: "h.provider" },
      { key: "model", kind: "text", labelKey: "f.model", hintKey: "h.model" },
      { key: "reasoningEffort", kind: "text", labelKey: "f.reasoningEffort", hintKey: "h.reasoningEffort" },
      { key: "manualOnly", kind: "toggle", labelKey: "f.manualOnly", hintKey: "h.manualOnly" },
      { key: "storageDir", kind: "text", labelKey: "f.storageDir", hintKey: "h.storageDir" }
    ];
    const BY_KEY = Object.fromEntries(FIELDS.map((field) => [field.key, field]));

    /**
     * Resolve one staged draft into the write a save performs.
     * @param field - the card's field declaration.
     * @param draft - the staged draft ({ kind:'clear' } or { kind:'set', text|value }).
     * @returns `{ op:'unset' }` to re-inherit the default, `{ op:'set', value }` to
     * write, or `undefined` when the draft is not a value the field accepts.
     */
    function plannedWrite(field, draft) {
      if (draft === undefined || draft.kind === "clear") return { op: "unset" };
      if (field.kind === "number") {
        const trimmed = String(draft.text ?? "").trim();
        if (trimmed === "") return { op: "unset" };
        const parsed = Number(trimmed);
        return Number.isFinite(parsed) ? { op: "set", value: parsed } : undefined;
      }
      if (field.kind === "text") {
        const trimmed = String(draft.text ?? "").trim();
        return trimmed === "" ? { op: "unset" } : { op: "set", value: trimmed };
      }
      return { op: "set", value: draft.value };
    }

    /** The staged draft of one field, or undefined when the field is untouched. */
    function draftOf(drafts, key) {
      return drafts[key];
    }

    /** Effective display text of a text/number field. */
    function displayText(drafts, value, key) {
      const draft = draftOf(drafts, key);
      if (draft !== undefined && draft.kind === "set") return String(draft.text ?? "");
      const raw = value[key];
      return typeof raw === "number" || typeof raw === "string" ? String(raw) : "";
    }

    /** Effective checked state of a toggle field. */
    function displayBool(drafts, value, key) {
      const draft = draftOf(drafts, key);
      if (draft !== undefined && draft.kind === "set") return draft.value === true;
      return value[key] === true;
    }

    /** Effective selected value of a select field. */
    function displaySelect(drafts, value, key) {
      const draft = draftOf(drafts, key);
      if (draft !== undefined && draft.kind === "set") return String(draft.value);
      const raw = value[key];
      return typeof raw === "string" ? raw : "";
    }

    /** One plugin settings card for the dsh-dream namespace. */
    function DreamSettingsCard(props) {
      const { t, scope } = props;
      const snapshot = React.useSyncExternalStore(
        (listener) => scope.subscribe(listener),
        () => scope.getSnapshot(),
      );
      const [open, setOpen] = React.useState(false);
      const [drafts, setDrafts] = React.useState({});
      const [saving, setSaving] = React.useState(false);
      const [failed, setFailed] = React.useState(false);
      const rootId = React.useId();

      if (snapshot.status !== "ready") return null;
      const value = snapshot.value || {};
      const user = snapshot.user || {};
      const writable = snapshot.writable;

      const dirty = Object.keys(drafts).length > 0;
      const invalid = Object.keys(drafts).some((key) => {
        const field = BY_KEY[key];
        const draft = drafts[key];
        if (draft === undefined || field === undefined || draft.kind === "clear") return false;
        if (field.kind === "number") {
          const trimmed = String(draft.text ?? "").trim();
          return trimmed !== "" && !Number.isFinite(Number(trimmed));
        }
        return false;
      });

      const edit = (key, text) => {
        setFailed(false);
        setDrafts((previous) => ({ ...previous, [key]: { kind: "set", text } }));
      };
      const setBool = (key, checked) => {
        setFailed(false);
        setDrafts((previous) => ({ ...previous, [key]: { kind: "set", value: checked } }));
      };
      const setSelect = (key, selected) => {
        setFailed(false);
        setDrafts((previous) => ({ ...previous, [key]: { kind: "set", value: selected } }));
      };
      const resetField = (key) => {
        setFailed(false);
        setDrafts((previous) => ({ ...previous, [key]: { kind: "clear" } }));
      };
      const discard = () => {
        setDrafts({});
        setFailed(false);
      };

      const save = async () => {
        if (!dirty || invalid || saving) return;
        setSaving(true);
        setFailed(false);
        let landed = true;
        for (const [key, draft] of Object.entries(drafts)) {
          const field = BY_KEY[key];
          const write = plannedWrite(field, draft);
          if (write === undefined) {
            landed = false;
            continue;
          }
          try {
            if (write.op === "unset") await scope.unset(key);
            else await scope.set(key, write.value);
          } catch (_writeFailure) {
            landed = false;
          }
        }
        setSaving(false);
        if (landed) {
          setDrafts({});
          setFailed(false);
        } else {
          setFailed(true);
        }
      };

      const title = t("card.title");
      const headerChildren = [
        jsxs("span", { className: "ddm_headText", children: [
          jsx("span", { className: "ddm_name", children: title }),
          jsx("span", { className: "ddm_desc", children: t("card.desc") }),
        ] }),
        dirty ? jsx("span", { className: "ddm_badge", children: t("unsaved") }) : null,
        jsx("span", { className: "ddm_chevron", "aria-hidden": "true", children: open ? "▾" : "▸" }),
      ];

      const bodyChildren = [];
      bodyChildren.push(jsx("p", { className: "ddm_note", children: t("card.restart") }));
      if (!writable) bodyChildren.push(jsx("p", { className: "ddm_readonly", children: t("card.readonly") }));
      for (const field of FIELDS) {
        const fieldId = rootId + "-" + field.key;
        const overridden = Object.hasOwn(user, field.key);
        const label = jsx("label", { className: "ddm_label", htmlFor: fieldId, children: t(field.labelKey) });
        const headRight = [];
        if (overridden) headRight.push(jsx("span", { className: "ddm_badge", children: t("overridden") }));
        headRight.push(jsx("button", {
          type: "button",
          className: "ddm_reset",
          disabled: !writable || saving,
          onClick: () => resetField(field.key),
          children: t("reset"),
        }));
        const head = jsxs("div", { className: "ddm_head", children: [label, jsxs("span", { className: "ddm_badges", children: headRight })] });
        let control;
        if (field.kind === "toggle") {
          control = jsxs("label", { className: "ddm_switch", children: [
            jsx("input", {
              type: "checkbox",
              id: fieldId,
              checked: displayBool(drafts, value, field.key),
              disabled: !writable || saving,
              onChange: (event) => setBool(field.key, event.target.checked),
            }),
            jsx("span", { className: "ddm_switchTrack", "aria-hidden": "true", children: jsx("span", { className: "ddm_switchThumb" }) }),
          ] });
        } else if (field.kind === "select") {
          control = jsx("select", {
            id: fieldId,
            className: "ddm_select",
            value: displaySelect(drafts, value, field.key),
            disabled: !writable || saving,
            onChange: (event) => setSelect(field.key, event.target.value),
            children: field.options.map(([opt, labelKey]) => jsx("option", { value: opt, children: t(labelKey) }, opt)),
          });
        } else {
          const draft = draftOf(drafts, field.key);
          const trimmedDraft = draft !== undefined && draft.kind === "set" ? String(draft.text ?? "").trim() : "";
          const isInvalid = field.kind === "number" && trimmedDraft !== "" && !Number.isFinite(Number(trimmedDraft));
          control = jsxs(React.Fragment, { children: [
            jsx("input", {
              id: fieldId,
              className: isInvalid ? "ddm_input ddm_inputInvalid" : "ddm_input",
              type: "text",
              ...(field.kind === "number" ? { inputMode: "numeric" } : {}),
              ...(isInvalid ? { "aria-invalid": true } : {}),
              value: displayText(drafts, value, field.key),
              disabled: !writable || saving,
              onChange: (event) => edit(field.key, event.target.value),
            }),
            jsx("p", { className: isInvalid ? "ddm_invalid" : "ddm_hint", children: isInvalid ? t("invalidNumber") : t(field.hintKey) }),
          ] });
        }
        bodyChildren.push(jsxs("div", { className: "ddm_field", children: [head, control] }));
      }
      const footerChildren = [];
      if (failed) footerChildren.push(jsx("p", { className: "ddm_failed", role: "status", children: t("saveFailed") }));
      footerChildren.push(jsx("button", {
        type: "button",
        className: "ddm_discard",
        disabled: !dirty || saving,
        onClick: discard,
        children: t("discard"),
      }));
      footerChildren.push(jsx("button", {
        type: "button",
        className: "ddm_save",
        disabled: !dirty || invalid || saving,
        onClick: save,
        children: t(saving ? "saving" : "save"),
      }));
      bodyChildren.push(jsx("div", { className: "ddm_footer", children: footerChildren }));

      return jsx("li", {
        className: "ddm_card",
        "data-open": open ? "true" : "false",
        children: [
          jsx("button", {
            type: "button",
            className: "ddm_header",
            "aria-expanded": open,
            "aria-label": (open ? t("card.collapse") : t("card.expand")) + ": " + title,
            onClick: () => setOpen(!open),
            children: headerChildren,
          }),
          open ? jsx("div", { className: "ddm_body", children: bodyChildren }) : null,
        ],
      });
    }

    /** Services required by this browser plugin. */
    const inject = ["slots", "locale", "settingsScope"];

    /**
     * Mount the dsh-dream settings card into the Plugins settings section.
     * @param ctx - the browser plugin context.
     */
    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), "dsh-dream: card dictionaries");
      const t = ctx.locale.bind(NS);
      const scope = ctx.settingsScope.bind({ namespace: NS });
      ctx.slots.inject("settings.plugin.item", () => ctx.slots.register({
        name: "settings.plugin.item",
        key: NS,
        order: 40,
        locale: NS,
        inject: () => ({ t, scope }),
      }, DreamSettingsCard));
    }

    exports.apply = apply;
    exports.inject = inject;
    exports.plannedWrite = plannedWrite;
    return module.exports;
  }
});
