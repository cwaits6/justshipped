// SPDX-License-Identifier: Apache-2.0

/** The element shape Satori reads: the same `{ type, props }` a JSX runtime produces. */
export interface TemplateElement {
  type: string;
  props: Record<string, unknown>;
}

export type TemplateNode = TemplateElement | string | number | TemplateNode[];

type Component = (props: Record<string, unknown>) => unknown;

function flatten(children: unknown[]): unknown[] {
  return children
    .flat(Number.POSITIVE_INFINITY)
    .filter((child) => child !== null && child !== undefined && typeof child !== "boolean");
}

/** Classic JSX factory for templates. Function components are called right away. */
export function h(
  type: string | Component,
  props: Record<string, unknown> | null,
  ...children: unknown[]
): unknown {
  const kids = flatten(children);
  const withChildren = { ...props, children: kids.length === 1 ? kids[0] : kids };
  if (typeof type === "function") return type(withChildren);
  return { type, props: withChildren };
}

export function Fragment(props: { children?: unknown }): unknown {
  return props.children;
}

export function isElement(node: unknown): node is TemplateElement {
  return (
    typeof node === "object" &&
    node !== null &&
    typeof (node as TemplateElement).type === "string" &&
    typeof (node as TemplateElement).props === "object" &&
    (node as TemplateElement).props !== null
  );
}
