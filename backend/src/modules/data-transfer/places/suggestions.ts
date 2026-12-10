import { createHash } from 'node:crypto';
import { MAX_SUGGESTIONS } from './look-alikes';
import type { PlaceLevel, PlaceSuggestion } from './place-plan';

// A missing id means commit creates the place; a waiting place hangs on an unanswered question.
export interface Place {
  level: PlaceLevel | 'region';
  id?: string;
  identity: string;
  name: string;
  key: string;
  parent: Place | null;
  waiting: boolean;
}

// One distinct name under one parent, whatever its typed forms.
export interface NameGroup {
  key: string;
  name: string;
  rows: number;
  typed: string[];
  place?: Place;
  targets?: Set<string>;
  addedAsNew?: boolean;
}

export interface Candidate {
  suggestion: PlaceSuggestion;
  // Candidates with one target are one choice.
  target: string;
  score: number;
  place: Place;
  group?: NameGroup;
}

const KIND_ORDER = { saved: 0, reference: 1, file: 2 };

export function savedCandidate(place: Place, score: number): Candidate {
  return {
    suggestion: { id: place.identity, kind: 'saved', name: place.name },
    target: place.identity,
    score,
    place,
  };
}

export function fileCandidate(
  level: PlaceLevel,
  parent: Place,
  group: NameGroup,
  score: number,
): Candidate {
  const id = `file:${placeHash(level, parent, group.key)}`;
  return {
    suggestion: { id, kind: 'file', name: group.name },
    target: id,
    score,
    place: group.place!,
    group,
  };
}

// The closest few, shown saved first, then reference cities by population, then names in the file.
export function offer(candidates: Candidate[]): Candidate[] {
  const byScore = candidates.sort(
    (a, b) => b.score - a.score || compareShown(a, b),
  );
  const choices = new Map<string, Candidate>();
  for (const candidate of byScore) {
    if (!choices.has(candidate.target)) {
      choices.set(candidate.target, candidate);
    }
  }
  return Array.from(choices.values())
    .filter(({ group }) => !isAnsweredByAnother(group, choices))
    .slice(0, MAX_SUGGESTIONS)
    .sort(compareShown);
}

// A name in the file that is itself asked about one of these choices would repeat that choice.
function isAnsweredByAnother(
  group: NameGroup | undefined,
  choices: Map<string, Candidate>,
): boolean {
  if (!group?.targets || group.addedAsNew) return false;
  return Array.from(group.targets).some((target) => choices.has(target));
}

function compareShown(a: Candidate, b: Candidate): number {
  return (
    KIND_ORDER[a.suggestion.kind] - KIND_ORDER[b.suggestion.kind] ||
    (b.suggestion.population ?? 0) - (a.suggestion.population ?? 0) ||
    b.score - a.score ||
    compare(a.suggestion.name, b.suggestion.name) ||
    compare(a.suggestion.id, b.suggestion.id)
  );
}

export function placeHash(
  level: PlaceLevel,
  parent: Place,
  key: string,
): string {
  return createHash('sha256')
    .update(JSON.stringify([level, parent.identity, key]))
    .digest('hex')
    .slice(0, 32);
}

export function compare(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}
