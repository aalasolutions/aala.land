import { pushTo } from '../import-validation';
import { isOneEdit } from './one-edit';
import type { LookForm } from './place-name';

export const LOOK_ALIKE_CUTOFF = 0.5;
export const MAX_SUGGESTIONS = 3;

// More than are shown, because choices that repeat each other are dropped afterwards.
const MAX_FOUND = 20;
const TRIM_AT = 10 * MAX_FOUND;

export interface LookAlike<T> {
  value: T;
  score: number;
}

interface Bucket<T> {
  values: T[];
  letters: string[][];
  sizes: number[];
  postings: Map<string, number[]>;
  edits: Map<string, number[]>;
}

// Names are kept apart by their marks, then counted by shared trigrams, so names are never compared pair by pair.
export class LookAlikes<T> {
  private readonly buckets = new Map<string, Bucket<T>>();

  add(form: LookForm, value: T): void {
    let bucket = this.buckets.get(form.marks);
    if (!bucket) {
      bucket = {
        values: [],
        letters: [],
        sizes: [],
        postings: new Map(),
        edits: new Map(),
      };
      this.buckets.set(form.marks, bucket);
    }
    const index = bucket.values.push(value) - 1;
    bucket.letters.push(form.letters);
    bucket.sizes.push(form.trigrams.size);
    for (const trigram of form.trigrams) {
      pushTo(bucket.postings, trigram, index);
    }
    for (const key of form.editKeys) pushTo(bucket.edits, key, index);
  }

  // The closest first; of equal scores, the one added first.
  search(form: LookForm): LookAlike<T>[] {
    const bucket = this.buckets.get(form.marks);
    if (!bucket) return [];
    const shared = new Uint16Array(bucket.values.length);
    for (const trigram of form.trigrams) {
      for (const index of bucket.postings.get(trigram) ?? []) {
        shared[index] += 1;
      }
    }
    const edited = withinOneEdit(form, bucket);
    const scoreOf = (count: number, value: number) =>
      count / (form.trigrams.size + bucket.sizes[value] - count || 1);
    let found: LookAlike<number>[] = [];
    let cutoff = LOOK_ALIKE_CUTOFF;
    shared.forEach((count, value) => {
      const score = scoreOf(count, value);
      if (score < cutoff || edited.has(value)) return;
      found.push({ value, score });
      if (found.length < TRIM_AT) return;
      found = closest(found);
      cutoff = found[MAX_FOUND - 1].score;
    });
    edited.forEach((score, value) =>
      found.push({
        value,
        score: Math.max(score, scoreOf(shared[value], value)),
      }),
    );
    return closest(found).map(({ value, score }) => ({
      value: bucket.values[value],
      score,
    }));
  }
}

function closest(found: LookAlike<number>[]): LookAlike<number>[] {
  return found
    .sort((a, b) => b.score - a.score || a.value - b.value)
    .slice(0, MAX_FOUND);
}

// Scored by the share of letters kept, always below the 1 of names with the same trigrams.
function withinOneEdit<T>(
  { letters, editKeys }: LookForm,
  bucket: Bucket<T>,
): Map<number, number> {
  const scores = new Map<number, number>();
  for (const key of editKeys) {
    for (const index of bucket.edits.get(key) ?? []) {
      const other = bucket.letters[index];
      if (!scores.has(index) && isOneEdit(letters, other)) {
        scores.set(index, 1 - 1 / Math.max(letters.length, other.length));
      }
    }
  }
  return scores;
}
