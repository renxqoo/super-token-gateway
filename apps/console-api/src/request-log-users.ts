import type { SQL } from "bun";

type RequestLogIdentity = Record<string, unknown> & {
  request_id: string;
  billing_account_id: string | null;
  api_key_id: string | null;
  request_user_id: string | null;
};

export type GatewayRequestLogPage = {
  items: RequestLogIdentity[];
  next_cursor: Record<string, string> | null;
};

type RequestLogUser = {
  request_id: string;
  id: string;
  display_name: string | null;
  email: string | null;
  source: "enterprise_member" | "personal_key";
};

type PersonalRequestKey = { billing_account_id: string; api_key_id: string };

export type RequestLogUserScope = {
  user_id: string;
  personal_keys: PersonalRequestKey[];
};

function personalRequestKeyOwners(db: SQL) {
  return db`
    SELECT key.id AS api_key_id, billing.gateway_billing_account_id AS billing_account_id,
           org.owner_user_id
    FROM public.api_key_records key
    JOIN public.billing_accounts billing ON billing.id = key.billing_account_id
    JOIN public.organizations org ON org.id = billing.org_id
      AND org.kind = 'PERSONAL' AND org.owner_user_id = key.created_by`;
}

export async function resolveRequestLogUserScope(
  db: SQL,
  userId: string,
): Promise<RequestLogUserScope> {
  const personalKeys = await db<PersonalRequestKey[]>`
    SELECT billing_account_id, api_key_id FROM (${personalRequestKeyOwners(db)}) owners
    WHERE owner_user_id = ${userId}::uuid AND billing_account_id IS NOT NULL`;
  return { user_id: userId, personal_keys: personalKeys };
}

export async function identifyRequestLogUsers(db: SQL, items: RequestLogIdentity[]) {
  const identities = items
    .filter((item) => item.api_key_id || item.request_user_id)
    .map(({ request_id, billing_account_id, api_key_id, request_user_id }) => ({
      request_id,
      billing_account_id,
      api_key_id,
      request_user_id,
    }));
  if (identities.length === 0) return items.map((item) => ({ ...item, request_user: null }));

  const rows = await db<RequestLogUser[]>`
    SELECT scope.request_id, COALESCE(scope.request_user_id, owner.owner_user_id) AS id,
           person.display_name, person.email,
           CASE WHEN scope.request_user_id IS NOT NULL THEN 'enterprise_member' ELSE 'personal_key' END AS source
    FROM jsonb_to_recordset(${JSON.stringify(identities)}::text::jsonb)
      AS scope(request_id uuid, billing_account_id uuid, api_key_id uuid, request_user_id uuid)
    LEFT JOIN (${personalRequestKeyOwners(db)}) owner ON scope.request_user_id IS NULL
      AND owner.api_key_id = scope.api_key_id AND owner.billing_account_id = scope.billing_account_id
    LEFT JOIN public.users person ON person.id = COALESCE(scope.request_user_id, owner.owner_user_id)
    WHERE COALESCE(scope.request_user_id, owner.owner_user_id) IS NOT NULL`;
  const usersByRequest = new Map(rows.map(({ request_id, ...user }) => [request_id, user]));
  return items.map((item) => ({
    ...item,
    request_user: usersByRequest.get(item.request_id) ?? null,
  }));
}
