import { useState } from 'react';
import { Button } from '../ui/Button';
import { Overlay, OverlayActions } from '../ui/Overlay';
import { Select } from '../ui/Select';
import { ChannelIcon } from './ChannelIcon';
import { channelTypeLabel } from './channelLabels';
import { type ContactEntry, contactName, contactSource } from './contactLabels';

export function ContactLinkDialog({
  entry,
  peer,
  candidates,
  onSave,
  onClose,
}: {
  entry: ContactEntry;
  peer?: ContactEntry;
  candidates: ContactEntry[];
  onSave: (id: string | null) => Promise<unknown>;
  onClose: () => void;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const [open, setOpen] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const linked = Boolean(entry.contact.personId);
  const title = linked ? 'Linked contact' : 'Link contact';
  const name = contactName(entry.contact);
  const channel = channelTypeLabel(entry.channel.type);
  const other = entry.channel.type === 'telegram' ? 'WhatsApp' : 'Telegram';
  const close = () => {
    if (!pending) setOpen(false);
  };
  async function save() {
    if (pending || (!linked && !selected)) return;
    setPending(true);
    try {
      await onSave(linked ? null : selected);
      setOpen(false);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not update the contact link.');
      setPending(false);
    }
  }
  return (
    <Overlay
      title={title}
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
      onExitComplete={onClose}
      size="form"
    >
      <div className="grid gap-4 p-7">
        <h2 className="pr-10 text-base font-semibold">{title}</h2>
        <p className="wrap-anywhere">
          {linked
            ? `${name} on ${channel} is linked to ${peer ? contactName(peer.contact) : 'a contact'} on ${other}.`
            : `Choose the ${other} contact for ${name} on ${channel}.`}
        </p>
        {!linked ? (
          <Select
            label={`${other} contact`}
            look="field"
            placeholder={`Choose a ${other} contact`}
            value={selected}
            onChange={setSelected}
            disabled={pending}
            options={candidates.map((item) => ({
              value: item.contact.id,
              label: contactName(item.contact),
              icon: <ChannelIcon compact type={item.channel.type} />,
              detail: contactSource(item),
              keywords: item.contact.address,
            }))}
          />
        ) : null}
        <p className="text-sm text-muted">
          The agent recognizes linked contacts as the same person. Conversations, access and AI
          replies stay separate.
        </p>
        {error ? (
          <p role="alert" className="text-sm text-bad">
            {error}
          </p>
        ) : null}
        <OverlayActions>
          <Button variant="ghost" onClick={close} disabled={pending}>
            Cancel
          </Button>
          <Button
            variant={linked ? 'danger' : 'primary'}
            disabled={pending || (!linked && !selected)}
            onClick={save}
          >
            {linked ? 'Unlink' : 'Link contact'}
          </Button>
        </OverlayActions>
      </div>
    </Overlay>
  );
}
