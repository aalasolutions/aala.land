import type { EntityManager } from 'typeorm';
import { normalizedNameSql } from '@shared/utils/name-normalization.util';
import { chunks, pushTo } from '../import-validation';
import type { PlaceLevel } from './place-plan';
import { placeKey } from './place-name';

export interface SavedPlace {
  id: string;
  parent: string;
  name: string;
  normalized: string;
}

export interface ReferenceCity {
  id: number;
  name: string;
  key: string;
  mainKeys: string[];
  otherNames: string[];
  population: number;
}

const TABLES: Record<PlaceLevel, { table: string; parent: string }> = {
  city: { table: 'cities', parent: 'region_code' },
  locality: { table: 'localities', parent: 'city_id' },
  asset: { table: 'assets', parent: 'locality_id' },
};

// Postgres lowercases differently from JavaScript, and the unique indexes follow Postgres.
export async function normalizeNames(
  manager: EntityManager,
  names: string[],
): Promise<Map<string, string>> {
  const normalized = new Map<string, string>();
  for (const batch of chunks(names)) {
    const rows: { normalized: string }[] = await manager.query(
      `SELECT ${normalizedNameSql('"name"')} AS normalized
         FROM unnest($1::text[]) WITH ORDINALITY AS typed("name", "position")
        ORDER BY "position"`,
      [batch],
    );
    rows.forEach((row, index) => normalized.set(batch[index], row.normalized));
  }
  return normalized;
}

// Shared places under their parents, oldest first; only names leave this table, never company data.
export async function savedPlaces(
  manager: EntityManager,
  level: PlaceLevel,
  parentIds: string[],
): Promise<SavedPlace[]> {
  const { table, parent } = TABLES[level];
  const type = level === 'city' ? 'varchar' : 'uuid';
  const found: SavedPlace[] = [];
  for (const batch of chunks(parentIds)) {
    const rows: SavedPlace[] = await manager.query(
      `SELECT "id", "${parent}" AS parent, "name", ${normalizedNameSql('"name"')} AS normalized
         FROM "${table}"
        WHERE "${parent}" = ANY($1::${type}[])
        ORDER BY "created_at", "id"`,
      [batch],
    );
    for (const row of rows) found.push(row);
  }
  return found;
}

export async function referenceCities(
  manager: EntityManager,
  regionCodes: string[],
): Promise<Map<string, ReferenceCity[]>> {
  const found = new Map<string, ReferenceCity[]>();
  if (!regionCodes.length) return found;
  const rows: {
    id: number;
    region: string;
    name: string;
    normalized: string;
    ascii: string;
    others: string | null;
    population: number;
  }[] = await manager.query(
    `SELECT "geoname_id" AS id, "region_code" AS region, "name",
            ${normalizedNameSql('"name"')} AS normalized,
            ${normalizedNameSql('"ascii_name"')} AS ascii,
            "other_names" AS others, "population"
       FROM "city_reference"
      WHERE "region_code" = ANY($1::varchar[])
      ORDER BY "population" DESC, "geoname_id"`,
    [regionCodes],
  );
  for (const row of rows) {
    const key = placeKey(row.normalized);
    const city: ReferenceCity = {
      id: row.id,
      name: row.name,
      key,
      mainKeys: Array.from(new Set([key, placeKey(row.ascii)])),
      otherNames: row.others?.split(',') ?? [],
      population: row.population,
    };
    pushTo(found, row.region, city);
  }
  return found;
}
