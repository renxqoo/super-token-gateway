import type { AnyLocalTool } from "@renxqoo/toolkit/core/tool-contract";
import { createConfigTools } from "./config.ts";
import { createDataTools } from "./data.ts";
import { createDeployTools } from "./deploy.ts";
import type { ToolContextFactory } from "./deploy-relay.ts";
import { createOpsTools } from "./ops.ts";

export function createAllStgTools(factory: ToolContextFactory): AnyLocalTool[] {
  return [
    ...createDeployTools(factory),
    ...createConfigTools(factory),
    ...createOpsTools(factory),
    ...createDataTools(factory),
  ];
}
