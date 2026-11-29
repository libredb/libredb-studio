/**
 * The requests Sparkplug B's read request form is read over: the reader tests' own requests, the requests the recorded
 * captures and the record's tests send, and the cross product of the four reads with every state of each id key, each
 * written compact, so every pair of keys can carry two defects at once and the order the form checks them in is read
 * on every pair. The id states hold the edges of the reader's id rule: an empty id, a wildcard, a separator, a group
 * named STATE and its lower-case spelling, the 256-character bound in ASCII, CJK and astral characters on both sides,
 * NUL and a lone surrogate, and values that are not text. A subset is read with extra keys too, in the compact and in a
 * reversed and spaced spelling. Built in code, never read from a file.
 */
export function sparkplugreadCorpus(): readonly string[] {
  const corpus = new Set<string>([
    '{"read": "window"}',
    ' { "read" : "window" } ',
    '{"read": "group", "group": "G1"}',
    '{"read": "edgeNode", "edgeNode": "E1", "group": "G1"}',
    '{"read": "device", "group": "G1", "edgeNode": "E1", "device": "Pump 3"}',
    '{"read": "window", "read": "group"}',
    '{"read": "group", "group": "G1", "gr\\u006fup": "G2"}',
    '{"read": "window", "topic": "spBv1.0/#"}',
    '{"read": "window", "filter": "$sparkplug/certificates/#"}',
    '{"read": "window", "rebirth": true}',
    '{"read": "window", "hostId": "H1"}',
    '{"read": "window", "will": {}}',
    '{"read": "window", "seconds": 60}',
    '{"read": "window", "command": "Node Control/Rebirth"}',
    '{"read": "publish"}',
    '{"read": "NCMD", "group": "G1", "edgeNode": "E1"}',
    '{"read": "DCMD"}',
    '{"read": "rebirth"}',
    '{"read": "state"}',
    '{"read": "toString"}',
    '{"read": "__proto__"}',
    '{"read": 1}',
    '{"group": "G1"}',
    '{"read": "group", "group": ["G1"]}',
    '{"read": "group", "group": "G\\u0000"}',
    '{"read": "group", "group": "G\\ud800"}',
    '{"read": "group", "group": "Plant-North"}',
    '{"read": "group", "group": "Plant-#"}',
    '{"read": "group", "group": "SekoyaPlant"}',
    '{"read": "edgeNode", "group": "SekoyaPlant", "edgeNode": "Line1"}',
    '{"read": "device", "group": "SekoyaPlant", "edgeNode": "Line1", "device": "Press01"}',
    "",
    "   ",
    "  \n",
    "window",
    '["window"]',
    "null",
    "[]",
    "1",
    "not json",
    '{"read": "window"} {"read": "window"}',
    `{"read":"window"${" ".repeat(4096 - '{"read":"window"}'.length)}}`,
    "x".repeat(4097),
  ]);
  const absent = Symbol("absent");
  const ids: readonly unknown[] = [
    absent,
    "G",
    "",
    "a+",
    "a/b",
    "STATE",
    "state",
    "a".repeat(256),
    "a".repeat(257),
    "a".repeat(1_000),
    "工".repeat(256),
    "工".repeat(400),
    "\u{1F600}".repeat(256),
    "\u{1F600}".repeat(257),
    "a\u0000b",
    "a\ud800",
    7,
    null,
  ];
  const member = (key: string, value: unknown): readonly [string, string] => [`"${key}"`, JSON.stringify(value)];
  for (const read of ["window", "group", "edgeNode", "device"])
    for (const group of ids)
      for (const edgeNode of ids)
        for (const device of ids) {
          const members: (readonly [string, string])[] = [member("read", read)];
          if (group !== absent) members.push(member("group", group));
          if (edgeNode !== absent) members.push(member("edgeNode", edgeNode));
          if (device !== absent) members.push(member("device", device));
          corpus.add(`{${members.map(([key, value]) => `${key}:${value}`).join(",")}}`);
        }
  // Reads outside the table, with a group, and the extras over a subset, compact and reversed and spaced.
  const reads: readonly unknown[] = [
    "window",
    "group",
    "edgeNode",
    "device",
    "publish",
    "",
    1,
    null,
    ["window"],
    absent,
  ];
  const extras: readonly (readonly (readonly [string, string])[])[] = [
    [],
    [['"topic"', '"x"']],
    [['"filter"', '"#"']],
    [['"read"', '"window"']],
    [['"gr\\u006fup"', '"G"']],
  ];
  for (const read of reads)
    for (const group of [absent, "G", "a+", "STATE"])
      for (const extra of extras) {
        const members: (readonly [string, string])[] = [];
        if (read !== absent) members.push(member("read", read));
        if (group !== absent) members.push(member("group", group));
        members.push(...extra);
        corpus.add(`{${members.map(([key, value]) => `${key}:${value}`).join(",")}}`);
        corpus.add(
          `{ ${[...members]
            .reverse()
            .map(([key, value]) => `${key} : ${value}`)
            .join(" , ")} }`,
        );
      }
  return [...corpus];
}
