import { ModelError, object, optionalObject } from "../values/errors.ts";
import { copyExact, parseProviderJson, stringifyExact, trackExactChild } from "./json.ts";
import type { ConversionMode } from "./request-policy.ts";

type ResponsesToolIdentity =
  | { type: "function_call" | "custom_tool_call"; name: string; namespace?: string }
  | { type: "tool_search_call" };

export type ResponsesToolBindings = ReadonlyMap<string, ResponsesToolIdentity>;

const toolNamePattern = /^[A-Za-z0-9_-]{1,64}$/;

export function isResponsesNamespace(tool: Record<string, unknown>): boolean {
  return (
    tool.type === "namespace" &&
    Array.isArray(tool.tools) &&
    tool.tools.length > 0 &&
    tool.tools.every((member) =>
      ["function", "custom"].includes(String(optionalObject(member).type)),
    )
  );
}

export function isClientToolSearch(tool: Record<string, unknown>): boolean {
  return tool.type === "tool_search" && tool.execution === "client";
}

export function isResponsesToolResult(type: unknown): boolean {
  return type === "function_call_output" || type === "custom_tool_call_output";
}

export function* responsesToolLists(body: Record<string, unknown>): Generator<unknown> {
  if (body.tools !== null && body.tools !== undefined) yield body.tools;
  if (!Array.isArray(body.input)) return;
  for (const value of body.input) {
    const item = optionalObject(value);
    if (item.type === "additional_tools" || item.type === "tool_search_output") yield item.tools;
  }
}

function planAliases(body: Record<string, unknown>, input: unknown[]) {
  const reserved = new Set<string>();
  const qualified = new Map<string, string>();
  const deferredRoot = new Set<string>();
  function collect(member: unknown, namespace?: unknown) {
    if (typeof member !== "string" || !toolNamePattern.test(member)) return;
    if (typeof namespace === "string" && toolNamePattern.test(namespace))
      qualified.set(`${namespace}:${member}`, `${namespace}__${member}`);
    else reserved.add(member);
  }
  for (const list of responsesToolLists(body)) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      const tool = optionalObject(raw);
      if (tool.type === "namespace" && Array.isArray(tool.tools)) {
        for (const child of tool.tools) collect(optionalObject(child).name, tool.name);
      } else {
        collect(tool.name);
        if (tool.defer_loading === true && typeof tool.name === "string")
          deferredRoot.add(tool.name);
      }
    }
  }
  for (const raw of input) {
    const item = optionalObject(raw);
    if (item.type === "function_call" || item.type === "custom_tool_call") {
      collect(
        item.name,
        item.namespace === item.name && !qualified.has(`${item.name}:${item.name}`)
          ? undefined
          : item.namespace,
      );
    }
  }
  function allocate(key: string, preferred: string) {
    let alias = preferred;
    if (alias.length > 64 || reserved.has(alias)) {
      const hash = new Bun.CryptoHasher("sha256").update(key).digest("hex").slice(0, 16);
      let index = 0;
      do {
        const suffix = `_${hash}_${index++}`;
        alias = preferred.slice(0, 64 - suffix.length) + suffix;
      } while (reserved.has(alias));
    }
    reserved.add(alias);
    return alias;
  }
  const toolSearchName = allocate("tool_search", "__gateway_tool_search");
  for (const key of [...qualified.keys()].sort())
    qualified.set(key, allocate(key, qualified.get(key)!));
  const resolveAlias = (namespace: string, member: string) =>
    qualified.get(`${namespace}:${member}`) ?? member;
  return { toolSearchName, deferredRoot, resolveAlias };
}

export function bridgeResponsesTools(
  body: Record<string, unknown>,
  unsupported: (field: string) => never,
  mode: ConversionMode = "strict",
  recordDrop?: (field: string) => void,
): { body: Record<string, unknown>; bindings?: ResponsesToolBindings } {
  const tools = Array.isArray(body.tools) ? body.tools : [];
  const input = Array.isArray(body.input) ? body.input : [];
  const hasExtensions =
    tools.some((value) => {
      const tool = optionalObject(value);
      return (
        ["namespace", "custom", "tool_search"].includes(String(tool.type)) ||
        tool.defer_loading !== undefined
      );
    }) ||
    input.some((value) => {
      const item = optionalObject(value);
      return (
        item.namespace !== undefined ||
        [
          "custom_tool_call",
          "custom_tool_call_output",
          "additional_tools",
          "tool_search_call",
          "tool_search_output",
        ].includes(String(item.type))
      );
    });
  if (!hasExtensions) return { body };

  const only = (value: Record<string, unknown>, keys: readonly string[], path: string) => {
    for (const key of Object.keys(value)) if (!keys.includes(key)) unsupported(`${path}.${key}`);
  };
  const name = (value: unknown, path: string): string =>
    typeof value === "string" && toolNamePattern.test(value) ? value : unsupported(path);
  const bindings = new Map<string, ResponsesToolIdentity>();
  const declarations = new Map<string, Record<string, unknown>>();
  const { toolSearchName, deferredRoot, resolveAlias } = planAliases(body, input);
  const searchEnabled = tools.some((tool) => isClientToolSearch(optionalObject(tool)));
  const bind = (alias: string, identity: ResponsesToolIdentity) => {
    const existing = bindings.get(alias);
    if (existing && JSON.stringify(existing) !== JSON.stringify(identity))
      unsupported("tool name collision");
    bindings.set(alias, identity);
  };
  const declare = (alias: string, identity: ResponsesToolIdentity, fn: Record<string, unknown>) => {
    bind(alias, identity);
    if (fn.parameters && typeof fn.parameters === "object") trackExactChild(fn, fn.parameters);
    const existing = declarations.get(alias);
    if (existing && stringifyExact(existing) !== stringifyExact(fn))
      unsupported("conflicting tool definitions");
    if (!existing) declarations.set(alias, fn);
  };
  const add = (
    raw: unknown,
    loaded: boolean,
    namespace?: string,
    description?: string,
  ): string[] => {
    const tool = object(raw);
    if (isResponsesNamespace(tool)) {
      only(tool, ["type", "name", "description", "tools"], "tool.namespace");
      return (tool.tools as unknown[]).flatMap((child) =>
        add(
          child,
          loaded,
          name(tool.name, "tool.namespace.name"),
          typeof tool.description === "string" ? tool.description : undefined,
        ),
      );
    }
    if (!loaded && isClientToolSearch(tool)) {
      only(tool, ["type", "execution", "description", "parameters"], "tool.tool_search");
      declare(
        toolSearchName,
        { type: "tool_search_call" },
        {
          type: "function",
          name: toolSearchName,
          description: tool.description ?? "Ask the client to find tools for the current task.",
          parameters: tool.parameters ?? {
            type: "object",
            properties: { query: { type: "string" } },
            required: ["query"],
          },
        },
      );
      return [toolSearchName];
    }
    const custom = tool.type === "custom";
    if (tool.type !== "function" && !custom) unsupported("hosted tools");
    only(
      tool,
      [
        "type",
        "name",
        "description",
        "defer_loading",
        ...(custom ? ["format"] : ["parameters", "strict"]),
      ],
      "tool",
    );
    if (tool.defer_loading !== undefined && typeof tool.defer_loading !== "boolean")
      unsupported("tool.defer_loading");
    if (custom && tool.format !== undefined) {
      const format = optionalObject(tool.format);
      if (format.type === "text") {
        only(format, ["type"], "tool.format");
      } else if (mode === "compat" && format.type === "grammar") {
        only(format, ["type", "syntax", "definition"], "tool.format");
        recordDrop?.("tool.format");
      } else {
        unsupported("tool.format");
      }
    }
    const member = name(tool.name, "tool.name");
    const alias = namespace ? resolveAlias(namespace, member) : member;
    if (namespace === member && deferredRoot.has(member)) unsupported("tool name collision");
    const clientNamespace = namespace ?? (deferredRoot.has(member) ? member : undefined);
    const identity: ResponsesToolIdentity = {
      type: custom ? "custom_tool_call" : "function_call",
      name: member,
      ...(clientNamespace && { namespace: clientNamespace }),
    };
    if (tool.defer_loading === true && !loaded) {
      if (!searchEnabled) unsupported("tool.defer_loading");
      bind(alias, identity);
      return [];
    }
    const text = typeof tool.description === "string" ? tool.description : "";
    declare(alias, identity, {
      type: "function",
      name: alias,
      description: [description, text].filter(Boolean).join("\n"),
      ...(custom
        ? {
            parameters: {
              type: "object",
              properties: { input: { type: "string" } },
              required: ["input"],
              additionalProperties: false,
            },
          }
        : {
            parameters: tool.parameters,
            ...(tool.strict !== undefined && { strict: tool.strict }),
          }),
    });
    return [alias];
  };
  if (body.tools !== null && body.tools !== undefined && !Array.isArray(body.tools))
    unsupported("tools");
  for (const tool of tools) add(tool, false);
  const calls = new Map<string, string>();
  const history: unknown[] = [];
  for (const raw of input) {
    const item = optionalObject(raw);
    if (item.type === "additional_tools") {
      only(item, ["type", "id", "tools"], "input.additional_tools");
      if (!Array.isArray(item.tools)) unsupported("input.additional_tools.tools");
      for (const tool of item.tools as unknown[]) add(tool, true);
      continue;
    }
    if (item.type === "tool_search_call") {
      only(
        item,
        ["type", "id", "call_id", "status", "execution", "arguments"],
        "input.tool_search_call",
      );
      if (item.execution !== "client") unsupported("input.tool_search_call.execution");
      const callId = item.call_id;
      if (typeof callId !== "string" || !callId || calls.has(callId))
        return unsupported("input.tool_search_call.call_id");
      bind(toolSearchName, { type: "tool_search_call" });
      calls.set(callId, "tool_search_output");
      history.push({
        type: "function_call",
        call_id: callId,
        name: toolSearchName,
        arguments: item.arguments,
      });
      continue;
    }
    if (item.type === "tool_search_output") {
      only(
        item,
        ["type", "id", "call_id", "status", "execution", "tools"],
        "input.tool_search_output",
      );
      if (
        item.execution !== "client" ||
        !Array.isArray(item.tools) ||
        typeof item.call_id !== "string" ||
        calls.get(item.call_id) !== "tool_search_output"
      )
        return unsupported("input.tool_search_output");
      calls.delete(item.call_id);
      const loaded = [...new Set(item.tools.flatMap((tool) => add(tool, true)))];
      history.push({
        type: "function_call_output",
        call_id: item.call_id,
        output: loaded.length ? `Loaded tools: ${loaded.join(", ")}` : "No matching tools found.",
      });
      continue;
    }
    if (isResponsesToolResult(item.type) && typeof item.call_id === "string") {
      const expected = calls.get(item.call_id);
      if (expected !== undefined && expected !== item.type) unsupported("input.tool_result.type");
      calls.delete(item.call_id);
    }
    if (item.type === "custom_tool_call_output") {
      only(item, ["type", "id", "call_id", "output", "status"], "input.custom_tool_call_output");
      history.push({ ...item, type: "function_call_output" });
      continue;
    }
    if (item.type !== "function_call" && item.type !== "custom_tool_call") {
      history.push(raw);
      continue;
    }
    if (typeof item.call_id === "string") {
      if (calls.has(item.call_id)) unsupported("input.call_id");
      calls.set(item.call_id, `${item.type}_output`);
    }
    const member = name(item.name, "input.name");
    const namespace =
      item.namespace === undefined ? undefined : name(item.namespace, "input.namespace");
    const alias = namespace ? resolveAlias(namespace, member) : member;
    if (namespace || item.type === "custom_tool_call") {
      const declared = bindings.get(alias);
      if (!(
        namespace === member &&
        declared?.type === item.type &&
        declared.name === member &&
        declared.namespace === undefined
      )) {
        bind(alias, { type: item.type, name: member, ...(namespace && { namespace }) });
      }
    }
    if (item.type === "custom_tool_call") {
      only(
        item,
        ["type", "id", "call_id", "name", "namespace", "input", "status"],
        "input.custom_tool_call",
      );
      if (typeof item.input !== "string") unsupported("input.custom_tool_call.input");
      const { input: value, namespace: _namespace, ...rest } = item;
      history.push({
        ...rest,
        type: "function_call",
        name: alias,
        arguments: JSON.stringify({ input: value }),
      });
    } else {
      const { namespace: _namespace, ...rest } = item;
      history.push({ ...rest, name: alias });
    }
  }
  const choice = optionalObject(body.tool_choice);
  let toolChoice = body.tool_choice;
  if (choice.type === "tool_search" && searchEnabled) {
    only(choice, ["type"], "tool_choice");
    toolChoice = { type: "function", name: toolSearchName };
  } else if (choice.type === "function" || choice.type === "tool") {
    const namespace =
      choice.namespace === undefined ? undefined : name(choice.namespace, "tool_choice.namespace");
    if (namespace) only(choice, ["type", "namespace", "name"], "tool_choice");
    const member = name(choice.name ?? optionalObject(choice.function).name, "tool_choice.name");
    const alias = namespace ? resolveAlias(namespace, member) : member;
    const declared = bindings.get(alias);
    if (
      !declarations.has(alias) ||
      declared?.type !== "function_call" ||
      declared.name !== member ||
      (declared.namespace !== namespace && !(namespace === undefined && deferredRoot.has(member)))
    )
      unsupported("tool_choice.name");
    if (namespace) toolChoice = { type: "function", name: alias };
  }
  return {
    body: copyExact(body, {
      ...body,
      ...(Array.isArray(body.input) && { input: history }),
      tools: [...declarations.values()],
      ...(toolChoice !== undefined && { tool_choice: toolChoice }),
    }),
    bindings: new Map([...declarations.keys()].map((alias) => [alias, bindings.get(alias)!])),
  };
}

export function isExtendedClientToolCall(item: Record<string, unknown>): boolean {
  return (
    (item.type === "custom_tool_call" &&
      typeof item.name === "string" &&
      item.name.trim().length > 0) ||
    (item.type === "tool_search_call" &&
      item.execution === "client" &&
      typeof item.call_id === "string" &&
      item.call_id.trim().length > 0)
  );
}

export function responsesToolItem(
  name: string,
  callId: string,
  args: string,
  index: number,
  bindings?: ResponsesToolBindings,
  status: "in_progress" | "completed" | "incomplete" = "completed",
): Record<string, unknown> {
  const tool = bindings?.get(name);
  if (bindings && !tool)
    throw new ModelError(502, "conversion_loss", "Upstream called an undeclared Responses tool");
  const done = status === "completed";
  if (tool?.type === "tool_search_call" || tool?.type === "custom_tool_call") {
    let value: Record<string, unknown> = {};
    if (done) {
      try {
        value = object(parseProviderJson(args));
      } catch {
        throw new ModelError(
          502,
          "conversion_loss",
          "Invalid arguments for a bridged Responses tool",
        );
      }
    }
    if (tool.type === "tool_search_call")
      return trackExactChild(
        {
          id: `tsc_${index}`,
          type: tool.type,
          call_id: callId,
          execution: "client",
          arguments: value,
          status,
        },
        value,
      );
    if (done && typeof value.input !== "string")
      throw new ModelError(
        502,
        "conversion_loss",
        "Invalid input for a bridged Responses custom tool",
      );
    return {
      id: `ct_${index}`,
      type: tool.type,
      call_id: callId,
      name: tool.name,
      ...(tool.namespace && { namespace: tool.namespace }),
      input: value.input ?? "",
      status,
    };
  }
  return {
    id: `fc_${index}`,
    type: "function_call",
    call_id: callId,
    name: tool?.name ?? name,
    ...(tool?.namespace && { namespace: tool.namespace }),
    arguments: status === "in_progress" ? "" : args,
    status,
  };
}
