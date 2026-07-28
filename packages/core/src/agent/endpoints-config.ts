import { readFileSync } from "node:fs";
import { z } from "zod";

export const EndpointConfigSchema = z
  .object({
    endpoint_id: z.string().min(1).max(128),
    kind: z.enum(["anthropic", "openai", "google", "openai_compat"]),
    base_url: z.string().optional(),
    api_key_env: z
      .string()
      .regex(/^[A-Z][A-Z0-9_]*$/, "api_key_env must be UPPER_SNAKE"),
    models: z.array(z.string().min(1)).min(1),
    default_model: z.string().min(1),
    /** UI label; optional. */
    display_name: z.string().optional(),
    /** Extra HTTP headers (OpenRouter Referer, gateway tokens, …). */
    headers: z.record(z.string(), z.string()).optional(),
  })
  .superRefine((val, ctx) => {
    if (val.kind === "openai_compat" && !val.base_url) {
      ctx.addIssue({
        code: "custom",
        message: "openai_compat requires base_url",
        path: ["base_url"],
      });
    }
    if (
      val.base_url &&
      (val.base_url === "https://" ||
        val.base_url === "http://" ||
        val.base_url === "https:" ||
        val.base_url === "http:")
    ) {
      ctx.addIssue({
        code: "custom",
        message: "base_url is incomplete",
        path: ["base_url"],
      });
    }
    if (!val.models.includes(val.default_model)) {
      ctx.addIssue({
        code: "custom",
        message: "default_model must be in models",
        path: ["default_model"],
      });
    }
  });

export type EndpointConfig = z.infer<typeof EndpointConfigSchema>;

export function loadEndpoints(file: string): EndpointConfig[] {
  const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
  return z.array(EndpointConfigSchema).parse(raw);
}
