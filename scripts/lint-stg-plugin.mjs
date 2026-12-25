const OBSOLETE_HEADERS = new Set(["pragma"]);
const RESTRICTED_SECURITY_HEADERS = new Set([
  "x-content-type-options",
  "x-frame-options",
  "referrer-policy",
  "permissions-policy",
  "content-security-policy",
]);

const SHARED_PRICING_HELPERS = new Set([
  "parseJsonField",
  "parseJson",
  "backfillCardCeilings",
  "hydrateRateCard",
  "hydrateModifierMatch",
  "orgOverridePriority",
  "resolveNativeSupplierCurrency",
]);

const MESSAGE_SNIFF_METHODS = new Set([
  "includes",
  "startsWith",
  "endsWith",
  "indexOf",
  "match",
  "search",
]);

const HAN_CHAR_RE = /[\u4e00-\u9fff]/;
const CJK_REGEX_SOURCE_RE = /\\u4e00|\\u3400|\\u\{4e00\}|\\p\{(?:Script=)?Han\}|\u4e00-\u9fff/i;

function normalizeFilename(context) {
  const raw =
    typeof context.physicalFilename === "string" && context.physicalFilename
      ? context.physicalFilename
      : typeof context.filename === "string"
        ? context.filename
        : typeof context.getFilename === "function"
          ? context.getFilename()
          : "";
  return raw.replaceAll("\\", "/");
}

function isTestFile(filename) {
  return (
    filename.includes("/__test__/") ||
    filename.includes("/tests/") ||
    /\.test\.[cm]?[jt]sx?$/.test(filename)
  );
}

function isGeneratedFile(filename) {
  return filename.endsWith("/routeTree.gen.ts") || filename.includes("/components/ui/");
}

function isBackendAppFile(filename) {
  return /\/apps\/(?:console-api|gateway|worker)\/src\//.test(filename);
}

function isBackendCodeFile(filename) {
  if (filename.includes("/packages/console-ui/")) return false;
  return isBackendAppFile(filename) || /\/packages\/[^/]+\/src\//.test(filename);
}

function isFrontendAppFile(filename) {
  return (
    /\/apps\/front-(?:admin|client)\/src\//.test(filename) ||
    /\/packages\/console-ui\/src\//.test(filename)
  );
}

function getStaticString(node) {
  if (!node) return null;
  if (node.type === "Literal" && typeof node.value === "string") {
    return node.value;
  }
  if (
    node.type === "TemplateLiteral" &&
    node.expressions.length === 0 &&
    node.quasis.length === 1
  ) {
    return node.quasis[0].value.cooked ?? node.quasis[0].value.raw;
  }
  return null;
}

function getPropertyKeyName(node) {
  if (!node) return null;
  if (node.type === "Identifier") return node.name;
  return getStaticString(node);
}

function unwrapChain(node) {
  let current = node;
  while (
    current &&
    (current.type === "ChainExpression" ||
      current.type === "TSNonNullExpression" ||
      current.type === "TSAsExpression")
  ) {
    current = current.expression;
  }
  return current;
}

function endsWithMessageAccess(node) {
  let current = unwrapChain(node);
  while (current) {
    if (current.type === "CallExpression") {
      const callee = unwrapChain(current.callee);
      if (
        callee &&
        callee.type === "MemberExpression" &&
        !callee.computed &&
        callee.property.type === "Identifier" &&
        (callee.property.name === "toLowerCase" ||
          callee.property.name === "toUpperCase" ||
          callee.property.name === "trim")
      ) {
        current = unwrapChain(callee.object);
        continue;
      }
      return false;
    }
    if (
      current.type === "MemberExpression" &&
      !current.computed &&
      current.property.type === "Identifier"
    ) {
      return current.property.name === "message";
    }
    return false;
  }
  return false;
}

const noCommentsRule = {
  meta: {
    type: "problem",
    docs: {
      description: "Disallow code comments in source files per AGENTS.md",
    },
    schema: [],
  },
  create(context) {
    const filename = normalizeFilename(context);
    if (isGeneratedFile(filename)) return {};
    return {
      Program() {
        const sourceCode = context.sourceCode ?? context.getSourceCode?.();
        if (!sourceCode || typeof sourceCode.getAllComments !== "function") return;
        for (const comment of sourceCode.getAllComments()) {
          if (comment.type === "Shebang") continue;
          if (comment.type === "Line" && typeof comment.value === "string") {
            if (comment.value.startsWith("/") || comment.value.startsWith("!")) continue;
          }
          context.report({
            loc: comment.loc,
            message:
              "Code comments are disallowed by AGENTS.md; express intent through clear naming and structure.",
          });
        }
      },
    };
  },
};

const noDirectSecurityHeadersRule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow obsolete Pragma header and require shared applyApiSecurityHeaders for security headers",
    },
    schema: [],
  },
  create(context) {
    const filename = normalizeFilename(context);
    if (isTestFile(filename)) return {};
    const checkBackendSecurityHeaders =
      isBackendCodeFile(filename) &&
      !filename.endsWith("/packages/runtime/src/http-security.ts") &&
      !filename.endsWith("/apps/gateway/src/inference/attempt/response/stream-relay.ts");

    function checkHeaderName(node, rawName) {
      if (typeof rawName !== "string") return;
      const lower = rawName.trim().toLowerCase();
      if (OBSOLETE_HEADERS.has(lower)) {
        context.report({
          node,
          message:
            "Obsolete HTTP/1.0 header 'Pragma' is disallowed; rely on 'Cache-Control: no-store' via applyApiSecurityHeaders.",
        });
        return;
      }
      if (checkBackendSecurityHeaders && RESTRICTED_SECURITY_HEADERS.has(lower)) {
        context.report({
          node,
          message: `Do not set security header '${lower}' directly; use applyApiSecurityHeaders from @gateway/runtime.`,
        });
      }
    }

    return {
      CallExpression(node) {
        const callee = unwrapChain(node.callee);
        if (!callee || callee.type !== "MemberExpression" || callee.computed) return;
        const propName = callee.property.type === "Identifier" ? callee.property.name : null;
        if (propName !== "set" && propName !== "append" && propName !== "header") return;
        const headerArg = getStaticString(node.arguments[0]);
        if (headerArg) checkHeaderName(node.arguments[0], headerArg);
      },
      Property(node) {
        if (node.computed) return;
        const keyName = getPropertyKeyName(node.key);
        if (keyName) checkHeaderName(node.key, keyName);
      },
    };
  },
};

const noCjkLocaleRegexRule = {
  meta: {
    type: "problem",
    docs: {
      description: "Disallow CJK regex heuristics for locale detection in backend code",
    },
    schema: [],
  },
  create(context) {
    const filename = normalizeFilename(context);
    if (isTestFile(filename) || !isBackendCodeFile(filename)) return {};

    function checkPattern(node, pattern) {
      if (typeof pattern === "string" && CJK_REGEX_SOURCE_RE.test(pattern)) {
        context.report({
          node,
          message:
            "Do not infer locale via CJK regex heuristics in backend code; store neutral entity data and localize in the frontend.",
        });
      }
    }

    return {
      Literal(node) {
        if (node.regex && typeof node.regex.pattern === "string") {
          checkPattern(node, node.regex.pattern);
        }
      },
      NewExpression(node) {
        if (node.callee.type === "Identifier" && node.callee.name === "RegExp") {
          checkPattern(node, getStaticString(node.arguments[0]));
        }
      },
      CallExpression(node) {
        if (node.callee.type === "Identifier" && node.callee.name === "RegExp") {
          checkPattern(node, getStaticString(node.arguments[0]));
        }
      },
    };
  },
};

const noBackendCjkLiteralRule = {
  meta: {
    type: "problem",
    docs: {
      description: "Disallow hardcoded CJK presentation strings in backend application source",
    },
    schema: [],
  },
  create(context) {
    const filename = normalizeFilename(context);
    if (isTestFile(filename) || !isBackendAppFile(filename)) return {};
    return {
      Literal(node) {
        if (typeof node.value === "string" && HAN_CHAR_RE.test(node.value)) {
          context.report({
            node,
            message:
              "Do not hardcode CJK UI copy in backend services; return structured error/status codes and localize in the frontend.",
          });
        }
      },
      TemplateElement(node) {
        const text = node.value?.cooked ?? node.value?.raw ?? "";
        if (typeof text === "string" && HAN_CHAR_RE.test(text)) {
          context.report({
            node,
            message:
              "Do not hardcode CJK UI copy in backend services; return structured error/status codes and localize in the frontend.",
          });
        }
      },
    };
  },
};

const noDuplicateSharedHelpersRule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow redefining consolidated @gateway/kernel pricing hydration and JSON helpers outside packages/kernel",
    },
    schema: [],
  },
  create(context) {
    const filename = normalizeFilename(context);
    if (isTestFile(filename) || filename.endsWith("/packages/kernel/src/pricing/hydration.ts")) {
      return {};
    }

    function reportDuplicate(node, name) {
      if (!SHARED_PRICING_HELPERS.has(name)) return;
      context.report({
        node,
        message: `Do not reimplement shared helper '${name}'; import it from @gateway/kernel.`,
      });
    }

    return {
      FunctionDeclaration(node) {
        if (node.id && node.id.type === "Identifier") {
          reportDuplicate(node.id, node.id.name);
        }
      },
      VariableDeclarator(node) {
        if (
          node.id &&
          node.id.type === "Identifier" &&
          node.init &&
          (node.init.type === "ArrowFunctionExpression" || node.init.type === "FunctionExpression")
        ) {
          reportDuplicate(node.id, node.id.name);
        }
      },
    };
  },
};

const noErrorMessageSniffingRule = {
  meta: {
    type: "problem",
    docs: {
      description: "Disallow sniffing backend error.message strings in frontend code",
    },
    schema: [],
  },
  create(context) {
    const filename = normalizeFilename(context);
    if (isTestFile(filename) || !isFrontendAppFile(filename)) return {};
    return {
      CallExpression(node) {
        const callee = unwrapChain(node.callee);
        if (!callee || callee.type !== "MemberExpression" || callee.computed) return;
        const methodName = callee.property.type === "Identifier" ? callee.property.name : null;
        if (!methodName) return;
        if (MESSAGE_SNIFF_METHODS.has(methodName) && endsWithMessageAccess(callee.object)) {
          context.report({
            node,
            message:
              "Do not sniff backend error.message text in frontend logic; branch on structured error.code instead.",
          });
          return;
        }
        if (
          methodName === "test" &&
          node.arguments.length > 0 &&
          endsWithMessageAccess(node.arguments[0])
        ) {
          context.report({
            node,
            message:
              "Do not test regexes against backend error.message in frontend logic; branch on structured error.code instead.",
          });
        }
      },
    };
  },
};

const plugin = {
  meta: {
    name: "stg",
  },
  rules: {
    "no-comments": noCommentsRule,
    "no-direct-security-headers": noDirectSecurityHeadersRule,
    "no-cjk-locale-regex": noCjkLocaleRegexRule,
    "no-backend-cjk-literal": noBackendCjkLiteralRule,
    "no-duplicate-shared-helpers": noDuplicateSharedHelpersRule,
    "no-error-message-sniffing": noErrorMessageSniffingRule,
  },
};

export default plugin;
