import api from '@/lib/axios';
import { bulkAddTags, bulkSetStatus, parseCsv, exportLinks } from '@/lib/api/links';

const batchResponse = (linkIds: string[], failed: string[] = []) => ({
  data: {
    success: true,
    data: {
      total: linkIds.length,
      succeeded: linkIds.length - failed.length,
      failed: failed.length,
      results: linkIds.map((linkId) => ({ linkId, success: !failed.includes(linkId) })),
    },
  },
});

describe('bulk link calls', () => {
  afterEach(() => jest.restoreAllMocks());

  it.each([true, false])('sets isActive=%s explicitly through the batch endpoint', async (isActive) => {
    const post = jest.spyOn(api, 'post').mockResolvedValue(batchResponse(['a', 'b'], ['b']));

    const result = await bulkSetStatus(['a', 'b'], isActive);

    expect(post).toHaveBeenCalledWith('/batch/links/status', { linkIds: ['a', 'b'], isActive });
    expect(result).toMatchObject({ succeeded: 1, failed: 1 });
  });

  it('adds tags through the batch endpoint, 100 links per request', async () => {
    const ids = Array.from({ length: 150 }, (_, i) => `id${i}`);
    const post = jest
      .spyOn(api, 'post')
      .mockImplementation(async (_url, body) =>
        batchResponse((body as { linkIds: string[] }).linkIds)
      );

    const result = await bulkAddTags(ids, ['x']);

    expect(post).toHaveBeenCalledTimes(2);
    expect(post).toHaveBeenNthCalledWith(2, '/batch/links/tags', {
      linkIds: ids.slice(100),
      tags: ['x'],
    });
    expect(result.succeeded).toBe(150);
  });

  it('parses quoted CSV values', () => {
    expect(parseCsv('a,b\r\n"x,y","say ""hi"""\n')).toEqual([
      ['a', 'b'],
      ['x,y', 'say "hi"'],
    ]);
  });

  it('exports through the batch endpoint, as an authenticated blob', async () => {
    window.URL.createObjectURL = jest.fn(() => 'blob:x');
    window.URL.revokeObjectURL = jest.fn();
    const get = jest.spyOn(api, 'get').mockResolvedValue({
      data: new Blob(['x']),
      headers: { 'x-export-truncated': 'false' },
    });
    jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    const result = await exportLinks('csv', { fields: ['slug', 'title'], linkIds: ['1', '2'] });

    expect(get).toHaveBeenCalledWith(
      '/batch/links/export',
      expect.objectContaining({
        params: { format: 'csv', linkIds: '1,2', fields: 'slug,title' },
        responseType: 'blob',
      })
    );
    expect(result.truncated).toBe(false);
    await expect(exportLinks('csv', { linkIds: Array(101).fill('1') })).rejects.toThrow(/at most 100/);
  });
});
