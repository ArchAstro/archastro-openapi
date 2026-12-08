import { describe, it, expect } from "vitest";
import { parseOpenApiSpec } from "../../src/frontend/index.js";
import { generatePython } from "../../src/backends/python/index.js";
import { generateSwift } from "../../src/backends/swift/index.js";
import { generateGo } from "../../src/backends/go/index.js";

// A nullable inline object response, shaped like Platform's
// GET /api/v1/tasks/{task}/lease ("lease summary, or null"). The shape
// classifier looks through nullability, so every backend's inline-response
// collection must too, or the emitter asks for a type name nobody claimed.
const spec = parseOpenApiSpec(
  {
    openapi: "3.0.0",
    info: { title: "test", version: "1.0.0" },
    paths: {
      "/api/v1/widgets/{widget}/lease": {
        get: {
          operationId: "get_api_v1_widgets__widget_lease",
          summary: "Get a widget's lease",
          parameters: [
            { name: "widget", in: "path", required: true, schema: { type: "string" } },
          ],
          responses: {
            "200": {
              description: "Lease summary, or null.",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    nullable: true,
                    properties: {
                      holder: { type: "string" },
                      expires_at: { type: "string", format: "date-time" },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    components: { schemas: {} },
  },
  {
    name: "archastro-platform",
    version: "0.1.0",
    baseUrl: "https://platform.archastro.ai",
    apiBase: "/api",
    defaultVersion: "v1",
  }
);

function allText(files: Record<string, string>): string {
  return Object.values(files).join("\n");
}

describe("nullable inline object responses", () => {
  it("python hoists a model and returns it as optional", () => {
    const out = allText(generatePython(spec, { outDir: "sdk" }));
    expect(out).toMatch(/class \w*LeaseResponse\(BaseModel\):/);
    expect(out).toMatch(/def \w+\(self, widget: str[^)]*\) -> Optional\[\w*LeaseResponse\]:/);
  });

  it("swift emits a struct and returns it as optional", () => {
    const out = allText(generateSwift(spec, { outDir: "sdk" }));
    expect(out).toMatch(/struct \w*LeaseResponse\b/);
    expect(out).toMatch(/async throws -> \w*LeaseResponse\?/);
  });

  it("go emits a struct for the response", () => {
    const out = allText(generateGo(spec, { outDir: "sdk" }));
    expect(out).toMatch(/type \w*LeaseResponse struct/);
  });
});
