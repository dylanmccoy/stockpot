import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test } from "vitest";
import { Account, ChangePassword, JoinCodes } from "./AccountPanel";
import { inTurn, lost, refuse, renderPanel, sent, serve } from "./fakeServer";

/** The parts of Settings that this file is about. */
const AccountPanel = () => (
  <>
    <Account onSignOut={() => {}} />
    <JoinCodes />
    <ChangePassword />
  </>
);

const account = { "GET /account": { username: "alice" } };
const expires = "2027-03-02T12:00:00+00:00";
const listed = {
  id: "one",
  created_by: "carol",
  created_at: "2027-03-01T12:00:00+00:00",
  expires_at: expires,
};
const made = (body: Record<string, unknown>) => ({
  id: "new",
  code: body.code,
  expires_at: expires,
});
const press = (name: string | RegExp) =>
  userEvent.click(screen.getByRole("button", { name }));
const codes = () => screen.getByRole("region", { name: "Join codes" });

test("a new code is kept in no browser storage", async () => {
  const calls = serve({
    ...account,
    "GET /join-codes": inTurn(
      { join_codes: [] },
      { join_codes: [listed, { ...listed, id: "new", created_by: "alice" }] },
    ),
    "POST /join-codes": inTurn(lost, refuse(503, "Busy"), made),
  });
  renderPanel(<AccountPanel />);
  expect(await screen.findByText("Signed in as alice.")).toBeVisible();
  await screen.findByText("No join code is open.");
  await press("Make a join code");
  await screen.findByText("The server gave no answer.");
  await press("Make a join code");
  await screen.findByText("Busy");
  await press("Make a join code");
  await screen.findByText(/^New join code/);
  // Every try asked for the same code with the same key.
  const tries = sent(calls, "POST /join-codes").map((call) => call.body);
  expect(tries).toHaveLength(3);
  expect(new Set(tries.map((body) => JSON.stringify(body))).size).toBe(1);
  const code = tries[0].code as string;
  expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{16}$/);
  const shown = code.match(/.{4}/g)!.join("-");
  expect(codes()).toHaveTextContent(shown);
  expect(codes()).toHaveTextContent(/Expires Mar 2, 2027/);
  expect(await screen.findByText(/^Made by carol/)).toBeVisible();
  const stored = JSON.stringify([{ ...localStorage }, { ...sessionStorage }]);
  expect(stored).not.toContain(code);
  expect(stored).not.toContain(shown);
});

test("cancelling says how a code ended and moves the focus on", async () => {
  serve({
    ...account,
    "GET /join-codes": inTurn(
      { join_codes: [listed, { ...listed, id: "two", created_by: "bob" }] },
      { join_codes: [listed] },
      { join_codes: [] },
    ),
    "POST /join-codes/two/cancel": { id: "two", state: "cancelled" },
    "POST /join-codes/one/cancel": refuse(409, {
      code: "already_closed",
      message: "This join code was already used.",
      state: "used",
    }),
  });
  renderPanel(<AccountPanel />);
  await screen.findByText(/^Made by bob/);
  await press(/^Cancel code made by bob/);
  await screen.findByText("Join code cancelled.");
  expect(screen.getByRole("heading", { name: "Join codes" })).toHaveFocus();
  await press(/^Cancel code made by carol/);
  await screen.findByText("This join code was already used.");
  await screen.findByText("No join code is open.");
});

test("a refusal keeps the input and a late reply shows nothing", async () => {
  let answer: (value: unknown) => void = () => {};
  const late = () => new Promise((resolve) => (answer = resolve));
  serve({
    ...account,
    "GET /join-codes": { join_codes: [] },
    "POST /account/password": inTurn(
      refuse(403, { code: "wrong_password", message: "Wrong password" }),
      late,
    ),
    "POST /join-codes": late,
  });
  const { signOut } = renderPanel(<AccountPanel />);
  await userEvent.type(
    screen.getByLabelText("Current password"),
    "password124",
  );
  await userEvent.type(screen.getByLabelText(/^New password/), "password456");
  await press("Change password");
  expect(await screen.findByRole("alert")).toHaveTextContent("Wrong password");
  expect(screen.getByLabelText("Current password")).toHaveValue("password124");
  expect(screen.getByLabelText(/^New password/)).toHaveValue("password456");
  expect(signOut).not.toHaveBeenCalled();

  await press("Change password");
  sessionStorage.setItem("platform-token", "bob");
  await act(async () => answer({ ok: true }));
  expect(screen.queryByText(/^Password changed/)).toBeNull();

  sessionStorage.setItem("platform-token", "alice");
  await press("Make a join code");
  sessionStorage.setItem("platform-token", "bob");
  await act(async () =>
    answer({ id: "new", code: "7K3MQ9ZT4WXA0BCD", expires_at: expires }),
  );
  await waitFor(() => expect(codes()).not.toHaveTextContent("New join code"));
});

test("a changed password clears the form", async () => {
  const calls = serve({
    ...account,
    "GET /join-codes": { join_codes: [] },
    "POST /account/password": { ok: true },
  });
  renderPanel(<AccountPanel />);
  await userEvent.type(
    screen.getByLabelText("Current password"),
    "password123",
  );
  await userEvent.type(
    screen.getByLabelText(/^New password/),
    "password456{Enter}",
  );
  await screen.findByText(/^Password changed/);
  expect(screen.getByLabelText("Current password")).toHaveValue("");
  expect(sent(calls, "POST /account/password")[0].body).toMatchObject({
    current_password: "password123",
    new_password: "password456",
  });
});

test("a list that cannot be read again never hides what was saved", async () => {
  serve({
    ...account,
    "GET /join-codes": inTurn({ join_codes: [] }, lost, {
      join_codes: [listed, { ...listed, id: "new", created_by: "alice" }],
    }),
    "POST /join-codes": made,
  });
  renderPanel(<AccountPanel />);
  await screen.findByText("No join code is open.");
  await press("Make a join code");
  await screen.findByText(/^The open codes could not be loaded/);
  expect(screen.getByText(/^New join code/)).toBeVisible();
  expect(screen.queryByText("No join code is open.")).toBeNull();
  await press("Load join codes again");
  await screen.findByText(/^Made by carol/);
  expect(screen.getByText(/^New join code/)).toBeVisible();
});

test("a code that was used or cancelled meanwhile is no longer offered", async () => {
  serve({
    ...account,
    "GET /join-codes": inTurn(
      { join_codes: [listed] },
      { join_codes: [listed, { ...listed, id: "new", created_by: "alice" }] },
      { join_codes: [] },
    ),
    "POST /join-codes": made,
    "POST /join-codes/one/cancel": { id: "one", state: "cancelled" },
  });
  renderPanel(<AccountPanel />);
  await screen.findByText(/^Made by carol/);
  await press("Make a join code");
  await screen.findByText(/^Made by alice/);
  expect(screen.getByText(/^New join code/)).toBeVisible();
  // Someone registers with it before this.
  await press(/^Cancel code made by carol/);
  await screen.findByText("The code you made here is no longer open.");
  expect(screen.queryByText(/^New join code/)).toBeNull();
});
