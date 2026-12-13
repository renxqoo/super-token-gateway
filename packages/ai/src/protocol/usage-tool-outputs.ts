import { ModelError, optionalObject } from "../values/errors.ts";

export function countHostedToolOutputs(output: unknown, observedIds?: Set<string>) {
  let webSearch = 0;
  let fileSearch = 0;
  let interpreterCalls = 0;
  let unknownContainer = false;
  const containers = new Set<string>();
  if (Array.isArray(output)) {
    for (const value of output) {
      const tool = identity(value);
      if (!tool) continue;
      const { type, container_id, id } = tool;
      if (type === "web_search_call") webSearch++;
      else if (type === "file_search_call") fileSearch++;
      else if (type === "code_interpreter_call") {
        interpreterCalls++;
        if (container_id) containers.add(container_id);
        else unknownContainer = true;
      }
      if (id) observedIds?.add(id);
    }
  }
  return {
    invocations: webSearch + fileSearch + interpreterCalls,
    webSearch: webSearch ? String(webSearch) : undefined,
    fileSearch: fileSearch ? String(fileSearch) : undefined,
    interpreterSessions: containers.size && !unknownContainer ? String(containers.size) : undefined,
  };
}

type ToolIdentity = { type: string; id?: string; container_id?: string };
function identity(value: unknown): ToolIdentity | undefined {
  const { type, id, container_id, status } = optionalObject(value);
  if (type !== "file_search_call" && type !== "web_search_call" && type !== "code_interpreter_call")
    return;
  return {
    type,
    ...(typeof id === "string" && id.trim() && { id }),
    ...(type === "code_interpreter_call" &&
      (status === undefined || status === "completed") &&
      typeof container_id === "string" &&
      container_id.trim() && { container_id }),
  };
}

export function createHostedToolHistory() {
  const completed = new Map<string, ToolIdentity>();
  const slots = new Map<number, string>();
  function remember(value: unknown, index: unknown) {
    const item = identity(value);
    if (!item) return;
    const slot =
      typeof index === "number" && Number.isSafeInteger(index) && index >= 0 ? index : undefined;
    const previousKey = slot === undefined ? undefined : slots.get(slot);
    const prior = previousKey === undefined ? undefined : completed.get(previousKey);
    const key = item.id
      ? `id:${item.id}`
      : (previousKey ?? (slot === undefined ? undefined : `index:${slot}`));
    if (key === undefined) return;
    if (prior && !prior.id && item.id && previousKey) completed.delete(previousKey);
    const previous = completed.get(key) ?? (prior && !prior.id ? prior : undefined);
    if (
      previous &&
      (previous.type !== item.type ||
        (previous.container_id && item.container_id && previous.container_id !== item.container_id))
    )
      throw new ModelError(
        502,
        "usage_alias_conflict",
        "Provider changed a completed tool identity",
      );
    completed.set(key, { ...previous, ...item });
    if (slot !== undefined) slots.set(slot, key);
  }
  return (body: Record<string, unknown>, type: string, terminal: boolean) => {
    if (type === "response.output_item.done") {
      const status = optionalObject(body.item).status;
      if (status === undefined || status === "completed") remember(body.item, body.output_index);
    }
    const response = optionalObject(body.response ?? body);
    const output = response.output;
    if (Array.isArray(output))
      output.forEach((entry, index) => {
        if (terminal || optionalObject(entry).status === "completed") remember(entry, index);
      });
    if (!terminal || !completed.size) return body;
    const merged = { ...response, output: [...completed.values()] };
    return body.response ? { ...body, response: merged } : merged;
  };
}
