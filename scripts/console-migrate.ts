import { runConsoleMigrate } from "../apps/console-api/src/cli-tools.ts";

await runConsoleMigrate(Bun.argv.slice(2));
