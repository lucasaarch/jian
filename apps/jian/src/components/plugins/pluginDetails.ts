/** Details Jian chooses to show for the native plugin integrations it provides. */
export interface PluginDetails {
  category: string;
  website: string;
  privacy: string;
  terms: string;
  examples: string[];
}

export const pluginDetails: Record<string, PluginDetails> = {
  github: {
    category: 'Developer Tools',
    website: 'https://github.com',
    privacy: 'https://github.com/site/privacy',
    terms: 'https://docs.github.com/en/site-policy/github-terms/github-terms-of-service',
    examples: [
      'Summarize the open pull requests in a repository, including their reviews and checks.',
      'Read an issue and suggest a concise, helpful response to the discussion.',
      'Review a pull request and highlight risks or missing tests.',
    ],
  },
  linear: {
    category: 'Project Management',
    website: 'https://linear.app',
    privacy: 'https://linear.app/privacy',
    terms: 'https://linear.app/terms',
    examples: [
      'Find open issues in team ENG related to [topic] and summarize the common themes.',
      'Summarize the issues in project [project] that need attention this week.',
      'Create a Linear issue in team ENG for [task], with a clear title and description.',
    ],
  },
};

export const pluginDataNotice =
  'When an agent uses a plugin, it may send information from your request to the connected service. ' +
  'The service can read or change data allowed by the connected account, and its privacy policy ' +
  'and terms apply. You can manage or disconnect integrations anytime in Customize → Plugins.';

export const marketplacePluginDataNotice =
  'Marketplace plugins are provided by their listed authors. Their Skills can guide agent behavior, ' +
  'and their MCP servers may receive information from your requests or act on data using the ' +
  'credentials you provide. Review the source repository before installing. The author’s terms and ' +
  'privacy policy apply. You can manage installed plugins in Customize → Plugins.';
