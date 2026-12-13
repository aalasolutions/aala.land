import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { gzipSync } from 'zlib';
import { forEachCityBatch } from './city-reference.loader';

describe('forEachCityBatch', () => {
  const directory = mkdtempSync(join(tmpdir(), 'city-reference-'));
  const row = (id: number) => `${id}\tCity\tCity\t\tAE\t03\t25.1\t55.2\t1000\n`;
  const header = (count: number) =>
    `geonames-cities500\t2026-01-01\t${count}\n`;

  const write = (name: string, data: Buffer): string => {
    const file = join(directory, name);
    writeFileSync(file, data);
    return file;
  };
  const none = () => Promise.resolve();

  it('passes every row in batches', async () => {
    const ids = Array.from({ length: 4001 }, (_, i) => i + 1);
    const file = write(
      'ok.gz',
      gzipSync(header(ids.length) + ids.map(row).join('')),
    );
    const sizes: number[] = [];
    const count = await forEachCityBatch((batch) => {
      sizes.push(batch.length);
      return Promise.resolve();
    }, file);
    expect(count).toBe(4001);
    expect(sizes).toEqual([2000, 2000, 1]);
  });

  it('refuses a missing file', async () => {
    await expect(
      forEachCityBatch(none, join(directory, 'absent.gz')),
    ).rejects.toThrow('City reference file not found');
  });

  it('refuses a file with fewer rows than it declares', async () => {
    const file = write('short.gz', gzipSync(header(3) + row(1) + row(2)));
    await expect(forEachCityBatch(none, file)).rejects.toThrow(
      'has 2 rows, expected 3',
    );
  });

  it('refuses an empty file', async () => {
    const file = write('empty.gz', gzipSync(header(0)));
    await expect(forEachCityBatch(none, file)).rejects.toThrow('has 0 rows');
  });

  it('refuses a truncated file', async () => {
    const data = gzipSync(header(1) + row(1));
    const file = write('cut.gz', data.subarray(0, data.length - 12));
    await expect(forEachCityBatch(none, file)).rejects.toThrow(
      'unexpected end of file',
    );
  });

  it('refuses a malformed row', async () => {
    const file = write('bad.gz', gzipSync(`${header(1)}1\tCity\n`));
    await expect(forEachCityBatch(none, file)).rejects.toThrow('malformed row');
  });

  it('stops when a batch fails', async () => {
    const file = write('fail.gz', gzipSync(header(1) + row(1)));
    await expect(
      forEachCityBatch(() => Promise.reject(new Error('refused')), file),
    ).rejects.toThrow('refused');
  });
});
