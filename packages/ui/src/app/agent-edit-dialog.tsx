'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { Profile, ProfilePatch } from '../lib/api';
import { encodeBot } from '../lib/bot/descriptor';
import { panelApi } from '../lib/query/client';
import { queries, useProfiles } from '../lib/query/profile';
import { useAgentOverlay } from '../lib/stores/agent-overlay';
import { BotDialog } from './create-agent-dialog';

export function AgentEditDialog() {
  const { editingId, editorSession, closeEditor } = useAgentOverlay();
  const requested = useProfiles().data?.find((item) => item.id === editingId);
  const [lastProfile, setLastProfile] = useState<Profile>();
  if (requested && requested !== lastProfile) setLastProfile(requested);
  const profile = requested ?? lastProfile;
  return profile ? (
    <EditBot
      key={editorSession}
      profile={profile}
      open={Boolean(requested)}
      close={closeEditor}
      closed={() => setLastProfile(undefined)}
    />
  ) : null;
}

function EditBot({
  profile,
  open,
  close,
  closed,
}: {
  profile: Profile;
  open: boolean;
  close: () => void;
  closed: () => void;
}) {
  const client = useQueryClient();
  // Pin the version the draft came from so concurrent edits cannot be overwritten.
  const [original] = useState(profile);
  const save = useMutation({
    mutationFn: (patch: ProfilePatch) => panelApi().updateProfile(original.id, patch),
    onSuccess(saved) {
      client.setQueryData(queries.profiles().queryKey, (profiles = []) =>
        profiles.map((item) =>
          item.id === saved.id && item.version <= saved.version ? saved : item,
        ),
      );
      close();
    },
  });
  return (
    <BotDialog
      open={open}
      profile={original}
      cancel={close}
      closed={closed}
      busy={save.isPending}
      error={save.error?.message}
      submit={(name, bot, avatarChanged) =>
        save.mutate({
          expectedVersion: original.version,
          ...(name !== original.name ? { name } : {}),
          ...(avatarChanged ? { avatar: encodeBot(bot) } : {}),
        })
      }
    />
  );
}
