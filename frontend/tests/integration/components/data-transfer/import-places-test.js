import { module, test } from 'qunit';
import { setupRenderingTest } from 'land/tests/helpers';
import {
  click,
  find,
  findAll,
  render,
  settled,
  triggerEvent,
  waitFor,
} from '@ember/test-helpers';
import { hbs } from 'ember-cli-htmlbars';
import Service from '@ember/service';

const EMPTY = { total: 0, places: [] };

function question(id, overrides = {}) {
  return {
    id,
    level: 'city',
    name: `Name ${id}`,
    parent: 'Punjab, PK',
    rows: 2,
    suggestions: [{ id: `saved:${id}`, kind: 'saved', name: `Saved ${id}` }],
    answer: null,
    ...overrides,
  };
}

function plan(questions = [], overrides = {}) {
  return {
    willAdd: 5,
    willSkip: 0,
    failed: 0,
    fileErrors: [],
    rows: [],
    questions,
    waitingRows: questions.filter(({ answer }) => !answer).length,
    newPlaces: { cities: EMPTY, localities: EMPTY, assets: EMPTY },
    ...overrides,
  };
}

const given = (answers = []) =>
  answers.map(({ questionId, use }) => [questionId, use ?? 'new']);

const radio = (id, choice) =>
  `[data-test-place-question="${id}"] [data-test-place-choice="${choice}"] input`;

const STATUS = '[data-test-import-status]';
const IMPORT = '[data-test-import-confirm-button]';

module(
  'Integration | Component | data-transfer/import-places',
  function (hooks) {
    setupRenderingTest(hooks);

    hooks.beforeEach(function () {
      const context = this;
      this.owner.setupRouter();
      this.previews = [];
      this.commits = [];
      this.toasts = [];
      this.questions = [question('a')];
      // Answers what was sent, as the API does.
      this.respond = (answers = []) =>
        plan(
          this.questions.map((asked) => {
            const found = answers.find(
              ({ questionId }) => questionId === asked.id,
            );
            const answer = found?.use ? { use: found.use } : { addAsNew: true };
            return { ...asked, answer: found ? answer : null };
          }),
        );
      this.commitRespond = () => ({
        added: 5,
        skipped: 0,
        failed: 0,
        failedRows: [],
        notes: [],
      });
      this.owner.register(
        'service:session',
        class extends Service {
          data = {
            authenticated: {
              user: { role: 'company_admin' },
              subscriptionTier: 'PRO',
            },
          };
        },
      );
      this.owner.register(
        'service:region',
        class extends Service {
          regions = [];
        },
      );
      this.owner.register(
        'service:data-transfer',
        class extends Service {
          async preview(entity, file, regionCode, answers) {
            context.previews.push(given(answers));
            return context.respond(answers);
          }
          async commit(entity, file, regionCode, answers) {
            context.commits.push(given(answers));
            return context.commitRespond();
          }
        },
      );
      this.owner.register(
        'service:notifications',
        class extends Service {
          error(message) {
            context.toasts.push(message);
          }
        },
      );
      this.check = async () => {
        await triggerEvent('[data-test-file-drop-input]', 'change', {
          files: [new File(['x'], 'units.csv', { type: 'text/csv' })],
        });
        await click('[data-test-import-check]');
      };
      this.start = async () => {
        await render(hbs`<DataTransfer::ImportUnits />`);
        await this.check();
      };
    });

    test('shows a question in plain words and holds Import until it is answered', async function (assert) {
      this.questions = [
        question('a', {
          name: 'Lahor',
          rows: 12,
          suggestions: [
            { id: 'saved:1', kind: 'saved', name: 'Lahore' },
            {
              id: 'reference:2',
              kind: 'reference',
              name: 'Lahora',
              population: 5000,
            },
            { id: 'reference:3', kind: 'reference', name: 'Lahori' },
            { id: 'file:4', kind: 'file', name: 'Lahoor' },
          ],
        }),
      ];
      await this.start();
      assert.dom('[data-test-place-progress]').hasText('0 of 1 answered');
      assert.dom('[data-test-place-progress]').hasAttribute('role', 'status');
      assert.dom('[data-test-place-name]').hasText('Lahor');
      assert.dom('[data-test-place-about]').includesText('City in Punjab, PK');
      assert.dom('[data-test-place-about]').includesText('12 rows');
      assert.deepEqual(
        findAll('[data-test-place-choice]').map((label) =>
          label.textContent.trim().replace(/\s+/g, ' '),
        ),
        [
          'Use Lahore (already saved)',
          `Use Lahora (known city, about ${(5000).toLocaleString(navigator.language)} people)`,
          'Use Lahori (known city)',
          'Use Lahoor (another name in this file)',
          'Add Lahor as new',
        ],
      );
      const group = find('[data-test-place-question]');
      assert.dom(group).hasTagName('fieldset');
      assert.ok(
        document.getElementById(group.getAttribute('aria-describedby')),
      );
      assert
        .dom('[data-test-import-counts] [data-test-wu-alert-title]')
        .hasText('Will add up to 5 rows, skip 0 rows, and 0 rows have errors');
      assert
        .dom('[data-test-import-counts]')
        .includesText(
          '1 row waits for your answers below and may turn out to be skipped.',
        );
      assert.dom(IMPORT).isDisabled().hasText('Import properties');
      assert.dom(STATUS).hasText('Answer 1 more name to import.');
      assert
        .dom(IMPORT)
        .hasAttribute('aria-describedby', find(STATUS).getAttribute('id'));

      await click(radio('a', 'saved:1'));
      assert.dom('[data-test-place-progress]').hasText('1 of 1 answered');
      assert.dom('[data-test-place-state]').hasText('Answered');
      assert.dom(radio('a', 'saved:1')).isChecked();
      assert.dom(STATUS).hasText('All names are answered.');
      assert.dom(IMPORT).isEnabled().hasText('Import 5 properties');

      await click(radio('a', 'new'));
      assert.dom(radio('a', 'new')).isChecked('an answer can be changed');
      await click(IMPORT);
      assert.deepEqual(this.previews, [[], [['a', 'saved:1']], [['a', 'new']]]);
      assert.deepEqual(this.commits, [[['a', 'new']]]);
      assert.dom('[data-test-import-result]').exists();
    });

    test('several quick answers send one check', async function (assert) {
      this.questions = [question('a'), question('b'), question('c')];
      await this.start();
      find(radio('a', 'saved:a')).click();
      find(radio('b', 'new')).click();
      find(radio('c', 'new')).click();
      find(radio('c', 'saved:c')).click();
      await waitFor('[data-test-place-answered="true"]');
      assert
        .dom(IMPORT)
        .isDisabled('Import waits for the check of these answers');
      assert.dom(STATUS).hasText('Checking the file with your answers.');
      await settled();
      assert.deepEqual(this.previews.slice(1), [
        [
          ['a', 'saved:a'],
          ['b', 'new'],
          ['c', 'saved:c'],
        ],
      ]);
      assert.dom(IMPORT).isEnabled();
    });

    test('drops a response that an answer overtook and checks again, one request at a time', async function (assert) {
      this.questions = [question('a'), question('b')];
      await this.start();
      const { respond } = this;
      let release;
      this.respond = async () => {
        this.respond = respond;
        await new Promise((resolve) => (release = resolve));
        return plan([], { willAdd: 99 });
      };
      find(radio('a', 'new')).click();
      while (!release) await new Promise((done) => setTimeout(done, 20));
      find(radio('b', 'new')).click();
      await new Promise((done) => setTimeout(done, 1200));
      assert.strictEqual(this.previews.length, 2, 'the second check waits');
      release();
      while (this.previews.length < 3)
        await new Promise((done) => setTimeout(done, 20));
      await settled();
      assert.deepEqual(this.previews[2], [
        ['a', 'new'],
        ['b', 'new'],
      ]);
      assert.dom(IMPORT).hasText('Import 5 properties', 'not the stale plan');
      assert.dom(radio('a', 'new')).isChecked();
    });

    test('new questions go last, keep nodes and focus, and gone questions are not sent', async function (assert) {
      const child = question('child', { level: 'locality' });
      this.respond = (answers = []) => {
        const choice = Object.fromEntries(
          answers.map(({ questionId, use }) => [questionId, use ?? 'new']),
        );
        const asked = [question('a'), question('b')];
        if (choice.a === 'saved:a') asked.splice(1, 0, child);
        return plan(
          asked.map((item) => ({
            ...item,
            answer: !choice[item.id]
              ? null
              : choice[item.id] === 'new'
                ? { addAsNew: true }
                : { use: choice[item.id] },
          })),
        );
      };
      await this.start();
      const second = find('[data-test-place-question="b"]');
      find(radio('a', 'saved:a')).focus();
      await click(radio('a', 'saved:a'));
      assert.deepEqual(
        findAll('[data-test-place-question]').map((el) => el.id),
        ['place-a', 'place-b', 'place-child'],
      );
      assert.strictEqual(
        find('[data-test-place-question="b"]'),
        second,
        'the same node',
      );
      assert.dom(radio('a', 'saved:a')).isFocused();
      assert.dom('[data-test-place-progress]').hasText('1 of 3 answered');

      await click(radio('child', 'new'));
      await click(radio('a', 'new'));
      assert.dom('[data-test-place-question="child"]').doesNotExist();
      await click(radio('b', 'new'));
      assert.deepEqual(this.previews.at(-1), [
        ['a', 'new'],
        ['b', 'new'],
      ]);

      await click(radio('a', 'saved:a'));
      assert
        .dom(radio('child', 'new'))
        .isChecked('the answer returns with its question');
      assert.deepEqual(
        this.previews.at(-1),
        [
          ['a', 'saved:a'],
          ['b', 'new'],
          ['child', 'new'],
        ],
        'and is checked',
      );
      assert.dom(IMPORT).isEnabled();
    });

    test('an answer the check does not accept is open again', async function (assert) {
      await this.start();
      this.respond = () => plan([question('a')]);
      await click(radio('a', 'saved:a'));
      assert.dom(radio('a', 'saved:a')).isNotChecked();
      assert.dom('[data-test-place-progress]').hasText('0 of 1 answered');
      assert.dom(IMPORT).isDisabled();
    });

    test('a failed check keeps the answers and offers another', async function (assert) {
      await this.start();
      const { respond } = this;
      this.respond = () => {
        throw new Error('No connection.');
      };
      await click(radio('a', 'saved:a'));
      assert
        .dom('[data-test-import-upload-error]')
        .includesText('No connection.')
        .includesText('Your answers are kept.');
      assert.dom(radio('a', 'saved:a')).isChecked();
      assert.dom(IMPORT).isDisabled();
      assert.dom(STATUS).hasText('Check the file again to import.');
      assert.deepEqual(this.toasts, []);

      this.respond = respond;
      await click('[data-test-import-recheck]');
      assert.dom('[data-test-import-upload-error]').doesNotExist();
      assert.dom(STATUS).isFocused();
      assert.dom(IMPORT).isEnabled();
    });

    test('a refused import shows the message, then a fresh check keeps the valid answers', async function (assert) {
      this.questions = [question('a'), question('b')];
      await this.start();
      await click(radio('a', 'saved:a'));
      await click(radio('b', 'saved:b'));
      const message = 'The places changed since this file was checked.';
      this.commitRespond = () => {
        throw new Error(message);
      };
      await click(IMPORT);
      assert
        .dom('[data-test-import-step]')
        .hasAttribute('data-test-import-step', 'confirm');
      assert.dom('[data-test-import-upload-error]').includesText(message);
      assert.dom(IMPORT).isDisabled();

      this.questions = [question('a'), question('c')];
      await click('[data-test-import-recheck]');
      assert.dom(radio('a', 'saved:a')).isChecked();
      assert.dom('[data-test-place-question="b"]').doesNotExist();
      assert.dom(STATUS).hasText('Answer 1 more name to import.');
      await click(radio('c', 'new'));
      assert.deepEqual(this.previews.at(-1), [
        ['a', 'saved:a'],
        ['c', 'new'],
      ]);
      assert.dom(IMPORT).isEnabled();
    });

    test('choosing another file clears the answers and stops the pending check', async function (assert) {
      await this.start();
      find(radio('a', 'new')).click();
      find('[data-test-import-choose-another]').click();
      await settled();
      await this.check();
      assert.deepEqual(this.previews, [[], []]);
      assert.dom(radio('a', 'new')).isNotChecked();
      assert.dom('[data-test-place-progress]').hasText('0 of 1 answered');
    });

    test('a running check of the answers is dropped when another file is chosen', async function (assert) {
      await this.start();
      const { respond } = this;
      let release;
      this.respond = () => new Promise((resolve) => (release = resolve));
      find(radio('a', 'new')).click();
      while (!release) await new Promise((done) => setTimeout(done, 20));
      await click('[data-test-import-choose-another]');
      this.respond = respond;
      await this.check();
      release(plan([], { willAdd: 99 }));
      await settled();
      assert.dom('[data-test-place-progress]').hasText('0 of 1 answered');
      assert.deepEqual(this.previews, [[], [['a', 'new']], []]);
    });

    test('a question that comes back does not take the focus again', async function (assert) {
      this.questions = ['a', 'b', 'c'].map((id) => question(id));
      await this.start();
      await click('[data-test-place-unanswered]');
      assert.dom('[data-test-place-question="a"]').isFocused();

      const [first, ...others] = this.questions;
      this.questions = others;
      await click(radio('b', 'new'));
      assert.dom('[data-test-place-question="a"]').doesNotExist();

      this.questions = [...others, first];
      find(radio('c', 'new')).focus();
      await click(radio('c', 'new'));
      assert.dom('[data-test-place-question="a"]').exists();
      assert.dom(radio('c', 'new')).isFocused();

      await click('[data-test-place-unanswered]');
      assert
        .dom('[data-test-place-question="a"]')
        .isFocused('a new request still works');
    });

    test('300 questions are paged and the first unanswered one is one click away', async function (assert) {
      this.questions = Array.from({ length: 300 }, (_, i) => question(`q${i}`));
      await this.start();
      assert.dom('[data-test-place-question]').exists({ count: 10 });
      await click('[data-test-place-pages] [data-test-wu-pagination-next]');
      assert.dom('[data-test-place-question="q10"]').isFocused();
      await click('[data-test-place-unanswered]');
      assert.dom('[data-test-place-question="q0"]').isFocused();
      await click(radio('q0', 'new'));
      assert.dom('[data-test-place-progress]').hasText('1 of 300 answered');
      await click('[data-test-place-unanswered]');
      assert.dom('[data-test-place-question="q1"]').isFocused();
      await click(
        '[data-test-place-pages] [data-test-wu-pagination-page="30"]',
      );
      assert.dom('[data-test-place-question="q299"]').exists();
    });

    test('lists new places by level, says when a list is cut, and shows nothing when there are none', async function (assert) {
      const places = Array.from({ length: 50 }, (_, i) => ({
        name: `Asset ${i}`,
        parent: 'Gulberg, Lahore',
      }));
      this.respond = () =>
        plan([], {
          newPlaces: {
            cities: {
              total: 1,
              places: [{ name: 'Lahore', parent: 'Punjab, PK' }],
            },
            localities: EMPTY,
            assets: { total: 120, places },
          },
        });
      await this.start();
      assert.dom('[data-test-place-questions]').doesNotExist();
      assert.deepEqual(
        findAll('[data-test-new-places] summary').map((el) =>
          el.textContent.trim(),
        ),
        ['1 new city', '120 new assets'],
      );
      assert
        .dom('[data-test-new-places-about]')
        .hasText(
          'These places are not saved yet. Importing creates them, and other companies can then use them too.',
        );
      assert
        .dom('[data-test-new-places-note]')
        .hasText('Showing the first 50 of 120.');

      this.respond = () => plan();
      await click('[data-test-import-choose-another]');
      await this.check();
      assert.dom('[data-test-new-places]').doesNotExist();
      assert.dom(STATUS).hasText('');
    });

    test('contacts keep the toast and show nothing new', async function (assert) {
      this.questions = [];
      await render(hbs`<DataTransfer::ImportContacts />`);
      await this.check();
      assert.dom('[data-test-place-questions]').doesNotExist();
      assert.dom('[data-test-new-places]').doesNotExist();
      assert.dom(STATUS).doesNotExist();
      this.commitRespond = () => {
        throw new Error('Refused.');
      };
      await click(IMPORT);
      assert.deepEqual(this.toasts, ['Refused.']);
      assert.dom('[data-test-import-upload-error]').doesNotExist();
      assert.dom(IMPORT).isEnabled();
    });
  },
);
