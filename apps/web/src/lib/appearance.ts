import type { PlaceColor, PlaceIcon } from "@repo/schemas";
import {
  BookOpen,
  Box,
  Briefcase,
  Building2,
  Cloud,
  Code,
  Database,
  FlaskConical,
  GitBranch,
  Globe,
  Heart,
  Laptop,
  Layers,
  type LucideIcon,
  Rocket,
  Server,
  Shield,
  ShoppingCart,
  Smartphone,
  Store,
  Truck,
  Users,
  Zap,
} from "lucide-react";

import { isProduction } from "#src/lib/environment";

/** The icons a project or an environment may take; `appearance.icons` of projects.json names them. */
export const PLACE_ICON: Record<PlaceIcon, LucideIcon> = {
  box: Box,
  store: Store,
  "shopping-cart": ShoppingCart,
  briefcase: Briefcase,
  building: Building2,
  rocket: Rocket,
  globe: Globe,
  cloud: Cloud,
  server: Server,
  database: Database,
  laptop: Laptop,
  smartphone: Smartphone,
  "flask-conical": FlaskConical,
  "git-branch": GitBranch,
  shield: Shield,
  zap: Zap,
  heart: Heart,
  "book-open": BookOpen,
  truck: Truck,
  users: Users,
  code: Code,
  layers: Layers,
};

/**
 * How a colour is drawn: its text (700 or 800 in the light theme, 400 in the dark one, 4.5:1 at
 * least on the page and on its tint, measured), a tint for a surface, a swatch, and the line of the accent at the top of the
 * header. Written whole: Tailwind finds its classes in the source.
 */
export interface ColorLook {
  text: string;
  tint: string;
  swatch: string;
  stripe: string;
}

export const PLACE_COLOR: Record<PlaceColor, ColorLook> = {
  slate: {
    text: "text-slate-700 dark:text-slate-300",
    tint: "bg-slate-500/15",
    swatch: "bg-slate-500",
    stripe: "shadow-[inset_0_3px_0_var(--color-slate-500)]",
  },
  red: {
    text: "text-red-700 dark:text-red-400",
    tint: "bg-red-500/15",
    swatch: "bg-red-500",
    stripe: "shadow-[inset_0_3px_0_var(--color-red-500)]",
  },
  orange: {
    text: "text-orange-800 dark:text-orange-400",
    tint: "bg-orange-500/15",
    swatch: "bg-orange-500",
    stripe: "shadow-[inset_0_3px_0_var(--color-orange-500)]",
  },
  amber: {
    text: "text-amber-800 dark:text-amber-400",
    tint: "bg-amber-500/15",
    swatch: "bg-amber-500",
    stripe: "shadow-[inset_0_3px_0_var(--color-amber-500)]",
  },
  green: {
    text: "text-green-800 dark:text-green-400",
    tint: "bg-green-500/15",
    swatch: "bg-green-500",
    stripe: "shadow-[inset_0_3px_0_var(--color-green-500)]",
  },
  teal: {
    text: "text-teal-700 dark:text-teal-400",
    tint: "bg-teal-500/15",
    swatch: "bg-teal-500",
    stripe: "shadow-[inset_0_3px_0_var(--color-teal-500)]",
  },
  sky: {
    text: "text-sky-700 dark:text-sky-400",
    tint: "bg-sky-500/15",
    swatch: "bg-sky-500",
    stripe: "shadow-[inset_0_3px_0_var(--color-sky-500)]",
  },
  blue: {
    text: "text-blue-700 dark:text-blue-400",
    tint: "bg-blue-500/15",
    swatch: "bg-blue-500",
    stripe: "shadow-[inset_0_3px_0_var(--color-blue-500)]",
  },
  violet: {
    text: "text-violet-700 dark:text-violet-400",
    tint: "bg-violet-500/15",
    swatch: "bg-violet-500",
    stripe: "shadow-[inset_0_3px_0_var(--color-violet-500)]",
  },
  pink: {
    text: "text-pink-700 dark:text-pink-400",
    tint: "bg-pink-500/15",
    swatch: "bg-pink-500",
    stripe: "shadow-[inset_0_3px_0_var(--color-pink-500)]",
  },
};

/** A production without a colour of its own: the magenta it always had. */
const PRODUCTION: ColorLook = {
  text: "text-production",
  tint: "bg-production/15",
  swatch: "bg-production",
  stripe: "shadow-[inset_0_3px_0_var(--color-production)]",
};

/**
 * The accent of an environment: its colour, or the magenta of a production that has none; none
 * otherwise, the console in its own colours.
 */
export function accentOf(environment: {
  name: string;
  color?: PlaceColor | null | undefined;
}): ColorLook | undefined {
  if (environment.color) {
    return PLACE_COLOR[environment.color];
  }
  return isProduction(environment.name) ? PRODUCTION : undefined;
}
