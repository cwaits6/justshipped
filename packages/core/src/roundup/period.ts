// SPDX-License-Identifier: Apache-2.0

/** A roundup's date range (inclusive, `YYYY-MM-DD`), its folder name and how it reads in text. */
export interface RoundupPeriod {
  from: string;
  to: string;
  /** The folder name under `<bundle_dir>/roundups/`. */
  name: string;
  /** "November 2026", "Q4 2026", or "2026-11-03 to 2026-11-20". */
  label: string;
}

export interface RoundupPeriodInput {
  /** `YYYY-MM`. */
  month?: string | undefined;
  /** `YYYY-qN` (or `YYYY-QN`). */
  quarter?: string | undefined;
  /** `YYYY-MM-DD`, inclusive. */
  from?: string | undefined;
  /** `YYYY-MM-DD`, inclusive. Defaults to `today` when only `from` is given. */
  to?: string | undefined;
  name?: string | undefined;
  /** Today, `YYYY-MM-DD`, for a range given with `from` alone. */
  today: string;
}

/** A roundup request that cannot be met: a bad date, name or range, or no release in it. */
export class RoundupError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "RoundupError";
  }
}

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH = /^(\d{4})-(\d{2})$/;
const QUARTER = /^(\d{4})-[qQ]([1-4])$/;
/** A folder name: no separator, no leading dot or dash, nothing a shell or a path reads twice. */
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

const pad = (n: number) => String(n).padStart(2, "0");
const lastDay = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/** The date, checked to be a real calendar day. */
function day(text: string, what: string): string {
  const match = DAY.exec(text);
  const [year, month, date] = match ? [Number(match[1]), Number(match[2]), Number(match[3])] : [];
  if (
    year === undefined ||
    month === undefined ||
    date === undefined ||
    month < 1 ||
    month > 12 ||
    date < 1 ||
    date > lastDay(year, month)
  ) {
    throw new RoundupError(`${what} must be a date as YYYY-MM-DD, got ${JSON.stringify(text)}`);
  }
  return text;
}

function monthRange(year: number, month: number): { from: string; to: string } {
  return {
    from: `${year}-${pad(month)}-01`,
    to: `${year}-${pad(month)}-${pad(lastDay(year, month))}`,
  };
}

function quarterRange(year: number, quarter: number): { from: string; to: string } {
  const first = (quarter - 1) * 3 + 1;
  return {
    from: monthRange(year, first).from,
    to: monthRange(year, first + 2).to,
  };
}

/**
 * The period a roundup covers. One of `month`, `quarter`, or `from` (with `to`, else today).
 * The name defaults to `YYYY-MM` for a whole month, `YYYY-qN` for a whole quarter, and
 * `<from>_<to>` for any other range.
 */
export function roundupPeriod(input: RoundupPeriodInput): RoundupPeriod {
  const given = [input.month, input.quarter, input.from].filter((v) => v !== undefined).length;
  if (given !== 1) {
    throw new RoundupError("Give one of --month, --quarter, or --from (with --to)");
  }
  if (input.to !== undefined && input.from === undefined) {
    throw new RoundupError("--to needs --from");
  }
  let range: { from: string; to: string };
  if (input.month !== undefined) {
    const match = MONTH.exec(input.month);
    const month = Number(match?.[2]);
    if (match === null || month < 1 || month > 12) {
      throw new RoundupError(`--month must be YYYY-MM, got ${JSON.stringify(input.month)}`);
    }
    range = monthRange(Number(match[1]), month);
  } else if (input.quarter !== undefined) {
    const match = QUARTER.exec(input.quarter);
    if (match === null) {
      throw new RoundupError(`--quarter must be YYYY-qN, got ${JSON.stringify(input.quarter)}`);
    }
    range = quarterRange(Number(match[1]), Number(match[2]));
  } else {
    range = {
      from: day(input.from as string, "--from"),
      to: day(input.to ?? input.today, "--to"),
    };
    if (range.from > range.to) {
      throw new RoundupError(`The range starts after it ends: ${range.from} to ${range.to}`);
    }
  }
  const named = periodName(range);
  if (input.name !== undefined && !NAME.test(input.name)) {
    throw new RoundupError(
      `--name must be letters, digits, ".", "_" and "-" (at most 64, not starting with "." or "-"), got ${JSON.stringify(input.name)}`,
    );
  }
  return { ...range, name: input.name ?? named.name, label: named.label };
}

/** The default name and the label of a range: a whole month or quarter reads as one. */
function periodName(range: { from: string; to: string }): { name: string; label: string } {
  const [year, month] = range.from.split("-").map(Number) as [number, number];
  const whole = monthRange(year, month);
  if (whole.from === range.from && whole.to === range.to) {
    return { name: `${year}-${pad(month)}`, label: `${MONTHS[month - 1]} ${year}` };
  }
  if ((month - 1) % 3 === 0) {
    const quarter = (month - 1) / 3 + 1;
    const q = quarterRange(year, quarter);
    if (q.from === range.from && q.to === range.to) {
      return { name: `${year}-q${quarter}`, label: `Q${quarter} ${year}` };
    }
  }
  return { name: `${range.from}_${range.to}`, label: `${range.from} to ${range.to}` };
}
