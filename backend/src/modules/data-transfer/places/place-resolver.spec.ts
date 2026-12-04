import type { GivenAnswer, PlaceQuestion } from './place-plan';
import { resolvePlaces, type PlaceNames } from './place-resolver';
import type { Place } from './suggestions';

const LAHORE = '11111111-1111-4111-8111-111111111111';
const GULBERG = '22222222-2222-4222-8222-222222222222';

interface Row {
  id: string;
  parent: string;
  name: string;
}

interface Reference {
  id: number;
  name: string;
  ascii?: string;
  others?: string;
  population?: number;
  region?: string;
}

describe('resolvePlaces', () => {
  let cities: Row[];
  let localities: Row[];
  let assets: Row[];
  let reference: Reference[];
  const query = jest.fn();

  beforeEach(() => {
    cities = [];
    localities = [];
    assets = [];
    reference = [];
    // Postgres with a plain libc locale lowercases the dotted capital I to a plain i.
    const lower = (name: string) => name.replace(/İ/g, 'i').toLowerCase();
    const saved = (rows: Row[], parents: string[]) =>
      rows
        .filter((row) => parents.includes(row.parent))
        .map((row) => ({ ...row, normalized: lower(row.name) }));
    query.mockReset();
    query.mockImplementation((sql: string, [values]: string[][]) => {
      const answer = () => {
        if (sql.includes('unnest')) {
          return values.map((name) => ({ normalized: lower(name) }));
        }
        if (sql.includes('"cities"')) return saved(cities, values);
        if (sql.includes('"localities"')) return saved(localities, values);
        if (sql.includes('"assets"')) return saved(assets, values);
        return reference
          .map((city) => ({ region: 'punjab', population: 0, ...city }))
          .filter((city) => values.includes(city.region))
          .map((city) => ({
            ...city,
            normalized: lower(city.name),
            ascii: lower(city.ascii ?? city.name),
            others: city.others ?? null,
          }));
      };
      return Promise.resolve(answer());
    });
  });

  function at(cells: Partial<PlaceNames>): PlaceNames {
    return {
      region: 'punjab',
      city: 'Lahore',
      locality: 'Gulberg',
      asset: 'Arfa Tower',
      ...cells,
    };
  }

  function resolve(rows: PlaceNames[], answers: GivenAnswer[] = []) {
    return resolvePlaces({ query } as never, rows, answers);
  }

  function city(asset: Place): Place {
    return asset.parent!.parent!;
  }

  const brief = ({ level, name, rows, suggestions }: PlaceQuestion) => [
    level,
    name,
    rows,
    suggestions.map((s) => `${s.kind}:${s.name}`),
  ];

  function savedLahore() {
    cities = [{ id: LAHORE, parent: 'punjab', name: 'Lahore' }];
    localities = [{ id: GULBERG, parent: LAHORE, name: 'Gulberg' }];
  }

  describe('cities', () => {
    it('uses a saved place whatever its case, spacing and invisible characters', async () => {
      savedLahore();
      const { assets: found, questions } = await resolve([
        at({ city: ' LAHORE ' }),
        at({ city: 'La​hore' }),
        at({ city: 'Lahore ' }),
      ]);
      expect(questions).toEqual([]);
      expect(found.map((asset) => city(asset).id)).toEqual([
        LAHORE,
        LAHORE,
        LAHORE,
      ]);
      expect(new Set(found).size).toBe(1);
    });

    it('creates a city under the reference name for a main or ascii match, without a question', async () => {
      reference = [{ id: 1, name: 'Nawābganj', ascii: 'Nawabganj' }];
      const { assets: found, questions } = await resolve([
        at({ city: 'nawabganj' }),
        at({ city: 'NAWĀBGANJ' }),
      ]);
      expect(questions).toEqual([]);
      expect(found.map((asset) => city(asset).name)).toEqual([
        'Nawābganj',
        'Nawābganj',
      ]);
      expect(city(found[0])).toBe(city(found[1]));
    });

    it('asks when two reference cities share the main name', async () => {
      reference = [
        { id: 1, name: 'Shāhpur', ascii: 'Shahpur', population: 10 },
        { id: 2, name: 'Shahpūr', ascii: 'Shahpur', population: 90 },
      ];
      const { questions } = await resolve([at({ city: 'Shahpur' })]);
      expect(questions[0].suggestions).toEqual([
        {
          id: 'reference:2',
          kind: 'reference',
          name: 'Shahpūr',
          population: 90,
        },
        {
          id: 'reference:1',
          kind: 'reference',
          name: 'Shāhpur',
          population: 10,
        },
      ]);
    });

    it('does not ask when the reference cities sharing the name are stored under one name', async () => {
      reference = [
        { id: 1, name: 'Shāhpur', ascii: 'Shahpur', population: 10 },
        { id: 2, name: 'Shāhpur', ascii: 'Shahpur', population: 90 },
      ];
      const { assets: found, questions } = await resolve([
        at({ city: 'Shahpur' }),
        at({ city: 'SHĀHPUR' }),
      ]);
      expect(questions).toEqual([]);
      expect(found.map((asset) => city(asset).name)).toEqual([
        'Shāhpur',
        'Shāhpur',
      ]);
      expect(city(found[0])).toBe(city(found[1]));
    });

    it('asks about another spelling of a reference city, never one inside a longer spelling', async () => {
      reference = [
        { id: 1, name: 'Rawalpindi', others: 'Pindi,Old Ravi', population: 5 },
      ];
      const { questions } = await resolve([
        at({ city: 'PINDI' }),
        at({ city: 'Ravi' }),
      ]);
      expect(questions.map(brief)).toEqual([
        ['city', 'PINDI', 1, ['reference:Rawalpindi']],
      ]);
    });

    it('offers the saved place instead of its reference city', async () => {
      savedLahore();
      reference = [{ id: 1, name: 'Lahore', others: 'Lahor' }];
      const { questions } = await resolve([at({ city: 'Lahor' })]);
      expect(questions.map(brief)).toEqual([
        ['city', 'Lahor', 1, ['saved:Lahore']],
      ]);
    });

    it('asks before a reference name joins a saved city that reads the same', async () => {
      cities = [{ id: LAHORE, parent: 'punjab', name: 'Nawabganj' }];
      reference = [{ id: 1, name: 'Nawābganj', ascii: 'Navabganj' }];
      const { questions } = await resolve([at({ city: 'Nawābganj' })]);
      expect(questions.map(brief)).toEqual([
        ['city', 'Nawābganj', 1, ['saved:Nawabganj', 'reference:Nawābganj']],
      ]);
    });

    it.each([
      ['punjab', 'Lahroe', 'Lahore'],
      ['punjab', 'Multn', 'Multan'],
      ['punjab', 'Fasialabad', 'Faisalabad'],
      ['punjab', 'Sahiwla', 'Sahiwal'],
      ['punjab', 'Gujrt', 'Gujrat'],
      ['ajman', 'Ajmn', 'Ajman'],
      ['dubai', 'Dubia', 'Dubai'],
      ['riyadh', 'Riyahd', 'Riyadh'],
      ['cairo', 'Ciaro', 'Cairo'],
      ['maharashtra', 'Mumbia', 'Mumbai'],
      ['texas', 'Huoston', 'Houston'],
      ['punjab', 'Lahor', 'Lahore'],
      ['sindh', 'Krachi', 'Karachi'],
      ['texas', 'Dalas', 'Dallas'],
    ])(
      'asks in %s whether %s is %s, from the reference and from a saved city',
      async (region, typed, name) => {
        reference = [{ id: 1, name, region }];
        const listed = await resolve([at({ region, city: typed })]);
        expect(listed.questions.map(brief)).toEqual([
          ['city', typed, 1, [`reference:${name}`]],
        ]);
        reference = [];
        cities = [{ id: LAHORE, parent: region, name }];
        const held = await resolve([at({ region, city: typed })]);
        expect(held.questions.map(brief)).toEqual([
          ['city', typed, 1, [`saved:${name}`]],
        ]);
      },
    );

    it('matches only inside the region of the row', async () => {
      cities = [{ id: LAHORE, parent: 'punjab', name: 'Lahore' }];
      reference = [{ id: 1, name: 'Lahore', region: 'punjab' }];
      const { assets: found, questions } = await resolve([
        at({}),
        at({ region: 'punjab-in' }),
        at({ region: 'punjab-in', city: 'Amritsar' }),
      ]);
      expect(questions).toEqual([]);
      expect(city(found[0]).id).toBe(LAHORE);
      expect(city(found[1]).id).toBeUndefined();
      expect(city(found[1]).parent!.id).toBe('punjab-in');
    });

    it('shows at most three, saved first, then the larger city', async () => {
      cities = [{ id: LAHORE, parent: 'punjab', name: 'Faisalabadd' }];
      reference = ['Faisalabada', 'Faisalabade', 'Faisalabadi'].map(
        (name, index) => ({ id: index, name, population: index }),
      );
      const { questions } = await resolve([at({ city: 'Faisalabad' })]);
      expect(questions.map(brief)).toEqual([
        [
          'city',
          'Faisalabad',
          1,
          [
            'saved:Faisalabadd',
            'reference:Faisalabadi',
            'reference:Faisalabade',
          ],
        ],
      ]);
    });
  });

  describe('localities and assets', () => {
    it('compares only under the resolved parent, saved and in the file', async () => {
      savedLahore();
      const other = '33333333-3333-4333-8333-333333333333';
      cities.push({ id: other, parent: 'punjab', name: 'Multan' });
      const { questions } = await resolve([
        at({ locality: 'Gulbergg' }),
        at({ city: 'Multan', locality: 'Gulbergg' }),
      ]);
      expect(questions.map((q) => [...brief(q), q.parent])).toEqual([
        ['locality', 'Gulbergg', 1, ['saved:Gulberg'], 'Lahore, Punjab, PK'],
      ]);
    });

    it('asks about one edit in a locality or an asset', async () => {
      savedLahore();
      const noor = '66666666-6666-4666-8666-666666666666';
      assets = [{ id: noor, parent: GULBERG, name: 'Al Noor' }];
      const { questions } = await resolve([
        at({ locality: 'Gulbreg' }),
        at({ asset: 'Al Nour' }),
        at({ asset: 'Jumeirah' }),
        at({ asset: 'Jumeirah' }),
        at({ asset: 'Jumeriah' }),
      ]);
      expect(questions.map(brief)).toEqual([
        ['locality', 'Gulbreg', 1, ['saved:Gulberg']],
        ['asset', 'Al Nour', 1, ['saved:Al Noor']],
        ['asset', 'Jumeriah', 1, ['file:Jumeirah']],
      ]);
    });

    it('does not ask about what sits below an unanswered name, and asks once it is answered', async () => {
      savedLahore();
      const rows = [at({ city: 'Lahor', locality: 'Gulbergg' })];
      const first = await resolve(rows);
      expect(first.questions.map(brief)).toEqual([
        ['city', 'Lahor', 1, ['saved:Lahore']],
      ]);
      expect(first.assets[0].waiting).toBe(true);
      const answers: GivenAnswer[] = [
        { questionId: first.questions[0].id, use: `saved:${LAHORE}` },
      ];
      const second = await resolve(rows, answers);
      expect(second.questions.map((q) => [q.name, q.answer])).toEqual([
        ['Lahor', { use: `saved:${LAHORE}` }],
        ['Gulbergg', null],
      ]);
      answers.push({
        questionId: second.questions[1].id,
        use: `saved:${GULBERG}`,
      });
      const third = await resolve(rows, answers);
      expect(third.staleAnswers).toBe(0);
      expect(third.assets[0]).toMatchObject({
        waiting: false,
        parent: { id: GULBERG },
      });
    });

    it('keeps numbers and block letters apart and asks about the same numeral', async () => {
      savedLahore();
      const { questions } = await resolve(
        [
          'Block A',
          'Block B',
          'Tower 1',
          'Tower 2',
          'DHA Phase 5',
          'DHA Phase 6',
          'DHA Phase V',
          'Chak 12',
          'Chak 112',
        ].map((asset) => at({ asset })),
      );
      expect(questions.map(brief)).toEqual([
        ['asset', 'DHA Phase V', 1, ['file:DHA Phase 5']],
      ]);
    });

    it('reads Urdu and Arabic names, marks and digits', async () => {
      savedLahore();
      localities[0].name = 'گلبرگ ۳';
      const { questions, assets: found } = await resolve([
        at({ locality: 'گلبرگ ۳' }),
        at({ locality: 'گلبرگ 3' }),
        at({ locality: 'گلبرگ ۴' }),
        at({ locality: 'النور' }),
        at({ locality: 'النُّور' }),
      ]);
      expect(found[0].parent!.id).toBe(GULBERG);
      expect(
        new Map(questions.map((q) => [q.name, q.suggestions[0].kind])),
      ).toEqual(
        new Map([
          ['\u06af\u0644\u0628\u0631\u06af 3', 'saved'],
          ['\u0627\u0644\u0646\u064f\u0651\u0648\u0631', 'file'],
        ]),
      );
    });

    it('keeps older places that differ only in invisible characters apart', async () => {
      savedLahore();
      const twin = '44444444-4444-4444-8444-444444444444';
      localities.push({ id: twin, parent: LAHORE, name: 'Gul​berg' });
      const { assets: found } = await resolve([
        at({ locality: 'Gulberg' }),
        at({ locality: 'Gul​berg' }),
        at({ locality: 'GUL‍BERG' }),
      ]);
      expect(found.map((asset) => asset.parent!.id)).toEqual([
        GULBERG,
        twin,
        GULBERG,
      ]);
    });

    it('follows Postgres where JavaScript lowercases differently', async () => {
      savedLahore();
      localities = [{ id: GULBERG, parent: LAHORE, name: 'izmir' }];
      const { assets: found, questions } = await resolve([
        at({ locality: 'İZMIR' }),
        at({ locality: 'Izmir', asset: 'İpek' }),
        at({ locality: 'Izmir', asset: 'ipek' }),
      ]);
      expect(questions).toEqual([]);
      expect(found[0].parent!.id).toBe(GULBERG);
      expect(found[1]).toBe(found[2]);
    });
  });

  describe('names in the file', () => {
    const named = (counts: Record<string, number>) =>
      Object.entries(counts).flatMap(([asset, rows]) =>
        Array.from({ length: rows }, () => at({ asset })),
      );

    it('asks about the rarer name and offers the more frequent one, whatever the row order', async () => {
      savedLahore();
      const rows = named({ 'Arfa Towr': 1, 'Arfa Tower': 3 });
      const forward = await resolve(rows);
      const backward = await resolve([...rows].reverse());
      expect(forward.questions.map(brief)).toEqual([
        ['asset', 'Arfa Towr', 1, ['file:Arfa Tower']],
      ]);
      expect(backward.questions).toEqual(forward.questions);
    });

    it('asks one question per pair when the names are equally frequent', async () => {
      savedLahore();
      const { questions } = await resolve(
        named({ 'Arfa Towerr': 1, 'Arfa Tower': 1 }),
      );
      expect(questions.map(brief)).toEqual([
        ['asset', 'Arfa Towerr', 1, ['file:Arfa Tower']],
      ]);
    });

    it('asks about accents of one plain name', async () => {
      savedLahore();
      const { questions } = await resolve(named({ Café: 2, Cafe: 1 }));
      expect(questions.map(brief)).toEqual([
        ['asset', 'Cafe', 1, ['file:Café']],
      ]);
    });

    it('never repeats a choice through a name that is itself asked', async () => {
      savedLahore();
      const { questions } = await resolve(
        named({
          'Grand Arfa Tower': 3,
          'Grand Arfa Towr': 2,
          'Grand Arfa Twr': 1,
        }),
      );
      expect(questions.map(brief)).toEqual([
        ['asset', 'Grand Arfa Towr', 2, ['file:Grand Arfa Tower']],
        ['asset', 'Grand Arfa Twr', 1, ['file:Grand Arfa Tower']],
      ]);
    });

    it('merges through a chain of answers and waits while one of them is open', async () => {
      savedLahore();
      assets = [];
      const rows = named({ Abcdefgh: 3, Abcdefghij: 2, Abcdefghijkl: 1 });
      const { questions } = await resolve(rows);
      expect(questions).toHaveLength(2);
      const last = questions[1];
      const answers: GivenAnswer[] = [
        { questionId: last.id, use: last.suggestions[0].id },
      ];
      const waiting = await resolve(rows, answers);
      expect(waiting.assets.map((asset) => asset.waiting)).toEqual([
        false,
        false,
        false,
        true,
        true,
        last.suggestions[0].name !== 'Abcdefgh',
      ]);
      answers.push({ questionId: questions[0].id, addAsNew: true });
      const done = await resolve(rows, answers);
      expect(done.assets.some((asset) => asset.waiting)).toBe(false);
      expect(done.staleAnswers).toBe(0);
    });

    it('lets the target of a merge be new, merging both names into one place', async () => {
      savedLahore();
      const rows = named({ 'Arfa Tower': 2, 'Arfa Towr': 1 });
      const [question] = (await resolve(rows)).questions;
      const { assets: found } = await resolve(rows, [
        { questionId: question.id, use: question.suggestions[0].id },
      ]);
      expect(new Set(found).size).toBe(1);
      expect(found[0].name).toBe('Arfa Tower');
      expect(found[0].id).toBeUndefined();
    });
  });

  describe('answers', () => {
    const lahor = () => [at({ city: 'Lahor' })];

    it('keeps the question id the same on every run', async () => {
      savedLahore();
      const [a] = (await resolve(lahor())).questions;
      const [b] = (await resolve([...lahor(), at({ city: 'LAHOR' })]))
        .questions;
      expect(b.id).toBe(a.id);
    });

    it('adds as new under the typed name', async () => {
      savedLahore();
      const [question] = (await resolve(lahor())).questions;
      const { assets: found, staleAnswers } = await resolve(lahor(), [
        { questionId: question.id, addAsNew: true },
      ]);
      expect(staleAnswers).toBe(0);
      expect(city(found[0])).toMatchObject({ name: 'Lahor', waiting: false });
      expect(city(found[0]).id).toBeUndefined();
    });

    it('creates a chosen reference city under the reference name', async () => {
      reference = [{ id: 7, name: 'Lahore' }];
      const [question] = (await resolve(lahor())).questions;
      const { assets: found } = await resolve(lahor(), [
        { questionId: question.id, use: 'reference:7' },
      ]);
      expect(city(found[0])).toMatchObject({ name: 'Lahore', waiting: false });
    });

    it('ignores forged choices and unknown questions and counts them as stale', async () => {
      savedLahore();
      const foreign = '55555555-5555-4555-8555-555555555555';
      cities.push({ id: foreign, parent: 'punjab-in', name: 'Lahore' });
      const [question] = (await resolve(lahor())).questions;
      const forged = await resolve(lahor(), [
        { questionId: question.id, use: `saved:${foreign}` },
        { questionId: 'nothing', addAsNew: true },
      ]);
      expect(forged.staleAnswers).toBe(2);
      expect(forged.questions[0].answer).toBeNull();
      expect(forged.assets[0].waiting).toBe(true);
    });

    it('drops an answer whose place is no longer offered', async () => {
      savedLahore();
      const [question] = (await resolve(lahor())).questions;
      cities = [];
      const { staleAnswers } = await resolve(lahor(), [
        { questionId: question.id, use: `saved:${LAHORE}` },
      ]);
      expect(staleAnswers).toBe(1);
    });
  });

  it('asks the database a fixed number of times whatever the number of names', async () => {
    savedLahore();
    await resolve(
      Array.from({ length: 400 }, (_, i) =>
        at({ asset: `Asset ${i}`, locality: `Gulberg ${i}` }),
      ),
    );
    expect(query.mock.calls.length).toBeLessThanOrEqual(6);
  });

  it('never sends a company id and reads shared places by their parents only', async () => {
    savedLahore();
    await resolve([at({})]);
    for (const [sql] of query.mock.calls) {
      expect(sql).not.toContain('company');
    }
  });
});
