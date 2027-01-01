import { useCallback, useEffect, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';

import type { FoodQualityOverview, FoodQualityView } from '@nutriai/dashboard-core';

import { api } from './api';
import type { GuidanceActionResult, GuidanceOp, GuidanceSubject } from './guidance-types';

// Food Quality's data and actions in the app. The rules, the figures and
// every permission are on the server (the web app's lib/food-quality), on
// the same routes as Guidance; what comes back is the web's own view.

export type FoodQualityOp = Extract<GuidanceOp, `fq-${string}`>;
/** Sends one request. Never throws; see api.guidanceAction. */
export type FoodQualitySend = (op: FoodQualityOp, body?: Record<string, unknown>) => Promise<GuidanceActionResult>;

const GENERIC_ERROR = "That didn't work. Please try again.";

/**
 * One person's Food Quality, reloaded each time the screen is returned to.
 * Null until it answers, and when it isn't offered for this person (or by a
 * server that doesn't have it yet), so the card just isn't there.
 */
export function useFoodQuality(subject: GuidanceSubject | undefined) {
  const [view, setView] = useState<FoodQualityView | null>(null);
  const kind = subject?.kind;
  const id = subject?.id;
  const latest = useRef(0);

  const send = useCallback<FoodQualitySend>(
    (op, body) => (kind && id ? api.guidanceAction({ kind, id } as GuidanceSubject, op, body) : Promise.resolve({ ok: false, kind: 'request_failed' })),
    [kind, id]
  );
  const refresh = useCallback(async () => {
    const request = ++latest.current;
    const result = await send('fq-view');
    if (request !== latest.current) return;
    if (result.ok) setView(result.view as FoodQualityView);
    // No answer keeps what's on screen; a refusal takes it away.
    else if (result.kind !== 'request_failed') setView(null);
  }, [send]);

  useFocusEffect(
    useCallback(() => {
      void refresh();
    }, [refresh])
  );
  return { view, send, refresh };
}

/** All of a coach's clients. The server takes them from the account, so the
 * id in the path only fills its place. */
export function useFoodQualityOverview() {
  const [overview, setOverview] = useState<FoodQualityOverview | null>(null);
  const send = useCallback<FoodQualitySend>((op, body) => api.guidanceAction({ kind: 'gym', id: 'all' }, op, body), []);
  const refresh = useCallback(async () => {
    const result = await send('fq-overview');
    if (result.ok) setOverview(result.overview as FoodQualityOverview);
    else if (result.kind !== 'request_failed') setOverview(null);
  }, [send]);
  useFocusEffect(
    useCallback(() => {
      void refresh();
    }, [refresh])
  );
  return { overview, send, refresh };
}

/** Runs one change, shows its message on failure, and calls `onChanged` on
 * success so everything on screen is read again. */
export function useFoodQualityAction(send: FoodQualitySend, onChanged: () => void) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const run = useCallback(
    async (op: FoodQualityOp, body: Record<string, unknown>, onDone?: (result: GuidanceActionResult & { ok: true }) => void) => {
      setError(null);
      setPending(true);
      const result = await send(op, body);
      if (mounted.current) setPending(false);
      if (!result.ok) {
        if (mounted.current) setError(result.message || GENERIC_ERROR);
        return;
      }
      onDone?.(result);
      onChanged();
    },
    [send, onChanged]
  );
  return { run, pending, error };
}
