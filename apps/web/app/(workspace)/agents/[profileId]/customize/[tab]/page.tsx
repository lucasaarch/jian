import { notFound, redirect } from 'next/navigation';

/** Legacy agent addresses keep opening the corresponding place. */
export default async function Page({ params }: PageProps<'/agents/[profileId]/customize/[tab]'>) {
  const { profileId, tab } = await params;
  if (tab === 'skills' || tab === 'memories')
    redirect(`/agents/${encodeURIComponent(profileId)}/${tab}`);
  if (tab !== 'channels') notFound();
  return null;
}
