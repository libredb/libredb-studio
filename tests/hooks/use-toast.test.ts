import "../setup-dom";
import { mockToastSuccess, mockToastError, mockToastLoading } from "../helpers/mock-sonner";

import { describe, test, expect, beforeEach } from "bun:test";
import { renderHook, act } from "@testing-library/react";

import { useToast } from "@/hooks/use-toast";

// =============================================================================
// useToast Tests
// =============================================================================
describe("useToast", () => {
  beforeEach(() => {
    mockToastSuccess.mockClear();
    mockToastError.mockClear();
  });

  test("returns a toast function", () => {
    const { result } = renderHook(() => useToast());

    expect(result.current.toast).toBeDefined();
    expect(typeof result.current.toast).toBe("function");
  });

  test("calls sonnerToast.success for default variant", () => {
    const { result } = renderHook(() => useToast());

    act(() => {
      result.current.toast({
        title: "Success",
        description: "Operation completed",
      });
    });

    expect(mockToastSuccess).toHaveBeenCalledTimes(1);
    expect(mockToastSuccess).toHaveBeenCalledWith("Success", {
      description: "Operation completed",
    });
    expect(mockToastError).not.toHaveBeenCalled();
  });

  test("calls sonnerToast.error for destructive variant", () => {
    const { result } = renderHook(() => useToast());

    act(() => {
      result.current.toast({
        title: "Error occurred",
        description: "Something went wrong",
        variant: "destructive",
      });
    });

    expect(mockToastError).toHaveBeenCalledTimes(1);
    expect(mockToastError).toHaveBeenCalledWith("Error occurred", {
      description: "Something went wrong",
    });
    expect(mockToastSuccess).not.toHaveBeenCalled();
  });

  test("a loading toast stays, and a later toast with its id replaces it", () => {
    const { result } = renderHook(() => useToast());
    mockToastLoading.mockClear();

    let id: string | number = "";
    act(() => {
      id = result.current.toast({ title: "Cancelling...", variant: "loading" });
    });
    act(() => {
      result.current.toast({ title: "Done", description: "d", id });
    });

    expect(mockToastLoading).toHaveBeenCalledWith("Cancelling...", { description: undefined });
    expect(mockToastSuccess).toHaveBeenCalledWith("Done", { description: "d", id: "loading-toast" });
  });

  test("a toast with an action stays longer and hands it on, and one that replaces it has none of it", () => {
    const { result } = renderHook(() => useToast());
    const action = { label: "Add Acme", onClick: () => {} };
    const button = { label: "Add Acme", onClick: expect.any(Function) };
    act(() => {
      result.current.toast({ title: "Refused", description: "d", variant: "destructive", id: "pick", action });
      result.current.toast({ title: "Refused", description: "e", variant: "destructive", id: "pick" });
      result.current.toast({ title: "Refused", description: "f", variant: "destructive" });
    });

    const options = mockToastError.mock.calls.map((call) => (call as unknown[])[1]);
    expect(options).toEqual([
      {
        description: "d",
        id: "pick",
        action: button,
        duration: 10_000,
        classNames: { actionButton: expect.any(String) },
      },
      { description: "e", id: "pick" },
      { description: "f" },
    ]);
    // sonner lays the options of a toast over those of the one it replaces, so an absent button is stated.
    expect(Object.keys(options[1] as object)).toEqual(expect.arrayContaining(["action", "duration", "classNames"]));
  });

  test("the button gives the keyboard up before its action runs, so a dialog the action opens keeps it", () => {
    const { result } = renderHook(() => useToast());
    const button = document.body.appendChild(document.createElement("button"));
    const hadKeyboard: boolean[] = [];
    const onClick = () => void hadKeyboard.push(document.activeElement === button);
    act(() => void result.current.toast({ title: "Refused", action: { label: "Add Acme", onClick } }));

    const [[, options]] = mockToastSuccess.mock.calls as unknown as [
      [string, { action: { onClick: (event: { currentTarget: HTMLElement }) => void } }],
    ];
    button.focus();
    options.action.onClick({ currentTarget: button });
    expect(hadKeyboard).toEqual([false]);
    button.remove();
  });

  test("handles missing description", () => {
    const { result } = renderHook(() => useToast());

    act(() => {
      result.current.toast({
        title: "No description",
      });
    });

    expect(mockToastSuccess).toHaveBeenCalledTimes(1);
    expect(mockToastSuccess).toHaveBeenCalledWith("No description", {
      description: undefined,
    });
  });
});
