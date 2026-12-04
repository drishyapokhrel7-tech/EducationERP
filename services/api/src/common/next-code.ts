// Codes (subject, program, section, fee category, room, ...) are numbered
// by the system so nobody has to invent and keep track of them: a short
// prefix per kind of record and the next free number within the code's
// uniqueness scope, e.g. "SUB-001", "SUB-002". Same idea as student and
// employee codes ("STU-0001"), but these can still be typed by hand when
// a school already has its own codes: a given code always wins.

/** The `findMany` of a Prisma model delegate that has a `code` column. */
interface CodedModel {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  findMany(args: any): Promise<{ code: string }[]>;
}

/**
 * Next free `${prefix}-NNN` among the rows matching `scope` (the fields of
 * the model's @@unique([..., code])). Hand-typed codes in other formats are
 * ignored; numbering continues after the highest one in this format, so a
 * deleted row's number is not handed out again.
 */
export async function nextCode(model: CodedModel, scope: Record<string, unknown>, prefix: string): Promise<string> {
  const rows = await model.findMany({
    where: { ...scope, code: { startsWith: `${prefix}-` } },
    select: { code: true },
  });
  let max = 0;
  for (const { code } of rows) {
    const match = /^\d+$/.exec(code.slice(prefix.length + 1));
    if (match) max = Math.max(max, Number(match[0]));
  }
  return `${prefix}-${String(max + 1).padStart(3, "0")}`;
}

/** The code the user typed, or the next automatic one. */
export async function codeOrNext(
  given: string | undefined | null,
  model: CodedModel,
  scope: Record<string, unknown>,
  prefix: string,
): Promise<string> {
  const typed = given?.trim();
  return typed ? typed : nextCode(model, scope, prefix);
}
