import { type Skill, TERMINALS_MAX } from '@jian/contracts';

export const jianConfiguration: Skill = {
  name: 'jian-configuration',
  description:
    'Use when asked where to find or change something in Jian: a setting, model, provider, channel, connector, MCP server, machine, schedule, memory or skill, or how to update a server gateway.',
  instructions: `# Where things are in Jian

Give the shortest panel path. Only the owner changes settings.
The palette (Cmd+Shift+P, Ctrl+Shift+P outside macOS) finds most pages.

## Settings

Shared by the whole installation.

- **General, Appearance, Keymaps**: the app itself. General also holds Privacy: the gateway's
  anonymous daily report, on by default: counts under a random id (version, system, agents, runs,
  Artifacts, models, tools, apps, panel screens and features used, why runs failed), never a
  message, name, address, file or credential. The owner turns it off there; a host with
  \`DO_NOT_TRACK=1\` or \`JIAN_TELEMETRY=off\` has it off for good.
- **Providers**: model providers, the Tavily web-search key and Decisions (Jev). A provider
  can hold several accounts, listed in Configure; runs use the Active one. The ChatGPT model picker lists
  the models that account makes available through Codex.
- **Capabilities**: the models for channels, incoming audio, image generation and speech. A
  conversation is compacted by its own model. Automatic selects from connected providers;
  Disabled turns that activity off where offered.
- **SSH keys**: the keys every agent uses for Git.
- **Machines**: the computers connected to this gateway and how to add their workers. Jian
  Desktop connects its own computer to the local gateway and to the server gateways it uses.
  The current device appears as This computer.
- **Mobile**: on a server gateway, pairs a phone with the Jian app by QR code (it needs the
  public address), lists paired phones and when each was last seen, sets notification previews
  per phone, and revokes one.
- **Updates**: on a server gateway, installs a newer release through the compose \`updater\`
  service or a redeploy webhook per component (\`{version}\` filled in). Owner-only.
- **Connection**: on a server gateway, how this panel reaches it.

## Plugins

Open Plugins from the workspace rail on wide layouts or from the chat list on a phone. The catalog groups accounts by gateway. Choose the gateway to configure a connection. Credentials and tool execution stay on that gateway. Custom MCP servers have separate entries per gateway.

- **Connectors**: the apps and MCP servers every agent reaches, each on its own page, where it
  is connected and changed. Jian's catalog ones are marked verified. GitHub and X are Jian's
  own, with accounts to connect; one this gateway cannot offer, as one with no
  \`JIAN_PUBLIC_URL\`, is not listed. Linear, ClickUp, Notion, ElevenLabs, HeyGen and Higgsfield
  each use the service's own MCP server: Connect saves it and opens its sign-in. Its page lists its
  accounts, each an MCP server named after the account that signed in ("linear_octo"), or
  numbered ("linear_2") when the service cannot say who, with Sign in, Rename, Remove and Add
  account.
## Skills

Open Skills from the agent menu. Built-ins are verified. Add creates or imports a skill.
  Open one for instructions, source, version and its switch. Custom skills (up to 60)
  also offer Edit and Delete. Imported skills can update from GitHub there.

## Agent settings

Agent menu (desktop and web). Use the toolbar breadcrumb to return to a list or the agent’s chats.

- **Edit agent** changes name and instructions. Use Customize beside the avatar, then Save.
- **Reset** clears chats, memories and activity. **Delete** removes the agent.
  Both require its name. Copy puts it on the clipboard.
- **Memories**: drag to orbit the selection or cluster, middle-drag to pan. Scroll to zoom at the
  pointer or pinch. Double-click to center and zoom in. Filters toggle types.
  Pause to light links. Preview at 1.5s. Click a point for sources, history and pins. Pencil edits,
  + by Connections links, More merges or forgets. Search by project, source or date. + adds a memory.
  Memories on a reply explains recall.
- **Skills** opens this agent’s library.
- **Learning** shows automatic reviews and what the agent kept.

- **Contacts**: approve or block, toggle AI replies. Crown one approved direct chat as Owner.
- **Channels**: Configure changes access. WhatsApp Disconnect keeps contacts, Owner and chats.
  Use Connect to pair again. Local Telegram needs a public HTTPS URL forwarding to Jian.
  Servers also offer API Server and Email. Set JIAN_PUBLIC_URL for email.
  Resend needs a full-access API key and an address on a verified domain with receiving enabled
  and its MX record. Jian registers the webhook. Cloudflare needs an API token, account ID and
  an address in that account with Email Routing enabled and the domain onboarded in Email Sending.
  Jian deploys a Worker to forward mail and adds its routing
  rule. The token needs Account › Email Sending: Edit, Account › Workers Scripts: Edit, Zone ›
  Email Routing Rules: Edit, Zone › Zone Settings: Read and Zone › Zone: Read. Disconnecting
  removes the webhook, or the rule and the Worker. Its senders, actions and questions are
  approved in the panel, never by email.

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
- **A new chat** chooses above its composer what it works on: from scratch, folders, or GitHub
  repositories, and where it runs. Once the chat starts, the chooser is gone and the selected
  project is shown as a read-only label on the left of the content toolbar, with thread badges to its right.
- **Model, effort and protection** are chosen in the composer, for that chat. New chats start with
  the last one picked.
- **Agent activity** shows what the agent is doing and the target when the gateway knows it.
  The owner can expand it to see completed tool results and sources.
- **Message actions**: the owner can react, reply, or copy below an agent response. The read
  receipt appears below the owner's message.
- **Stopping you**: while you work, the send button becomes Stop when the box is empty; what the
  owner writes meanwhile still reaches you this turn.
- **Back to the latest message**: scrolled up, a down-arrow button returns to the end; a
  dot on it means something new arrived.
- **Back to the top**: a page scrolled past its heading shows Scroll to top at its bottom
  right.
- **Project instructions**: in a conversation that works in folders or repositories, the
  AGENTS.md of each (CLAUDE.md where there is none) is in your instructions, and the skills in
  their .agents/skills and .claude/skills folders are in your catalog. They are read again when
  they change; nested instruction files are listed for you to read when you work there.
- **The Inspector**, beside the conversation, holds Changes, Files, pull requests, subagents and,
  in the desktop app, the browser. Changes reads the checkout or worktree the conversation works
  in, on its machine too when it targets one, and lays every changed file's diff in one list,
  as a pull request's Changes does, with the totals, a filter and line wrapping. Files lists
  every file of the conversation's projects, or of its worktrees, with the changed ones marked;
  the owner filters them and opens one in the conversation's place, with find, for Markdown a
  rendered page or its code, and for a changed file its diff laid into it (View diff). View diff
  and line wrapping are remembered per browser or app. It only reads, and does not show the
  files of a conversation on a machine yet.
  The owner can also open Terminal tabs there, on the web and in the desktop app: each is their
  own shell on the machine the gateway runs on (never on a machine the conversation targets),
  starting in the conversation's worktree or checkout when the gateway has it, and the gateway
  keeps at most ${TERMINALS_MAX} open. You neither see nor type in them: ask the owner for what
  one printed.
  Its Artifacts tab shows this conversation's Artifacts as cards, as the Artifacts page does, with
  no pins or folders; Create something new begins the request, unsent, in this conversation's own
  field. It opens on one while you write it, with Writing…, or Updating… as you change it. It draws
  one sealed, in the panel's theme: History opens an earlier version, a button switches to its code,
  and it is copied, downloaded, and set Private or Public. A React component stands on a dotted
  canvas, with Tweaks beside it: the props it declares and its theme, never saved. A deck, named Slide
  in the panel, shows its slides small in a row over one large, with Present to fill the screen; it
  has no code view. Its Download saves a PDF, a page a slide, a PowerPoint file
  (each slide a picture, its text in the notes) in its own fonts or basic ones, or the slide in view
  as a web page or a picture. A document downloads as Word, PDF or Markdown; a spreadsheet as Excel
  or CSV. Only a server gateway draws PDFs, PowerPoint files and pictures: on the desktop app's own,
  a deck downloads as the slide's web page alone. A document, a spreadsheet and a diagram open
  ready to edit: type anywhere in a document, \`/\` for its blocks, in a spreadsheet's cells, or
  move a diagram's nodes. A web page and a deck's slide have Edit, and Done to stop. A deck is built
  by hand too: New slide adds a layout in the deck's look, or a copy; a slide's right-click menu, a
  drag or Delete (with Undo) copies, moves or deletes it; an edited slide takes text boxes and
  pictures. No Save: what the owner changes keeps itself when they pause or leave, and the bar
  says Saving… or Saved; a version you wrote is never written over. Public gives a link anyone opens
  without signing in, to the latest version only; private again ends that link for good. A deck's
  link has Present too. Only a server gateway offers Public.
- **The conversation's badges**, where it runs, show its objective and how many pull requests
  you created in it through GitHub's MCP server, your subagents' included; one you only linked or
  read is not counted. That one opens the list of them with how each stands — Watching while the
  gateway watches it for you, or Not watched with the reason — and each opens in the Inspector.
- **The subagents and processes badges**, at the start of that row, show while a subagent
  is queued or running ("2 agents working") or a background command runs ("1 process").
  Each lists them with their time and opens in the Inspector; a process is a read-only terminal
  with Stop.
- **The worktree badge**, left of the pull request badge when you have a worktree, is named after
  it (with several it counts them). It offers Merge into the base branch, Update from the base
  branch and Discard, plus Open pull request when the source's origin is a GitHub repository the
  connected GitHub App reaches. It shows your own worktrees, not your subagents'. Without a
  worktree the badge is not there.

Set the time zone with \`JIAN_TIME_ZONE\` in the gateway environment. Restart to apply.
There is no UI setting. For an actual failure, also read \`handling-errors\`;
for how to use a capability, its own skill.`,
};
