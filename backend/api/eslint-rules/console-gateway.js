import { normalize } from "node:path";
import { fileURLToPath } from "node:url";
import tseslint from "typescript-eslint";

const gatewayFile = fileURLToPath(new URL("../src/upstream-log.ts", import.meta.url));
const sourceDirectory = fileURLToPath(new URL("../src/", import.meta.url));
const testDirectory = fileURLToPath(new URL("../test/", import.meta.url));
const globalObjects = new Set(["globalThis", "global", "window", "self"]);
const globalProperties = new Set([
  "fetch", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "queueMicrotask", "structuredClone",
  "caches", "crypto", "performance", "Response", "Request", "Headers", "URL", "URLSearchParams",
  "AbortController", "AbortSignal", "TextEncoder", "TextDecoder", "btoa", "atob",
]);
const objectStatics = new Set([
  "assign", "create", "defineProperties", "defineProperty", "entries", "freeze", "fromEntries",
  "getOwnPropertyDescriptor", "getOwnPropertyDescriptors", "getOwnPropertyNames", "getOwnPropertySymbols",
  "groupBy", "hasOwn", "is", "isExtensible", "isFrozen", "isSealed", "keys", "preventExtensions",
  "seal", "values",
]);
const restrictedGlobals = new Set(["eval", "Function", "Reflect", "Object"]);
const loggingModules = new Set(["node:console", "console", "hono/logger"]);
const typeContexts = new Set(["TSTypeQuery", "TSTypeReference", "TSTypeLiteral", "TSInterfaceBody"]);
const typeWrappers = new Set(["TSAsExpression", "TSSatisfiesExpression", "TSNonNullExpression", "TSTypeAssertion", "TSInstantiationExpression"]);
const gatewayNames = new Set(["logPlacementFailure", "logUpstreamStatus", "logOauthRequest", "logDayHarness"]);
const gatewayBuiltins = new Set(["Number", "Object", "Array", "String", "JSON", "Math", "undefined"]);
const [placementAlias, placementSignature, errorFieldsAlias, keyList, apnsImport, apnsReasonSignature, upstreamSignature, statusOutput] = tseslint.parser.parseForESLint(`
  type PlacementFailure = "placement_record_failed" | "placement_missed_update_failed";
  function logPlacementFailure(event: PlacementFailure): void { console.warn(event); }
  type ErrorFields = Partial<Record<typeof errorKeys[number] | "reason", unknown>>;
  ["code", "type"] as const;
  import { Errors } from "@fivesheepco/cloudflare-apns2";
  export function apnsReason(value: unknown): string | undefined {
    if (typeof value !== "string" || !/^[A-Za-z0-9_.-]{1,64}$/.test(value)) return undefined;
    const reasons: string[] = [
      ...Object.values(Errors), "UnrelatedKeyIdInToken", "BadEnvironmentKeyIdInToken", "ExpiredToken",
      "NetworkError", "MissingApnsKey",
    ];
    return reasons.includes(value) ? value : undefined;
  }
  function logUpstreamStatus(service: typeof services[number], name: typeof resources[number], status: number, error?: ErrorFields): void {
    if (!services.includes(service) || !Number.isInteger(status)) return;
    const resource = resources.find((known) => known === name) ?? "unknown";
    const identifiers: Partial<Record<keyof ErrorFields, string>> = {};
    if (service === "OpenAI" && resource === "chat_completions") {
      for (const key of errorKeys) {
        const value = error?.[key];
        if (typeof value === "string" && /^[a-zA-Z0-9_.-]+$/.test(value)) identifiers[key] = value.slice(0, 64);
      }
    } else if (service === "APNs" && (resource === "voip_push" || resource === "background_push")) {
      const reason = apnsReason(error?.reason);
      if (reason !== undefined) identifiers.reason = reason;
    }
    const details = Object.keys(identifiers).length ? [identifiers] : [];
    console.error(service, resource, status, ...details);
  }
  console.error(service, resource, status);
`).ast.body;
const detailedUpstreamBody = upstreamSignature.body.body;
const statusOnlyBody = [detailedUpstreamBody[0], detailedUpstreamBody[1], statusOutput];
const [harnessSignature] = tseslint.parser.parseForESLint(`
export function logDayHarness(counts: number[], result: "verified" | "rejected" | "error", jev?: {
  calls: number; sameWork?: number; gate?: "candidate" | "confirm"; dayMode?: number; intervene?: number;
}): void {
  const checks: number[] = [];
  for (const count of counts) {
    if (checks.length === 4 || !Number.isSafeInteger(count) || count < 0) return;
    checks.push(count);
  }
  const outcome = result === "verified" || result === "rejected" ? result : "error";
  const probability = (p?: number) => p !== undefined && Number.isFinite(p) && p >= 0 && p <= 1 ? p : undefined;
  const metrics = jev && {
    calls: jev.calls === 1 ? 1 : 0, sameWork: probability(jev.sameWork), dayMode: probability(jev.dayMode),
    intervene: probability(jev.intervene), gate: jev.gate === "confirm" || jev.gate === "candidate" ? jev.gate : undefined,
  };
  console.log({ event: "day_harness_shadow", checks, outcome, ...(metrics && { jev: metrics }) });
}
`).ast.body;
const oauthSyntax = tseslint.parser.parseForESLint(`
  const oauthRoutes = ["register", "authorize_get", "authorize_post", "token"] as const;
  const oauthResults = ["registered", "page", "approved", "approved_again", "connected", "denied", "issued", "error"] as const;
  const oauthErrors = [
    "slow_down", "invalid_client_metadata", "invalid_redirect_uri", "unknown_client_or_redirect", "invalid_request",
    "unsupported_response_type", "invalid_target", "invalid_scope", "bad_form", "expired", "busy", "bad_code", "locked",
    "invalid_client", "invalid_grant", "unsupported_grant_type", "server_error",
  ] as const;
  const oauthGrantTypes = ["authorization_code", "refresh_token", "other"] as const;
  const oauthClientKinds = ["registered", "document", "unknown"] as const;
  const oauthSchemes = ["basic", "other"] as const;
  const oauthGrantReasons = ["not_found", "reused", "expired", "client_mismatch", "redirect_mismatch", "pkce_mismatch"] as const;
  const oauthFlags = ["client_id_in_form", "authorization_header", "resource_param", "offline_access"] as const;
  const oauthCounts = ["redirect_uris_sent", "redirect_uris_accepted"] as const;

  export type OauthRequestEntry = {
    route: typeof oauthRoutes[number];
    status: number;
    result: typeof oauthResults[number];
    error?: typeof oauthErrors[number];
    grant_type?: typeof oauthGrantTypes[number];
    client_kind?: typeof oauthClientKinds[number];
    authorization_scheme?: typeof oauthSchemes[number];
    invalid_grant_reason?: string;
    client_id_in_form?: boolean;
    authorization_header?: boolean;
    resource_param?: boolean;
    offline_access?: boolean;
    redirect_uris_sent?: number;
    redirect_uris_accepted?: number;
  };

  export function logOauthRequest(entry: OauthRequestEntry): void {
    const { status } = entry;
    if (!Number.isInteger(status) || status < 100 || status > 599) return;
    const word = (allowed: readonly string[], value: unknown): string => allowed.find((known) => known === value) ?? "unknown";
    const record: Record<string, string | number | boolean> = {
      event: "oauth_request", route: word(oauthRoutes, entry.route), status, result: word(oauthResults, entry.result),
    };
    if (entry.error !== undefined) record.error = word(oauthErrors, entry.error);
    if (record.error === "invalid_grant") record.invalid_grant_reason = word(oauthGrantReasons, entry.invalid_grant_reason);
    if (entry.grant_type !== undefined) record.grant_type = word(oauthGrantTypes, entry.grant_type);
    if (entry.client_kind !== undefined) record.client_kind = word(oauthClientKinds, entry.client_kind);
    if (entry.authorization_scheme !== undefined) record.authorization_scheme = word(oauthSchemes, entry.authorization_scheme);
    for (const field of oauthFlags) {
      const value: unknown = entry[field];
      if (value !== undefined) record[field] = value === true;
    }
    for (const field of oauthCounts) {
      const count = entry[field];
      if (count !== undefined && Number.isInteger(count) && count >= 0 && count <= 99) record[field] = count;
    }
    console.log(record);
  }
`, { sourceType: "module" }).ast.body;
const oauthLists = oauthSyntax.filter(statement => statement.type === "VariableDeclaration");
const [oauthAlias, oauthSignature] = oauthSyntax.filter(statement => statement.type === "ExportNamedDeclaration");
const syntaxMetadata = new Set(["parent", "loc", "range", "raw"]);

function isExportedGateway(fn) {
  return fn.type === "FunctionDeclaration" && gatewayNames.has(fn.id?.name) &&
    fn.parent.type === "ExportNamedDeclaration" && fn.parent.parent.type === "Program";
}

function sameSyntax(actual, expected) {
  if (actual === expected) return true;
  if (!actual || !expected || typeof actual !== "object" || typeof expected !== "object") return false;
  if (Array.isArray(expected)) {
    return Array.isArray(actual) && actual.length === expected.length && expected.every((part, i) => sameSyntax(actual[i], part));
  }
  const fields = Object.keys(expected).filter(key => !syntaxMetadata.has(key));
  return Object.keys(actual).filter(key => !syntaxMetadata.has(key)).length === fields.length &&
    fields.every(key => Object.hasOwn(actual, key) && sameSyntax(actual[key], expected[key]));
}

function singleConst(statement, name) {
  if (statement?.type !== "VariableDeclaration" || statement.declare || statement.kind !== "const" || statement.declarations.length !== 1) return;
  const [declaration] = statement.declarations;
  if (declaration.id.type === "Identifier" && declaration.id.name === name) return declaration;
}

function readsOnlyWithin(variable, regions) {
  if (variable?.defs.length !== 1) return false;
  const [definition] = variable.defs;
  return variable.references.every(ref => {
    if (ref.init && ref.identifier === definition.name) return true;
    if (!ref.isReadOnly()) return false;
    if (ref.identifier.parent.type === "TSTypeQuery") return true;
    const [start, end] = ref.identifier.range;
    return regions.some(node => node.range[0] <= start && end <= node.range[1]);
  });
}

function topLevelConstArray(variable) {
  const statement = variable?.defs[0]?.parent;
  const init = singleConst(statement, variable?.name)?.init;
  return statement?.parent.type === "Program" && init?.type === "TSAsExpression" &&
    init.expression.type === "ArrayExpression" && sameSyntax(init.typeAnnotation, keyList.expression.typeAnnotation);
}

function unwrap(node) {
  while (typeWrappers.has(node?.type)) node = node.expression;
  return node;
}

function outerExpression(node) {
  while (typeWrappers.has(node.parent.type) && node.parent.expression === node) node = node.parent;
  return node;
}

function stringValue(expression) {
  const node = unwrap(expression);
  if (node?.type === "Literal" && typeof node.value === "string") return node.value;
  if (node?.type === "TemplateLiteral" && node.expressions.length === 0) return node.quasis[0].value.cooked;
}

function propertyName(key, computed) {
  if (!computed && key.type === "Identifier") return key.name;
  const value = unwrap(key);
  if (value.type === "Literal" && typeof value.value === "number") return String(value.value);
  return stringValue(value);
}

function memberName(member) {
  return propertyName(member.property, member.computed);
}

function destructuredPath(ref) {
  const path = [];
  for (let node = ref.identifier; node.parent; node = node.parent) {
    const parent = node.parent;
    if (parent.type === "Property" && parent.parent.type === "ObjectPattern") {
      path.unshift(propertyName(parent.key, parent.computed));
    } else if (parent.type === "ArrayPattern") {
      path.unshift(node.type === "RestElement" ? undefined : String(parent.elements.indexOf(node)));
    } else if (parent.type === "AssignmentPattern" && parent.right === ref.writeExpr) {
      break;
    } else if (!["ObjectPattern", "AssignmentPattern", "RestElement"].includes(parent.type)) {
      break;
    }
  }
  return path;
}

function accessedProperty(object) {
  const member = object.parent;
  if (member.type === "TSQualifiedName" && member.left === object) return member.right.name;
  if (member.type === "MemberExpression" && member.object === object) return memberName(member);
}

function isWriteTarget(expression) {
  const target = outerExpression(expression);
  const parent = target.parent;
  switch (parent.type) {
    case "ChainExpression":
      return isWriteTarget(parent);
    case "AssignmentExpression":
    case "AssignmentPattern":
    case "ForInStatement":
    case "ForOfStatement":
      return parent.left === target;
    case "ArrayPattern":
    case "RestElement":
    case "UpdateExpression":
      return true;
    case "Property":
      return parent.parent.type === "ObjectPattern" && parent.value === target;
    case "UnaryExpression":
      return parent.operator === "delete";
    default:
      return false;
  }
}

export default {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      gateway: "ログは backend/api/src/upstream-log.ts の logUpstreamStatus、logPlacementFailure、logOauthRequest、logDayHarness を通してください。console を許すファイル別の eslint 例外は足さないでください。",
    },
  },
  create(context) {
    const filename = normalize(context.filename);
    const isTest = filename.startsWith(testDirectory);
    const restrictModuleLoader = isTest || filename.startsWith(sourceDirectory);
    const { sourceCode } = context;
    const unresolvedReferences = new Set(sourceCode.scopeManager.globalScope.through.map(ref => ref.identifier));
    const isGlobalReference = node => unresolvedReferences.has(node) || sourceCode.isGlobalReference(node);
    const referenceFor = node => sourceCode.getScope(node).references.find(ref => ref.identifier === node);
    const inTypeContext = node => sourceCode.getAncestors(node).some(parent => typeContexts.has(parent.type) || parent.importKind === "type");
    const allowedConsoles = new Set();
    const rejectedUpstream = new Set();

    function report(node) {
      if (rejectedUpstream.size && sourceCode.getAncestors(node).some(ancestor => rejectedUpstream.has(ancestor))) return;
      context.report({ node, messageId: "gateway" });
    }

    function checkGatewayDeclarations() {
      if (filename !== gatewayFile) return;
      const variables = sourceCode.scopeManager.scopes.flatMap(scope => scope.variables)
        .filter(variable => variable.defs.length > 0);
      for (const name of gatewayNames) {
        const bindings = variables.filter(variable => variable.name === name);
        if (bindings.length === 0) continue;
        const [binding] = bindings;
        const [definition] = binding.defs;
        const fn = definition.node;
        if (bindings.length !== 1 || binding.defs.length !== 1 || definition.type !== "FunctionName" ||
            definition.name !== fn.id || !isExportedGateway(fn)) {
          report(definition.name);
          continue;
        }
        const checks = {
          logUpstreamStatus: checkedUpstreamConsole,
          logPlacementFailure: checkedPlacementConsole,
          logOauthRequest: checkedOauthConsole,
          logDayHarness: checkedHarnessConsole,
        };
        const output = checks[name](fn);
        if (output && isGlobalReference(output)) {
          allowedConsoles.add(output);
        } else if (name !== "logPlacementFailure") {
          report(fn.body);
          rejectedUpstream.add(fn);
        }
      }
      for (const variable of variables) {
        if (gatewayBuiltins.has(variable.name)) report(variable.defs[0].name);
      }
    }

    function hasTopLevelType(parameter, expected) {
      const binding = referenceFor(parameter.typeAnnotation.typeAnnotation.typeName)?.resolved;
      const declaration = binding?.defs[0]?.node;
      return binding?.defs.length === 1 && declaration.parent.type === "Program" && sameSyntax(declaration, expected);
    }

    function checkedUpstreamConsole(fn) {
      const arity = fn.params.length;
      const body = fn.body.body;
      if ((arity !== 3 && arity !== 4) || fn.typeParameters ||
          !sameSyntax(fn.params, upstreamSignature.params.slice(0, arity)) ||
          !sameSyntax(body, arity === 3 ? statusOnlyBody : detailedUpstreamBody)) return;
      if (sourceCode.scopeManager.scopes.some(scope => scope.references.some(ref => ref.identifier.name === "eval"))) return;

      const [guard, lookup] = body;
      const resourceLookup = lookup.declarations[0].init.left;
      const [services, resources] = fn.params.slice(0, 2).map(param =>
        referenceFor(param.typeAnnotation.typeAnnotation.objectType.exprName)?.resolved);
      if (!isGlobalReference(guard.test.right.argument.callee.object) || !topLevelConstArray(services) || !topLevelConstArray(resources) ||
          referenceFor(resourceLookup.callee.object)?.resolved !== resources ||
          referenceFor(guard.test.left.argument.callee.object)?.resolved !== services ||
          !readsOnlyWithin(services, [guard]) || !readsOnlyWithin(resources, [lookup])) return;

      const keys = sourceCode.getScope(fn).upper.set.get("errorKeys");
      if (keys && (!topLevelConstArray(keys) || !sameSyntax(keys.defs[0].node.init, keyList.expression))) return;
      if (arity === 4) {
        const loopKeys = body[3].consequent.body[0].right;
        const reasonCall = body[3].alternate.consequent.body[0].declarations[0].init;
        const reason = referenceFor(reasonCall.callee)?.resolved;
        const declaration = reason?.defs[0]?.node.parent;
        const errors = sourceCode.getScope(fn).upper.set.get("Errors");
        const objectKeys = body[4].declarations[0].init.test.object.callee;
        if (!hasTopLevelType(fn.params[3], errorFieldsAlias) || !isGlobalReference(objectKeys.object) ||
            referenceFor(loopKeys)?.resolved !== keys || !readsOnlyWithin(keys, [loopKeys]) ||
            !sameSyntax(declaration, apnsReasonSignature) || !readsOnlyWithin(reason, [reasonCall]) ||
            !sameSyntax(errors?.defs[0]?.parent, apnsImport) || !readsOnlyWithin(errors, [declaration])) return;
      } else if (keys && !readsOnlyWithin(keys, [])) return;
      return body.at(-1).expression.callee.object;
    }

    function checkedPlacementConsole(fn) {
      if (!sameSyntax(fn.params, placementSignature.params)) return;
      const output = fn.body.body.find(statement => sameSyntax(statement, placementSignature.body.body[0]));
      if (!output) return;
      const call = output.expression;
      const [parameter] = fn.params;
      const event = referenceFor(call.arguments[0])?.resolved;
      if (hasTopLevelType(parameter, placementAlias) && event?.defs.length === 1 &&
          event.defs[0].type === "Parameter" && event.defs[0].name === parameter &&
          event.references.every(ref => ref.isReadOnly())) {
        return call.callee.object;
      }
    }

    function checkedHarnessConsole(fn) {
      if (!sameSyntax(fn, harnessSignature.declaration)) return;
      return fn.body.body.at(-1).expression.callee.object;
    }

    function checkedOauthConsole(fn) {
      if (!sameSyntax(fn, oauthSignature.declaration)) return;
      const alias = referenceFor(fn.params[0].typeAnnotation.typeAnnotation.typeName)?.resolved;
      const exported = alias?.defs[0]?.node.parent;
      if (alias?.defs.length !== 1 || exported?.parent.type !== "Program" || !sameSyntax(exported, oauthAlias)) return;

      const bindings = sourceCode.getScope(fn).upper.set;
      for (const expected of oauthLists) {
        const name = expected.declarations[0].id.name;
        const list = bindings.get(name);
        if (!topLevelConstArray(list) || !sameSyntax(list.defs[0].parent, expected) || !readsOnlyWithin(list, [fn])) return;
      }
      return fn.body.body.at(-1).expression.callee.object;
    }

    function isVitestCall(call, name) {
      if (call.type !== "CallExpression") return false;
      const method = call.callee;
      if (method.type !== "MemberExpression" || method.computed || method.property.name !== name) return false;

      const receiver = method.object;
      const namespaceVi = receiver.type === "MemberExpression" && !receiver.computed && receiver.property.name === "vi";
      const id = namespaceVi ? receiver.object : receiver;
      if (id.type !== "Identifier") return false;
      if (!namespaceVi && id.name === "vi" && isGlobalReference(id)) return true;

      const binding = referenceFor(id)?.resolved?.defs[0];
      if (binding?.parent?.source?.value !== "vitest" || binding.parent.importKind === "type") return false;
      const specifier = binding.node;
      if (specifier.type === "ImportNamespaceSpecifier") return namespaceVi;
      return !namespaceVi && specifier.type === "ImportSpecifier" && specifier.importKind !== "type" && specifier.imported.name === "vi";
    }

    function usesGlobalMethodReceiver(callee) {
      if (callee.type !== "MemberExpression" || !["bind", "call", "apply"].includes(memberName(callee))) return false;
      const method = unwrap(callee.object);
      if (method.type !== "MemberExpression" || !globalProperties.has(memberName(method))) return false;
      let owner = unwrap(method.object);
      while (owner.type === "MemberExpression" && globalObjects.has(memberName(owner))) owner = unwrap(owner.object);
      return owner.type === "Identifier" && globalObjects.has(owner.name) && isGlobalReference(owner);
    }

    function isAllowedGlobalUse(node) {
      let object = outerExpression(node);
      let name = accessedProperty(object);
      while (globalObjects.has(name)) {
        object = outerExpression(object.parent);
        name = accessedProperty(object);
      }
      const parent = object.parent;
      const reportedByMemberVisitor = parent.type === "MemberExpression" && name === "console";
      if (reportedByMemberVisitor) return true;
      if (globalProperties.has(name)) return !isWriteTarget(parent);
      if (parent.type === "UnaryExpression") return parent.operator === "typeof";
      if (parent.type === "BinaryExpression") return parent.operator === "in" && parent.right === object;
      if (parent.type !== "CallExpression" || parent.arguments[0] !== object) return false;
      return usesGlobalMethodReceiver(parent.callee) ||
        (isTest && isVitestCall(parent, "spyOn") && globalProperties.has(stringValue(parent.arguments[1])));
    }

    function isAllowedObjectUse(node) {
      const object = outerExpression(node);
      const parent = object.parent;
      return objectStatics.has(accessedProperty(object)) ||
        ((parent.type === "CallExpression" || parent.type === "NewExpression") && parent.callee === object);
    }

    function hasGlobalOrigin(expression, path = [], seen = new Set()) {
      const node = unwrap(expression);
      if (!node) return false;
      const follow = (source, properties = path) => hasGlobalOrigin(source, properties, seen);
      switch (node.type) {
        case "Identifier": {
          if (globalObjects.has(node.name) && isGlobalReference(node)) return true;
          const binding = referenceFor(node)?.resolved;
          if (!binding || seen.has(binding)) return false;
          const visited = new Set(seen).add(binding);
          return binding.references.some(ref => ref.writeExpr &&
            hasGlobalOrigin(ref.writeExpr, [...destructuredPath(ref), ...path], visited));
        }
        case "MemberExpression":
          return follow(node.object, [memberName(node), ...path]);
        case "ObjectExpression": {
          const [name, ...rest] = path;
          return node.properties.some(prop => {
            if (prop.type === "SpreadElement") return follow(prop.argument);
            const key = propertyName(prop.key, prop.computed);
            return (name === undefined || key === undefined || name === key) && follow(prop.value, rest);
          });
        }
        case "ArrayExpression": {
          const [name, ...rest] = path;
          const spread = node.elements.some(element => element?.type === "SpreadElement");
          return node.elements.some((element, i) => element?.type === "SpreadElement"
            ? follow(element.argument, [undefined, ...rest])
            : (spread || name === undefined || name === String(i)) && follow(element, rest));
        }
        case "ChainExpression":
          return follow(node.expression);
        case "AwaitExpression":
          return follow(node.argument);
        case "CallExpression":
        case "NewExpression":
          return follow(node.callee, []);
        case "ConditionalExpression":
          return follow(node.consequent) || follow(node.alternate);
        case "LogicalExpression":
          return follow(node.left) || follow(node.right);
        case "SequenceExpression":
          return follow(node.expressions.at(-1));
        case "AssignmentExpression":
          return follow(node.right);
        default:
          return false;
      }
    }

    const reportedAccesses = new Set();
    function reportAccess(node) {
      let access = outerExpression(node);
      while ((access.parent.type === "MemberExpression" && access.parent.object === access) ||
             access.parent.type === "ChainExpression") {
        access = outerExpression(access.parent);
      }
      const operation = ["CallExpression", "NewExpression"].includes(access.parent.type) ? access.parent : access;
      if (!reportedAccesses.has(operation)) {
        reportedAccesses.add(operation);
        report(node);
      }
    }

    function isRestrictedLoaderModule(name) {
      return restrictModuleLoader && (name === "node:module" || name === "module");
    }

    function checkLoadedModule(source, call) {
      const name = stringValue(source);
      if (typeof name !== "string" || loggingModules.has(name) || isRestrictedLoaderModule(name)) report(source ?? call);
    }

    function checkModuleDeclaration(node) {
      if (isRestrictedLoaderModule(node.source.value)) {
        report(node.source);
        return;
      }
      if (node.type === "TSImportType" || node.importKind === "type" || node.exportKind === "type") return;
      const valueSpecifiers = (node.specifiers ?? []).filter(s => s.importKind !== "type" && s.exportKind !== "type");
      if (node.specifiers?.length && valueSpecifiers.length === 0) return;
      if (loggingModules.has(node.source?.value)) {
        report(node.source);
      } else if (node.type === "ImportDeclaration") {
        for (const specifier of valueSpecifiers) {
          if (specifier.local.name === "console") report(specifier.local);
        }
      }
    }

    return {
      Program: checkGatewayDeclarations,
      MemberExpression(node) {
        const name = memberName(node);
        if ((name === "console" || (node.computed && name === undefined && hasGlobalOrigin(node.object))) &&
            !inTypeContext(node)) reportAccess(node);
      },
      "ObjectPattern > Property"(node) {
        if (propertyName(node.key, node.computed) === "console" && !inTypeContext(node)) report(node.key);
      },
      Identifier(node) {
        if (node.name !== "console" && !globalObjects.has(node.name) && !restrictedGlobals.has(node.name)) return;
        if (!isGlobalReference(node)) return;
        const typeOnly = referenceFor(node)?.isValueReference === false || inTypeContext(node);
        if (typeOnly) return;
        if (node.name === "console") {
          if (allowedConsoles.has(node)) return;
          const target = outerExpression(node);
          const call = target.parent;
          if (isTest && isVitestCall(call, "spyOn") && call.arguments[0] === target) return;
        } else {
          if (node.name === "Object" && isAllowedObjectUse(node)) return;
          if (globalObjects.has(node.name) && isAllowedGlobalUse(node)) return;
          reportAccess(node);
          return;
        }
        report(node);
      },
      VariableDeclarator(node) {
        if (sourceCode.getDeclaredVariables(node).some(variable => variable.name === "console")) report(node.id);
      },
      ":matches(FunctionDeclaration, FunctionExpression, TSDeclareFunction, ClassDeclaration, ClassExpression, TSModuleDeclaration, TSEnumDeclaration)[id.name='console']"(node) {
        report(node.id);
      },
      "ImportDeclaration, ExportNamedDeclaration[source], ExportAllDeclaration, TSImportType": checkModuleDeclaration,
      TSImportEqualsDeclaration(node) {
        const source = node.moduleReference.expression;
        const name = stringValue(source);
        if (isRestrictedLoaderModule(name) || (node.importKind !== "type" && loggingModules.has(name))) report(source);
        else if (node.importKind !== "type" && node.id.name === "console") report(node.id);
      },
      ImportExpression(node) {
        checkLoadedModule(node.source, node);
      },
      "Identifier[name='require']"(node) {
        const callee = outerExpression(node);
        const call = callee.parent;
        if (call.type === "CallExpression" && call.callee === callee) {
          checkLoadedModule(call.arguments[0], call);
        } else if (isGlobalReference(node) && !inTypeContext(node)) {
          report(node);
        }
      },
    };
  },
};
