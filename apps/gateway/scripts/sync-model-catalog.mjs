import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const catalogPath = resolve(root, 'src/providers/catalog/models.json');
const metadataPath = resolve(root, 'src/providers/catalog/models.meta.json');
const url = 'https://models.dev/api.json?type=all';

// The IDs in this deliberately small file are the reviewed set. Sync updates metadata for those
// keys only; adding a key is a separate product decision and can never happen from this download.
const selected = JSON.parse(await readFile(catalogPath, 'utf8'));
const response = await fetch(url, { headers: { accept: 'application/json' } });
if (!response.ok) throw new Error(`models.dev returned HTTP ${response.status}`);
const upstream = await response.json();
if (!upstream || typeof upstream !== 'object' || Array.isArray(upstream)) {
  throw new Error('models.dev returned an invalid provider catalog');
}

const models = {};
for (const [providerId, selectedModels] of Object.entries(selected)) {
  if (!selectedModels || typeof selectedModels !== 'object' || Array.isArray(selectedModels)) {
    throw new Error(`Invalid selected-model list: ${providerId}`);
  }
  const upstreamModels = upstream[providerId]?.models;
  if (!upstreamModels || typeof upstreamModels !== 'object') {
    throw new Error(`models.dev has no model list for ${providerId}`);
  }
  models[providerId] = {};
  for (const id of Object.keys(selectedModels)) {
    const model = upstreamModels[id];
    if (model) {
      models[providerId][id] = model;
      continue;
    }
    // Google and xAI document some current media models before models.dev indexes them.
    // Keep an explicitly sourced local record until models.dev supplies its metadata.
    const local = selectedModels[id];
    if (typeof local?.jian_verified_from !== 'string') {
      throw new Error(`models.dev has no metadata for ${providerId}/${id}`);
    }
    models[providerId][id] = local;
  }
}

const serialized = `${JSON.stringify(models, null, 2)}\n`;
const metadata = `${JSON.stringify(
  {
    source: url,
    syncedAt: new Date().toISOString(),
    sha256: createHash('sha256').update(serialized).digest('hex'),
    providerCount: Object.keys(models).length,
    modelCount: Object.values(models).reduce(
      (count, provider) => count + Object.keys(provider).length,
      0,
    ),
    documentedFallbackCount: Object.values(models)
      .flatMap((provider) => Object.values(provider))
      .filter((model) => typeof model?.jian_verified_from === 'string').length,
  },
  null,
  2,
)}\n`;

await mkdir(dirname(catalogPath), { recursive: true });
const catalogTemp = `${catalogPath}.tmp`;
const metadataTemp = `${metadataPath}.tmp`;
await writeFile(catalogTemp, serialized);
await writeFile(metadataTemp, metadata);
await rename(catalogTemp, catalogPath);
await rename(metadataTemp, metadataPath);

console.log(`Updated metadata for ${JSON.parse(metadata).modelCount} selected models.`);
console.log('The selected model IDs were not changed.');
