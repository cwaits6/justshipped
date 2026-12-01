// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";

/** The NAME of an environment variable. Secrets are never written as values. */
export const EnvVarName = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "must be the name of an environment variable, not its value");

export const Importance = z.number().int().min(1).max(5);

export const HexColor = z
  .string()
  .regex(/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/, "must be a hex color");
