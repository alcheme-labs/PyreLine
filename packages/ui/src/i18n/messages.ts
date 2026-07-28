import type { Locale } from "./nodeCatalog";

const zh = {
  common: {
    loading: "加载中…",
    refresh: "刷新",
    none: "无",
    save: "保存",
    saving: "保存中…",
    close: "关闭",
    delete: "删除",
    add: "添加",
    unknown: "未知",
  },
  app: {
    brandMark: "薪火",
    productName: "PYRELINE",
    configureEndpoints: "配置 API Key / 端点",
    language: "语言",
    agentPackages: "Agent 包",
    run: "运行",
    canvas: "画布",
    ledger: "账本",
    heroTitle: "在 {project} 里做什么？",
    heroHint: "在左侧工作区旁点 + 新建任务，或打开已有会话",
    loadingCanvas: "正在载入画布…",
  },
  composer: {
    request: "请求批准",
    requestDesc: "项目外读写会问；危险命令会问；看起来像联网的 shell/git 也会问",
    assist: "自动批准常规操作",
    assistDesc: "项目内常规操作自动放行；危险命令 / 读项目外 / secrets 会问你；写项目外直接拒绝",
    full: "完全访问权限",
    fullDesc: "跳过上述询问（危险操作也可能自动执行；仍受工具白名单等约束）",
    send: "发送",
    steer: "补充指令",
    followup: "继续任务",
    startPlaceholder: "随心输入…",
    steerPlaceholder: "注入当前运行",
    followupPlaceholder: "基于本次结果继续",
    modelRequired: "先配置一个可用模型，再开始运行。",
    configureModel: "配置模型",
    core: "核心",
    coreHint: "下次发消息使用的核心流程（不会单独开跑）",
    mainLoop: "主 Loop",
    childAgent: "子 Agent",
    childHint: "关=不可调用；与核心相同 / 指定已保存包 = 开子 Agent 时只用该包",
    childOff: "子 Agent 关",
    childSame: "子 Agent 同核心",
    childPrefix: "子",
    endpoint: "端点",
    noUsableEndpoint: "无可用模型端点",
    customModelId: "自定义模型 ID",
    model: "模型",
    custom: "自定义…",
    approvalPolicy: "审批策略",
  },
  project: {
    currentWorkspace: "当前工作区",
    loadingWorkspace: "正在载入工作区…",
    newTask: "新建任务",
    auxLedgerDepth: "辅账 · depth {depth}",
    showMore: "展开显示 {count} 项",
    taskPlaceholder: "任务标题，Enter 创建",
    noTasks: "暂无任务，点 + 开始",
  },
  run: {
    selectProject: "从左侧选择项目，再创建或打开一个任务会话",
    task: "任务",
    notStarted: "未开始",
    firstMessage: "输入第一条消息开始对话（不会自动发送任务标题）",
    runId: "运行 {id}…",
    conversation: "对话",
    nodes: "节点",
    live: "实时",
    reconnecting: "正在重连",
    failed: "本次运行失败",
    failedFallback: "未返回具体错误，请查看节点记录。",
    partialFailed: "修改已经执行，但运行收尾失败",
    partialFailedHint: "请先检查修改结果，再继续任务，避免重复执行。",
    retry: "重新运行",
    modelSwitched: "已切换模型 {model}",
    steerInjected: "已注入 steer，将在下一轮生效",
    followupStarted: "已开启后续 Run {id}…",
    followupQueued: "follow-up 已排队（等待当前 Run 终态）",
  },
  nodeTimeline: {
    empty: "暂无节点事件",
    title: "节点时间线",
  },
  events: {
    possibleDrift: "执行方向可能偏离任务目标",
    attention: "执行过程中发现需要注意的情况",
    blocked: "运行已暂停",
    runFailed: "运行失败",
    nodeFailed: "步骤执行失败",
    reason: "原因：{reason}",
  },
  files: {
    workspacePath: "工作区 / {path}",
    open: "打开 {path}",
    reveal: "显示 {path} 的位置",
    revealAction: "显示位置",
    actionFailed: "文件操作失败：{reason}",
  },
  agents: {
    published: "已发布包",
    help: "在聊天框下选「核心」或「子 Agent」；发消息才会开跑，不会点包就跑。",
    empty: "暂无已发布包（画布「另存为 Agent」后会出现在这里）",
    coreSet: "已设为当前任务核心：{package}",
    setCore: "设为任务核心",
  },
  approvals: {
    center: "审批中心",
    noPending: "无跨 Run pending",
    driftPrefix: "偏航 · ",
    driftAccept: "确认偏离并拉回",
    driftAcceptGoal: "确认偏离并拉回目标",
    driftDeny: "误报，继续",
    driftDenyDirection: "误报，继续当前方向",
    approve: "批准",
    approveExecution: "批准执行",
    deny: "拒绝",
    driftTitle: "目标偏航确认",
    requestTitle: "审批请求",
    task: "任务：{task}",
    tool: "工具",
    objective: "目标：",
    nextMilestone: "下一证据点：",
    missing: "缺失：{slots}",
    collapseParams: "收起参数",
    expandParams: "展开完整参数",
  },
  endpoints: {
    siliconFlow: "硅基流动",
    exists: "已存在端点 {endpoint}",
    enterId: "先填 endpoint_id",
    probing: "试连中…",
    idRequired: "endpoint_id 不能为空",
    keyEnvRequired: "{endpoint}: api_key_env 不能为空",
    defaultModelRequired: "{endpoint}: 默认模型不能为空",
    baseUrlRequired: "{endpoint}: openai_compat 需要 base_url",
    saved: "已保存（热加载，无需重启）",
    title: "模型端点",
    help: "在此粘贴 API Key 并保存即可，无需改配置文件。国内网关选 openai_compat；从目录添加时 endpoint_id 建议对齐 models.dev。",
    custom: "+ 自定义",
    catalogPlaceholder: "搜 models.dev（openrouter / siliconflow-cn …）",
    search: "搜索",
    refreshCatalog: "刷新目录",
    empty: "还没有端点，用预设或从目录添加",
    newEndpoint: "新端点",
    keyConfigured: "密钥已配置",
    localNoKey: "本地免密钥",
    keyMissing: "缺密钥",
    probe: "试连",
    displayName: "显示名",
    type: "类型",
    envName: "环境变量名",
    keySavedPlaceholder: "已保存，留空不改",
    localKeyPlaceholder: "本地可留空",
    pasteKeyPlaceholder: "粘贴密钥",
    defaultModel: "默认模型",
    presetModels: "预设模型（逗号分隔）",
    headers: "Headers（每行 Name: value）",
  },
  inspector: {
    memory: "记忆",
    context: "上下文",
    changes: "变更",
    advanced: "高级",
    selectedContext: "选中上下文",
    noTask: "未选任务",
    task: "任务",
    notStarted: "未开始",
    node: "节点",
    all: "（全部）",
    recentEvents: "近期事件",
    noEvents: "暂无事件 — 在中栏点选节点可聚焦",
    approval: "审批",
    advancedDebug: "高级 / 调试",
    causalRecall: "因果召回",
  },
  ledger: {
    self: "本账",
    lane: "辅账",
    milestone: "阶段",
    selectTask: "选中左侧任务查看账本（本账 + 辅账）",
    title: "任务账本",
    summary: "{events} 事件 · {lanes} 辅账",
    backToParent: "回到父账",
    runHere: "在此运行",
    ruleHint: "完成提议须经 Ledger 规则结案；辅账 done 不会自动结父账。",
    auxTitle: "辅账标题…",
    addAux: "添加辅账",
    empty: "暂无账本事件（创建任务、分账或推进状态后出现）",
    selectEvent: "选中账本事件查看详情",
    eventTitle: "账本事件",
    eventHint: "结案须经 Ledger 规则；提议 ≠ 已 done。",
    time: "时间",
    type: "类型",
    task: "任务",
    laneLabel: "泳道",
    titleLabel: "标题",
    summaryLabel: "摘要",
    openRun: "打开 Run",
  },
  memory: {
    selectTask: "选择任务以配置 Memory",
    policy: "Memory 策略",
    policyHelp: "控制历史记忆何时进入模型上下文；不会修改项目文件或对话记录。",
    unsaved: "有未保存的策略更改",
    enable: "启用记忆注入",
    enableHelp: "关闭后，本任务的新运行不会自动带入历史记忆。",
    intensity: "参与程度",
    intensityHelp: "轻量只注入摘要；完整会带入更多证据，信息更全但占用更多上下文。",
    off: "关闭",
    light: "轻量",
    full: "完整",
    timing: "调用时机",
    timingHelp: "决定运行开始、每轮对话或仅守护检查时读取记忆。",
    runStart: "仅 Run 开始",
    eachTurn: "每轮（及刷新触发）",
    supervisorOnly: "仅守护 / Supervisor",
    topK: "最多召回条数",
    topKHelp: "每次最多选入多少条相关记忆；数量越大，占用的上下文越多。",
    relevance: "相关度阈值",
    relevanceHelp: "只召回高于此相关度的记忆；提高可减少无关内容。",
    saved: "已保存，下一轮注入生效",
    savePolicy: "保存策略",
    lifecycle: "生命周期评估",
    lifecycleHelp: "定期评估记忆是否仍有帮助，并归档长期无用或有害的条目；不会删除项目文件。",
    dismiss: "忽略",
    enableEval: "启用后台伤害评估 / 梳理",
    enableEvalHelp: "后台检查矛盾、过时或有害记忆，结果仍保留审计记录。",
    periodHours: "周期（小时）",
    periodHelp: "两次后台评估之间的最短间隔。",
    dailyQuota: "每日配额",
    dailyQuotaHelp: "每天最多评估的记忆条数，用于限制模型调用量。",
    lifecycleSaved: "生命周期设置已保存",
    saveLifecycle: "保存生命周期",
    evalResult: "评估 tick: +{processed} 升{promoted} 归档{archived}",
    evaluateNow: "立即评估一片",
    prune: "LLM 修剪",
    pruneHelp: "让模型提出合并重复、过时记忆的建议，并归档原条目；不会改任务文件或聊天内容。",
    trigger: "触发",
    triggerHelp: "手动模式先生成候选供你确认；自动模式只应用达到高置信度的建议。",
    manual: "手动",
    auto: "自动",
    pruneSaved: "修剪设置已保存",
    savePrune: "保存修剪设置",
    pruneResult: "修剪: 提案{proposed} 应用{applied} 排队{queued}",
    pruneNow: "立即修剪",
    apply: "应用",
    reject: "拒绝",
    noContested: "无冲突语义",
    noCandidates: "无巩固候选",
    accept: "接受",
    contested: "冲突记忆",
    consolidation: "记忆巩固",
    confidence: "置信度",
  },
  recall: {
    selectTask: "选择任务查看因果记忆",
    title: "因果记忆",
    enabled: "召回启用",
    recalled: "召回（Lesson 匹配）",
    collapseChain: "收起证据链",
    chain: "证据链",
    loadingOrNone: "加载中/无",
    noShortChain: "无短链",
    candidates: "候选（待确认）",
    confirm: "确认",
    promoteProject: "升为项目级",
  },
  canvasView: {
    draftStarted: "draft 试运行已启动",
    reset: "已恢复系统模板",
    templateLoaded: "已载入模板（未保存）",
    mainSaved: "已保存为主 Loop（对新任务生效）",
    packagePrompt: "独立 Agent 的 package_id：",
    published: "已发布 Agent：{package}",
    loading: "载入主 Loop 中…",
    title: "主 Loop 编辑器",
    tryDraft: "▶ 试运行 (draft)",
    configureModel: "先配置模型",
    saveMain: "保存为主 Loop",
    saveAgent: "另存为 Agent",
    resetTemplate: "恢复模板",
    loadTemplate: "载入模板",
    unlocked: "已结束试运行锁定，可继续编辑",
    unlock: "解除锁定",
    chinese: "中文",
    english: "English",
    issues: "{count} 处校验问题",
    valid: "校验通过",
    locked: "试运行进行中 — 画布已锁定（可查看节点/叠加态，不可改结构）。结束后自动解锁，或点「解除锁定」。",
  },
  canvasEditor: {
    addLoopFirst: "请先在画布添加「编码循环」，再点守护/Harness（它们挂到循环上，不会新增节点）。",
    attached: "已将 {kind} 挂到「{target}」。请在右侧属性里改开关（主模板通常已挂好）。",
    attachToLoop: "挂到循环",
    locked: "试运行中不可编辑",
  },
  edge: {
    noBindings: "无绑定 — 目标 required 端口可能校验失败",
    deleteBinding: "删除绑定",
    addBinding: "+ 添加绑定",
    deleteEdge: "删除边",
  },
  nodeInspector: {
    usage: "用法",
    guardLegend: "supervisor（守护）",
    guardHint: "挂在编码循环上的运行时护栏，不是画布上的独立节点。",
    deleteNode: "删除节点",
  },
  diff: {
    empty: "暂无 diff",
  },
} as const;

type WidenStrings<T> = {
  [K in keyof T]: T[K] extends string ? string : WidenStrings<T[K]>;
};

export type UiMessages = WidenStrings<typeof zh>;

const en: UiMessages = {
  common: { loading: "Loading…", refresh: "Refresh", none: "None", save: "Save", saving: "Saving…", close: "Close", delete: "Delete", add: "Add", unknown: "Unknown" },
  app: { brandMark: "PYRELINE", productName: "PYRELINE", configureEndpoints: "Configure API keys / endpoints", language: "Language", agentPackages: "Agent packages", run: "Run", canvas: "Canvas", ledger: "Ledger", heroTitle: "What would you like to do in {project}?", heroHint: "Click + beside the workspace to create a task, or open an existing session", loadingCanvas: "Loading canvas…" },
  composer: { request: "Request approval", requestDesc: "Ask before external reads/writes, dangerous commands, and shell/git operations that appear to use the network", assist: "Auto-approve routine operations", assistDesc: "Allow routine in-project operations; ask for dangerous commands, external reads, or secrets; deny external writes", full: "Full access", fullDesc: "Skip these prompts, including for potentially dangerous operations; tool allowlists still apply", send: "Send", steer: "Steer", followup: "Continue", startPlaceholder: "Type anything…", steerPlaceholder: "Guide the current run", followupPlaceholder: "Continue from this result", modelRequired: "Configure an available model before starting a run.", configureModel: "Configure model", core: "Core", coreHint: "Core flow used by the next message; selecting it does not start a run", mainLoop: "Main Loop", childAgent: "Child Agent", childHint: "Off disables calls; same as core or a selected package restricts child runs to that package", childOff: "Child Agent off", childSame: "Child Agent same as core", childPrefix: "Child", endpoint: "Endpoint", noUsableEndpoint: "No available model endpoint", customModelId: "Custom model ID", model: "Model", custom: "Custom…", approvalPolicy: "Approval policy" },
  project: { currentWorkspace: "Current workspace", loadingWorkspace: "Loading workspace…", newTask: "New task", auxLedgerDepth: "Auxiliary ledger · depth {depth}", showMore: "Show {count} more", taskPlaceholder: "Task title, press Enter to create", noTasks: "No tasks yet. Click + to start" },
  run: { selectProject: "Select a project on the left, then create or open a task session", task: "Task", notStarted: "Not started", firstMessage: "Send the first message to start; the task title is not sent automatically", runId: "Run {id}…", conversation: "Conversation", nodes: "Nodes", live: "Live", reconnecting: "Reconnecting", failed: "This run failed", failedFallback: "No detailed error was returned. Check the node history.", partialFailed: "Changes were applied, but finalization failed", partialFailedHint: "Check the result before continuing to avoid applying the same change twice.", retry: "Run again", modelSwitched: "Switched model to {model}", steerInjected: "Steer queued for the next turn", followupStarted: "Started follow-up run {id}…", followupQueued: "Follow-up queued until the current run reaches a terminal state" },
  nodeTimeline: { empty: "No node events yet", title: "Node timeline" },
  events: { possibleDrift: "The execution may be drifting from the task goal", attention: "Something during execution needs attention", blocked: "Run paused", runFailed: "Run failed", nodeFailed: "Step failed", reason: "Reason: {reason}" },
  files: { workspacePath: "Workspace / {path}", open: "Open {path}", reveal: "Show {path} in folder", revealAction: "Show location", actionFailed: "File action failed: {reason}" },
  agents: { published: "Published packages", help: "Choose a Core or Child Agent below the composer. A run starts only when you send a message.", empty: "No published packages yet. Use Save as Agent on the canvas to publish one.", coreSet: "Set current task core to {package}", setCore: "Set as task core" },
  approvals: { center: "Approval center", noPending: "No pending approvals across runs", driftPrefix: "Drift · ", driftAccept: "Confirm drift and steer back", driftAcceptGoal: "Confirm drift and return to the goal", driftDeny: "False alarm, continue", driftDenyDirection: "False alarm, continue in the current direction", approve: "Approve", approveExecution: "Approve execution", deny: "Deny", driftTitle: "Goal drift confirmation", requestTitle: "Approval request", task: "Task: {task}", tool: "Tool", objective: "Objective: ", nextMilestone: "Next evidence point: ", missing: "Missing: {slots}", collapseParams: "Hide parameters", expandParams: "Show full parameters" },
  endpoints: { siliconFlow: "SiliconFlow", exists: "Endpoint {endpoint} already exists", enterId: "Enter endpoint_id first", probing: "Testing connection…", idRequired: "endpoint_id is required", keyEnvRequired: "{endpoint}: api_key_env is required", defaultModelRequired: "{endpoint}: default model is required", baseUrlRequired: "{endpoint}: openai_compat requires base_url", saved: "Saved and hot-reloaded; no restart needed", title: "Model endpoints", help: "Paste an API key here and save; no config-file editing is needed. Use openai_compat for compatible gateways, and align catalog endpoint_id values with models.dev.", custom: "+ Custom", catalogPlaceholder: "Search models.dev (openrouter / siliconflow-cn …)", search: "Search", refreshCatalog: "Refresh catalog", empty: "No endpoints yet. Add a preset or choose one from the catalog.", newEndpoint: "New endpoint", keyConfigured: "Key configured", localNoKey: "Local, no key", keyMissing: "Missing key", probe: "Test", displayName: "Display name", type: "Type", envName: "Environment variable", keySavedPlaceholder: "Saved; leave blank to keep", localKeyPlaceholder: "Optional for local endpoint", pasteKeyPlaceholder: "Paste key", defaultModel: "Default model", presetModels: "Preset models (comma-separated)", headers: "Headers (one Name: value per line)" },
  inspector: { memory: "Memory", context: "Context", changes: "Changes", advanced: "Advanced", selectedContext: "Selected context", noTask: "No task selected", task: "Task", notStarted: "Not started", node: "Node", all: "(all)", recentEvents: "Recent events", noEvents: "No events yet — select a node in the center pane to focus", approval: "Approval", advancedDebug: "Advanced / Debug", causalRecall: "Causal recall" },
  ledger: { self: "Primary", lane: "Auxiliary", milestone: "Milestone", selectTask: "Select a task on the left to view its primary and auxiliary ledgers", title: "Task ledger", summary: "{events} events · {lanes} auxiliary", backToParent: "Back to parent ledger", runHere: "Run here", ruleHint: "Completion proposals must pass Ledger rules; completing an auxiliary ledger does not complete its parent.", auxTitle: "Auxiliary ledger title…", addAux: "Add auxiliary ledger", empty: "No ledger events yet; create a task, split a ledger, or advance its state.", selectEvent: "Select a ledger event to inspect it", eventTitle: "Ledger event", eventHint: "Closure requires Ledger rules; a proposal is not the same as done.", time: "Time", type: "Type", task: "Task", laneLabel: "Lane", titleLabel: "Title", summaryLabel: "Summary", openRun: "Open Run" },
  memory: { selectTask: "Select a task to configure Memory", policy: "Memory policy", policyHelp: "Controls when historical memory enters model context; it does not modify project files or chat history.", unsaved: "You have unsaved policy changes", enable: "Enable memory injection", enableHelp: "When off, new runs for this task will not automatically include historical memory.", intensity: "Intensity", intensityHelp: "Light injects summaries; Full includes more evidence but uses more context.", off: "Off", light: "Light", full: "Full", timing: "When to invoke", timingHelp: "Choose whether memory is read at run start, every turn, or only during supervisor checks.", runStart: "Run start only", eachTurn: "Each turn and refresh trigger", supervisorOnly: "Supervisor only", topK: "Maximum recalled items", topKHelp: "Limits how many relevant memories are included each time; higher values use more context.", relevance: "relevance threshold", relevanceHelp: "Only memories above this score are recalled; raise it to reduce unrelated context.", saved: "Saved; takes effect on the next injection", savePolicy: "Save policy", lifecycle: "Lifecycle evaluation", lifecycleHelp: "Periodically evaluates usefulness and archives stale or harmful items; it does not delete project files.", dismiss: "Dismiss", enableEval: "Enable background harm evaluation / cleanup", enableEvalHelp: "Checks for contradictory, outdated, or harmful memory while preserving an audit trail.", periodHours: "Period (hours)", periodHelp: "Minimum interval between background evaluations.", dailyQuota: "Daily quota", dailyQuotaHelp: "Maximum memories evaluated each day, limiting model usage.", lifecycleSaved: "Lifecycle settings saved", saveLifecycle: "Save lifecycle", evalResult: "Evaluation tick: +{processed}, promoted {promoted}, archived {archived}", evaluateNow: "Evaluate now", prune: "LLM pruning", pruneHelp: "Lets the model propose merging duplicate or outdated memories and archive originals; it never edits task files or chat.", trigger: "Trigger", triggerHelp: "Manual creates candidates for review; Automatic applies only high-confidence proposals.", manual: "Manual", auto: "Automatic", pruneSaved: "Pruning settings saved", savePrune: "Save pruning settings", pruneResult: "Pruning: proposed {proposed}, applied {applied}, queued {queued}", pruneNow: "Prune now", apply: "Apply", reject: "Reject", noContested: "No contested semantics", noCandidates: "No consolidation candidates", accept: "Accept", contested: "Contested memory", consolidation: "Memory consolidation", confidence: "Confidence" },
  recall: { selectTask: "Select a task to inspect causal memory", title: "Causal memory", enabled: "Recall enabled", recalled: "Recalled lessons", collapseChain: "Hide evidence chain", chain: "Evidence chain", loadingOrNone: "Loading / none", noShortChain: "No short chain", candidates: "Candidates awaiting confirmation", confirm: "Confirm", promoteProject: "Promote to project" },
  canvasView: { draftStarted: "Draft run started", reset: "Restored the system template", templateLoaded: "Template loaded without saving", mainSaved: "Saved as the Main Loop for new tasks", packagePrompt: "Package ID for the standalone Agent:", published: "Published Agent: {package}", loading: "Loading Main Loop…", title: "Main Loop editor", tryDraft: "▶ Try draft run", configureModel: "Configure model first", saveMain: "Save as Main Loop", saveAgent: "Save as Agent", resetTemplate: "Restore template", loadTemplate: "Load template", unlocked: "Draft lock released; editing is available", unlock: "Unlock", chinese: "中文", english: "English", issues: "{count} validation issues", valid: "Valid", locked: "A draft run is active. You can inspect the graph and overlays, but cannot edit its structure. It unlocks automatically when finished, or choose Unlock." },
  canvasEditor: { addLoopFirst: "Add a Coding Tool Loop before attaching Guard or Harness; they attach to the loop instead of creating a node.", attached: "Attached {kind} to “{target}”. Configure it in the inspector; the main template usually includes it already.", attachToLoop: "Attach to loop", locked: "Cannot edit during a draft run" },
  edge: { noBindings: "No bindings — required target ports may fail validation", deleteBinding: "Delete binding", addBinding: "+ Add binding", deleteEdge: "Delete edge" },
  nodeInspector: { usage: "When", guardLegend: "Supervisor guard", guardHint: "Runtime guardrails attached to the Coding Tool Loop, not a standalone canvas node.", deleteNode: "Delete node" },
  diff: { empty: "No diff" },
};

const messages: Record<Locale, UiMessages> = { zh, en };

export function getUiMessages(locale: Locale): UiMessages {
  return messages[locale] ?? zh;
}

export function formatMessage(
  template: string,
  values: Record<string, string | number>,
): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}

export function statusLabel(locale: Locale, status: string): string {
  const labels: Record<Locale, Record<string, string>> = {
    zh: {
      created: "已创建",
      pending: "等待中",
      ready: "就绪",
      running: "运行中",
      suspended: "已暂停",
      completed: "已完成",
      failed: "失败",
      cancelled: "已取消",
      superseded: "已替代",
      skipped: "已跳过",
    },
    en: {
      created: "Created",
      pending: "Pending",
      ready: "Ready",
      running: "Running",
      suspended: "Suspended",
      completed: "Completed",
      failed: "Failed",
      cancelled: "Cancelled",
      superseded: "Superseded",
      skipped: "Skipped",
    },
  };
  return labels[locale][status] ?? status;
}

export function toolNameLabel(locale: Locale, name: string): string {
  const labels: Record<Locale, Record<string, string>> = {
    zh: {
      read: "读取文件",
      write: "写入文件",
      edit: "编辑文件",
      ls: "列出目录",
      glob: "查找文件",
      grep: "搜索内容",
      bash: "运行命令",
      git: "Git",
      invoke_agent: "调用子 Agent",
      load_tool: "加载工具",
    },
    en: {
      read: "Read file",
      write: "Write file",
      edit: "Edit file",
      ls: "List directory",
      glob: "Find files",
      grep: "Search contents",
      bash: "Run command",
      git: "Git",
      invoke_agent: "Call child Agent",
      load_tool: "Load tool",
    },
  };
  return labels[locale][name] ?? name;
}

export function toolPhaseLabel(
  locale: Locale,
  phase: "proposed" | "started" | "settled",
  failed = false,
): string {
  if (failed) return locale === "zh" ? "失败" : "Failed";
  const labels: Record<Locale, Record<typeof phase, string>> = {
    zh: {
      proposed: "等待执行",
      started: "执行中",
      settled: "已完成",
    },
    en: {
      proposed: "Waiting",
      started: "Running",
      settled: "Completed",
    },
  };
  return labels[locale][phase];
}

const runtimeExact: Record<string, Record<Locale, string>> = {
  "mandatory hook deviation_guard fail-closed: database or disk is full": {
    zh: "收尾安全检查失败：数据库或磁盘空间不足",
    en: "Final safety check failed: database or disk is full",
  },
  "需确认": { zh: "需确认", en: "Confirmation required" },
  "路径越界": { zh: "路径越界", en: "Path outside workspace" },
  "文件路径": { zh: "文件路径", en: "File path" },
  "Main Loop (current)": { zh: "主 Loop（当前）", en: "Main Loop (current)" },
  "主 Loop（当前）": { zh: "主 Loop（当前）", en: "Main Loop (current)" },
  "请选择项目目录": { zh: "请选择项目目录", en: "Choose a project folder" },
  "Run 已结束，请用 Follow-up": {
    zh: "Run 已结束，请用 Follow-up",
    en: "This run has ended. Use Follow-up to continue.",
  },
  "缺少或无效的本机控制令牌": {
    zh: "缺少或无效的本机控制令牌",
    en: "The local control token is missing or invalid",
  },
  "主轴": { zh: "主轴", en: "Main lane" },
};

const runtimePrefixes: Array<{
  source: string;
  zh: string;
  en: string;
}> = [
  { source: "项目目录不存在或不是文件夹: ", zh: "项目目录不存在或不是文件夹: ", en: "The project path does not exist or is not a folder: " },
  { source: "当前窗口只允许使用工作区目录: ", zh: "当前窗口只允许使用工作区目录: ", en: "This window can only use its workspace folder: " },
  { source: "疑似偏离目标（确认则拉回）。", zh: "疑似偏离目标（确认则拉回）。", en: "Possible goal drift; confirm to steer back. " },
  { source: "冷记忆已备份，可清理: ", zh: "冷记忆已备份，可清理: ", en: "Cold memory backed up and ready to clean: " },
  { source: "冷因果记忆已备份: ", zh: "冷因果记忆已备份: ", en: "Cold causal memory backed up: " },
  { source: "证据 ", zh: "证据 ", en: "Evidence " },
  { source: "创建 ", zh: "创建 ", en: "Created " },
  { source: "分账 → ", zh: "分账 → ", en: "Split ledger → " },
  { source: "辅账 ", zh: "辅账 ", en: "Auxiliary ledger " },
];

/** Translate known system-generated runtime copy while preserving user-authored text. */
export function localizeRuntimeText(locale: Locale, value: string): string {
  const exact = runtimeExact[value];
  if (exact) return exact[locale];
  for (const item of runtimePrefixes) {
    if (value.startsWith(item.source)) {
      return `${item[locale]}${value.slice(item.source.length)}`;
    }
  }
  return value;
}

const builtInGoalMeanings = new Set([
  "确认偏离并拉回",
  "确认偏离并拉回目标",
  "误报，继续",
  "误报，继续当前方向",
  "Confirm drift and steer back",
  "Confirm drift and return to the goal",
  "False alarm, continue",
  "False alarm, continue in the current direction",
]);

export function isBuiltInGoalMeaning(value: string): boolean {
  return builtInGoalMeanings.has(value);
}
