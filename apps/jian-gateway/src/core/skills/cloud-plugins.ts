export const cloudPluginsSkill = {
  name: 'cloud-plugins',
  description: 'Find GitHub repositories and shared Notion pages through Jian Cloud.',
  instructions: `# Use linked Jian Cloud accounts

The owner connects a GitHub installation or a Notion workspace from Plugins. If an account is missing, ask the owner to link it there. OAuth completes in their browser. Never request their client secret, token, or authorization code.

Use list_cloud_github_repositories to list repositories from the linked GitHub installations. If hasMore is true, advance page as needed. If incomplete is true, report that some results could not be loaded. Listing repositories does not grant access to commits, issues, or pull requests. Use separate GitHub tools if available for those.

Use search_cloud_notion_pages to find pages by title. If it returns workspaces, choose the workspace the owner requested or ask which one to use. Pass the same workspaceId and query with the returned nextCursor for another page. Search returns page titles and links. Read and edit capabilities require separate tools.`,
};
