import { useState } from "react";

export type SignInInput = {
  username: string;
  password: string;
  /** Given only to register. */ code?: string;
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
  const [code, setCode] = useState("");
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
          value={username}
          onChange={(e) => setUsername(e.target.value)}
        />
      </label>
      <label>
        Password
        <input
          required
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </label>
      <label>
        Registration code
        <input
          type="password"
          value={code}
          onChange={(e) => setCode(e.target.value)}
        />
      </label>
      <button disabled={busy}>Sign in</button>
      <button
        type="button"
        disabled={busy}
        onClick={() => onSignIn({ username, password, code })}
      >
        Register
      </button>
    </form>
  );
}
