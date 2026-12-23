'use client';

import { useQuery } from '@tanstack/react-query';
import { Folder } from 'lucide-react';
import { workspaceName } from '../lib/conversation-name';
import { queries } from '../lib/query/profile';
import { useParams } from '../platform/navigation';

/** Read the saved workspace of the thread in the address, never the draft's selection. */
export function ThreadProject() {
  const { profileId, sessionId } = useParams<{ profileId?: string; sessionId?: string }>();
  if (!profileId || !sessionId) return null;
  return <ProjectLabel profileId={profileId} sessionId={sessionId} />;
}

function ProjectLabel({ profileId, sessionId }: { profileId: string; sessionId: string }) {
  const { data: session } = useQuery({
    ...queries.sessions(profileId),
    select: (sessions) => sessions.find((item) => item.id === sessionId),
  });
  const { data: projects = [] } = useQuery({
    ...queries.projects(profileId),
    enabled: Boolean(session?.projectId || session?.projectIds?.length),
  });
  const project = session && workspaceName(session, projects);
  if (!project) return null;

  return (
    <span className="flex min-w-0 max-w-40 items-center gap-1.5 text-xs text-muted">
      <Folder size={14} className="shrink-0" aria-hidden="true" />
      <span className="truncate" title={project}>
        <span className="sr-only">Project: </span>
        {project}
      </span>
    </span>
  );
}
