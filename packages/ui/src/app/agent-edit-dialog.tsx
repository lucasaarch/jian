'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Action, Overlay, OverlayActions } from '../kit';
import type { Profile, ProfilePatch, RequestBody } from '../lib/api';
import { panelApi } from '../lib/query/client';
import { queries, useProfiles } from '../lib/query/profile';
import { useAgentOverlay } from '../lib/stores/agent-overlay';
import { AgentAvatar } from './agent-avatar';
import { AgentIdentity } from './agent-identity';
import { LearningFields } from './learning-fields';

export function AgentEditDialog() {
  const profileId = useAgentOverlay((state) => state.editingId);
  const editorSession = useAgentOverlay((state) => state.editorSession);
  const close = useAgentOverlay((state) => state.closeEditor);
  const requested = useProfiles().data?.find((item) => item.id === profileId);
  // Keep the form visible until the shared overlay finishes closing.
  const [lastProfile, setLastProfile] = useState<Profile>();
  const [saving, setSaving] = useState(false);
  if (requested && requested !== lastProfile) setLastProfile(requested);
  const profile = requested ?? lastProfile;

  return (
    <Overlay
      open={Boolean(requested)}
      onOpenChange={(open) => !open && close()}
      onOpenChangeComplete={(open) => !open && setLastProfile(undefined)}
      title="Edit agent"
      size="page"
      dismissible={!saving}
    >
      {profile && (
        <AgentEditForm
          key={editorSession}
          profile={profile}
          close={close}
          saving={saving}
          setSaving={setSaving}
        />
      )}
    </Overlay>
  );
}

function AgentEditForm({
  profile,
  close,
  saving,
  setSaving,
}: {
  profile: Profile;
  close: () => void;
  saving: boolean;
  setSaving: (saving: boolean) => void;
}) {
  const client = useQueryClient();
  // Pin the version the draft came from so edits elsewhere cannot be overwritten silently.
  const [original] = useState(profile);
  const key = ['profile', original.id, 'learning-settings'];
  const { data } = useQuery({
    queryKey: key,
    queryFn: () => panelApi().learningSettings(original.id),
    retry: false,
  });
  const [draft, setDraft] = useState<RequestBody<'setLearningSettings'>>();
  const learningChanged = draft && JSON.stringify(data) !== JSON.stringify(draft);

  const [identity, setIdentity] = useState({
    name: original.name,
    instructions: original.instructions,
  });
  const [avatar, setAvatar] = useState(original.avatar);
  const [error, setError] = useState<string>();
  const name = identity.name.trim();
  const instructions = identity.instructions.trim();
  const patch: ProfilePatch = { expectedVersion: original.version };
  if (name !== original.name) patch.name = name;
  if (instructions !== original.instructions) patch.instructions = instructions;
  if (avatar !== original.avatar) patch.avatar = avatar;
  const identityChanged = Object.keys(patch).length > 1;
  const changed = identityChanged || learningChanged;
  const valid = Boolean(name && instructions);
  const submit = async () => {
    if (!valid || !changed || saving) return;
    setSaving(true);
    setError(undefined);
    try {
      if (draft && learningChanged)
        client.setQueryData(key, await panelApi().setLearningSettings(original.id, draft));
      if (identityChanged) {
        const saved = await panelApi().updateProfile(original.id, patch);
        client.setQueryData(queries.profiles().queryKey, (profiles = []) =>
          profiles.map((item) =>
            item.id === saved.id && item.version <= saved.version ? saved : item,
          ),
        );
      }
      close();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The agent could not be saved.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      className="overlay-body"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <fieldset disabled={saving} className="m-0 grid min-w-0 gap-6 border-0 p-0">
        <AgentAvatar name={name || original.name} avatar={avatar} onChange={setAvatar} />
        <AgentIdentity draft={identity} change={setIdentity} />
        {data && <LearningFields value={draft ?? data} change={setDraft} />}
      </fieldset>
      <OverlayActions>
        {error && (
          <p role="alert" className="min-w-0 flex-1 text-sm text-bad">
            {error}
          </p>
        )}
        <Action tone="quiet" onClick={close} disabled={saving}>
          Cancel
        </Action>
        <Action tone="primary" type="submit" disabled={!valid || !changed} busy={saving}>
          Save
        </Action>
      </OverlayActions>
    </form>
  );
}
