import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { Button } from "./Button";
import { Card } from "./Card";
import { Checkbox } from "./Checkbox";
import { Chip } from "./Chip";
import { AmountInput, Input, Select } from "./Field";
import { Failed, Loading } from "./States";
import { say, Toaster } from "./Toast";

afterEach(() => vi.useRealTimers());

const later = (ms: number) =>
  act(() => vi.advanceTimersByTimeAsync(ms).then(() => {}));

it("a toast with Undo stays for 10 seconds, and longer under the pointer or focus", async () => {
  vi.useFakeTimers();
  render(<Toaster />);
  act(() => say("Soup removed", () => {}));
  await later(9_900);
  const words = screen.getByText("Soup removed");
  const messages = screen.getByRole("region", { name: "Notifications" });
  fireEvent.mouseEnter(messages);
  await later(60_000);
  expect(words).toBeInTheDocument();
  act(() => screen.getByRole("button", { name: "Undo" }).focus());
  fireEvent.mouseLeave(messages);
  await later(60_000);
  expect(words).toBeInTheDocument();
  act(() => (document.activeElement as HTMLElement).blur());
  await later(11_000);
  expect(screen.queryByText("Soup removed")).toBeNull();
});

it("Undo runs once and closes its own toast", async () => {
  const undo = vi.fn();
  render(<Toaster />);
  act(() => {
    say("Soup removed", undo);
    say("Saved");
  });
  await userEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(undo).toHaveBeenCalledTimes(1);
  expect(screen.queryByText("Soup removed")).toBeNull();
  expect(screen.getByText("Saved")).toBeInTheDocument();
});

it("every toast stays, however many come", () => {
  render(<Toaster />);
  act(() => {
    for (let n = 1; n <= 5; n++) say(`Removed ${n}`, () => {});
  });
  const undos = screen.getAllByRole("button", { name: "Undo" });
  expect(undos.length).toBeGreaterThanOrEqual(5);
  for (const undo of undos)
    expect(undo.closest("[data-limited], [inert]")).toBeNull();
});

it("a toast and an error are announced", async () => {
  render(
    <>
      <Toaster />
      <Failed title="Your recipes did not load" />
      <Loading words="Loading your recipes…" />
    </>,
  );
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Your recipes did not load",
  );
  expect(screen.getByRole("status")).toHaveTextContent("Loading your recipes…");
  act(() => say("Heard by everyone"));
  const words = await screen.findAllByText("Heard by everyone");
  expect(words.some((word) => word.closest('[aria-live="polite"]'))).toBe(true);
  expect(document.body).toHaveFocus();
});

it("states are told without color", () => {
  render(
    <>
      <Chip chosen>All</Chip>
      <Chip chosen={false}>Quick</Chip>
      <Checkbox defaultChecked>Butter</Checkbox>
      <Button disabled>Print</Button>
      <Button busy="Saving…">Save</Button>
      <Input label="Link" error="Start with https://" />
    </>,
  );
  const button = (name: string) => screen.getByRole("button", { name });
  expect(button("All")).toHaveAttribute("aria-pressed", "true");
  expect(button("All").querySelector("svg")).not.toBeNull();
  expect(button("Quick").querySelector("svg")).toBeNull();
  expect(screen.getByRole("checkbox", { name: "Butter" })).toBeChecked();
  expect(button("Print")).toHaveClass("border-dashed");
  expect(button("Saving…")).toHaveClass("border-dashed");
  const link = screen.getByRole("textbox", { name: "Link" });
  expect(link).toBeInvalid();
  expect(link).toHaveAccessibleDescription("Start with https://");
});

it("a busy button keeps the focus and takes no press", async () => {
  const press = vi.fn();
  const { rerender } = render(<Button onClick={press}>Save</Button>);
  await userEvent.click(screen.getByRole("button", { name: "Save" }));
  rerender(
    <Button onClick={press} busy="Saving…">
      Save
    </Button>,
  );
  const busy = screen.getByRole("button", { name: "Saving…" });
  expect(busy).toHaveFocus();
  await userEvent.click(busy);
  expect(press).toHaveBeenCalledTimes(1);
});

it("a part hands on its ref and its place", () => {
  const input = { current: null as HTMLInputElement | null };
  const select = { current: null as HTMLSelectElement | null };
  const button = { current: null as HTMLButtonElement | null };
  render(
    <Card data-testid="card" className="mt-4">
      <Input label="Name" ref={input} />
      <Select label="Unit" ref={select} />
      <Button ref={button} className="ml-4">
        Go
      </Button>
    </Card>,
  );
  const card = within(screen.getByTestId("card"));
  expect(card.getByRole("textbox", { name: "Name" })).toBe(input.current);
  expect(card.getByRole("combobox", { name: "Unit" })).toBe(select.current);
  expect(card.getByRole("button", { name: "Go" })).toBe(button.current);
  expect(screen.getByTestId("card")).toHaveClass("mt-4");
  expect(button.current).toHaveClass("ml-4");
});

it("the amount input keeps the exact amount until someone edits it", async () => {
  const edit = vi.fn();
  render(<AmountInput label="Milk" value="2.5000000" unit="g" onEdit={edit} />);
  const box = screen.getByRole("textbox", { name: "Milk" });
  await userEvent.click(box);
  await userEvent.tab();
  expect(edit).not.toHaveBeenCalled();
  await userEvent.type(box, "1");
  expect(edit).toHaveBeenCalledTimes(1);
});
