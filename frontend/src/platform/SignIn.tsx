import { useEffect, useState } from "react";
import { registrationIsOpen } from "./api";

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
      onSubmit={(e) => {
        e.preventDefault();
        onSignIn({ username, password });
      }}
    >
      <h2>Sign in</h2>
      <label>
        Username
        <input
          required
          autoComplete="username"
          autoCapitalize="none"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
        />
      </label>
      <label>
        Password
        <input
          required
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </label>
      <button disabled={busy}>Sign in</button>
      <fieldset
        // Enter in a code would otherwise sign in.
        onKeyDown={(e) => {
          if (e.key !== "Enter" || !(e.target instanceof HTMLInputElement))
            return;
          e.preventDefault();
          if (!busy && canRegister) register();
        }}
      >
        <legend>New here</legend>
        <p>
          Someone in the household can make a join code under Account.
          {registrationOpen &&
            " Without one, the registration code starts a household of your own."}
        </p>
        <label>
          Join code
          <input
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            value={joinCode}
            onChange={(e) => setJoinCode(e.target.value)}
          />
        </label>
        {registrationOpen && (
          <label>
            Registration code
            <input
              type="password"
              autoComplete="off"
              value={registrationCode}
              onChange={(e) => setRegistrationCode(e.target.value)}
            />
          </label>
        )}
        <button
          type="button"
          disabled={busy || !canRegister}
          onClick={register}
        >
          {registrationOpen ? "Register" : "Join"}
        </button>
      </fieldset>
    </form>
  );
}
