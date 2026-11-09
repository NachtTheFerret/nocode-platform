// The optional features of the template (ADR 0012). Each one owns its paths; its code in shared
// files sits between `feature:<name>` and `end feature:<name>` markers.
// `pnpm features` imports this file alone, from any version of the template: data only, and
// type imports at most.

export interface Feature {
  /** One line, shown by `pnpm features list` and the bootstrap. */
  description: string;
  /** Features it needs; adding it adds them. */
  requires: string[];
  /** Files and folders that exist only with the feature. */
  paths: string[];
  /** What it adds to package.json files (JSON takes no comments, so no markers), by folder. */
  dependencies: Record<string, string[]>;
  /** Its tables live in its own package, not in packages/db/src/tables. */
  ownsTables?: boolean;
}

export const FEATURES: Record<string, Feature> = {
  files: {
    description: "Uploaded files: S3 storage (RustFS), POST /files and downloads",
    requires: [],
    paths: [
      "apps/api/src/files",
      "apps/api/src/storage.ts",
      "docs/decisions/0011-fichiers-et-images.md",
      "packages/db/src/tables/files.ts",
      "packages/files",
      "packages/schemas/src/file.ts",
      "packages/storage",
    ],
    dependencies: {
      "apps/api": [
        "@aws-sdk/client-s3",
        "@aws-sdk/lib-storage",
        "@repo/files",
        "@repo/storage",
        "@types/multer",
        "file-type",
        "sharp",
      ],
    },
  },
  images: {
    description: "Images resized on request by imgproxy, under /img",
    requires: ["files"],
    paths: [
      "docker/imgproxy.env",
      "packages/storage/src/imgproxy.test.ts",
      "packages/storage/src/presets.test.ts",
    ],
    dependencies: {},
  },
  queue: {
    description: "BullMQ bus on Valkey, through which the apps pass jobs",
    requires: [],
    paths: ["apps/api/src/valkey.test.ts", "apps/api/src/valkey.ts", "packages/queue"],
    dependencies: {
      "apps/api": ["@repo/queue", "bullmq", "ioredis"],
    },
  },
  bot: {
    description: "Discord bot (Necord): reads the database, asks the API for writes",
    requires: ["queue"],
    paths: ["apps/bot", "docs/decisions/0006-necord-discord-api-types.md"],
    dependencies: {},
  },
  workflow: {
    description: "Durable workflows: steps, sleeps and events that survive crashes",
    requires: ["queue"],
    paths: [
      "apps/api/src/workflows",
      "docs/decisions/0016-workflows-durables.md",
      "packages/workflow",
    ],
    dependencies: {
      "apps/api": ["@repo/workflow"],
      "packages/db": ["@repo/workflow"],
    },
    ownsTables: true,
  },
  email: {
    description: "Plain text emails over SMTP (Mailpit in dev)",
    requires: [],
    paths: [
      "apps/api/src/email.ts",
      // With auth too: a path of several features exists only with all of them.
      "apps/web/src/routes/forgot-password.tsx",
      "apps/web/src/routes/reset-password.tsx",
      "docs/decisions/0013-envoi-d-e-mails.md",
      "packages/email",
    ],
    dependencies: {
      "apps/api": ["@repo/email", "nodemailer"],
      "apps/e2e": ["@repo/email"],
    },
  },
  auth: {
    description:
      "Accounts, sign-in methods and roles (Better Auth); every API route needs a session",
    requires: [],
    paths: [
      "apps/api/src/auth",
      "apps/e2e/tests/auth.spec.ts",
      "apps/web/src/auth",
      "apps/web/src/routes/_signed-in",
      "apps/web/src/routes/_signed-in.tsx",
      "apps/web/src/routes/forgot-password.tsx",
      "apps/web/src/routes/reset-password.tsx",
      "apps/web/src/routes/sign-in.tsx",
      "apps/web/src/routes/sign-up.tsx",
      "docs/decisions/0014-authentification.md",
      "packages/auth",
      "packages/db/src/tables/auth.ts",
    ],
    dependencies: {
      "apps/api": ["@better-auth/passkey", "@repo/auth", "better-auth"],
      "apps/web": ["@better-auth/passkey", "@repo/auth", "better-auth"],
      // Its test reads the emails, with email: the dependency of both.
      "apps/e2e": ["@repo/email"],
    },
  },
  backups: {
    description: "Nightly encrypted backups of the production database and files (restic)",
    requires: [],
    paths: ["docker/backup", "docs/decisions/0015-sauvegardes.md"],
    dependencies: {},
  },
};

/**
 * Every name a marker may use: the features, and what only the template itself needs, never a
 * project: its migrations (a project generates its own) and the CI that tries the features.
 */
export const ALL_FEATURES: Record<string, Feature> = {
  ...FEATURES,
  template: {
    description: "The template repository itself",
    requires: [],
    paths: ["packages/db/migrations"],
    dependencies: {},
  },
};
