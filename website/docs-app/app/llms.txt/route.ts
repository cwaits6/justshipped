// SPDX-License-Identifier: Apache-2.0
import { docsLlms } from "@/lib/source";

export const revalidate = false;

export async function GET() {
  const response = await docsLlms.serve("/llms.txt");
  return response ?? new Response("Not found", { status: 404 });
}
