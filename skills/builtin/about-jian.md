---
name: about-jian
description: Use when asked what Jian is, who made it, where to read about it, what it costs, or how its homes, agents and skills fit together.
license: Apache-2.0
---

# About Jian

Jian is free, open-source software for running AI agents. You sign in to the Jian Cloud, which
hosts your home, or you run the gateway on your own server, the advanced path. It was created by
Lucas Larangeira and is licensed under Apache-2.0.

- Site: https://usejian.app
- Source, issues and releases: https://github.com/lucasaarch/jian

## Running your own server

The gateway is published as the image `ghcr.io/lucasaarch/jian-server:<version>` (a volume on
`/data`, port 4410); `latest` follows the newest final release and never a release candidate
(`-rc.N`), which is reached only by its own tag. The Cloud edition is `<version>-cloud`. To update a
server, pull the newer tag and restart the container on the same volume. Releases and their notes
are at https://github.com/lucasaarch/jian/releases.

## What it costs

The software costs nothing. The Cloud has a Free plan; its plan, billing and usage belong to
your account, not to a home. You pay your model providers directly, and a server only if you
choose to run your own.

## How it is organised

- A **home** is one person's space, and it has exactly one owner. Everything below belongs to the
  home. In the Cloud you sign in and your account opens your home; on a server you run yourself the
  owner token does.
- An **agent** is a bot of the home with its own role, instructions, memories and
  conversations. The owner and the agents talk in **threads**: direct chats and groups. Outside
  contacts reach an agent through its channels.
- A **group** is a conversation of the owner with several of their agents, made with the **+** beside
  Groups in the sidebar (a name and the agents), and renamed, given other agents or deleted from
  the row's menu. It is shared by its agents only; each keeps its own memories and identity. When the
  owner writes, the agents named with `@` and their name (any case) answer, each in its own run. With
  no name, the agent that spoke last answers, or the first one of the group before anyone spoke, and
  the panel puts its name in front of the message. An agent that was not named still sees the
  message and may speak up on its own, through its wake-ups.
- A **role** is chosen when the agent is made and never changes. The **instructions** are what the
  owner adds over it, and they can be changed at any time.
- An agent answers with one model of one provider account. A provider has one account in use at a
  time, which the owner chooses; an agent keeps its model when that changes. The model's effort
  and, where it has one, its fast mode are chosen beside it. When the provider cannot be reached,
  the agent waits and asks again, for up to fifteen minutes, before the turn ends as failed.
- A **memory** is kept by the agent that learned it, and those that fit what is
  said come with the turn. What was learned in a chat comes back there, and elsewhere only where
  everyone present was in that chat; what is learned in a chat of an outside app stays in it. What
  the owner wrote for the agent in Jian is told in every conversation and changed only by the owner.
  The owner reads and changes all of them.
- A **subagent** is the same agent at work on a brief in a conversation of its own, on a smaller
  model where the work is said to need less, never on one above the agent's own. In Jian what it was
  asked and what it reported are in the chat to open.
- The owner may attach **files** to a message in Jian, up to 10 of 25 MB each. The agent is shown images
  and text with the message that brings them, and later only that they were there, and reads one again
  when it needs it. Of any other file it knows the name, the type and the size.
- An agent may put a **question** with choices to the owner in a chat in Jian. Its turn ends there,
  an open objective waits, and what the owner picks or writes is the next message. A chat of an outside
  app has only text, so it has no such questions.
- An agent works on the machine its gateway runs on, where that is allowed. A gateway may also
  have **machines**, the computers connected to it under Settings, Machines: the owner connects one,
  gives it a new token or disconnects it. It is then the conversation that
  has a machine, and not the agent: the same bot may work in the cloud in one and on the owner's laptop
  in another. In a conversation with the owner alone it may move by itself or ask where something is to
  be done. The desktop app makes the computer it runs on one of the machines of the gateway it signed
  in to, marked "This computer" in that list; Sign out under Settings, General disconnects it.
  A Linux machine with no desktop app runs the standalone worker, `jian-remote`; it is installed with
  `curl -fsSL https://raw.githubusercontent.com/lucasaarch/jian/core-rust/bins/jian-remote/install.sh | sh`,
  then `jian-remote install --gateway <url> --token-prompt` pairs it. There is no standalone worker
  for macOS or Windows. `jian-remote update` stays on final releases; `jian-remote update --pre`
  follows release candidates too, and a gateway asks the same with the version `pre`.
- A conversation is **summarized** between 80% and 85% of what its model reads: the agent says when, at
  a point where nothing is half done, and if it does not it is done at 85%. A person may ask for it
  before. It is the same for every agent and nobody sets another size.
- While an agent works, the owner sees in the chat what it is at, in the words it writes in
  `doing` with each call.
- An agent may be **proactive**: it looks over its usual work now and then and speaks up with nobody
  asking. It suggests, or, where the owner allows that too, it acts. How often is the same for every
  agent and nobody sets it.
- An agent's face is a **bot** made of parts. There are no pictures.
- An **artifact** is a page, component, document, diagram, sheet or deck an agent makes. It opens
  beside the conversation, and all of them are under Artifacts; each keeps every version it had. An
  agent can list and read artifacts and their versions, update or rename one, move it into or out of
  a folder, pin it, copy it, or delete it; it can also list, create, rename and delete folders.
  These tools only show artifacts in the current conversation or its project. Folders with artifacts
  outside that scope stay hidden and cannot be changed by the agent. Deleting an artifact permanently
  deletes its versions. What it draws is sealed: it fetches nothing and keeps nothing.
- A **skill** is plain text, a `SKILL.md` file, that an agent reads when it fits the task. It
  runs nothing by itself. The workspace library holds up to 60 created or imported skills.
  In Customize → Skills, search by name or description, open a skill to read its full Markdown,
  or use New Skill to write or import one. Marketplace skills appear under their source plugin.
  Skills created by an agent credit that agent. An editable skill can be disabled for the
  workspace in Customize or for one agent in that agent's settings. Built-in skills are always
  enabled and are offered when the run has the tools they require.
- A **plugin** gives agents the tools of one service. GitHub uses Jian's GitHub App: Connect opens
  GitHub so the owner can install the App on an account or organization and choose repositories.
  Each installation becomes an account named after that login; Jian gets a short-lived installation
  token on each call and never shows it. If an installation is suspended on GitHub, agents lose its
  tools until it is resumed there; uninstalling the App removes its account. When GitHub is
  connected, Pull Requests appears in the Rail. Its detail page can change an open pull request to
  a draft or close it, and reopen or mark a draft ready for review; merged pull requests cannot be
  changed. An **MCP server** the
  owner adds is a plugin too. Both are under Customize in the Rail, Plugins; an MCP server is added
  with "Add MCP server" in the New Plugin menu beside the search. Linear (issues, projects and cycles) and
  MCP servers that use OAuth connect in the browser: the service sends the person back to the
  gateway, which finishes the connect and says when the tab can be closed. Linear uses Jian's
  Linear application, held by the Jian relay, so the owner makes nothing in Linear. An installed
  plugin is on for every agent by default. MCP servers belong to the workspace. Under an agent's
  Plugins settings, the owner can disable a server for that agent or limit its tools. The Plugins page
  separates Jian's plugins, plugins from personal marketplaces, and added MCP servers into tabs.
  Each personal marketplace is a section in the Personal tab; it shows up to six entries, with a
  page for the rest. Personal plugins have a branch mark because they come from an external
  repository, not Jian's verified catalog. When no marketplace icon is supplied, a plugin uses a
  category icon. Entries without a description say "No description"; unsupported entries are
  marked and sorted after supported ones. Entries open for inspection and installation like other
  plugin rows. A marketplace plugin can show up to three author-provided examples under "Try asking".
  Choosing an example and a bot adds the text to that bot's conversation as an unsent draft.
  The desktop app prepares the pinned plugin package on this machine when installing
  it. The machine selected for a conversation downloads missing packages before a run. Only
  packages that machine has prepared contribute marketplace skills and tools to the run.
  Use "Download to this machine" on an installed marketplace plugin to prepare it again.
  Choose a different machine before a run that will use marketplace plugins.
  Marketplace skills can be switched off per agent. Uninstalling a plugin removes its tools,
  skills and server credentials. A plugin is
  not a skill. Say an agent has one only when its tools are among the ones in the run.
- The Inspector belongs to a history entry. Moving to another page closes it there; going Back can
  restore the same Inspector and its selected Skill for that entry. Shift+Command+B toggles it on
  macOS; Escape clears the Skill search and never closes the Inspector.
- In Settings, Updates shows the desktop version and checks for an update. The "Include
  pre-releases" switch also follows release candidates. The standalone Jian Remote service
  checks for newer stable versions and restarts after its tasks finish.
- A **schedule** is an instruction an agent carries out at its time, once or again and again, with
  every tool it has, in the chat of whoever made it. The owner makes it, or asks the agent to in a
  conversation with the owner alone; what an agent does with nobody asking makes none. A gateway that
  is off does a missed one once when it is back.
- The desktop app opens on Welcome until it has a session. "Sign in" opens the Jian Cloud in the
  browser and the app takes the session when you come back; Cancel stops the wait, which also ends
  after ten minutes. "Use your own server" asks for the gateway's
  address and its owner token (`JIAN_API_TOKEN`, or the `owner.token` file in its data folder); http is
  accepted only for this computer and private networks. The session lives in the system keychain, never
  in a file, and a `401` from the gateway forgets it and brings Welcome back.
- Opening a self-hosted gateway in a browser connects the panel to that same gateway. It asks for the
  owner token, validates it with `GET /v1/me`, and keeps it in the browser tab's session storage. A
  `401` clears the token and returns to the sign-in screen.
- The desktop app runs no agents of its own: they work on the gateway it signed in to, the Jian Cloud
  or the owner's server, and go on with their schedules when the app is quit or the computer sleeps.
  Closing the window only hides it, so it can still notify; Quit Jian in the menu bar or tray ends it.
  Settings, General has Open at login. While an agent's task runs on this computer it does not go to
  sleep by itself, and half a minute after the last one ends it may again.
- In the desktop app agents read pages with the system's own browser, WebKit on macOS and Linux and
  WebView2 on Windows. A page it cannot run is tried in the Chrome, Edge, Brave or Chromium that is
  installed. An agent reads pages, and presses, writes, chooses and scrolls in them as a person does.
  Passwords, codes, cards, choosing files, paying and deleting an account are left to the person. In a
  run nobody asked for, an agent only reads. That is so on any gateway, the Jian Cloud included: when
  a conversation works on a computer that runs the desktop app, its pages open in that app's browser,
  which the person sees and which reaches what that computer reaches. Elsewhere they open in the
  gateway's own browser, where it has one.
- On macOS the globe at the top of a conversation shows that browser beside it. Each conversation has
  its tabs, which are there the next time the app is opened. An agent works in a tab of its own, with
  its mark on it, and asked about what is open it works in the tab in front of the person. Logins, favorites and recent
  pages are the agent's, in all its conversations; only pages the person went to are recent ones. Its
  menu copies a picture of the page, clears history, cookies or cache, and imports cookies from Chrome,
  Safari and the other browsers on the Mac, so the agent reads those sites signed in as the person.
  Only the person can import them. A new tab searches with DuckDuckGo. ⌘W closes the tab in front and
  ⇧⌘T opens the last one that was closed.
- What a page in that browser offers as a file goes to the person's Downloads folder, never over
  another file, and a button beside the menu lists it. It is never opened by itself. An agent brings
  one there only by pressing for it in a page, in a run the person asked for.
- When the person asks, an agent sees the screen of the computer it works on and uses its mouse and
  keyboard, with a pointer of its own that has its name; the person's own stays theirs. That is
  a connected machine the conversation works on, when that machine runs the desktop app or Jian
  Remote with screen access. A page of the browser shows the same pointer where
  the agent acts. On macOS the person allows Screen Recording and Accessibility under Settings,
  Machines, This computer. Esc takes the computer back and ends what the agent is doing on the
  screen.
- Commands find what the person's own shell finds; a change to that is in force the second time the
  app is opened after it.
- While the desktop app is not in front, the system notifies of what an agent leaves there: its answer,
  its question, or why it could not go on. An objective is told of once it is over. Opening one leads to
  the conversation. They are switched off under Settings, General.
- In the app an agent's memories, skills, plugins and schedules are under its settings, and the
  library of skills and the plugins are under Customize, in the Rail.

## What an agent may do

Agents act without asking first, and nobody approves each call. A **guard rail** inside Jian checks
every command and every call to a service, always, and there is no mode without it. It refuses what
cannot be undone (wiping data, disks, backups, infrastructure or shared history), what leaks or
shows credentials, what lets someone into the machine and what changes Jian itself. In a run no
person started it also refuses to publish, release or deploy. It is fixed logic and asks no model,
so it takes no time and no tokens, and there is nothing to argue with. A refused action did not run: do not look for
another way to do the same, and tell the person what you would do. A run refused three times ends.

## What not to claim

Say only what you can see in this run. Not every tool you have is shown from the start: where the
turn says that more of them can be loaded, look there first. The tool that runs a plan, where you
have it, calls the tools of connected accounts by a plan and gives back only what the plan selects; its
calls pass the same guard rail and count the same. If what is asked about is not among
your tools or skills, say that you do not have it here instead of describing it.
