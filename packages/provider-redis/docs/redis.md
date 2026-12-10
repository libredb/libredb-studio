# Redis provider package

`@libredb/provider-redis` is the Redis provider of LibreDB Studio as a provider package.
This page covers what its manifest cannot say on its own: how a Sentinel connection behaves.
The fields, their classes and their rules are the manifest's (`libredb-provider.json`).

## Sentinel connections

A connection's Deployment is Standalone or Sentinel; a connection that names none is Standalone.
Standalone dials one server at Host and Port.
Sentinel asks the listed sentinels for the master of a group on every connect, so Host and Port are not used.

### What to enter

- Master name: the group the sentinels monitor, as in their `sentinel monitor` line.
- Sentinel nodes: every sentinel as `host:port`, separated by single commas without spaces, for example `sentinel-0:26379,sentinel-1:26379` or `[::1]:26379`, at most 16.
- Sentinel user and Sentinel password: the sentinels' own login, where they require one.
- User and Password: the master's login, as for a standalone server.

The master's password is never sent to a sentinel, and an empty Sentinel password sends the sentinels no password at all.
Studio dials only the sentinels the connection lists, never another sentinel one of them reports.

### Reachability

The sentinels report the master's address, and Studio dials that address.
It must be reachable from Studio's server: a pod IP reported inside a Kubernetes cluster is not reachable from a Studio outside it.
Studio does not rewrite a reported address.

### TLS

The one SSL / TLS panel covers both hops, the sentinels and the master.
With `verify-full`, the master's certificate is checked against the address the sentinels report, so a master reported by IP needs that IP in its certificate.

### Failover

A planned failover (`SENTINEL FAILOVER`) is followed within a couple of seconds: the next call reaches the new master.
After the master is lost, the first call fails, and once Sentinel has promoted a replica the next call reaches it.
While no reachable master is named, a call fails naming the master group, with the driver's words as its last error.
A Master name that no listed sentinel monitors fails the open with a message that says so.

### A sentinel that is down

The listed sentinels are asked one after another until one names the master.
A sentinel that refuses the connection is passed over at once.
A sentinel that does not answer, because its host drops packets or it takes the connection and never replies, is given an equal share of the open's wait before the next one is asked.
The shares are one for each sentinel's connection, one for each sentinel's answer and one for the master's connection, so a pass over the whole list ends within the open's wait.

### Agent reads

An agent read does not check that the server it reached is still the master, so during a failover it may be answered by the demoted node.

### What is refused

Each of these is refused before anything is sent, naming the field to fix:

- A Standalone connection that sets a Sentinel field, and a Sentinel connection that sets Host or Port.
- A node list in any other spelling than the one above, or with a port outside 1 to 65535.
- A Sentinel connection through an SSH tunnel: a tunnel forwards one address, and the master's is reported by the sentinels.
- A Deployment other than Standalone or Sentinel.
