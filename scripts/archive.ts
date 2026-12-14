import { runGatewayArchive } from "../apps/gateway/src/cli-tools.ts";

await runGatewayArchive(Bun.argv.slice(2));
