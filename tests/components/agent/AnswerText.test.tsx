import "../../setup-dom";

import React from "react";
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { AnswerText } from "@/components/agent/AnswerText";

afterEach(cleanup);

const FENCE = "```";
const texts = (container: Element, selector: string) =>
  [...container.querySelectorAll(selector)].map((element) => element.textContent);

describe("the model's text", () => {
  test("HTML the model wrote is text", () => {
    const { container } = render(
      <AnswerText text={'<img src=x onerror="alert(1)"> and <b>bold</b>'} carded={[]} writing={false} />,
    );
    expect(container.querySelector("img, b")).toBeNull();
    expect(container.textContent).toContain('<img src=x onerror="alert(1)"> and <b>bold</b>');
  });

  test("a fence is a block with Copy", () => {
    const { container, getByTestId, queryByTestId } = render(
      <AnswerText text={`Try:\n${FENCE}sql\nselect 1\n${FENCE}`} carded={[]} writing={false} />,
    );
    expect(texts(container, "pre")).toEqual(["select 1"]);
    expect(getByTestId("prose-code-copy").textContent).toBe("Copy");
    expect(queryByTestId("prose-code-apply")).toBeNull();
  });

  test("a query that has its own card is not printed a second time", () => {
    const text = `Try:\n${FENCE}sql\nselect 1;\n${FENCE}\nor\n${FENCE}sql\nselect 2\n${FENCE}`;
    const { container } = render(<AnswerText text={text} carded={["select 1"]} writing={false} />);
    expect(texts(container, "pre")).toEqual(["select 2"]);
  });

  test("the whole text can be copied, and not while it is written", () => {
    const { getByRole, queryByRole, rerender } = render(<AnswerText text="Acme." carded={[]} writing={false} />);
    expect(getByRole("button", { name: "Copy answer" })).toBeTruthy();
    rerender(<AnswerText text="Acme." carded={[]} writing />);
    expect(queryByRole("button", { name: "Copy answer" })).toBeNull();
  });

  test("no text is smaller than twelve pixels", () => {
    const { container } = render(<AnswerText text={`Try:\n${FENCE}\nx\n${FENCE}`} carded={[]} writing={false} />);
    expect(container.innerHTML).not.toMatch(/text-\[0\.\d+rem\]/);
  });
});
