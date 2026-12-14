import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

export function matchCoveragePaths(patterns: string[], paths: string[]): string[][] {
  const output = execFileSync(
    process.execPath,
    [
      '--eval',
      `
    import picomatch from 'picomatch';
    const { patterns, paths } = await Bun.stdin.json();
    console.log(JSON.stringify(patterns.map(pattern => {
      const matches = picomatch(pattern);
      return paths.filter(path => matches(path));
    })));
  `,
    ],
    {
      cwd: resolve('.'),
      input: JSON.stringify({ patterns, paths }),
      encoding: 'utf8',
    },
  );
  return JSON.parse(output);
}
