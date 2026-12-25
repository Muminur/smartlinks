import http from 'http';
import { AddressInfo } from 'net';

const RECORD_SEPARATOR = '\x1e';
const WAIT_MS = 1500;

export interface HandshakeOptions {
  auth?: Record<string, unknown>;
  headers?: Record<string, string>;
  query?: string;
}

/**
 * Speaks just enough of the Engine.IO v4 polling protocol to drive the real
 * Socket.IO server over loopback (socket.io-client is not a dependency).
 */
export class PollingClient {
  readonly events: Array<{ name: string; args: any[] }> = [];
  connected = false;
  closed = false;
  /** 'namespace': disconnected by the server for good. 'transport': the client library reconnects. */
  closedBy?: 'namespace' | 'transport';
  connectError?: { message: string; data?: { code?: string } };
  private sid = '';

  private constructor(
    private readonly port: number,
    private readonly options: HandshakeOptions
  ) {}

  /** Resolves once the server has accepted or refused the handshake. */
  static async open(server: http.Server, options: HandshakeOptions = {}): Promise<PollingClient> {
    const client = new PollingClient((server.address() as AddressInfo).port, options);
    const { body } = await client.request('GET');
    client.sid = JSON.parse(body.slice(1)).sid;
    await client.request('POST', `40${JSON.stringify(options.auth ?? {})}`);
    void client.poll();
    await client.waitFor(() => client.connected || !!client.connectError || client.closed);
    return client;
  }

  async emit(name: string, ...args: unknown[]): Promise<void> {
    await this.request('POST', `42${JSON.stringify([name, ...args])}`);
  }

  received(name: string): any[] {
    return this.events.filter((event) => event.name === name).map((event) => event.args[0]);
  }

  /** Everything sent to this client before the call has arrived once this resolves. */
  async sync(): Promise<void> {
    // Long enough for the handlers' database lookups on the in-memory server
    await new Promise((resolve) => setTimeout(resolve, 150));
    const pongs = this.received('pong').length;
    await this.emit('ping');
    await this.waitFor(() => this.received('pong').length > pongs || this.closed);
  }

  async disconnect(): Promise<void> {
    if (!this.closed) await this.request('POST', '41');
  }

  async waitFor(condition: () => boolean): Promise<void> {
    const deadline = Date.now() + WAIT_MS;
    while (!condition()) {
      if (Date.now() > deadline) throw new Error('Timed out waiting for the socket server');
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }

  private async poll(): Promise<void> {
    while (!this.closed) {
      const response = await this.request('GET').catch(() => undefined);
      if (!response || response.status !== 200) {
        this.closed = true;
        return;
      }
      response.body.split(RECORD_SEPARATOR).forEach((packet) => this.handle(packet));
    }
  }

  private handle(packet: string): void {
    if (packet === '1' || packet.startsWith('41')) {
      this.closed = true;
      this.closedBy ??= packet === '1' ? 'transport' : 'namespace';
    }
    else if (packet === '2') void this.request('POST', '3').catch(() => undefined);
    else if (packet.startsWith('40')) this.connected = true;
    else if (packet.startsWith('44')) this.connectError = JSON.parse(packet.slice(2));
    else if (packet.startsWith('42')) {
      const [name, ...args] = JSON.parse(packet.slice(2));
      this.events.push({ name, args });
    }
  }

  private request(method: string, body?: string): Promise<{ status: number; body: string }> {
    const query = `EIO=4&transport=polling${this.sid && `&sid=${this.sid}`}${this.options.query ?? ''}`;
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          port: this.port,
          host: '127.0.0.1',
          method,
          path: `/socket.io/?${query}`,
          headers: { 'content-type': 'text/plain;charset=UTF-8', ...this.options.headers },
          agent: false,
        },
        (res) => {
          let data = '';
          res.on('data', (chunk) => (data += chunk));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body: data }));
        }
      );
      req.on('error', reject);
      req.end(body);
    });
  }
}
