import type { createStgRuntime } from "@gateway/ops-cli";
type CliIo = NonNullable<Parameters<ReturnType<typeof createStgRuntime>["cli"]["execute"]>[1]>;
export function createMemoryIo(isTTY = false): { io: CliIo; stdout(): string; stderr(): string } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: {
      stdout: { write: (chunk) => out.push(chunk), isTTY },
      stderr: { write: (chunk) => err.push(chunk), isTTY },
      stdin: { isTTY, readAll: async () => "" },
    },
    stdout: () => out.join(""),
    stderr: () => err.join(""),
  };
}
