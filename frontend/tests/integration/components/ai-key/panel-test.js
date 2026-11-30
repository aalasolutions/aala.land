import { module, test } from 'qunit';
import { setupRenderingTest } from 'land/tests/helpers';
import {
  click,
  fillIn,
  find,
  render,
  select,
  settled,
} from '@ember/test-helpers';
import { hbs } from 'ember-cli-htmlbars';
import Service from '@ember/service';

const STORED = {
  enabled: true,
  provider: 'anthropic',
  model: 'claude-test-1',
  keyLast4: 'ab12',
  status: 'valid',
  checkedAt: '2026-11-20T10:00:00.000Z',
};

const MODELS = [
  {
    id: 'claude-test-1',
    name: 'Claude Test One',
    maxInputTokens: 200000,
    maxOutputTokens: 64000,
  },
  { id: 'claude-test-2', name: 'Claude Test Two' },
];

module('Integration | Component | ai-key/panel', function (hooks) {
  setupRenderingTest(hooks);

  hooks.beforeEach(function () {
    const calls = [];
    this.calls = calls;
    this.responses = {};
    const responses = this.responses;
    this.owner.register(
      'service:auth',
      class extends Service {
        async fetchJson(path, options = {}) {
          const method = options.method ?? 'GET';
          const body = options.body ? JSON.parse(options.body) : undefined;
          calls.push({ method, path, body });
          const handler = responses[`${method} ${path}`];
          if (!handler) return { success: true, data: null };
          return handler(body);
        }
      },
    );
    this.owner.register(
      'service:region',
      class extends Service {
        activeRegion = null;
      },
    );
    this.changes = [];
    this.set('onChange', (config) => this.changes.push(config));
  });

  test('renders the empty form on a paid plan', async function (assert) {
    await render(hbs`<AiKey::Panel @config={{null}} @tier="PRO" />`);

    assert.dom('[data-test-ai-key-form]').exists();
    assert.dom('[data-test-ai-key-stored]').doesNotExist();
    assert.dom('[data-test-ai-key-input]').hasAttribute('type', 'password');
    assert.dom('[data-test-ai-key-input]').hasValue('');
    assert.dom('[data-test-ai-key-test]').isDisabled();
    assert.dom('[data-test-ai-key-model-select]').isDisabled();
    assert.dom('[data-test-ai-key-save]').isDisabled();
  });

  test('test key sends the typed key and fills the model dropdown', async function (assert) {
    this.responses['POST /ai/provider/models'] = () => ({
      success: true,
      data: MODELS,
    });
    await render(hbs`<AiKey::Panel @config={{null}} @tier="PRO" />`);

    await select('[data-test-ai-key-provider-select]', 'anthropic');
    await fillIn('[data-test-ai-key-input]', 'sk-test-key');
    await click('[data-test-ai-key-test]');

    const call = this.calls.find((c) => c.path === '/ai/provider/models');
    assert.deepEqual(call.body, {
      provider: 'anthropic',
      apiKey: 'sk-test-key',
    });
    assert.dom('[data-test-ai-key-model-select]').isNotDisabled();
    assert
      .dom('[data-test-ai-key-model-select] [data-test-wu-select-option]')
      .exists({ count: 2 });
    assert
      .dom('[data-test-ai-key-model-select] [data-test-wu-select-option]')
      .hasText('Claude Test One');

    await select('[data-test-ai-key-model-select]', 'claude-test-1');
    assert
      .dom('[data-test-ai-key-form]')
      .includesText('Input up to 200,000 tokens, output up to 64,000 tokens.');
    assert.dom('[data-test-ai-key-save]').isNotDisabled();
  });

  test('a rejected key shows the fixed message, never the raw error', async function (assert) {
    this.responses['POST /ai/provider/models'] = () => {
      throw new Error('upstream 401: {"error":"invalid x-api-key"}');
    };
    await render(hbs`<AiKey::Panel @config={{null}} @tier="PRO" />`);

    await select('[data-test-ai-key-provider-select]', 'openai');
    await fillIn('[data-test-ai-key-input]', 'sk-bad');
    await click('[data-test-ai-key-test]');

    assert
      .dom('[data-test-ai-key-error]')
      .hasText(
        'Could not load models for this key. Check the key and try again.',
      );
    assert.dom('[data-test-ai-key-panel]').doesNotIncludeText('x-api-key');
  });

  test('save sends provider, model and key, then shows the stored state', async function (assert) {
    this.responses['POST /ai/provider/models'] = () => ({
      success: true,
      data: MODELS,
    });
    this.responses['PUT /ai/provider'] = () => ({
      success: true,
      data: STORED,
    });
    await render(
      hbs`<AiKey::Panel @config={{null}} @tier="PRO" @onChange={{this.onChange}} />`,
    );

    await select('[data-test-ai-key-provider-select]', 'anthropic');
    await fillIn('[data-test-ai-key-input]', 'sk-test-key');
    await click('[data-test-ai-key-test]');
    await select('[data-test-ai-key-model-select]', 'claude-test-1');
    await click('[data-test-ai-key-save]');

    const put = this.calls.find((c) => c.method === 'PUT');
    assert.strictEqual(put.path, '/ai/provider');
    assert.deepEqual(put.body, {
      provider: 'anthropic',
      model: 'claude-test-1',
      apiKey: 'sk-test-key',
    });
    assert.dom('[data-test-ai-key-stored]').exists();
    assert.dom('[data-test-ai-key-provider]').hasText('Anthropic');
    assert.dom('[data-test-ai-key-last4]').hasText('••••ab12');
    assert.dom('[data-test-ai-key-model]').hasText('claude-test-1');
    assert
      .dom('[data-test-ai-key-status="valid"]')
      .hasText('The key is working.');
    assert.dom('[data-test-ai-key-checked]').exists();
    assert.dom('[data-test-ai-key-toggle]').hasText('Turn off');
    assert.dom('[data-test-ai-key-remove]').exists();
    assert.dom('[data-test-ai-key-input]').hasValue('');
    assert.dom('[data-test-ai-key-success]').hasText('Key saved.');
    assert.deepEqual(this.changes, [STORED]);
  });

  test('a failed save check shows its fixed message and stores nothing', async function (assert) {
    this.responses['POST /ai/provider/models'] = () => ({
      success: true,
      data: MODELS,
    });
    this.responses['PUT /ai/provider'] = () => {
      throw new Error('This model cannot use tools');
    };
    await render(hbs`<AiKey::Panel @config={{null}} @tier="PRO" />`);

    await select('[data-test-ai-key-provider-select]', 'anthropic');
    await fillIn('[data-test-ai-key-input]', 'sk-test-key');
    await click('[data-test-ai-key-test]');
    await select('[data-test-ai-key-model-select]', 'claude-test-2');
    await click('[data-test-ai-key-save]');

    assert
      .dom('[data-test-ai-key-error]')
      .hasText('This model cannot use tools.');
    assert.dom('[data-test-ai-key-stored]').doesNotExist();
  });

  test('a stored key lists models without sending a key', async function (assert) {
    this.responses['POST /ai/provider/models'] = () => ({
      success: true,
      data: MODELS,
    });
    this.set('config', STORED);
    await render(hbs`<AiKey::Panel @config={{this.config}} @tier="PRO" />`);

    assert.dom('[data-test-ai-key-test]').isNotDisabled();
    await click('[data-test-ai-key-test]');

    const call = this.calls.find((c) => c.path === '/ai/provider/models');
    assert.deepEqual(call.body, { provider: 'anthropic' });
    assert.dom('[data-test-ai-key-model-select]').hasValue('claude-test-1');
  });

  test('turn off posts the toggle and shows the view it returns', async function (assert) {
    this.responses['POST /ai/provider/toggle'] = () => ({
      success: true,
      data: { ...STORED, enabled: false },
    });
    this.set('config', STORED);
    await render(
      hbs`<AiKey::Panel @config={{this.config}} @tier="PRO" @onChange={{this.onChange}} />`,
    );

    await click('[data-test-ai-key-toggle]');

    const toggle = this.calls.find((c) => c.path === '/ai/provider/toggle');
    assert.deepEqual(toggle.body, { enabled: false });
    assert.notOk(
      this.calls.some((c) => c.method === 'GET'),
      'no second read of the settings',
    );
    assert.dom('[data-test-ai-key-toggle]').hasText('Turn on');
    assert.dom('[data-test-ai-key-enabled]').hasText('Off');
    assert.deepEqual(this.changes, [{ ...STORED, enabled: false }]);
  });

  test('a failed toggle shows the fixed backend message', async function (assert) {
    this.responses['POST /ai/provider/toggle'] = () => {
      throw new Error('Save a key before turning it on');
    };
    this.set('config', { ...STORED, enabled: false });
    await render(hbs`<AiKey::Panel @config={{this.config}} @tier="PRO" />`);

    await click('[data-test-ai-key-toggle]');

    assert
      .dom('[data-test-ai-key-action-error]')
      .hasText('Save a key before turning it on.');
  });

  test('model options are labeled with the backend name, falling back to the id', async function (assert) {
    this.responses['POST /ai/provider/models'] = () => ({
      success: true,
      data: [MODELS[0], { id: 'claude-test-3' }],
    });
    await render(hbs`<AiKey::Panel @config={{null}} @tier="PRO" />`);

    await select('[data-test-ai-key-provider-select]', 'anthropic');
    await fillIn('[data-test-ai-key-input]', 'sk-test-key');
    await click('[data-test-ai-key-test]');

    const labels = [
      ...find('[data-test-ai-key-model-select]').querySelectorAll(
        '[data-test-wu-select-option]',
      ),
    ].map((el) => el.textContent.trim());
    assert.deepEqual(labels, ['Claude Test One', 'claude-test-3']);
  });

  test('every fixed backend message is shown as is', async function (assert) {
    const messages = [
      'This model is not available for this key',
      'Enter the API key for this provider',
      'Saving an AI key is not available right now',
      'This plan does not include this feature.',
    ];
    this.responses['POST /ai/provider/models'] = () => ({
      success: true,
      data: MODELS,
    });
    let message = '';
    this.responses['PUT /ai/provider'] = () => {
      throw new Error(message);
    };
    await render(hbs`<AiKey::Panel @config={{null}} @tier="PRO" />`);

    await select('[data-test-ai-key-provider-select]', 'anthropic');
    await fillIn('[data-test-ai-key-input]', 'sk-test-key');
    await click('[data-test-ai-key-test]');
    await select('[data-test-ai-key-model-select]', 'claude-test-1');

    for (const text of messages) {
      message = text;
      await click('[data-test-ai-key-save]');
      assert
        .dom('[data-test-ai-key-error]')
        .hasText(text.endsWith('.') ? text : `${text}.`);
    }

    message = 'Unexpected upstream failure';
    await click('[data-test-ai-key-save]');
    assert
      .dom('[data-test-ai-key-error]')
      .hasText('Could not save the key. Please try again.');
  });

  test('provider and key are locked while a test runs', async function (assert) {
    let resolve;
    this.responses['POST /ai/provider/models'] = () =>
      new Promise((done) => (resolve = done));
    await render(hbs`<AiKey::Panel @config={{null}} @tier="PRO" />`);

    await select('[data-test-ai-key-provider-select]', 'anthropic');
    await fillIn('[data-test-ai-key-input]', 'sk-test-key');
    await click('[data-test-ai-key-test]');

    assert.dom('[data-test-ai-key-provider-select]').isDisabled();
    assert.dom('[data-test-ai-key-input]').isDisabled();

    resolve({ success: true, data: MODELS });
    await settled();

    assert.dom('[data-test-ai-key-provider-select]').isNotDisabled();
    assert.dom('[data-test-ai-key-input]').isNotDisabled();
    assert
      .dom('[data-test-ai-key-model-select] [data-test-wu-select-option]')
      .exists({ count: 2 });
  });

  test('a test result for a key no longer in the form is dropped', async function (assert) {
    let resolve;
    this.responses['POST /ai/provider/models'] = () =>
      new Promise((done) => (resolve = done));
    await render(hbs`<AiKey::Panel @config={{null}} @tier="PRO" />`);

    await select('[data-test-ai-key-provider-select]', 'anthropic');
    await fillIn('[data-test-ai-key-input]', 'sk-old-key');
    await click('[data-test-ai-key-test]');

    // Simulates a key change that lands while the request is in flight.
    find('[data-test-ai-key-input]').disabled = false;
    await fillIn('[data-test-ai-key-input]', 'sk-new-key');

    resolve({ success: true, data: MODELS });
    await settled();

    assert
      .dom('[data-test-ai-key-model-select] [data-test-wu-select-option]')
      .doesNotExist();
    assert.dom('[data-test-ai-key-model-select]').isDisabled();
    assert.dom('[data-test-ai-key-error]').doesNotExist();
  });

  test('a failed settings load shows one fixed line, not the empty form', async function (assert) {
    await render(
      hbs`<AiKey::Panel @config={{null}} @loadFailed={{true}} @tier="PRO" />`,
    );

    assert
      .dom('[data-test-ai-key-load-failed]')
      .hasText(
        'Could not load your AI key settings. Reload the page to try again.',
      );
    assert.dom('[data-test-ai-key-form]').doesNotExist();
    assert.dom('[data-test-ai-key-stored]').doesNotExist();
  });

  test('remove asks first, then deletes the key', async function (assert) {
    this.set('config', STORED);
    await render(hbs`<AiKey::Panel @config={{this.config}} @tier="PRO" />`);

    await click('[data-test-ai-key-remove]');
    assert.dom('[data-test-ai-key-remove-confirm]').exists();
    assert.notOk(this.calls.some((c) => c.method === 'DELETE'));

    await click('[data-test-wu-confirm-modal-confirm]');

    const del = this.calls.find((c) => c.method === 'DELETE');
    assert.strictEqual(del.path, '/ai/provider');
    assert.dom('[data-test-ai-key-stored]').doesNotExist();
    assert.dom('[data-test-ai-key-form]').exists();
  });

  test('a broken stored key shows its status message', async function (assert) {
    this.set('config', { ...STORED, status: 'quota_exhausted' });
    await render(hbs`<AiKey::Panel @config={{this.config}} @tier="PRO" />`);

    assert
      .dom('[data-test-ai-key-status="quota_exhausted"]')
      .includesText('run out of quota');
  });

  test('Free tier with a stored key shows only Remove and the plan sentence', async function (assert) {
    this.set('config', STORED);
    await render(hbs`<AiKey::Panel @config={{this.config}} @tier="FREE" />`);

    assert.dom('[data-test-ai-key-stored]').exists();
    assert.dom('[data-test-ai-key-remove]').exists();
    assert.dom('[data-test-ai-key-toggle]').doesNotExist();
    assert.dom('[data-test-ai-key-form]').doesNotExist();
    assert.dom('[data-test-ai-key-status]').doesNotExist();
    assert
      .dom('[data-test-ai-key-locked]')
      .includesText('This feature is on the Pro and Enterprise plans.');
  });

  test('Free tier without a key shows only the plan sentence', async function (assert) {
    await render(hbs`<AiKey::Panel @config={{null}} @tier="FREE" />`);

    assert
      .dom('[data-test-ai-key-locked]')
      .hasText('This feature is on the Pro and Enterprise plans.');
    assert.dom('[data-test-ai-key-form]').doesNotExist();
    assert.dom('[data-test-ai-key-remove]').doesNotExist();
  });
});
