import {
  createAssistantMessageEventStream,
  type Api,
  type AssistantMessage,
  type Context,
  type Model,
  type SimpleStreamOptions,
  type StopReason,
  type StreamFunction,
  type ToolCall,
} from "@earendil-works/pi-ai";

export type FakeToolCall = {
  name: string;
  arguments: Record<string, unknown>;
  id?: string;
};

export type FakeTurn =
  | {
      kind: "assistant";
      text?: string;
      toolCalls?: FakeToolCall[];
      stopReason?: StopReason;
      usage?: { input: number; output: number };
    }
  | {
      kind: "factory";
      create: (ctx: Context, callIndex: number) => FakeTurn & { kind: "assistant" };
    };

function emptyUsage() {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

export function buildAssistantMessage(
  turn: Extract<FakeTurn, { kind: "assistant" }>,
  model: Model<Api>,
): AssistantMessage {
  const content: AssistantMessage["content"] = [];
  if (turn.text) {
    content.push({ type: "text", text: turn.text });
  }
  for (const tc of turn.toolCalls ?? []) {
    const toolCall: ToolCall = {
      type: "toolCall",
      id: tc.id ?? `call_${tc.name}_${Math.random().toString(36).slice(2, 8)}`,
      name: tc.name,
      arguments: tc.arguments,
    };
    content.push(toolCall);
  }
  if (content.length === 0) {
    content.push({ type: "text", text: "" });
  }
  const stopReason: StopReason =
    turn.stopReason ??
    ((turn.toolCalls?.length ?? 0) > 0 ? "toolUse" : "stop");
  const input = turn.usage?.input ?? 10;
  const output = turn.usage?.output ?? 5;
  return {
    role: "assistant",
    content,
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      ...emptyUsage(),
      input,
      output,
      totalTokens: input + output,
    },
    stopReason,
    timestamp: Date.now(),
  };
}

export function createFakeModel(id = "fake-model"): Model<Api> {
  return {
    id,
    name: id,
    api: "openai-completions",
    provider: "fake",
    baseUrl: "http://localhost",
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128_000,
    maxTokens: 8192,
  };
}

/** Scripted StreamFunction — no network. */
export function createFakeStreamFn(script: FakeTurn[]): StreamFunction {
  let callIndex = 0;
  return (model, context, _options?: SimpleStreamOptions) => {
    const stream = createAssistantMessageEventStream();
    queueMicrotask(() => {
      try {
        if (callIndex >= script.length) {
          const msg = buildAssistantMessage(
            { kind: "assistant", text: "(script exhausted)", stopReason: "stop" },
            model,
          );
          stream.push({ type: "start", partial: msg });
          stream.push({ type: "done", reason: "stop", message: msg });
          stream.end(msg);
          return;
        }
        const step = script[callIndex++]!;
        const turn =
          step.kind === "factory"
            ? step.create(context, callIndex - 1)
            : step;
        const msg = buildAssistantMessage(turn, model);
        stream.push({ type: "start", partial: msg });
        const reason =
          msg.stopReason === "error" || msg.stopReason === "aborted"
            ? msg.stopReason
            : (msg.stopReason as "stop" | "length" | "toolUse");
        if (msg.stopReason === "error" || msg.stopReason === "aborted") {
          stream.push({ type: "error", reason: msg.stopReason, error: msg });
        } else {
          stream.push({ type: "done", reason, message: msg });
        }
        stream.end(msg);
      } catch (err) {
        const msg = buildAssistantMessage(
          {
            kind: "assistant",
            text: err instanceof Error ? err.message : String(err),
            stopReason: "error",
          },
          model,
        );
        msg.errorMessage = msg.content[0] && "text" in msg.content[0] ? msg.content[0].text : "error";
        stream.push({ type: "error", reason: "error", error: msg });
        stream.end(msg);
      }
    });
    return stream;
  };
}
