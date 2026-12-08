import { describe, it, expect } from "vitest";
import type { SdkSpec } from "../../src/ast/types.js";
import { emitPythonAuthFile } from "../../src/backends/python/auth-emitter.js";
import { emitGoAuthFile } from "../../src/backends/go/auth-emitter.js";
import { GoNameRegistry } from "../../src/backends/go/identifiers.js";
import { emitSwiftAuthFile } from "../../src/backends/swift/auth-emitter.js";
import { SwiftNameRegistry } from "../../src/backends/swift/identifiers.js";

// Platform's GET /api/v1/auth/allowed_auth_methods takes an optional
// `fields[]` array query param. Auth emitters used to put every param in a
// JSON body typed as a string, which sends nothing useful on a GET.
const spec = {
  authOperations: [
    {
      name: "allowed_auth_methods",
      operationId: "get_api_v1_auth_allowed_auth_methods",
      method: "GET",
      path: "/api/v1/auth/allowed_auth_methods",
      summary: "List auth methods",
      deprecated: false,
      pathParams: [],
      queryParams: [
        {
          name: "fields[]",
          wireName: "fields[]",
          type: { kind: "array", items: { kind: "primitive", type: "string" } },
          required: false,
        },
      ],
      returnType: { kind: "object", fields: [] },
      errors: [],
    },
  ],
  schemas: [],
} as unknown as SdkSpec;

describe("auth emitters send query params in the query string", () => {
  it("python", () => {
    const out = emitPythonAuthFile(spec);
    expect(out).toContain("def allowed_auth_methods(self, fields__: list[str] | None = None) -> dict:");
    expect(out).toContain('query["fields[]"] = fields__');
    expect(out).toContain("query=query,");
    expect(out).not.toContain("body");
  });

  it("go", () => {
    const out = emitGoAuthFile("platform", spec, new GoNameRegistry());
    expect(out).toContain("AllowedAuthMethods(ctx context.Context, fields []string)");
    expect(out).toContain('q.Add("fields[]", item)');
    expect(out).toContain("Query: q");
    expect(out).toContain('"net/url"');
    expect(out).not.toContain("Body:");
  });

  it("swift", () => {
    const out = emitSwiftAuthFile(spec, new SwiftNameRegistry());
    expect(out).toMatch(/func allowedAuthMethods\(\w+: \[String\]\? = nil\)/);
    expect(out).toContain('query.append(("fields[]"');
    expect(out).toContain("query: query)");
    expect(out).not.toContain("var body");
  });
});
