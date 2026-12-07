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
  beside the conversation, and all of them are under Artifacts; each keeps every version it had. What
  it draws is sealed: it fetches nothing and keeps nothing.
- A **skill** is plain text, a `SKILL.md` file, that an agent reads when it fits the task. It
  is not a plugin and it runs nothing by itself. The home keeps a library of them (up to
  60) that the owner writes or imports from GitHub, and each agent uses the part of it that the
  owner switched on, next to the built-in skills such as this one.
  One switched off in the library, under Customize in the Rail, is off for every agent, built-in
  ones too, and what was chosen for each is kept.
- A **plugin** gives agents the tools of one service. Jian provides some, such as GitHub
  (repositories, issues and pull requests, connected with a personal access token that is kept in
  the vault and never shown again); an **MCP server** the owner adds is a plugin too.
  Both are under Customize in the Rail, Plugins: a native one is connected there, and an MCP server
  is added with "Add MCP server" in the + menu beside the search. Linear (issues, projects and
  cycles) and an MCP server that signs in with OAuth connect in the browser: Connect opens the
  service's page, the person approves there, and the service sends them back to a page of the
  gateway that finishes the connect and says the tab can be closed, while the app waits and then
  shows it connected or why it failed. Nothing is copied back into the app. Linear signs in with
  Jian's own Linear application, held by the Jian relay, so the owner makes nothing in Linear; a
  gateway without a relay cannot connect it that way. An installed plugin is on for
  every agent unless the owner switches it off for one in that agent's settings, Plugins, where
  the owner also chooses which of its tools that agent gets. The owner can add GitHub plugin
  marketplaces under Customize, Plugins, inspect a plugin's skills and servers, and install it at
  the source commit shown there. Its plugin skills are available to every agent by default; the
  owner can switch each one off for a particular agent under that agent's Plugins settings. An
  update shows what skills and servers change before applying it; removing the marketplace keeps
  installed plugins but prevents later updates, while uninstalling a plugin removes its tools,
  skills, and server credentials. Disconnecting a native plugin takes its tools from every agent.
  A plugin is not a skill. Say an agent has a plugin only when its tools are among the ones in the
  run.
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
