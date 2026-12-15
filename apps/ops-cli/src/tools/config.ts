import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { defineTool } from "@renxqoo/toolkit";
import type { AnyLocalTool } from "@renxqoo/toolkit/core/tool-contract";
import * as z from "zod";
import {
  computeConfigDiff,
  configFilePath,
  listConfigHistory,
  loadConfig,
  loadConfigAndSecrets,
  saveConfig,
  setConfigKeyOnObject,
  validateConfigObject,
} from "../core/config/manager.ts";
import {
  listSecretSummaries,
  loadSecrets,
  setSecretValue,
  validateConfigAndSecretsCompatibility,
} from "../core/config/secrets.ts";
import { parseYaml } from "../core/config/yaml.ts";
import { validationError } from "../core/errors.ts";
import { detectHostPlatform } from "../core/release/manifest.ts";
import { applyClusterConfig, rollbackClusterConfig } from "../core/services/recovery.ts";
import type { ToolContextFactory } from "./deploy-relay.ts";

export function createConfigTools(factory: ToolContextFactory): AnyLocalTool[] {
  const { deps } = factory;

  const showTool = defineTool({
    name: "config.show",
    group: "config",
    description: "Display current /etc/stg/config.yaml without exposing secret values",
    requireAuth: false,
    policy: { mode: "read" },
    async run() {
      const config = await loadConfig(deps.paths.etcDir);
      return { data: { path: configFilePath(deps.paths.etcDir), config } };
    },
  });

  const setTool = defineTool({
    name: "config.set",
    group: "config",
    description: "Update a single dotted configuration key in /etc/stg/config.yaml",
    requireAuth: false,
    input: z.object({
      key: z.string().min(1),
      value: z.string(),
    }),
    positionalArgs: ["key", "value"],
    policy: { mode: "write", confirmation: "none", dryRun: true },
    async dryRunPreview(_ctx, input) {
      const current = await loadConfig(deps.paths.etcDir);
      const updated = setConfigKeyOnObject(current, input.key, input.value);
      return {
        data: {
          key: input.key,
          before: updated.previousValue ?? null,
          after: updated.nextValue ?? null,
        },
      };
    },
    async run(_ctx, input) {
      return deps.store.withHostLock(async () => {
        const current = await loadConfig(deps.paths.etcDir);
        const updated = setConfigKeyOnObject(current, input.key, input.value);
        const saved = await saveConfig(deps.host, deps.paths.etcDir, updated.next);
        return {
          data: {
            key: input.key,
            before: updated.previousValue ?? null,
            after: updated.nextValue ?? null,
            path: saved.path,
            applied: false,
            nextStep: "Run `stg config diff` and `stg config apply` to apply this change",
          },
        };
      });
    },
  });

  const unsetTool = defineTool({
    name: "config.unset",
    group: "config",
    description: "Remove an optional dotted configuration key from /etc/stg/config.yaml",
    requireAuth: false,
    input: z.object({
      key: z.string().min(1),
    }),
    positionalArgs: ["key"],
    policy: { mode: "write", confirmation: "none", dryRun: true },
    async dryRunPreview(_ctx, input) {
      const current = await loadConfig(deps.paths.etcDir);
      const updated = setConfigKeyOnObject(current, input.key, "null");
      return {
        data: {
          key: input.key,
          before: updated.previousValue ?? null,
          after: updated.nextValue ?? null,
        },
      };
    },
    async run(_ctx, input) {
      return deps.store.withHostLock(async () => {
        const current = await loadConfig(deps.paths.etcDir);
        const updated = setConfigKeyOnObject(current, input.key, "null");
        const saved = await saveConfig(deps.host, deps.paths.etcDir, updated.next);
        return {
          data: {
            key: input.key,
            before: updated.previousValue ?? null,
            after: updated.nextValue ?? null,
            path: saved.path,
            applied: false,
            nextStep: "Run `stg config diff` and `stg config apply` to apply this change",
          },
        };
      });
    },
  });

  const validateTool = defineTool({
    name: "config.validate",
    group: "config",
    description:
      "Validate /etc/stg/config.yaml, production guardrails, port conflicts, and secret store",
    requireAuth: false,
    policy: { mode: "read" },
    async run() {
      const path = configFilePath(deps.paths.etcDir);
      if (!existsSync(path)) {
        return {
          data: {
            valid: false,
            path,
            issues: [{ path: "config.yaml", message: `File not found at ${path}` }],
            secretsValid: false,
          },
        };
      }
      let raw: unknown;
      try {
        raw = parseYaml(await readFile(path, "utf8"));
      } catch (error) {
        return {
          data: {
            valid: false,
            path,
            issues: [
              {
                path: "config.yaml",
                message: error instanceof Error ? error.message : String(error),
              },
            ],
            secretsValid: false,
          },
        };
      }
      const checked = validateConfigObject(raw);
      const issues = [...checked.issues];
      let secretsValid = true;
      let secretsError: string | undefined;
      try {
        const secrets = await loadSecrets(deps.paths.etcDir);
        if (checked.valid && checked.config) {
          issues.push(...validateConfigAndSecretsCompatibility(checked.config, secrets));
        }
      } catch (error) {
        secretsValid = false;
        secretsError = error instanceof Error ? error.message : String(error);
      }
      return {
        data: {
          valid: checked.valid && secretsValid && issues.length === 0,
          path,
          issues,
          secretsValid,
          ...(secretsError ? { secretsError } : {}),
        },
      };
    },
  });

  const diffTool = defineTool({
    name: "config.diff",
    group: "config",
    description: "Show pending configuration changes and impacted services before applying",
    requireAuth: false,
    policy: { mode: "read" },
    async run() {
      const { config, secrets } = await loadConfigAndSecrets(deps.paths.etcDir);
      const { diff } = await computeConfigDiff({
        paths: deps.paths,
        desiredConfig: config,
        secrets,
        targetPlatform: deps.platform ?? detectHostPlatform(),
      });
      return { data: diff };
    },
  });

  const applyTool = defineTool({
    name: "config.apply",
    group: "config",
    description:
      "Render runtime files from config.yaml and selectively reload or rolling-restart impacted services",
    requireAuth: false,
    policy: { mode: "write", confirmation: "required", dryRun: true },
    async dryRunPreview() {
      const { config, secrets } = await loadConfigAndSecrets(deps.paths.etcDir);
      const { diff } = await computeConfigDiff({
        paths: deps.paths,
        desiredConfig: config,
        secrets,
        targetPlatform: deps.platform ?? detectHostPlatform(),
      });
      return { data: diff };
    },
    async run() {
      const res = await applyClusterConfig({ deps });
      return { data: res };
    },
  });

  const historyTool = defineTool({
    name: "config.history",
    group: "config",
    description: "List historical configuration snapshots saved before each apply",
    requireAuth: false,
    policy: { mode: "read" },
    async run() {
      const revisions = await listConfigHistory(deps.paths.etcDir);
      return { data: { revisions } };
    },
  });

  const rollbackTool = defineTool({
    name: "config.rollback",
    group: "config",
    description: "Restore a previous configuration snapshot and apply it",
    requireAuth: false,
    input: z.object({
      revision: z.string().min(1).optional(),
    }),
    positionalArgs: ["revision"],
    policy: { mode: "write", confirmation: "required", dryRun: true },
    async dryRunPreview(_ctx, input) {
      const history = await listConfigHistory(deps.paths.etcDir);
      const target = input.revision
        ? history.find((h) => h.revision === input.revision)
        : history[0];
      return {
        data: {
          targetRevision: target?.revision ?? null,
          availableRevisions: history.map((h) => h.revision),
        },
      };
    },
    async run(_ctx, input) {
      const res = await rollbackClusterConfig({
        deps,
        ...(input.revision ? { revision: input.revision } : {}),
      });
      return { data: res };
    },
  });

  const secretSetTool = defineTool({
    name: "secret.set",
    group: "secret",
    description: "Securely store or rotate a managed secret in /etc/stg/secrets/",
    requireAuth: false,
    input: z.object({
      key: z.string().min(1),
      value: z.string().min(1).optional(),
      valueFile: z.string().min(1).optional(),
      allowDestructiveRotation: z.boolean().optional(),
    }),
    positionalArgs: ["key"],
    policy: {
      mode: "write",
      confirmation: "required",
      dryRun: true,
      sensitiveFields: ["/value"],
    },
    async dryRunPreview(_ctx, input) {
      return {
        data: {
          key: input.key,
          source: input.valueFile ? "file" : "inline",
          allowDestructiveRotation: Boolean(input.allowDestructiveRotation),
        },
      };
    },
    async run(_ctx, input) {
      return deps.store.withHostLock(async () => {
        let secretVal = input.value;
        if (input.valueFile) {
          secretVal = (await readFile(input.valueFile, "utf8")).trim();
        }
        if (!secretVal) {
          throw validationError(
            "missing_secret_value",
            "Provide --value or --value-file for secret.set",
            undefined,
            "value",
          );
        }
        const installed = deps.store.getCurrentGeneration() !== null;
        const res = await setSecretValue({
          etcDir: deps.paths.etcDir,
          key: input.key,
          value: secretVal,
          installed,
          ...(input.allowDestructiveRotation !== undefined
            ? { allowDestructiveRotation: input.allowDestructiveRotation }
            : {}),
        });
        return {
          data: {
            ...res,
            nextStep: "Run `stg config apply` to propagate updated credentials to running services",
          },
        };
      });
    },
  });

  const secretListTool = defineTool({
    name: "secret.list",
    group: "secret",
    description: "List managed secret keys, immutability flags, and truncated SHA-256 fingerprints",
    requireAuth: false,
    policy: { mode: "read" },
    async run() {
      const secrets = await loadSecrets(deps.paths.etcDir);
      return { data: { secrets: listSecretSummaries(secrets) } };
    },
  });

  return [
    showTool,
    setTool,
    unsetTool,
    validateTool,
    diffTool,
    applyTool,
    historyTool,
    rollbackTool,
    secretSetTool,
    secretListTool,
  ];
}
