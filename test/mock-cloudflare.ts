import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { HostedBot, type Store } from '../src/cloud/hosted-bot.ts';
import type { HostedSecrets } from '../src/shared/hosting.ts';

/** Cloudflare's upload service, with the real hosted bot behind it. */
export class MockCloudflare {
  address = '';
  secrets: HostedSecrets | null = null;
  reachable = true;
  /** The connection is lost right after this step. */
  failsAfter: 'upload' | 'publish' | null = null;
  requests = 0;
  uploads = 0;
  uploadMs = 0;
  private bot: HostedBot | null = null;
  private subdomain: string | null = null;
  private timer: NodeJS.Timeout | undefined;
  private stored = new Map<string, unknown>();
  private readonly server = http.createServer((request, response) => void this.handle(request, response));

  async start(): Promise<this> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.address = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }

  get hasBot(): boolean {
    return this.bot !== null;
  }

  stop(): void {
    clearTimeout(this.timer);
    this.server.close();
    this.server.closeAllConnections();
  }

  private createStore(): Store {
    let alarmAt: number | null = null;
    return {
      get: async <T>(key: string) => structuredClone(this.stored.get(key)) as T | undefined,
      put: async (key, value) => void this.stored.set(key, structuredClone(value)),
      delete: async (keys) => keys.filter((key) => this.stored.delete(key)).length,
      deleteAll: async () => this.stored.clear(),
      list: async <T>({ prefix }: { prefix: string }) => new Map([...this.stored].filter(([key]) => key.startsWith(prefix)) as [string, T][]),
      getAlarm: async () => alarmAt,
      setAlarm: async (at) => {
        clearTimeout(this.timer);
        alarmAt = at;
        this.timer = setTimeout(() => {
          alarmAt = null;
          void this.bot?.alarm();
        }, at - Date.now());
      },
      deleteAlarm: async () => {
        clearTimeout(this.timer);
        alarmAt = null;
      },
    };
  }

  private async handle(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
    this.requests += 1;
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    const json = (value: unknown, status = 200) => response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    const succeed = (result: unknown) => json({ success: true, result });
    if (!this.reachable) return void response.writeHead(503).end();
    const path = request.url!.split('?')[0]!;

    if (path.startsWith('/worker/')) {
      if (!this.bot || request.headers.authorization !== `Bearer ${this.secrets!.ACCESS_KEY}`) return void response.writeHead(404).end();
      return void json(await this.bot.handle(path.slice('/worker/'.length), JSON.parse(body.toString())));
    }
    if (request.headers.authorization !== 'Bearer good-code') return void json({ success: false, errors: [{ code: 9109, message: 'Invalid access token' }] }, 403);
    const route = `${request.method} ${path.replace('/client/v4', '').replace('/accounts/acc/workers', '')}`;
    switch (route) {
      case 'GET /accounts':
        return void succeed([{ id: 'acc' }]);
      case 'GET /scripts':
        return void succeed(this.bot ? [{ id: 'moodlebot' }] : []);
      case 'PUT /scripts/moodlebot': {
        await new Promise((resolve) => setTimeout(resolve, this.uploadMs));
        if (!this.subdomain) return void json({ success: false, errors: [{ code: 10063, message: 'You need a workers.dev subdomain in order to proceed' }] }, 400);
        const form = await new Response(body, { headers: { 'Content-Type': request.headers['content-type']! } }).formData();
        const { bindings } = JSON.parse(await (form.get('metadata') as File).text()) as { bindings: { name: string; text?: string }[] };
        this.secrets = Object.fromEntries(bindings.filter(({ text }) => text !== undefined).map(({ name, text }) => [name, text])) as unknown as HostedSecrets;
        this.bot = new HostedBot(this.createStore(), this.secrets);
        this.uploads += 1;
        if (this.failsAfter === 'upload') this.reachable = false;
        return void succeed({});
      }
      case 'GET /subdomain':
        if (this.subdomain) return void succeed({ subdomain: this.subdomain });
        return void json({ success: false, errors: [{ code: 10007, message: 'none' }] }, 404);
      case 'PUT /subdomain':
        this.subdomain = (JSON.parse(body.toString()) as { subdomain: string }).subdomain;
        return void succeed({ subdomain: this.subdomain });
      case 'POST /scripts/moodlebot/subdomain':
        if (this.failsAfter === 'publish') this.reachable = false;
        return void succeed({});
      case 'DELETE /scripts/moodlebot':
        clearTimeout(this.timer);
        this.bot = null;
        this.stored.clear();
        return void succeed(null);
      default:
        return void json({ success: false, errors: [{ code: 1, message: route }] }, 400);
    }
  }
}
