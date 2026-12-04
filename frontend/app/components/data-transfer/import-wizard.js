import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { action } from '@ember/object';
import { service } from '@ember/service';
import { cancelDebounce, debounceTask } from 'ember-lifeline';
import { canImport, tierSentence } from 'land/utils/feature-gate';
import { saveResponseAsFile } from 'land/utils/download';
import { guidFor } from '@ember/object/internals';
import { formatNumber } from 'land/helpers/format-number';
import PlaceAnswers from 'land/utils/place-answers';

export const IMPORT_ACCEPT = '.csv,.xlsx';
export const IMPORT_MAX_BYTES = 5 * 1024 * 1024;
export const RECHECK_DELAY_MS = 1000;

const STATUS_TAGS = {
  error: { variant: 'danger', text: 'Error' },
  skip: { variant: 'warning', text: 'Skipped' },
  add: { variant: 'info', text: 'Note' },
};

const COUNTS_DESCRIPTION =
  'Skipped rows already exist or repeat an earlier row in the file. Rows with errors are not imported; fix them in the file and upload it again later. A Reason column is not imported.';

const rowCount = (count) => formatNumber([count], { unit: 'row' });

// Upload, confirm and result steps for any registered transfer entity; the entity-specific copy and columns arrive as args.
export default class DataTransferImportWizardComponent extends Component {
  @service dataTransfer;
  @service region;
  @service router;
  @service session;
  @service notifications;

  @tracked step = 'upload';
  @tracked file = null;
  @tracked regionCode = '';
  @tracked plan = null;
  @tracked result = null;
  @tracked busy = false;
  @tracked rechecking = false;
  @tracked uploadError = null;

  placeAnswers = new PlaceAnswers();
  accept = IMPORT_ACCEPT;
  maxBytes = IMPORT_MAX_BYTES;
  lockedTitle = tierSentence('import');
  // Bumped when the wizard, file or region changes, so a response for the old one is dropped.
  requestSeq = 0;
  statusId = `import-status-${guidFor(this)}`;

  get entity() {
    return this.args.entity;
  }

  get confirmTitle() {
    const { willAdd, willSkip, failed } = this.plan;
    const errors = failed === 1 ? 'has an error' : 'have errors';
    const upTo = this.waitingRows ? 'up to ' : '';
    return `Will add ${upTo}${rowCount(willAdd)}, skip ${rowCount(willSkip)}, and ${rowCount(failed)} ${errors}`;
  }

  get confirmDescription() {
    const { waitingRows } = this;
    if (!waitingRows) return COUNTS_DESCRIPTION;
    const wait = waitingRows === 1 ? 'row waits' : 'rows wait';
    return `${formatNumber([waitingRows])} ${wait} for your answers below and may turn out to be skipped. ${COUNTS_DESCRIPTION}`;
  }

  get waitingRows() {
    return this.plan?.waitingRows ?? 0;
  }

  // Why Import is off, or that the names are settled.
  get placeStatus() {
    if (this.uploadError) return 'Check the file again to import.';
    const { unanswered, outdated, questions } = this.placeAnswers;
    if (unanswered) {
      return `Answer ${formatNumber([unanswered], { unit: 'more name', plural: 'more names' })} to import.`;
    }
    if (outdated || this.rechecking) {
      return 'Checking the file with your answers.';
    }
    if (!this.plan.willAdd) return 'There are no rows to import.';
    return questions.length ? 'All names are answered.' : '';
  }

  get resultTitle() {
    const { added, skipped, failed } = this.result;
    return `Added ${rowCount(added)}, skipped ${rowCount(skipped)}, ${rowCount(failed)} not imported`;
  }

  get plural() {
    return this.args.nouns?.plural ?? this.entity;
  }

  get singular() {
    return this.args.nouns?.singular ?? this.plural;
  }

  // Uploaded cells sit under `cells`, so a sheet column named like a row field (such as Status) cannot shadow it.
  get columns() {
    return [
      { name: 'Row', valuePath: 'row', width: 70 },
      { name: 'Status', valuePath: 'status', width: 110 },
      { name: 'Column', valuePath: 'column', width: 130 },
      { name: 'Reason', valuePath: 'reason', width: 400 },
      ...(this.args.valueColumns ?? []).map((column) => ({
        ...column,
        valuePath: `cells.${column.valuePath}`,
      })),
    ];
  }

  get locked() {
    return !canImport(this.session);
  }

  get regions() {
    return this.region.regions ?? [];
  }

  get needsRegionPick() {
    return Boolean(this.args.showRegionPicker) && this.regions.length > 1;
  }

  get regionOptions() {
    return this.regions.map((region) => ({
      value: region.code,
      label: region.name,
    }));
  }

  get canCheck() {
    return Boolean(this.file) && !this.busy;
  }

  get fileErrors() {
    return this.plan?.fileErrors ?? [];
  }

  // Skipped and failed rows, plus added rows that carry a note such as an owner that was not found.
  get problemRows() {
    return (this.plan?.rows ?? [])
      .filter((row) => row.status !== 'add' || row.reason)
      .map((row) => ({
        id: String(row.row),
        row: row.row,
        status: row.status,
        column: row.column ?? '',
        reason: row.reason ?? '',
        cells: row.values ?? {},
      }));
  }

  get canConfirm() {
    return (
      (this.plan?.willAdd ?? 0) > 0 &&
      !this.busy &&
      !this.placeAnswers.unanswered &&
      !this.placeAnswers.outdated &&
      !this.rechecking &&
      !this.uploadError
    );
  }

  // Error rows only: skipped rows are not failures and noted rows import.
  get plannedFailedRows() {
    return (this.plan?.rows ?? []).filter((row) => row.status === 'error');
  }

  get failedRows() {
    return this.step === 'confirm'
      ? this.plannedFailedRows
      : (this.result?.failedRows ?? []);
  }

  // Imported rows that carry a remark, each with the absolute URL of its detail page.
  get notes() {
    const config = this.args.notes;
    if (!config) return [];
    return (this.result?.notes ?? []).map((note) => {
      const models = [...(note.parentIds ?? []), note.id];
      return {
        id: note.id,
        row: note.row,
        reason: note.reason,
        cells: note.values ?? {},
        models,
        href: `${window.location.origin}${this.router.urlFor(config.route, ...models)}`,
      };
    });
  }

  get noteColumns() {
    return [
      { name: 'Row', valuePath: 'row', width: 70 },
      ...(this.args.notes?.columns ?? []).map((column) => ({
        ...column,
        valuePath: `cells.${column.valuePath}`,
      })),
      { name: 'Reason', valuePath: 'reason', width: 400 },
    ];
  }

  get noteLinkKey() {
    const column = (this.args.notes?.columns ?? []).find((c) => c.link);
    return column ? `cells.${column.valuePath}` : null;
  }

  statusTag = (status) => STATUS_TAGS[status] ?? STATUS_TAGS.add;

  getRowClass = (row) => (row?.status === 'skip' ? 'is-muted' : '');

  @action setFile(file) {
    this.reset();
    this.file = file;
  }

  @action setRegion(value) {
    this.dropRequest();
    this.regionCode = value ?? '';
  }

  dropRequest() {
    this.requestSeq += 1;
    this.busy = false;
  }

  @action async check() {
    if (!this.canCheck) return;
    const plan = await this.sendUpload((file, regionCode) =>
      this.dataTransfer.preview(this.entity, file, regionCode),
    );
    if (plan) {
      this.showPlan(plan);
      this.step = 'confirm';
    }
  }

  @action async confirm() {
    if (!this.canConfirm) return;
    const result = await this.sendUpload((file, regionCode) =>
      this.dataTransfer.commit(
        this.entity,
        file,
        regionCode,
        this.placeAnswers.answersToSend,
      ),
    );
    if (result) {
      this.result = result;
      this.step = 'result';
    }
  }

  @action answer(questionId, choice) {
    if (this.busy) return;
    this.placeAnswers.answer(questionId, choice);
    this.scheduleRecheck();
  }

  scheduleRecheck() {
    debounceTask(this, 'recheck', RECHECK_DELAY_MS);
  }

  // One check at a time; answers given while it runs drop its response and schedule the next one.
  async recheck() {
    if (this.rechecking || this.busy) return;
    const seq = ++this.requestSeq;
    const { answers, answersToSend } = this.placeAnswers;
    this.rechecking = true;
    this.uploadError = null;
    let plan = null;
    let failure = null;
    try {
      plan = await this.dataTransfer.preview(
        this.entity,
        this.file,
        this.regionCode || undefined,
        answersToSend,
      );
    } catch (error) {
      failure = error.message;
    }
    if (seq !== this.requestSeq || this.isDestroying) return;
    this.rechecking = false;
    if (answers !== this.placeAnswers.answers) {
      this.scheduleRecheck();
    } else if (failure) {
      this.uploadError = failure;
    } else {
      this.showPlan(plan, answersToSend);
    }
  }

  // The button leaves with the error, so focus moves to the status line first.
  @action recheckNow() {
    document.getElementById(this.statusId)?.focus();
    this.recheck();
  }

  showPlan(plan, sent = []) {
    this.plan = plan;
    const unsent = this.placeAnswers.merge(plan.questions ?? [], sent);
    if (unsent) this.scheduleRecheck();
  }

  // Runs one upload call; returns null when it failed or the wizard was reset meanwhile.
  async sendUpload(send) {
    const seq = ++this.requestSeq;
    this.busy = true;
    try {
      const response = await send(this.file, this.regionCode || undefined);
      return seq === this.requestSeq ? response : null;
    } catch (error) {
      if (seq === this.requestSeq) this.reportUploadError(error.message);
      return null;
    } finally {
      if (seq === this.requestSeq) this.busy = false;
    }
  }

  // On the confirm screen of a file with places, a failed import offers a fresh check.
  reportUploadError(message) {
    if (this.args.places && this.step === 'confirm') {
      this.uploadError = message;
    } else {
      this.notifications.error(message);
    }
  }

  @action async downloadTemplate(format) {
    try {
      const response = await this.dataTransfer.template(this.entity, format);
      await saveResponseAsFile(response, `${this.entity}-template.${format}`);
    } catch (error) {
      this.notifications.error(error.message);
    }
  }

  @action async downloadFailed(format) {
    try {
      const rows = this.failedRows.map((row) => ({
        values: row.values,
        reason: row.reason,
        column: row.column,
      }));
      const response = await this.dataTransfer.failedFile(
        this.entity,
        rows,
        format,
      );
      await saveResponseAsFile(
        response,
        `${this.entity}-not-imported.${format}`,
      );
    } catch (error) {
      this.notifications.error(error.message);
    }
  }

  @action async downloadNotes(format) {
    try {
      const keys = (this.args.notes?.columns ?? []).map((c) => c.valuePath);
      const rows = this.notes.map((note) => ({
        values: {
          ...Object.fromEntries(keys.map((key) => [key, note.cells[key]])),
          link: note.href,
        },
        reason: note.reason,
      }));
      const response = await this.dataTransfer.notesFile(
        this.entity,
        rows,
        format,
      );
      await saveResponseAsFile(
        response,
        `${this.args.notes.fileStem}.${format}`,
      );
    } catch (error) {
      this.notifications.error(error.message);
    }
  }

  @action reset() {
    this.dropRequest();
    this.step = 'upload';
    this.file = null;
    this.plan = null;
    this.result = null;
    cancelDebounce(this, 'recheck');
    this.placeAnswers.clear();
    this.rechecking = false;
    this.uploadError = null;
  }
}
