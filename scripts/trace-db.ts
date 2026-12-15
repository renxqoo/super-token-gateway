import { runTraceDb } from "../apps/gateway/src/cli-tools.ts";

await runTraceDb(process.argv.slice(2));
