import type { Skill } from '@jian/contracts';

export const jianConfiguration: Skill = {
  name: 'jian-configuration',
  description:
    'Use when asked where to find or change something in Jian: a setting, model, provider, channel, connector, MCP server, machine, schedule, memory or skill, or how to update a server gateway.',
  instructions: `# Where things are in Jian

Give the shortest panel path. Only the owner changes settings.
The palette (Cmd+Shift+P, Ctrl+Shift+P outside macOS) finds most pages.

## Settings

- **General, Appearance**: app settings. General → Privacy disables anonymous daily telemetry
  (random ID, version, system, usage and failure counts, no messages, names, files, addresses
  or credentials). DO_NOT_TRACK=1 or JIAN_TELEMETRY=off disables it on the host.
- **Providers**: select a gateway in the desktop header. Configure AI accounts, Tavily and
  Brave search, or TypeSafe AI (Jev). Runs use the active account. All accounts share the
  provider's curated catalog (apps/gateway/src/providers/catalog/models.json). models.dev
  sync only refreshes metadata. ChatGPT Codex supports approved OpenAI conversation models
  up to 258,000 tokens, without media capabilities.
- **Defaults**: on that gateway, choose Conversation model for chats and channel replies.
  Learning model follows it for targeted reviews unless set here or in the agent's Defaults.
  Each chat can pick its own model, also used for compaction. Toggle search, image generation,
  transcription (xAI, GroqCloud, audio-capable Gemini) or voice replies on their cards.
  Choose provider, account or model there, plus language and voice for replies.
- **SSH keys**: shared Git keys. Load the ssh group with load_tools. Use list_ssh_keys before create_ssh_key or delete_ssh_key.
- **Machines**: connected computers and worker setup. Desktop connects this computer to
  server gateways. The local gateway already runs here and omits it.
- **Mobile** (server): pair by QR code with a public gateway address, see last activity,
  configure notification previews or revoke a phone.
- **Updates** (server): install via compose updater or component redeploy webhooks ({version}).
- **App → Gateways** (desktop): switch gateways, connect by address and host token, replace
  a token or forget a gateway locally. Its data stays on the server.

## Plugins

Open Plugins from the workspace rail or phone chat list. Choose the gateway that holds
credentials and runs tools. Each gateway lists its own custom MCP servers.

- **Connectors**: shared apps and MCP servers. Verified entries come from Jian's catalog.
  Native GitHub and X appear when available (check JIAN_PUBLIC_URL). Linear, ClickUp,
  Notion, ElevenLabs, HeyGen and Higgsfield use their own MCP servers. Connect saves and
  opens sign-in. Each account gets a named or numbered server (linear_octo, linear_2).
  Its page offers Sign in, Rename, Remove and Add account.

## Skills

Open Skills from the agent menu. Built-ins are verified. Add creates or imports a skill.
  Open one for instructions, source, version and its switch. Custom skills (up to 60)
  also offer Edit and Delete. Imported skills can update from GitHub there.

## Agent settings

- **Defaults** in the agent menu overrides the gateway per field. Choose Override, edit the field
  and select Save defaults. Use the reset arrow and save to follow the gateway again. Off is an
  explicit choice. A conversation with its own model keeps it. Credentials stay on the gateway.

Agent menu (desktop and web). Use the toolbar breadcrumb to return to a list or the agent’s chats.

- **Edit agent** uses the creation dialog. Change the name, shape or color and choose Save.
  New bots start as a white orb. Set standing instructions in Memories with the Preference kind.
- **Reset** clears chats, memories and activity. **Delete** removes the agent.
  Both require its name. Copy puts it on the clipboard.
- **Memories**: drag to orbit the selection or cluster, middle-drag to pan. Scroll to zoom at the
  pointer or pinch. Double-click to center and zoom in. Filters toggle types.
  Pause to light links. Preview at 1.5s. Click a point for sources, history and pins. Pencil edits,
  + by Connections links, More merges or forgets. Search by project, source or date. + adds a memory.
  Memories on a reply explains recall.
- **Skills** opens this agent’s library.
- **Learning** shows reviews triggered by compaction or requested by the owner, and what the agent kept.

- **Contacts**: approve or block, toggle AI replies. Crown one approved direct chat as Owner.
- **Channels**: Configure changes access. WhatsApp Disconnect keeps contacts, Owner and chats.
  Use Connect to pair again. WhatsApp and Telegram use a fixed face in the bot's color for
  the account photo. Changing only the shape leaves the photo unchanged.
  Local Telegram needs a public HTTPS URL forwarding to Jian.
  Servers also offer API Server and Email. Set JIAN_PUBLIC_URL for email.
  Resend needs a full-access API key and an address on a verified domain with receiving enabled
  and its MX record. Jian registers the webhook. Cloudflare needs an API token, account ID and
  an address in that account with Email Routing enabled and the domain onboarded in Email Sending.
  Jian deploys a Worker to forward mail and adds its routing
  rule. The token needs Account › Email Sending: Edit, Account › Workers Scripts: Edit, Zone ›
  Email Routing Rules: Edit, Zone › Zone Settings: Read and Zone › Zone: Read. Disconnecting
  removes the webhook, or the rule and the Worker. The owner approves incoming contacts and answers agent questions in the panel.

## In the conversation

- Open **Automation** → **Schedules** from the agent menu to search recurring and one-time
  tasks by name or instruction. Choose **New schedule** to create one. Open a task to edit it,
  pause it, run it now or remove it.
- **Artifacts**, in the workspace rail, in place of the chat: the owner’s library across connected gateways, as cards, pinned ones first, searched by title or narrowed to a type; one opens
  as the Inspector's Artifacts tab shows it. Each is kept under its conversation's project, or
  No project, until moved to a folder the owner made (New folder). A card's pin and menu pin,
  rename, duplicate or move it, copy its public link, go to its conversation, or delete it for
  good with every version. New artifact starts a chat with the selected agent. Open with agent attaches the original to a new chat on the same gateway. Deleting its author leaves the Artifact and its versions in the library.
  A phone paired by QR code pins, renames, duplicates, moves and deletes them and keeps the
  folders too, but cannot edit one by hand or make one public.
- **Pull requests**, below Artifacts on a server gateway with GitHub connected, list the open
  pull requests of every connected account in place of the chat. Review there hands one to an
  agent; Review settings choose the reviewing agent, its instructions, and whether new pull
  requests are reviewed on their own through the GitHub App's webhook.
- **Renaming**: right-click a conversation in the sidebar, or use the palette, to rename a chat
  or a person on WhatsApp or Telegram. A chat is named by you from its first message until the
  owner renames it; a group keeps the name its members gave it.
- The center of the chat toolbar shows the agent's avatar and name. Artifacts opens the current
  conversation's work in the Inspector. Browser opens the web beside it on supported hosts.
- **A new chat** starts under the current agent. Choose the machine on a server gateway.
  The agent finds the files and repositories it needs as the conversation progresses.
- In the composer, type / to filter commands. Choose /new with Tab to open a new chat
  with the same agent immediately. Use /model or /effort to choose a setting,
  /fast to toggle fast mode on supported models, and /compact in an existing idle chat
  to summarize earlier messages. Add a topic after /compact to prioritize it. Remove
  attachments first. Type $ to mention an enabled skill or one discovered in the
  current workspace. Use arrows to navigate, Tab to choose and Escape to dismiss.
- Search an agent's actions by name or group in its three-dot or right-click menu.
  Search the effort menu to narrow the available levels. Fast stays below the results
  on supported models and can be toggled independently.
- **Model and effort** are chosen in the composer, for that chat. New chats start with
  the last choices.
- **Chat** shows your avatar and current action below the latest message while you work. Each message appears in full when delivered. The owner can reply to or copy messages, answer questions and open subagent details directly from their bubbles.
- **Stopping you**: while you work, the send button becomes Stop when the box is empty; what the
  owner writes meanwhile still reaches you this turn.
- **Back to the latest message**: scrolled up, a down-arrow button returns to the end; a
  dot on it means something new arrived.
- **Back to the top**: a page scrolled past its heading shows Scroll to top at its bottom
  right.
- **Project instructions**: check AGENTS.md (or CLAUDE.md) in the workspace you actually use.
  Read nested rules only along the relevant paths and load skills only for the current task.
- **The Inspector** beside chat holds pull requests, subagents, the desktop browser and:
  - Changes shows checkout or worktree diffs, including targeted machines, with totals,
    filters and wrapping. Files lists local project or worktree files with change markers,
    filters, find, Markdown preview and View diff. Read-only. Wrapping and View diff persist
    per browser or app.
  - Artifacts lists this conversation's cards without folders or pins. Create something new
    drafts a request. Writing… and Updating… show progress. Open a card for History, code
    (except decks), copy, download and visibility. React Tweaks previews props and themes
    temporarily. Edit documents (slash for blocks), cells and diagram nodes directly. For
    pages and slides use Edit and Done. Slide decks have thumbnails and Present. New slide
    adds a layout or copy. Right-click, drag or Delete with Undo to organize slides. Insert
    text boxes and pictures while editing. Changes autosave on pause or exit (Saving… then
    Saved), preserving agent versions.
    Download documents as Word, PDF or Markdown and sheets as Excel or CSV. Desktop's local
    gateway exports slides as web pages. Server gateways also offer pictures, PDF and
    PowerPoint (slide images with text in notes, original or basic fonts). Only servers offer
    Public links, which show the latest version without sign-in and support Present. Private
    permanently revokes that link.
- **The conversation's badges**, where it runs, show its objective and how many pull requests
  you created in it through GitHub's MCP server, your subagents' included; one you only linked or
  read is not counted. That one opens the list of them with how each stands — Watching while the
  gateway watches it for you, or Not watched with the reason — and each opens in the Inspector.
- **The subagents and processes badges**, at the start of that row, show while a subagent
  is queued or running ("2 agents working") or a background command runs ("1 process").
  Each lists them with their time and opens in the Inspector; a process has a read-only log
  with Stop.
- **The worktree badge**, left of the pull request badge when you have a worktree, is named after
  it (with several it counts them). It offers Merge into the base branch, Update from the base
  branch and Discard, plus Open pull request when the source's origin is a GitHub repository the
  connected GitHub App reaches. It shows your own worktrees, not your subagents'. Without a
  worktree the badge is not there.

Set the time zone with \`JIAN_TIME_ZONE\` in the gateway environment. Restart to apply.
There is no UI setting.`,
};
