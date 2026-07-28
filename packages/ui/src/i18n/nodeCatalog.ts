export type Locale = "zh" | "en";

export type NodeTypeMeta = {
  title: string;
  short: string;
  /** What it does */
  desc: string;
  /** When / how to use (shown in inspector + palette) */
  when: string;
  /** true = attaches config to tool_loop, does not add a graph node */
  attach?: boolean;
};

type Dict = {
  localeName: string;
  palette: Record<string, string>;
  nodes: Record<string, NodeTypeMeta>;
  canvas: {
    loopBadge: string;
    guardBadge: string;
    allTools: string;
    nodeProps: string;
    edgeProps: string;
    typeId: string;
    role: string;
    harnessLayers: string;
    harnessCompact: string;
    harnessStream: string;
    harnessDeferred: string;
    harnessPrompt: string;
    harnessTools: string;
  };
};

const zh: Dict = {
  localeName: "中文",
  palette: {
    Supervisor: "守护 / Supervisor",
    Model: "模型 / Model",
    "Tool / Control": "工具与控制",
    "Memory / Ledger": "记忆与账本",
    Harness: "Harness 运行时",
  },
  nodes: {
    "supervisor.clarify": {
      title: "澄清 Clarify",
      short: "澄清",
      desc: "检查任务目标是否缺关键细节；缺则转人工确认，齐则进入规模判断。",
      when: "放在流程入口附近。缺 objective 等 slot 时走 ask_user，齐了再进规模。",
    },
    "supervisor.scale": {
      title: "规模 Scale",
      short: "规模",
      desc: "判断任务大小：大任务走计划节点，小任务直接进入 Coding 循环。",
      when: "接在澄清之后。阈值可调；大→计划/补全，小→编码循环。",
    },
    "supervisor.guard": {
      title: "守护 Guard",
      short: "守护",
      desc: "不是独立节点：点它会把守护配置挂到「编码循环」上（偏离/记忆/因果/goal_check）。",
      when: "先有编码循环再点。挂上后选中编码循环，在右侧改 supervisor 开关。主模板默认已挂。",
      attach: true,
    },
    "model.tool_loop": {
      title: "编码循环 Tool Loop",
      short: "编码循环",
      desc: "模型自主推理并调用工具的主循环；可配置系统提示词与工具白名单。",
      when: "真正干活的核心框。守护/Harness 都挂在它上面，不是旁边再拖一个节点。",
    },
    "model.completion": {
      title: "单次补全 Completion",
      short: "计划/补全",
      desc: "一次模型调用（无工具），常用于大任务前的计划或摘要。",
      when: "规模判「大」后写计划，或收尾摘要；不直接改文件。",
    },
    tool: {
      title: "显式工具 Tool",
      short: "工具",
      desc: "图上固定调用某一个工具（白盒步骤），不是模型动态选工具。",
      when: "要强制某一步必须跑固定工具时用；日常编码一般用编码循环即可。",
    },
    condition: {
      title: "条件分支 Condition",
      short: "条件",
      desc: "按表达式走 true/false 分支，用于显式流程控制。",
      when: "需要按状态/输出分叉时用；连两条边分别标 true/false。",
    },
    human_approval: {
      title: "人工确认 Approval",
      short: "人工确认",
      desc: "暂停等待用户审批或补充信息，通过后继续后续节点。",
      when: "高风险步骤或澄清缺信息时接入；运行中会出现审批面板。",
    },
    subagent: {
      title: "子 Agent Subagent",
      short: "子 Agent",
      desc: "调用已发布的子 Agent 包，等待其子 Run 结果。",
      when: "要把一段流程委派给已发布包时用；需先在 Agent 包里有发布版本。",
    },
    memory: {
      title: "记忆 Memory",
      short: "记忆",
      desc: "写入或读取记忆提案（情节等），供后续节点或召回使用。",
      when: "显式记一笔/读一笔记忆时用；日常也可靠编码循环上的 memory_refresh。",
    },
    ledger: {
      title: "账本 Ledger",
      short: "账本",
      desc: "接收完成提案，对照 DoD 更新任务状态与验收记录。",
      when: "通常放在流程末尾：编码循环提出完成 → 账本节点验收。",
    },
    "harness.preset": {
      title: "Harness 预设",
      short: "Harness",
      desc: "不是独立节点：点它会把运行时默认（提示分层/压缩/工具调度）挂到编码循环。",
      when: "先有编码循环再点。挂上后在右侧改 harness。主模板默认已挂。",
      attach: true,
    },
  },
  canvas: {
    loopBadge: "循环",
    guardBadge: "已挂守护",
    allTools: "全部工具",
    nodeProps: "节点属性",
    edgeProps: "边 / I/O",
    typeId: "类型 ID",
    role: "职责说明",
    harnessLayers: "分层",
    harnessCompact: "压缩",
    harnessStream: "流式工具",
    harnessDeferred: "延迟工具",
    harnessPrompt: "提示词分层",
    harnessTools: "工具调度",
  },
};

const en: Dict = {
  localeName: "English",
  palette: {
    Supervisor: "Supervisor",
    Model: "Model",
    "Tool / Control": "Tool / Control",
    "Memory / Ledger": "Memory / Ledger",
    Harness: "Harness",
  },
  nodes: {
    "supervisor.clarify": {
      title: "Clarify",
      short: "Clarify",
      desc: "Check whether the goal is missing required details; ask the user or proceed to scaling.",
      when: "Near the start. Missing slots → ask_user; complete → scale.",
    },
    "supervisor.scale": {
      title: "Scale",
      short: "Scale",
      desc: "Decide if the task is large: large → Plan, small → Coding loop directly.",
      when: "After clarify. Tune threshold; large→completion/plan, small→tool_loop.",
    },
    "supervisor.guard": {
      title: "Guard",
      short: "Guard",
      desc: "Not a graph node: attaches supervisor config onto a tool_loop (deviation/memory/causal/goal_check).",
      when: "Need a tool_loop first. Then edit supervisor on that loop in the inspector. Default template already attaches.",
      attach: true,
    },
    "model.tool_loop": {
      title: "Coding Tool Loop",
      short: "Tool Loop",
      desc: "Model-driven reason→tool→observe loop; configure system prompt and tool allowlist.",
      when: "Main work box. Guard/Harness attach here—they are not separate path nodes.",
    },
    "model.completion": {
      title: "Completion",
      short: "Completion",
      desc: "Single model call without tools; often used for planning or summarization.",
      when: "After large-scale branch for a plan, or for a summary—does not edit files.",
    },
    tool: {
      title: "Tool",
      short: "Tool",
      desc: "Explicit one-shot tool call on the graph (white-box step), not dynamic tool choice.",
      when: "Force a fixed tool step; daily coding usually uses tool_loop instead.",
    },
    condition: {
      title: "Condition",
      short: "Condition",
      desc: "Branch on an expression (true/false) for explicit control flow.",
      when: "When you need an explicit fork; wire true/false edges.",
    },
    human_approval: {
      title: "Human Approval",
      short: "Approval",
      desc: "Suspend for user approval or clarification, then continue.",
      when: "Risky steps or missing info; shows the approval panel at runtime.",
    },
    subagent: {
      title: "Subagent",
      short: "Subagent",
      desc: "Invoke a published agent package and await its child run result.",
      when: "Delegate to a published package; publish one under Agent Registry first.",
    },
    memory: {
      title: "Memory",
      short: "Memory",
      desc: "Write or read memory proposals (episodes, etc.) for later recall.",
      when: "Explicit memory R/W; or rely on tool_loop memory_refresh.",
    },
    ledger: {
      title: "Ledger",
      short: "Ledger",
      desc: "Accept a completion proposal and update task status against the DoD.",
      when: "Usually at the end: tool_loop proposes completion → ledger verifies.",
    },
    "harness.preset": {
      title: "Harness Preset",
      short: "Harness",
      desc: "Not a graph node: attaches runtime defaults (prompt layers/compact/tools) onto a tool_loop.",
      when: "Need a tool_loop first. Edit harness on that loop. Default template already attaches.",
      attach: true,
    },
  },
  canvas: {
    loopBadge: "Loop",
    guardBadge: "Guarded",
    allTools: "All tools",
    nodeProps: "Node properties",
    edgeProps: "Edge / I/O",
    typeId: "Type ID",
    role: "Role",
    harnessLayers: "Layers",
    harnessCompact: "Compact",
    harnessStream: "Stream tools",
    harnessDeferred: "Deferred",
    harnessPrompt: "Prompt layers",
    harnessTools: "Tool scheduling",
  },
};

const DICTS: Record<Locale, Dict> = { zh, en };

export function getDict(locale: Locale): Dict {
  return DICTS[locale] ?? zh;
}

export function nodeMeta(locale: Locale, typeId: string): NodeTypeMeta {
  const d = getDict(locale).nodes[typeId];
  if (d) return d;
  return { title: typeId, short: typeId, desc: "", when: "" };
}

/** Short hints for inspector fields (zh/en). */
export function fieldHint(locale: Locale, key: string): string {
  const zh: Record<string, string> = {
    node_id: "图内唯一 ID，一般不用改。",
    label: "画布上显示的短名。",
    system_prompt: "该模型节点的系统提示；编码循环留空则用运行时默认宪法。",
    "deviation.enabled": "连续失败等偏离时介入（steer/ask/block）。",
    memory_refresh: "每轮 before_turn 注入记忆上下文。",
    causal_recall: "注入已确认的因果教训。",
    "goal_check.enabled": "每 N 轮对照目标做偏航检查（默认关）。",
    "goal_check.every_n": "偏航检查间隔（turn 数）。",
    "goal_check.on_drift": "疑似偏离时：ask 确认 / steer 拉回 / warn 提示。",
    "milestone.enabled": "有证据合同时，长期无进展也视为偏离信号。",
    "milestone.stall_after_turns": "无证据进展多少 turn 后触发里程碑停滞。",
    on_hit: "偏离命中后的动作。",
    slots: "澄清要检查的字段列表（如 objective）。",
    ask_hint: "转人工时给用户的提示文案。",
    recovery: "节点失败时的恢复策略（如 human_confirm）。",
    large_threshold: "规模分数 ≥ 此值视为大任务。",
    on_large: "判大时走哪条路径策略。",
    allow_tools: "编码循环允许调用的工具白名单。",
  };
  const en: Record<string, string> = {
    node_id: "Unique id in the graph; usually leave as-is.",
    label: "Short name shown on the canvas.",
    system_prompt:
      "System prompt for this model node; empty tool_loop uses runtime default.",
    "deviation.enabled": "Intervene on repeated failure / deviation.",
    memory_refresh: "Inject memory context each before_turn.",
    causal_recall: "Inject confirmed causal lessons.",
    "goal_check.enabled": "Every N turns, check drift vs objective (off by default).",
    "goal_check.every_n": "Turns between goal checks.",
    "goal_check.on_drift": "On suspected drift: ask / steer / warn.",
    "milestone.enabled": "With evidence contract, stall without progress counts as drift.",
    "milestone.stall_after_turns": "Turns without evidence progress before stall.",
    on_hit: "Action when deviation hits.",
    slots: "Fields clarify must check (e.g. objective).",
    ask_hint: "Hint shown when asking the user.",
    recovery: "Failure recovery policy (e.g. human_confirm).",
    large_threshold: "Scale score ≥ this → large task.",
    on_large: "Path strategy when large.",
    allow_tools: "Tool allowlist for the coding loop.",
  };
  const m = locale === "en" ? en : zh;
  return m[key] ?? "";
}

/** Prefer i18n type name when label is a known template default. */
export function displayNodeTitle(
  locale: Locale,
  typeId: string,
  label?: string | null,
): string {
  const meta = nodeMeta(locale, typeId);
  const raw = label?.trim();
  if (!raw) return meta.short;
  if (raw === "Ask User" || raw === "询问用户") {
    return locale === "zh" ? "询问用户" : "Ask User";
  }
  if (
    raw === "Clarify" ||
    raw === "澄清目标" ||
    raw === "Scale" ||
    raw === "判断规模" ||
    raw === "Plan" ||
    raw === "制定计划" ||
    raw === "Coding Agent" ||
    raw === "编码 Agent" ||
    raw === "Ledger" ||
    raw === "任务账本"
  ) {
    return meta.short;
  }
  return raw;
}

export function loadLocale(): Locale {
  const v = localStorage.getItem("xinhuo.locale");
  if (v === "en" || v === "zh") return v;
  return typeof navigator !== "undefined" &&
    navigator.language.toLowerCase().startsWith("zh")
    ? "zh"
    : "en";
}

export function saveLocale(locale: Locale): void {
  localStorage.setItem("xinhuo.locale", locale);
}
