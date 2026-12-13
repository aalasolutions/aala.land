import { REGIONS, resolveRegions } from '@shared/constants/regions';
import { UNIT_COLUMNS, UNIT_TEMPLATE_EXAMPLE } from './unit.columns';
import {
  REGION_NOT_ACTIVE_REASON,
  REGION_NOT_IN_COUNTRY_REASON,
  resolveUnitRegion,
} from './unit-region';

type Case = [
  string,
  { country: string; region: string },
  string[],
  { code: string } | { reason: string },
];

const CASES: Case[] = [
  [
    'name in any case and spacing',
    { country: 'AE', region: ' abu  DHABI ' },
    ['makkah', 'abu-dhabi'],
    { code: 'abu-dhabi' },
  ],
  [
    'code in any case',
    { country: 'AE', region: 'Abu-Dhabi' },
    ['makkah', 'abu-dhabi'],
    { code: 'abu-dhabi' },
  ],
  [
    'shared name in the first country',
    { country: 'PK', region: 'punjab' },
    ['punjab-in', 'punjab'],
    { code: 'punjab' },
  ],
  [
    'shared name in the second country',
    { country: 'IN', region: 'Punjab' },
    ['punjab', 'punjab-in'],
    { code: 'punjab-in' },
  ],
  [
    'code of the other country',
    { country: 'PK', region: 'punjab-in' },
    ['punjab', 'punjab-in'],
    { reason: REGION_NOT_IN_COUNTRY_REASON },
  ],
  [
    'shared name held in another country only',
    { country: 'IN', region: 'Punjab' },
    ['punjab'],
    { reason: REGION_NOT_ACTIVE_REASON },
  ],
  [
    'region not held',
    { country: 'AE', region: 'Dubai' },
    ['makkah'],
    { reason: REGION_NOT_ACTIVE_REASON },
  ],
  [
    'no active region',
    { country: 'SA', region: 'Makkah' },
    [],
    { reason: REGION_NOT_ACTIVE_REASON },
  ],
  [
    'held region under the wrong country',
    { country: 'PK', region: 'Makkah' },
    ['makkah'],
    { reason: REGION_NOT_IN_COUNTRY_REASON },
  ],
  [
    'unknown region',
    { country: 'PK', region: 'Atlantis' },
    ['makkah'],
    { reason: REGION_NOT_IN_COUNTRY_REASON },
  ],
];

describe('resolveUnitRegion', () => {
  it.each(CASES)('%s', (_name, cells, active, expected) => {
    expect(resolveUnitRegion(cells, resolveRegions(active))).toEqual(expected);
  });

  it('resolves every region from its country with its name or its code', () => {
    for (const { country, name, code } of REGIONS) {
      for (const region of [name, code]) {
        expect(resolveUnitRegion({ country, region }, REGIONS)).toEqual({
          code,
        });
      }
    }
  });

  it.each([
    ['curly apostrophe', 'SA', 'Ha’il', 'hail'],
    ['opening curly apostrophe', 'SA', 'Ha‘il', 'hail'],
    ['modifier apostrophe', 'SA', 'Haʼil', 'hail'],
    ['acute accent as apostrophe', 'SA', 'Ha´il', 'hail'],
    ['full-width apostrophe', 'SA', 'Ha＇il', 'hail'],
    ['hyphen', 'PK', 'Gilgit‐Baltistan', 'gilgit-baltistan'],
    ['non-breaking hyphen', 'PK', 'Gilgit‑Baltistan', 'gilgit-baltistan'],
    ['en dash', 'PK', 'Gilgit–Baltistan', 'gilgit-baltistan'],
    ['em dash', 'PK', 'Gilgit—Baltistan', 'gilgit-baltistan'],
    ['minus sign', 'PK', 'Gilgit−Baltistan', 'gilgit-baltistan'],
    ['full-width hyphen', 'PK', 'Gilgit－Baltistan', 'gilgit-baltistan'],
    ['dash in a code', 'AE', 'abu–dhabi', 'abu-dhabi'],
    ['full-width letters', 'AE', 'Ｄｕｂａｉ', 'dubai'],
    ['NBSP', 'AE', 'Abu Dhabi', 'abu-dhabi'],
    ['zero-width characters', 'AE', '﻿Du​b‍ai⁠', 'dubai'],
    ['soft hyphen', 'AE', 'Du­bai', 'dubai'],
  ])('matches a name pasted with %s', (_name, country, region, code) => {
    expect(resolveUnitRegion({ country, region }, REGIONS)).toEqual({ code });
  });

  it.each(['Dubái', 'Dubaí', 'Dubıi', 'Dübai'])(
    'keeps refusing the accented "%s"',
    (region) => {
      expect(resolveUnitRegion({ country: 'AE', region }, REGIONS)).toEqual({
        reason: REGION_NOT_IN_COUNTRY_REASON,
      });
    },
  );

  it('reads composed and decomposed forms of a name as the same name', () => {
    const accented = [{ ...REGIONS[0], code: 'x', name: 'Région' }];
    for (const region of ['Région', 'Région']) {
      expect(
        resolveUnitRegion({ country: accented[0].country, region }, accented),
      ).toEqual({ code: 'x' });
    }
  });

  it('names no real place in the template example', () => {
    const { country, region, city, locality, asset } = UNIT_TEMPLATE_EXAMPLE;
    expect([country, region]).toEqual(['', '']);
    for (const name of [city, locality, asset]) {
      expect(name).toMatch(/^Example /);
    }
  });
});

describe('the Country column', () => {
  const parse = UNIT_COLUMNS.find((c) => c.key === 'country')!.parse!;

  it.each(['PK', 'pk', ' Pk ', 'ＰＫ', 'P​K', ' PK'])(
    'reads "%s" as the code',
    (cell) => {
      expect(parse(cell)).toEqual({ value: 'PK' });
    },
  );

  it.each(['UAE', 'KSA', 'USA', 'Pakistan', 'P', 'P K', '12', 'ıN', ' '])(
    'refuses "%s"',
    (cell) => {
      expect(parse(cell)).toEqual({ error: 'Use a 2-letter country code.' });
    },
  );

  it.each(['ZZ', 'uk'])('refuses the unsupported code "%s"', (cell) => {
    expect(parse(cell)).toEqual({
      error: 'This country code is not supported.',
    });
  });
});
