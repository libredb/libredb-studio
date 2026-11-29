/**
 * The requests MQTT's read request form is read over: the MQTT reader tests' own requests, and the cross product of
 * every read, every topic and every extra key, admitted and refused, each written twice, with its keys in order and
 * compact, and with its keys reversed and spaced, so a request is read in more than one spelling. The topics hold the
 * edges of the reader's topic rule: a control character it admits, NUL and a lone surrogate it refuses, a `$` root, the
 * two wildcards and their full-width look-alikes. Built in code, never read from a file.
 */
export function mqttreadCorpus(): readonly string[] {
  const corpus = new Set<string>([
    '{"read": "window"}',
    ' { "read" : "window" } ',
    '{"read": "topic", "topic": "plant/line1/temp"}',
    '{"topic": "/a b//c", "read": "topic"}',
    '{"read": "topic", "topic": "a\\uff0fb\\uff0b\\uff03"}',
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
    '{"read": "window", "read": "topic"}',
    '{"read": "topic", "topic": "a", "t\\u006fpic": "b"}',
    '{"read": "window", "filter": "#"}',
    '{"read": "topic", "topic": "a", "qos": 1}',
    '{"read": "topic", "topic": "a", "noLocal": false}',
    '{"read": "topic", "topic": "a", "retainHandling": 2}',
    '{"read": "topic", "topic": "a", "topicAlias": 1}',
    '{"read": "window", "will": {"topic": "a", "payload": "x"}}',
    '{"read": "publish", "topic": "a"}',
    '{"read": "subscribe", "topic": "a/#"}',
    '{"read": "payload", "topic": "a"}',
    '{"read": "Window"}',
    '{"read": 1}',
    '{"topic": "a"}',
    '{"read": "window", "topic": "a"}',
    '{"read": "topic"}',
    '{"read": "topic", "topic": "a\\u0000b"}',
    '{"read": "topic", "topic": "a\\ud800b"}',
    '{"read": "topic", "topic": "plant/\\u002b/temp"}',
    '{"read": "topic", "topic": "a#b"}',
    '{"read": "topic", "topic": "$share/g/plant/a"}',
    '{"read": "topic", "topic": "$SHARE/x"}',
    '{"read": "topic", "topic": "$SYS/#"}',
    JSON.stringify({ read: "topic", topic: `${"a".repeat(3999)}+` }),
    JSON.stringify({ read: "topic", topic: "\u{1F600}#\u{1F600}" }),
    JSON.stringify({ read: "topic", topic: "a$b+" }),
    "x".repeat(4097),
  ]);
  const absent = Symbol("absent");
  const reads = ["window", "topic", "publish", "", 1, null, ["window"], absent];
  const topics = [
    absent,
    "plant/line1/temp",
    "a",
    "",
    "$SYS/x",
    "$a+",
    "a$",
    "a+",
    "a/#",
    "#",
    "+",
    "a\u0000b",
    "a\ud800",
    "\udc00a",
    "a\u0001b",
    "a\u001fb",
    "a\u007fb",
    "a\u0085b",
    "\u{1F600}/plant",
    "\u{1F600}+",
    "\uff0f\uff0b\uff03",
    7,
    null,
    true,
    ["a"],
    { a: 1 },
    "a".repeat(4000),
  ];
  // Each extra is a list of members written after the read and the topic, as a key's JSON text and a value's.
  const extras: readonly (readonly [string, string])[][] = [
    [],
    [['"qos"', "1"]],
    [['"filter"', '"#"']],
    [['"read"', '"window"']],
    [['"t\\u006fpic"', '"b"']],
  ];
  for (const read of reads)
    for (const topic of topics)
      for (const extra of extras) {
        const members: (readonly [string, string])[] = [];
        if (read !== absent) members.push(['"read"', JSON.stringify(read)]);
        if (topic !== absent) members.push(['"topic"', JSON.stringify(topic)]);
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
