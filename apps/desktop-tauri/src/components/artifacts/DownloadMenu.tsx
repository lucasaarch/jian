import type { ArtifactDetail } from '@jian/protocol';
import { Download, FileDown } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { messageOf } from '../../hooks/threadKeys';
import { artifactFile, filesOf } from '../../lib/artifactFiles';
import { fileName, saveFile } from '../../platform/saveFile';
import { ActionMenu } from '../ActionMenu';

/** The version that is looked at, as a file of one kind or another. */
export function DownloadMenu({
  gatewayUrl,
  detail: { artifact, version },
}: {
  gatewayUrl: string;
  detail: ArtifactDetail;
}) {
  const [busy, setBusy] = useState(false);
  const download = async (type: string, label: string) => {
    setBusy(true);
    const note = toast.loading(`Making the ${label}…`);
    try {
      const file = await artifactFile(gatewayUrl, artifact, version, type);
      const saved = await saveFile(fileName(artifact.title, type), file);
      toast.success('Saved to your downloads', { id: note, description: saved });
    } catch (error) {
      toast.error(messageOf(error), { id: note });
    } finally {
      setBusy(false);
    }
  };

  return (
    <ActionMenu
      label={`Download ${artifact.title}`}
      icon={Download}
      disabled={busy}
      actions={filesOf(artifact.kind).map(({ type, label }) => ({
        label,
        icon: FileDown,
        onSelect: () => void download(type, label),
      }))}
    />
  );
}
