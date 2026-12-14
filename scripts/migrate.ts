import { runGatewayMigrate } from "../apps/gateway/src/cli-tools.ts";

await runGatewayMigrate(Bun.argv.slice(2));
