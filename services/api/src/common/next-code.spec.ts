import { codeOrNext, nextCode } from "./next-code";

// A stand-in for a Prisma delegate: returns the given codes that match
// the startsWith filter nextCode asks for.
const model = (codes: string[]) => ({
  findMany: ({ where }: { where: { code: { startsWith: string } } }) =>
    Promise.resolve(codes.filter((c) => c.startsWith(where.code.startsWith)).map((code) => ({ code }))),
});

describe("nextCode", () => {
  it("starts at 001", async () => {
    expect(await nextCode(model([]), { organizationId: "o" }, "SUB")).toBe("SUB-001");
  });

  it("continues after the highest number, ignoring gaps and other formats", async () => {
    const codes = ["SUB-001", "SUB-007", "SUB-003", "MATH", "SUB-X1", "SUBJ-099"];
    expect(await nextCode(model(codes), {}, "SUB")).toBe("SUB-008");
  });

  it("grows past three digits", async () => {
    expect(await nextCode(model(["RM-999"]), {}, "RM")).toBe("RM-1000");
  });
});

describe("codeOrNext", () => {
  it("keeps a typed code", async () => {
    expect(await codeOrNext("  SCI ", model(["BK-001"]), {}, "BK")).toBe("SCI");
  });

  it("numbers a blank or missing code", async () => {
    expect(await codeOrNext("", model(["BK-001"]), {}, "BK")).toBe("BK-002");
    expect(await codeOrNext(undefined, model([]), {}, "BK")).toBe("BK-001");
  });
});
