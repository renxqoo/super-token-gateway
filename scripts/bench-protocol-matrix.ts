const protocols = ["chat", "responses", "messages", "gemini"] as const;

export function protocolSample(n: number, probe: boolean) {
  const h = Math.imul(n + 17, 2654435761) >>> 0;
  const slot = probe ? h & 15 : (h + Math.floor(n / 16) + Math.floor(n / 2048)) & 15;
  const profile = (h >>> 9) % 100;
  const p = probe
    ? Math.floor(n / 32) % 6
    : profile < 33
      ? 0
      : profile < 62
        ? 1
        : profile < 81
          ? 2
          : profile < 90
            ? 3
            : profile < 93
              ? 4
              : 5;
  const stream = probe ? Math.floor(n / 16) % 2 === 1 : (h >>> 4) % 10 < 7;
  const user = probe
    ? n < 192
      ? (n * 7919) % 100000
      : 100000 + Math.floor(n / 192) - 1
    : n % 8 === 7
      ? 100000 + (Math.floor(n / 8) % 2)
      : ((n - Math.floor(n / 8)) * 7919) % 100000;
  return { client: protocols[slot % 4]!, up: protocols[Math.floor(slot / 4)]!, p, stream, user };
}
