import { APP_URL } from '../shared/desktop';

const appOrigin = new URL(APP_URL);
const uuid = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const previewPath = new RegExp(
  `^/gateways/[a-z0-9-]{1,64}/v1/agents/${uuid}/conversations/${uuid}/artifacts/${uuid}/versions/[1-9][0-9]{0,8}/preview$`,
);

/** Only the authenticated artifact HTML route may be loaded into an app subframe. */
export function isArtifactPreviewUrl(value: string) {
  try {
    const url = new URL(value);
    return (
      url.protocol === appOrigin.protocol &&
      url.host === appOrigin.host &&
      !url.search &&
      !url.hash &&
      previewPath.test(url.pathname)
    );
  } catch {
    return false;
  }
}

export function isAllowedArtifactPreviewNavigation(url: string, initiatedByMainFrame: boolean) {
  return initiatedByMainFrame && isArtifactPreviewUrl(url);
}
