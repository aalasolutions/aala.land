import Service from '@ember/service';
import { service } from '@ember/service';
import { io } from 'socket.io-client';
import { tracked } from '@glimmer/tracking';
import ENV from 'land/config/environment';

export default class SocketService extends Service {
  @service auth;
  @service notifications;

  socket = null;
  @tracked isConnected = false;

  setup() {
    if (this.socket || !this.auth.currentUser) return;

    const apiBase = ENV.APP.API_BASE || 'http://localhost:3010/v1';
    const apiUrl =
      ENV.APP.API_URL || new URL(apiBase, window.location.origin).origin;
    if (!this.auth.token) return;

    this.socket = io(apiUrl, {
      // Function form: each reconnect sends the current, possibly renewed, token.
      auth: (cb) => cb({ token: this.auth.token }),
    });

    this.socket.on('connect', () => {
      this.isConnected = true;
    });

    this.socket.on('disconnect', () => {
      this.isConnected = false;
    });

    this.socket.on('newNotification', (notification) => {
      this.notifications.info(notification.message);
    });
  }

  on(eventName, handler) {
    this.setup();
    if (!this.socket || typeof handler !== 'function') return;
    this.socket.on(eventName, handler);
  }

  off(eventName, handler) {
    if (!this.socket || typeof handler !== 'function') return;
    this.socket.off(eventName, handler);
  }

  // A socket refused at handshake does not retry on its own; reopen it after a token renewal.
  resume() {
    if (this.socket && !this.socket.active) this.socket.connect();
  }

  disconnect() {
    if (this.socket) {
      this.socket.disconnect();
      this.socket = null;
      this.isConnected = false;
    }
  }

  willDestroy() {
    super.willDestroy(...arguments);
    this.disconnect();
  }
}
