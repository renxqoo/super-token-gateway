import { parseAsyncTaskUuid, reconcileAsyncTaskRefund } from "@gateway/billing";
import { GatewayError, publicInferencePaths } from "@gateway/contracts";
import type { AsyncTaskStatus } from "@gateway/db";
import type { Hono } from "hono";
import type { GatewayHonoEnv } from "./app.ts";
import {
  findVideoTaskForKey,
  listVideoTasksForKey,
  loadAsyncTaskById,
  markVideoTaskUserCancelled,
} from "./async-tasks-queries.ts";
import { formatPublicAsyncTask } from "./async-tasks-store.ts";
import {
  createAsyncTaskPoller,
  maybeCalibrateSucceededAsyncTask,
  sendBestEffortUpstreamCancel,
} from "./async-tasks-upstream.ts";
import type { GatewayDeps } from "./inference/types.ts";
import { authenticateAndGuardClient, formatErrorResponse } from "./proxy.ts";

const VALID_STATUSES = new Set<AsyncTaskStatus>([
  "QUEUED",
  "PROCESSING",
  "SUCCEEDED",
  "FAILED",
  "CANCELLED",
]);

export function registerAsyncTaskRoutes(app: Hono<GatewayHonoEnv>, deps: GatewayDeps): void {
  const { db } = deps;
  const videosPath = publicInferencePaths.videos;
  const poller = createAsyncTaskPoller(deps);

  app.get(videosPath, async (c) => {
    const requestId = crypto.randomUUID();
    try {
      const { apiKey } = await authenticateAndGuardClient({
        deps,
        request: c.req.raw,
        peerIp: c.env?.peerIp,
        checkRevocationNow: true,
      });
      const rawStatus = c.req.query("status")?.trim();
      const statusFilter = rawStatus ? (rawStatus.toUpperCase() as AsyncTaskStatus) : null;
      if (statusFilter && !VALID_STATUSES.has(statusFilter)) {
        throw new GatewayError(400, "invalid_request", `Invalid async task status: ${rawStatus}`);
      }
      const modelFilter = c.req.query("model")?.trim() || null;
      const rawLimit = Number(c.req.query("limit") ?? "20");
      const limit = Number.isFinite(rawLimit)
        ? Math.min(100, Math.max(1, Math.trunc(rawLimit)))
        : 20;
      const rawOffset = Number(c.req.query("offset") ?? "0");
      const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.trunc(rawOffset)) : 0;

      if (apiKey.allowedModels !== null && apiKey.allowedModels.length === 0) {
        return c.json({ object: "list", data: [], total: 0 });
      }

      const { items, total } = await listVideoTasksForKey({
        db,
        apiKey,
        statusFilter,
        modelFilter,
        limit,
        offset,
      });

      return c.json({
        object: "list",
        data: items.map((task) => formatPublicAsyncTask(task)),
        total,
      });
    } catch (error) {
      return formatErrorResponse("videos", error, requestId);
    }
  });

  app.get(`${videosPath}/:taskId`, async (c) => {
    const requestId = crypto.randomUUID();
    try {
      const { apiKey } = await authenticateAndGuardClient({
        deps,
        request: c.req.raw,
        peerIp: c.env?.peerIp,
        checkRevocationNow: true,
      });
      const taskUuid = parseAsyncTaskUuid(c.req.param("taskId"));
      if (!taskUuid) {
        throw new GatewayError(404, "not_found", "Async task not found");
      }
      const task = await findVideoTaskForKey(db, taskUuid, apiKey);
      if (!task) {
        throw new GatewayError(404, "not_found", "Async task not found");
      }
      if (apiKey.allowedModels !== null && !apiKey.allowedModels.includes(task.model_public_id)) {
        throw new GatewayError(404, "not_found", "Async task not found");
      }

      if (task.status === "QUEUED" || task.status === "PROCESSING") {
        const updated = await poller.poll(task);
        return c.json(formatPublicAsyncTask(updated));
      }
      if (task.status === "FAILED" && task.refund_eligibility === "PENDING") {
        const reconciled = await reconcileAsyncTaskRefund(deps.db, deps.quotaGuard, task.id);
        return c.json(formatPublicAsyncTask(reconciled ? reconciled.task : task));
      }
      if (
        task.status === "SUCCEEDED" &&
        task.charge_id &&
        task.result_json &&
        typeof task.result_json === "object" &&
        !("billing_calibration" in task.result_json)
      ) {
        const nowIso = new Date(deps.nowMs()).toISOString();
        await maybeCalibrateSucceededAsyncTask(deps, task, task.result_json, nowIso).catch(
          (error) => {
            console.error(
              JSON.stringify({
                service: "gateway",
                event: "async_task_calibration_failed",
                task_id: task.id,
                error: error instanceof Error ? error.message : String(error),
              }),
            );
          },
        );
        const refreshed = await loadAsyncTaskById(db, task.id);
        return c.json(formatPublicAsyncTask(refreshed ?? task));
      }
      return c.json(formatPublicAsyncTask(task));
    } catch (error) {
      return formatErrorResponse("videos", error, requestId);
    }
  });

  app.post(`${videosPath}/:taskId/cancel`, async (c) => {
    const requestId = crypto.randomUUID();
    try {
      const { apiKey } = await authenticateAndGuardClient({
        deps,
        request: c.req.raw,
        peerIp: c.env?.peerIp,
        checkRevocationNow: true,
      });
      const taskUuid = parseAsyncTaskUuid(c.req.param("taskId"));
      if (!taskUuid) {
        throw new GatewayError(404, "not_found", "Async task not found");
      }
      const existing = await findVideoTaskForKey(db, taskUuid, apiKey);
      if (!existing) {
        throw new GatewayError(404, "not_found", "Async task not found");
      }
      if (
        apiKey.allowedModels !== null &&
        !apiKey.allowedModels.includes(existing.model_public_id)
      ) {
        throw new GatewayError(404, "not_found", "Async task not found");
      }

      if (existing.status === "QUEUED" || existing.status === "PROCESSING") {
        const nowIso = new Date(deps.nowMs()).toISOString();
        const cancelled = await markVideoTaskUserCancelled(
          db,
          existing.id,
          apiKey.organizationId,
          nowIso,
        );
        if (cancelled) {
          await sendBestEffortUpstreamCancel(deps, cancelled, c.req.raw.signal);
          return c.json(formatPublicAsyncTask(cancelled));
        }
        const latest = await loadAsyncTaskById(db, existing.id);
        return c.json(formatPublicAsyncTask(latest ?? existing));
      }

      return c.json(formatPublicAsyncTask(existing));
    } catch (error) {
      return formatErrorResponse("videos", error, requestId);
    }
  });
}
