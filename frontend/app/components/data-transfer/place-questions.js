import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { action } from '@ember/object';
import { modifier } from 'ember-modifier';
import { formatNumber } from 'land/helpers/format-number';
import { ADD_AS_NEW } from 'land/utils/place-answers';

export const QUESTIONS_PER_PAGE = 10;

const LEVELS = { city: 'City', locality: 'Locality', asset: 'Asset' };

function suggestionNote({ kind, population }) {
  if (kind === 'saved') return 'already saved';
  if (kind === 'file') return 'another name in this file';
  return population
    ? `known city, about ${formatNumber([population], { unit: 'person', plural: 'people' })}`
    : 'known city';
}

// The did-you-mean questions of an import plan; the answers live in utils/place-answers.
export default class DataTransferPlaceQuestionsComponent extends Component {
  @tracked requestedPage = 1;
  @tracked focusRequest = null;

  perPage = QUESTIONS_PER_PAGE;
  addAsNew = ADD_AS_NEW;

  focusWhenRequested = modifier((element, [id]) => {
    const request = this.focusRequest;
    if (request?.id !== id || request.done) return;
    // Untracked, so the request is used once without a tracked write during render.
    request.done = true;
    element.focus({ preventScroll: true });
    element.scrollIntoView({ block: 'start' });
  });

  get total() {
    return this.args.questions.length;
  }

  get page() {
    const last = Math.max(1, Math.ceil(this.total / this.perPage));
    return Math.min(this.requestedPage, last);
  }

  get visible() {
    const start = (this.page - 1) * this.perPage;
    return this.args.questions
      .slice(start, start + this.perPage)
      .map((question) => ({
        ...question,
        levelName: LEVELS[question.level],
        chosen: this.args.answers[question.id],
        choices: question.suggestions.map((suggestion) => ({
          ...suggestion,
          note: suggestionNote(suggestion),
        })),
      }));
  }

  get firstUnanswered() {
    return this.args.questions.findIndex(({ id }) => !this.args.answers[id]);
  }

  get hasUnanswered() {
    return this.firstUnanswered !== -1;
  }

  get progress() {
    const answered = this.args.questions.filter(
      ({ id }) => this.args.answers[id],
    ).length;
    return `${formatNumber([answered])} of ${formatNumber([this.total])} answered`;
  }

  @action goToPage(page) {
    this.show((page - 1) * this.perPage);
  }

  @action goToUnanswered() {
    this.show(this.firstUnanswered);
  }

  show(index) {
    this.requestedPage = Math.floor(index / this.perPage) + 1;
    this.focusRequest = { id: this.args.questions[index].id, done: false };
  }
}
