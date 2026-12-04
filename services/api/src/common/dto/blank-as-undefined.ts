import { Transform } from "class-transformer";

/** An empty or whitespace-only string counts as "not given" (e.g. a blank code field). */
export const BlankAsUndefined = () =>
  Transform(({ value }: { value: unknown }) => (typeof value === "string" && value.trim() === "" ? undefined : value));
