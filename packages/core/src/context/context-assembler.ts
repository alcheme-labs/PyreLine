import type {
  GoalSpineProjection,
  MemoryContext,
  RunEvent,
} from "@xinhuo/contracts";

export interface AssembledContext {
  system_blocks: string[];
  anchors: string[];
  token_estimate: number;
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function formatSpine(gs: GoalSpineProjection): string {
  return [
    "# Goal Spine",
    `goal: ${gs.top_goal}`,
    `focus: ${gs.current_focus}`,
    `sub_goals: ${gs.sub_goals.join("; ")}`,
    `success: ${gs.success_criteria.join("; ")}`,
    `failure_modes: ${gs.failure_modes.join("; ")}`,
  ].join("\n");
}

function formatMemory(memory: MemoryContext): string {
  const lines = ["# MemoryContext"];
  for (const item of memory.episodes) {
    lines.push(
      `- [${item.episode.kind}] ${item.episode.summary} (${item.selection_reason})`,
    );
  }
  return lines.join("\n");
}

function parseRepoSections(repo_map: string): {
  header: string;
  focusLike: string[];
  rest: string[];
} {
  const parts = repo_map.split(/\n(?=## )/);
  const header = parts[0] ?? "# RepoMap";
  const sections = parts.slice(1);
  // heuristic: first section treated as focus/neighbor; later as far
  if (sections.length <= 1) {
    return { header, focusLike: sections, rest: [] };
  }
  const mid = Math.max(1, Math.ceil(sections.length / 2));
  return {
    header,
    focusLike: sections.slice(0, mid),
    rest: sections.slice(mid),
  };
}

function episodeScore(item: MemoryContext["episodes"][number]): number {
  const m = /score:([0-9.]+)/.exec(item.selection_reason);
  if (m) return Number(m[1]);
  return item.episode.salience * 0.5 + item.episode.goal_relevance * 0.5;
}

export function assembleContext(input: {
  goal_spine: GoalSpineProjection;
  memory: MemoryContext;
  repo_map: string;
  token_budget: number;
}): AssembledContext {
  const spineBlock = formatSpine(input.goal_spine);
  const anchors = [
    spineBlock,
    `current_focus: ${input.goal_spine.current_focus}`,
  ];

  let episodes = [...input.memory.episodes];
  let { header, focusLike, rest } = parseRepoSections(input.repo_map);
  let skillDir = "# Skills\n(none)";

  const buildRepo = () =>
    [header, ...focusLike, ...rest].filter(Boolean).join("\n\n");

  const buildBlocks = (): string[] => [
    spineBlock,
    formatMemory({ ...input.memory, episodes }),
    buildRepo(),
    skillDir,
  ];

  const totalTokens = (blocks: string[]) =>
    blocks.reduce((n, b) => n + estimateTokens(b), 0);

  let blocks = buildBlocks();
  let dropped_refs: string[] = [];

  // compression ladder when over budget
  const shrink = () => {
    // 1. drop RepoMap non-neighborhood (rest)
    if (rest.length > 0) {
      for (const s of rest) {
        const file = /^##\s+(\S+)/.exec(s)?.[1] ?? "repo:far";
        dropped_refs.push(`repo:${file}`);
      }
      rest = [];
      return true;
    }
    // 2. drop low selection score episodes
    const scored = episodes
      .map((e) => ({ e, score: episodeScore(e) }))
      .sort((a, b) => a.score - b.score);
    if (scored.length > 0 && scored[0]!.score < 0.5) {
      const drop = scored[0]!.e;
      episodes = episodes.filter((e) => e !== drop);
      dropped_refs.push(`episode:${drop.episode.episode_id}`);
      return true;
    }
    // 3. summarize neighborhood (truncate focusLike bodies)
    if (focusLike.some((s) => s.length > 40)) {
      focusLike = focusLike.map((s) => {
        const lines = s.split("\n");
        return lines.slice(0, 2).join("\n") + "\n…";
      });
      dropped_refs.push("repo:neighborhood_detail");
      return true;
    }
    // 4. keep only failure/blocker episodes
    const critical = episodes.filter(
      (e) => e.episode.kind === "failure" || e.episode.kind === "blocker",
    );
    if (critical.length < episodes.length) {
      for (const e of episodes) {
        if (e.episode.kind !== "failure" && e.episode.kind !== "blocker") {
          dropped_refs.push(`episode:${e.episode.episode_id}`);
        }
      }
      episodes = critical;
      return true;
    }
    return false;
  };

  let guard = 0;
  while (totalTokens(blocks) > input.token_budget && guard++ < 50) {
    if (!shrink()) break;
    blocks = buildBlocks();
  }

  // anchors never compressed — force spine present
  if (!blocks[0]?.includes(input.goal_spine.top_goal)) {
    blocks[0] = spineBlock;
  }

  void dropped_refs; // retained for future drill-down callers

  return {
    system_blocks: blocks,
    anchors,
    token_estimate: Math.min(totalTokens(blocks), Math.max(estimateTokens(spineBlock), input.token_budget)),
  };
}

function eventTokens(e: RunEvent): number {
  return estimateTokens(JSON.stringify(e));
}

function eventPriority(e: RunEvent, currentTaskFiles: string[]): number {
  const payload = JSON.stringify(e.payload);
  const fileHit = currentTaskFiles.some((f) => payload.includes(f));
  if (
    fileHit &&
    (e.type.startsWith("tool_") || e.type === "tool_settled")
  ) {
    return 100;
  }
  if (
    e.type === "tool_denied" ||
    e.type === "approval_requested" ||
    e.type === "run_failed" ||
    e.type === "node_failed" ||
    e.payload.outcome === "failure"
  ) {
    return 80;
  }
  if (e.type === "message_delta" || e.type === "turn_completed") {
    return 20 + Math.min(10, e.created_at / 1e6);
  }
  return 10;
}

export function compressHistory(
  events: RunEvent[],
  token_budget: number,
  currentTaskFiles: string[],
): { kept: RunEvent[]; dropped_refs: string[] } {
  const ranked = [...events].sort((a, b) => {
    const pd =
      eventPriority(b, currentTaskFiles) - eventPriority(a, currentTaskFiles);
    if (pd !== 0) return pd;
    return b.created_at - a.created_at;
  });

  const keptIds = new Set<string>();
  const dropped_refs: string[] = [];
  let used = 0;

  // pass 1: critical (priority >= 80)
  for (const e of ranked) {
    if (eventPriority(e, currentTaskFiles) < 80) continue;
    const cost = eventTokens(e);
    if (used + cost <= token_budget || keptIds.size === 0) {
      keptIds.add(e.event_id);
      used += cost;
    } else {
      dropped_refs.push(e.event_id);
    }
  }

  // pass 2: the rest
  for (const e of ranked) {
    if (keptIds.has(e.event_id) || dropped_refs.includes(e.event_id)) continue;
    const cost = eventTokens(e);
    if (used + cost <= token_budget) {
      keptIds.add(e.event_id);
      used += cost;
    } else {
      dropped_refs.push(e.event_id);
    }
  }

  const kept = events.filter((e) => keptIds.has(e.event_id));
  return { kept, dropped_refs };
}
