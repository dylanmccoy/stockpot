import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { SignIn } from "./SignIn";

afterEach(() => vi.unstubAllGlobals());

const health = (answer: () => Promise<unknown>) =>
  vi.stubGlobal("fetch", vi.fn(answer));

const says = (registration_open: boolean) => () =>
  Promise.resolve(
    Response.json({ status: "ok", build: "abc", registration_open }),
  );

const controls = () =>
  [
    ...screen.getAllByRole("textbox"),
    ...screen.getAllByLabelText(/Password|Registration code/),
    ...screen.getAllByRole("button"),
  ].map((control) => {
    expect(control).toHaveAccessibleName();
    return (
      control.getAttribute("aria-label") ||
      (control as HTMLInputElement).labels?.[0]?.textContent ||
      control.textContent
    );
  });

test("open registration offers the registration code", async () => {
  health(says(true));
  const signIn = vi.fn();
  const user = userEvent.setup();
  render(<SignIn busy={false} onSignIn={signIn} />);
  await user.type(await screen.findByLabelText("Registration code"), "secret");
  expect(controls()).toEqual([
    "Username",
    "Join code",
    "Password",
    "Registration code",
    "Sign in",
    "Register",
  ]);
  await user.click(screen.getByRole("button", { name: "Register" }));
  expect(signIn).toHaveBeenCalledWith({
    username: "",
    password: "",
    register: { registrationCode: "secret" },
  });
});

test.each([
  ["closed", says(false)],
  ["not answering", () => new Promise(() => {})],
  ["unreachable", () => Promise.reject(new TypeError("offline"))],
  [
    "failing",
    () => Promise.resolve(Response.json({ detail: "x" }, { status: 503 })),
  ],
])(
  "registration %s offers a join code and no sign-up",
  async (_name, answer) => {
    health(answer);
    const signIn = vi.fn();
    const user = userEvent.setup();
    render(<SignIn busy={false} onSignIn={signIn} />);
    await user.type(screen.getByLabelText("Username"), "bob");
    await user.type(screen.getByLabelText("Password"), "password123");
    expect(screen.getByRole("button", { name: "Join" })).toBeDisabled();
    await user.type(screen.getByLabelText("Join code"), "7k3m");
    expect(controls()).toEqual([
      "Username",
      "Join code",
      "Password",
      "Sign in",
      "Join",
    ]);
    expect(document.body).not.toHaveTextContent(/regist/i);
    await user.click(screen.getByRole("button", { name: "Join" }));
    expect(signIn).toHaveBeenCalledWith({
      username: "bob",
      password: "password123",
      register: { joinCode: "7k3m" },
    });
  },
);

test.each([true, false])(
  "the rules show before a press, with registration open: %s",
  async (open) => {
    health(says(open));
    render(<SignIn busy={false} onSignIn={vi.fn()} />);
    if (open) await screen.findByLabelText("Registration code");
    // As `Credentials` in accounts.py. test_platform_b17.py holds the server to it.
    expect(screen.getByRole("region", { name: "New here" })).toHaveTextContent(
      "A username has 3 to 50 characters: A to Z, a to z, 0 to 9, dot (.), hyphen (-) or underscore (_). A password has 8 to 128 characters.",
    );
  },
);
