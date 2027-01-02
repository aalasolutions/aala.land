import { module, test } from 'qunit';
import { setupTest } from 'land/tests/helpers';
import Service from '@ember/service';
import { RENEWAL } from 'land/services/auth';
import { SESSION_STORAGE_KEY } from 'land/services/session';

class MockSessionService extends Service {
  isAuthenticated = true;
  isImpersonating = false;
  data = {
    authenticated: {
      accessToken: 'test-token',
      refreshToken: null,
      user: null,
      regions: [],
      defaultRegionCode: null,
    },
  };
  async authenticate() {}
  async invalidate() {}
  requireAuthentication() {}
  impersonate() {}
  exitImpersonation() {}
}

class MockRouterService extends Service {
  transitionTo() {}
}

module('Unit | Service | auth', function (hooks) {
  setupTest(hooks);

  hooks.beforeEach(function () {
    this.owner.register('service:session', MockSessionService);
    this.owner.register('service:router', MockRouterService);
  });

  test('it exists', function (assert) {
    const service = this.owner.lookup('service:auth');
    assert.ok(service);
  });

  test('isAuthenticated delegates to session service', function (assert) {
    const service = this.owner.lookup('service:auth');
    assert.true(service.isAuthenticated);
  });

  test('token returns accessToken from session data', function (assert) {
    const service = this.owner.lookup('service:auth');
    assert.strictEqual(service.token, 'test-token');
  });

  test('currentUser returns null when not authenticated', function (assert) {
    const service = this.owner.lookup('service:auth');
    assert.strictEqual(service.currentUser, null);
  });

  test('refreshToken returns null when not authenticated', function (assert) {
    const service = this.owner.lookup('service:auth');
    assert.strictEqual(service.refreshToken, null);
  });

  test('authorizedFetch adds Authorization header', async function (assert) {
    const service = this.owner.lookup('service:auth');
    let capturedOptions = null;

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (_url, options) => {
      capturedOptions = options;
      return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
    };

    try {
      await service.authorizedFetch('/test', { method: 'GET' });
      assert.ok(capturedOptions.headers.Authorization.startsWith('Bearer'));
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test('isImpersonating delegates to session service', function (assert) {
    const service = this.owner.lookup('service:auth');
    assert.false(service.isImpersonating);
  });

  test('impersonate calls POST /auth/impersonate and calls session.impersonate with response data', async function (assert) {
    const service = this.owner.lookup('service:auth');
    const session = this.owner.lookup('service:session');

    let impersonateCalled = false;
    let capturedAuthData = null;
    session.impersonate = (data) => {
      impersonateCalled = true;
      capturedAuthData = data;
    };

    const mockResponse = {
      accessToken: 'imp-token',
      user: {
        id: 'u1',
        name: 'Jane',
        email: 'jane@co.com',
        role: 'agent',
        companyId: 'c1',
      },
      regions: [],
      defaultRegionCode: 'dubai',
    };

    const originalFetch = globalThis.fetch;
    globalThis.fetch = () =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ data: mockResponse }),
      });

    try {
      await service.impersonate('user-uuid-1');
      assert.true(impersonateCalled, 'session.impersonate was called');
      assert.deepEqual(
        capturedAuthData,
        mockResponse,
        'session.impersonate received response data',
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test('exitImpersonation calls session.exitImpersonation', async function (assert) {
    const service = this.owner.lookup('service:auth');
    const session = this.owner.lookup('service:session');

    let exitCalled = false;
    session.exitImpersonation = () => {
      exitCalled = true;
    };

    await service.exitImpersonation();
    assert.true(exitCalled, 'session.exitImpersonation was called');
  });

  test('fetchJson 423 toasts the lock message and refreshes lock state', async function (assert) {
    let toasted = null;
    this.owner.register(
      'service:notifications',
      class extends Service {
        error(message) {
          toasted = message;
        }
      },
    );
    const service = this.owner.lookup('service:auth');

    let refreshed = 0;
    service.refreshLockState = async () => {
      refreshed++;
    };
    service.authorizedFetch = async () =>
      new Response(
        JSON.stringify({
          message: 'You are over your limits. Reduce or pay to continue.',
          code: 'COMPANY_LOCKED',
        }),
        { status: 423, headers: { 'Content-Type': 'application/json' } },
      );

    await assert.rejects(
      service.fetchJson('/contacts', { method: 'POST', body: '{}' }),
      /over your limits/,
      'the lock message is thrown to the caller',
    );
    assert.strictEqual(
      toasted,
      'You are over your limits. Reduce or pay to continue.',
      'the lock message is toasted',
    );
    assert.strictEqual(refreshed, 1, 'lock state refresh triggered');
  });

  test('fetchJson non-423 errors do not touch lock state', async function (assert) {
    let toasted = 0;
    this.owner.register(
      'service:notifications',
      class extends Service {
        error() {
          toasted++;
        }
      },
    );
    const service = this.owner.lookup('service:auth');
    let refreshed = 0;
    service.refreshLockState = async () => {
      refreshed++;
    };
    service.authorizedFetch = async () =>
      new Response(JSON.stringify({ message: 'nope' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });

    await assert.rejects(service.fetchJson('/contacts', { method: 'POST' }));
    assert.strictEqual(toasted, 0, 'no auto-toast for ordinary errors');
    assert.strictEqual(refreshed, 0, 'no lock refresh for ordinary errors');
  });

  test('logout disconnects both the notifications and the whatsapp socket', async function (assert) {
    const calls = [];
    this.owner.register(
      'service:socket',
      class extends Service {
        disconnect() {
          calls.push('socket');
        }
      },
    );
    this.owner.register(
      'service:whatsapp',
      class extends Service {
        disconnectSocket() {
          calls.push('whatsapp');
        }
      },
    );
    this.owner.register(
      'service:ui-settings',
      class extends Service {
        reset() {}
      },
    );

    const service = this.owner.lookup('service:auth');
    await service.logout();

    assert.deepEqual(calls, ['socket', 'whatsapp']);
  });
});

function fakeJwt(expSeconds) {
  const encode = (value) =>
    btoa(JSON.stringify(value))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  return `${encode({ alg: 'HS256' })}.${encode({ exp: expSeconds })}.sig`;
}

const nowSeconds = () => Math.floor(Date.now() / 1000);

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

module('Unit | Service | auth | token renewal', function (hooks) {
  setupTest(hooks);

  hooks.beforeEach(function () {
    this.calls = [];
    const calls = this.calls;

    this.owner.register(
      'service:session',
      class extends Service {
        isAuthenticated = true;
        isImpersonating = false;
        data = {
          authenticated: {
            accessToken: fakeJwt(nowSeconds() - 60),
            refreshToken: 'refresh-1',
            user: null,
          },
        };
        // Pair another tab wrote to shared storage, adopted on the next read.
        storedPair = null;
        adoptStoredTokens() {
          if (!this.storedPair) return false;
          this.data = {
            authenticated: { ...this.data.authenticated, ...this.storedPair },
          };
          this.storedPair = null;
          return true;
        }
        updateTokens({ accessToken, refreshToken }) {
          this.data = {
            authenticated: {
              ...this.data.authenticated,
              accessToken,
              refreshToken,
            },
          };
        }
        async invalidate(options) {
          calls.push(
            options?.revoke === false ? 'invalidate:local' : 'invalidate',
          );
          this.isAuthenticated = false;
          this.data = {
            authenticated: { accessToken: null, refreshToken: null },
          };
        }
      },
    );
    this.owner.register(
      'service:router',
      class extends Service {
        transitionTo(name) {
          calls.push(`transition:${name}`);
        }
      },
    );
    this.owner.register(
      'service:socket',
      class extends Service {
        resume() {
          calls.push('socket:resume');
        }
        disconnect() {
          calls.push('socket:disconnect');
        }
      },
    );
    this.owner.register(
      'service:whatsapp',
      class extends Service {
        resumeSocket() {
          calls.push('whatsapp:resume');
        }
        disconnectSocket() {
          calls.push('whatsapp:disconnect');
        }
      },
    );
    this.owner.register(
      'service:ui-settings',
      class extends Service {
        reset() {}
      },
    );

    this.originalFetch = globalThis.fetch;
  });

  hooks.afterEach(function () {
    globalThis.fetch = this.originalFetch;
  });

  test('refresh posts the refresh token, stores the rotated pair and resumes both sockets', async function (assert) {
    const service = this.owner.lookup('service:auth');
    const newAccess = fakeJwt(nowSeconds() + 3600);
    let request = null;
    globalThis.fetch = (url, options) => {
      request = { url, options };
      return Promise.resolve(
        jsonResponse(200, {
          data: { accessToken: newAccess, refreshToken: 'refresh-2' },
        }),
      );
    };

    assert.strictEqual(await service.refresh(), RENEWAL.RENEWED);
    assert.true(request.url.endsWith('/auth/refresh'));
    assert.deepEqual(JSON.parse(request.options.body), {
      refreshToken: 'refresh-1',
    });
    assert.strictEqual(service.token, newAccess);
    assert.strictEqual(service.refreshToken, 'refresh-2');
    assert.deepEqual(this.calls, ['socket:resume', 'whatsapp:resume']);
  });

  test('changePassword stores the new pair and resumes both sockets', async function (assert) {
    const service = this.owner.lookup('service:auth');
    const newAccess = fakeJwt(nowSeconds() + 3600);
    let request = null;
    globalThis.fetch = (url, options) => {
      request = { url, options };
      return Promise.resolve(
        jsonResponse(200, {
          data: { accessToken: newAccess, refreshToken: 'refresh-2' },
        }),
      );
    };

    await service.changePassword({
      currentPassword: 'old-pass',
      newPassword: 'new-pass-1',
    });

    assert.true(request.url.endsWith('/auth/change-password'));
    assert.deepEqual(JSON.parse(request.options.body), {
      currentPassword: 'old-pass',
      newPassword: 'new-pass-1',
    });
    assert.strictEqual(service.token, newAccess);
    assert.strictEqual(service.refreshToken, 'refresh-2');
    assert.deepEqual(this.calls, ['socket:resume', 'whatsapp:resume']);
  });

  test('a refused changePassword throws and keeps the session', async function (assert) {
    const service = this.owner.lookup('service:auth');
    globalThis.fetch = () =>
      Promise.resolve(
        jsonResponse(400, { message: 'Current password is incorrect' }),
      );

    await assert.rejects(
      service.changePassword({ currentPassword: 'x', newPassword: 'y' }),
      /Current password is incorrect/,
    );
    assert.true(service.isAuthenticated);
    assert.strictEqual(service.refreshToken, 'refresh-1');
  });

  test('a renewal started during changePassword waits and uses the new refresh token', async function (assert) {
    const service = this.owner.lookup('service:auth');
    const sent = [];
    let finishChange;
    globalThis.fetch = (url, options) => {
      if (url.endsWith('/auth/change-password')) {
        return new Promise((resolve) => (finishChange = resolve));
      }
      sent.push(JSON.parse(options.body).refreshToken);
      return Promise.resolve(
        jsonResponse(200, {
          data: {
            accessToken: fakeJwt(nowSeconds() + 7200),
            refreshToken: 'refresh-3',
          },
        }),
      );
    };

    const change = service.changePassword({
      currentPassword: 'old-pass',
      newPassword: 'new-pass-1',
    });
    const renewal = service.refresh();
    while (!finishChange) await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(sent, [], 'the renewal waits for the lock');
    finishChange(
      jsonResponse(200, {
        data: {
          accessToken: fakeJwt(nowSeconds() + 3600),
          refreshToken: 'refresh-2',
        },
      }),
    );
    await change;

    assert.strictEqual(await renewal, RENEWAL.RENEWED);
    assert.deepEqual(sent, ['refresh-2']);
  });

  test('concurrent refresh calls share one request', async function (assert) {
    const service = this.owner.lookup('service:auth');
    let requests = 0;
    globalThis.fetch = () => {
      requests++;
      return Promise.resolve(
        jsonResponse(200, {
          data: {
            accessToken: fakeJwt(nowSeconds() + 3600),
            refreshToken: 'refresh-2',
          },
        }),
      );
    };

    const results = await Promise.all([service.refresh(), service.refresh()]);
    assert.deepEqual(results, [RENEWAL.RENEWED, RENEWAL.RENEWED]);
    assert.strictEqual(requests, 1);
  });

  test('refresh resolves rejected when the server rejects the refresh token', async function (assert) {
    const service = this.owner.lookup('service:auth');
    globalThis.fetch = () => Promise.resolve(jsonResponse(401, {}));

    assert.strictEqual(await service.refresh(), RENEWAL.REJECTED);
    assert.strictEqual(service.refreshToken, 'refresh-1');
  });

  test('refresh resolves failed on a 429, a 5xx or a network error', async function (assert) {
    const service = this.owner.lookup('service:auth');
    for (const status of [429, 502]) {
      globalThis.fetch = () => Promise.resolve(jsonResponse(status, {}));
      assert.strictEqual(await service.refresh(), RENEWAL.FAILED, `${status}`);
    }
    globalThis.fetch = () => Promise.reject(new TypeError('Failed to fetch'));
    assert.strictEqual(await service.refresh(), RENEWAL.FAILED, 'offline');
    assert.strictEqual(service.refreshToken, 'refresh-1');
  });

  test('refresh runs inside the cross-tab lock and adopts a pair the lock holder stored', async function (assert) {
    const service = this.owner.lookup('service:auth');
    const session = this.owner.lookup('service:session');
    const newAccess = fakeJwt(nowSeconds() + 3600);
    const lockNames = [];
    let requests = 0;
    globalThis.fetch = () => {
      requests++;
      return Promise.resolve(jsonResponse(401, {}));
    };
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: {
        request(name, callback) {
          lockNames.push(name);
          // The other tab rotated and stored its pair while this tab waited for the lock.
          session.storedPair = {
            accessToken: newAccess,
            refreshToken: 'refresh-2',
          };
          return Promise.resolve(callback());
        },
      },
    });

    try {
      assert.strictEqual(await service.refresh(), RENEWAL.RENEWED);
    } finally {
      delete navigator.locks;
    }
    assert.deepEqual(lockNames, ['aala-token-refresh']);
    assert.strictEqual(requests, 0, 'no request with the revoked token');
    assert.strictEqual(service.token, newAccess);
  });

  test('refresh still runs when the browser has no Web Locks API', async function (assert) {
    const service = this.owner.lookup('service:auth');
    const newAccess = fakeJwt(nowSeconds() + 3600);
    globalThis.fetch = () =>
      Promise.resolve(
        jsonResponse(200, {
          data: { accessToken: newAccess, refreshToken: 'refresh-2' },
        }),
      );
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: undefined,
    });

    try {
      assert.strictEqual(await service.refresh(), RENEWAL.RENEWED);
    } finally {
      delete navigator.locks;
    }
    assert.strictEqual(service.token, newAccess);
  });

  test('a failed renewal that is not a 401 keeps the session and returns the original response', async function (assert) {
    const service = this.owner.lookup('service:auth');
    globalThis.fetch = (url) =>
      Promise.resolve(
        jsonResponse(url.endsWith('/auth/refresh') ? 503 : 401, {}),
      );

    const response = await service.authorizedFetch('/a');

    assert.strictEqual(response.status, 401);
    assert.strictEqual(service.refreshToken, 'refresh-1');
    assert.deepEqual(this.calls, [], 'no logout, no revoke, no redirect');
  });

  test('a 401 renews once and retries the request with the new token', async function (assert) {
    const service = this.owner.lookup('service:auth');
    const newAccess = fakeJwt(nowSeconds() + 3600);
    const authHeaders = [];
    let refreshes = 0;
    globalThis.fetch = (url, options) => {
      if (url.endsWith('/auth/refresh')) {
        refreshes++;
        return Promise.resolve(
          jsonResponse(200, {
            data: { accessToken: newAccess, refreshToken: 'refresh-2' },
          }),
        );
      }
      authHeaders.push(options.headers.Authorization);
      const ok = options.headers.Authorization === `Bearer ${newAccess}`;
      return Promise.resolve(jsonResponse(ok ? 200 : 401, {}));
    };

    const [first, second] = await Promise.all([
      service.authorizedFetch('/a'),
      service.authorizedFetch('/b'),
    ]);

    assert.strictEqual(first.status, 200);
    assert.strictEqual(second.status, 200);
    assert.strictEqual(refreshes, 1, 'concurrent 401s share one refresh');
    assert.strictEqual(
      authHeaders.filter((h) => h === `Bearer ${newAccess}`).length,
      2,
      'both requests were retried with the renewed token',
    );
  });

  test('a 401 after a failed renew clears the session and redirects without waiting on the network', async function (assert) {
    const service = this.owner.lookup('service:auth');
    globalThis.fetch = () => Promise.resolve(jsonResponse(401, {}));

    await assert.rejects(service.authorizedFetch('/a'), /Unauthorized/);
    assert.deepEqual(this.calls, [
      'socket:disconnect',
      'whatsapp:disconnect',
      'invalidate',
      'transition:login',
    ]);
  });

  test('restoreSession renews an expired access token before the shell renders', async function (assert) {
    const service = this.owner.lookup('service:auth');
    const newAccess = fakeJwt(nowSeconds() + 3600);
    globalThis.fetch = () =>
      Promise.resolve(
        jsonResponse(200, {
          data: { accessToken: newAccess, refreshToken: 'refresh-2' },
        }),
      );

    assert.true(await service.restoreSession());
    assert.strictEqual(service.token, newAccess);
    assert.notOk(this.calls.includes('invalidate'));
    assert.notStrictEqual(service._renewTimer, null, 'renewal scheduled');
  });

  test('restoreSession clears the session when the refresh token is expired or invalid', async function (assert) {
    const service = this.owner.lookup('service:auth');
    globalThis.fetch = () => Promise.resolve(jsonResponse(401, {}));

    assert.false(await service.restoreSession());
    assert.true(this.calls.includes('invalidate'));
  });

  test('restoreSession still clears the session when the renewal fails at boot for any reason', async function (assert) {
    const service = this.owner.lookup('service:auth');
    globalThis.fetch = () => Promise.reject(new TypeError('Failed to fetch'));

    assert.false(await service.restoreSession());
    assert.true(this.calls.includes('invalidate'));
  });

  test('refresh adopts a newer pair from another tab without a request', async function (assert) {
    const service = this.owner.lookup('service:auth');
    const session = this.owner.lookup('service:session');
    const newAccess = fakeJwt(nowSeconds() + 3600);
    session.storedPair = { accessToken: newAccess, refreshToken: 'refresh-2' };
    let requests = 0;
    globalThis.fetch = () => {
      requests++;
      return Promise.resolve(jsonResponse(401, {}));
    };

    assert.strictEqual(await service.refresh(), RENEWAL.RENEWED);
    assert.strictEqual(requests, 0);
    assert.strictEqual(service.token, newAccess);
    assert.strictEqual(service.refreshToken, 'refresh-2');
    assert.deepEqual(this.calls, ['socket:resume', 'whatsapp:resume']);
  });

  test('a rejected refresh adopts the pair another tab rotated instead of ending the session', async function (assert) {
    const service = this.owner.lookup('service:auth');
    const session = this.owner.lookup('service:session');
    const newAccess = fakeJwt(nowSeconds() + 3600);
    globalThis.fetch = () => {
      // The other tab finished its rotation while ours was in flight.
      session.storedPair = {
        accessToken: newAccess,
        refreshToken: 'refresh-2',
      };
      return Promise.resolve(jsonResponse(401, {}));
    };

    assert.strictEqual(await service.refresh(), RENEWAL.RENEWED);
    assert.strictEqual(service.token, newAccess);
    assert.notOk(this.calls.includes('invalidate'));
  });

  test('an impersonated session has no refresh token and ends at login when its access token expires', async function (assert) {
    const service = this.owner.lookup('service:auth');
    const session = this.owner.lookup('service:session');
    session.isImpersonating = true;
    session.data = {
      authenticated: {
        accessToken: fakeJwt(nowSeconds() - 60),
        refreshToken: null,
      },
    };
    const urls = [];
    globalThis.fetch = (url) => {
      urls.push(url);
      return Promise.resolve(jsonResponse(401, {}));
    };

    await assert.rejects(service.authorizedFetch('/a'), /Unauthorized/);
    assert.notOk(
      urls.some((url) => url.endsWith('/auth/refresh')),
      'no refresh request',
    );
    assert.deepEqual(this.calls, [
      'socket:disconnect',
      'whatsapp:disconnect',
      'invalidate',
      'transition:login',
    ]);
  });

  test('an impersonated session never schedules a renewal', function (assert) {
    const service = this.owner.lookup('service:auth');
    const session = this.owner.lookup('service:session');
    session.data = {
      authenticated: {
        accessToken: fakeJwt(nowSeconds() + 3600),
        refreshToken: null,
      },
    };

    service.scheduleRenewal();
    assert.strictEqual(service._renewTimer, null);
  });

  test('another tab clearing the session logs this tab out locally and routes to login', async function (assert) {
    this.owner.lookup('service:auth');
    globalThis.fetch = () => {
      assert.notOk(true, 'no server call');
      return Promise.resolve(jsonResponse(200, {}));
    };

    window.dispatchEvent(
      new StorageEvent('storage', { key: SESSION_STORAGE_KEY, newValue: null }),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));

    assert.deepEqual(this.calls, [
      'socket:disconnect',
      'whatsapp:disconnect',
      'invalidate:local',
      'transition:login',
    ]);
  });

  test('another tab writing a newer pair is adopted and the renewal rescheduled', function (assert) {
    const service = this.owner.lookup('service:auth');
    const session = this.owner.lookup('service:session');
    const newAccess = fakeJwt(nowSeconds() + 3600);
    session.storedPair = { accessToken: newAccess, refreshToken: 'refresh-2' };

    window.dispatchEvent(
      new StorageEvent('storage', { key: SESSION_STORAGE_KEY, newValue: '{}' }),
    );

    assert.strictEqual(service.token, newAccess);
    assert.strictEqual(service.refreshToken, 'refresh-2');
    assert.notStrictEqual(service._renewTimer, null, 'renewal rescheduled');
    assert.notOk(this.calls.includes('invalidate:local'));
  });

  test('storage events for other keys are ignored', function (assert) {
    this.owner.lookup('service:auth');
    window.dispatchEvent(
      new StorageEvent('storage', { key: 'aala-region', newValue: null }),
    );
    assert.deepEqual(this.calls, []);
  });

  test('restoreSession keeps a valid access token without a request', async function (assert) {
    const service = this.owner.lookup('service:auth');
    const session = this.owner.lookup('service:session');
    session.data = {
      authenticated: {
        accessToken: fakeJwt(nowSeconds() + 3600),
        refreshToken: 'refresh-1',
      },
    };
    let requests = 0;
    globalThis.fetch = () => {
      requests++;
      return Promise.resolve(jsonResponse(200, {}));
    };

    assert.true(await service.restoreSession());
    assert.strictEqual(requests, 0);
  });
});
