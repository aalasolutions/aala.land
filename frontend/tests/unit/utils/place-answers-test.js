import { module, test } from 'qunit';
import { setupTest } from 'land/tests/helpers';
import PlaceAnswers, { ADD_AS_NEW } from 'land/utils/place-answers';

const question = (id, answer = null) => ({
  id,
  answer,
  suggestions: [{ id: `saved:${id}` }],
});

const ids = (places) => places.questions.map(({ id }) => id);

module('Unit | Utility | place-answers', function (hooks) {
  setupTest(hooks);

  test('counts and sends the answers of the latest questions only', function (assert) {
    const places = new PlaceAnswers();
    places.merge([question('a'), question('b'), question('c')], []);
    assert.strictEqual(places.unanswered, 3);
    assert.false(places.outdated);

    places.answer('a', 'saved:a');
    places.answer('b', ADD_AS_NEW);
    places.answer('gone', ADD_AS_NEW);
    assert.strictEqual(places.unanswered, 1);
    assert.true(places.outdated);
    assert.deepEqual(places.answersToSend, [
      { questionId: 'a', use: 'saved:a' },
      { questionId: 'b', addAsNew: true },
    ]);
  });

  test('keeps known questions in place and puts new ones last', function (assert) {
    const places = new PlaceAnswers();
    places.merge([question('a'), question('b')], []);
    places.merge([question('new'), question('b'), question('a')], []);
    assert.deepEqual(ids(places), ['a', 'b', 'new']);
    places.merge([question('new'), question('a')], []);
    assert.deepEqual(ids(places), ['a', 'new']);
  });

  test('opens a refused or withdrawn answer and reports one that was not sent', function (assert) {
    const places = new PlaceAnswers();
    places.answer('a', 'saved:a');
    places.answer('b', 'saved:gone');
    assert.false(
      places.merge(
        [question('a'), question('b')],
        [{ questionId: 'a', use: 'saved:a' }],
      ),
    );
    assert.deepEqual(places.answers, {});
    assert.false(places.outdated);

    places.answer('a', 'saved:a');
    assert.true(places.merge([question('a')], []));
    assert.true(places.outdated, 'it waits for another check');

    places.clear();
    assert.deepEqual(ids(places), []);
    assert.false(places.outdated);
  });
});
