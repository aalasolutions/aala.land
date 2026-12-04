// Usage: unzip -p cities500.zip cities500.txt > cities500.txt
//        node scripts/build-city-reference.mjs <cities500.txt> <snapshot date, YYYY-MM-DD>
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const OUTPUT = fileURLToPath(
  new URL('../src/database/reference/cities500.tsv.gz', import.meta.url),
);
const MAX_NAME_LENGTH = 200;
const COLUMN_COUNT = 19;

const [input, snapshot] = process.argv.slice(2);
if (!input || !/^\d{4}-\d{2}-\d{2}$/.test(snapshot ?? '')) {
  console.error('Usage: build-city-reference.mjs <cities500.txt> <YYYY-MM-DD>');
  process.exit(1);
}

// Case, Latin accents and punctuation never make a second spelling; Arabic letter forms do.
const foldKey = (name) =>
  name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();

// One script per name: mixed-script entries are transliteration residue.
const isLatinOrArabic = (name) => {
  const letters =
    name.match(/\p{L}/gu)?.filter((c) => !/\p{Lm}/u.test(c)) ?? [];
  return (
    letters.length > 0 &&
    (letters.every((c) => /\p{Script=Latin}/u.test(c)) ||
      letters.every((c) => /\p{Script=Arabic}/u.test(c)))
  );
};

// Links, airport codes, pronunciations and single characters.
const isJunk = (name) =>
  name.length < 2 ||
  name.length > MAX_NAME_LENGTH ||
  /:\/\/|www\./i.test(name) ||
  /^[A-Z]{3}$/.test(name) ||
  /^\/.*\/$/.test(name);

const trimOtherNames = (name, asciiName, alternateNames) => {
  const seen = new Set([foldKey(name), foldKey(asciiName)]);
  const kept = [];
  for (const raw of alternateNames.split(',')) {
    const other = raw.trim();
    const key = foldKey(other);
    if (isJunk(other) || !isLatinOrArabic(other) || seen.has(key)) continue;
    seen.add(key);
    kept.push(other);
  }
  return kept.join(',');
};

const rows = [];
for (const [index, line] of readFileSync(input, 'utf8').split('\n').entries()) {
  if (line === '') continue;
  const fields = line.split('\t');
  const [id, name, asciiName, alternateNames, latitude, longitude] = fields;
  const [country, admin1, population] = [fields[8], fields[10], fields[14]];
  if (
    fields.length !== COLUMN_COUNT ||
    !/^\d+$/.test(id) ||
    !name ||
    name.length > MAX_NAME_LENGTH ||
    !asciiName ||
    asciiName.length > MAX_NAME_LENGTH ||
    !/^[A-Z]{2}$/.test(country) ||
    !/^\d+$/.test(population) ||
    !latitude ||
    !longitude
  ) {
    throw new Error(`Line ${index + 1} does not have the expected format.`);
  }
  rows.push([
    id,
    name,
    asciiName,
    trimOtherNames(name, asciiName, alternateNames),
    country,
    admin1,
    latitude,
    longitude,
    population,
  ]);
}
rows.sort((a, b) => Number(a[0]) - Number(b[0]));

const header = ['geonames-cities500', snapshot, rows.length];
const text = [header, ...rows].map((r) => `${r.join('\t')}\n`).join('');
const data = gzipSync(text, { level: 9 });
// The gzip header names the operating system; fixed so every machine writes the same bytes.
data[9] = 255;
writeFileSync(OUTPUT, data);
console.log(
  `${rows.length} rows, ${Buffer.byteLength(text)} bytes, ${data.length} compressed`,
);
