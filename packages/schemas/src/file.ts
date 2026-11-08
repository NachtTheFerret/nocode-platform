import { z } from "zod";

export const fileSchema = z
  .object({
    id: z.uuid(),
    filename: z.string(),
    /** Detected from the content by the API. */
    contentType: z.string(),
    bytes: z.int(),
    /** Set for images, after EXIF orientation. */
    width: z.int().nullable(),
    height: z.int().nullable(),
    createdAt: z.iso.datetime(),
  })
  .meta({ id: "UploadedFile" });

export type UploadedFile = z.infer<typeof fileSchema>;
