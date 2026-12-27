import { useEffect, useState } from "react";
import { registrationIsOpen } from "./api";
import { Button } from "./parts/Button";
import { Input } from "./parts/Field";
import { Section } from "./parts/Section";

export type SignInInput = {
  username: string;
  password: string;
  /** Given only to register. A join code stands in for the registration code. */
  register?: { joinCode?: string; registrationCode?: string };
};

export function SignIn({
  busy,
  onSignIn,
}: {
  busy: boolean;
  onSignIn: (input: SignInInput) => void;
}) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [joinCode, setJoinCode] = useState("");
  const [registrationCode, setRegistrationCode] = useState("");
  const [registrationOpen, setRegistrationOpen] = useState(false);
  useEffect(() => {
    void registrationIsOpen().then(setRegistrationOpen);
  }, []);
  const canRegister = registrationOpen || joinCode.trim() !== "";
  const register = () =>
    onSignIn({
      username,
      password,
      register: joinCode.trim() ? { joinCode } : { registrationCode },
    });
  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        onSignIn({ username, password });
      }}
    >
      <Section title="Sign in">
        <Input
          label="Username"
          className="w-full"
          required
          autoComplete="username"
          autoCapitalize="none"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
        />
        <Input
          label="Password"
          className="w-full"
          required
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <Button type="submit" look="main" disabled={busy} focusableWhenDisabled>
          Sign in
        </Button>
      </Section>
      <div
        // Enter in a code would otherwise sign in.
        onKeyDown={(e) => {
          if (e.key !== "Enter" || !(e.target instanceof HTMLInputElement))
            return;
          e.preventDefault();
          if (!busy && canRegister) register();
        }}
      >
        <Section title="New here">
          <p>
            Type the username and password you want above. Someone in the
            household can make a join code under Settings.
            {registrationOpen &&
              " Without one, the registration code starts a household of your own."}
          </p>
          {/* The rules of `Credentials` in accounts.py. */}
          <p>
            A username has 3 to 50 characters: A to Z, a to z, 0 to 9, dot (.),
            hyphen (-) or underscore (_). A password has 8 to 128 characters.
          </p>
          <Input
            label="Join code"
            className="w-full"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            value={joinCode}
            onChange={(e) => setJoinCode(e.target.value)}
          />
          {registrationOpen && (
            <Input
              label="Registration code"
              className="w-full"
              type="password"
              autoComplete="off"
              value={registrationCode}
              onChange={(e) => setRegistrationCode(e.target.value)}
            />
          )}
          <Button
            disabled={busy || !canRegister}
            focusableWhenDisabled={busy}
            onClick={register}
          >
            {registrationOpen ? "Register" : "Join"}
          </Button>
        </Section>
      </div>
    </form>
  );
}
