import dns from 'dns';
import http from 'http';
import net, { AddressInfo } from 'net';

/**
 * Sandboxed network for the outbound-request tests.
 *
 * DNS answers come from a table, and every socket opened to a well-known test
 * port (80, 443, 8080) is recorded and rerouted to one local server. The code
 * under test therefore uses the real http/axios stack while nothing can leave
 * the machine. Other ports (the in-memory MongoDB) are untouched.
 */
export const PUBLIC_IP = '93.184.216.34';

const SANDBOXED_PORTS = new Set([80, 443, 8080]);

/** One address per category that must never be contacted */
export const NON_PUBLIC_ADDRESSES: Array<[string, string]> = [
  ['loopback', '127.0.0.1'],
  ['loopback, not .0.0.1', '127.8.9.10'],
  ['private 10/8', '10.0.0.5'],
  ['private 172.16/12', '172.31.255.254'],
  ['private 192.168/16', '192.168.1.1'],
  ['cloud metadata', '169.254.169.254'],
  ['CGNAT', '100.64.0.1'],
  ['unspecified', '0.0.0.0'],
  ['"this network"', '0.1.2.3'],
  ['multicast', '224.0.0.1'],
  ['broadcast', '255.255.255.255'],
  ['reserved', '240.0.0.1'],
  ['Azure platform address', '168.63.129.16'],
  ['IPv6 loopback', '::1'],
  ['IPv6 unspecified', '::'],
  ['IPv6 unique local', 'fd00:ec2::254'],
  ['IPv6 link-local', 'fe80::1'],
  ['IPv6 multicast', 'ff02::1'],
  ['IPv4-mapped loopback', '::ffff:127.0.0.1'],
  ['IPv4-mapped metadata, hex', '::ffff:a9fe:a9fe'],
  ['IPv4-compatible loopback', '::127.0.0.1'],
  ['NAT64 of a private address', '64:ff9b::10.0.0.1'],
  ['local-use NAT64', '64:ff9b:1::8.8.8.8'],
  ['6to4 of a private address', '2002:c0a8:0101::1'],
  ['Teredo', '2001:0:1234::1'],
];

/** URL spellings that all denote a non-public literal address */
export const LITERAL_URLS = [
  'http://127.0.0.1/',
  'http://2130706433/',
  'http://0x7f000001/',
  'http://0x7f.1/',
  'http://0177.0.0.1/',
  'http://127.1/',
  'http://0/',
  'http://127.0.0.1./',
  'http://169.254.169.254/latest/meta-data/',
  'http://[::1]/',
  'http://[::ffff:127.0.0.1]/',
  'http://[::ffff:7f00:1]/',
  'http://[fd00::1]/',
  'http://localhost/',
  'http://LOCALHOST./',
  'http://app.localhost/',
];

export class SandboxNetwork {
  /** host -> successive DNS answers; the last one repeats */
  hosts: Record<string, string[][]> = {};
  dnsCalls: string[] = [];
  connections: Array<{ host: string; address: string; port: number }> = [];
  requests: Array<{ method: string; url: string; headers: http.IncomingHttpHeaders; body: string }> = [];
  handler: http.RequestListener = (_req, res) => {
    res.end('ok');
  };
  port = 0;

  private server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      this.requests.push({
        method: req.method || '',
        url: req.url || '',
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      });
      this.handler(req, res);
    });
  });

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.port = (this.server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  /** Call from beforeEach: jest's restoreMocks removes the stubs after each test */
  install(): void {
    this.hosts = { 'public.test': [[PUBLIC_IP]] };
    this.dnsCalls = [];
    this.connections = [];
    this.requests = [];
    this.handler = (_req, res) => {
      res.end('ok');
    };

    jest.spyOn(dns, 'lookup').mockImplementation(((host: string, options: any, callback: any) => {
      const done = typeof options === 'function' ? options : callback;
      const all = typeof options === 'object' && options?.all;
      // server.listen('127.0.0.1') looks its literal address up as well
      const answers = net.isIP(host) ? [[host]] : this.hosts[host];
      if (!net.isIP(host)) this.dnsCalls.push(host);
      process.nextTick(() => {
        if (!answers) {
          done(Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' }));
          return;
        }
        const answer = answers.length > 1 ? answers.shift()! : answers[0];
        const records = answer.map((address) => ({ address, family: net.isIP(address) }));
        if (all) done(null, records);
        else done(null, records[0].address, records[0].family);
      });
    }) as any);

    const network = this;
    const realConnect = net.Socket.prototype.connect as (...args: any[]) => net.Socket;
    jest.spyOn(net.Socket.prototype, 'connect').mockImplementation(function (this: any, ...args: any[]) {
      const [options, callback] = Array.isArray(args[0]) ? args[0] : args;
      const port = Number(options?.port);
      if (!SANDBOXED_PORTS.has(port)) {
        return realConnect.apply(this, args);
      }

      const host = String(options.host);
      const open = (address: string): void => {
        network.connections.push({ host, address, port });
        realConnect.call(this, { host: '127.0.0.1', port: network.port }, callback);
      };
      if (net.isIP(host)) {
        open(host);
      } else {
        this.connecting = true;
        (options.lookup || dns.lookup)(host, { all: true }, (error: Error | null, records: any) => {
          if (error) this.destroy(error);
          else open(Array.isArray(records) ? records[0].address : records);
        });
      }
      return this;
    } as any);
  }
}
