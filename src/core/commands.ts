export type Command =
  | { kind: 'help' | 'new' | 'status' | 'stop' }
  | { kind: 'model'; name: string }
  | { kind: 'file'; request: string }
  | { kind: 'image'; prompt: string }
  | { kind: 'question'; text: string };

export const BOT_PREFIX = '\u{1F916}';

/** The robot emoji is refused because the bot starts its own replies with it. */
export function isValidTrigger(trigger: string): boolean {
  return /^\S{1,20}$/.test(trigger) && !BOT_PREFIX.startsWith(trigger) && !trigger.startsWith(BOT_PREFIX);
}

/** Returns null when the message is not meant for the bot. */
export function parseCommand(message: string, trigger: string): Command | null {
  const trimmed = message.trim();
  if (trimmed.startsWith(BOT_PREFIX) || !trimmed.startsWith(trigger)) return null;
  const body = trimmed.slice(trigger.length).trim();
  if (!body) return null;

  const [, word = '', rest = ''] = body.match(/^(\S+)\s*([\s\S]*)$/) ?? [];
  // "! new ideas for a gift" is a question, so commands without an argument must stand alone.
  switch (word.toLowerCase()) {
    case 'help':
    case 'new':
    case 'status':
    case 'stop':
      return rest ? { kind: 'question', text: body } : { kind: word.toLowerCase() as 'help' | 'new' | 'status' | 'stop' };
    case 'model':
      return { kind: 'model', name: rest };
    case 'file':
      return { kind: 'file', request: rest };
    case 'img':
      return { kind: 'image', prompt: rest };
    default:
      return { kind: 'question', text: body };
  }
}
