import type { SdkSpec, SchemaDef, OperationDef, FieldDef, TypeRef } from "../../ast/types.js";
import { CodeBuilder, generatedHeaderPython } from "../../utils/codegen.js";
import { pythonParameterName, uniquePythonParameterNames } from "./identifiers.js";

/**
 * Generate the AuthClient from auth-tagged operations in the AST.
 *
 * - Methods derive from the operations' actual params, types, and return schemas
 * - AuthTokens fields discovered from x-sdk annotations — no hardcoded fallbacks
 * - Optional params properly typed
 */
export function emitPythonAuthFile(spec: SdkSpec): string {
  const cb = new CodeBuilder("    ");

  const authOps = spec.authOperations ?? [];
  if (authOps.length === 0) return "";

  const tokenFields = discoverTokenFields(authOps, spec.schemas);

  for (const line of generatedHeaderPython().trim().split("\n")) {
    cb.line(line);
  }
  cb.line();
  cb.line("from __future__ import annotations");
  cb.line();
  cb.line("from dataclasses import dataclass");
  cb.line();
  cb.line("from .runtime.http_client import HttpClient, SyncHttpClient");
  cb.line();
  cb.line();

  // AuthTokens — fields from x-sdk annotations
  if (tokenFields.length > 0) {
    cb.line("@dataclass");
    cb.pyBlock("class AuthTokens", () => {
      // All fields optional — API responses may omit fields at runtime
      for (const tf of tokenFields) {
        const pyType = tf.role === "token_expiry" ? "int | None" : "str | None";
        cb.line(`${pythonParameterName(tf.role)}: ${pyType} = None`);
      }
    });
    cb.line();
    cb.line();
  }

  cb.pyBlock("class AsyncAuthClient", () => {
    cb.pyBlock("def __init__(self, http: HttpClient)", () => {
      cb.line("self._http = http");
    });

    for (const op of authOps) {
      cb.line();
      emitAuthMethod(cb, op, tokenFields, spec.schemas);
    }
  });
  cb.line();
  cb.line();

  cb.pyBlock("class AuthClient", () => {
    cb.pyBlock("def __init__(self, http: SyncHttpClient)", () => {
      cb.line("self._http = http");
    });

    for (const op of authOps) {
      cb.line();
      emitSyncAuthMethod(cb, op, tokenFields, spec.schemas);
    }
  });

  return cb.toString();
}

interface TokenFieldInfo {
  role: string;
  required: boolean;
}

export interface AuthParam {
  name: string;
  originalName: string;
  location: "query" | "body" | "path";
  pyType: string;
  required: boolean;
  description?: string;
}

function discoverTokenFields(ops: OperationDef[], schemas: SchemaDef[]): TokenFieldInfo[] {
  const found = new Map<string, TokenFieldInfo>();
  for (const op of ops) {
    for (const field of getResponseFields(op.returnType, schemas)) {
      if (field.sdkRole && !found.has(field.sdkRole)) {
        found.set(field.sdkRole, {
          role: field.sdkRole,
          required: field.required,
        });
      }
    }
  }
  return [...found.values()];
}

function getResponseFields(typeRef: TypeRef, schemas: SchemaDef[]): FieldDef[] {
  if (typeRef.kind === "object") return typeRef.fields;
  if (typeRef.kind === "ref") {
    const schema = schemas.find((s) => s.name === typeRef.schema);
    if (schema) return schema.fields;
  }
  return [];
}

/** Derive auth method name.
 *  Prefers explicit sdkName, falls back to path's last segment.
 *  If the name collides with a parameter name, prefix with the prior segment. */
export function pyAuthMethodName(op: OperationDef): string {
  if (op.sdkName) return pythonParameterName(op.sdkName);

  const segments = op.path.split("/").filter(Boolean);
  const lastSegment = segments[segments.length - 1] ?? op.name;
  const name = pythonParameterName(lastSegment);

  // Check for collision with any input parameter name
  const paramNames = new Set<string>();
  for (const p of op.queryParams) paramNames.add(pythonParameterName(p.name));
  if (op.body?.fields) {
    for (const f of op.body.fields) {
      if (!f.sdkRole) paramNames.add(pythonParameterName(f.name));
    }
  }

  if (paramNames.has(name) && segments.length >= 2) {
    return pythonParameterName(`${segments[segments.length - 2]}_${lastSegment}`);
  }
  return name;
}

function emitAuthMethod(
  cb: CodeBuilder,
  op: OperationDef,
  tokenFields: TokenFieldInfo[],
  schemas: SchemaDef[]
): void {
  const methodName = pyAuthMethodName(op);
  const params = extractPythonAuthInputParams(op);
  const responseFields = getResponseFields(op.returnType, schemas);
  const hasTokenReturn = responseFields.some((field) => Boolean(field.sdkRole));
  const returnType = hasTokenReturn ? "AuthTokens" : "dict";

  // Required params first, then optional
  const requiredParams = params.filter((p) => p.required);
  const optionalParams = params.filter((p) => !p.required);
  const sortedParams = [...requiredParams, ...optionalParams];

  const sig = authSignature(sortedParams);

  const methodParams = sig ? `self, ${sig}` : "self";
  cb.pyBlock(`async def ${methodName}(${methodParams}) -> ${returnType}`, () => {
    emitAuthDocstring(cb, op, sortedParams);

    emitAuthRequestArgs(cb, sortedParams);

    cb.line("data = await self._http.request(");
    cb.indent();
    cb.line(`"${op.path}",`);
    cb.line(`method="${op.method}",`);
    emitAuthRequestKwargs(cb, sortedParams);
    cb.dedent();
    cb.line(")");

    if (hasTokenReturn) {
      // Inline extraction using this operation's specific return type field names
      cb.line("return AuthTokens(");
      cb.indent();
      for (const tf of tokenFields) {
        const field = responseFields.find((f) => f.sdkRole === tf.role);
        if (field) {
          cb.line(`${pythonParameterName(tf.role)}=data.get("${field.name}"),`);
        } else {
          cb.line(`${pythonParameterName(tf.role)}=None,`);
        }
      }
      cb.dedent();
      cb.line(")");
    } else {
      cb.line("return data");
    }
  });
}

function emitSyncAuthMethod(
  cb: CodeBuilder,
  op: OperationDef,
  tokenFields: TokenFieldInfo[],
  schemas: SchemaDef[]
): void {
  const methodName = pyAuthMethodName(op);
  const params = extractPythonAuthInputParams(op);
  const responseFields = getResponseFields(op.returnType, schemas);
  const hasTokenReturn = responseFields.some((field) => Boolean(field.sdkRole));
  const returnType = hasTokenReturn ? "AuthTokens" : "dict";
  const requiredParams = params.filter((p) => p.required);
  const optionalParams = params.filter((p) => !p.required);
  const sortedParams = [...requiredParams, ...optionalParams];
  const sig = authSignature(sortedParams);
  const methodParams = sig ? `self, ${sig}` : "self";

  cb.pyBlock(`def ${methodName}(${methodParams}) -> ${returnType}`, () => {
    emitAuthDocstring(cb, op, sortedParams);

    emitAuthRequestArgs(cb, sortedParams);

    cb.line("data = self._http.request(");
    cb.indent();
    cb.line(`"${op.path}",`);
    cb.line(`method="${op.method}",`);
    emitAuthRequestKwargs(cb, sortedParams);
    cb.dedent();
    cb.line(")");

    if (hasTokenReturn) {
      cb.line("return AuthTokens(");
      cb.indent();
      for (const tf of tokenFields) {
        const field = responseFields.find((f) => f.sdkRole === tf.role);
        if (field) {
          cb.line(`${pythonParameterName(tf.role)}=data.get("${field.name}"),`);
        } else {
          cb.line(`${pythonParameterName(tf.role)}=None,`);
        }
      }
      cb.dedent();
      cb.line(")");
    } else {
      cb.line("return data");
    }
  });
}

export function extractPythonAuthInputParams(op: OperationDef): AuthParam[] {
  const entries: Array<Omit<AuthParam, "name">> = [];

  for (const p of op.queryParams) {
    entries.push({
      originalName: p.wireName ?? p.name,
      location: "query",
      pyType: pyAuthType(p.type),
      required: p.required,
      description: p.description,
    });
  }

  if (op.body?.fields) {
    for (const f of op.body.fields) {
      if (!f.sdkRole) {
        entries.push({
          originalName: f.name,
          location: "body",
          pyType: "str",
          required: f.required,
          description: f.description,
        });
      }
    }
  }

  if (entries.length === 0) {
    for (const p of op.pathParams) {
      entries.push({
        originalName: p.name,
        location: "path",
        pyType: "str",
        required: true,
        description: p.description,
      });
    }
  }

  const names = uniquePythonParameterNames(entries.map((entry) => entry.originalName));
  return entries.map((entry, index) => ({
    ...entry,
    name: names[index]!,
  }));
}

function emitAuthDocstring(
  cb: CodeBuilder,
  op: OperationDef,
  params: AuthParam[]
): void {
  const lines = [op.summary, op.description].flatMap(docLines);
  const args = params.filter((param) => param.description);

  if (args.length > 0) {
    if (lines.length > 0) lines.push("");
    lines.push("Args:");
    for (const arg of args) {
      lines.push(`    ${arg.name}: ${sanitizeComment(arg.description!)}`);
    }
  }

  if (op.returnDescription) {
    if (lines.length > 0) lines.push("");
    lines.push("Returns:");
    lines.push(`    ${sanitizeComment(op.returnDescription)}`);
  }

  if (lines.length === 0) return;

  cb.line('"""');
  for (const line of lines) {
    cb.line(line === "" ? "" : sanitizeDocstringLine(line));
  }
  cb.line('"""');
}

function docLines(text: string | undefined): string[] {
  return (text ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

function sanitizeComment(s: string): string {
  return s.replace(/[^\x20-\x7E]/g, " ").replace(/\s+/g, " ").trim();
}

function sanitizeDocstringLine(line: string): string {
  const leading = line.match(/^ */)?.[0] ?? "";
  const body = line.slice(leading.length);
  return `${leading}${sanitizeComment(body)}`;
}

function authSignature(params: AuthParam[]): string {
  return params
    .map((p) => (p.required ? `${p.name}: ${p.pyType}` : `${p.name}: ${p.pyType} | None = None`))
    .join(", ");
}

/** Build the `query` and `body` dicts, omitting None optionals. Query params
 *  go in the query string; body and fallback path params in the JSON body. */
function emitAuthRequestArgs(cb: CodeBuilder, params: AuthParam[]): void {
  const groups: Array<["query" | "body", AuthParam[]]> = [
    ["query", params.filter((p) => p.location === "query")],
    ["body", params.filter((p) => p.location !== "query")],
  ];
  for (const [target, group] of groups) {
    if (group.length === 0) continue;
    cb.line(`${target}: dict[str, object] = {}`);
    for (const p of group) {
      if (p.required) {
        cb.line(`${target}["${p.originalName}"] = ${p.name}`);
      } else {
        cb.pyBlock(`if ${p.name} is not None`, () => {
          cb.line(`${target}["${p.originalName}"] = ${p.name}`);
        });
      }
    }
    cb.line();
  }
}

function emitAuthRequestKwargs(cb: CodeBuilder, params: AuthParam[]): void {
  if (params.some((p) => p.location !== "query")) cb.line("body=body,");
  if (params.some((p) => p.location === "query")) cb.line("query=query,");
}

/** Python annotation for an auth query param. Builtin generics only: the auth
 *  module imports nothing from typing. */
function pyAuthType(ref: TypeRef): string {
  switch (ref.kind) {
    case "primitive":
      switch (ref.type) {
        case "integer":
          return "int";
        case "float":
          return "float";
        case "boolean":
          return "bool";
        default:
          return "str";
      }
    case "array":
      return `list[${pyAuthType(ref.items)}]`;
    case "optional":
    case "nullable":
      return pyAuthType(ref.inner);
    default:
      return "str";
  }
}
