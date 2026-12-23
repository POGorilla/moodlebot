import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

export const TOKEN = 'mocktoken123';
export const USER_ID = 42;
const SELF_CHAT_ID = 7;

interface StoredMessage {
  id: number;
  useridfrom: number;
  text: string;
  timecreated: number;
}

/** Behaves like Moodle 5.3 for the calls the bot makes, including its byte limit and error format. */
export class MockMoodle {
  messages: StoredMessage[] = [];
  files = new Map<string, Buffer>();
  calls: string[] = [];
  conversationsUsed = new Set<string>();
  uploadsAllowed = true;
  tokenValid = true;
  selfChatType = 3;
  quota = 100_000_000;
  /** The next sends are stored but answered with a server error, like a connection lost at the worst moment. */
  loseSendAnswers = 0;
  failNextRequests = 0;
  wwwroot = '';
  private nextId = 100;
  private draft: { name: string; bytes: Buffer } | null = null;
  connections = 0;
  private readonly server = http
    .createServer((request, response) => void this.handle(request, response))
    .on('connection', () => (this.connections += 1));

  async start(): Promise<this> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.wwwroot = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/2026`;
    return this;
  }

  stop(): void {
    this.server.close();
    this.server.closeAllConnections();
  }

  dropConnections(): void {
    this.server.closeAllConnections();
  }

  userWrites(html: string): number {
    const id = this.nextId++;
    this.messages.push({ id, useridfrom: USER_ID, text: html, timecreated: Math.floor(Date.now() / 1000) });
    return id;
  }

  get replies(): string[] {
    return this.messages.map((message) => message.text).filter((text) => text.includes('\u{1F916}'));
  }

  private async handle(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    const url = new URL(request.url ?? '/', this.wwwroot);
    const json = (value: unknown) => {
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify(value));
    };

    if (this.failNextRequests > 0) {
      this.failNextRequests -= 1;
      response.writeHead(503).end('maintenance');
      return;
    }
    if (!url.pathname.startsWith('/2026/')) {
      response.writeHead(302, { Location: `${this.wwwroot}/` }).end();
      return;
    }
    const route = url.pathname.slice('/2026'.length);

    if (route === '/lib/ajax/service-nologin.php') {
      json([{ error: false, data: { wwwroot: this.wwwroot, sitename: 'Mock', enablemobilewebservice: 1 } }]);
    } else if (route === '/admin/tool/mobile/launch.php') {
      if (!request.headers.cookie?.includes('MoodleSession=mock')) {
        response.writeHead(303, { Location: `${this.wwwroot}/login/index.php` }).end();
        return;
      }
      const signature = crypto.createHash('md5').update(this.wwwroot + url.searchParams.get('passport')).digest('hex');
      response.writeHead(302, { Location: `moodlemobile://token=${Buffer.from(`${signature}:::${TOKEN}:::private`).toString('base64')}` }).end();
    } else if (route === '/login/index.php') {
      if (request.method === 'POST') {
        // Like some single sign-on systems, this lands on the dashboard instead of returning to the launch page.
        response.writeHead(303, { 'Set-Cookie': 'MoodleSession=mock; Path=/; HttpOnly', Location: `${this.wwwroot}/my/` }).end();
        return;
      }
      response.setHeader('Content-Type', 'text/html').end('<form method="post"><button>Mock login</button></form>');
    } else if (route === '/message/index.php') {
      response.setHeader('Content-Type', 'text/html; charset=utf-8');
      response.end(`<title>Messages</title>${this.messages.map((message) => `<p>${message.text}</p>`).join('')}<textarea data-region="send-message-txt"></textarea>`);
    } else if (route === '/webservice/upload.php') {
      if (!this.uploadsAllowed) return json({ error: 'Upload is not allowed', errorcode: 'accessexception' });
      const form = await new Response(body, { headers: { 'Content-Type': request.headers['content-type']! } }).formData();
      const file = form.get('file_1') as File;
      this.draft = { name: file.name, bytes: Buffer.from(await file.arrayBuffer()) };
      json([{ itemid: 5, contextid: 9, filename: file.name, filepath: form.get('filepath') }]);
    } else if (route.startsWith('/webservice/pluginfile.php/')) {
      const file = this.files.get(decodeURIComponent(route.slice('/webservice/pluginfile.php'.length)));
      if (new URLSearchParams(body.toString()).get('token') !== TOKEN) return json({ errorcode: 'invalidtoken', error: 'Invalid token' });
      if (!file) response.writeHead(404).end();
      else response.setHeader('Content-Type', 'application/octet-stream').end(file);
    } else if (route === '/webservice/rest/server.php') {
      this.callFunction(new URLSearchParams(body.toString()), json, response);
    } else {
      response.setHeader('Content-Type', 'text/html').end('<h1>Mock</h1>');
    }
  }

  private callFunction(form: URLSearchParams, json: (value: unknown) => void, response: http.ServerResponse): void {
    const refuse = (errorcode: string, message = errorcode) => json({ exception: 'moodle_exception', errorcode, message });
    const name = form.get('wsfunction')!;
    this.calls.push(name);
    if (!this.tokenValid || form.get('wstoken') !== TOKEN) return refuse('invalidtoken');

    switch (name) {
      case 'core_webservice_get_site_info':
        return json({
          userid: USER_ID,
          userquota: this.quota,
          functions: [
            'core_message_get_self_conversation',
            'core_message_get_conversation_messages',
            'core_message_send_messages_to_conversation',
          ].map((functionName) => ({ name: functionName })),
        });
      case 'core_message_get_self_conversation':
        return json({ id: SELF_CHAT_ID, type: this.selfChatType });
      case 'core_message_get_conversation_messages': {
        this.conversationsUsed.add(form.get('convid')!);
        const from = Number(form.get('limitfrom'));
        return json({ messages: this.messages.toReversed().slice(from, from + Number(form.get('limitnum'))) });
      }
      case 'core_message_send_messages_to_conversation': {
        this.conversationsUsed.add(form.get('conversationid')!);
        const text = form.get('messages[0][text]')!;
        if (Buffer.byteLength(text) > 4096) return refuse('errormessagetoolong');
        const id = this.userWrites(text);
        if (this.loseSendAnswers > 0) {
          this.loseSendAnswers -= 1;
          response.writeHead(502).end();
          return;
        }
        return json([{ id, text }]);
      }
      case 'core_user_get_private_files_info':
        return json({ filesizewithoutreferences: [...this.files.values()].reduce((sum, file) => sum + file.length, 0) });
      case 'core_user_add_user_private_files':
        this.files.set(`/9/user/private/MoodleBot/${this.draft!.name}`, this.draft!.bytes);
        return json(null);
      default:
        return refuse('accessexception');
    }
  }
}
