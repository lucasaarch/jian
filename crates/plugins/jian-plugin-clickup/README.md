# ClickUp plugin

This plugin connects through Jian's relay and stores the OAuth access token in the account vault.
ClickUp's API v2 access token currently has no expiry; when ClickUp revokes authorization, the
account needs to be connected again. A connected account represents one authorization, which may
cover multiple ClickUp Workspaces. The `list_workspaces` tool shows which Workspaces are available.

The relay must register provider id `clickup` with Jian's ClickUp OAuth application. ClickUp's
authorization endpoint is `https://app.clickup.com/api`; its token endpoint is
`https://api.clickup.com/api/v2/oauth/token`. Token exchange uses `client_id`, `client_secret` and
`code`. ClickUp documents OAuth state but does not document PKCE for this flow, so the relay must
not send or enforce a PKCE challenge for this provider. The relay should validate its signed state,
use a one-time callback handle, and return the access token plus the authenticated ClickUp user
identity in `external`.

The plugin exposes tools for listing Workspaces, Spaces, Folders, Lists and tasks, reading tasks,
and creating, updating and commenting on tasks. The ClickUp REST API remains the source of truth
for authorization to each Workspace.

References:

- [ClickUp API authentication](https://developer.clickup.com/docs/authentication)
- [Get Access Token](https://developer.clickup.com/reference/getaccesstoken)
- [Get Tasks](https://developer.clickup.com/reference/gettasks)
- [Create Task](https://developer.clickup.com/reference/createtask)
