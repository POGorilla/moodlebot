import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';
import path from 'node:path';
import { TEXTS, type MoodleErrorKind } from '../shared/texts.ts';

const REQUEST_TIMEOUT_MS = 30_000;
const DOWNLOAD_TIMEOUT_MS = 120_000;
const MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024;
const SELF_CONVERSATION = 3;
const FOLDER = '/MoodleBot/';

export class MoodleError extends Error {
  readonly kind: MoodleErrorKind;
  readonly detail: string;
  constructor(kind: MoodleErrorKind, detail = '') {
    super(TEXTS.en.errors[kind](detail));
    this.name = 'MoodleError';
    this.kind = kind;
    this.detail = detail;
  }
}

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
type Parameters = { [name: string]: string | number | boolean | Parameters | Parameters[] };

export interface MoodleConnection {
  readonly wwwroot: string;
  call<T>(functionName: string, parameters?: Parameters): Promise<T>;
  /** Only a token can upload and download through the web service. */
  readonly token: string | null;
}

export interface ChatMessage {
  id: number;
  useridfrom: number;
  text: string;
  timecreated: number;
}

export interface DownloadedFile {
  name: string;
  mimeType: string;
  bytes: Uint8Array;
}

async function request(fetcher: Fetch, url: string, init: RequestInit, timeoutMs = REQUEST_TIMEOUT_MS): Promise<Response> {
  let response: Response;
  try {
    response = await fetcher(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    throw new MoodleError('offline', (error as Error).name);
  }
  if (response.status >= 500) throw new MoodleError('offline', `HTTP ${response.status}`);
  return response;
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new MoodleError('offline', `HTTP ${response.status}`);
  }
}

/** Cloudflare keeps its own connections open. */
export const postFormWithFetch: PostForm = async (url, form) => readJson(await request(fetch, url, { method: 'POST', body: form }));

/** A new secure connection to a busy Moodle can take 3 seconds, and fetch drops its connection between two checks. */
let keptOpen: Record<string, http.Agent> | undefined;

const postForm: PostForm = (url, form, canRepeat) => {
  keptOpen ??= { 'http:': new http.Agent({ keepAlive: true }), 'https:': new https.Agent({ keepAlive: true }) };
  const agents = keptOpen;
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const outgoing = (target.protocol === 'http:' ? http : https).request(
      target,
      {
        method: 'POST',
        agent: agents[target.protocol],
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
      async (response) => {
        try {
          let text = '';
          for await (const chunk of response.setEncoding('utf8')) text += chunk;
          if (response.statusCode! >= 500) throw new Error();
          resolve(JSON.parse(text));
        } catch {
          reject(new MoodleError('offline', `HTTP ${response.statusCode}`));
        }
      },
    );
    outgoing.on('error', (error: NodeJS.ErrnoException) => {
      // The server may close a kept connection at the moment it is used again.
      if (canRepeat && outgoing.reusedSocket && error.code === 'ECONNRESET') postForm(url, form, false).then(resolve, reject);
      else reject(new MoodleError('offline', error.name));
    });
    outgoing.end(form.toString());
  });
};

function toMoodleError(code: string, message: string): MoodleError {
  switch (code) {
    case 'invalidtoken':
    case 'servicerequireslogin':
    case 'requireloginerror':
    case 'invalidsesskey':
      return new MoodleError('login-expired');
    case 'errorconversationdoesnotexist':
      return new MoodleError('no-self-chat');
    case 'accessexception':
    case 'servicenotavailable':
    case 'enablewsdescription':
      return new MoodleError('unavailable', message);
    default:
      return new MoodleError('refused', message);
  }
}

function flatten(parameters: Parameters, prefix = ''): [string, string][] {
  return Object.entries(parameters).flatMap(([name, value]) => {
    const key = prefix ? `${prefix}[${name}]` : name;
    if (Array.isArray(value)) return value.flatMap((entry, index) => flatten(entry, `${key}[${index}]`));
    if (typeof value === 'object') return flatten(value, key);
    return [[key, typeof value === 'boolean' ? String(Number(value)) : String(value)] as [string, string]];
  });
}

export type PostForm = (url: string, form: URLSearchParams, canRepeat: boolean) => Promise<unknown>;

export function connectWithToken(wwwroot: string, token: string, post: PostForm = postForm): MoodleConnection {
  return {
    wwwroot,
    token,
    async call<T>(functionName: string, parameters: Parameters = {}) {
      const body = new URLSearchParams([
        ['wstoken', token],
        ['wsfunction', functionName],
        ['moodlewsrestformat', 'json'],
        ...flatten(parameters),
      ]);
      // Sending is not repeated here, because the message may have arrived. The bot looks for it first.
      const canRepeat = functionName !== 'core_message_send_messages_to_conversation';
      const answer = (await post(`${wwwroot}/webservice/rest/server.php`, body, canRepeat)) as { exception?: string; errorcode?: string; message?: string } | null;
      if (answer?.exception) throw toMoodleError(answer.errorcode ?? '', answer.message ?? '');
      return answer as T;
    },
  };
}

/** For sites with mobile web services off. The fetcher must send the cookies of the login window. */
export async function connectWithSession(wwwroot: string, fetcher: Fetch): Promise<{ connection: MoodleConnection; userId: number }> {
  const readSession = async () => {
    const page = await (await request(fetcher, `${wwwroot}/my/`, {})).text();
    const sesskey = page.match(/"sesskey":"([^"]+)"/)?.[1];
    const userId = Number(page.match(/"userId":(\d+)/)?.[1] ?? 0);
    if (!sesskey || !userId) throw new MoodleError('login-expired');
    return { sesskey, userId };
  };
  let session = await readSession();

  const callOnce = async (methodname: string, args: Parameters) => {
    const response = await request(fetcher, `${wwwroot}/lib/ajax/service.php?sesskey=${session.sesskey}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify([{ index: 0, methodname, args }]),
    });
    const answer = (await readJson(response)) as
      | [{ error: boolean; data: unknown; exception?: { errorcode: string; message: string } }]
      | { error: string; errorcode: string };
    if (!Array.isArray(answer)) throw toMoodleError(answer.errorcode, answer.error);
    const [first] = answer;
    if (first.error) throw toMoodleError(first.exception?.errorcode ?? '', first.exception?.message ?? '');
    return first.data;
  };

  const connection: MoodleConnection = {
    wwwroot,
    token: null,
    async call<T>(functionName: string, parameters: Parameters = {}) {
      try {
        return (await callOnce(functionName, parameters)) as T;
      } catch (error) {
        if (!(error instanceof MoodleError) || error.kind !== 'login-expired') throw error;
        session = await readSession();
        return (await callOnce(functionName, parameters)) as T;
      }
    },
  };
  return { connection, userId: session.userId };
}

export interface SiteConfig {
  wwwroot: string;
  sitename: string;
  mobileServiceEnabled: boolean;
}

/** Some universities redirect the main address to a folder per academic year, and tokens are signed with the full one. */
/** Without https, anyone on the same network could read the login. This computer itself is fine. */
const isPrivateConnection = (address: string) => /^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1)(:|\/|$))/i.test(address);

export async function findSite(address: string): Promise<SiteConfig> {
  const start = /^https?:\/\//i.test(address) ? address : `https://${address}`;
  if (!URL.canParse(start)) throw new MoodleError('site-not-found', address);
  const landed = new URL((await request(fetch, start, {})).url);
  const candidates = new Set([start.replace(/\/+$/, '')]);
  // The page may redirect to a login site elsewhere, so the address itself is searched too.
  for (const { origin, pathname } of [landed, new URL(start)]) {
    const segments = pathname.split('/').filter(Boolean);
    for (let depth = 0; depth <= Math.min(segments.length, 2); depth++) {
      candidates.add([origin, ...segments.slice(0, depth)].join('/'));
    }
  }
  for (const candidate of candidates) {
    const response = await request(fetch, `${candidate}/lib/ajax/service-nologin.php`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify([{ index: 0, methodname: 'tool_mobile_get_public_config', args: {} }]),
    });
    const text = await response.text();
    if (!response.ok || !text.trimStart().startsWith('[')) continue;
    const [answer] = JSON.parse(text) as [{ error: boolean; data: { wwwroot: string; sitename: string; enablemobilewebservice: number } }];
    if (answer.error) continue;
    if (!isPrivateConnection(answer.data.wwwroot)) throw new MoodleError('not-secure');
    return {
      wwwroot: answer.data.wwwroot,
      sitename: answer.data.sitename,
      mobileServiceEnabled: Boolean(answer.data.enablemobilewebservice),
    };
  }
  throw new MoodleError('site-not-found', address);
}

export function buildLaunchUrl(wwwroot: string, passport: string): string {
  return `${wwwroot}/admin/tool/mobile/launch.php?service=moodle_mobile_app&passport=${passport}&urlscheme=moodlemobile`;
}

export function decodeLaunchToken(redirectUrl: string, wwwroot: string, passport: string): string {
  const encoded = redirectUrl.match(/^moodlemobile:\/\/\/?token=(.+)$/)?.[1] ?? '';
  const [signature, token] = Buffer.from(decodeURIComponent(encoded), 'base64').toString('utf8').split(':::');
  const expected = crypto.createHash('md5').update(wwwroot + passport).digest('hex');
  if (signature !== expected || !/^[a-zA-Z0-9]+$/.test(token ?? '')) {
    throw new MoodleError('login-invalid');
  }
  return token!;
}

export function safeFilename(name: string): string {
  const cleaned = path.win32
    .basename(name)
    .replace(/[\p{Cc}<>:"/\\|?*&#%]/gu, '')
    .replace(/\s+/g, '-')
    .replace(/^\.+|\.+$/g, '')
    .slice(-80);
  return cleaned || 'answer.txt';
}

export function uniqueFilename(name: string, now = new Date()): string {
  const { name: stem, ext } = path.parse(safeFilename(name));
  const stamp = now.toISOString().replace(/\D/g, '').slice(0, 17);
  return `${stem}-${stamp}${ext}`;
}

/** Everything the bot may do on Moodle. The conversation ID stays private, so no other chat can be reached. */
export class SelfChat {
  readonly wwwroot: string;
  private readonly connection: MoodleConnection;
  private readonly userId: number;
  readonly conversationId: number;
  private readonly quotaBytes: number;

  private constructor(connection: MoodleConnection, userId: number, conversationId: number, quotaBytes: number) {
    this.wwwroot = connection.wwwroot;
    this.connection = connection;
    this.userId = userId;
    this.conversationId = conversationId;
    this.quotaBytes = quotaBytes;
  }

  static async open(connection: MoodleConnection, sessionUserId?: number): Promise<SelfChat> {
    let userId = sessionUserId;
    let quotaBytes = 0;
    if (userId === undefined) {
      const info = await connection.call<{ userid: number; userquota?: number; functions: { name: string }[] }>(
        'core_webservice_get_site_info',
      );
      const offered = new Set(info.functions.map((entry) => entry.name));
      const missing = [
        'core_message_get_self_conversation',
        'core_message_get_conversation_messages',
        'core_message_send_messages_to_conversation',
      ].filter((name) => !offered.has(name));
      if (missing.length) throw new MoodleError('unavailable', missing.join(', '));
      userId = info.userid;
      quotaBytes = info.userquota ?? 0;
    }
    const conversation = await connection.call<{ id: number; type: number }>('core_message_get_self_conversation', {
      userid: userId,
      messagelimit: 1,
    });
    if (conversation.type !== SELF_CONVERSATION) {
      throw new MoodleError('wrong-chat');
    }
    return new SelfChat(connection, userId, conversation.id, quotaBytes);
  }

  /** Newest first. Moodle's timefrom filter hides messages from the current second, so it is not used. */
  async readNewest(offset: number, count: number): Promise<ChatMessage[]> {
    const page = await this.connection.call<{ messages: ChatMessage[] }>('core_message_get_conversation_messages', {
      currentuserid: this.userId,
      convid: this.conversationId,
      limitfrom: offset,
      limitnum: count,
      newest: true,
    });
    return page.messages;
  }

  async send(html: string): Promise<number> {
    const [sent] = await this.connection.call<ChatMessage[]>('core_message_send_messages_to_conversation', {
      conversationid: this.conversationId,
      messages: [{ text: html, textformat: 1 }],
    });
    if (!sent) throw new MoodleError('refused', 'no message ID');
    return sent.id;
  }

  /** Returns a link that works only for this user, after checking that Moodle serves the same bytes. */
  async uploadFile(name: string, bytes: Uint8Array): Promise<string> {
    const { token, wwwroot } = this.connection;
    if (!token) throw new MoodleError('unavailable', 'web services');
    if (this.quotaBytes > 0) {
      const used = await this.connection.call<{ filesizewithoutreferences: number }>('core_user_get_private_files_info', {
        userid: this.userId,
      });
      if (used.filesizewithoutreferences + bytes.length > this.quotaBytes) {
        throw new MoodleError('storage-full');
      }
    }
    const form = new FormData();
    form.append('token', token);
    form.append('filepath', FOLDER);
    form.append('itemid', '0');
    form.append('file_1', new Blob([Uint8Array.from(bytes)]), name);
    const response = await request(fetch, `${wwwroot}/webservice/upload.php`, { method: 'POST', body: form }, DOWNLOAD_TIMEOUT_MS);
    const answer = (await readJson(response)) as
      | [{ itemid: number; contextid: number; filename: string; filepath: string; error?: string }]
      | { error: string; errorcode: string };
    if (!Array.isArray(answer)) throw toMoodleError(answer.errorcode, answer.error);
    const [uploaded] = answer;
    if (uploaded.error) throw new MoodleError('refused', uploaded.error);
    await this.connection.call('core_user_add_user_private_files', { draftid: uploaded.itemid });

    const folder = uploaded.filepath.split('/').map(encodeURIComponent).join('/');
    const link = `${wwwroot}/pluginfile.php/${uploaded.contextid}/user/private${folder}${encodeURIComponent(uploaded.filename)}`;
    const stored = await this.download(link);
    if (!Buffer.from(stored.bytes).equals(Buffer.from(bytes))) {
      throw new MoodleError('refused', 'the uploaded file does not open');
    }
    return link;
  }

  isFileLink(link: string): boolean {
    const relative = this.pathOnSite(link);
    return relative !== null && /^\/(?:webservice\/)?pluginfile\.php\/|^\/mod\/resource\/view\.php/.test(relative);
  }

  async download(link: string): Promise<DownloadedFile> {
    const relative = this.pathOnSite(link);
    const { token } = this.connection;
    if (relative === null) throw new MoodleError('not-on-site');
    if (!token) throw new MoodleError('unavailable', 'web services');

    let filePath = relative;
    if (relative.startsWith('/mod/resource/view.php')) {
      const resourceFile = await this.findResourceFile(Number(new URL(link).searchParams.get('id')));
      filePath = this.pathOnSite(resourceFile) ?? '';
    }
    const served = filePath.replace(/^\/(?:webservice\/)?pluginfile\.php\//, '/webservice/pluginfile.php/').split(/[?#]/)[0]!;
    // The token goes in the body to stay out of server logs, and redirects are refused so it cannot leave the site.
    const response = await request(
      fetch,
      `${this.wwwroot}${served}`,
      { method: 'POST', body: new URLSearchParams({ token }), redirect: 'error' },
      DOWNLOAD_TIMEOUT_MS,
    );
    const mimeType = (response.headers.get('content-type') ?? 'application/octet-stream').split(';')[0]!.trim();
    if (!response.ok) throw new MoodleError('refused', `HTTP ${response.status}`);
    if (Number(response.headers.get('content-length') ?? 0) > MAX_DOWNLOAD_BYTES) {
      throw new MoodleError('file-too-large');
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length > MAX_DOWNLOAD_BYTES) throw new MoodleError('file-too-large');
    const name = decodeURIComponent(served.split('/').at(-1) ?? 'file');
    if (mimeType === 'application/json' && !name.endsWith('.json')) {
      const problem = JSON.parse(Buffer.from(bytes).toString('utf8')) as { errorcode?: string; error?: string };
      if (problem.errorcode) throw toMoodleError(problem.errorcode, problem.error ?? '');
    }
    return { name, mimeType, bytes };
  }

  private pathOnSite(link: string): string | null {
    const url = new URL(link);
    const site = new URL(this.wwwroot);
    const base = site.pathname.replace(/\/$/, '');
    if (url.origin !== site.origin || !url.pathname.startsWith(`${base}/`)) return null;
    return url.pathname.slice(base.length) + url.search;
  }

  private async findResourceFile(moduleId: number): Promise<string> {
    const { cm } = await this.connection.call<{ cm: { course: number } }>('core_course_get_course_module', { cmid: moduleId });
    const sections = await this.connection.call<{ modules: { contents?: { fileurl?: string }[] }[] }[]>('core_course_get_contents', {
      courseid: cm.course,
      options: [{ name: 'cmid', value: moduleId }],
    });
    const fileUrl = sections.flatMap((section) => section.modules).flatMap((module) => module.contents ?? [])[0]?.fileurl;
    if (!fileUrl) throw new MoodleError('no-file');
    return fileUrl;
  }
}
