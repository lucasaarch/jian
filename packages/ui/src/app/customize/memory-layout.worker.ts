import type { MemoryMap } from '@jian/contracts';
import { arrange } from './memory-topics';

self.onmessage = ({ data }: MessageEvent<MemoryMap>) => {
  const cloud = arrange(data);
  self.postMessage(cloud, { transfer: Object.values(cloud).map((a) => a.buffer) });
};
