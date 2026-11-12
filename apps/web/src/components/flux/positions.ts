import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import {
  getReadFluxLayoutQueryKey,
  saveFluxLayout,
  useReadFluxLayout,
} from "#src/api/generated/api";
import type { FluxLayout as SavedFluxLayout } from "#src/api/generated/api.schemas";

import type { FluxBox } from "./graph";

/** Where a viewer left a box. */
export interface Position {
  x: number;
  y: number;
}

/** The key a box is kept by: its application's id, or the database. */
export const keptKey = (box: FluxBox) =>
  box.application ? `app:${box.application.id}` : "database";

/** How long after the last move the layout is saved: a drag writes once, at its end. */
export const SAVE_DELAY_MS = 500;

/**
 * The positions of the boxes of a project, as its viewers left them: read, moved here at once (and
 * in the cache, as if saved), saved 500 ms after the last move. A save that fails says so, and is
 * tried again on demand; « Réorganiser » forgets them all.
 */
export function useFluxPositions(projectId: string, enabled: boolean) {
  const queryClient = useQueryClient();
  const kept = useReadFluxLayout(projectId, { query: { enabled, retry: false } });
  const [local, setLocal] = useState<Record<string, Position>>();
  const [failed, setFailed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // What waits to be saved: sent at once if the page goes before its time.
  const pending = useRef<(() => void) | undefined>(undefined);
  const positions = local ?? kept.data?.boxes ?? {};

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
      saveFluxLayout(projectId, { boxes })
        .then((saved) => {
          queryClient.setQueryData<SavedFluxLayout>(getReadFluxLayoutQueryKey(projectId), saved);
          setFailed(false);
        })
        .catch(() => setFailed(true));
    };
    pending.current = send;
    timer.current = setTimeout(send, delay);
  };

  const write = (boxes: Record<string, Position>, delay?: number) => {
    setLocal(boxes);
    queryClient.setQueryData<SavedFluxLayout>(getReadFluxLayoutQueryKey(projectId), (old) => ({
      updatedAt: old?.updatedAt ?? null,
      boxes,
    }));
    save(boxes, delay);
  };

  return {
    positions,
    loaded: kept.data !== undefined || kept.isError,
    failed,
    // On the canvas: never left of it or over it, where nothing could reach the box again.
    move: (box: FluxBox, at: Position) =>
      write({
        ...positions,
        [keptKey(box)]: { x: Math.max(0, Math.round(at.x)), y: Math.max(0, Math.round(at.y)) },
      }),
    reorganize: () => write({}, 0),
    retry: () => save(positions, 0),
  };
}
