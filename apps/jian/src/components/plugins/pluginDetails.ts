/** Details Jian shows for the native plugin integrations it provides. */
export interface PluginDetails {
  website?: string;
  privacy?: string;
  terms?: string;
  examples: string[];
}

export const pluginDetails: Record<string, PluginDetails> = {
  atlassian: {
    examples: [
      'Find Jira issues about the billing migration and group open blockers by project.',
      'Summarize the incident response guide from the Engineering space in Confluence.',
      'Check Jira for an existing issue about duplicate receipts and draft one if needed.',
    ],
  },
  canva: {
    examples: [
      'Find the Canva design for the product launch and share its edit link.',
      'Show me the details of the latest design named Brand Guidelines.',
      'Export the approved Product Overview design as a PDF.',
    ],
  },
  clickup: {
    examples: [
      'Summarize open tasks in the Launch list and call out overdue work.',
      'Find the task about checkout copy in the Marketing space and summarize its status.',
      'Create a task called Review welcome emails in the Onboarding list.',
    ],
  },
  composio: {
    examples: [
      'Find recent messages about launch dates in my Gmail account connected through Composio.',
      'Summarize the milestone updates in my Google Sheets launch tracker through Composio.',
      'Find the existing onboarding task in my connected Asana workspace through Composio.',
    ],
  },
  elevenlabs: {
    examples: [
      'List available ElevenLabs voices that could narrate a calm English product tour.',
      'Check my remaining ElevenLabs character quota and when it resets.',
      'Generate an MP3 using my saved narrator voice and this text: “Welcome to your new workspace.”',
    ],
  },
  figma: {
    examples: [
      'Summarize the comments on my Figma file and group them by design concern.',
      'Inspect the navigation frame from my Figma link and summarize its structure.',
      'List the published components in the Figma file I share.',
    ],
  },
  github: {
    website: 'https://github.com',
    privacy: 'https://github.com/site/privacy',
    terms: 'https://docs.github.com/en/site-policy/github-terms/github-terms-of-service',
    examples: [
      'Summarize the open pull requests in a repository, including their reviews and checks.',
      'Read a GitHub issue and draft a concise response to the discussion.',
      'Review a GitHub pull request and highlight risks and missing tests in the changed code.',
    ],
  },
  heygen: {
    examples: [
      'Show the available HeyGen avatar looks and voices for a portrait onboarding video.',
      'Check the status of my latest HeyGen video and share the result link if it is ready.',
      'Generate a portrait HeyGen explainer from a prompt about our three onboarding steps.',
    ],
  },
  higgsfield: {
    examples: [
      'Generate an editorial image of a bright workspace with a notebook and morning light.',
      'Draft a Higgsfield prompt for a clean product photo with a dark background.',
      'Check the status of the Higgsfield request I share and return any completed image links.',
    ],
  },
  'hostinger-mail': {
    examples: [
      'Find recent messages about the catering invoice in my Hostinger mailbox.',
      'Summarize my five latest messages in the Hostinger Mail Inbox.',
      'Read the latest renewal email in Hostinger Mail and draft a short reply here.',
    ],
  },
  'icloud-calendar': {
    examples: [
      'Summarize tomorrow’s iCloud Calendar events in my local time.',
      'Find a free 30-minute window on my Work calendar next Tuesday afternoon.',
      'Add a 30-minute project check-in to my Work calendar next Thursday at 2 p.m.',
    ],
  },
  'icloud-mail': {
    examples: [
      'Find the latest iCloud Mail message about the hotel reservation and summarize the details.',
      'Catch me up on the five most recent messages in my iCloud inbox.',
      'Read the latest message about the venue and draft a reply here.',
    ],
  },
  linear: {
    website: 'https://linear.app',
    privacy: 'https://linear.app/privacy',
    terms: 'https://linear.app/terms',
    examples: [
      'Find open issues in Linear team ENG about sign-in and group them by issue type.',
      'Summarize the issues in my Onboarding project that need attention this week.',
      'Create a Linear issue in team ENG to add clear error messages to the sign-in form.',
    ],
  },
  mcp: {
    examples: [
      'Use the connected documentation server to find the current authentication guide and summarize the setup steps.',
      'Search the connected project server for open issues about sign-in and group them by status.',
      'Show me the current record in the connected server before changing its owner or status.',
    ],
  },
  notion: {
    examples: [
      'Find the Notion page called Launch Checklist and summarize the remaining steps.',
      'Read the onboarding guide in Notion and pull out its links and action items.',
      'Create a page called Launch Notes under the Product Handbook in Notion.',
    ],
  },
  outlook_calendar: {
    examples: [
      'Summarize my Outlook Calendar agenda tomorrow in my local time.',
      'Find a one-hour opening on my Outlook Calendar next Wednesday afternoon.',
      'Move my 30-minute project check-in on Friday from 2 p.m. to 3 p.m.',
    ],
  },
  outlook_email: {
    examples: [
      'Find recent Outlook messages about the renewal and summarize what changed.',
      'Show the key requests from my five latest Outlook emails.',
      'Read the last Outlook message about the office move and draft a response here.',
    ],
  },
  railway: {
    examples: [
      'Show the latest Railway deployments for the API service and summarize their status.',
      'Read the logs for the latest failed deployment of my Railway service and find the first relevant error.',
      'List the services and environments in my Billing project on Railway.',
    ],
  },
  shopify: {
    examples: [
      'Find Shopify products with “Field Notebook” in the title and summarize their details.',
      'Summarize recent unfulfilled Shopify orders from the connected store.',
      'Show the recent orders that match the order numbers I give you.',
    ],
  },
  slack: {
    examples: [
      'Summarize recent messages in the Slack launch channel and list open decisions.',
      'Read the Slack thread I share and identify the next steps and their owners.',
      'Catch me up on recent messages in the Slack support channel.',
    ],
  },
  superpowers: {
    examples: [
      'Help me clarify the design for a reminders feature before I start building it.',
      'Investigate why checkout intermittently loses the shipping address before proposing a fix.',
      'Review the verification for this change and tell me what still needs checking.',
    ],
  },
  teams: {
    examples: [
      'Summarize recent messages in the Product team’s General channel.',
      'Find the Teams group chat named Launch Planning and summarize the latest decisions.',
      'Draft an update for my Teams channel based on the most recent launch discussion.',
    ],
  },
  vercel: {
    examples: [
      'Summarize the latest Vercel deployments for the dashboard project and flag failures.',
      'List the domains registered to my Vercel team.',
      'Look up the status and URL of the Vercel deployment I share.',
    ],
  },
  x: {
    examples: [
      'Find recent posts about editable release notes and summarize the recurring themes.',
      'Summarize the latest posts from the X account I share and link to the relevant ones.',
      'Review recent mentions of my connected X profile and draft replies here.',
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
