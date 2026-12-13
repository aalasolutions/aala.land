import { tracked } from '@glimmer/tracking';

// Suggestion ids carry a kind prefix, so this value never matches one.
export const ADD_AS_NEW = 'new';

// The did-you-mean answers of one import file, kept across its checks.
export default class PlaceAnswers {
  // Choices by question id; a question that leaves the plan keeps its answer in case it returns.
  @tracked answers = {};
  // The answers the current plan was checked with.
  @tracked checkedAnswers = this.answers;
  @tracked questions = [];

  get unanswered() {
    return this.questions.filter(({ id }) => !this.answers[id]).length;
  }

  get outdated() {
    return this.answers !== this.checkedAnswers;
  }

  // Only questions of the latest plan are answered; the API refuses any other.
  get answersToSend() {
    return this.questions
      .filter(({ id }) => this.answers[id])
      .map(({ id: questionId }) => {
        const use = this.answers[questionId];
        return use === ADD_AS_NEW
          ? { questionId, addAsNew: true }
          : { questionId, use };
      });
  }

  answer(questionId, choice) {
    this.answers = { ...this.answers, [questionId]: choice };
  }

  // Takes the questions of a plan checked with `sent`; returns whether an answer still has to be checked.
  merge(questions, sent) {
    const sentIds = new Set(sent.map(({ questionId }) => questionId));
    const answers = { ...this.answers };
    let unsent = false;
    for (const { id, answer, suggestions } of questions) {
      if (!answers[id] || answer) continue;
      const offered =
        answers[id] === ADD_AS_NEW ||
        suggestions.some((suggestion) => suggestion.id === answers[id]);
      if (sentIds.has(id) || !offered) delete answers[id];
      else unsent = true;
    }
    // Known questions keep their position, so nothing moves under the reader; new ones go last.
    const byId = new Map(questions.map((question) => [question.id, question]));
    const known = this.questions.map(({ id }) => id);
    const ids = new Set([
      ...known.filter((id) => byId.has(id)),
      ...byId.keys(),
    ]);
    this.questions = [...ids].map((id) => byId.get(id));
    this.answers = answers;
    this.checkedAnswers = unsent ? null : answers;
    return unsent;
  }

  clear() {
    this.answers = {};
    this.checkedAnswers = this.answers;
    this.questions = [];
  }
}
