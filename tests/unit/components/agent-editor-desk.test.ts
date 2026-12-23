/** The one edit of "Replace" while its tab is not in the editor yet (#3892). The rest is in studio-agent-ask.test.tsx. */
import { describe, expect, mock, test } from "bun:test";
import { EditorDesk, type EditorTabs } from "@/components/agent/editor-desk";
import { clientFenceTags } from "@/lib/catalog/client-fence-tags";
import { defaultClientCatalog } from "../../helpers/engine-catalog";
import { wholeTab } from "../../helpers/attached-tab";

const ASKED = { id: "a", name: "Query 1", text: "SELECT 1" };
const OTHER = { id: "b", name: "Query 2", text: "SELECT 9" };
const language = {
  fenceTags: clientFenceTags(defaultClientCatalog()),
  commentMarks: ["--"],
} satisfies EditorTabs["language"];
const ANSWER = "```sql\nSELECT 2\n```";
const asked = [wholeTab(ASKED, ASKED.text)];

/** A desk whose question was about Query 1 while Query 2 is in front, and an editor that holds `value`. */
function desk(bringToFront?: (tab: typeof ASKED) => void) {
  const editor = { value: OTHER.text };
  const replaceRange = mock((_range: unknown, text: string) => {
    editor.value = text;
  });
  const onReplaced = mock((_outcome: string, _tab: string) => {});
  const made = new EditorDesk({
    selection: () => null,
    value: () => editor.value,
    replaceRange,
    // React puts the tab in front before this returns, and the editor of a tab that was not there comes later.
    bringToFront: () => {
      if (bringToFront !== undefined) return bringToFront(ASKED);
      editor.value = "";
      made.use(inFront(ASKED));
    },
    onReplaced,
  });
  const inFront = (front: EditorTabs["front"], tabs = [ASKED, OTHER]): EditorTabs => ({ tabs, front, language });
  made.use(inFront(OTHER));
  const press = () => made.replace(made.replacement(asked, ANSWER)!, asked, ANSWER);
  return { made, editor, replaceRange, onReplaced, inFront, press };
}

describe("an edit that waits for its tab", () => {
  test("it is written once, when the editor holds the tab's text", () => {
    const { made, editor, replaceRange, onReplaced, press } = desk();
    press();
    made.changed();
    expect(replaceRange).not.toHaveBeenCalled();
    editor.value = ASKED.text;
    made.changed();
    made.changed();
    expect(replaceRange.mock.calls.map(([, text]) => text)).toEqual(["SELECT 2"]);
    expect(onReplaced.mock.calls).toEqual([["replaced", "Query 1"]]);
  });

  test("a person who goes to another tab first gets no edit there, and none when they come back", () => {
    const { made, editor, replaceRange, onReplaced, inFront, press } = desk();
    press();
    editor.value = OTHER.text;
    made.use(inFront(OTHER));
    editor.value = ASKED.text;
    made.use(inFront(ASKED));
    expect(replaceRange).not.toHaveBeenCalled();
    expect(onReplaced).not.toHaveBeenCalled();
  });

  test("the caret that the editor moves as it takes the tab's text does not end the wait", () => {
    // The editor hears of the tab before the desk does, because its effects run first.
    const { made, editor, replaceRange, inFront } = desk((tab) => {
      editor.value = ASKED.text;
      made.changed();
      made.use(inFront(tab));
    });
    made.replace(made.replacement(asked, ANSWER)!, asked, ANSWER);
    expect(replaceRange).toHaveBeenCalledTimes(1);
    expect(editor.value).toBe("SELECT 2");
  });

  test("a tab that may not come to the front now is not written when it comes there later", () => {
    const { made, editor, replaceRange, inFront, press } = desk(() => {});
    press();
    editor.value = ASKED.text;
    made.use(inFront(ASKED));
    expect(replaceRange).not.toHaveBeenCalled();
  });

  test("a tab that is closed at the press is told, and nothing is written", () => {
    const { made, replaceRange, onReplaced, inFront } = desk();
    const drawn = made.replacement(asked, ANSWER)!;
    made.use(inFront(OTHER, [OTHER]));
    made.replace(drawn, asked, ANSWER);
    expect(replaceRange).not.toHaveBeenCalled();
    expect(onReplaced.mock.calls).toEqual([["changed", "Query 1"]]);
  });
});
