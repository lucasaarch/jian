import type { Channel, Contact } from '../../api/channels';
import { channelTypeLabel } from './channelLabels';

export type ContactEntry = { contact: Contact; channel: Channel };

export function contactAddress(address: string) {
  if (address.endsWith('@s.whatsapp.net')) return `+${address.split('@')[0]}`;
  if (address.endsWith('@lid') || address.endsWith('@g.us')) return `ID ${address.split('@')[0]}`;
  return /^-?\d+$/.test(address) ? `ID ${address}` : address;
}

export function contactName(contact: Contact) {
  return contact.title?.trim() || contactAddress(contact.address);
}

export function contactSource({ contact, channel }: ContactEntry) {
  return [
    channelTypeLabel(channel.type),
    contact.scope === 'group' ? 'Group' : null,
    contact.title ? contactAddress(contact.address) : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

const priority = { pending: 0, approved: 1, blocked: 2 };
const alphabet = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
export function compareContacts(a: ContactEntry, b: ContactEntry) {
  return (
    priority[a.contact.status] - priority[b.contact.status] ||
    alphabet.compare(contactName(a.contact), contactName(b.contact))
  );
}
