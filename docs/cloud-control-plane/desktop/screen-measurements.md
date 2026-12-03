# Remote screenshot measurements

The proof for Task D9 of `plan.md` and the spec's § "Screen control performance": the remote
screenshot must not be the bottleneck of a Computer Use step. Every number below comes from the
same 50-step task, on a signed macOS build of Jian.app, against the Cloud gateway. None of it can be
taken on CI or on a Linux machine.

**Status: not measured yet.** The logs below and changes 1, 2, 3, 4 and 6 are in the code, each in
a commit of its own; the baseline and the number of each change still have to be taken on a Mac,
the baseline on the commit before the first change. Changes 5 and 7 wait for those numbers (see
"Next steps").

## The task

One run of an agent on a connected Mac that opens TextEdit, writes a short paragraph, makes a word
bold through the Format menu, saves the file to the Desktop under a new name and closes the window.
The run counts its steps until it has done 50 actions that change the screen (clicks, typing, keys,
scrolls, drags); the run is repeated until there are 50. A step is one such action and the look at
the screen that follows it.

Run it on the same Mac, same display and resolution (write them here with the baseline), same
network, with nothing else using the screen. The baseline is taken on the commit before the first
change; each change is measured on its own commit, then all together.

## Where the numbers come from

Debug logging is on for the measurement: the worker writes every level to `worker.log`, and the
gateway runs with `RUST_LOG=info,jian_server=debug,jian_runtime=debug`.

| Figure | Log | Field |
|---|---|---|
| `prepare` time per action | worker, `Computer action timed` | `prepareMs` |
| helper time of the action | worker, `Computer action timed` | `helperMs` |
| screenshot requests' time | worker, `Computer action timed` | `shotMs` |
| capture time | worker, `Computer action timed` (from the helper) | `captureMs` |
| scale and encode time | worker, `Computer action timed` (from the helper) | `encodeMs` |
| settle wait | worker, `Computer action timed` (from the helper) | `settleMs` |
| JPEG bytes | worker, `Computer action timed` (from the helper) | `jpegBytes` |
| wire bytes of the result | worker, `Result ready` | `frameBytes` |
| worker's task time | worker, `Task finished` | `durationMs` |
| gateway's task time | gateway, `a computer task answered` | `task_ms` |
| worker↔gateway round trip | `task_ms` − `durationMs`, joined by task id | |
| picture bytes the gateway got | gateway, `a computer task answered` | `picture_bytes` |
| model call time | gateway, `the model answered` | `model_ms` |
| model turns per step | gateway, `the model answered` lines between two actions of the run | |
| action sent → picture in the model's hands | gateway: from `a computer task answered` of the action, back by its `task_ms`, to the end of the task that brought the picture | |

Medians and 90th percentiles are over the 50 steps. A screenshot that "differs from one taken
500 ms later" is checked by a second, manual screenshot 500 ms after each of 50 settled ones,
compared by hash.

## Results

| Measure | Baseline | 1 probe less | 2 one request | 3 settle | 4 picture with action | 6 unchanged | Final | Target |
|---|---|---|---|---|---|---|---|---|
| `prepareMs` median / p90 | not measured yet | not measured yet | | | | | not measured yet | median < 5 ms (unlocked) |
| helper requests per screenshot | 2 | 2 | 1 (by construction) | | | | | 1 |
| `shotMs` median / p90 | not measured yet | | not measured yet | not measured yet | | | not measured yet | one round trip less |
| screenshots that differ 500 ms later | not measured yet | | | not measured yet | | | not measured yet | < 2% |
| `settleMs` median / p90 | 0 | | | not measured yet | | | not measured yet | median < 150 ms |
| tool calls per step | 2 | | | | 1 (by construction) | | not measured yet | 1 |
| model turns per step | not measured yet | | | | not measured yet | | not measured yet | 1 |
| wall time per step, median / p90 | not measured yet | | | | not measured yet | | not measured yet | |
| action sent → picture with the model, median / p90 | not measured yet | | | | | | not measured yet | at least halved |
| `jpegBytes` median | not measured yet | | | | | | not measured yet | |
| wire bytes on a step where nothing changed | not measured yet | | | | | 0 picture bytes (by construction) | not measured yet | 0 |
| task success (of 50 steps) | not measured yet | | | | | | not measured yet | as the baseline |

"By construction" is what the code guarantees and its tests show; the measurement still has to
confirm it on the real task.

## Next steps

- **Change 5, a smaller screenshot.** Not changed yet. `TRIES` (`(1600, 42)`, `(1440, 38)`,
  `(1280, 34)`) and `DEFAULT_MAX_BYTES` (280 000) in `crates/jian-computer-use/src/screenshot.rs`
  go down only as far as the 50-step task still succeeds as in the baseline. Each try (width,
  quality, median `jpegBytes`, task success) is written here before the tries change. Target:
  median JPEG bytes at least 30% under the baseline.
- **Change 7, the JPEG as a binary frame.** Not built. After the numbers of changes 1 to 6, it is
  built only if the upload (wire bytes over the measured bandwidth, and the base64 work) is still
  at least 15% of the time from capture to the gateway; either way the decision and its numbers
  are written here.
- The release note gets the final numbers.

## What the measurement has to watch

- **Change 6 trusts the model to still have the last picture.** A seat's picture is sent once and
  then answered `unchanged` while it stays the same. The worker forgets it when the seat ends (the
  run's `end_session`, 30 minutes idle) and after an action it gave up on; a run that loses its
  last picture in between (its conversation summarised, a seat left on the machine by a run whose
  `end_session` never arrived) is told the screen did not change with no picture to look at.
- **A worker newer than its gateway.** A gateway from before change 6 does not read `unchanged`
  and would show the model an empty picture. Update the gateway before the workers.
- **Change 3 waits on every screenshot**, an explicit one too: up to 600 ms on a screen that keeps
  moving (a video, a spinner), which `settleMs` shows.
