import { createInterface } from "node:readline/promises";

export type SelectOption<T extends string = string> = {
  label: string;
  value: T;
  hint?: string;
};

export async function promptInput(question: string, defaultValue?: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const suffix = defaultValue ? ` [${defaultValue}]` : "";
    const answer = (await rl.question(`${question}${suffix}: `)).trim();
    return answer || defaultValue || "";
  } finally {
    rl.close();
  }
}

export async function promptPassword(question: string): Promise<string> {
  if (!process.stdin.isTTY) {
    return promptInput(question);
  }
  return new Promise((resolveDone, rejectDone) => {
    const stdin = process.stdin;
    const stdout = process.stdout;
    stdout.write(`${question}: `);
    let value = "";
    const wasRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();
    const onData = (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      for (const ch of text) {
        if (ch === "\u0003") {
          cleanup();
          stdout.write("\n");
          rejectDone(new Error("Cancelled by user"));
          return;
        }
        if (ch === "\r" || ch === "\n") {
          cleanup();
          stdout.write("\n");
          resolveDone(value);
          return;
        }
        if (ch === "\u007f" || ch === "\b") {
          if (value.length > 0) {
            value = value.slice(0, -1);
            stdout.write("\b \b");
          }
          continue;
        }
        value += ch;
        stdout.write("*");
      }
    };
    const cleanup = () => {
      stdin.off("data", onData);
      stdin.setRawMode(Boolean(wasRaw));
      stdin.pause();
    };
    stdin.on("data", onData);
  });
}

export async function promptConfirm(question: string, defaultYes = true): Promise<boolean> {
  const hint = defaultYes ? "[Y/n]" : "[y/N]";
  const answer = (await promptInput(`${question} ${hint}`)).toLowerCase();
  if (!answer) return defaultYes;
  return answer === "y" || answer === "yes";
}

export async function promptSelect<T extends string>(
  title: string,
  options: readonly SelectOption<T>[],
  defaultIndex = 0,
): Promise<T> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    return options[defaultIndex]?.value ?? options[0]!.value;
  }
  const stdout = process.stdout;
  const stdin = process.stdin;
  let index = Math.max(0, Math.min(defaultIndex, options.length - 1));

  const render = (first: boolean) => {
    if (!first) {
      stdout.write(`\x1b[${options.length + 1}A`);
    }
    stdout.write(`\x1b[2K${title}\n`);
    for (let i = 0; i < options.length; i++) {
      const opt = options[i]!;
      const pointer = i === index ? "\x1b[36m❯\x1b[0m" : " ";
      const label = i === index ? `\x1b[1m${opt.label}\x1b[0m` : opt.label;
      const hint = opt.hint ? ` \x1b[2m(${opt.hint})\x1b[0m` : "";
      stdout.write(`\x1b[2K  ${pointer} ${label}${hint}\n`);
    }
  };

  return new Promise((resolveDone, rejectDone) => {
    const wasRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();
    render(true);

    const onData = (chunk: Buffer) => {
      const key = chunk.toString("utf8");
      if (key === "\u0003") {
        cleanup();
        rejectDone(new Error("Cancelled by user"));
        return;
      }
      if (key === "\r" || key === "\n") {
        cleanup();
        resolveDone(options[index]!.value);
        return;
      }
      if (key === "\x1b[A" || key === "k") {
        index = (index - 1 + options.length) % options.length;
        render(false);
      } else if (key === "\x1b[B" || key === "j") {
        index = (index + 1) % options.length;
        render(false);
      }
    };

    const cleanup = () => {
      stdin.off("data", onData);
      stdin.setRawMode(Boolean(wasRaw));
      stdin.pause();
    };
    stdin.on("data", onData);
  });
}

export async function promptMultiSelect<T extends string>(
  title: string,
  options: readonly SelectOption<T>[],
  defaultSelected: readonly T[],
): Promise<T[]> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    return [...defaultSelected];
  }
  const stdout = process.stdout;
  const stdin = process.stdin;
  const selected = new Set<T>(defaultSelected);
  let index = 0;

  const render = (first: boolean) => {
    if (!first) {
      stdout.write(`\x1b[${options.length + 1}A`);
    }
    stdout.write(`\x1b[2K${title} (Space 切换, Enter 确认)\n`);
    for (let i = 0; i < options.length; i++) {
      const opt = options[i]!;
      const pointer = i === index ? "\x1b[36m❯\x1b[0m" : " ";
      const box = selected.has(opt.value) ? "\x1b[32m☑\x1b[0m" : "☐";
      stdout.write(`\x1b[2K  ${pointer} ${box} ${opt.label}\n`);
    }
  };

  return new Promise((resolveDone, rejectDone) => {
    const wasRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();
    render(true);

    const onData = (chunk: Buffer) => {
      const key = chunk.toString("utf8");
      if (key === "\u0003") {
        cleanup();
        rejectDone(new Error("Cancelled by user"));
        return;
      }
      if (key === "\r" || key === "\n") {
        cleanup();
        resolveDone(options.filter((o) => selected.has(o.value)).map((o) => o.value));
        return;
      }
      if (key === " ") {
        const cur = options[index]!.value;
        if (selected.has(cur)) selected.delete(cur);
        else selected.add(cur);
        render(false);
      } else if (key === "\x1b[A" || key === "k") {
        index = (index - 1 + options.length) % options.length;
        render(false);
      } else if (key === "\x1b[B" || key === "j") {
        index = (index + 1) % options.length;
        render(false);
      }
    };

    const cleanup = () => {
      stdin.off("data", onData);
      stdin.setRawMode(Boolean(wasRaw));
      stdin.pause();
    };
    stdin.on("data", onData);
  });
}
