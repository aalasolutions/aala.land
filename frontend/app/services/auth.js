import Service, { service } from '@ember/service';
import config from 'land/config/environment';
import parseErrorResponse, {
  parseErrorPayload,
} from 'land/utils/parse-error-response';
import { tokenExpiresAt } from 'land/utils/token-expiry';
import { SESSION_STORAGE_KEY } from 'land/services/session';

// Renew this long before the access token expires.
const RENEW_MARGIN_MS = 60 * 1000;
// setTimeout overflows above a signed 32-bit delay.
const MAX_TIMER_MS = 2 ** 31 - 1;
// Web Locks name shared by every tab of this origin.
const REFRESH_LOCK = 'aala-token-refresh';

// refresh() outcomes: only REJECTED (a 401 from /auth/refresh, or no refresh token) ends a running session.
export const RENEWAL = {
  RENEWED: 'renewed',
  REJECTED: 'rejected',
  FAILED: 'failed',
};

export default class AuthService extends Service {
  @service session;
  @service region;
  @service router;
  @service socket;
  @service whatsapp;
  @service notifications;
  @service uiSettings;
  @service wovenStorage;

  _refreshPromise = null;
  _renewTimer = null;

  constructor() {
    super(...arguments);
    window.addEventListener('storage', this._onStorage);
  }

  // Fires only for writes made by other tabs of this origin.
  _onStorage = (event) => {
    if (event.key !== SESSION_STORAGE_KEY || !this.session.isAuthenticated) {
      return;
    }
    if (event.newValue === null) {
      void this.expireSession({ revoke: false });
      return;
    }
    this._adoptStoredTokens();
  };

  get apiBase() {
    return config.APP.API_BASE;
  }

  get isAuthenticated() {
    return this.session.isAuthenticated;
  }

  get currentUser() {
    return this.session.data?.authenticated?.user ?? null;
  }

  get token() {
    return this.session.data?.authenticated?.accessToken ?? null;
  }

  get refreshToken() {
    return this.session.data?.authenticated?.refreshToken ?? null;
  }

  get isImpersonating() {
    return this.session.isImpersonating;
  }

  loadUiSettings() {
    if (this.currentUser?.id) {
      // Kit UI state (table layouts), namespaced per user under the configured prefix.
      this.wovenStorage.keyPrefix = `${config.wovenStorage.keyPrefix}${this.currentUser.id}-`;
      this.uiSettings.load();
    }
  }

  // Shared tail of every sign-in, after the session holds the new bundle.
  _startSession() {
    this.loadUiSettings();
    this.scheduleRenewal();
  }

  async login(email, password) {
    await this.session.authenticate(
      'authenticator:credentials',
      email,
      password,
    );
    this._startSession();
  }

  async register(registrationData) {
    const response = await fetch(`${this.apiBase}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(registrationData),
    });

    if (!response.ok) {
      throw new Error(
        await parseErrorResponse(response, 'Registration failed'),
      );
    }

    const { data } = await response.json();

    this.session.establish(data);
    this._startSession();

    return data;
  }

  async loginWithGoogle(idToken) {
    const data = await this.postAuthJson(
      '/auth/google',
      { idToken },
      'Google authentication failed',
    );
    this.session.establish(data);
    this._startSession();
    return data;
  }

  async signupWithGoogle(payload) {
    const data = await this.postAuthJson(
      '/auth/google/signup',
      payload,
      'Google signup failed',
    );
    this.session.establish(data);
    this._startSession();
    return data;
  }

  async linkGoogleAccount(idToken) {
    const response = await this.authorizedFetch(
      `${this.apiBase}/auth/google/link`,
      {
        method: 'POST',
        body: JSON.stringify({ idToken }),
      },
    );

    if (!response.ok) {
      throw new Error(
        await parseErrorResponse(response, 'Unable to link Google account'),
      );
    }

    const { data } = await response.json();
    return data;
  }

  async requestPasswordReset(email) {
    const response = await fetch(`${this.apiBase}/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });

    if (!response.ok) {
      throw new Error(
        await parseErrorResponse(response, 'Unable to send reset link'),
      );
    }

    const { data } = await response.json();
    return data;
  }

  async resetPassword(payload) {
    const response = await fetch(`${this.apiBase}/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      throw new Error(
        await parseErrorResponse(response, 'Unable to reset password'),
      );
    }

    const { data } = await response.json();
    return data;
  }

  // Holds the refresh lock: the change revokes the old pair, so a parallel renewal must wait for the new one.
  async changePassword(payload) {
    const send = () =>
      fetch(`${this.apiBase}/auth/change-password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.token}`,
        },
        body: JSON.stringify(payload),
      });

    return this._withRefreshLock(async () => {
      let response = await send();
      if (
        response.status === 401 &&
        (await this._requestTokens()) === RENEWAL.RENEWED
      ) {
        response = await send();
      }
      if (!response.ok) {
        throw new Error(
          await parseErrorResponse(response, 'Unable to change password'),
        );
      }

      const { data } = await response.json();
      // A logout during the request must not be undone.
      if (!this.isAuthenticated) return;
      this.session.updateTokens(data);
      this._resumeAfterRenewal();
    });
  }

  async postAuthJson(path, body, fallbackMessage) {
    const response = await fetch(`${this.apiBase}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      throw new Error(await parseErrorResponse(response, fallbackMessage));
    }

    const { data } = await response.json();
    return data;
  }

  async logout({ revoke = true } = {}) {
    this.cancelRenewal();
    this.socket.disconnect();
    this.whatsapp.disconnectSocket();
    this.uiSettings.reset();
    this.wovenStorage.keyPrefix = config.wovenStorage.keyPrefix;
    await this.session.invalidate({ revoke });
  }

  async impersonate(userId) {
    const response = await this.authorizedFetch(
      `${this.apiBase}/auth/impersonate`,
      {
        method: 'POST',
        body: JSON.stringify({ userId }),
      },
    );

    if (!response.ok) {
      throw new Error(
        await parseErrorResponse(response, 'Impersonation failed'),
      );
    }

    const { data } = await response.json();
    this.session.impersonate(data);
    this.scheduleRenewal();
    this.router.transitionTo('dashboard');
  }

  async exitImpersonation() {
    await this.session.exitImpersonation();
    this.scheduleRenewal();
    this.router.transitionTo('team');
  }

  // Concurrent callers share one in-flight request; resolves a RENEWAL outcome.
  refresh() {
    this._refreshPromise ??= this._withRefreshLock(() =>
      this._requestTokens(),
    ).finally(() => {
      this._refreshPromise = null;
    });
    return this._refreshPromise;
  }

  // One tab refreshes at a time, so a second tab adopts the first tab's pair instead of reusing a revoked token.
  _withRefreshLock(callback) {
    if (!navigator.locks) return callback();
    return navigator.locks.request(REFRESH_LOCK, callback);
  }

  async _requestTokens() {
    // Another tab may already hold a newer pair; refreshing with ours would fail once it is revoked.
    if (this._adoptStoredTokens()) return RENEWAL.RENEWED;
    const refreshToken = this.refreshToken;
    if (!refreshToken) return RENEWAL.REJECTED;

    try {
      const response = await fetch(`${this.apiBase}/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken }),
      });
      if (!response.ok) {
        if (this._adoptStoredTokens()) return RENEWAL.RENEWED;
        return response.status === 401 ? RENEWAL.REJECTED : RENEWAL.FAILED;
      }

      const { data } = await response.json();
      // A logout during the request must not be undone.
      if (!data?.accessToken || !data?.refreshToken || !this.isAuthenticated) {
        return RENEWAL.FAILED;
      }

      this.session.updateTokens(data);
      this._resumeAfterRenewal();
      return RENEWAL.RENEWED;
    } catch {
      return this._adoptStoredTokens() ? RENEWAL.RENEWED : RENEWAL.FAILED;
    }
  }

  _adoptStoredTokens() {
    if (!this.session.adoptStoredTokens()) return false;
    this._resumeAfterRenewal();
    return true;
  }

  _resumeAfterRenewal() {
    this.scheduleRenewal();
    this.socket.resume();
    this.whatsapp.resumeSocket();
  }

  scheduleRenewal() {
    this.cancelRenewal();
    const expiresAt = tokenExpiresAt(this.token);
    if (!expiresAt || !this.refreshToken) return;
    const delay = Math.min(
      Math.max(expiresAt - Date.now() - RENEW_MARGIN_MS, 0),
      MAX_TIMER_MS,
    );
    // Plain timer: a run-loop timer would hold test settledness for hours.
    this._renewTimer = setTimeout(() => {
      this._renewTimer = null;
      void this.refresh();
    }, delay);
  }

  cancelRenewal() {
    clearTimeout(this._renewTimer);
    this._renewTimer = null;
  }

  // Boot: renews an expiring access token before the shell renders; any failed renewal clears the session.
  async restoreSession() {
    const expiresAt = tokenExpiresAt(this.token);
    if (expiresAt && expiresAt - Date.now() > RENEW_MARGIN_MS) {
      this.scheduleRenewal();
      return true;
    }
    if ((await this.refresh()) === RENEWAL.RENEWED) return true;
    await this.logout();
    return false;
  }

  // Local session is cleared before the redirect; the server logout call never blocks it.
  async expireSession({ revoke = true } = {}) {
    await this.logout({ revoke });
    this.router.transitionTo('login');
  }

  async authorizedFetch(url, options = {}) {
    const send = (token) => {
      const headers = {
        ...(options.headers ?? {}),
        Authorization: `Bearer ${token}`,
      };
      // Only set Content-Type if body is not FormData (browser handles it for FormData)
      if (options.body && !(options.body instanceof FormData)) {
        headers['Content-Type'] = 'application/json';
      }
      return fetch(url, { ...options, headers });
    };

    const sentToken = this.token;
    const response = await send(sentToken);
    if (response.status !== 401) return response;

    // Skip the refresh when another caller already renewed the token.
    const outcome =
      this.token && this.token !== sentToken
        ? RENEWAL.RENEWED
        : await this.refresh();
    // A transient refresh failure keeps the session; only this request fails.
    if (outcome === RENEWAL.FAILED) return response;
    const retry = outcome === RENEWAL.RENEWED ? await send(this.token) : null;
    if (!retry || retry.status === 401) {
      await this.expireSession();
      throw new Error('Unauthorized - redirected to login');
    }
    return retry;
  }

  // Re-reads the bootstrap bundle so lockState reflects a lock applied or lifted mid-session.
  async refreshLockState() {
    try {
      const res = await this.authorizedFetch(`${this.apiBase}/auth/profile`);
      if (!res.ok) return;
      const body = await res.json();
      if (body?.data) this.session.hydrate(body.data);
    } catch {
      // keep cached state
    }
  }

  async fetchJson(path, options = {}) {
    let finalPath = path;
    if (
      this.region.activeRegion &&
      !path.startsWith('/auth/') &&
      !path.startsWith('/whatsapp/') &&
      !path.includes('regionCode=')
    ) {
      const separator = path.includes('?') ? '&' : '?';
      finalPath = `${path}${separator}regionCode=${this.region.regionCode}`;
    }

    const res = await this.authorizedFetch(
      `${this.apiBase}${finalPath}`,
      options,
    );
    if (!res.ok) {
      const { message, body } = await parseErrorPayload(res, 'Request failed');
      if (res.status === 423) {
        // Write lock: pull fresh lockState so the reduce-or-pay banner appears mid-session.
        this.notifications.error(message);
        void this.refreshLockState();
      }
      const error = new Error(message);
      error.status = res.status;
      error.body = body;
      throw error;
    }

    const contentType = res.headers.get('content-type');
    if (!contentType || !contentType.includes('application/json')) {
      return null;
    }

    return res.json();
  }

  // fetch() cannot report upload progress; needs XMLHttpRequest's upload.progress event.
  uploadWithProgress(path, formData, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `${this.apiBase}${path}`);
      xhr.setRequestHeader('Authorization', `Bearer ${this.token}`);

      xhr.upload.addEventListener('progress', (event) => {
        if (event.lengthComputable && onProgress) {
          onProgress(Math.round((event.loaded / event.total) * 100));
        }
      });

      xhr.addEventListener('load', () => {
        let body = null;
        try {
          body = xhr.responseText ? JSON.parse(xhr.responseText) : null;
        } catch {
          /* non-JSON response */
        }

        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(body);
          return;
        }

        if (xhr.status === 401) {
          // The upload is not replayed; a renewed token serves the user's retry.
          void this.refresh().then((outcome) => {
            if (outcome === RENEWAL.REJECTED) void this.expireSession();
          });
        }

        const message = Array.isArray(body?.message)
          ? body.message.join(', ')
          : (body?.message ?? 'Upload failed');
        const error = new Error(message);
        error.status = xhr.status;
        error.body = body;
        reject(error);
      });

      xhr.addEventListener('error', () => reject(new Error('Upload failed')));
      xhr.addEventListener('abort', () =>
        reject(new Error('Upload cancelled')),
      );

      xhr.send(formData);
    });
  }

  willDestroy() {
    super.willDestroy(...arguments);
    window.removeEventListener('storage', this._onStorage);
    this.cancelRenewal();
  }
}
