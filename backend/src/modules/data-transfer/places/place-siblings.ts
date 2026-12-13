import { pushTo } from '../import-validation';
import { LookAlikes, type LookAlike } from './look-alikes';
import { lookForm, placeKey, type LookForm } from './place-name';
import type { ReferenceCity, SavedPlace } from './place-catalogue';

// The saved places of one parent.
export class SavedSiblings {
  private readonly byNormalized = new Map<string, SavedPlace>();
  private readonly byKey = new Map<string, SavedPlace>();
  private looks?: LookAlikes<SavedPlace>;

  constructor(private readonly places: SavedPlace[]) {
    for (const place of places) {
      const key = placeKey(place.normalized);
      this.byNormalized.set(place.normalized, place);
      if (!this.byKey.has(key)) this.byKey.set(key, place);
    }
  }

  // The unique index first, so older places that differ only in invisible characters stay apart.
  exact(normalizedForms: string[], key: string): SavedPlace | undefined {
    for (const normalized of normalizedForms) {
      const place = this.byNormalized.get(normalized);
      if (place) return place;
    }
    return this.withKey(key);
  }

  withKey(key: string): SavedPlace | undefined {
    return this.byKey.get(key);
  }

  similar(form: LookForm): LookAlike<SavedPlace>[] {
    this.looks ??= indexed(this.places);
    return this.looks.search(form);
  }
}

// The reference cities of one region.
export class ReferenceSiblings {
  private readonly byMain = new Map<string, ReferenceCity[]>();
  private byOther?: Map<string, ReferenceCity[]>;
  private looks?: LookAlikes<ReferenceCity>;

  constructor(private readonly cities: ReferenceCity[]) {
    for (const city of cities) {
      for (const key of city.mainKeys) pushTo(this.byMain, key, city);
    }
  }

  main(key: string): ReferenceCity[] {
    return this.byMain.get(key) ?? [];
  }

  similar(key: string, form: LookForm): LookAlike<ReferenceCity>[] {
    this.looks ??= indexed(this.cities);
    const exact = [...this.main(key), ...this.other(key)];
    return [
      ...exact.map((value) => ({ value, score: 1 })),
      ...this.looks.search(form),
    ];
  }

  private other(key: string): ReferenceCity[] {
    if (!this.byOther) {
      this.byOther = new Map();
      for (const city of this.cities) {
        for (const name of city.otherNames) {
          pushTo(this.byOther, placeKey(name), city);
        }
      }
    }
    return this.byOther.get(key) ?? [];
  }
}

function indexed<T extends { name: string }>(places: T[]): LookAlikes<T> {
  const looks = new LookAlikes<T>();
  for (const place of places) looks.add(lookForm(place.name), place);
  return looks;
}
