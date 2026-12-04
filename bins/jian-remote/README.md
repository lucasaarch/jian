# jian-remote

Jian Remote is the standalone worker that connects a Linux machine to its Jian gateway. The gateway
sends it commands, file work, browser and screen tasks, and it runs them on that machine. On macOS
and Windows there is no standalone worker: the desktop app makes the computer a machine (Settings,
Machines, This computer).

## Install

```bash
curl -fsSL https://raw.githubusercontent.com/lucasaarch/jian/core-rust/bins/jian-remote/install.sh | sh
```

The script downloads `jian-remote-linux-x86_64` or `jian-remote-linux-aarch64` from the latest final
release, checks it against the `.sha256` beside it and puts it in `~/.local/bin` (`/usr/local/bin`
for root; `JIAN_REMOTE_INSTALL_DIR` picks another folder). It then prints the next step, which pairs
the machine and starts the service:

```bash
jian-remote install --gateway https://your-gateway --token-prompt
```

The gateway shows this command with the machine's token under Settings, Machines. `--token-stdin`
and `--token VALUE` give the token other ways, and `--system` installs a system service instead of
a user one. Everything after a `--` of the script goes to `jian-remote install`:
`curl ... | sh -s -- -- --gateway https://your-gateway --token-prompt`.

## Release candidates

A candidate (`0.1.0-rc.2`) is a pre-release. Nothing installs one unless asked:

| What | Final releases only (default) | Candidates too |
| --- | --- | --- |
| Install script | `sh` | `sh -s -- --pre` or `JIAN_REMOTE_PRE=1`; `--version 0.1.0-rc.2` for one |
| `jian-remote update` | `jian-remote update` (`--version X.Y.Z` for one) | `jian-remote update --pre` |
| A task from the gateway | version `latest` | version `pre` |

`--pre` installs the newest release of all, so it moves a candidate to the final version when that
comes out. Nothing moves a worker onto a candidate by itself: it follows `pre` only when told to. Before the first final release, the plain install says so and asks for `--pre`.

## Commands

`jian-remote --help` lists them: `install`, `configure`, `start`, `stop`, `restart`, `status`,
`logs`, `update`, `uninstall` and `completions`. Its files live in `~/.config/jian-remote`.
