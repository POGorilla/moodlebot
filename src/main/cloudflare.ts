import type { HostedCalls, HostedSecrets } from '../shared/hosting.ts';
import type { HostErrorKind } from '../shared/texts.ts';

const WORKER = 'moodlebot';
const CLASS = 'HostedBotObject';
/** Malformed, unknown or expired. Other refusals are about permissions or the account. */
const INVALID_CODE_ERRORS = [1000, 6003, 6111, 9106, 9109];
const NO_SUBDOMAIN_ERROR = 10063;
const API_TIMEOUT_MS = 60_000;
/** "finish" waits for the answer that is being written. */
const FINISH_TIMEOUT_MS = 200_000;
/** The first address of a new account needs a while before it works. */
const REACHABLE_WITHIN_MS = 180_000;

/** Also enough to find the account, so nothing else is asked for. */
const PERMISSIONS = JSON.stringify([{ key: 'workers_scripts', type: 'edit' }]);
export const CODE_PAGE = `https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=${encodeURIComponent(PERMISSIONS)}&accountId=*&zoneId=all&name=MoodleBot`;

export class HostError extends Error {
  readonly kind: HostErrorKind;
  readonly detail: string;
  constructor(kind: HostErrorKind, detail = '') {
    super(`${kind} ${detail}`);
    this.name = 'HostError';
    this.kind = kind;
    this.detail = detail;
  }
}

/** Where codes are cancelled. */
export const CODES_PAGE = 'https://dash.cloudflare.com/profile/api-tokens';

/** The page also shows an example command with the code in it, which is easy to copy instead. */
export function findCode(pasted: string): string {
  return pasted.match(/cf[a-z]*t_[\w-]+/)?.[0] ?? pasted.trim();
}

export interface Hosting {
  code: string;
  accountId: string;
  url: string;
  accessKey: string;
}

async function send(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    throw new HostError('host-offline', (error as Error).name);
  }
}

export class Cloudflare {
  private readonly api: string;
  /** Null for the real service, where every account has an address of its own. */
  private readonly fixedWorkerUrl: string | null;

  constructor(mockAddress?: string) {
    this.api = mockAddress ? `${mockAddress}/client/v4` : 'https://api.cloudflare.com/client/v4';
    this.fixedWorkerUrl = mockAddress ? `${mockAddress}/worker` : null;
  }

  private async request<T>(code: string, path: string, init: RequestInit = {}): Promise<T> {
    const headers = { Authorization: `Bearer ${code}`, ...(typeof init.body === 'string' && { 'Content-Type': 'application/json' }) };
    const response = await send(`${this.api}${path}`, { ...init, headers }, API_TIMEOUT_MS);
    const answer = (await response.json().catch(() => null)) as { success: boolean; result: T; errors?: { code: number; message: string }[] } | null;
    if (answer?.success) return answer.result;
    const [problem] = answer?.errors ?? [];
    if (response.status === 404 || problem?.code === NO_SUBDOMAIN_ERROR) throw new HostError('host-missing');
    const step = path.split('?')[0]!.split('/').at(-1);
    const detail = `${step}: ${problem ? `${problem.message}, ${problem.code}` : `HTTP ${response.status}`}`;
    if (response.status === 401 || INVALID_CODE_ERRORS.includes(problem?.code ?? 0)) throw new HostError('host-code', detail);
    if (response.status >= 500) throw new HostError('host-offline', String(response.status));
    throw new HostError('host-refused', detail);
  }

  async findAccount(code: string): Promise<string> {
    // A pasted line break or accent would make the header invalid.
    if (!/^[\x21-\x7e]+$/.test(code)) throw new HostError('host-code');
    const [account] = await this.request<{ id: string }[]>(code, '/accounts?per_page=5');
    if (!account) throw new HostError('host-account');
    return account.id;
  }

  /** Uploads the bot, or replaces it. What the bot has stored stays. */
  async upload(code: string, accountId: string, script: string, secrets: HostedSecrets): Promise<Hosting> {
    const workers = `/accounts/${accountId}/workers`;
    // A new account has no address yet, and without one Cloudflare refuses the upload.
    const subdomain = await this.findSubdomain(code, workers);
    const existing = await this.request<{ id: string }[]>(code, `${workers}/scripts`);
    const isNew = !existing.some(({ id }) => id === WORKER);
    const metadata = {
      main_module: 'worker.js',
      compatibility_date: '2026-12-01',
      // Without the second flag, a service on another Worker of the same account could not be reached.
      compatibility_flags: ['nodejs_compat', 'global_fetch_strictly_public'],
      bindings: [
        { type: 'durable_object_namespace', name: 'BOT', class_name: CLASS },
        ...Object.entries(secrets).map(([name, text]) => ({ type: 'secret_text', name, text })),
      ],
      ...(isNew && { migrations: { new_tag: 'v1', new_sqlite_classes: [CLASS] } }),
    };
    const form = new FormData();
    form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
    form.append('worker.js', new Blob([script], { type: 'application/javascript+module' }), 'worker.js');
    await this.request(code, `${workers}/scripts/${WORKER}`, { method: 'PUT', body: form });

    const url = this.fixedWorkerUrl ?? `https://${WORKER}.${subdomain}.workers.dev`;
    return { code, accountId, url, accessKey: secrets.ACCESS_KEY };
  }

  /** Makes an uploaded bot reachable at its address. */
  async publish({ code, accountId }: Hosting): Promise<void> {
    await this.request(code, `/accounts/${accountId}/workers/scripts/${WORKER}/subdomain`, {
      method: 'POST',
      body: JSON.stringify({ enabled: true, previews_enabled: false }),
    });
  }

  private async findSubdomain(code: string, workers: string): Promise<string> {
    try {
      const found = await this.request<{ subdomain: string | null } | null>(code, `${workers}/subdomain`);
      if (found?.subdomain) return found.subdomain;
    } catch (error) {
      if (!(error instanceof HostError) || error.kind !== 'host-missing') throw error;
    }
    const created = await this.request<{ subdomain: string }>(code, `${workers}/subdomain`, {
      method: 'PUT',
      body: JSON.stringify({ subdomain: `bot-${crypto.randomUUID().slice(0, 13)}` }),
    });
    return created.subdomain;
  }

  async remove({ code, accountId }: Hosting): Promise<void> {
    try {
      await this.request(code, `/accounts/${accountId}/workers/scripts/${WORKER}?force=true`, { method: 'DELETE' });
    } catch (error) {
      if (!(error instanceof HostError) || error.kind !== 'host-missing') throw error;
    }
  }

  async call<Name extends keyof HostedCalls>({ url, accessKey }: Hosting, name: Name, sent: HostedCalls[Name]['send']): Promise<HostedCalls[Name]['answer']> {
    const response = await send(
      `${url}/${name}`,
      { method: 'POST', headers: { Authorization: `Bearer ${accessKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify(sent) },
      name === 'finish' ? FINISH_TIMEOUT_MS : API_TIMEOUT_MS,
    );
    if (response.status === 401 || response.status === 404) throw new HostError('host-missing');
    if (!response.ok) throw new HostError('host-offline', String(response.status));
    return (await response.json()) as HostedCalls[Name]['answer'];
  }

  async callWhenReady<Name extends keyof HostedCalls>(hosting: Hosting, name: Name, sent: HostedCalls[Name]['send']): Promise<HostedCalls[Name]['answer']> {
    const deadline = Date.now() + (this.fixedWorkerUrl ? 3000 : REACHABLE_WITHIN_MS);
    for (;;) {
      try {
        return await this.call(hosting, name, sent);
      } catch (error) {
        if (Date.now() > deadline) throw error;
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    }
  }
}
