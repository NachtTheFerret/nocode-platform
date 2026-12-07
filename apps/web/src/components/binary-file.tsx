import { bytesOfBase64, MAX_DRAFT_LENGTH } from "@repo/schemas";
import { Binary, Download, ImageOff, ImageUp, Undo2 } from "lucide-react";
import { type ChangeEvent, useRef, useState } from "react";

import { getReadRepositoryRawUrl } from "#src/api/generated/api";
import { StateBlock } from "#src/components/load-state";
import { Button, buttonVariants } from "#src/components/ui/button";
import { fileName, formatOf, imageTypeOf } from "#src/lib/files";
import { sizeOf } from "#src/lib/format";

/**
 * The squares an image is drawn on, which its transparent parts show (V3-fichier-ordinaire): two
 * greys of the surface, 8 px each.
 */
const CHECKERBOARD = {
  backgroundColor: "var(--muted)",
  backgroundImage:
    "linear-gradient(45deg, var(--border) 25%, transparent 25%, transparent 75%, var(--border) 75%), linear-gradient(45deg, var(--border) 25%, transparent 25%, transparent 75%, var(--border) 75%)",
  backgroundSize: "16px 16px",
  backgroundPosition: "0 0, 8px 8px",
};

/** Bytes in base64, as a draft holds them: in pieces, as one call takes only so many arguments. */
function base64Of(bytes: Uint8Array) {
  let text = "";
  for (let at = 0; at < bytes.length; at += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(text);
}

/**
 * « Télécharger »: the bytes of a file, saved under its name: those of the branch, which the API
 * serves up to 20 MB, past the 2 MB the editor opens, or those of its draft (`href`).
 */
export function DownloadFile({
  projectId,
  branch,
  path,
  href,
}: {
  projectId: string;
  branch: string;
  path: string;
  href?: string | undefined;
}) {
  const name = fileName(path);
  return (
    <a
      href={href ?? getReadRepositoryRawUrl(projectId, { branch, path, download: "1" })}
      download={name}
      title={`Télécharger ${name}`}
      className={buttonVariants({ variant: "outline" })}
    >
      <Download aria-hidden /> Télécharger
    </a>
  );
}

/**
 * A binary file of a branch, in the middle of its pane (V3-fichier-ordinaire): an image is drawn
 * on a checkerboard, with its size in pixels; any other file says it does not open in the editor.
 * Both download. An image is replaced by another of its type, as a draft of its bytes, which the
 * pane then draws, and which goes back to the branch's or, the branch having changed the image,
 * is kept over it.
 */
export function BinaryFile({
  projectId,
  branch,
  path,
  file,
  draft,
  stale = false,
  saving = false,
  failure,
  onReplace,
  onGiveUp,
  onKeep,
}: {
  projectId: string;
  branch: string;
  path: string;
  /**
   * As the branch has it: its blob, a version of the image drawn from an address of its own, and
   * its size in bytes. Undefined for a file only a draft adds.
   */
  file?: { sha: string; size: number } | undefined;
  /** The bytes of its draft, in base64: an image replaced, a binary file moved here. */
  draft?: string | undefined;
  /** The branch changed the file since the draft started. */
  stale?: boolean;
  /** A write of its draft is on its way. */
  saving?: boolean;
  /** Why the last write of its draft did not go through. */
  failure?: string | undefined;
  /** Saves bytes as its draft, in base64; undefined on a branch read only. */
  onReplace?: ((base64: string) => void) | undefined;
  /** Gives up its draft: the file as the branch has it. */
  onGiveUp?: (() => void) | undefined;
  /** Keeps its draft over what the branch made of the file since. */
  onKeep?: (() => void) | undefined;
}) {
  const name = fileName(path);
  const type = imageTypeOf(path);
  // The bytes of its draft, drawn and downloaded from an address made of them: nothing to let go
  // of, as an object URL would be.
  const draftUrl =
    draft === undefined ? undefined : `data:${type ?? "application/octet-stream"};base64,${draft}`;
  const src =
    draft === undefined
      ? file && getReadRepositoryRawUrl(projectId, { branch, path, sha: file.sha })
      : draftUrl;
  const size = draft === undefined ? (file?.size ?? 0) : bytesOfBase64(draft);
  // Said of one source only: a new version of the image is measured, or found broken, again.
  const [drawn, setDrawn] = useState<{ src: string; width: number; height: number }>();
  const [brokenSrc, setBrokenSrc] = useState<string>();
  // Why the file chosen to replace the image was not taken.
  const [refusal, setRefusal] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  const broken = src !== undefined && brokenSrc === src;
  const natural = drawn !== undefined && drawn.src === src ? drawn : undefined;

  const download = (
    <DownloadFile
      projectId={projectId}
      branch={branch}
      path={path}
      href={draft === undefined ? undefined : draftUrl}
    />
  );
  // Replaced, the branch having the file: the way back to it.
  const back = draft !== undefined && file !== undefined && onGiveUp && !stale && (
    <Button variant="ghost" onClick={onGiveUp}>
      <Undo2 aria-hidden /> Revenir à celle de la branche
    </Button>
  );
  const said = failure ?? refusal;
  const why = said !== undefined && (
    <p role="alert" className="text-sm text-status-failed">
      {said}
    </p>
  );

  if (type === undefined || broken) {
    return (
      <StateBlock
        icon={broken ? ImageOff : Binary}
        actions={
          <>
            {download}
            {back}
          </>
        }
      >
        <p>
          {broken ? "Cette image ne s'affiche pas" : "Fichier binaire"} ({sizeOf(size)}) : il ne
          s'ouvre pas dans l'éditeur.
        </p>
        {why}
      </StateBlock>
    );
  }

  const choose = async (event: ChangeEvent<HTMLInputElement>) => {
    const chosen = event.currentTarget.files?.[0];
    // The same file chosen again is a change again.
    event.currentTarget.value = "";
    if (!chosen || !onReplace) return;
    setRefusal(undefined);
    // The file keeps its name, and so its type: the image put in its place is of that type.
    if (imageTypeOf(chosen.name) !== type) {
      setRefusal(`Choisissez une image ${formatOf(path)} : le fichier garde son nom, ${name}.`);
    } else if (chosen.size > MAX_DRAFT_LENGTH) {
      setRefusal(`Cette image fait ${sizeOf(chosen.size)} : un brouillon en tient 2 Mo au plus.`);
    } else {
      onReplace(base64Of(new Uint8Array(await chosen.arrayBuffer())));
    }
  };

  return (
    <div className="flex max-w-full flex-col items-center gap-4 text-center">
      <div style={CHECKERBOARD} className="max-w-full overflow-hidden rounded-lg border">
        {src !== undefined && (
          <img
            src={src}
            alt={`Aperçu de ${name}`}
            className="block max-h-[min(60dvh,32rem)] max-w-full object-contain"
            onLoad={(event) =>
              setDrawn({
                src,
                width: event.currentTarget.naturalWidth,
                height: event.currentTarget.naturalHeight,
              })
            }
            onError={() => setBrokenSrc(src)}
          />
        )}
      </div>
      <p className="text-sm text-muted-foreground tabular-nums">
        {natural && `${natural.width} × ${natural.height} · `}
        {sizeOf(size)}
      </p>
      {stale ? (
        <div role="status" className="flex flex-col items-center gap-2 text-sm">
          <p>La branche a changé cette image depuis votre brouillon.</p>
          <div className="flex flex-wrap justify-center gap-2">
            {onKeep && (
              <Button variant="outline" disabled={saving} onClick={onKeep}>
                Garder la vôtre
              </Button>
            )}
            {onGiveUp && (
              <Button variant="outline" disabled={saving} onClick={onGiveUp}>
                Prendre celle de la branche
              </Button>
            )}
          </div>
        </div>
      ) : (
        draft !== undefined &&
        file !== undefined && (
          <p className="text-sm">Remplacée dans un brouillon : le prochain commit l'enregistre.</p>
        )
      )}
      <div className="flex flex-wrap justify-center gap-2">
        {onReplace && (
          <>
            <input
              ref={input}
              type="file"
              hidden
              accept={`${type},.${formatOf(path)!.toLowerCase()}`}
              onChange={(event) => void choose(event)}
            />
            <Button
              variant="outline"
              disabled={saving}
              title={`Remplacer ${name} par une autre image`}
              onClick={() => input.current?.click()}
            >
              <ImageUp aria-hidden /> Remplacer
            </Button>
          </>
        )}
        {download}
        {back}
      </div>
      {why}
    </div>
  );
}
