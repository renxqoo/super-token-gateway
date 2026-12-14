import { expect, test } from "bun:test";
import {
  chat,
  jsonFrames,
  messageEnd,
  sourceFrames,
  start,
  textBlock,
} from "./conversation-moderation-fixture.ts";
import { invokeInference, jsonBody } from "./proxy-response-harness.ts";

const upstreamConfig = {
  base_dialect: "openai_chat",
  usage_dialect: "openai",
  auth: { scheme: "none" },
  endpoints: { default: { path: "/v1/chat/completions" } },
} as const;
const route = { operation: "responses", upstreamConfig } as const;
const parameters = { type: "object", properties: { path: { type: "string" } }, required: ["path"] };
const read = { type: "function", name: "read", parameters };
const tools = [
  { type: "namespace", name: "files", tools: [read] },
  { type: "namespace", name: "archive", tools: [read] },
];
const args = '{"path":"notes.txt"}';
const chatToolCall = {
  index: 0,
  id: "call_fixture",
  type: "function",
  function: { name: "archive__read", arguments: args },
};

test("symptom: Responses client metadata rejects an otherwise translatable request", async () => {
  const res = await invokeInference(jsonBody, {
    ...route,
    fields: { input: "Say hello", client_metadata: { turn_id: "turn-fixture" } },
  });
  expect([res.status, res.dispatches]).toEqual([200, 1]);
  expect(JSON.parse(res.dispatchedBodies[0]!)).not.toHaveProperty("client_metadata");
  expect(res.finalized).toEqual(["SETTLED"]);
});

test.each([false, true])(
  "symptom: Responses tool namespaces prevent a tool call and its result from crossing Chat (stream=%s)",
  async (stream) => {
    const response = stream
      ? sourceFrames(
          [
            chat({ role: "assistant", tool_calls: [chatToolCall] }),
            { ...chat({}, "tool_calls"), usage: { prompt_tokens: 7, completion_tokens: 6 } },
          ],
          true,
        )
      : JSON.stringify({
          choices: [
            {
              message: { role: "assistant", tool_calls: [chatToolCall] },
              finish_reason: "tool_calls",
            },
          ],
          usage: { prompt_tokens: 7, completion_tokens: 6 },
        });
    const first = await invokeInference(response, {
      ...route,
      stream,
      fields: { input: "Read the archive", tools },
    });
    expect([first.status, first.dispatches]).toEqual([200, 1]);
    const sent = JSON.parse(first.dispatchedBodies[0]!);
    expect(sent.tools.map((tool: { function: { name: string } }) => tool.function.name)).toEqual([
      "files__read",
      "archive__read",
    ]);
    const finalResponse = stream
      ? jsonFrames(first.wire).find((event) => event.type === "response.completed")?.response
      : JSON.parse(first.wire);
    const output = finalResponse?.output[0];
    expect(output).toMatchObject({
      type: "function_call",
      call_id: "call_fixture",
      namespace: "archive",
      name: "read",
      arguments: args,
    });
    if (stream) {
      const item = jsonFrames(first.wire).find(
        (event) => event.type === "response.output_item.added",
      )?.item;
      expect(item).toMatchObject({ id: output.id, namespace: "archive", name: "read" });
    }
    expect(first.finalized).toEqual(["SETTLED"]);

    const next = await invokeInference(jsonBody, {
      ...route,
      fields: {
        input: [
          { role: "user", content: "Read the archive" },
          output,
          { type: "function_call_output", call_id: output.call_id, output: "Found it" },
        ],
        tools,
      },
    });
    expect([next.status, next.dispatches]).toEqual([200, 1]);
    expect(JSON.parse(next.dispatchedBodies[0]!).messages).toMatchObject([
      { role: "user" },
      {
        role: "assistant",
        tool_calls: [{ id: "call_fixture", function: { name: "archive__read", arguments: args } }],
      },
      { role: "tool", tool_call_id: "call_fixture", content: "Found it" },
    ]);
    expect(next.finalized).toEqual(["SETTLED"]);
  },
);

test("a namespace cannot hide a hosted tool from billing admission", async () => {
  const res = await invokeInference(jsonBody, {
    ...route,
    fields: {
      input: "Search",
      tools: [{ type: "namespace", name: "group", tools: [{ type: "web_search" }] }],
    },
  });
  expect(JSON.parse(res.wire).error.code).toBe("unmetered_tool");
  expect([res.status, res.holds, res.dispatches]).toEqual([422, 0, 0]);
});

test("symptom: Codex client tool search cannot load a deferred tool across a Chat route", async () => {
  const deferred = { ...read, defer_loading: true };
  const available = [
    { type: "tool_search", execution: "client", description: "Find a file tool", parameters },
    { type: "namespace", name: "archive", tools: [deferred] },
  ];
  const first = await invokeInference(
    sourceFrames(
      [
        chat({
          role: "assistant",
          tool_calls: [
            {
              ...chatToolCall,
              function: { name: "__gateway_tool_search", arguments: args },
            },
          ],
        }),
        { ...chat({}, "tool_calls"), usage: { prompt_tokens: 7, completion_tokens: 6 } },
      ],
      true,
    ),
    { ...route, stream: true, fields: { input: "Find a tool", tools: available } },
  );
  expect([first.status, first.dispatches]).toEqual([200, 1]);
  expect(JSON.parse(first.dispatchedBodies[0]!).tools).toMatchObject([
    { function: { name: "__gateway_tool_search", parameters } },
  ]);
  const output = jsonFrames(first.wire).find((event) => event.type === "response.completed")
    ?.response.output;
  expect(output).toMatchObject([
    {
      type: "tool_search_call",
      call_id: "call_fixture",
      execution: "client",
      arguments: { path: "notes.txt" },
    },
  ]);
  expect(first.finalized).toEqual(["SETTLED"]);

  const resumed = await invokeInference(jsonBody, {
    ...route,
    fields: {
      input: [
        { role: "user", content: "Find a tool" },
        output[0],
        {
          type: "tool_search_output",
          execution: "client",
          call_id: "call_fixture",
          tools: [{ type: "namespace", name: "archive", tools: [deferred] }],
        },
      ],
      tools: available,
    },
  });
  expect([resumed.status, resumed.dispatches]).toEqual([200, 1]);
  const body = JSON.parse(resumed.dispatchedBodies[0]!);
  expect(body.tools).toMatchObject([
    { function: { name: "__gateway_tool_search" } },
    { function: { name: "archive__read", parameters } },
  ]);
  expect(body.messages).toMatchObject([
    { role: "user" },
    {
      role: "assistant",
      tool_calls: [{ id: "call_fixture", function: { name: "__gateway_tool_search" } }],
    },
    { role: "tool", tool_call_id: "call_fixture", content: "Loaded tools: archive__read" },
  ]);
  expect(resumed.finalized).toEqual(["SETTLED"]);
});

test("symptom: native Responses metadata and namespaces force a full price ceiling hold", async () => {
  const fields = { input: "Hello", client_metadata: { turn_id: "turn-fixture" }, tools };
  const res = await invokeInference(
    JSON.stringify({
      object: "response",
      status: "completed",
      output: [
        { type: "message", role: "assistant", content: [{ type: "output_text", text: "OK" }] },
      ],
      usage: { input_tokens: 4, output_tokens: 2 },
    }),
    {
      ...route,
      fields,
      upstreamConfig: {
        ...upstreamConfig,
        base_dialect: "openai_responses",
        endpoints: { default: { path: "/v1/responses" } },
      },
    },
  );
  expect([res.status, res.dispatches]).toEqual([200, 1]);
  expect(JSON.parse(res.dispatchedBodies[0]!)).toMatchObject(fields);
  const wireBytes = Buffer.byteLength(res.dispatchedBodies[0]!);
  const inputBound = wireBytes + 128 + 32 * (1 + 2 + 2);
  expect(res.requestedSupplierAtoms).toBe(String(inputBound + 100));
  expect(res.requestedCustomerAtoms).toBe(String(inputBound + 100));
  expect(res.finalized).toEqual(["SETTLED"]);
});

test.each([{ declared: [read] }, { declared: [] }])(
  "symptom: the alias of a deferred top-level tool changes when its declaration is eager or absent (%j)",
  async ({ declared }) => {
    const res = await invokeInference(jsonBody, {
      ...route,
      fields: {
        input: [
          { role: "user", content: "Read a note" },
          {
            type: "function_call",
            name: "read",
            namespace: "read",
            call_id: "old-call",
            arguments: args,
          },
          { type: "function_call_output", call_id: "old-call", output: "Done" },
        ],
        tools: declared,
      },
    });
    expect(res.status).toBe(200);
    expect(JSON.parse(res.dispatchedBodies[0]!).messages[1].tool_calls).toMatchObject([
      { id: "old-call", function: { name: "read" } },
    ]);
  },
);

test("symptom: a namespaced tool block changes position in a Messages stream", async () => {
  const res = await invokeInference(
    sourceFrames([
      start,
      {
        type: "content_block_start",
        index: 0,
        content_block: { type: "tool_use", id: "call_fixture", name: "archive__read", input: {} },
      },
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "input_json_delta", partial_json: args },
      },
      { type: "content_block_stop", index: 0 },
      ...textBlock(1, "after the tool"),
      ...messageEnd,
    ]),
    {
      operation: "responses",
      stream: true,
      upstreamKind: "anthropic",
      fields: { input: "Read the archive", tools },
    },
  );
  expect(res.status).toBe(200);
  const events = jsonFrames(res.wire);
  expect(
    events.find((event) => event.type === "response.completed")?.response.output,
  ).toMatchObject([
    { type: "function_call", namespace: "archive", name: "read", call_id: "call_fixture" },
    { type: "message", content: [{ type: "output_text", text: "after the tool" }] },
  ]);
});

test("an undeclared deferred alias is not returned as a callable client tool", async () => {
  const res = await invokeInference(
    JSON.stringify({
      choices: [
        { message: { role: "assistant", tool_calls: [chatToolCall] }, finish_reason: "tool_calls" },
      ],
      usage: { prompt_tokens: 7, completion_tokens: 6 },
    }),
    {
      ...route,
      fields: {
        input: "Discover a tool",
        tools: [
          { type: "tool_search", execution: "client", parameters },
          { type: "namespace", name: "archive", tools: [{ ...read, defer_loading: true }] },
        ],
      },
    },
  );
  expect(res.dispatches).toBe(1);
  expect(res.status).toBe(502);
  expect(JSON.parse(res.wire).error.code).toBe("conversion_loss");
});

test("a top-level tool and a namespace and member with the same name have different identities", async () => {
  const res = await invokeInference(jsonBody, {
    ...route,
    fields: {
      input: "Read a note",
      tools: [read, { type: "namespace", name: "read", tools: [read] }],
      tool_choice: { type: "function", name: "read", namespace: "read" },
    },
  });
  expect(res.status).toBe(200);
  const sent = JSON.parse(res.dispatchedBodies[0]!);
  expect(sent.tools).toMatchObject([
    { function: { name: "read" } },
    { function: { name: "read__read" } },
  ]);
  expect(sent.tool_choice).toEqual({ type: "function", function: { name: "read__read" } });
});

test.each([
  {
    tool: { type: "tool_search", execution: "client", parameters },
    alias: "__gateway_tool_search",
    type: "tool_search_call",
  },
  {
    tool: { type: "custom", name: "freeform", format: { type: "text" } },
    alias: "freeform",
    type: "custom_tool_call",
  },
])(
  "symptom: truncated $type arguments fail to return an incomplete Responses stream",
  async ({ tool, alias, type }) => {
    const res = await invokeInference(
      sourceFrames(
        [
          chat({
            role: "assistant",
            tool_calls: [
              {
                ...chatToolCall,
                function: { name: alias, arguments: '{"input":"' },
              },
            ],
          }),
          { ...chat({}, "length"), usage: { prompt_tokens: 7, completion_tokens: 6 } },
        ],
        true,
      ),
      { ...route, stream: true, fields: { input: "Call the tool", tools: [tool] } },
    );
    expect(res.status).toBe(200);
    const events = jsonFrames(res.wire);
    expect(events.find((event) => event.type === "response.incomplete")?.response).toMatchObject({
      status: "incomplete",
      incomplete_details: { reason: "max_output_tokens" },
      output: [{ type, status: "incomplete", call_id: "call_fixture" }],
    });
    expect(events.some((event) => event.type === "response.completed")).toBe(false);
  },
);

test.each([{ loaded: false }, { loaded: true }])(
  "symptom: unqualified tool choice targets a missing or unloaded function (loaded=$loaded)",
  async ({ loaded }) => {
    const declared = [
      { type: "tool_search", execution: "client" },
      { ...read, defer_loading: true },
    ];
    const history = [{ role: "user", content: "Read" }];
    const input = loaded
      ? [
          ...history,
          { type: "tool_search_call", execution: "client", call_id: "search", arguments: {} },
          { type: "tool_search_output", execution: "client", call_id: "search", tools: [read] },
        ]
      : history;
    const result = await invokeInference(jsonBody, {
      ...route,
      fields: { input, tools: declared, tool_choice: { type: "function", name: "read" } },
    });
    if (loaded) {
      expect(result.status).toBe(200);
      const sent = JSON.parse(result.dispatchedBodies[0]!);
      expect(sent.tool_choice).toMatchObject({ function: { name: "read" } });
      expect(sent.tools).toContainEqual(
        expect.objectContaining({ function: expect.objectContaining({ name: "read" }) }),
      );
    } else {
      expect([result.status, result.holds, result.dispatches]).toEqual([422, 0, 0]);
      expect(JSON.parse(result.wire).error.code).toBe("conversion_loss");
    }
  },
);

test.each([{ rootDeclared: false }, { rootDeclared: true }])(
  "symptom: colliding namespace members and root function merge on replay (root declared=$rootDeclared)",
  async ({ rootDeclared }) => {
    const identities = [
      ["a__b", "c"],
      ["a", "b__c"],
    ] as const;
    const root = "a__b__c";
    const declarations = identities.map(([namespace, member]) => ({
      type: "namespace",
      name: namespace,
      tools: [{ ...read, name: member }],
    }));
    const history = [
      { role: "user", content: "Read" },
      { type: "function_call", call_id: "prior", name: root, arguments: args },
      { type: "function_call_output", call_id: "prior", output: "ok" },
    ];
    const aliases = new Set<string>([root]);
    for (const [namespace, name] of identities) {
      let stable: string | undefined;
      for (const order of [declarations, [...declarations].reverse()]) {
        const fields = {
          input: history,
          tools: [...order, ...(rootDeclared ? [{ ...read, name: root }] : [])],
          tool_choice: { type: "function", namespace, name },
        };
        const planned = await invokeInference(jsonBody, { ...route, fields });
        expect(planned.status, planned.wire).toBe(200);
        const body = JSON.parse(planned.dispatchedBodies[0]!);
        const alias = body.tool_choice.function.name;
        expect(alias).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
        expect(body.messages[1].tool_calls[0].function.name).toBe(root);
        const names = body.tools.map((item: { function: { name: string } }) => item.function.name);
        expect(names).toContain(alias);
        expect(new Set(names).size).toBe(2 + Number(rootDeclared));
        if (stable) expect(alias).toBe(stable);
        else {
          stable = alias;
          expect(aliases.has(alias)).toBe(false);
          aliases.add(alias);
        }
        const response = await invokeInference(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  tool_calls: [{ ...chatToolCall, function: { name: alias, arguments: args } }],
                },
                finish_reason: "tool_calls",
              },
            ],
            usage: { prompt_tokens: 7, completion_tokens: 6 },
          }),
          { ...route, fields },
        );
        expect(JSON.parse(response.wire).output).toMatchObject([
          { type: "function_call", namespace, name, call_id: "call_fixture", arguments: args },
        ]);
      }
    }
  },
);

test("symptom: an undeclared root call in history becomes an unrelated namespaced tool", async () => {
  const input = [
    { role: "user", content: "Read" },
    { type: "function_call", name: "files__read", call_id: "old", arguments: args },
    { type: "function_call_output", call_id: "old", output: "ok" },
  ];
  const response = await invokeInference(jsonBody, { ...route, fields: { input, tools } });
  expect(response.status).toBe(200);
  const body = JSON.parse(response.dispatchedBodies[0]!);
  expect(
    body.tools.map((item: { function: { name: string } }) => item.function.name),
  ).not.toContain(body.messages[1].tool_calls[0].function.name);
});

test.each([
  { type: "function_call", name: "read", arguments: args },
  { type: "custom_tool_call", name: "freeform", input: "read" },
  { type: "tool_search_call", execution: "client", arguments: { query: "read" } },
])("symptom: a $type can replay a different tool kind's result", async (call) => {
  for (const type of ["function_call_output", "custom_tool_call_output", "tool_search_output"]) {
    const result = await invokeInference(jsonBody, {
      ...route,
      fields: {
        tools: [
          read,
          { type: "custom", name: "freeform" },
          { type: "tool_search", execution: "client" },
        ],
        input: [
          { role: "user", content: "Read" },
          { ...call, call_id: "test" },
          {
            type,
            call_id: "test",
            ...(type === "tool_search_output"
              ? { tools: [], execution: "client" }
              : { output: "ok" }),
          },
        ],
      },
    });
    const valid =
      type === (call.type === "tool_search_call" ? "tool_search_output" : call.type + "_output");
    if (valid) expect([result.status, result.dispatches], result.wire).toEqual([200, 1]);
    else {
      expect([result.status, result.holds, result.dispatches], type).toEqual([422, 0, 0]);
      expect(JSON.parse(result.wire).error.code).toBe("conversion_loss");
    }
  }
});

test("property: reserving earlier aliases as root functions leaves long names and client tool search independently selectable", async () => {
  const namespace = "a".repeat(64);
  const name = "b".repeat(64);
  const choices = [{ type: "function", namespace, name }, { type: "tool_search" }];
  const roots = ["__gateway_tool_search"];
  for (let round = 0; round < 3; round++) {
    const declared = [
      { type: "tool_search", execution: "client" },
      { type: "namespace", name: namespace, tools: [{ ...read, name }] },
      ...roots.map((name) => ({ ...read, name })),
    ];
    const selected = new Set<string>();
    for (const tool_choice of choices) {
      const result = await invokeInference(jsonBody, {
        ...route,
        fields: { input: "Read", tools: declared, tool_choice },
      });
      expect(result.status, result.wire).toBe(200);
      const body = JSON.parse(result.dispatchedBodies[0]!);
      const alias = body.tool_choice.function.name;
      const names = body.tools.map((tool: { function: { name: string } }) => tool.function.name);
      expect(names).toHaveLength(roots.length + 2);
      expect(new Set(names).size).toBe(names.length);
      expect(names).toEqual(expect.arrayContaining([...roots, alias]));
      expect(alias).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
      expect(roots).not.toContain(alias);
      selected.add(alias);
    }
    expect(selected.size).toBe(2);
    roots.push(...selected);
  }
});

test.each([false, true])(
  "symptom: truncated function arguments are lost or marked completed with tool bindings=%s",
  async (bound) => {
    const prefix = '{"path":"notes.';
    const fields = { input: "Read", tools: [bound ? { ...read, defer_loading: false } : read] };
    const call = { ...chatToolCall, function: { name: "read", arguments: prefix } };
    const message = { role: "assistant", content: null, tool_calls: [call] };
    const usage = { prompt_tokens: 7, completion_tokens: 6 };
    for (const stream of [false, true]) {
      const body = stream
        ? sourceFrames([chat(message), { ...chat({}, "length"), usage }], true)
        : JSON.stringify({ choices: [{ message, finish_reason: "length" }], usage });
      const result = await invokeInference(body, { ...route, fields, stream });
      expect(result.finalized, result.wire).toEqual(["SETTLED"]);
      const events = stream ? jsonFrames(result.wire) : [];
      const item = {
        type: "function_call",
        name: "read",
        call_id: call.id,
        status: "incomplete",
        arguments: prefix,
      };
      const terminal = stream
        ? events.find((event) => event.type === "response.incomplete")?.response
        : JSON.parse(result.wire);
      expect(terminal, result.wire).toMatchObject({
        status: "incomplete",
        incomplete_details: { reason: "max_output_tokens" },
        output: [item],
      });
      if (stream) {
        expect(
          events
            .filter((event) => event.type === "response.function_call_arguments.delta")
            .map((event) => event.delta)
            .join(""),
        ).toBe(prefix);
        expect(
          events.find((event) => event.type === "response.function_call_arguments.done")?.arguments,
        ).toBe(prefix);
        expect(
          events.find((event) => event.type === "response.output_item.done")?.item,
        ).toMatchObject(item);
      }
    }
  },
);
