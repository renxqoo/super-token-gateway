import { createPortalAllocationOperations } from "./portal-allocations.ts";

export const portalScript = String.raw`
(() => {
  "use strict";
  const createAllocationOperations = ${createPortalAllocationOperations.toString()};
  const mode = document.body.dataset.mode;
  const admin = mode === "admin";
  const prefix = admin ? "/admin/v1" : "/api/v1";
  const content = document.getElementById("content");
  const controls = document.getElementById("controls");
  const message = document.getElementById("message");
  const fragment = new URLSearchParams(location.hash.slice(1)).get("invitation");
  let invite = location.pathname === "/join" ? fragment : null;
  let activation = location.pathname === "/activate" ? fragment : null;
  let activationEnterprise = null;
  if (location.hash) history.replaceState(null, "", location.pathname);
  window.addEventListener("hashchange", () => {
    if (location.hash && (location.pathname === "/activate" || location.pathname === "/join")) {
      location.reload();
    }
  });
  let token = null;
  let selected = null;
  let renderVersion = 0;
  let actionPending = false;
  const roles = ["DEVELOPER", "FINANCE", "VIEWER", "ADMIN"];
  const statuses = {
    PENDING: "待处理", APPROVED: "已批准", OPENING: "开通中", OPEN: "已开通",
    WITHDRAWN: "已撤回", REJECTED: "已驳回", ACTIVE: "有效", SYNCING: "同步中",
    WAITING_FOR_OWNER: "待所有者激活", PENDING_ACTIVATION: "待激活", INVITATION_EXPIRED: "邀请已过期",
    REVOKED: "已撤销", EXPIRED: "已到期", ACCEPTED: "已接受", SENT: "已投递", FAILED: "投递失败"
  };
  const status = (value) => statuses[value] || value;
  const el = (name, text, cls) => {
    const node = document.createElement(name);
    if (text != null) node.textContent = String(text);
    if (cls) node.className = cls;
    return node;
  };
  const panel = (title) => {
    const node = el("section");
    node.append(el("h2", title));
    return node;
  };
  const tell = (text, error = false) => {
    message.textContent = text;
    message.dataset.error = String(error);
  };
  const fail = (error) => tell(error instanceof Error ? error.message : "操作失败", true);
  async function run(action) {
    if (actionPending) return;
    actionPending = true;
    content.inert = controls.inert = true;
    content.setAttribute("aria-busy", "true");
    try {
      await action();
    } catch (error) {
      fail(error);
    } finally {
      actionPending = false;
      content.inert = controls.inert = false;
      content.removeAttribute("aria-busy");
    }
  }
  const button = (title, action, secondary = false) => {
    const node = el("button", title, secondary ? "secondary" : undefined);
    node.type = "button";
    node.addEventListener("click", () => {
      node.disabled = true;
      run(action).finally(() => { node.disabled = false; });
    });
    return node;
  };
  async function api(path, method = "GET", body) {
    const response = await fetch(prefix + path, {
      method,
      headers: {
        ...(token ? { authorization: "Bearer " + token } : {}),
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      cache: "no-store",
      credentials: "omit",
    });
    const data = await response.json();
    if (!response.ok) throw Object.assign(new Error(data.error?.message || "请求失败 " + response.status), { status: response.status });
    return data;
  }
  function field(spec) {
    const [name, title, type, options] = spec;
    const label = el("label", title);
    const item = el(type === "select" ? "select" : type === "textarea" ? "textarea" : "input");
    item.name = name;
    item.required = type !== "optional";
    if (type === "select") {
      for (const option of options) {
        const [value, text] = Array.isArray(option) ? option : [option, option];
        const entry = el("option", text);
        entry.value = value;
        item.append(entry);
      }
    } else if (type !== "textarea") {
      item.type = type && type !== "optional" ? type : "text";
      if (name === "password") item.autocomplete = activation ? "new-password" : "current-password";
      if (name === "email") item.autocomplete = "email";
      if (options) item.value = options;
    }
    label.append(item);
    return label;
  }
  function form(fields, title, action) {
    const node = el("form");
    node.append(...fields.map(field));
    const submit = el("button", title);
    node.append(submit);
    let operation = crypto.randomUUID();
    node.addEventListener("submit", (event) => {
      event.preventDefault();
      if (submit.disabled) return;
      submit.disabled = true;
      const values = Object.fromEntries(new FormData(node));
      run(async () => {
        if (await action(values, operation) !== false) operation = crypto.randomUUID();
      }).finally(() => { submit.disabled = false; });
    });
    return node;
  }
  function rows(items, render) {
    const list = el("div", undefined, "rows");
    if (!items.length) list.append(el("p", "暂无记录", "muted"));
    for (const item of items) {
      const row = el("div", undefined, "row");
      render(row, item);
      list.append(row);
    }
    return list;
  }
  function listOfValues(entries) {
    const list = el("dl");
    for (const [label, value] of entries) list.append(el("dt", label), el("dd", value));
    return list;
  }
  function decimal(raw) {
    const value = String(raw ?? "0");
    if (!/^-?\d+$/.test(value)) return value;
    const negative = value.startsWith("-");
    const digits = (negative ? value.slice(1) : value).padStart(19, "0");
    const fraction = digits.slice(-18).replace(/0+$/, "");
    return (negative ? "-" : "") + digits.slice(0, -18) + (fraction ? "." + fraction : "");
  }
  function positiveAtoms(value) {
    if (!/^(0|[1-9]\d{0,19})(\.\d{1,18})?$/.test(value)) throw new Error("请输入有效正金额，最多 18 位小数");
    const [whole, fraction = ""] = value.split(".");
    const result = BigInt(whole + fraction.padEnd(18, "0"));
    if (result <= 0n) throw new Error("金额必须大于零");
    return result.toString();
  }
  function localMinute(time) {
    const local = new Date(time.getTime() - time.getTimezoneOffset() * 60000);
    return local.toISOString().slice(0, 16);
  }
  async function submitAllocation(operations, intent) {
    try {
      const outcome = await operations.submit(intent);
      if (outcome.status === "APPLIED") await refresh(outcome.operation.note);
      else if (outcome.status === "PENDING") {
        await refresh("等待账本确认 · " + outcome.operation.body.operation_id);
      }
    } catch (error) {
      await refresh(error.message);
      fail(error);
    }
  }
  function grantForm(members, account, operations) {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    let presetDeadline = null;
    const grant = form([
      ["member_id", "已生效成员", "select", members.map((m) => [m.member_id, m.display_name + " · " + m.email])],
      ["amount", "积分额度（按账户币种）", "text"],
      ["duration", "有效期", "select", [[1, "1 天"], [7, "7 天"], [30, "30 天"], [90, "90 天"], [120, "120 天"], [365, "365 天"], ["permanent", "永久"], ["custom", "自定义"]]],
      ["deadline", "截止时间 · " + zone, "datetime-local"],
      ["reason", "分配原因", "text", "成员模型使用额度"],
    ], "分配积分", async (value, id) => {
      const deadline = value.duration === "permanent" ? null : (presetDeadline || new Date(value.deadline));
      if (deadline && (!Number.isFinite(deadline.getTime()) || localMinute(deadline) !== value.deadline ||
        deadline.getTime() % 60000 !== 0 || deadline.getTime() <= Date.now())) throw new Error("请选择有效的未来截止时间");
      await submitAllocation(operations, {
        path: account + "/member-allocations",
        body: {
          operation_id: id, member_id: value.member_id, amount_atoms: positiveAtoms(value.amount),
          expires_at: deadline ? deadline.toISOString().replace(".000Z", "Z") : null, reason: value.reason,
        },
        note: "积分已分配",
      });
    });
    const duration = grant.elements.duration;
    const deadline = grant.elements.deadline;
    const offset = el("small", null, "muted");
    deadline.parentElement.append(offset);
    const offsetFormatter = new Intl.DateTimeFormat(undefined, { timeZoneName: "longOffset" });
    function showOffset() {
      const value = presetDeadline || new Date(deadline.value);
      offset.textContent = Number.isFinite(value.getTime())
        ? offsetFormatter.formatToParts(value).find((part) => part.type === "timeZoneName")?.value || ""
        : "";
    }
    function applyDuration() {
      presetDeadline = null;
      deadline.disabled = duration.value === "permanent";
      deadline.parentElement.hidden = deadline.disabled;
      if (!deadline.disabled && duration.value !== "custom") {
        const cutoff = Math.ceil((Date.now() + Number(duration.value) * 86400000) / 60000) * 60000;
        presetDeadline = new Date(cutoff);
        deadline.value = localMinute(presetDeadline);
      }
      showOffset();
    }
    duration.addEventListener("change", applyDuration);
    deadline.addEventListener("input", () => {
      duration.value = "custom";
      presetDeadline = null;
      showOffset();
    });
    applyDuration();
    return grant;
  }
  function showLogin() {
    renderVersion++;
    controls.replaceChildren();
    const node = panel(activation ? "激活客户账号" : admin ? "平台管理员登录" : "登录工作区");
    node.classList.add("narrow");
    if (invite) node.append(el("p", "请使用邀请邮件对应的账号登录。", "muted"));
    const fields = [
      activation ? ["email", "邮箱", "email"] : ["email", "邮箱或用户名", "text"],
      ["password", "密码", "password"],
    ];
    if (activation) fields.splice(1, 0, ["display_name", "显示名", "text"]);
    if (activationEnterprise) fields.push([
      "confirm_enterprise_owner", "确认担任「" + activationEnterprise + "」的 OWNER", "checkbox",
    ]);
    node.append(form(fields, activation ? "激活并登录" : "登录", async (values) => {
      const { confirm_enterprise_owner, ...credentials } = values;
      const result = activation
        ? await api("/auth/user-invitations/accept", "POST", {
          ...credentials, invitation_token: activation,
          ...(activationEnterprise ? { confirm_enterprise_owner: confirm_enterprise_owner === "on" } : {}),
        })
        : await api("/auth/login", "POST", credentials);
      token = result.access_token;
      if (activation) history.replaceState(null, "", "/");
      activation = null;
      activationEnterprise = null;
      await refresh();
    }));
    content.replaceChildren(node);
  }
  function mountHeader() {
    controls.replaceChildren(button("刷新", () => refresh(), true), button("退出登录", async () => {
      try { await api("/auth/logout", "POST"); } finally {
        token = null;
        selected = null;
        showLogin();
      }
    }, true));
  }
  async function clientView(version) {
    const [me, applications] = await Promise.all([api("/auth/me"), api("/enterprise-applications")]);
    if (version !== renderVersion) return;
    const wrapper = document.createDocumentFragment();
    if (invite) {
      const join = panel("企业成员邀请");
      join.append(button("加入企业", async () => {
        const result = await api("/invitations/" + encodeURIComponent(invite) + "/accept", "POST");
        invite = null;
        history.replaceState(null, "", "/");
        selected = result.org_id;
        await refresh(result.status === "SYNCING" ? "已接受邀请，成员资格同步中"
          : result.status === "REMOVING" || result.status === "REMOVED" ? "此邀请对应的成员资格已关闭" : "已加入企业");
      }));
      wrapper.append(join);
    }
    const workspaces = me.organizations.filter((org) => org.default_billing_account_id);
    const workspace = workspaces.find((org) => org.org_id === selected) || workspaces[0];
    selected = workspace?.org_id || null;
    const selector = panel("当前工作区");
    if (workspaces.length) {
      const select = field(["workspace", "切换账户", "select", workspaces.map((org) => [
        org.org_id, (org.kind === "PERSONAL" ? "个人 · " : "企业 · ") + org.name,
      ])]);
      select.lastChild.value = selected;
      select.addEventListener("change", (event) => {
        selected = event.target.value;
        content.querySelector(".layout")?.remove();
        run(() => refresh());
      });
      selector.append(select);
    }
    wrapper.append(selector);
    const application = panel("申请开通企业");
    application.append(form([
      ["name", "企业名称", "text"],
      ["billing_currency", "计费币种", "text", "USD"],
      ["purpose", "申请用途", "textarea"],
    ], "提交申请", async (values, id) => {
      await api("/enterprise-applications", "POST", { id, ...values });
      await refresh("申请已提交");
    }));
    application.append(rows(applications.items, (row, item) => {
      row.append(el("strong", item.name + " · " + status(item.status)));
      if (item.decision_reason) row.append(el("p", item.decision_reason, "muted"));
      if (item.status === "PENDING") row.append(button("撤回申请", async () => {
        await api("/enterprise-applications/" + item.id + "/withdraw", "POST");
        await refresh("申请已撤回");
      }, true));
    }));
    wrapper.append(application);
    content.replaceChildren(wrapper);
    if (workspace) await accountView(workspace, me.user.id, version);
  }
  async function accountView(workspace, userId, version) {
    const account = "/billing-accounts/" + workspace.default_billing_account_id;
    const org = "/orgs/" + workspace.org_id;
    const finance = workspace.role === "OWNER" || workspace.role === "FINANCE";
    const manage = workspace.role === "OWNER" || workspace.role === "ADMIN";
    const canIssue = manage || workspace.role === "DEVELOPER";
    const managed = workspace.enterprise_managed;
    const [wallet, charges, usage, byModel, trend, keys, grants, members, invitations, byMember] = await Promise.all([
      api(account + "/wallet"), api(account + "/charges?limit=10"), api(account + "/usage/summary"),
      api(account + "/usage/by-model?limit=10"), api(account + "/usage/timeseries"), api(account + "/api-keys?limit=20"),
      managed ? api(account + "/member-allocations") : { items: [] },
      managed && (manage || finance) ? api(org + "/members") : { items: [] },
      managed && manage ? api(org + "/invitations") : { items: [] },
      managed && finance ? api(account + "/usage/by-member?limit=20") : { items: [] },
    ]);
    if (version !== renderVersion) return;
    const grid = el("div", undefined, "layout");
    const funds = panel(managed && !finance ? "我的企业积分" : "账户余额");
    funds.append(el("p", wallet.currency || "USD", "muted"), listOfValues([
      [managed && finance ? "企业可分配余额" : "可用", decimal(wallet.available_atoms)],
      ["在途预扣", decimal(wallet.reserved_atoms)], ["已结算净额", decimal(wallet.spent_atoms)],
      ...(managed && finance ? [["成员可用额度合计", decimal(wallet.member_available_atoms)]] : []),
    ]));
    const usagePanel = panel("用量");
    usagePanel.append(listOfValues([
      ["请求数", usage.request_count], ["输入 token", usage.input_tokens],
      ["输出 token", usage.output_tokens], ["净费用", decimal(usage.customer_atoms)],
    ]));
    usagePanel.append(el("h3", "按模型"), rows(byModel.items, (row, item) =>
      row.append(el("strong", item.model), el("p", item.request_count + " 次 · " + decimal(item.customer_atoms), "muted"))));
    usagePanel.append(el("h3", "最近用量趋势"), rows(trend.items.slice(-7).reverse(), (row, item) =>
      row.append(el("strong", item.bucket), el("p", item.request_count + " 次 · " + decimal(item.customer_atoms), "muted"))));
    grid.append(funds, usagePanel);
    const keyPanel = panel("API Key");
    if (canIssue) keyPanel.append(form([["name", "Key 名称", "text"]], "签发 Key", async (values) => {
      const key = await api(account + "/api-keys", "POST", values);
      const receipt = el("pre", key.key, "secret");
      receipt.setAttribute("aria-label", "新签发的 API Key");
      keyPanel.append(receipt);
      tell("请保存本次签发的 Key");
    }));
    keyPanel.append(rows(keys.items, (row, item) => row.append(el("strong", item.name), el("p", item.keyPrefix, "muted"))));
    const chargePanel = panel(managed && finance ? "企业最近扣费" : "我的最近扣费");
    chargePanel.append(rows(charges.items, (row, item) =>
      row.append(el("strong", item.model + " · " + decimal(item.customer_atoms)),
        el("p", item.request_id + " · " + item.created_at, "muted"))));
    if (managed && finance) chargePanel.append(form([["id", "请求 ID", "text"]], "查企业单笔账单", async ({ id }) => {
      const charge = await api(account + "/charges/by-request/" + encodeURIComponent(id));
      chargePanel.append(listOfValues([
        ["请求 ID", charge.request_id], ["时间", charge.created_at], ["成员资格", charge.member_id || "—"],
        ["模型", charge.model], ["用量", JSON.stringify(charge.usage)], ["费用", decimal(charge.customer_atoms)],
        ["状态", charge.outcome],
      ]));
    }));
    grid.append(keyPanel, chargePanel);
    if (managed) {
      const allocations = panel(finance ? "成员积分分配" : "我的分配记录");
      const operations = createAllocationOperations(sessionStorage, userId, account, api);
      const pending = finance ? operations.pending() : null;
      if (finance) {
        const eligible = members.items.filter((m) => m.membership_active && (workspace.role === "OWNER" || m.user_id !== userId));
        if (pending) allocations.append(
          el("p", "等待账本确认 · " + pending.body.operation_id, "muted"),
          button("重试原操作", () => submitAllocation(operations), true),
        );
        else if (eligible.length) allocations.append(grantForm(eligible, account, operations));
      }
      allocations.append(rows(grants.items, (row, item) => {
        row.append(el("strong", decimal(item.available_atoms) + " · " + status(item.status)),
          el("p", item.expires_at ? new Date(item.expires_at).toLocaleString() : "永久", "muted"));
        const own = members.items.some((member) => member.member_id === item.member_id && member.user_id === userId);
        if (finance && !pending && item.status === "ACTIVE" && (workspace.role === "OWNER" || !own)) {
          const id = crypto.randomUUID();
          row.append(button("回收额度", () => submitAllocation(operations, {
            path: account + "/member-allocations/" + item.id + "/revoke",
            body: { operation_id: id, reason: "企业管理端回收" },
            note: "额度已回收",
          }), true));
        }
      }));
      grid.append(allocations);
    }
    if (managed && manage) {
      const team = panel("成员管理");
      const invitationRoles = workspace.role === "OWNER" ? roles : ["DEVELOPER", "VIEWER"];
      team.append(form([["email", "受邀邮箱", "email"], ["role", "成员角色", "select", invitationRoles]], "邀请成员", async (values) => {
        await api(org + "/invitations", "POST", values);
        await refresh("邀请已提交，等待邮件投递");
      }));
      team.append(rows(invitations.items, (row, item) => {
        row.append(el("strong", item.email + " · " + status(item.status)));
        if (item.delivery_status) row.append(el("p", status(item.delivery_status), "muted"));
        if (item.status === "PENDING" || item.status === "EXPIRED") {
          row.append(button("重发", async () => {
            await api(org + "/invitations/" + item.id + "/resend", "POST");
            await refresh("邀请已重发");
          }, true));
        }
        if (item.status === "PENDING") row.append(button("撤销", async () => {
          await api(org + "/invitations/" + item.id, "DELETE");
          await refresh("邀请已撤销");
        }, true));
      }));
      team.append(el("h3", "已加入的成员"), rows(members.items, (row, member) => {
        row.append(el("strong", member.display_name + " · " + member.role), el("p", member.email, "muted"));
        if (workspace.role === "OWNER") {
          row.append(form([["role", "调整角色", "select", [[member.role, member.role], ...["OWNER", ...roles].filter((item) => item !== member.role)]]],
            "保存角色", async ({ role }) => {
              await api(org + "/members/" + member.member_id, "PATCH", { role });
              await refresh("成员角色已更新");
            }));
        }
        row.append(button("移除成员", async () => {
          await api(org + "/members/" + member.member_id, "DELETE");
          await refresh("成员移除请求已处理");
        }, true));
      }));
      grid.append(team);
    }
    if (managed && finance) {
      const report = panel("成员用量汇总");
      const reportRows = (items) => rows(items, (row, item) =>
        row.append(el("strong", item.display_name + " · " + item.model),
          el("p", item.bucket_day + " · " + item.request_count + " 次 · " + decimal(item.customer_atoms), "muted")));
      let results = reportRows(byMember.items);
      const filters = form([
        ["from", "开始日期", "date"], ["to", "结束日期", "date"],
        ["user_id", "成员", "select", [["", "全部成员"], ...members.items.map((m) => [m.user_id, m.display_name])]],
        ["model", "模型名称", "optional"],
      ], "筛选用量", async (values) => {
        const query = new URLSearchParams(Object.entries(values).filter(([, value]) => value));
        query.set("limit", "20");
        const filtered = await api(account + "/usage/by-member?" + query.toString());
        const next = reportRows(filtered.items);
        results.replaceWith(next);
        results = next;
      });
      filters.elements.from.required = filters.elements.to.required = filters.elements.user_id.required = false;
      report.append(filters, results);
      grid.append(report);
    }
    content.insertBefore(grid, content.lastChild);
  }
  async function adminView(version) {
    const [applications, users, invitations] = await Promise.all([
      api("/enterprise-applications"), api("/users"), api("/user-invitations"),
    ]);
    if (version !== renderVersion) return;
    const grid = el("div", undefined, "layout");
    const reviews = panel("企业申请审批");
    reviews.append(rows(applications.items, (row, item) => {
      row.append(el("strong", item.name + " · " + status(item.status)), el("p", item.purpose, "muted"));
      if (item.billing_account_id) row.append(el("p", "计费账户 " + item.billing_account_id, "muted"));
      if (item.status === "PENDING") row.append(form([
        ["decision", "处理结果", "select", [["APPROVE", "通过"], ["REJECT", "驳回"]]],
        ["reason", "处理原因", "text"],
      ], "确认审批", async (values, id) => {
        await api("/enterprise-applications/" + item.id + "/decision", "POST", { ...values, operation_id: id });
        await refresh("审批已处理");
      }));
    }));
    const enrollment = panel("客户账号开通");
    const customerFields = [["email", "邮箱", "email"], ["display_name", "显示名", "text"]];
    enrollment.append(
      form(customerFields, "创建待激活账号", async (values, id) => {
        await api("/users", "POST", { ...values, id });
        await refresh("已创建待激活账号");
      }),
      form(customerFields, "发送激活邮件", async (values, id) => {
        await api("/user-invitations", "POST", { ...values, id });
        await refresh("客户激活邀请已提交");
      }),
      rows(users.items.filter((user) => user.status === "PENDING_ACTIVATION"), (row, item) => {
        row.append(el("strong", item.email + " · " + status(item.status)));
        row.append(button("发送激活邮件", async () => {
          await api("/user-invitations", "POST", { id: crypto.randomUUID(), email: item.email, display_name: item.display_name });
          await refresh("客户激活邀请已提交");
        }, true));
      }),
    );
    enrollment.append(rows(invitations.items, (row, item) => {
      row.append(el("strong", item.email + " · " + status(item.status)), el("p", status(item.delivery_status), "muted"));
      if (item.status === "PENDING" || item.status === "EXPIRED") {
        row.append(button("重发激活邮件", async () => {
          await api("/user-invitations/" + item.id + "/resend", "POST");
          await refresh("激活邮件已重新排队");
        }, true));
        row.append(button("撤销激活", async () => {
          await api("/user-invitations/" + item.id + "/revoke", "POST");
          await refresh("激活已撤销");
        }, true));
      }
    }));
    const openings = panel("代开企业");
    openings.append(form([
      ["name", "企业名称", "text"],
      ["billing_currency", "计费币种", "text", "USD"],
      ["purpose", "代开原因", "text"],
      ["owner_user_id", "现有用户或输入新邮箱", "select", [["", "使用新邮箱"], ...users.items.filter((user) =>
        user.status === "ACTIVE" && !user.is_platform_admin).map((user) => [user.id, user.email])]],
      ["owner_email", "新用户邮箱（选填）", "optional"],
      ["owner_display_name", "新用户显示名（选填）", "optional"],
    ], "确认代开", async (values, id) => {
      const { owner_user_id, owner_email, owner_display_name, ...fields } = values;
      const owner = owner_user_id ? { owner_user_id } : { owner_email, owner_display_name };
      const result = await api("/enterprise-openings", "POST", { ...fields, ...owner, id });
      openings.append(el("p", status(result.status) + " · " + result.id, "muted"));
      tell("代开请求已保存");
    }));
    openings.querySelector('[name="owner_user_id"]').required = false;
    openings.append(form([["id", "开通记录 ID", "text"]], "查询开通状态", async ({ id }) => {
      const result = await api("/enterprise-openings/" + encodeURIComponent(id));
      openings.append(el("p", status(result.status) + (result.billing_account_id ? " · " + result.billing_account_id : "")));
    }));
    const funding = panel("企业入账");
    funding.append(form([
      ["id", "企业计费账户 ID", "text"], ["external_ref", "外部付款流水号", "text"],
      ["amount_decimal", "实际到账金额", "text"], ["reason", "入账说明", "text"],
    ], "确认入账", async ({ id, ...values }) => {
      positiveAtoms(values.amount_decimal);
      await api("/finance/billing-accounts/" + encodeURIComponent(id) + "/topups", "POST", values);
      tell("企业钱包已入账");
    }));
    grid.append(reviews, enrollment, openings, funding);
    content.replaceChildren(grid);
  }
  async function refresh(note = "") {
    if (!token) return showLogin();
    tell(note);
    mountHeader();
    const version = ++renderVersion;
    if (admin) await adminView(version);
    else await clientView(version);
  }
  if (activation) {
    run(async () => {
      const details = await api("/auth/user-invitations/preview", "POST", { invitation_token: activation });
      activationEnterprise = details.enterprise_name;
      showLogin();
    });
  } else {
    showLogin();
  }
})();`;
