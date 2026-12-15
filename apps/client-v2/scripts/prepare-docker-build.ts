import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { stageDockerBuild } from './lib/release-files';

const root = process.cwd();
const nodeVersion = execFileSync('node', ['-p', 'process.versions.node'], {
  encoding: 'utf8',
}).trim();
await stageDockerBuild(root, join(root, 'output'), nodeVersion);
