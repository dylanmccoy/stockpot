import { QueryCache, QueryClient, QueryObserver } from "@tanstack/react-query";
import { useContext, useEffect, useRef, useState } from "react";
import { request, RequestError } from "./api";
import { tabToken } from "./signIn";
import { pressOver } from "./steadyPage";
import { SignOutContext } from "./usePanelRequest";
import { inTime, POLL_MS } from "./usePoll";

const failedWith = (error: unknown, ...codes: number[]) =>
  error instanceof RequestError && codes.includes(error.status);

/**
 * One reply of the server for everything that shows it, read again `POLL_MS` after each reply while
 * `on`. It belongs to one person: the client goes with the component that calls this.
 *
 * - `settled` hears of each reply and failure, but not of a read that was dropped, nor of one that
 *   ended after the sign-in changed. A 401 signs out, and after a 401 or 404 the asking stops.
 * - `look` reads now. It drops a read on its way.
 * - `patch` puts in what the server answered to a write. `touched` says that something was sent. A
 *   read that began before either is dropped and asked again.
 */
export function useQueried<T>(
  path: string,
  on: boolean,
  settled: (value: T | undefined, error: Error | null) => void,
) {
  const owner = useRef(tabToken()).current;
  const signOut = useContext(SignOutContext);
  const latest = useRef({ settled, signOut });
  latest.current = { settled, signOut };
  const [queried] = useState(() => {
    const queryKey = [path];
    let readAt = 0;
    const value = () => client.getQueryData<T>(queryKey);
    const client = new QueryClient({
      queryCache: new QueryCache({
        onSettled: (_, error) => {
          if (owner !== tabToken()) return;
          if (failedWith(error, 401)) latest.current.signOut();
          else latest.current.settled(value(), error);
        },
      }),
    });
    const observer = new QueryObserver<T>(client, {
      queryKey,
      queryFn: async () => {
        try {
          return await inTime((signal) =>
            request<T>(path, "GET", undefined, undefined, signal),
          );
        } finally {
          await pressOver();
          readAt = Date.now();
        }
      },
      retry: false,
      networkMode: "always",
      staleTime: Infinity,
      gcTime: Infinity,
      // `on` knows whether the page is seen.
      refetchIntervalInBackground: true,
      // The library starts each wait again when `patch` changes the reply, so say what is left.
      refetchInterval: ({ state }) =>
        !failedWith(state.error, 401, 404) &&
        (state.fetchStatus === "fetching"
          ? POLL_MS
          : Math.max(1, readAt + POLL_MS - Date.now())),
      enabled: false,
    });
    const look = async () => {
      // Silent, because a cancelled read would otherwise put back what was there when it began.
      void client.cancelQueries({ queryKey }, { silent: true, revert: false });
      await observer.refetch();
    };
    const touched = () => {
      if (client.isFetching()) void look();
    };
    const patch = (change: (now: T) => Partial<T>) => {
      touched();
      return client.setQueryData<T>(
        queryKey,
        (now) => now && { ...now, ...change(now) },
      );
    };
    return { client, observer, value, look, touched, patch };
  });
  const { client, observer } = queried;
  useEffect(() => {
    const stop = observer.subscribe(() => undefined);
    return () => {
      stop();
      client.clear();
    };
  }, [client, observer]);
  useEffect(
    () => observer.setOptions({ ...observer.options, enabled: on }),
    [observer, on],
  );
  return queried;
}
