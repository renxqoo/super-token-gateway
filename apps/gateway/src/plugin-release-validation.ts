import { supportsProviderTaskQuery } from "@gateway/ledger";
import { GatewayError } from "@gateway/contracts";
import type {
  ChannelRecord,
  ConfigSnapshot,
  PluginRecord,
  PluginReleaseChange,
  PluginReleaseTarget,
  RouteRecord,
  WasmPluginManifest,
} from "@gateway/ledger";
import {
  extractUpstreamTaskId,
  invokeWasmProviderStreamEvent,
  invokeTokenizer,
  isConversationalOperation,
  resolvePinnedProviderPlugin,
  verifyPluginIntegrity,
  type WasmRuntimeExecutor,
} from "@gateway/plugin-engine";
import { validateUsageObject } from "@gateway/protocol";
import { validateAuthCredentials } from "@gateway/runtime";
import type { Operation } from "@gateway/kernel";
import { declaresProviderOperation } from "./upstream-payload.ts";
import { previewProviderRequest } from "./provider-request-preview.ts";

import type { z } from "zod";
import type { pluginReleaseSchema } from "./internal-plugin-schemas.ts";

type PluginReleaseSample = z.output<typeof pluginReleaseSchema>["samples"][string];

function allowsStreamField(policy: RouteRecord["request_policy"]): boolean {
  const { allowed_parameters, blocked_parameters, parameter_ranges } = policy;
  return (
    (!Array.isArray(allowed_parameters) || allowed_parameters.includes("stream")) &&
    !(Array.isArray(blocked_parameters) && blocked_parameters.includes("stream")) &&
    !Object.hasOwn(parameter_ranges ?? {}, "stream")
  );
}

export async function validatePluginRelease(options: {
  snapshot: ConfigSnapshot;
  targets: readonly PluginReleaseTarget[];
  getPlugin: (id: string) => Promise<PluginRecord | null>;
  decrypt: (channel: ChannelRecord) => string;
  executor: WasmRuntimeExecutor | null;
  signingPublicKeyPem: string | undefined;
  samples: Record<string, PluginReleaseSample>;
}): Promise<PluginReleaseChange[]> {
  const { snapshot, targets, executor, signingPublicKeyPem } = options;
  const routes = [...snapshot.routesByModel.values()].flat();
  const routesById = new Map(routes.map((route) => [route.id, route]));
  const channelsWithRoutes = new Set(routes.map((route) => route.channel_id));
  const revisionsWithBoundRoutes = new Set(
    targets.flatMap((target) =>
      "channel_id" in target && channelsWithRoutes.has(target.channel_id)
        ? [target.provider_plugin_id]
        : [],
    ),
  );
  const revisions = new Map(snapshot.plugins);
  const drafts = new Map<string, PluginRecord>();
  const covered = new Set<string>();
  const selectedTargets = new Set<string>();
  const checkedParameterCases = new Set<
    NonNullable<PluginReleaseSample["parameter_cases"]>[number]
  >();
  const invalid = (message: string) => new GatewayError(422, "plugin_preflight_failed", message);

  async function getRevision(
    id: string,
    capability: PluginRecord["capability"],
  ): Promise<PluginRecord> {
    const plugin = snapshot.plugins.get(id) ?? drafts.get(id) ?? (await options.getPlugin(id));
    if (!plugin || plugin.capability !== capability || snapshot.revokedPlugins.has(id))
      throw invalid("Plugin revision is missing or incompatible");
    if (plugin.kind === "WASM") {
      const check = verifyPluginIntegrity(plugin, signingPublicKeyPem);
      if (!check.ok) {
        throw invalid(
          check.reason === "digest_mismatch"
            ? "Plugin digest does not match binary"
            : check.reason === "missing_bytes"
              ? "Plugin binary is missing"
              : "Plugin signature is invalid",
        );
      }
    }
    if (!plugin.enabled) drafts.set(id, plugin);
    revisions.set(id, { ...plugin, enabled: true });
    return plugin;
  }

  async function validateProvider(
    channel: ChannelRecord | null,
    revisionId: string,
  ): Promise<void> {
    const plugin = await getRevision(revisionId, "PROVIDER");
    const resolved = resolvePinnedProviderPlugin(revisionId, { plugins: revisions });
    if (!resolved) throw invalid("Provider configuration is unavailable");
    if (channel) validateAuthCredentials(resolved.config.auth, options.decrypt(channel));
    const consumers = channel ? routes.filter((route) => route.channel_id === channel.id) : [];
    const sample = options.samples[revisionId];
    const parameterCases =
      consumers.length || !revisionsWithBoundRoutes.has(revisionId)
        ? sample?.parameter_cases
        : undefined;
    const bindingOptions = consumers.length ? consumers : [null];
    for (const route of bindingOptions) {
      const operations: Operation[] =
        route?.operations ??
        (resolved.kind === "DECLARATIVE"
          ? [
              (Object.keys(resolved.config.endpoints).find(
                (name) => name !== "default",
              ) as Operation) ?? "chat",
            ]
          : ["chat"]);
      if (!route && parameterCases) {
        for (const { operation } of parameterCases) {
          if (!operations.includes(operation)) operations.push(operation);
        }
      }
      for (const operation of operations) {
        if (route && operation === "videos" && !supportsProviderTaskQuery(resolved.config)) {
          throw invalid("Video adapter does not query by task ID");
        }
        if (resolved.kind === "DECLARATIVE") {
          if (
            !declaresProviderOperation(
              resolved.config,
              operation,
              route?.adapter_overrides.path_override || channel?.adapter_config.path_override,
            )
          ) {
            throw invalid(`Provider does not declare an endpoint for ${operation}`);
          }
        } else if (!sample?.request) {
          throw invalid("A WASM provider release requires a request sample");
        }
        const usageRequired =
          route &&
          [route.billing_price_id, route.cost_version_id].some(
            (id) => snapshot.prices.get(id)?.basis === "PROVIDER_USAGE",
          );
        const outputBound = route
          ? snapshot.models.get(route.model_name)?.max_output_tokens
          : undefined;
        const clientBody =
          sample?.request ??
          (operation === "responses"
            ? { input: "plugin validation" }
            : operation === "gemini"
              ? { contents: [{ role: "user", parts: [{ text: "plugin validation" }] }] }
              : {
                  messages: [{ role: "user", content: "plugin validation" }],
                  ...(operation === "messages" && outputBound === undefined
                    ? { max_tokens: 16 }
                    : {}),
                });
        if (
          resolved.kind === "WASM" &&
          resolved.config.hooks.includes("adapt_response") &&
          !sample?.response
        ) {
          throw invalid("A WASM provider release requires a response sample");
        }
        const requestPolicy = sample?.request
          ? route?.request_policy
          : {
              conversion_mode: route?.request_policy.conversion_mode,
              upstream: route?.request_policy.upstream,
            };
        const previewOptions: Parameters<typeof previewProviderRequest>[0] = {
          provider: channel?.kind ?? plugin.name,
          providerPluginId: revisionId,
          baseUrl: channel?.base_url ?? "https://example.invalid",
          operation,
          upstreamModel: route?.upstream_model ?? "fixture",
          stream: false,
          clientBody,
          channelAdapterConfig: channel?.adapter_config ?? {},
          ...(route ? { routeAdapterOverrides: route.adapter_overrides } : {}),
          ...(outputBound !== undefined ? { outputBound } : {}),
          ...(requestPolicy ? { requestPolicy } : {}),
          snapshot: { ...snapshot, plugins: revisions },
          wasmExecutor: executor,
          ...(signingPublicKeyPem ? { signingPublicKeyPem } : {}),
        };
        const preview = await previewProviderRequest({
          ...previewOptions,
          ...(sample?.response
            ? { mockUpstreamResponse: { status: 200, body: sample.response } }
            : {}),
        });
        if (route && operation === "videos" && sample?.response) {
          const response = preview.decoded_response;
          if (!response || response.retry_kind || response.status < 200 || response.status >= 300) {
            throw invalid("The video response sample must represent an accepted task");
          }
          if (
            !extractUpstreamTaskId(response.body ?? {}, resolved.config.async_task_config ?? null)
          ) {
            throw invalid("The video response sample must contain a valid task ID");
          }
        }
        if (
          route &&
          resolved.kind === "DECLARATIVE" &&
          isConversationalOperation(operation) &&
          (operation === "gemini" || allowsStreamField(route.request_policy))
        ) {
          await previewProviderRequest({ ...previewOptions, stream: true });
        }
        for (const testCase of parameterCases ?? []) {
          if (
            testCase.operation !== operation ||
            (route && testCase.upstream_model && testCase.upstream_model !== route.upstream_model)
          )
            continue;
          if (
            route &&
            testCase.stream &&
            operation !== "gemini" &&
            !allowsStreamField(route.request_policy)
          ) {
            throw invalid("Parameter sample uses streaming on a route that does not allow it");
          }
          const example = await previewProviderRequest({
            ...previewOptions,
            upstreamModel: testCase.upstream_model ?? previewOptions.upstreamModel,
            clientBody: testCase.request,
            stream: testCase.stream,
            ...(route && { requestPolicy: route.request_policy }),
          });
          const actualAliases =
            example.parameter_compatibility?.aliases.map(({ source }) => source) ?? [];
          const dropped = example.parameter_compatibility?.dropped_fields ?? [];
          if (
            !matchesNameSet(actualAliases, testCase.expected_aliases) ||
            !matchesNameSet(dropped, testCase.expected_dropped_fields)
          ) {
            throw invalid(
              "Provider parameter sample did not match the expected aliases or dropped fields",
            );
          }
          checkedParameterCases.add(testCase);
        }
        if (
          resolved.kind === "WASM" &&
          usageRequired &&
          !preview.decoded_response?.extracted_usage
        ) {
          throw invalid("The response sample must establish metered usage");
        }
        if (resolved.kind === "WASM" && resolved.config.hooks.includes("adapt_stream_event")) {
          if (!sample?.event)
            throw invalid("A WASM provider release requires a terminal stream event sample");
          const result = await invokeWasmProviderStreamEvent({
            executor,
            plugin,
            config: resolved.config,
            ...(signingPublicKeyPem ? { signingPublicKeyPem } : {}),
            input: {
              operation,
              upstream_model: route?.upstream_model ?? "fixture",
              client_protocol: isConversationalOperation(operation) ? operation : null,
              event: sample.event.name,
              data: sample.event.data,
              state: "",
            },
          });
          if (result.done !== true || (usageRequired && !result.usage)) {
            throw invalid("The stream sample must produce a terminal event and required usage");
          }
          if (result.usage !== undefined) validateUsageObject(result.usage);
        }
      }
    }
  }

  async function validateContent(
    route: Pick<RouteRecord, "model_name" | "operations">,
    revisionId: string,
  ): Promise<void> {
    if (covered.has(revisionId)) return;
    const plugin = await getRevision(revisionId, "CONTENT");
    if (!plugin.enabled) {
      const sample = options.samples[revisionId];
      if (plugin.kind === "WEBHOOK") {
        validateContentDecision(sample?.webhook_reply);
      } else {
        if (!executor || !plugin.wasm_bytes || typeof sample?.text !== "string") {
          throw invalid("A draft content WASM revision requires a text sample and a WASM runtime");
        }
        const manifest = plugin.manifest as Partial<WasmPluginManifest>;
        const hooks = manifest.hooks ?? [
          "on_request",
          "on_response",
          "on_stream_chunk",
          "on_stream_end",
        ];
        executor.compile(revisionId, plugin.digest, plugin.wasm_bytes);
        for (const hook of hooks) {
          const input = Buffer.from(
            JSON.stringify({
              hook,
              request_id: "validation",
              billing_account_id: "validation",
              model: route.model_name,
              operation: route.operations[0],
              text: sample.text,
              final: hook !== "on_stream_chunk",
            }),
          );
          const response = await executor.invoke(revisionId, hook, input, {
            fuelBudget: manifest.fuel_budget ?? 2_000_000,
            maxMemoryBytes: manifest.max_memory_bytes ?? 32 * 1024 * 1024,
            compileTimeoutMs: 5000,
          });
          validateContentDecision(JSON.parse(Buffer.from(response).toString("utf8")));
        }
      }
    }
    covered.add(revisionId);
  }

  function validateContentDecision(result: Record<string, unknown> | undefined): void {
    if (result?.action === "PASS" || result?.action === "BLOCK") return;
    if (result?.action === "TRANSFORM" && typeof result.text === "string") return;
    throw invalid("Content sample must produce PASS, BLOCK, or TRANSFORM with text");
  }

  const changes: PluginReleaseChange[] = [];
  for (const target of targets) {
    const id =
      "channel_id" in target
        ? target.channel_id
        : "route_id" in target
          ? target.route_id
          : target.plugin_id;
    if (selectedTargets.has(id)) throw invalid("Duplicate release target");
    selectedTargets.add(id);
    if ("channel_id" in target) {
      const channel = snapshot.channels.get(id);
      if (!channel?.provider_plugin_id) throw invalid("Channel has no rollback revision");
      await validateProvider(channel, target.provider_plugin_id);
      changes.push({
        before: { channel_id: id, provider_plugin_id: channel.provider_plugin_id },
        after: target,
      });
    } else if ("route_id" in target) {
      const route = routesById.get(id);
      if (!route) throw invalid("Enabled route was not found");
      for (const step of target.plugin_pipeline) {
        if (step.enabled !== false) await validateContent(route, step.plugin_id);
      }
      changes.push({
        before: { route_id: id, plugin_pipeline: route.plugin_pipeline },
        after: target,
      });
    } else if (target.available) {
      const plugin = snapshot.plugins.get(id) ?? (await options.getPlugin(id));
      if (!plugin || snapshot.revokedPlugins.has(id))
        throw invalid("Plugin revision is missing or revoked");
      if (plugin.capability === "PROVIDER") await validateProvider(null, id);
      else if (plugin.capability === "TOKENIZER") {
        const revision = await getRevision(id, "TOKENIZER");
        if (!revision.enabled) {
          const samples = options.samples[id]?.tokenizer;
          if (
            !samples?.some((sample) => sample.scope === "completed") ||
            !samples.some((sample) => sample.scope === "interrupted")
          )
            throw invalid("A draft tokenizer needs samples for completion and interruption");
          const signal = AbortSignal.timeout(5000);
          for (const {
            scope,
            request,
            output_sequences,
            chat_finish_reasons,
            input_tokens,
            output_tokens,
          } of samples) {
            const body: unknown = JSON.parse(request);
            if (!body || typeof body !== "object" || Array.isArray(body))
              throw invalid("Tokenizer sample request must be a JSON object");
            const output = {
              output_sequences,
              ...(chat_finish_reasons ? { chat_finish_reasons } : {}),
            };
            for (const sampleInput of [{ request, ...output }, { request }, output]) {
              const counts = await invokeTokenizer(
                executor,
                revision,
                { scope, ...sampleInput },
                { signingKey: signingPublicKeyPem, signal },
              );
              if (
                ("request" in sampleInput && counts.input_tokens !== input_tokens) ||
                ("output_sequences" in sampleInput && counts.output_tokens !== output_tokens)
              )
                throw invalid("Tokenizer sample does not match expected counts");
            }
          }
        }
      } else await validateContent({ model_name: "fixture", operations: ["chat"] }, id);
      changes.push({ before: { plugin_id: id, available: plugin.enabled }, after: target });
    }
  }
  for (const sample of Object.values(options.samples)) {
    if (sample.parameter_cases?.some((testCase) => !checkedParameterCases.has(testCase))) {
      throw invalid("Parameter sample did not match a released Provider route or operation");
    }
  }
  return changes;
}

function matchesNameSet(actual: readonly string[], expected: readonly string[]) {
  return (
    actual.length === expected.length &&
    new Set(expected).size === expected.length &&
    expected.every((name) => actual.includes(name))
  );
}
