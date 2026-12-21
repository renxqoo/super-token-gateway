import { pgBin } from "./bench-prod-runtime.ts";

async function main(): Promise<void> {
  console.log(
    JSON.stringify({
      status: "placeholder",
      suite: "v6-bench-prod",
      pgBin,
    }),
  );
}

if (import.meta.main) {
  await main();
}
