import { module, test } from 'qunit';
import { setupTest } from 'land/tests/helpers';
import Service from '@ember/service';

module('Unit | Controller | profile', function (hooks) {
  setupTest(hooks);

  hooks.beforeEach(function () {
    this.calls = [];
    const calls = this.calls;
    this.owner.register(
      'service:auth',
      class extends Service {
        changeError = null;
        saveError = null;
        async changePassword(payload) {
          calls.push(['changePassword', payload]);
          if (this.changeError) throw this.changeError;
        }
        async fetchJson(path, options) {
          calls.push([path, JSON.parse(options.body)]);
          if (this.saveError) throw this.saveError;
        }
      },
    );
    this.owner.register(
      'service:notifications',
      class extends Service {
        success() {}
      },
    );
    this.owner.register(
      'service:router',
      class extends Service {
        refresh() {}
      },
    );
    this.controller = this.owner.lookup('controller:profile');
    this.controller.model = { name: 'Test User' };
    this.save = () => this.controller.saveProfile({ preventDefault() {} });
  });

  test('a new password needs the current one and 8 characters', async function (assert) {
    this.controller.formPassword = 'short';

    await this.save();

    assert.deepEqual(this.controller.fieldErrors, {
      formPassword: 'Use at least 8 characters',
      formCurrentPassword: 'Enter your current password',
    });
    assert.deepEqual(this.calls, []);
  });

  test('changes the password, saves the name and clears both fields', async function (assert) {
    this.controller.formCurrentPassword = 'old-pass';
    this.controller.formPassword = 'new-pass-1';

    await this.save();

    assert.deepEqual(this.calls, [
      [
        'changePassword',
        { currentPassword: 'old-pass', newPassword: 'new-pass-1' },
      ],
      ['/users/me', { name: 'Test User' }],
    ]);
    assert.strictEqual(this.controller.formCurrentPassword, '');
    assert.strictEqual(this.controller.formPassword, '');
  });

  test('a refused password change shows the error and saves nothing', async function (assert) {
    this.owner.lookup('service:auth').changeError = new Error(
      'Current password is incorrect',
    );
    this.controller.formCurrentPassword = 'wrong';
    this.controller.formPassword = 'new-pass-1';

    await this.save();

    assert.strictEqual(
      this.controller.errorMsg,
      'Current password is incorrect',
    );
    assert.strictEqual(this.calls.length, 1);
  });

  test('a failed name save after a password change says the password changed', async function (assert) {
    this.owner.lookup('service:auth').saveError = new Error('Request failed');
    this.controller.formCurrentPassword = 'old-pass';
    this.controller.formPassword = 'new-pass-1';

    await this.save();

    assert.strictEqual(
      this.controller.errorMsg,
      'Password changed, but the name was not saved: Request failed',
    );
    assert.strictEqual(this.controller.formPassword, '');
  });

  test('a name change alone never touches the password', async function (assert) {
    this.controller.formName = 'New Name';

    await this.save();

    assert.deepEqual(this.calls, [['/users/me', { name: 'New Name' }]]);
  });
});
