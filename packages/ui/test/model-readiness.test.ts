import { describe, expect, it } from "vitest";
import { chooseUsableModel, isEndpointUsable } from "../src/model-readiness";
import type { EndpointInfo } from "../src/api";

const endpoint = (patch: Partial<EndpointInfo> = {}): EndpointInfo => ({
  endpoint_id: "remote",
  kind: "openai_compat",
  models: ["model-a"],
  default_model: "model-a",
  key_configured: false,
  local_no_key: false,
  ...patch,
});

describe("model readiness", () => {
  it("does not treat a configured endpoint without its required key as usable", () => {
    expect(isEndpointUsable(endpoint())).toBe(false);
    expect(chooseUsableModel([endpoint()])).toBeNull();
  });

  it("keeps a usable selection or falls back to the first usable endpoint", () => {
    const local = endpoint({
      endpoint_id: "local",
      default_model: "local-model",
      models: ["local-model"],
      local_no_key: true,
    });
    expect(chooseUsableModel([endpoint(), local])).toEqual({
      endpoint_id: "local",
      model_id: "local-model",
    });
    expect(
      chooseUsableModel([local], {
        endpoint_id: "local",
        model_id: "custom-local-model",
      }),
    ).toEqual({ endpoint_id: "local", model_id: "custom-local-model" });
  });
});
