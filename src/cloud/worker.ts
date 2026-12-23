import { DurableObject } from 'cloudflare:workers';
import type { HostedSecrets } from '../shared/hosting.ts';
import { HostedBot, type Store } from './hosted-bot.ts';

interface Environment extends HostedSecrets {
  BOT: { idFromName(name: string): unknown; get(id: unknown): { fetch(request: Request): Promise<Response> } };
}

export class HostedBotObject extends DurableObject<Environment> {
  private readonly bot = new HostedBot(this.ctx.storage as Store, this.env);

  async fetch(request: Request): Promise<Response> {
    const answer = await this.bot.handle(new URL(request.url).pathname.slice(1), await request.json());
    return answer === undefined ? new Response(null, { status: 404 }) : Response.json(answer);
  }

  alarm(): Promise<void> {
    return this.bot.alarm();
  }
}

async function isAllowed(request: Request, accessKey: string): Promise<boolean> {
  // Hashed first, so the time of the comparison says nothing about the key.
  const digest = async (text: string) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  const [given, expected] = await Promise.all([digest(request.headers.get('Authorization') ?? ''), digest(`Bearer ${accessKey}`)]);
  return given.every((byte, index) => byte === expected[index]);
}

export default {
  async fetch(request: Request, env: Environment): Promise<Response> {
    if (request.method !== 'POST' || !(await isAllowed(request, env.ACCESS_KEY))) return new Response(null, { status: 401 });
    return env.BOT.get(env.BOT.idFromName('bot')).fetch(request);
  },
};
