import {
  GEONAMES_ADMIN1_REGIONS,
  GEONAMES_ADMIN1_WITHOUT_REGION,
  REGIONS_WITHOUT_GEONAMES,
  geonamesRegionCode,
} from './geonames-regions';
import { COUNTRY_NAMES, REGIONS } from './regions';
import { forEachCityBatch } from '../../database/reference/city-reference.loader';

describe('geonames regions', () => {
  const mapped = Object.entries(GEONAMES_ADMIN1_REGIONS).flatMap(
    ([country, units]) =>
      Object.entries(units).map(([admin1, code]) => ({
        country,
        admin1,
        code,
      })),
  );

  it('maps every region once or lists it as unmatched', () => {
    const codes = [...mapped.map((m) => m.code), ...REGIONS_WITHOUT_GEONAMES];
    expect(codes.sort()).toEqual(REGIONS.map((r) => r.code).sort());
  });

  it('maps a region only under its own country', () => {
    const countryOf = new Map(REGIONS.map((r) => [r.code, r.country]));
    expect(mapped.filter((m) => countryOf.get(m.code) !== m.country)).toEqual(
      [],
    );
  });

  it('covers exactly the countries that have regions', () => {
    expect(Object.keys(GEONAMES_ADMIN1_REGIONS).sort()).toEqual(
      Object.keys(COUNTRY_NAMES).sort(),
    );
  });

  it.each([
    ['PK', '04', 'punjab'],
    ['IN', '23', 'punjab-in'],
    ['BH', '16', 'capital-bh'],
    ['KW', '02', 'capital-kw'],
    ['SA', '14', 'makkah'],
    ['US', 'CA', 'california'],
    ['PK', '06', null],
    ['FR', '11', null],
    ['AE', '', null],
  ])('resolves %s %s to %s', (country, admin1, expected) => {
    expect(geonamesRegionCode(country, admin1)).toBe(expected);
  });

  it('agrees with the cities in the data file', async () => {
    const regionsWithCities = new Set<string>();
    const unknown = new Set<string>();
    await forEachCityBatch((cities) => {
      for (const { country, admin1Code } of cities) {
        if (!COUNTRY_NAMES[country]) continue;
        const code = geonamesRegionCode(country, admin1Code);
        if (code) regionsWithCities.add(code);
        else if (!GEONAMES_ADMIN1_WITHOUT_REGION[country]?.includes(admin1Code))
          unknown.add(`${country}.${admin1Code}`);
      }
      return Promise.resolve();
    });
    expect([...unknown]).toEqual([]);
    expect([...regionsWithCities].sort()).toEqual(
      mapped.map((m) => m.code).sort(),
    );
  });
});
