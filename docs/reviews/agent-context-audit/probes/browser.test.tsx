import { adminServer, testSession } from "@/test-utils/admin-server";
import { renderApp } from "@/test-utils/render-app";
import { beforeEach, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { useAuthStore } from "@/stores/auth-store";

vi.mock("@/api/client", async () => {
  const { http } = await import("@/test-utils/admin-server");
  return { http };
});

beforeEach(() => {
  adminServer.reset();
  useAuthStore.getState().setSession(testSession);
});

it.each([
  { method: "GET", status: 404, ok: false, title: "上游可达" },
  { method: "GET", status: 405, ok: false, title: "上游可达" },
  { method: "POST", status: 404, ok: false, title: "渠道存在异常" },
  { method: "GET", status: 200, ok: true, title: "渠道检查通过" },
])("browser $method $status", async ({ method, status, ok, title }) => {
  const channelId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const channelName = "DeepSeek Anthropic";
  adminServer.on("GET /channels", () => ({
    body: {
      items: [
        {
          id: channelId,
          accountId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
          name: channelName,
          kind: "deepseek",
          baseUrl: "https://api.deepseek.com/anthropic",
          rpm: 60,
          concurrency: 4,
          enabled: true,
          syncStatus: "SYNCED",
        },
      ],
      limit: 20,
      offset: 0,
    },
  }));
  adminServer.on("GET /upstream-accounts", () => ({ body: { items: [] } }));
  adminServer.on("GET /channels/health", () => ({ body: { channels: [] } }));
  adminServer.on(`POST /channels/${channelId}/test`, () => ({
    body: {
      channel_id: channelId,
      channel_name: channelName,
      enabled: true,
      sync_status: "SYNCED",
      mode: "live",
      ok,
      health: null,
      probe: {
        ok,
        reachable: true,
        http_status: status,
        probe_method: method,
        probe_path: "/models",
      },
      preview: {},
    },
  }));

  const { screen } = await renderApp("/channels");
  await userEvent.click(screen.getByRole("button", { name: "更多操作" }));
  await userEvent.click(screen.getByRole("menuitem", { name: "测试连接" }));
  const alert = screen.getByRole("dialog").getByRole("alert");
  await expect.element(alert).toHaveTextContent(title);
  await expect.element(alert).toHaveTextContent(`探测 HTTP ${status}`);
});
