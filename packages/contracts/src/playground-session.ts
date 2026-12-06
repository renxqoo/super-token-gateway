type PlaygroundSession = {
  accessToken: string;
  assertActive(): void;
  refresh(rejectedToken: string): Promise<string | null>;
  reject(rejectedToken: string): void;
};

export function isRejectedConsoleSession(
  status: number | undefined,
  body: unknown,
  forwardedFromGateway: boolean,
): boolean {
  const error = body as { error?: { code?: string } } | undefined;
  return status === 401 && !forwardedFromGateway && error?.error?.code === "unauthorized";
}

async function rejected(response: Response): Promise<boolean> {
  if (response.status !== 401 || response.headers.has("x-playground-latency-ms")) return false;
  const body: unknown = await response
    .clone()
    .json()
    .catch(() => undefined);
  return isRejectedConsoleSession(response.status, body, false);
}

export async function postPlaygroundRequest(
  url: string,
  body: unknown,
  signal: AbortSignal,
  session?: PlaygroundSession,
): Promise<Response> {
  const encoded = JSON.stringify(body);
  function send(token?: string): Promise<Response> {
    signal.throwIfAborted();
    session?.assertActive();
    return fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token && { authorization: `Bearer ${token}` }),
      },
      body: encoded,
      signal,
    });
  }

  function discard(response: Response): void {
    void response.body?.cancel().catch(() => undefined);
  }

  function assertActive(): void {
    signal.throwIfAborted();
    session?.assertActive();
  }

  let response = await send(session?.accessToken);
  try {
    assertActive();
    if (!session || !(await rejected(response))) {
      assertActive();
      return response;
    }
    assertActive();
    const token = await session.refresh(session.accessToken);
    assertActive();
    if (!token) return response;
    discard(response);
    response = await send(token);
    assertActive();
    const rejectedAgain = await rejected(response);
    assertActive();
    if (rejectedAgain) session.reject(token);
    return response;
  } catch (error) {
    discard(response);
    throw error;
  }
}
