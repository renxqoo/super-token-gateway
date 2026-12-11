import { optionalObject } from "../values/errors.ts";

export function countHostedToolOutputs(output: unknown) {
  let webSearch = 0;
  let fileSearch = 0;
  let interpreterCalls = 0;
  let unknownContainer = false;
  const containers = new Set<string>();
  if (Array.isArray(output)) {
    for (const value of output) {
      const { type, container_id } = optionalObject(value);
      if (type === "web_search_call") webSearch++;
      else if (type === "file_search_call") fileSearch++;
      else if (type === "code_interpreter_call") {
        interpreterCalls++;
        if (typeof container_id === "string" && container_id.trim()) containers.add(container_id);
        else unknownContainer = true;
      }
    }
  }
  return {
    invocations: webSearch + fileSearch + interpreterCalls,
    webSearch: webSearch ? String(webSearch) : undefined,
    fileSearch: fileSearch ? String(fileSearch) : undefined,
    interpreterSessions: containers.size && !unknownContainer ? String(containers.size) : undefined,
  };
}
