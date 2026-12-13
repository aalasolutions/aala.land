import { plainCellText, stripInvisible } from './name-normalization.util';

describe('name normalization', () => {
  it('strips invisible characters and nothing else', () => {
    expect(stripInvisible('﻿Du​b‍a­i⁠ Ma’rib ')).toBe('Dubai Ma’rib ');
  });

  it('reads pasted quotes, dashes, spaces and wide letters as plain text', () => {
    expect(plainCellText(' Ha’il –  Ha´il​ ')).toBe("Ha'il - Ha'il");
    expect(plainCellText('ＤＵ')).toBe('DU');
  });

  it('keeps accents', () => {
    expect(plainCellText('Café')).toBe('Café');
  });
});
