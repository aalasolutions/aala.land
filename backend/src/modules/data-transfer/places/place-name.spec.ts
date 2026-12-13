import { LookAlikes } from './look-alikes';
import { lookForm, placeKey, placeName } from './place-name';

const key = (text: string) => placeKey(placeName(text).toLowerCase());

function score(a: string, b: string): number {
  const looks = new LookAlikes<string>();
  looks.add(lookForm(a), a);
  return looks.search(lookForm(b))[0]?.score ?? 0;
}

describe('place names', () => {
  it.each([
    ['zero-width characters', 'Al​ Noor', 'Al Noor'],
    ['NFD and NFC', 'Café', 'Café'],
    ['curly apostrophes', 'Ra’s', "Ra's"],
    ['long dashes', 'Al–Noor', 'Al-Noor'],
    ['non-breaking spaces', 'Al Noor', 'Al Noor'],
    ['case and spacing', '  AL   noor ', 'Al Noor'],
  ])('reads %s as the same name', (_, a, b) => {
    expect(key(a)).toBe(key(b));
  });

  it('stores a new place without invisible characters and otherwise as typed', () => {
    expect(placeName(' Café​  Tower’s ')).toBe('Café Tower’s');
    expect(placeName('​‍')).toBe('');
  });

  it('keeps accents apart in the key but not in the look', () => {
    expect(key('Café')).not.toBe(key('Cafe'));
    expect(score('Café', 'Cafe')).toBe(1);
  });

  it.each([
    ['Lahor', 'Lahore'],
    ['Faislabad', 'Faisalabad'],
    ['Karchi', 'Karachi'],
    ['Gulberg 3', 'Gulberg III'],
    ['DHA Phase V', 'DHA Phase 5'],
    ['Tower 01', 'Tower 1'],
    ['Tower One', 'Tower 1'],
    ['G-11', 'G11'],
    ["Queen's Tower", 'Queens Tower'],
    ['D.H.A. Phase 5', 'DHA Phase 5'],
    ['گلبرگ ۳', 'گلبرگ 3'],
    ['الرياض', 'الرّياض'],
    ['Al Barsha South', 'Al Barsha North'],
  ])('reads %s and %s as look-alikes', (a, b) => {
    expect(score(a, b)).toBeGreaterThanOrEqual(0.5);
    expect(score(b, a)).toBe(score(a, b));
  });

  it.each([
    ['Chak 12', 'Chak 112'],
    ['Block A', 'Block B'],
    ['Block C', 'Block D'],
    ['Block I', 'Block J'],
    ['Block C', 'Block 100'],
    ['Tower 1', 'Tower 2'],
    ['Phase 5', 'Phase 6'],
    ['DHA Phase V', 'DHA Phase VI'],
    ['Gulberg II', 'Gulberg III'],
    ['Tower One', 'Tower Two'],
    ['F-7/2', 'F-7/3'],
    ['E-11', 'F-11'],
    ['گلبرگ ۳', 'گلبرگ ۴'],
    ['Pindi', 'Rawalpindi'],
    ['Kot Addu', 'Kot Radha Kishan'],
    ['Marina Heights', 'Marina Gate'],
    ['---', '***'],
  ])('keeps %s and %s apart', (a, b) => {
    expect(score(a, b)).toBe(0);
  });

  it.each([
    ['Lahroe', 'Lahore'],
    ['Multn', 'Multan'],
    ['Fasialabad', 'Faisalabad'],
    ['Sahival', 'Sahiwal'],
    ['Sahiwla', 'Sahiwal'],
    ['Gujrt', 'Gujrat'],
    ['Ajmn', 'Ajman'],
    ['Dubia', 'Dubai'],
    ['Gulbreg', 'Gulberg'],
    ['Al Nour', 'Al Noor'],
    ['Al Nuor', 'Alnour'],
    ['Nour', 'Noor'],
    ['Jumeriah', 'Jumeirah'],
    ['Jumeriah 1', 'Jumeirah One'],
    ['الريض', 'الرياض'],
    ['𐐨𐐩𐐪𐐫', '𐐨𐐩𐐫𐐪'],
  ])('reads %s and %s as one edit apart', (a, b) => {
    const longer = Math.max(...[a, b].map((n) => lookForm(n).letters.length));
    expect(score(a, b)).toBe(1 - 1 / longer);
    expect(score(b, a)).toBe(score(a, b));
  });

  it.each([
    ['DHA', 'DHS'],
    ['DHA 5', 'FHA 5'],
    ['Lahroe 1', 'Lahore 2'],
    ['Lahroe Block A', 'Lahore Block B'],
    ['Lhaoer', 'Lahore'],
    ['Nuaro', 'Noor'],
  ])('never reads %s as one edit from %s', (a, b) => {
    expect(score(a, b)).toBe(0);
  });

  it('counts letters by code point and leaves longer names to the trigrams', () => {
    expect(lookForm('𐐨𐐩𐐪').editKeys.size).toBe(0);
    expect(lookForm('𐐨𐐩𐐪𐐫').editKeys.size).toBe(5);
    const long = 'The Grand Marina Heights Residence Tower Northgate';
    expect(lookForm(long).editKeys.size).toBe(0);
    expect(score(long, long.replace('Marina', 'Marnia'))).toBeGreaterThan(0.5);
  });

  it('ranks a name one edit away above one that only shares trigrams', () => {
    const looks = new LookAlikes<string>();
    for (const name of ['Krachi East', 'Karachi']) {
      looks.add(lookForm(name), name);
    }
    expect(looks.search(lookForm('Krachi')).map(({ value }) => value)).toEqual([
      'Karachi',
      'Krachi East',
    ]);
  });

  it('keeps the closest of many similar names, whatever their order', () => {
    const looks = new LookAlikes<string>();
    const names = Array.from(
      { length: 600 },
      (_, i) => `Marina Heights ${'abcdefghij'[i % 10]}x${'q'.repeat(i % 60)}`,
    );
    for (const name of [...names, 'Marina Heightss']) {
      looks.add(lookForm(name), name);
    }
    expect(looks.search(lookForm('Marina Heights'))[0].value).toBe(
      'Marina Heightss',
    );
  });

  it('keeps vowel signs that are part of the word', () => {
    expect(lookForm('दिल').trigrams).not.toEqual(lookForm('दल').trigrams);
  });

  it('returns the closest names first and stays fast on names that share most words', () => {
    const looks = new LookAlikes<number>();
    const name = (i: number) =>
      `The Grand Residence ${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + (Math.floor(i / 26) % 26))}${String.fromCharCode(97 + Math.floor(i / 676))}`;
    const start = Date.now();
    for (let i = 0; i < 2000; i += 1) {
      looks.search(lookForm(name(i)));
      looks.add(lookForm(name(i)), i);
    }
    expect(Date.now() - start).toBeLessThan(3000);
    const found = looks.search(lookForm(name(5)));
    expect(found[0]).toEqual({ value: 5, score: 1 });
    expect(found.length).toBeLessThanOrEqual(20);
  });
});
