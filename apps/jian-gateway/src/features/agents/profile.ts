/**
 * Shared agent profile data and input rules. The new Gateway, legacy fixtures, and runtime
 * tools all persist the same editable name, instructions, and avatar fields.
 */

/** Complete editable profile after HTTP defaults are applied. */
export interface NewAgent {
  name: string;
  instructions: string;
  avatar: string | null;
}

/** Profile seeded by tenant initialization when a tenant has no agent yet. */
export const defaultAgent: Readonly<NewAgent> = {
  name: 'Jian',
  instructions: '',
  avatar: 'bot:shape=orb&color=pearl&eyes=pill&iris=black&hat=none&glasses=none',
};

/** Profile returned to callers, with ISO timestamps and an explicit archive flag. */
export interface Agent extends NewAgent {
  id: string;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}

export class AgentNotFoundError extends Error {
  constructor() {
    super('Agent not found.');
    this.name = 'AgentNotFoundError';
  }
}

export class InvalidAgentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidAgentError';
  }
}

/** Trim boundary whitespace and count Unicode code points for the persisted text limits. */
function cleanText(value: string, maxCharacters: number, message: string): string {
  const text = value.trim();
  if (
    Array.from(text).length > maxCharacters ||
    Array.from(text).some((character) => {
      const code = character.codePointAt(0) ?? 0;
      return code < 32 && character !== '\n' && character !== '\t';
    })
  ) {
    throw new InvalidAgentError(message);
  }
  return text;
}

/**
 * Check canonical base64 and framing bytes for the declared image type. Avatars travel with the
 * profile as bot descriptors or inline images, so loading a profile needs no image host.
 */
function isAvatarPhoto(value: string): boolean {
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match?.[2]) return false;
  const bytes = Buffer.from(match[2], 'base64');
  if (bytes.length < 24 || bytes.toString('base64') !== match[2]) return false;
  switch (match[1]) {
    case 'png':
      return (
        bytes.toString('hex', 0, 8) === '89504e470d0a1a0a' &&
        bytes.toString('latin1', 12, 16) === 'IHDR' &&
        bytes.toString('hex', bytes.length - 8) === '49454e44ae426082'
      );
    case 'jpeg':
      return (
        bytes.toString('hex', 0, 3) === 'ffd8ff' && bytes.readUInt16BE(bytes.length - 2) === 0xffd9
      );
    case 'webp':
      return (
        bytes.toString('latin1', 0, 4) === 'RIFF' &&
        bytes.readUInt32LE(4) + 8 === bytes.length &&
        /^WEBPVP8[ LX]$/.test(bytes.toString('latin1', 8, 16))
      );
    default:
      return false;
  }
}

/** Apply the same profile rules to API requests and direct service callers before persisting. */
export function normalizeNewAgent(input: NewAgent): NewAgent {
  const name = cleanText(input.name, 80, 'An agent name must be 1 to 80 characters.');
  if (!name || name.includes('\n') || name.split(' ').length > 2) {
    throw new InvalidAgentError(
      'An agent name must be 1 to 80 characters and use at most one space.',
    );
  }

  const instructions = cleanText(
    input.instructions,
    20_000,
    'The agent instructions are too long.',
  );
  const avatar = input.avatar?.trim() || null;

  // HTTP limits use string length; persisted avatars also cap encoded UTF-8 bytes.
  if (avatar && new TextEncoder().encode(avatar).byteLength > 100_000) {
    throw new InvalidAgentError('The agent avatar is too large.');
  }
  if (avatar && !avatar.startsWith('bot:') && !isAvatarPhoto(avatar)) {
    throw new InvalidAgentError('Choose a bot or a PNG, JPEG, or WebP photo.');
  }

  return { ...input, name, instructions, avatar };
}
