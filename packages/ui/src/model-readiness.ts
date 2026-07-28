import type { EndpointInfo, ModelHandle } from "./api";

export function isEndpointUsable(endpoint: EndpointInfo): boolean {
  return endpoint.local_no_key === true || endpoint.key_configured === true;
}

export function chooseUsableModel(
  endpoints: EndpointInfo[],
  current?: ModelHandle,
): ModelHandle | null {
  const currentEndpoint = current
    ? endpoints.find((endpoint) => endpoint.endpoint_id === current.endpoint_id)
    : undefined;
  if (currentEndpoint && isEndpointUsable(currentEndpoint) && current?.model_id) {
    return current;
  }
  const first = endpoints.find(isEndpointUsable);
  return first
    ? { endpoint_id: first.endpoint_id, model_id: first.default_model }
    : null;
}
