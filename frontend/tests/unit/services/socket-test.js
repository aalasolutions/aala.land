import { module, test } from 'qunit';
import { setupTest } from 'land/tests/helpers';

module('Unit | Service | socket', function (hooks) {
  setupTest(hooks);

  test('resume reconnects only a socket that is no longer active', function (assert) {
    const service = this.owner.lookup('service:socket');
    let connects = 0;
    service.socket = {
      active: true,
      connect() {
        connects++;
      },
      disconnect() {},
    };

    service.resume();
    assert.strictEqual(connects, 0, 'an active socket is left alone');

    service.socket.active = false;
    service.resume();
    assert.strictEqual(connects, 1, 'a refused socket reconnects');
  });

  test('resume does nothing before the socket is set up', function (assert) {
    const service = this.owner.lookup('service:socket');
    service.resume();
    assert.strictEqual(service.socket, null);
  });
});
