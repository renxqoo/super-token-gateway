import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AuthTestAccount, AuthTestState } from './auth-test-types';
import {
  accessToken,
  authStatusProbe,
  createAuthTestAccount,
  safeAuthTestUser,
} from './create-auth-test-state';
import { readAuthTestJson } from './read-auth-test-json';
import {
  respondAuthBundle,
  respondAuthFailure,
  respondAuthTest,
  respondGatewayTest as facade,
} from './respond-auth-test';
import { gatewayTestCatalog, gatewayTestCatalogMetadata } from './gateway-test-catalog';
import { dispatchGatewayConsole } from '../console-e2e/dispatch-gateway-console';
import { audioRecognitionCatalog } from '../media-studio-e2e/gateway-audio-fixture';
import { dispatchGatewayMedia } from '../media-studio-e2e/dispatch-gateway-media';
import { mediaMp3 } from '../media-studio-e2e/minimax-media-fixtures';
import { dispatchGatewayRecovery } from '../studio-e2e/gateway-request-recovery';
import { dispatchGatewayChat } from '../studio-e2e/dispatch-gateway-chat';
import { dispatchGatewaySupport } from '../support-e2e/dispatch-gateway-support';
import { dispatchAccountSecurity } from './dispatch-account-security';
import { dispatchGitHubLogin, githubLoginTestAgent } from './dispatch-github-login';
import {
  dispatchRegistrationEmail,
  readVerifiedRegistrationEmail,
  registrationEmailTestAgent,
} from './registration-email-fixture';

export async function dispatchGatewayUpstream(
  request: IncomingMessage,
  response: ServerResponse,
  state: AuthTestState,
) {
  const url = new URL(request.url ?? '/', 'https://localhost');
  const path = url.pathname;
  if (
    request.headers['user-agent'] === githubLoginTestAgent &&
    (await dispatchGitHubLogin(request, response, { state, path }))
  )
    return;
  if (await dispatchPublicAuth(request, response, { state, url })) return;
  if (dispatchCatalog(response, state, url)) return;
  if (path === '/v1/audio/speech' && request.method === 'POST')
    return dispatchSpeech(request, response);
  const refresh = (request.headers.cookie ?? '')
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith('new_api_refresh='))
    ?.slice('new_api_refresh='.length);
  const account = [...state.accounts.values()].find(
    (item) =>
      !item.revoked &&
      (request.headers.authorization === `Bearer ${accessToken(item)}` ||
        (path.startsWith('/api/user/auth/') &&
          refresh &&
          (item.refreshToken === refresh ||
            (item.previousRefreshToken === refresh && Date.now() - item.refreshedAt < 5000)))),
  );
  if (!account) return respondAuthTest(response, null, 401);
  return dispatchAuthenticated(request, response, { account, url, refresh });
}

async function dispatchAuthenticated(
  request: IncomingMessage,
  response: ServerResponse,
  { account, url, refresh }: { account: AuthTestAccount; url: URL; refresh?: string },
) {
  if (await dispatchAccountSecurity(request, response, { account, url })) return;
  if (dispatchSession(request, response, { account, path: url.pathname, refresh })) return;
  if (await dispatchGatewaySupport(request, response, account)) return;
  if (await dispatchGatewayConsole(request, response, account)) return;
  if (dispatchGatewayRecovery(request, response, account.id)) return;
  if (await dispatchGatewayChat(request, response, account)) return;
  if (await dispatchGatewayMedia(request, response, account)) return;
  return facade(response, null, 404);
}

async function dispatchPublicAuth(
  request: IncomingMessage,
  response: ServerResponse,
  { state, url }: { state: AuthTestState; url: URL },
) {
  const { pathname: path } = url;
  const agent = request.headers['user-agent'];
  const emailVerification = agent === registrationEmailTestAgent;
  if (path === '/api/status' && request.method === 'GET')
    return dispatchStatus(response, state, agent);
  if (path === '/api/user/login/encryption-key') return handledAuth(response, { enabled: false });
  if (path === '/api/user/login' && request.method === 'POST') {
    const input = await readAuthTestJson(request);
    const account =
      typeof input?.username === 'string' ? state.accounts.get(input.username) : undefined;
    if (!account || account.password !== input?.password) return handledAuth(response, null, 401);
    account.loginCount += 1;
    account.revoked = false;
    account.self = 'success';
    respondAuthBundle(response, account);
    return true;
  }
  if (path === '/api/user/register' && request.method === 'POST') {
    const input = await readAuthTestJson(request);
    return dispatchRegistration(response, state, { input, emailVerification });
  }
  return emailVerification && dispatchNativeVerification(request, response, { state, url });
}

function dispatchNativeVerification(
  request: IncomingMessage,
  response: ServerResponse,
  { state, url }: { state: AuthTestState; url: URL },
) {
  if (url.pathname !== '/api/verification' || request.method !== 'GET') return false;
  dispatchRegistrationEmail(response, state, url.searchParams.get('email'));
  return true;
}

function dispatchRegistration(
  response: ServerResponse,
  state: AuthTestState,
  {
    input,
    emailVerification,
  }: { input: Record<string, unknown> | null; emailVerification: boolean },
) {
  if (!validRegistration(input)) return handledAuth(response, null, 400);
  const email = emailVerification ? readVerifiedRegistrationEmail(state, input) : null;
  if (emailVerification && !email) {
    const message = 'Verification code is incorrect or has expired';
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(
      JSON.stringify({
        success: false,
        message,
        message_key: message,
      }),
    );
    return true;
  }
  if (state.accounts.has(input.username)) return handledAuth(response, null, 409);
  const account = createAuthTestAccount(input.username, String(100 + state.accounts.size));
  account.password = input.password;
  if (email) account.email = email;
  state.accounts.set(input.username, account);
  return handledAuth(response);
}

function dispatchStatus(response: ServerResponse, state: AuthTestState, agent: string | undefined) {
  const status = authStatusProbe(state, agent);
  status.reads++;
  if (status.unavailable) return handledAuth(response, null, 503);
  return handledAuth(response, {
    register_enabled: true,
    password_register_enabled: true,
    password_login_enabled: true,
    github_oauth: agent === githubLoginTestAgent,
    password_login_encryption_enabled: false,
    email_verification: agent === registrationEmailTestAgent,
    turnstile_check: false,
    quota_per_unit: 1000000,
  });
}

function dispatchCatalog(response: ServerResponse, state: AuthTestState, url: URL) {
  const path = url.pathname;
  if (path === '/oneaster/v1/model-catalog' || path === '/oneaster/v1/model-catalog/detail') {
    const respond = () => {
      const models = gatewayTestCatalog(),
        metadata = gatewayTestCatalogMetadata();
      if (path.endsWith('/detail')) {
        const modelName = url.searchParams.get('model');
        if (modelName === 'article/failed-price') return facade(response, null, 503);
        const audio = audioRecognitionCatalog(modelName);
        if (audio) return facade(response, { ...metadata, ...audio });
        const model =
          modelName === 'voice/model'
            ? speechCatalogModel()
            : (unconfirmedArticleVideo(modelName) ??
              models.find((item) => item.model_name === modelName));
        return facade(response, model ? { model, ...metadata } : null, model ? 200 : 404);
      }
      const page = Number(url.searchParams.get('page') ?? 1),
        size = Number(url.searchParams.get('size') ?? 20);
      const items = models.filter(
        (model) =>
          !url.searchParams.get('keyword') ||
          model.model_name.includes(url.searchParams.get('keyword') ?? ''),
      );
      return facade(response, {
        items: items.slice((page - 1) * size, page * size),
        total: items.length,
        page,
        size,
        ...metadata,
      });
    };
    if (state.publicQuotesDelayed) {
      const timer = setTimeout(respond, 2000);
      response.once('close', () => clearTimeout(timer));
      return true;
    }
    respond();
    return true;
  }
  return false;
}

function unconfirmedArticleVideo(modelName: string | null) {
  if (modelName === 'article/unconfirmed-video') {
    return {
      model_name: modelName,
      supported_endpoint_types: ['openai-video'],
      enable_groups: ['default'],
      pricing: { display: { version: 3 } },
    };
  }
  return null;
}

function speechCatalogModel() {
  return {
    model_name: 'voice/model',
    supported_endpoint_types: ['audio-speech'],
    enable_groups: ['default'],
    generation_capabilities: {
      version: 1,
      audio: {
        operations: ['speech'],
        speechProtocol: 'standard',
        voices: ['alloy', 'ash'],
        maxPrompt: 65536,
        fieldLimits: { voice: 128, instructions: 65536, language: 8 },
      },
    },
    pricing: { mode: 'per_request' },
  };
}

async function dispatchSpeech(request: IncomingMessage, response: ServerResponse) {
  if (request.headers.authorization !== 'Bearer sk-fixtureSpeech1234')
    return facade(response, null, 401);
  const input = await readAuthTestJson(request);
  if (input?.model !== 'voice/model' || input?.voice !== 'ash' || input?.response_format !== 'mp3')
    return facade(response, null, 400);
  response.writeHead(200, { 'Content-Type': 'audio/mpeg' }).end(mediaMp3);
}

function dispatchSession(
  request: IncomingMessage,
  response: ServerResponse,
  {
    account,
    path,
    refresh,
  }: { account: AuthTestAccount; path: string; refresh: string | undefined },
) {
  if (path === '/api/user/self') {
    account.selfCount += 1;
    if (respondAuthFailure(response, account.self)) return true;
    return handledAuth(response, {
      ...safeAuthTestUser(account),
      email: account.email ?? `${account.username}@example.test`,
      has_password: true,
      quota: 1234567,
      used_quota: 0,
    });
  }
  if (path === '/api/user/auth/refresh' && request.method === 'POST') {
    if (!validRefresh(account, refresh) || request.headers['x-auth-session'] !== account.sid)
      return handledAuth(response, null, 401);
    account.refreshCount += 1;
    if (refresh === account.refreshToken) {
      account.previousRefreshToken = refresh;
      account.refreshToken = `${account.sid}.${randomBytes(32).toString('hex')}`;
      account.refreshedAt = Date.now();
    }
    respondAuthBundle(response, account);
    return true;
  }
  if (path === '/api/user/auth/logout' && request.method === 'POST') {
    if (!validRefresh(account, refresh) || request.headers['x-auth-session'] !== account.sid)
      return handledAuth(response, null, 401);
    account.logoutCount += 1;
    if (respondAuthFailure(response, account.logout)) return true;
    account.revoked = true;
    response.setHeader(
      'Set-Cookie',
      'new_api_refresh=; Path=/api/user/auth; HttpOnly; Max-Age=0; Secure; SameSite=Strict',
    );
    return handledAuth(response);
  }
  return false;
}

function handledAuth(response: ServerResponse, data: unknown = null, status = 200) {
  respondAuthTest(response, data, status);
  return true;
}

function validRegistration(
  input: Record<string, unknown> | null,
): input is { username: string; password: string } {
  return (
    input !== null &&
    typeof input.username === 'string' &&
    Array.from(input.username).length <= 20 &&
    typeof input.password === 'string' &&
    Array.from(input.password).length >= 8 &&
    Array.from(input.password).length <= 128
  );
}

function validRefresh(account: AuthTestAccount, token: string | undefined) {
  return (
    token === account.refreshToken ||
    (token === account.previousRefreshToken && Date.now() - account.refreshedAt < 5000)
  );
}
