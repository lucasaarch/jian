import type { PluginView } from '@jian/protocol';
import { PluginInformationSection } from './PluginInformationSection';
import { officialPluginCategories } from './pluginCategories';
import { pluginDataNotice, pluginDetails } from './pluginDetails';

/** Jian's metadata for a plugin and its shared notice about information sent through tools. */
export function PluginInformation({ plugin }: { plugin: PluginView }) {
  const details = pluginDetails[plugin.id];
  const category = officialPluginCategories[plugin.id];
  const links = [
    { label: 'Website', href: details?.website },
    { label: 'Privacy policy', href: details?.privacy },
    { label: 'Terms of service', href: details?.terms },
  ];

  const rows = [
    ...(category ? [{ label: 'Category', value: category }] : []),
    { label: 'Developer', value: 'Jian' },
    ...links.flatMap(({ label, href }) => (href ? [{ label, value: href, href }] : [])),
  ];

  return <PluginInformationSection rows={rows} notice={pluginDataNotice} />;
}
