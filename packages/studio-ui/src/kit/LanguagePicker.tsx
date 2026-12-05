// SPDX-License-Identifier: Apache-2.0
// Switches the kit and the refine screen between the languages a release was written in.
import { useId } from "react";

/** A language tag's name in English, such as "French" for `fr`, else the tag itself. */
export function languageName(tag: string): string {
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(tag) ?? tag;
  } catch {
    return tag;
  }
}

interface Props {
  languages: readonly string[];
  value: string;
  onChange: (language: string) => void;
}

/** Nothing for a release in one language. */
export function LanguagePicker({ languages, value, onChange }: Props) {
  const id = useId();
  if (languages.length < 2) return null;
  return (
    <span className="language-picker">
      <label htmlFor={id}>Language</label>
      <select id={id} value={value} onChange={(event) => onChange(event.target.value)}>
        {languages.map((language) => (
          <option key={language} value={language}>
            {languageName(language)}
          </option>
        ))}
      </select>
    </span>
  );
}
