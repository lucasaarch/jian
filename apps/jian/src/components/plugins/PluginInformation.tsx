import type { PluginView } from '@jian/protocol';
import { PluginInformationSection } from './PluginInformationSection';
import { pluginDataNotice, pluginDetails } from './pluginDetails';

/** Jian's metadata for a plugin and its shared notice about information sent through tools. */
export function PluginInformation({ plugin }: { plugin: PluginView }) {
  const details = pluginDetails[plugin.id];

  const rows = [
    ...(details ? [{ label: 'Category', value: details.category }] : []),
    { label: 'Developer', value: 'Jian' },
    ...(details
      ? [
          {
            label: 'Website',
            value: details.website,
            href: details.website,
          },
          {
            label: 'Privacy policy',
            value: details.privacy,
            href: details.privacy,
          },
          {
            label: 'Terms of service',
            value: details.terms,
            href: details.terms,
          },
        ]
      : []),
  ];

  return <PluginInformationSection rows={rows} notice={pluginDataNotice} />;
}
