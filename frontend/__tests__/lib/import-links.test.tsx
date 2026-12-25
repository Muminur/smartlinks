import React from 'react';
import { render, screen } from '@testing-library/react';
import api from '@/lib/axios';
import { chunkRows, importLinks, MAX_CHUNK_BYTES, toLinkRows } from '@/lib/import-links';
import { ImportResults } from '@/components/links/ImportResults';

const csv = (count: number) =>
  new File(
    [['originalUrl', ...Array.from({ length: count }, (_, i) => `https://x.test/${i}`)].join('\n')],
    'links.csv'
  );

type Sent = { links: Array<{ originalUrl: string }> };

const answer = (body: unknown, result: (i: number) => object = () => ({}), headers = {}) => ({
  headers,
  data: {
    data: {
      results: (body as Sent).links.map((_, index) => ({ index, success: true, ...result(index) })),
    },
  },
});

describe('link import', () => {
  afterEach(() => jest.restoreAllMocks());

  it('chunks by row count', () => {
    expect(chunkRows(Array(250).fill({ a: 1 })).map((c) => c.length)).toEqual([100, 100, 50]);
  });

  it('chunks by serialised size', () => {
    const rows = Array(100).fill({ description: 'é'.repeat(1000) }); // about 2 KB each
    const chunks = chunkRows(rows);

    expect(chunks.length).toBeGreaterThan(2);
    expect(chunks.flat()).toHaveLength(100);
    chunks.forEach((chunk) =>
      expect(new Blob([JSON.stringify({ links: chunk })]).size).toBeLessThan(MAX_CHUNK_BYTES + 100)
    );
  });

  it('sends unsupported protection columns so the server can reject them', () => {
    expect(toLinkRows('originalUrl,password,tags\nhttps://x.test,secret,"a, b"')).toEqual([
      { originalUrl: 'https://x.test', password: 'secret', tags: ['a', 'b'] },
    ]);
  });

  it('paces chunks by the rate-limit headers', async () => {
    const wait = jest.fn().mockResolvedValue(undefined);
    const post = jest.spyOn(api, 'post').mockImplementation(async (_url, body) =>
      answer(body, undefined, { 'ratelimit-remaining': '0', 'ratelimit-reset': '42' })
    );

    const report = await importLinks(csv(150), { wait });

    expect(post).toHaveBeenCalledTimes(2);
    expect(wait).toHaveBeenCalledWith(42);
    expect(report.created).toBe(150);
  });

  it('stops sending once the quota is full', async () => {
    const quota = { code: 'QUOTA_EXCEEDED', message: 'Monthly link limit reached' };
    const post = jest.spyOn(api, 'post').mockImplementation(async (_url, body) =>
      answer(body, (i) => (i < 2 ? {} : { success: false, error: quota }))
    );

    const report = await importLinks(csv(250));

    expect(post).toHaveBeenCalledTimes(1);
    expect(report).toMatchObject({ created: 2, failed: 98, notSent: 150, stopped: quota.message });
  });

  it.each([
    [{ status: 429, retryAfterSeconds: 30, message: 'limit' }, /wait 30 seconds/],
    [{ message: 'Network Error' }, /may exist/],
  ])('never re-sends a failed chunk (%o)', async (error, reason) => {
    const post = jest.spyOn(api, 'post').mockRejectedValue(error);

    const report = await importLinks(csv(150));

    expect(post).toHaveBeenCalledTimes(1);
    expect(report.notSent).toBe(150);
    expect(report.stopped).toMatch(reason);
  });

  it('renders a result per row, as text', async () => {
    jest.spyOn(api, 'post').mockImplementation(async (_url, body) =>
      answer(body, (i) =>
        [
          { shortUrl: 'https://s.test/a' },
          { duplicate: true },
          { success: false, error: { code: 'ConflictError', message: '<b>Slug taken</b>' } },
        ][i]!
      )
    );

    const { container } = render(<ImportResults report={await importLinks(csv(3))} />);

    expect(screen.getByText('Row 2: Imported')).toBeInTheDocument();
    expect(screen.getByText('Row 3: Already existed')).toBeInTheDocument();
    expect(screen.getByText('Row 4: Failed')).toBeInTheDocument();
    expect(screen.getByText('<b>Slug taken</b>')).toBeInTheDocument();
    expect(container.querySelector('li b')).toBeNull();
  });
});
