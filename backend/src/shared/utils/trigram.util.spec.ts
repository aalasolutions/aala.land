import { trigrams } from './trigram.util';

describe('trigrams', () => {
  it('pads each word like pg_trgm and keeps one of each', () => {
    expect(Array.from(trigrams(['al', 'al', 'b']))).toEqual([
      '  a',
      ' al',
      'al ',
      '  b',
      ' b ',
    ]);
    expect(trigrams([]).size).toBe(0);
  });
});
