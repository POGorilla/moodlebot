declare module 'cloudflare:workers' {
  export abstract class DurableObject<Environment> {
    protected readonly ctx: { storage: unknown };
    protected readonly env: Environment;
    constructor(ctx: { storage: unknown }, env: Environment);
  }
}
