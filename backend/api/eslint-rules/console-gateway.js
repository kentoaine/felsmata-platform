import { normalize } from "node:path";
import { fileURLToPath } from "node:url";

const gatewayFile = fileURLToPath(new URL("../src/upstream-log.ts", import.meta.url));
const testDirectory = fileURLToPath(new URL("../test/", import.meta.url));
const globalObjects = new Set(["globalThis", "global", "window", "self"]);
const loggingModules = new Set(["node:console", "console", "hono/logger"]);
const typeContexts = new Set(["TSTypeQuery", "TSTypeReference", "TSTypeLiteral", "TSInterfaceBody"]);
const typeWrappers = new Set(["TSAsExpression", "TSSatisfiesExpression", "TSNonNullExpression", "TSTypeAssertion"]);
const gatewayCall = [
  "Program > ExportNamedDeclaration > FunctionDeclaration[id.name='logUpstreamStatus']",
  "BlockStatement > ExpressionStatement",
  "CallExpression[optional=false][arguments.length=3][arguments.0.name='service'][arguments.1.name='resource'][arguments.2.name='status']",
  "MemberExpression.callee[computed=false][optional=false][object.name='console'][property.name='error']",
].join(" > ");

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

function memberName(member) {
  return member.computed ? stringValue(member.property) : member.property.name;
}

function accessedProperty(object) {
  const member = object.parent;
  if (member.type === "TSQualifiedName" && member.left === object) return member.right.name;
  if (member.type === "MemberExpression" && member.object === object) return memberName(member);
}

function isOrdinaryGlobalProperty(name) {
  // valueOf はレシーバー自身を返すため、呼び出しもメソッドの取り出しもグローバルの参照として扱う。
  return typeof name === "string" && name !== "console" && name !== "valueOf" && !globalObjects.has(name);
}

export default {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      gateway: "ログは backend/api/src/upstream-log.ts の logUpstreamStatus を通してください。console を許すファイル別の eslint 例外は足さないでください。",
    },
  },
  create(context) {
    const filename = normalize(context.filename);
    const isTest = filename.startsWith(testDirectory);
    const { sourceCode } = context;
    const unresolvedReferences = new Set(sourceCode.scopeManager.globalScope.through.map(ref => ref.identifier));
    const isGlobalReference = node => unresolvedReferences.has(node) || sourceCode.isGlobalReference(node);
    const referenceFor = node => sourceCode.getScope(node).references.find(ref => ref.identifier === node);
    const report = node => context.report({ node, messageId: "gateway" });
    let allowedConsole;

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
      if (method.type !== "MemberExpression" || !isOrdinaryGlobalProperty(memberName(method))) return false;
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
      if (isOrdinaryGlobalProperty(name)) return true;

      const parent = object.parent;
      if (parent.type === "UnaryExpression") return parent.operator === "typeof";
      if (parent.type === "BinaryExpression") return parent.operator === "in" && parent.right === object;
      if (parent.type !== "CallExpression" || parent.arguments[0] !== object) return false;
      const { callee } = parent;
      if (usesGlobalMethodReceiver(callee)) return true;
      if (!isOrdinaryGlobalProperty(stringValue(parent.arguments[1]))) return false;
      if (isTest && isVitestCall(parent, "spyOn")) return true;
      if (callee.type !== "MemberExpression" || callee.object.type !== "Identifier" ||
          callee.object.name !== "Object" || !isGlobalReference(callee.object)) return false;
      const method = memberName(callee);
      const discardsReturnedTarget = method === "defineProperty" && parent.parent.type === "ExpressionStatement";
      return method === "getOwnPropertyDescriptor" || discardsReturnedTarget;
    }

    function checkModuleDeclaration(node) {
      if (node.importKind === "type" || node.exportKind === "type") return;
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
      [gatewayCall](member) {
        if (filename === gatewayFile && !allowedConsole && isGlobalReference(member.object)) {
          allowedConsole = member.object;
        }
      },
      Identifier(node) {
        if (node.name !== "console" && !globalObjects.has(node.name)) return;
        if (!isGlobalReference(node)) return;
        const typeOnly = referenceFor(node)?.isValueReference === false ||
          sourceCode.getAncestors(node).some(parent => typeContexts.has(parent.type) || parent.importKind === "type");
        if (typeOnly) return;
        if (node.name === "console") {
          if (node === allowedConsole) return;
          const target = outerExpression(node);
          const call = target.parent;
          if (isTest && isVitestCall(call, "spyOn") && call.arguments[0] === target) return;
        } else if (isAllowedGlobalUse(node)) {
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
      "ImportDeclaration, ExportNamedDeclaration[source], ExportAllDeclaration": checkModuleDeclaration,
      TSImportEqualsDeclaration(node) {
        if (node.importKind === "type") return;
        const source = node.moduleReference.expression;
        if (loggingModules.has(stringValue(source))) report(source);
        else if (node.id.name === "console") report(node.id);
      },
      ImportExpression(node) {
        if (loggingModules.has(stringValue(node.source))) report(node.source);
      },
      "CallExpression[callee.type='Identifier'][callee.name='require']"(node) {
        const source = node.arguments[0];
        if (loggingModules.has(stringValue(source))) report(source);
      },
    };
  },
};
