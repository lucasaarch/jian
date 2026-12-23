'use client';
import { Suspense, useEffect } from 'react';
import { Action, PageBody, PageHeading } from '../../kit';
import { useNoInspector } from '../../lib/stores/screen';
import { usePathname, useRouter, useSearchParams } from '../../platform/navigation';
import { Detail, Library } from '../artifacts/artifacts-screen';
import { ConnectorPage } from '../plugins/connector-page';
import { Catalog, CustomConnector } from '../plugins/plugins-screen';
import { useDirectory } from './directory';

function decode(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return '';
  }
}
export function GlobalPage({ phone }: { phone: boolean }) {
  useNoInspector();
  const { sources, active, open } = useDirectory();
  const router = useRouter();
  const path = usePathname();
  const search = useSearchParams().toString();
  const [, page, first = '', second = ''] = path.split('/').map(decode);
  const artifacts = page === 'artifacts';
  const target = artifacts ? first : second;
  const source = sources.find((s) => s.id === target);
  const href = search ? `${path}?${search}` : path;
  useEffect(() => {
    if (source?.available && target !== active) open(target, href);
  }, [source, active, target, href, open]);
  const back = () => router.push(`/${page}`);
  return (
    <main className="flex h-full min-w-0 flex-col overflow-hidden">
      {phone && (
        <div className="flex items-center gap-2 px-4 pt-[env(safe-area-inset-top)]">
          <Action tone="quiet" onClick={() => router.push('/')}>
            Agents
          </Action>{' '}
          /{' '}
          <Action tone="quiet" onClick={back}>
            {artifacts ? 'Artifacts' : 'Plugins'}
          </Action>
        </div>
      )}
      <Suspense fallback={null}>
        {target && (!source?.available || target !== active) ? (
          <PageBody label="Gateway">
            <PageHeading
              title={source?.name ?? 'Gateway unavailable'}
              onBack={back}
              description={
                source?.available
                  ? 'Opening…'
                  : (source?.status ?? 'This gateway has been removed.')
              }
            />
          </PageBody>
        ) : artifacts ? (
          source && second ? (
            <Detail key={href} source={source} id={second} />
          ) : (
            <Library />
          )
        ) : source ? (
          first.startsWith('custom:') ? (
            <CustomConnector key={href} name={first.slice(7)} />
          ) : (
            <ConnectorPage key={href} id={first} />
          )
        ) : (
          <Catalog id={first} />
        )}
      </Suspense>
    </main>
  );
}
