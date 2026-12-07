import { Binary, Download, ImageOff } from "lucide-react";
import { useState } from "react";

import { getReadRepositoryRawUrl } from "#src/api/generated/api";
import { StateBlock } from "#src/components/load-state";
import { buttonVariants } from "#src/components/ui/button";
import { fileName, isImage } from "#src/lib/files";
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

/**
 * « Télécharger »: the bytes of a file of a branch, saved under its name. The API serves any file
 * up to 20 MB, past the 2 MB the editor opens.
 */
export function DownloadFile({
  projectId,
  branch,
  path,
}: {
  projectId: string;
  branch: string;
  path: string;
}) {
  const name = fileName(path);
  return (
    <a
      href={getReadRepositoryRawUrl(projectId, { branch, path, download: "1" })}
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
 * Both download.
 */
export function BinaryFile({
  projectId,
  branch,
  path,
  sha,
  size,
}: {
  projectId: string;
  branch: string;
  path: string;
  /** Its blob, as the branch has it: a version of the image is drawn from an address of its own. */
  sha: string;
  /** Its size in bytes. */
  size: number;
}) {
  const name = fileName(path);
  const [natural, setNatural] = useState<{ width: number; height: number }>();
  // An image the browser does not draw (damaged, or an extension that lies): said as such, with
  // its download all the same.
  const [broken, setBroken] = useState(false);
  const download = <DownloadFile projectId={projectId} branch={branch} path={path} />;
  if (!isImage(path) || broken) {
    return (
      <StateBlock icon={broken ? ImageOff : Binary} actions={download}>
        <p>
          {broken ? "Cette image ne s'affiche pas" : "Fichier binaire"} ({sizeOf(size)}) : il ne
          s'ouvre pas dans l'éditeur.
        </p>
      </StateBlock>
    );
  }
  return (
    <div className="flex max-w-full flex-col items-center gap-4 text-center">
      <div style={CHECKERBOARD} className="max-w-full overflow-hidden rounded-lg border">
        <img
          src={getReadRepositoryRawUrl(projectId, { branch, path, sha })}
          alt={`Aperçu de ${name}`}
          className="block max-h-[min(60dvh,32rem)] max-w-full object-contain"
          onLoad={(event) =>
            setNatural({
              width: event.currentTarget.naturalWidth,
              height: event.currentTarget.naturalHeight,
            })
          }
          onError={() => setBroken(true)}
        />
      </div>
      <p className="text-sm text-muted-foreground tabular-nums">
        {natural && `${natural.width} × ${natural.height} · `}
        {sizeOf(size)}
      </p>
      {download}
    </div>
  );
}
