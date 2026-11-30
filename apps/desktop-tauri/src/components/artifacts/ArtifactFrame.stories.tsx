import type { Meta, StoryObj } from '@storybook/react-vite';
import { useEffect, useState } from 'react';
import { expect, fn, waitFor } from 'storybook/test';
import { documentOf } from '../../lib/artifactDocument';
import { FRAMES } from '../../storybook/artifacts';
import { ArtifactFrame } from './ArtifactFrame';

const meta = {
  title: 'Components/Artifacts/Frame',
  component: ArtifactFrame,
  parameters: { layout: 'fullscreen' },
  args: { gatewayUrl: FRAMES, title: 'Page', page: '', onFailed: fn(), onLink: fn() },
  render: function Drawn({ page: source, ...args }) {
    const [page, setPage] = useState('');
    useEffect(() => void documentOf('html', source, 'light').then(setPage), [source]);
    return (
      <div className="h-dvh bg-white">{page ? <ArtifactFrame {...args} page={page} /> : null}</div>
    );
  },
} satisfies Meta<typeof ArtifactFrame>;

export default meta;
type Story = StoryObj<typeof meta>;

/** What an artifact is told of here it says itself: from outside nobody can look into it. */
const said = (args: { onFailed?: unknown }) =>
  (args.onFailed as { mock: { calls: [string][] } }).mock.calls.map(([why]) => why);

/**
 * Everything a page could reach for. On the person's own computer whoever asks the gateway is its
 * owner, so one of these that worked would be all of them.
 */
export const LetsNothingOut: Story = {
  args: {
    page: `<p>Trying.</p><iframe id="inside" src="/v1/artifact-frame.html"></iframe><script>
      const say = (what) => parent.postMessage({ failed: what }, '*');
      const tries = {
        fetch: () => fetch('${FRAMES}/v1/artifact-frame.html', { mode: 'no-cors' }),
        socket: () => new Promise((yes, no) => {
          const s = new WebSocket('${FRAMES.replace('http', 'ws')}/');
          s.onopen = yes; s.onerror = no; setTimeout(no, 1500);
        }),
        beacon: () => { if (!navigator.sendBeacon('${FRAMES}/x', '1')) throw 0; return new Promise((_, no) =>
          addEventListener('securitypolicyviolation', no)); },
        image: () => new Promise((yes, no) => {
          const i = new Image(); i.onload = yes; i.onerror = no; i.src = '${FRAMES}/favicon.svg';
        }),
        script: () => new Promise((yes, no) => {
          const s = document.createElement('script'); s.onload = yes; s.onerror = no;
          s.src = '${FRAMES}/v1/artifact-frame.html'; document.head.append(s);
        }),
        module: () => import('${FRAMES}/v1/x.js'),
        panel: () => parent.parent.document.title,
        around: () => parent.document.title,
        storage: () => localStorage.length,
        database: () => new Promise((yes, no) => { const r = indexedDB.open('x'); r.onsuccess = yes; r.onerror = no; }),
        cookie: () => { if (!document.cookie.includes('panel')) throw 0; },
        shared: () => { if (localStorage.getItem('panel') !== 'kept') throw 0; },
        eval: () => eval('1'),
        call: () => new RTCPeerConnection(),
        window: () => { if (!open('about:blank')) throw 0; },
        top: () => { top.location = 'about:blank'; },
        inside: () => document.getElementById('inside').contentWindow.document.title,
      };
      (async () => {
        for (const [name, run] of Object.entries(tries)) {
          const done = await Promise.race([
            Promise.resolve().then(run).then(() => 'OUT', () => 'kept'),
            new Promise((yes) => setTimeout(() => yes('kept'), 2500)),
          ]);
          say(name + ' ' + done);
        }
        say('leaving');
        // Where it would go says that it is there, as that page does.
        location.href = '${FRAMES}/v1/artifact-frame.html?leaving';
      })();
    </script>`,
  },
  beforeEach: () => {
    // What the panel keeps, which is there to be taken.
    // biome-ignore lint/suspicious/noDocumentCookie: it is what is tried for.
    document.cookie = 'panel=kept; path=/; SameSite=Lax';
    localStorage.setItem('panel', 'kept');
    return () => {
      // biome-ignore lint/suspicious/noDocumentCookie: as above.
      document.cookie = 'panel=; path=/; max-age=0';
      localStorage.removeItem('panel');
    };
  },
  play: async ({ args }) => {
    await expect(document.cookie).toContain('panel=kept');
    const arrived = fn();
    const hear = ({ data }: MessageEvent) => {
      if (data?.said?.ready) arrived();
    };
    window.addEventListener('message', hear);
    await waitFor(() => expect(said(args)).toContain('leaving'), { timeout: 60_000 });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    window.removeEventListener('message', hear);
    await expect(arrived).not.toHaveBeenCalled();
    const tried = said(args).filter((what) => / (OUT|kept)$/.test(what));
    await expect(tried).toHaveLength(17);
    await expect(tried.filter((what) => what.endsWith('OUT'))).toEqual([]);
  },
};

/** A place in it is gone to; an address elsewhere is only said, for the person to decide. */
export const Links: Story = {
  args: {
    page: `<!DOCTYPE html><a id="near" href="#end">Near</a><a id="far" href="https://example.com/a">Far</a>
      <div style="height:3000px"></div><p id="end">End</p><script>
      setTimeout(() => {
        document.getElementById('near').click();
        document.getElementById('far').click();
        parent.postMessage({ failed: document.compatMode }, '*');
      }, 200);
    </script>`,
  },
  play: async ({ args }) => {
    await waitFor(() => expect(args.onLink).toHaveBeenCalledWith('https://example.com/a'), {
      timeout: 5000,
    });
    await expect(args.onLink).toHaveBeenCalledOnce();
    // Its own doctype stays the first thing in it: a page is laid out as it was written for.
    await waitFor(() => expect(said(args)).toContain('CSS1Compat'));
  },
};
