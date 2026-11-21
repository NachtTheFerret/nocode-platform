import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import {
  getReadFluxLayoutQueryKey,
  saveFluxLayout,
  useReadFluxLayout,
} from "#src/api/generated/api";
import type { FluxLayout as SavedFluxLayout } from "#src/api/generated/api.schemas";

import { type FluxBox, keptKey } from "./graph";

/** Where a viewer left a box. */
export interface Position {
  x: number;
  y: number;
}

/** No box left anywhere: one object for every render, which the layout is computed once for. */
const NONE: Record<string, Position> = {};

/** How long after the last move the layout is saved: a drag writes once, at its end. */
export const SAVE_DELAY_MS = 500;

/**
 * The positions of the boxes of a project, as its viewers left them: read, moved here at once,
 * saved 500 ms after the last move (and in the cache as it is sent, as if saved). A save that fails
 * says so, and is tried again on demand; « Réorganiser » forgets them all.
 *
 * Saves go one at a time, in the order of the moves: one that a newer save replaced before its
 * turn is not sent, and only the newest says whether it failed and writes what the API kept. A
 * layout that could not be read (`unread`) is never written over: nothing moves until `reload`
 * reads it, and the boxes stay drawn while it is read again (`reloading`).
 */
export function useFluxPositions(projectId: string) {
  const queryClient = useQueryClient();
  const kept = useReadFluxLayout(projectId, { query: { retry: false } });
  const [local, setLocal] = useState<Record<string, Position>>();
  const [failed, setFailed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // What waits to be saved: sent at once if the page goes before its time.
  const pending = useRef<(() => void) | undefined>(undefined);
  // The saves sent, one after the other, and the number of the newest.
  const queue = useRef<Promise<void>>(Promise.resolve());
  const newest = useRef(0);
  const positions = local ?? kept.data?.boxes ?? NONE;
  // A read that failed, with nothing read before it. Read again, the query is pending once more,
  // its error forgotten; its count of errors is not: the canvas stays while the read runs.
  const unread = kept.data === undefined && kept.errorUpdateCount > 0;

  useEffect(
    () => () => {
      clearTimeout(timer.current);
      pending.current?.();
    },
    [],
  );

  const save = (boxes: Record<string, Position>, delay = SAVE_DELAY_MS) => {
    clearTimeout(timer.current);
    const send = () => {
      pending.current = undefined;
      const key = getReadFluxLayoutQueryKey(projectId);
      // As if saved: the page shows it again when it comes back.
      queryClient.setQueryData<SavedFluxLayout>(key, (old) => ({
        updatedAt: old?.updatedAt ?? null,
        boxes,
      }));
      const turn = ++newest.current;
      queue.current = queue.current.then(async () => {
        if (turn !== newest.current) {
          return;
        }
        try {
          const saved = await saveFluxLayout(projectId, { boxes });
          if (turn === newest.current) {
            queryClient.setQueryData<SavedFluxLayout>(key, saved);
            setFailed(false);
          }
        } catch {
          if (turn === newest.current) {
            setFailed(true);
          }
        }
      });
    };
    pending.current = send;
    timer.current = setTimeout(send, delay);
  };

  const write = (boxes: Record<string, Position>, delay?: number) => {
    if (unread) {
      return;
    }
    setLocal(boxes);
    save(boxes, delay);
  };

  return {
    positions,
    loaded: kept.data !== undefined || unread,
    unread,
    reloading: unread && kept.isFetching,
    failed,
    // On the canvas: never left of it or over it, where nothing could reach the box again.
    move: (box: FluxBox, at: Position) =>
      write({
        ...positions,
        [keptKey(box)]: { x: Math.max(0, Math.round(at.x)), y: Math.max(0, Math.round(at.y)) },
      }),
    reorganize: () => write({}, 0),
    retry: () => save(positions, 0),
    reload: () => void kept.refetch(),
  };
}
