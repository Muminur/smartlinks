import { IAnalyticsDocument } from '../../../src/models/analytics.model';
import {
  exportAnalyticsToCSV,
  exportAnalyticsToJSON,
  formatAnalyticsForExport,
} from '../../../src/utils/exportUtils';

const HEADER = [
  'Timestamp', 'Link ID', 'Slug', 'Country', 'Country Code', 'Region', 'City', 'Latitude',
  'Longitude', 'Device Type', 'Device Brand', 'Device Model', 'OS Name', 'OS Version',
  'Browser Name', 'Browser Version', 'Referrer Domain', 'Referrer Type', 'Referrer URL',
  'UTM Source', 'UTM Medium', 'UTM Campaign', 'UTM Term', 'UTM Content',
];

const click = (extra: Record<string, unknown> = {}): IAnalyticsDocument =>
  ({
    timestamp: new Date('2026-03-01T12:00:00Z'),
    linkId: '507f1f77bcf86cd799439011',
    ...extra,
  }) as unknown as IAnalyticsDocument;

describe('exportUtils', () => {
  it('keeps coordinates of exactly 0 and leaves unknown ones out', () => {
    const [zero, unknown] = formatAnalyticsForExport([
      click({ location: { latitude: 0, longitude: 0 } }),
      click({ location: { latitude: null, longitude: null } }),
    ]);

    expect(zero).toMatchObject({ latitude: 0, longitude: 0 });
    expect(unknown.latitude).toBeUndefined();
    expect(unknown.longitude).toBeUndefined();
    expect(exportAnalyticsToCSV([click({ location: { latitude: 0, longitude: 0 } })])).toContain(',0,0,');
  });

  it('has the same columns as ever', () => {
    const [header] = exportAnalyticsToCSV([click()]).split(/\r?\n/);
    expect(header.replace(/"/g, '').split(',')).toEqual(HEADER);
    expect(exportAnalyticsToCSV([])).toBe('');
  });

  it.each(['=1+1', '+1', '-1', '@SUM(A1)', '\tx', '\rx', '\nx'])(
    'neutralises text starting like a formula: %j',
    (text) => {
      const csv = exportAnalyticsToCSV([click({ utm: { source: text } })]);
      expect(csv).toContain(`'${text}`);
    }
  );

  it('quotes separators, quotes and line breaks, and keeps negative numbers', () => {
    const csv = exportAnalyticsToCSV([
      click({
        location: { latitude: -33.9, longitude: 18.4 },
        utm: { source: 'a,b', medium: 'say "hi"', campaign: 'one\ntwo', term: 'one\rtwo', content: 'plain' },
      }),
    ]);

    expect(csv).toContain(',-33.9,18.4,');
    expect(csv.trimEnd().endsWith('"a,b","say ""hi""","one\ntwo","one\rtwo",plain')).toBe(true);
  });

  it('says in JSON whether the file is complete', () => {
    const parse = (totalRecords: number) =>
      JSON.parse(exportAnalyticsToJSON([click()], { slug: 'x', totalRecords })).metadata;

    expect(parse(5)).toMatchObject({ slug: 'x', totalRecords: 5, recordsInFile: 1, truncated: true });
    expect(parse(1)).toMatchObject({ truncated: false });
  });
});
