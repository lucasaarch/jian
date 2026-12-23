import { AGENT_SESSION_CHANNEL, GATEWAY_SESSION_CHANNEL } from '@jian/contracts';
import type { Contact, Profile, Project, Session } from './api';
import { folderName, repositoryName } from './stores/workspace-choice';

/** What a chat works on, by name: a folder and a repository of that name read as one. */
export function workspaceName(session: Session, projects: Project[]): string | undefined {
  const ids = session.projectIds ?? (session.projectId ? [session.projectId] : []);
  const names = [
    ...(session.folders ?? []).map(folderName),
    ...ids.flatMap((id) => {
      const project = projects.find((item) => item.id === id);
      return project ? [repositoryName(project.name)] : [];
    }),
  ].sort((a, b) => a.localeCompare(b));
  return names.length ? names.join(' + ') : undefined;
}

/**
 * What a conversation is called in a list: a chat by the title the agent gave it, a person or
 * group by the name they use, another agent by its own. The stored title of a channel's
 * conversation carries a channel prefix, which a list already says by where it shows it.
 */
export function conversationName(
  session: Session,
  {
    projects,
    contacts,
    profiles,
  }: { projects: Project[]; contacts: Contact[]; profiles: Profile[] },
): string {
  if (session.channel === GATEWAY_SESSION_CHANNEL) {
    const project = projects.find((item) => item.id === session.projectId);
    return session.title ?? (project ? `${project.name} · New chat` : 'New chat');
  }
  const stored = session.title?.replace(/^(Agent|WhatsApp|Telegram|Email)\s·\s/, '');
  if (session.channel === AGENT_SESSION_CHANNEL) {
    return profiles.find((item) => item.id === session.peerProfileId)?.name ?? stored ?? 'Agent';
  }
  if (['whatsapp', 'telegram', 'email'].includes(session.channel)) {
    const name = contactOf(session, contacts)?.displayName ?? stored;
    if (
      session.channel === 'whatsapp' &&
      name &&
      /@(?:lid|c\.us|s\.whatsapp\.net|g\.us)$/i.test(name)
    ) {
      return 'Unknown contact';
    }
    return name ?? 'Unknown contact';
  }
  return session.title ?? 'Untitled conversation';
}

const contactOf = (session: Session, contacts: Contact[]) =>
  contacts.find((item) => item.sessionId === session.id && item.profileId === session.profileId);

/**
 * The person whose name a rename of this conversation changes: one on WhatsApp or Telegram. A
 * group keeps the name its members gave it, and the gateway refuses to change it.
 */
export function renamedContact(session: Session, contacts: Contact[]): Contact | undefined {
  if (session.channel !== 'whatsapp' && session.channel !== 'telegram') return undefined;
  const contact = contactOf(session, contacts);
  return contact?.scope === 'direct' ? contact : undefined;
}
