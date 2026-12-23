import http from 'node:http';
import type { AddressInfo } from 'node:net';

const ANSWERS: [RegExp, string][] = [
  [/șir|string/i, 'Schimbi caracterele de la capete spre mijloc:\n\n```c\nfor (int i = 0, j = strlen(s) - 1; i < j; i++, j--) {\n    char t = s[i];\n    s[i] = s[j];\n    s[j] = t;\n}\n```\n\nFuncționează **pe loc**, fără memorie în plus.'],
  [/Thévenin/i, 'FILENAME: thevenin-summary.md\n# Thévenin\n\nAny linear circuit can be replaced by one source and one resistor.\n'],
  [/0\.1/, 'It prints `0.30000000000000004`. Neither number has an exact binary form, so the tiny rounding errors add up.'],
  [/compar/i, 'Pe scurt:\n\n| | Stivă | Heap |\n|---|---|---|\n| Alocare | automată | manuală |\n| Viteză | mare | mai mică |\n\n1. Stiva se eliberează singură.\n2. Heap-ul trebuie eliberat cu `free`.'],
];

/** An OpenAI-style service on this computer. */
export class MockAi {
  address = '';
  delayMs = 0;
  failWith = 0;
  private readonly server = http.createServer((request, response) => void this.handle(request, response));

  async start(): Promise<this> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.address = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/v1`;
    return this;
  }

  stop(): void {
    this.server.close();
    this.server.closeAllConnections();
  }

  private async handle(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    response.setHeader('Content-Type', 'application/json');
    if (request.headers.authorization !== 'Bearer good-key') return void response.writeHead(401).end('{"error":{"message":"bad key"}}');
    if (request.url === '/v1/models') return void response.end(JSON.stringify({ data: ['open-large-2', 'open-small-1', 'reasoner-70b'].map((id) => ({ id })) }));
    await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    if (this.failWith) return void response.writeHead(this.failWith).end('{"error":{"message":"no"}}');
    const { messages } = JSON.parse(Buffer.concat(chunks).toString()) as { messages: { content: string }[] };
    const question = messages.at(-1)!.content;
    const content = ANSWERS.find(([pattern]) => pattern.test(question))?.[1] ?? 'Salut! Sunt gata de întrebări.';
    response.end(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 120, completion_tokens: 84 } }));
  }
}
