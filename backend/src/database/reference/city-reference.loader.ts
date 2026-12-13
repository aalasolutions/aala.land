import { createReadStream } from 'fs';
import { access } from 'fs/promises';
import { join } from 'path';
import { pipeline } from 'stream/promises';
import { createGunzip } from 'zlib';
import { geonamesRegionCode } from '../../shared/constants/geonames-regions';

export const CITY_REFERENCE_FILE = join(__dirname, 'cities500.tsv.gz');

const BATCH_SIZE = 2000;

export interface CityReferenceRow {
  geonameId: string;
  name: string;
  asciiName: string;
  otherNames: string;
  country: string;
  admin1Code: string;
  latitude: string;
  longitude: string;
  population: string;
}

/** The part of the pg client the loader needs. */
export interface SqlClient {
  query(sql: string, parameters: unknown[]): Promise<unknown>;
}

async function* readLines(chunks: AsyncIterable<string>) {
  let rest = '';
  for await (const chunk of chunks) {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop()!;
    yield* lines;
  }
  if (rest !== '') yield rest;
}

function parseRow(line: string): CityReferenceRow {
  const fields = line.split('\t');
  if (fields.length !== 9) {
    throw new Error(`City reference file has a malformed row: ${fields[0]}`);
  }
  return {
    geonameId: fields[0],
    name: fields[1],
    asciiName: fields[2],
    otherNames: fields[3],
    country: fields[4],
    admin1Code: fields[5],
    latitude: fields[6],
    longitude: fields[7],
    population: fields[8],
  };
}

/** Streams the data file and returns its row count; throws when rows are missing. */
export async function forEachCityBatch(
  work: (batch: CityReferenceRow[]) => Promise<void>,
  file = CITY_REFERENCE_FILE,
): Promise<number> {
  await assertCityReferenceFile(file);
  let expected = NaN;
  let count = 0;
  await pipeline(
    createReadStream(file),
    createGunzip(),
    async (source: AsyncIterable<string> & NodeJS.ReadableStream) => {
      source.setEncoding('utf8');
      let batch: CityReferenceRow[] = [];
      for await (const line of readLines(source)) {
        if (Number.isNaN(expected)) {
          expected = Number(line.split('\t')[2]);
          continue;
        }
        batch.push(parseRow(line));
        if (batch.length === BATCH_SIZE) {
          await work(batch);
          count += batch.length;
          batch = [];
        }
      }
      if (batch.length) await work(batch);
      count += batch.length;
    },
  );
  if (count !== expected || count === 0) {
    throw new Error(
      `City reference file ${file} has ${count} rows, expected ${expected}.`,
    );
  }
  return count;
}

export async function assertCityReferenceFile(
  file = CITY_REFERENCE_FILE,
): Promise<void> {
  try {
    await access(file);
  } catch {
    throw new Error(
      `City reference file not found: ${file}. Rebuild so the nest-cli.json asset is copied to dist.`,
    );
  }
}

/** Upserts the whole data file. Takes the pg client because TypeORM logs every parameter. */
export async function loadCityReference(client: SqlClient): Promise<number> {
  return forEachCityBatch(async (batch) => {
    await client.query(
      `INSERT INTO "city_reference"
         ("geoname_id", "name", "ascii_name", "other_names", "country", "admin1_code",
          "region_code", "latitude", "longitude", "population")
       SELECT * FROM unnest($1::int[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[],
                            $7::text[], $8::float8[], $9::float8[], $10::int[])
       ON CONFLICT ("geoname_id") DO UPDATE SET
         "name" = EXCLUDED."name",
         "ascii_name" = EXCLUDED."ascii_name",
         "other_names" = EXCLUDED."other_names",
         "country" = EXCLUDED."country",
         "admin1_code" = EXCLUDED."admin1_code",
         "region_code" = EXCLUDED."region_code",
         "latitude" = EXCLUDED."latitude",
         "longitude" = EXCLUDED."longitude",
         "population" = EXCLUDED."population"`,
      [
        batch.map((c) => c.geonameId),
        batch.map((c) => c.name),
        batch.map((c) => c.asciiName),
        batch.map((c) => c.otherNames || null),
        batch.map((c) => c.country),
        batch.map((c) => c.admin1Code || null),
        batch.map((c) => geonamesRegionCode(c.country, c.admin1Code)),
        batch.map((c) => c.latitude),
        batch.map((c) => c.longitude),
        batch.map((c) => c.population),
      ],
    );
  });
}
