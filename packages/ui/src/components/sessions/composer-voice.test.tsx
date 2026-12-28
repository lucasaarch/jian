import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Composer } from './composer';

vi.mock('../ui', () => ({ AudioPlayer: () => null }));

class Recorder {
  static isTypeSupported = (type: string) => type.startsWith('audio/webm');
  mimeType = 'audio/webm;codecs=opus';
  state = 'inactive';
  ondataavailable?: (event: { data: Blob }) => void;
  onstop?: () => void;
  start() {
    this.state = 'recording';
  }
  stop() {
    this.state = 'inactive';
    queueMicrotask(() => {
      this.ondataavailable?.({ data: new Blob(['sample']) });
      this.onstop?.();
    });
  }
}

const mic = () => {
  const track = {
    enabled: true,
    stop() {
      this.enabled = false;
    },
  };
  return { track, stream: { getTracks: () => [track] } };
};
const container = document.createElement('div');
let root: ReturnType<typeof createRoot>;
const getUserMedia = vi.fn();
const send = vi.fn(async () => undefined);
const render = (draftKey?: string) =>
  act(async () => {
    root.render(
      <Composer
        name="Nova"
        draft
        draftKey={draftKey}
        upload={vi.fn()}
        send={send}
        onSent={vi.fn()}
      />,
    );
  });
const click = (label: string) =>
  act(async () => {
    const button = container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);
    if (!button) throw new Error(`Missing ${label}`);
    button.click();
  });

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('MediaRecorder', Recorder);
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL() {
        return 'blob:preview';
      }
      static revokeObjectURL() {}
    },
  );
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('keeps a voice note for review and sends it only when requested', async () => {
  const { stream, track } = mic();
  getUserMedia.mockResolvedValueOnce(stream);
  await render();
  await click('Record a voice note');
  await click('Stop recording');
  expect(track.enabled).toBe(false);
  expect(send).not.toHaveBeenCalled();
  await click('Send');
  expect(send).toHaveBeenCalledWith('', [
    expect.objectContaining({
      kind: 'audio',
      mimeType: 'audio/webm',
      voice: true,
      bytes: 6,
    }),
  ]);
});

it('releases a late permission grant without interrupting a new recording', async () => {
  const first = mic();
  const next = mic();
  const permission = Promise.withResolvers<typeof first.stream>();
  getUserMedia.mockReturnValueOnce(permission.promise).mockResolvedValueOnce(next.stream);
  await render();
  await click('Record a voice note');
  await click('Discard the recording');
  await click('Record a voice note');
  await act(async () => permission.resolve(first.stream));
  expect(first.track.enabled).toBe(false);
  expect(next.track.enabled).toBe(true);
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  });
  expect(next.track.enabled).toBe(false);
  expect(container.querySelector('button[aria-label="Send"]:disabled')).not.toBeNull();
});

it('releases the microphone on a draft change', async () => {
  const { stream, track } = mic();
  getUserMedia.mockResolvedValueOnce(stream);
  await render('one');
  await click('Record a voice note');
  await render('two');
  expect(track.enabled).toBe(false);
  expect(container.querySelector('.attachment')).toBeNull();
});

it('lets the owner retry after denied permission', async () => {
  getUserMedia.mockRejectedValueOnce(new DOMException('Denied', 'NotAllowedError'));
  await render();
  await click('Record a voice note');
  expect(container.textContent).toContain('Allow microphone access');
  const retry = mic();
  getUserMedia.mockResolvedValueOnce(retry.stream);
  await click('Record a voice note');
  await click('Discard the recording');
  expect(retry.track.enabled).toBe(false);
});
