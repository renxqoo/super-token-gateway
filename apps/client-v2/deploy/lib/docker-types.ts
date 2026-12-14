import type { ProductionConfig } from './config';

export type DockerRun = (command: string[]) => Promise<string>;

export interface DockerPaths {
  root: string;
  config: string;
  env: string;
  lock: string;
  state: string;
  unit: string;
  timer: string;
}

export interface DockerContext {
  paths: DockerPaths;
  run: DockerRun;
  config: () => Promise<ProductionConfig>;
  health: (config: ProductionConfig) => Promise<void>;
  delay: (milliseconds: number) => Promise<void>;
  now: () => number;
  bun: string;
}

export interface DockerManifest {
  kind: 'docker';
  id: string;
  commit: string;
  builtAt: string;
  platform: 'linux';
  arch: 'x64';
  nodeMajor: number;
  nodeVersion: string;
  image: string;
  imageId: string;
  configId: string;
  imageSha256: string;
}

export interface DockerState {
  id: string;
  running: boolean;
  health: string;
  imageId: string;
}

export const dockerPaths: DockerPaths = {
  root: '/opt/oneaster-client/docker',
  config: '/etc/oneaster-client',
  env: '/etc/oneaster-client/docker.env',
  lock: '/run/oneaster-client-deploy.lock',
  state: '/var/lib/oneaster-client-docker/watch.json',
  unit: '/etc/systemd/system/oneaster-client-docker-watch.service',
  timer: '/etc/systemd/system/oneaster-client-docker-watch.timer',
};
