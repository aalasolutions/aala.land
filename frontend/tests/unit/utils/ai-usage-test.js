import { module, test } from 'qunit';
import {
  AI_KEY_BROKEN,
  AI_KEY_UNLIMITED,
  byokUsageLabel,
  parseAiUsage,
} from 'land/utils/ai-usage';

module('Unit | Utility | ai-usage', function () {
  test('parseAiUsage reads the key status, null when absent', function (assert) {
    assert.strictEqual(
      parseAiUsage({ data: { byok: true, keyStatus: 'quota_exhausted' } })
        .keyStatus,
      'quota_exhausted',
    );
    assert.strictEqual(parseAiUsage({ byok: false }).keyStatus, null);
    assert.strictEqual(parseAiUsage(null).keyStatus, null);
  });

  test('a quota-exhausted key tells the company admin it resumes with quota', function (assert) {
    assert.strictEqual(
      byokUsageLabel(true, 'quota_exhausted', true),
      'Your AI key account has run out of quota. AI replies resume once it has quota again.',
    );
  });

  test('a quota-exhausted key tells any other role to contact the company admin', function (assert) {
    assert.strictEqual(
      byokUsageLabel(true, 'quota_exhausted', false),
      'AI replies are paused, the AI key account has no quota. Contact your company admin.',
    );
  });

  test('other statuses keep the unlimited and broken lines for every role', function (assert) {
    for (const isAdmin of [true, false]) {
      assert.strictEqual(
        byokUsageLabel(true, 'valid', isAdmin),
        AI_KEY_UNLIMITED,
      );
      assert.strictEqual(
        byokUsageLabel(false, 'invalid_key', isAdmin),
        AI_KEY_BROKEN,
      );
      assert.strictEqual(
        byokUsageLabel(false, 'model_unavailable', isAdmin),
        AI_KEY_BROKEN,
      );
    }
  });
});
