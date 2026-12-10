import type { EntityManager } from 'typeorm';
import { getRegionByCode } from '@shared/constants/regions';
import { sanitizeName } from '@shared/utils/name-normalization.util';
import { pushTo, unique } from '../import-validation';
import { LookAlikes } from './look-alikes';
import { lookForm, placeKey, placeName, type LookForm } from './place-name';
import {
  normalizeNames,
  referenceCities,
  savedPlaces,
  type ReferenceCity,
  type SavedPlace,
} from './place-catalogue';
import { ReferenceSiblings, SavedSiblings } from './place-siblings';
import {
  PLACE_LEVELS,
  type GivenAnswer,
  type PlaceAnswer,
  type PlaceLevel,
  type PlaceQuestion,
} from './place-plan';
import {
  compare,
  fileCandidate,
  offer,
  placeHash,
  savedCandidate,
  type Candidate,
  type NameGroup,
  type Place,
} from './suggestions';

export interface PlaceNames {
  region: string;
  city: string;
  locality: string;
  asset: string;
}

export interface PlaceResolution {
  // The asset of each row, in row order; the parents hang off it.
  assets: Place[];
  questions: PlaceQuestion[];
  // Answers that match no question or choose a place that was not offered.
  staleAnswers: number;
}

export function resolvePlaces(
  manager: EntityManager,
  rows: PlaceNames[],
  answers: GivenAnswer[] = [],
): Promise<PlaceResolution> {
  return new PlaceResolver(manager, rows, answers).resolve();
}

// "Gulberg, Lahore, Punjab, PK": the place and everything above it.
export function placePath(place: Place): string {
  return place.parent
    ? `${place.name}, ${placePath(place.parent)}`
    : place.name;
}

class PlaceResolver {
  private readonly questions: PlaceQuestion[] = [];
  private readonly places = new Map<string, Place>();
  private readonly answers: Map<string, GivenAnswer>;
  private normalized: Map<string, string>;
  private accepted = 0;

  constructor(
    private readonly manager: EntityManager,
    private readonly rows: PlaceNames[],
    answers: GivenAnswer[],
  ) {
    this.answers = new Map(answers.map((given) => [given.questionId, given]));
  }

  async resolve(): Promise<PlaceResolution> {
    const typed = this.rows.flatMap((row) =>
      PLACE_LEVELS.map((level) => row[level]),
    );
    this.normalized = await normalizeNames(
      this.manager,
      unique(typed.flatMap((name) => [sanitizeName(name), placeName(name)])),
    );
    let places = this.rows.map((row) => this.region(row.region));
    for (const level of PLACE_LEVELS)
      places = await this.resolveLevel(level, places);
    return {
      assets: places,
      questions: this.questions,
      staleAnswers: this.answers.size - this.accepted,
    };
  }

  private async resolveLevel(
    level: PlaceLevel,
    parents: Place[],
  ): Promise<Place[]> {
    const counts = new Map<Place, Map<string, number>>();
    const names = this.rows.map((row) => sanitizeName(row[level]));
    parents.forEach((parent, index) => {
      const typed = counts.get(parent) ?? new Map<string, number>();
      typed.set(names[index], (typed.get(names[index]) ?? 0) + 1);
      counts.set(parent, typed);
    });
    const saved = await this.savedUnder(level, Array.from(counts.keys()));
    const open = new Map<Place, NameGroup[]>();
    const found = new Map<Place, Map<string, Place>>();
    for (const [parent, typed] of counts) {
      const siblings = saved(parent);
      const exact = new Map<string, Place>();
      for (const name of typed.keys()) {
        const place = this.exact(name, siblings);
        if (place) exact.set(name, this.saved(level, parent, place));
      }
      found.set(parent, exact);
      open.set(parent, this.groupNames(typed, exact));
    }
    const reference = await this.referenceUnder(level, open);
    for (const [parent, groups] of open) {
      this.settle(level, parent, groups, saved(parent), reference(parent));
      for (const group of groups) {
        for (const name of group.typed) {
          found.get(parent)!.set(name, group.place!);
        }
      }
    }
    return parents.map(
      (parent, index) => found.get(parent)!.get(names[index])!,
    );
  }

  private async savedUnder(
    level: PlaceLevel,
    parents: Place[],
  ): Promise<(parent: Place) => SavedSiblings> {
    const ids = parents.flatMap((parent) => parent.id ?? []);
    const byParent = new Map<string, SavedPlace[]>();
    for (const place of await savedPlaces(this.manager, level, ids)) {
      pushTo(byParent, place.parent, place);
    }
    const siblings = new Map(
      parents.map((parent) => [
        parent,
        new SavedSiblings(byParent.get(parent.id ?? '') ?? []),
      ]),
    );
    return (parent: Place) => siblings.get(parent)!;
  }

  private async referenceUnder(
    level: PlaceLevel,
    open: Map<Place, NameGroup[]>,
  ): Promise<(parent: Place) => ReferenceSiblings> {
    const none = new ReferenceSiblings([]);
    if (level !== 'city') return () => none;
    const regions = Array.from(open)
      .filter(([, groups]) => groups.length)
      .map(([region]) => region.id!);
    const cities = await referenceCities(this.manager, regions);
    const siblings = new Map<string, ReferenceSiblings>();
    for (const [region, list] of cities) {
      siblings.set(region, new ReferenceSiblings(list));
    }
    return (parent: Place) => siblings.get(parent.id ?? '') ?? none;
  }

  private exact(
    typed: string,
    siblings: SavedSiblings,
  ): SavedPlace | undefined {
    const forms = [typed, placeName(typed)].map(
      (form) => this.normalized.get(form)!,
    );
    return siblings.exact(forms, placeKey(forms[1]));
  }

  // The most frequent name first; a name can only be asked about the ones before it.
  private groupNames(
    typed: Map<string, number>,
    exact: Map<string, Place>,
  ): NameGroup[] {
    const groups = new Map<string, NameGroup>();
    for (const [form, rows] of typed) {
      if (exact.has(form)) continue;
      const name = placeName(form);
      const key = placeKey(this.normalized.get(name)!);
      const group = groups.get(key);
      if (group) {
        group.rows += rows;
        group.typed.push(form);
      } else {
        groups.set(key, { key, name, rows, typed: [form] });
      }
    }
    return Array.from(groups.values()).sort(
      (a, b) => b.rows - a.rows || compare(a.key, b.key),
    );
  }

  private settle(
    level: PlaceLevel,
    parent: Place,
    groups: NameGroup[],
    saved: SavedSiblings,
    reference: ReferenceSiblings,
  ): void {
    const inFile = new LookAlikes<NameGroup>();
    for (const group of groups) {
      if (parent.waiting) {
        group.place = this.created(level, parent, group.name, group.key);
        continue;
      }
      const form = lookForm(group.name);
      const known = this.referenceMatch(parent, group, form, saved, reference);
      if (known) {
        group.place = known;
        continue;
      }
      const offered = offer([
        ...saved
          .similar(form)
          .map(({ value, score }) =>
            savedCandidate(this.saved(level, parent, value), score),
          ),
        ...reference
          .similar(group.key, form)
          .map(({ value, score }) =>
            this.referenceCandidate(parent, value, score, saved),
          ),
        ...inFile
          .search(form)
          .map(({ value, score }) =>
            fileCandidate(level, parent, value, score),
          ),
      ]);
      group.place = offered.length
        ? this.ask(level, parent, group, offered)
        : this.created(level, parent, group.name, group.key);
      inFile.add(form, group);
    }
  }

  // The main name of one reference city, or of several stored under one name, unless a saved place reads the same.
  private referenceMatch(
    region: Place,
    group: NameGroup,
    form: LookForm,
    saved: SavedSiblings,
    reference: ReferenceSiblings,
  ): Place | undefined {
    const cities = reference.main(group.key);
    const names = new Set(cities.map((city) => city.name));
    if (names.size !== 1) return undefined;
    const held = saved.withKey(cities[0].key);
    if (held) return this.saved('city', region, held);
    return saved.similar(form).some(({ score }) => score === 1)
      ? undefined
      : this.referencePlace(region, cities[0]);
  }

  private referencePlace(region: Place, city: ReferenceCity): Place {
    return this.created('city', region, sanitizeName(city.name), city.key);
  }

  private referenceCandidate(
    region: Place,
    city: ReferenceCity,
    score: number,
    saved: SavedSiblings,
  ): Candidate {
    const held = saved.withKey(city.key);
    if (held) return savedCandidate(this.saved('city', region, held), score);
    const place = this.referencePlace(region, city);
    return {
      suggestion: {
        id: `reference:${city.id}`,
        kind: 'reference',
        name: place.name,
        population: city.population,
      },
      target: place.identity,
      score,
      place,
    };
  }

  private ask(
    level: PlaceLevel,
    parent: Place,
    group: NameGroup,
    offered: Candidate[],
  ): Place {
    const id = placeHash(level, parent, group.key);
    const given = this.answers.get(id);
    const chosen = offered.find(
      ({ suggestion }) => suggestion.id === given?.use,
    );
    const answer: PlaceAnswer | null = given?.addAsNew
      ? { addAsNew: true }
      : chosen
        ? { use: chosen.suggestion.id }
        : null;
    if (answer) this.accepted += 1;
    group.targets = new Set(offered.map(({ target }) => target));
    group.addedAsNew = given?.addAsNew;
    this.questions.push({
      id,
      level,
      name: group.name,
      parent: placePath(parent),
      rows: group.rows,
      suggestions: offered.map(({ suggestion }) => suggestion),
      answer,
    });
    if (chosen && answer?.use) return chosen.place;
    const place = this.created(level, parent, group.name, group.key);
    return answer
      ? place
      : { ...place, identity: `asked:${id}`, waiting: true };
  }

  private region(code: string): Place {
    const region = getRegionByCode(code)!;
    return this.once(`region:${code}`, {
      level: 'region',
      id: code,
      name: `${region.name}, ${region.country}`,
      key: code,
      parent: null,
      waiting: false,
    });
  }

  private saved(level: PlaceLevel, parent: Place, place: SavedPlace): Place {
    return this.once(`saved:${place.id}`, {
      level,
      id: place.id,
      name: place.name,
      key: placeKey(place.normalized),
      parent,
      waiting: false,
    });
  }

  private created(
    level: PlaceLevel,
    parent: Place,
    name: string,
    key: string,
  ): Place {
    return this.once(`new:${placeHash(level, parent, key)}`, {
      level,
      name,
      key,
      parent,
      waiting: parent.waiting,
    });
  }

  private once(identity: string, place: Omit<Place, 'identity'>): Place {
    let known = this.places.get(identity);
    if (!known) this.places.set(identity, (known = { ...place, identity }));
    return known;
  }
}
