import { MCP_APP_ADDRESSES, type McpAppId, mcpAppOf } from '@jian/contracts';
import { type SimpleIcon, siClickup, siElevenlabs, siLinear, siNotion } from 'simple-icons';

/** What a connector is filed under, in the Plugins filter; the order here is the list's. */
export const CATEGORIES = {
  development: 'Development',
  projects: 'Projects',
  productivity: 'Productivity',
  media: 'Video and audio',
  social: 'Social',
} as const;
export type Category = keyof typeof CATEGORIES;

/**
 * An app that is the service's own hosted MCP server under a card: Connect saves it as an MCP
 * server and signs in with OAuth. Every one here was checked to offer dynamic client
 * registration (RFC 7591). ElevenLabs uses a client metadata document served by the gateway
 * and requires a public HTTPS address.
 */
export type McpApp = {
  /** Also the MCP server's name, so it follows that name's rule. */
  id: McpAppId;
  name: string;
  /** Who makes the service, said under its name in Plugins. */
  by: string;
  description: string;
  category: Category;
  url: string;
  /**
   * Where else the app's server is: where it used to be, or a region's own. A server saved there
   * is still this app, or it would drop out of its card and be listed as a custom connector, a
   * stranger.
   */
  formerUrls?: string[];
  icon: AppMark;
  /**
   * Signs in by reading who Jian is from the gateway's HTTPS address (`JIAN_PUBLIC_URL`), so a
   * gateway without one, the desktop app's own above all, cannot connect it.
   */
  needsHttps?: true;
  /** What the owner should know before connecting it, under its accounts. */
  note?: string;
};

/**
 * An app's mark, one path drawn in the text colour. Simple Icons has most; one it lacks is drawn
 * here from an openly licensed set, with its own `viewBox` when it is not the 24 unit square.
 */
type AppMark = Pick<SimpleIcon, 'path'> & { viewBox?: string };

/**
 * Higgsfield and HeyGen: not their logos, which no openly licensed set carries, but neutral
 * glyphs from Boxicons (MIT), a film for one and a framed person, an avatar, for the other.
 */
const higgsfieldMark: AppMark = {
  path: 'M20 3H4c-1.103 0-2 .897-2 2v14c0 1.103.897 2 2 2h16c1.103 0 2-.897 2-2V5c0-1.103-.897-2-2-2zm.001 6c-.001 0-.001 0 0 0h-.465l-2.667-4H20l.001 4zM15.5 15 10 18v-6l5.5 3zm-.964-6-2.667-4h2.596l2.667 4h-2.596zm-2.404 0H9.536L6.869 5h2.596l2.667 4zM4 5h.465l2.667 4H4V5z',
};
const heygenMark: AppMark = {
  path: 'M6 22h13a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h1zm6-17.001c1.647 0 3 1.351 3 3C15 9.647 13.647 11 12 11S9 9.647 9 7.999c0-1.649 1.353-3 3-3zM6 17.25c0-2.219 2.705-4.5 6-4.5s6 2.281 6 4.5V18H6v-.75z',
};

const CATALOG: Array<Omit<McpApp, 'url' | 'formerUrls' | 'by'> & { by?: string }> = [
  {
    id: 'linear',
    name: 'Linear',
    description: 'Issues, projects and cycles in your Linear workspace.',
    category: 'projects',
    icon: siLinear,
  },
  {
    id: 'clickup',
    name: 'ClickUp',
    description: 'Tasks, lists and docs in your ClickUp workspace.',
    category: 'projects',
    icon: siClickup,
  },
  {
    id: 'notion',
    name: 'Notion',
    description: 'Search, read and write pages and databases in Notion.',
    category: 'productivity',
    icon: siNotion,
  },
  {
    id: 'higgsfield',
    name: 'Higgsfield',
    description: 'Images and videos from the generative models on Higgsfield.',
    category: 'media',
    icon: higgsfieldMark,
  },
  {
    id: 'heygen',
    name: 'HeyGen',
    description: 'Avatar videos from a script, with your HeyGen avatars and voices.',
    category: 'media',
    icon: heygenMark,
  },
  {
    id: 'elevenlabs',
    name: 'ElevenLabs',
    description: 'Speech, transcription, voice design, music and sound on ElevenLabs.',
    category: 'media',
    icon: siElevenlabs,
    needsHttps: true,
  },
];

/** The cards, each with the addresses its server is known by, which the gateway reads too. */
export const MCP_APPS: McpApp[] = CATALOG.map((app) => {
  const [url, ...formerUrls] = MCP_APP_ADDRESSES[app.id];
  return {
    ...app,
    by: app.by ?? app.name,
    url,
    ...(formerUrls.length ? { formerUrls } : {}),
  };
});

/** Whether an address is this app's, now or before it moved. */
const isAt = (app: McpApp, url: string | undefined) => mcpAppOf(url) === app.id;

/**
 * The saved servers that are this app, by their address, an account each: a server the owner
 * added by hand counts.
 */
export function serversOf<T extends { url?: string | undefined }>(app: McpApp, servers: T[]) {
  return servers.filter((server) => isAt(app, server.url));
}

/**
 * The app's own name, or the first free one after it, so Connect never replaces a server. A
 * server's name is `^[a-z0-9_]{1,30}$`, which an app id with a hyphen (`reactive-resume`) is not.
 */
export function freeName(app: McpApp, taken: string[]) {
  const own = app.id.replace(/[^a-z0-9_]/g, '_').slice(0, 30);
  if (!taken.includes(own)) return own;
  for (let count = 2; ; count += 1) {
    const name = `${own.slice(0, 27)}_${count}`;
    if (!taken.includes(name)) return name;
  }
}
