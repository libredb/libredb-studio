# Memory

How much memory the server may take on each channel, how to give it more, and what happens when it runs out.
Studio is one Node.js process that serves everyone, so when that process runs out of memory, it ends for everyone.

## The two limits

- **The heap** is where V8, the JavaScript engine in Node.js, keeps the server's objects. V8 ends the process when the heap is full.
- **The memory of the container or the machine** also holds what stands beside the heap: buffers, the database drivers and the engines that run inside the server. The kernel ends the process when there is none left.

| Channel | Memory | Heap |
|---|---|---|
| Docker image | 1 GiB with the commands and Compose files of this repository (`--memory 1g`, `mem_limit: 1g`), the machine's where the container has no limit | Node.js derives it from the memory |
| Helm chart, OpenShift operator | `resources.limits.memory`, 1 GiB by default | `maxOldSpaceSizeMiB`, 640 MiB by default: set the two together ([HELM_CHART.md](HELM_CHART.md#15-heap-limit)) |
| npx, .deb, .rpm, AUR, Snap, Homebrew, Windows, desktop app | The machine's | Node.js derives it from the memory |

Where Node.js derives the heap, it takes half of the container's limit, or of the machine's memory where there is no limit, up to a heap of 2 GiB.
From 15 GiB of memory on, the heap is 4 GiB.
That was measured on Node.js 24 and 26.

| Memory | Heap |
|---|---|
| 512 MiB | 256 MiB |
| 1 GiB | 512 MiB |
| 2 GiB | 1 GiB |
| 4 GiB | 2 GiB |
| 15 GiB | 4 GiB |

## How much it needs

| Memory | Enough for |
|---|---|
| 512 MiB | A team that reads ordinary rows: ten people reading 50,000 rows each at the same time took the server to 320 MiB, and 25 people reading pages of 10 MB each to 300 MiB |
| 1 GiB or more | Several people at a time who read values of many megabytes, such as large documents and images |

Give a server that many people use 1 GiB.
Ten people who each ask for one value of 30 MB at the same time leave half of it free; in 512 MiB they leave about 50 MiB, and 25 people who ask for the largest pages about 40 MiB.

The answers on their way to a browser share 96 MiB for their rows.
A page that finds no room there waits until another answer was sent, within the time its statement may take, and keeps its database connection meanwhile.
Large rows are also read in turn: while they are on their way they share 32 MiB, so a row of 30 MB comes alone, and several of a few megabytes come together.

All of this was measured on engines whose package reads a result as Studio asks for its rows, which the package's document says ([DATABASE_PROVIDERS.md](DATABASE_PROVIDERS.md) links it).
Any other package reads an answer whole, which for most of them is at most 32 MiB: ask such an engine for fewer rows, or give the server more memory.
Ten people who each ask one for a page of 30 MB at the same time end a server with 512 MiB; with 1 GiB and the chart's heap it answered all of them, at 750 MiB.
An engine that runs inside the server takes its memory from the same limit.

## Beside its database

On a machine that also runs the database, add the two limits up and leave 1 to 2 GiB for the system.
Give Studio's container its limit there above all: without one it takes its size from the whole machine, memory the database needs.

## What the server says at its start

The server's log starts with a block that names its URL, and under it the memory it has: `docker logs <container>`, `kubectl logs <pod>`, or the terminal it was started in.

```text
Memory  ->  1 GiB, heap up to 536 MiB
```

Without a limit the line says `no limit set` and what the machine has.
The heap there counts V8's young generation too, which is 24 MiB in the image, so it is that much above the table and `maxOldSpaceSizeMiB`.
`LIBREDB_NO_BANNER=1` turns the whole block off.

## Giving it more

With Docker, raise the container's limit, and the heap follows: `--memory 2g` in the command, or `mem_limit: 2g` in a Compose file.
With the Helm chart, raise `resources.limits.memory` and `maxOldSpaceSizeMiB` together, from the table in [HELM_CHART.md](HELM_CHART.md#15-heap-limit).

To set the heap yourself, on any channel, start the server with `NODE_OPTIONS=--max-old-space-size=<MiB>` in its environment.
In a container the variable replaces the image's own, so name its second flag too: `-e NODE_OPTIONS="--max-old-space-size=640 --max-semi-space-size=8"`.
Leave room beside the heap: the chart's measured pairs are 384 MiB in 512 MiB and 640 MiB in 1 GiB.

## When it runs out

| Exit code | What ended the server | How to see it |
|---|---|---|
| 137 | The kernel: the container or the machine had no memory left | `docker events --since 1h --until 0s --filter container=<container> --filter event=oom` lists it; a pod's last state says `OOMKilled` |
| 139 in a container, 134 elsewhere | V8: the heap was full | The end of the log says `JavaScript heap out of memory` |

Requests in flight end without an answer, and a transaction that was open is rolled back by its database.
What starts the server again on each channel is in [DISTRIBUTION.md](DISTRIBUTION.md#uncaught-errors-and-restarts); with Docker it is the restart policy, `--restart unless-stopped`.
