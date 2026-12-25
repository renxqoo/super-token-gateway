import { GatewayError, updateOrgMemberInputSchema, type OrgMemberView } from "@gateway/contracts";
import type { Hono } from "hono";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import { getClientIp, parseJsonBody, requireUuid, TS_ISO_FMT } from "../http.ts";
import {
  countOtherActiveOwners,
  executeOrgMemberRemovalInTx,
  lockOrgKindAndMembersInTx,
  persistOrgMemberUpdateInTx,
} from "../lib/org-members.ts";
import { createSessionMiddleware } from "../security.ts";
import { requireOrgMember } from "./client-orgs.ts";

export function registerClientOrgMemberRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireClient = createSessionMiddleware(deps.db, deps.config, "client");

  app.get("/api/v1/orgs/:orgId/members", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);
    const rows = await deps.db<OrgMemberView[]>`
      SELECT
        m.organization_id,
        m.user_id,
        m.role,
        m.suspended,
        u.email,
        u.name,
        to_char(m.created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
      FROM public.org_members m
      JOIN public.users u ON u.id = m.user_id
      WHERE m.organization_id = ${orgId}::uuid
      ORDER BY m.created_at ASC
    `;
    return c.json({ items: rows });
  });

  app.patch("/api/v1/orgs/:orgId/members/:userId", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const targetUserId = requireUuid(c.req.param("userId"), "userId");
    const input = await parseJsonBody(c, updateOrgMemberInputSchema);
    const ip = getClientIp(c);

    const outcome = await deps.db.begin("isolation level read committed", async (tx) => {
      const locked = await lockOrgKindAndMembersInTx(tx, orgId);
      if (!locked) throw new GatewayError(404, "organization_not_found", "Organization not found");
      const actor = locked.members.find((m) => m.user_id === auth.user.id);
      if (!actor) {
        throw new GatewayError(403, "forbidden", "You do not have access to this organization");
      }
      if (actor.suspended) {
        throw new GatewayError(
          403,
          "member_suspended",
          "Your membership in this organization is suspended",
        );
      }
      if (locked.kind === "PERSONAL") {
        throw new GatewayError(
          400,
          "personal_org_single_owner",
          "Personal organization membership cannot be modified",
        );
      }
      const target = locked.members.find((m) => m.user_id === targetUserId);
      if (!target) throw new GatewayError(404, "member_not_found", "Member not found");

      if (input.role !== undefined && actor.role !== "OWNER") {
        throw new GatewayError(
          403,
          "forbidden",
          "Only organization owners can change member roles",
        );
      }
      if (input.suspended !== undefined) {
        if (actor.role === "MEMBER") {
          throw new GatewayError(
            403,
            "forbidden",
            "Only organization owners or admins can suspend members",
          );
        }
        if (targetUserId === auth.user.id) {
          throw new GatewayError(400, "cannot_suspend_self", "You cannot suspend yourself");
        }
        if (target.role === "OWNER" && actor.role !== "OWNER") {
          throw new GatewayError(403, "forbidden", "Only an owner can suspend another owner");
        }
      }

      const nextRole = input.role ?? target.role;
      const nextSuspended = input.suspended ?? target.suspended;
      const targetRemainsActiveOwner = nextRole === "OWNER" && !nextSuspended;
      if (
        target.role === "OWNER" &&
        !target.suspended &&
        !targetRemainsActiveOwner &&
        countOtherActiveOwners(locked.members, targetUserId) < 1
      ) {
        throw new GatewayError(
          409,
          "cannot_demote_sole_owner",
          "Organization must keep at least one active owner",
        );
      }

      const action =
        input.suspended !== undefined && input.role === undefined
          ? input.suspended
            ? "org_member.suspend"
            : "org_member.unsuspend"
          : "org_member.role_update";
      const member = await persistOrgMemberUpdateInTx(tx, {
        organizationId: orgId,
        targetUserId,
        actorUserId: auth.user.id,
        nextRole,
        nextSuspended,
        action,
        ip,
      });
      return { member, suspendedChanged: nextSuspended !== target.suspended };
    });

    if (outcome.suspendedChanged) {
      await deps.invalidator.bumpConfigEpoch();
    }
    return c.json({ member: outcome.member });
  });

  app.delete("/api/v1/orgs/:orgId/members/:userId", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const targetUserId = requireUuid(c.req.param("userId"), "userId");
    const ip = getClientIp(c);

    const outcome = await deps.db.begin("isolation level read committed", async (tx) => {
      const locked = await lockOrgKindAndMembersInTx(tx, orgId);
      if (!locked) throw new GatewayError(404, "organization_not_found", "Organization not found");
      const actor = locked.members.find((m) => m.user_id === auth.user.id);
      if (!actor) {
        throw new GatewayError(403, "forbidden", "You do not have access to this organization");
      }
      if (actor.suspended) {
        throw new GatewayError(
          403,
          "member_suspended",
          "Your membership in this organization is suspended",
        );
      }
      if (locked.kind === "PERSONAL") {
        throw new GatewayError(
          400,
          "personal_org_single_owner",
          "Personal organization owner cannot be removed",
        );
      }
      if (actor.role === "MEMBER" && targetUserId !== auth.user.id) {
        throw new GatewayError(
          403,
          "forbidden",
          "Only organization owners or admins can remove members",
        );
      }
      const target = locked.members.find((m) => m.user_id === targetUserId);
      if (!target) throw new GatewayError(404, "member_not_found", "Member not found");
      if (target.role === "OWNER") {
        if (actor.role !== "OWNER") {
          throw new GatewayError(403, "forbidden", "Only an owner can remove another owner");
        }
        if (countOtherActiveOwners(locked.members, targetUserId) < 1) {
          throw new GatewayError(
            409,
            "cannot_remove_sole_owner",
            "Cannot remove sole active organization owner",
          );
        }
      }
      return executeOrgMemberRemovalInTx(tx, {
        organizationId: orgId,
        targetUserId,
        actorUserId: auth.user.id,
        allocationRevokeReason: "member_removed",
        auditAction: "org_member.remove",
        ip,
      });
    });

    if (outcome.allocationSnapshot) {
      await deps.quotaGuard.syncMemberAllocation(outcome.allocationSnapshot);
    }
    if (outcome.revokedHashes.length > 0) {
      await deps.invalidator.revokeApiKeyHashes(outcome.revokedHashes);
    } else {
      await deps.invalidator.bumpConfigEpoch();
    }
    return c.json({ removed: true });
  });
}
