export const LOCAL_EMBED_MODEL = "Xenova/all-MiniLM-L6-v2";
export const LOCAL_EMBED_REF = "minilm-l6-v2";

export type LocalEmbedder = {
  ready: () => Promise<boolean>;
  embed: (text: string) => Promise<Float32Array>;
  model_ref: string;
  enabled: boolean;
};

type PipelineFn = (
  text: string,
  opts?: { pooling?: string; normalize?: boolean },
) => Promise<{ data: Float32Array | number[] }>;

/**
 * Lazy local MiniLM via @xenova/transformers.
 * Disabled when XINHUO_EMBED=off or opts.enabled=false.
 */
export function createLocalEmbedder(opts?: {
  enabled?: boolean;
  cacheDir?: string;
  /** Inject for tests */
  pipeline?: PipelineFn;
}): LocalEmbedder {
  const enabled =
    opts?.enabled ??
    (typeof process !== "undefined"
      ? process.env.XINHUO_EMBED !== "off"
      : true);
  let pipe: PipelineFn | null = opts?.pipeline ?? null;
  let loadFailed = false;

  const ready = async (): Promise<boolean> => {
    if (!enabled || loadFailed) return false;
    if (pipe) return true;
    try {
      const mod = (await import("@xenova/transformers")) as {
        env: { cacheDir?: string; allowLocalModels?: boolean };
        pipeline: (
          task: string,
          model: string,
        ) => Promise<PipelineFn>;
      };
      if (opts?.cacheDir) {
        mod.env.cacheDir = opts.cacheDir;
      }
      mod.env.allowLocalModels = true;
      pipe = await mod.pipeline("feature-extraction", LOCAL_EMBED_MODEL);
      return true;
    } catch {
      loadFailed = true;
      return false;
    }
  };

  return {
    enabled,
    model_ref: LOCAL_EMBED_REF,
    ready,
    async embed(text: string): Promise<Float32Array> {
      const ok = await ready();
      if (!ok || !pipe) {
        throw new Error("local embedder unavailable");
      }
      const out = await pipe(text, { pooling: "mean", normalize: true });
      const data = out.data;
      return data instanceof Float32Array
        ? data
        : Float32Array.from(data as number[]);
    },
  };
}
