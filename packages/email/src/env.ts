import type { RuntimeEnv } from "@repo/env";
import { createEnv } from "@t3-oss/env-core";
import { z } from "zod";

export function emailEnv(runtimeEnv: RuntimeEnv = process.env) {
  return createEnv({
    server: {
      /** With its credentials, such as smtps://user:password@smtp.example.com:465. */
      SMTP_URL: z.url({ protocol: /^smtps?$/ }),
      /** The sender, such as `App <no-reply@example.com>`. */
      EMAIL_FROM: z.string().min(1),
    },
    runtimeEnv,
    emptyStringAsUndefined: true,
  });
}
