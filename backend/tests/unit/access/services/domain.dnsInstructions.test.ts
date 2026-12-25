import { domainService } from '../../../../src/services/domain.service';

type DnsRecord = { type: 'A' | 'CNAME' | 'TXT'; name: string; value: string; verified: boolean };

const instructionsFor = (domain: string): DnsRecord[] =>
  (
    domainService as unknown as {
      generateDNSRecords: (domain: string, token: string) => DnsRecord[];
    }
  ).generateDNSRecords(domain, 'token-123');

describe('DNS instructions shown for a custom domain', () => {
  const original = { ...process.env };

  afterEach(() => {
    process.env = { ...original };
  });

  it('never tells the customer to point their domain at a placeholder address', () => {
    delete process.env.SERVER_IP;
    delete process.env.BASE_HOST;
    process.env.SHORT_DOMAIN = 'sho.rt:8443';

    const records = instructionsFor('links.example.com');

    expect(records.map((record) => record.type)).toEqual(['TXT', 'CNAME']);
    expect(records.map((record) => record.value)).not.toContain('0.0.0.0');
    // The CNAME target is the host that serves short links, without the port
    expect(records.find((record) => record.type === 'CNAME')?.value).toBe('sho.rt');
  });

  it('includes the A record once the server address is configured', () => {
    process.env.SERVER_IP = '203.0.113.10';
    process.env.BASE_HOST = 'edge.example.net';

    const records = instructionsFor('links.example.com');

    expect(records).toEqual([
      { type: 'TXT', name: '_verification.links.example.com', value: 'token-123', verified: false },
      { type: 'A', name: 'links.example.com', value: '203.0.113.10', verified: false },
      { type: 'CNAME', name: 'www.links.example.com', value: 'edge.example.net', verified: false },
    ]);
  });
});
