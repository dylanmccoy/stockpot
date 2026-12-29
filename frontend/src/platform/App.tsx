import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { BrowserRouter } from "react-router-dom";
import { request, revokeSignIn, SessionChangedError } from "./api";
import { CookingProvider } from "./cooking/useCooking";
import { clearPrivateDrafts } from "./draftStorage";
import { UndoCooks } from "./finish/UndoCooks";
import { forgetMealDrafts } from "./mealDrafts";
import { PlansProvider } from "./meals/Plans";
import { Frame, UnderClock } from "./pages/Frame";
import { ModeProvider } from "./pages/mode";
import { Pages } from "./pages/Pages";
import { VisitProvider } from "./pages/visit";
import { Band } from "./parts/Band";
import { Problem } from "./parts/Section";
import { windowOfPages } from "./parts/closeRequests";
import { useDeviceTheme } from "./parts/useDeviceTheme";
import { EditsProvider } from "./shopping/EditsProvider";
import { ShoppingListProvider } from "./shopping/ShoppingList";
import { SignIn, type SignInInput } from "./SignIn";
import {
  endSignIn,
  followSignIn,
  followSoon,
  keepsNothing,
  outOfDate,
  startSignIn,
  tabToken,
  watchSignIn,
} from "./signIn";
import { errorText, SignOutContext } from "./usePanelRequest";

/** How the app opens for a person. */
type Opening = {
  error: string;
  /** The sign-out just made. */
  revoked?: Promise<boolean>;
};
type ChangePerson = (change: () => void, next?: Partial<Opening>) => void;

/**
 * Shows one person at a time. Whatever the last one had open goes with their `key`. The address
 * stays, so a link opened while signed out opens once someone signs in.
 */
export function App() {
  const [visit, setVisit] = useState<Opening & { number: number }>(() => {
    // Another tab changed the sign-in while this one was closed.
    if (outOfDate()) {
      clearPrivateDrafts();
      followSignIn();
    }
    return { number: 0, error: "" };
  });
  const changePerson = useCallback<ChangePerson>((change, next) => {
    clearPrivateDrafts();
    forgetMealDrafts();
    change();
    // At once, or a press meant for the last person could still reach their screen.
    flushSync(() =>
      setVisit(({ number }) => ({ number: number + 1, error: "", ...next })),
    );
  }, []);
  useLayoutEffect(
    () => watchSignIn(() => changePerson(followSignIn)),
    [changePerson],
  );
  const expire = useCallback(
    () => changePerson(endSignIn, { error: "Sign in required" }),
    [changePerson],
  );

  /** Clears this browser at once. A server out of reach may take minutes to say so. */
  const signOut = useCallback(() => {
    // Another tab ended this sign-in first, so this one only follows it.
    if (outOfDate()) return followSoon();
    const revoked = revokeSignIn(tabToken()!);
    changePerson(endSignIn, { revoked });
  }, [changePerson]);
  return (
    <BrowserRouter
      window={windowOfPages}
      future={{ v7_startTransition: false, v7_relativeSplatPath: true }}
    >
      {tabToken() ? (
        <SignOutContext.Provider key={visit.number} value={expire}>
          <VisitProvider signOut={signOut}>
            <ModeProvider>
              <CookingProvider>
                <ShoppingListProvider>
                  <EditsProvider>
                    <UndoCooks>
                      <PlansProvider>
                        <Frame>
                          <Pages />
                        </Frame>
                      </PlansProvider>
                    </UndoCooks>
                  </EditsProvider>
                </ShoppingListProvider>
              </CookingProvider>
            </ModeProvider>
          </VisitProvider>
        </SignOutContext.Provider>
      ) : (
        <SignedOut
          key={visit.number}
          opening={visit}
          onToken={(token) => changePerson(() => startSignIn(token))}
        />
      )}
    </BrowserRouter>
  );
}

function SignedOut({
  opening,
  onToken,
}: {
  opening: Opening;
  onToken: (token: string) => void;
}) {
  const [error, setError] = useState(opening.error);
  const [busy, setBusy] = useState(false);
  const [untilReload] = useState(keepsNothing);
  useDeviceTheme();
  const running = useRef(false);
  useEffect(() => {
    window.document.title = "Sign in · Stockpot";
  }, []);
  useEffect(() => {
    // Whoever signs in meanwhile gets a page of their own and never sees this.
    void opening.revoked?.then((confirmed) => {
      if (!confirmed)
        setError(
          "Signed out on this device. Server session revocation could not be confirmed.",
        );
    });
  }, [opening.revoked]);

  async function signIn({ username, password, register }: SignInInput) {
    if (running.current) return;
    running.current = true;
    setError("");
    setBusy(true);
    try {
      const { token } = await request<{ token: string }>(
        register ? "/register" : "/login",
        "POST",
        {
          // A phone types a space after a name that it suggests. No name has one.
          username: username.trim(),
          password,
          ...(register?.joinCode && { join_code: register.joinCode }),
        },
        register?.registrationCode,
      );
      onToken(token);
    } catch (e) {
      // Whoever is signed in now did not start this.
      if (!(e instanceof SessionChangedError)) setError(errorText(e));
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  return (
    <main data-ui className="pr-edge-right pb-edge-bottom pl-edge-left">
      <UnderClock />
      <div className="relative z-20 bg-band pt-edge-top">
        <Band title="Stockpot" />
      </div>
      <div className="mx-auto grid max-w-text gap-4 px-4 py-5">
        {error && <Problem>{error}</Problem>}
        {untilReload && (
          <p>
            This browser keeps nothing for this site, so you have to sign in
            again each time this page loads.
          </p>
        )}
        <SignIn busy={busy} onSignIn={(input) => void signIn(input)} />
      </div>
    </main>
  );
}
