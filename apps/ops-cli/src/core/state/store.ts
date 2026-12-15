import { Database } from "bun:sqlite";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { withSqliteLock } from "@renxqoo/toolkit/core/store-local";
import type { ReleaseFlavor, ServiceComponent } from "../release/manifest.ts";

export type ComponentInstallState = {
  version: string;
  flavor: ReleaseFlavor;
  digest: string;
  releaseKey: string;
};

export type DeploymentGeneration = {
  id: number;
  version: string;
  flavor: ReleaseFlavor;
  releaseKey: string;
  status: "staged" | "committed" | "failed" | "uninstalled";
  gatewaySchema: number;
  consoleSchema: number;
  components: Partial<Record<ServiceComponent, ComponentInstallState>>;
  createdAt: string;
  note?: string;
};

export type OperationAuditEntry = {
  id: number;
  traceId: string;
  tool: string;
  channel: string;
  dryRun: boolean;
  ok: boolean;
  startedAt: string;
  durationMs: number;
  errorCategory?: string;
  errorSubtype?: string;
};

export type ManagedNode = {
  name: string;
  host: string;
  user: string;
  port: number;
  role: "all" | "gateway" | "worker" | "console";
  identityFile?: string;
  sudo: boolean;
  addedAt: string;
};

export type StgPaths = {
  optDir: string;
  etcDir: string;
  varDir: string;
  systemdDir: string;
  caddyConfigPath: string;
};

export function resolveStgPaths(overrides?: Partial<StgPaths>): StgPaths {
  const optDir = overrides?.optDir ?? process.env.STG_OPT_DIR ?? "/opt/stg";
  const etcDir = overrides?.etcDir ?? process.env.STG_ETC_DIR ?? "/etc/stg";
  const varDir = overrides?.varDir ?? process.env.STG_VAR_DIR ?? "/var/lib/stg";
  const systemdDir = overrides?.systemdDir ?? process.env.STG_SYSTEMD_DIR ?? "/etc/systemd/system";
  const caddyConfigPath =
    overrides?.caddyConfigPath ?? process.env.STG_CADDY_CONFIG_PATH ?? "/etc/caddy/Caddyfile";
  return { optDir, etcDir, varDir, systemdDir, caddyConfigPath };
}

export type DeploymentStore = {
  readonly dbPath: string;
  readonly lockDir: string;
  withHostLock<T>(operation: () => Promise<T>, signal?: AbortSignal): Promise<T>;
  recordGeneration(input: Omit<DeploymentGeneration, "id" | "createdAt">): DeploymentGeneration;
  updateGenerationStatus(id: number, status: DeploymentGeneration["status"], note?: string): void;
  recordUninstalled(note?: string): void;
  getCurrentGeneration(): DeploymentGeneration | null;
  getPreviousGeneration(): DeploymentGeneration | null;
  listGenerations(limit?: number): DeploymentGeneration[];
  recordAudit(entry: Omit<OperationAuditEntry, "id">): void;
  listAudit(limit?: number): OperationAuditEntry[];
  upsertNode(node: Omit<ManagedNode, "addedAt">): ManagedNode;
  removeNode(name: string): boolean;
  listNodes(): ManagedNode[];
  getNode(name: string): ManagedNode | null;
  close(): void;
};

type GenerationRow = {
  id: number;
  version: string;
  flavor: string;
  release_key: string;
  status: string;
  gateway_schema: number;
  console_schema: number;
  components_json: string;
  created_at: string;
  note: string | null;
};

type AuditRow = {
  id: number;
  trace_id: string;
  tool: string;
  channel: string;
  dry_run: number;
  ok: number;
  started_at: string;
  duration_ms: number;
  error_category: string | null;
  error_subtype: string | null;
};

type NodeRow = {
  name: string;
  host: string;
  user: string;
  port: number;
  role: string;
  identity_file: string | null;
  sudo: number;
  added_at: string;
};

function rowToGeneration(row: GenerationRow): DeploymentGeneration {
  return {
    id: row.id,
    version: row.version,
    flavor: row.flavor as ReleaseFlavor,
    releaseKey: row.release_key,
    status: row.status as DeploymentGeneration["status"],
    gatewaySchema: row.gateway_schema,
    consoleSchema: row.console_schema,
    components: JSON.parse(row.components_json) as Partial<
      Record<ServiceComponent, ComponentInstallState>
    >,
    createdAt: row.created_at,
    ...(row.note ? { note: row.note } : {}),
  };
}

function rowToAudit(row: AuditRow): OperationAuditEntry {
  return {
    id: row.id,
    traceId: row.trace_id,
    tool: row.tool,
    channel: row.channel,
    dryRun: row.dry_run === 1,
    ok: row.ok === 1,
    startedAt: row.started_at,
    durationMs: row.duration_ms,
    ...(row.error_category ? { errorCategory: row.error_category } : {}),
    ...(row.error_subtype ? { errorSubtype: row.error_subtype } : {}),
  };
}

function rowToNode(row: NodeRow): ManagedNode {
  return {
    name: row.name,
    host: row.host,
    user: row.user,
    port: row.port,
    role: row.role as ManagedNode["role"],
    ...(row.identity_file ? { identityFile: row.identity_file } : {}),
    sudo: row.sudo === 1,
    addedAt: row.added_at,
  };
}

export function createDeploymentStore(varDir: string): DeploymentStore {
  const dbPath = join(varDir, "state.sqlite");
  const lockDir = join(varDir, "locks");
  let db: Database | null = null;

  function openDb(createIfMissing: boolean): Database | null {
    if (db) return db;
    if (!createIfMissing && !existsSync(dbPath)) return null;
    mkdirSync(dirname(dbPath), { recursive: true });
    const instance = new Database(dbPath, { create: true });
    instance.run("PRAGMA journal_mode = WAL");
    instance.run("PRAGMA busy_timeout = 5000");
    instance.run(`
      CREATE TABLE IF NOT EXISTS deployment_generations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        version TEXT NOT NULL,
        flavor TEXT NOT NULL,
        release_key TEXT NOT NULL,
        status TEXT NOT NULL,
        gateway_schema INTEGER NOT NULL,
        console_schema INTEGER NOT NULL,
        components_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        note TEXT
      )
    `);
    instance.run(`
      CREATE TABLE IF NOT EXISTS operation_audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        trace_id TEXT NOT NULL,
        tool TEXT NOT NULL,
        channel TEXT NOT NULL,
        dry_run INTEGER NOT NULL,
        ok INTEGER NOT NULL,
        started_at TEXT NOT NULL,
        duration_ms REAL NOT NULL,
        error_category TEXT,
        error_subtype TEXT
      )
    `);
    instance.run(`
      CREATE TABLE IF NOT EXISTS managed_nodes (
        name TEXT PRIMARY KEY,
        host TEXT NOT NULL,
        user TEXT NOT NULL,
        port INTEGER NOT NULL,
        role TEXT NOT NULL,
        identity_file TEXT,
        sudo INTEGER NOT NULL,
        added_at TEXT NOT NULL
      )
    `);
    db = instance;
    return instance;
  }

  return {
    dbPath,
    lockDir,
    async withHostLock<T>(operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
      mkdirSync(lockDir, { recursive: true });
      return withSqliteLock(lockDir, "stg-host-mutation", operation, signal ? { signal } : {});
    },
    recordGeneration(input) {
      const conn = openDb(true)!;
      const createdAt = new Date().toISOString();
      const stmt = conn.query(`
        INSERT INTO deployment_generations
          (version, flavor, release_key, status, gateway_schema, console_schema, components_json, created_at, note)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const res = stmt.run(
        input.version,
        input.flavor,
        input.releaseKey,
        input.status,
        input.gatewaySchema,
        input.consoleSchema,
        JSON.stringify(input.components),
        createdAt,
        input.note ?? null,
      );
      return {
        id: Number(res.lastInsertRowid),
        createdAt,
        ...input,
      };
    },
    updateGenerationStatus(id, status, note) {
      const conn = openDb(true)!;
      conn
        .query(
          `UPDATE deployment_generations SET status = ?, note = COALESCE(?, note) WHERE id = ?`,
        )
        .run(status, note ?? null, id);
    },
    recordUninstalled(note = "uninstalled") {
      const conn = openDb(false);
      if (!conn) return;
      const createdAt = new Date().toISOString();
      conn
        .query(
          `
          INSERT INTO deployment_generations
            (version, flavor, release_key, status, gateway_schema, console_schema, components_json, created_at, note)
          VALUES ('0.0.0', 'aot', 'uninstalled', 'uninstalled', 0, 0, '{}', ?, ?)
        `,
        )
        .run(createdAt, note);
    },
    getCurrentGeneration() {
      const conn = openDb(false);
      if (!conn) return null;
      const row = conn
        .query<GenerationRow, []>(
          `SELECT * FROM deployment_generations WHERE status IN ('committed', 'uninstalled') ORDER BY id DESC LIMIT 1`,
        )
        .get();
      if (!row || row.status === "uninstalled") return null;
      return rowToGeneration(row);
    },
    getPreviousGeneration() {
      const conn = openDb(false);
      if (!conn) return null;
      const rows = conn
        .query<GenerationRow, []>(
          `SELECT * FROM deployment_generations WHERE status IN ('committed', 'uninstalled') ORDER BY id DESC`,
        )
        .all();
      const first = rows[0];
      if (!first || first.status === "uninstalled") return null;
      const currentKey = `${first.release_key}|${first.components_json}`;
      for (let i = 1; i < rows.length; i++) {
        const candidate = rows[i]!;
        if (candidate.status === "uninstalled") return null;
        if (`${candidate.release_key}|${candidate.components_json}` !== currentKey) {
          return rowToGeneration(candidate);
        }
      }
      return null;
    },
    listGenerations(limit = 30) {
      const conn = openDb(false);
      if (!conn) return [];
      const rows = conn
        .query<GenerationRow, [number]>(
          `SELECT * FROM deployment_generations ORDER BY id DESC LIMIT ?`,
        )
        .all(limit);
      return rows.map(rowToGeneration);
    },
    recordAudit(entry) {
      const conn = openDb(true)!;
      conn
        .query(
          `
        INSERT INTO operation_audit
          (trace_id, tool, channel, dry_run, ok, started_at, duration_ms, error_category, error_subtype)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
        )
        .run(
          entry.traceId,
          entry.tool,
          entry.channel,
          entry.dryRun ? 1 : 0,
          entry.ok ? 1 : 0,
          entry.startedAt,
          entry.durationMs,
          entry.errorCategory ?? null,
          entry.errorSubtype ?? null,
        );
    },
    listAudit(limit = 50) {
      const conn = openDb(false);
      if (!conn) return [];
      const rows = conn
        .query<AuditRow, [number]>(`SELECT * FROM operation_audit ORDER BY id DESC LIMIT ?`)
        .all(limit);
      return rows.map(rowToAudit);
    },
    upsertNode(node) {
      const conn = openDb(true)!;
      const addedAt = new Date().toISOString();
      conn
        .query(
          `
        INSERT INTO managed_nodes (name, host, user, port, role, identity_file, sudo, added_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(name) DO UPDATE SET
          host = excluded.host,
          user = excluded.user,
          port = excluded.port,
          role = excluded.role,
          identity_file = excluded.identity_file,
          sudo = excluded.sudo
      `,
        )
        .run(
          node.name,
          node.host,
          node.user,
          node.port,
          node.role,
          node.identityFile ?? null,
          node.sudo ? 1 : 0,
          addedAt,
        );
      return { ...node, addedAt };
    },
    removeNode(name) {
      const conn = openDb(false);
      if (!conn) return false;
      const res = conn.query(`DELETE FROM managed_nodes WHERE name = ?`).run(name);
      return res.changes > 0;
    },
    listNodes() {
      const conn = openDb(false);
      if (!conn) return [];
      const rows = conn.query<NodeRow, []>(`SELECT * FROM managed_nodes ORDER BY name ASC`).all();
      return rows.map(rowToNode);
    },
    getNode(name) {
      const conn = openDb(false);
      if (!conn) return null;
      const row = conn
        .query<NodeRow, [string]>(`SELECT * FROM managed_nodes WHERE name = ?`)
        .get(name);
      return row ? rowToNode(row) : null;
    },
    close() {
      db?.close();
      db = null;
    },
  };
}
