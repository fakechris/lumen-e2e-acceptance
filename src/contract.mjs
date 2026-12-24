/**
 * Contract Layer (v2): Freezes acceptance scope before scenario authoring or browser execution.
 * Enforces the 16-dimension policy table, 30-item anti-omission checklist, and SHA-256 contract hash.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";

export const DIMENSION_POLICIES = {
  happy: {
    id: "happy",
    whenRequired: "Every must requirement",
    proof: "Real user interaction on primary path + concrete dom or net assertion",
    mandatoryForAllMust: true,
  },
  integrity: {
    id: "integrity",
    whenRequired: "Every acceptance scenario",
    proof: "Zero unexpected console errors, uncaught pageerrors, or failed network requests across run",
    mandatoryGlobal: true,
  },
  negative: {
    id: "negative",
    whenRequired: "Inputs, forms, toggles, destructive actions, or validation rules",
    proof: "Invalid/conflicting input produces error/guard UI and preserves prior valid state",
    keywords: ["input", "form", "draft", "edit", "submit", "toggle", "invalid", "required", "disabled", "hidden", "输入", "表单", "草稿", "校验", "覆盖", "拒绝", "必选", "必填", "禁用", "隐藏", "非法", "阻止"],
  },
  empty: {
    id: "empty",
    whenRequired: "Lists, tables, feeds, search results, or collections",
    proof: "Empty seed renders explicit empty-state copy with zero runtime errors",
    keywords: ["list", "table", "panel", "feed", "search", "items", "history", "filter", "列表", "表格", "记录", "历史", "面板", "搜索", "筛选", "清单"],
  },
  error: {
    id: "error",
    whenRequired: "Async calls, remote APIs, background jobs, or external providers",
    proof: "HTTP 4xx/5xx, timeout, or failed job renders truthful error state and recovery path",
    keywords: ["error", "fail", "timeout", "retry", "api", "fetch", "run", "job", "失败", "错误", "超时", "重试", "接口", "异常", "报错", "拦截"],
  },
  boundary: {
    id: "boundary",
    whenRequired: "Lengths, counts, pagination, overflow, thresholds, amounts, or numeric limits",
    proof: "Max length / large count / threshold / negative or decimal boundary behaves cleanly",
    keywords: ["limit", "max", "min", "page", "pagination", "long", "overflow", "truncate", "threshold", "amount", "price", "quantity", "percent", "分页", "超长", "上限", "边界", "截断", "阈值", "金额", "数量", "精度", "负数", "小数", "单价", "超收"],
  },
  persistence: {
    id: "persistence",
    whenRequired: "Saved state, drafts, preferences, selection, or database mutations",
    proof: "Reloading the page (state assertion after reload) preserves expected state",
    keywords: ["save", "persist", "reload", "refresh", "keep", "preserve", "store", "保存", "持久化", "刷新", "保持", "保留", "持久"],
  },
  concurrency: {
    id: "concurrency",
    whenRequired: "Submit buttons, async mutations, unique codes, payments, or multi-tab actions",
    proof: "Rapid double-click or concurrent trigger executes mutation once without duplicate side effects",
    keywords: ["double", "concurrent", "duplicate", "race", "idempotent", "unique", "sequence", "payment", "settlement", "并发", "双击", "重复", "幂等", "唯一", "流水号", "核销", "付款", "收款"],
  },
  permission: {
    id: "permission",
    whenRequired: "Authentication, roles, session expiry, or access control",
    proof: "Unauthenticated or unauthorized state blocks action and leaks no protected data",
    keywords: ["auth", "login", "role", "permission", "token", "session", "登录", "权限", "角色", "过期", "鉴权"],
  },
  responsive: {
    id: "responsive",
    whenRequired: "Layout changes, mobile/narrow viewport support, or split panes",
    proof: "Resize to 390x844 has zero horizontal overflow and keeps primary controls reachable",
    keywords: ["mobile", "responsive", "viewport", "layout", "narrow", "split", "响应式", "移动端", "窄屏", "布局"],
  },
  i18n: {
    id: "i18n",
    whenRequired: "Localized copy or multi-language UI",
    proof: "Locale switch renders translated strings with no raw i18n keys or broken layout",
    keywords: ["i18n", "locale", "lang", "translate", "多语言", "国际化", "中英"],
  },
  keyboard: {
    id: "keyboard",
    whenRequired: "Dialogs, command palettes, forms, or keyboard shortcuts",
    proof: "Tab/Enter/Escape navigation and focus management work via real key presses",
    keywords: ["keyboard", "shortcut", "hotkey", "modal", "dialog", "escape", "enter", "键盘", "快捷键", "弹窗"],
  },
  a11y: {
    id: "a11y",
    whenRequired: "Interactive controls, buttons, inputs, landmarks",
    proof: "Controls expose accessible role and accessible name/label",
    keywords: ["a11y", "aria", "role", "accessible", "screen reader", "无障碍"],
  },
  "data-fidelity": {
    id: "data-fidelity",
    whenRequired: "Rendering backend, CLI, or database data in UI",
    proof: "Rendered DOM value matches real API/backend payload rather than hardcoded placeholder",
    keywords: ["real", "output", "api", "data", "status", "code", "timestamp", "真实", "数据", "输出", "返回值", "状态码"],
  },
  privacy: {
    id: "privacy",
    whenRequired: "Credentials, tokens, emails, phone numbers, or user secrets",
    proof: "Secrets absent from DOM, console logs, URLs, and unredacted video frames",
    keywords: ["secret", "api key", "password", "privacy", "redact", "phone", "email", "密钥", "脱敏", "隐私", "密码"],
  },
  regression: {
    id: "regression",
    whenRequired: "Modifications touching shared components or existing workflows",
    proof: "At least one assertion verifies adjacent existing path still works",
    keywords: ["refactor", "shared", "regression", "existing", "compat", "回归", "兼容", "既有"],
  },
};

export const VALID_DIMENSIONS = new Set(Object.keys(DIMENSION_POLICIES));

export const THIRTY_SCENARIO_CHECKLIST = [
  { id: "C01", category: "primary", dimension: "happy", title: "First-time use (empty -> create -> render)" },
  { id: "C02", category: "primary", dimension: "concurrency", title: "Repeated operation (idempotency, no duplicate creation)" },
  { id: "C03", category: "primary", dimension: "happy", title: "Full end-to-end chain (create -> execute -> inspect -> history)" },
  { id: "C04", category: "primary", dimension: "happy", title: "Cross-page navigation or deep-link direct load" },
  { id: "C05", category: "primary", dimension: "persistence", title: "Back / forward / mid-flow browser reload" },
  { id: "C06", category: "data", dimension: "empty", title: "Zero items / empty dataset state" },
  { id: "C07", category: "data", dimension: "boundary", title: "Large dataset (pagination, virtual list, scroll)" },
  { id: "C08", category: "data", dimension: "boundary", title: "Overlong text (truncation, wrapping, no X-overflow)" },
  { id: "C09", category: "data", dimension: "negative", title: "Special chars / emoji / HTML-XSS payload rendered safely as text" },
  { id: "C10", category: "data", dimension: "persistence", title: "State persistence across reload or tab switch" },
  { id: "C11", category: "data", dimension: "privacy", title: "Environment & state isolation (temp HOME/DB, zero live user mutation)" },
  { id: "C12", category: "error", dimension: "error", title: "Backend HTTP 4xx / 5xx response handling" },
  { id: "C13", category: "error", dimension: "error", title: "Network disconnect or request timeout" },
  { id: "C14", category: "error", dimension: "error", title: "Malformed payload or missing optional fields" },
  { id: "C15", category: "error", dimension: "concurrency", title: "Concurrency (rapid double-click, two tabs, race)" },
  { id: "C16", category: "error", dimension: "permission", title: "Unauthorized / logged-out / insufficient role" },
  { id: "C17", category: "error", dimension: "permission", title: "Mid-session credential expiry" },
  { id: "C18", category: "error", dimension: "error", title: "Failure recovery (retry action clears error cleanly)" },
  { id: "C19", category: "interaction", dimension: "negative", title: "Form validation (blank, overlong, format, whitespace)" },
  { id: "C20", category: "interaction", dimension: "keyboard", title: "Keyboard flow (Tab order, Enter submit, Escape dismiss, focus trap)" },
  { id: "C21", category: "interaction", dimension: "data-fidelity", title: "Copy / export / download content fidelity" },
  { id: "C22", category: "interaction", dimension: "happy", title: "Multi-tab / popup / OAuth callback flow" },
  { id: "C23", category: "presentation", dimension: "responsive", title: "Responsive narrow viewport (390x844, no horizontal scroll)" },
  { id: "C24", category: "presentation", dimension: "i18n", title: "Locale switch (no missing translation keys or layout break)" },
  { id: "C25", category: "presentation", dimension: "data-fidelity", title: "Timezone & timestamp formatting fidelity" },
  { id: "C26", category: "presentation", dimension: "a11y", title: "Accessibility semantics (role, accessible name, label)" },
  { id: "C27", category: "security", dimension: "privacy", title: "Zero secret/token/PII leakage in DOM, console, URL, or network" },
  { id: "C28", category: "security", dimension: "integrity", title: "Zero console.error, uncaught pageerror, or unexpected requestfailed" },
  { id: "C29", category: "security", dimension: "privacy", title: "External channel safety boundary (no real external posts; list in nonGoals/unverified)" },
  { id: "C30", category: "security", dimension: "regression", title: "Adjacent existing workflow regression check" },
];

export function inferDimensionsFromText(text) {
  const lower = String(text || "").toLowerCase();
  const dims = new Set(["happy"]);
  for (const [dim, policy] of Object.entries(DIMENSION_POLICIES)) {
    if (!policy.keywords) continue;
    if (policy.keywords.some((kw) => lower.includes(kw.toLowerCase()))) {
      dims.add(dim);
    }
  }
  return [...dims];
}

export function inspectGitSubject(cwd = process.cwd(), baseRef = null) {
  const git = (args) => {
    try {
      return execFileSync("git", args, {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    } catch {
      return "";
    }
  };
  const top = git(["rev-parse", "--show-toplevel"]);
  if (!top) {
    return {
      repo: basename(resolve(cwd)),
      commit: "working-tree",
      baseCommit: baseRef || null,
      changedFiles: [],
    };
  }
  const commit = git(["rev-parse", "--short=8", "HEAD"]) || "uncommitted";
  let resolvedBase = baseRef;
  if (!resolvedBase) {
    resolvedBase =
      git(["merge-base", "HEAD", "origin/main"]) ||
      git(["merge-base", "HEAD", "main"]) ||
      git(["rev-parse", "--short=8", "HEAD~1"]) ||
      null;
  }
  if (resolvedBase && resolvedBase.length > 12) {
    resolvedBase = resolvedBase.slice(0, 8);
  }
  const diffOut = resolvedBase
    ? git(["diff", "--name-only", `${resolvedBase}..HEAD`]) || git(["status", "--porcelain"])
    : git(["diff", "--name-only", "HEAD"]);
  const changedFiles = diffOut
    .split(/\r?\n/)
    .map((l) => l.trim().replace(/^[AMDRCU?]{1,2}\s+/, ""))
    .filter(Boolean)
    .slice(0, 100);

  return {
    repo: basename(top),
    commit,
    baseCommit: resolvedBase,
    changedFiles,
  };
}

function stableCanonicalize(value) {
  if (Array.isArray(value)) {
    return value.map(stableCanonicalize);
  }
  if (value && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) {
        out[key] = stableCanonicalize(value[key]);
      }
    }
    return out;
  }
  return value;
}

export function computeContractHash(contract) {
  const core = {
    version: contract.version ?? 2,
    id: contract.id,
    subject: {
      repo: contract.subject?.repo || "",
      commit: contract.subject?.commit || "",
      baseCommit: contract.subject?.baseCommit || null,
      changedFiles: contract.subject?.changedFiles || [],
    },
    requirements: (contract.requirements || []).map((r) => ({
      id: r.id,
      text: r.text,
      source: r.source,
      priority: r.priority,
      dimensions: [...(r.dimensions || [])].sort(),
      risk: r.risk || "medium",
    })),
    nonGoals: (contract.nonGoals || []).map((n) => ({
      id: n.id,
      text: n.text,
      reason: n.reason,
    })),
    requiredGlobalDimensions: [...(contract.requiredGlobalDimensions || ["integrity"])].sort(),
  };
  const digest = createHash("sha256")
    .update(JSON.stringify(stableCanonicalize(core)))
    .digest("hex");
  return `sha256:${digest}`;
}

export function splitRequestIntoClauses(requestText) {
  const raw = String(requestText || "").trim();
  if (!raw) return [];
  const lines = raw
    .split(/\r?\n|(?:[；;。]\s*)|(?:\s+\d+\.\s+)/)
    .map((s) => s.replace(/^[-*•\d.)\s]+/, "").trim())
    .filter((s) => s.length >= 3);
  return lines.length ? lines : [raw];
}

export function createContract({
  id,
  request = "",
  requirements = null,
  nonGoals = [],
  subject = null,
  cwd = process.cwd(),
  baseRef = null,
  pr = null,
  environment = {},
  checklistOverrides = {},
  autoPolicy = true,
}) {
  const resolvedSubject = {
    ...inspectGitSubject(cwd, baseRef),
    ...(subject || {}),
    ...(pr ? { pr } : {}),
  };

  const reqList = [];
  if (Array.isArray(requirements) && requirements.length > 0) {
    for (let i = 0; i < requirements.length; i++) {
      const item = requirements[i];
      const text = typeof item === "string" ? item : item.text;
      const priority = item.priority || "must";
      const explicitDims = Array.isArray(item.dimensions) ? item.dimensions.filter((d) => VALID_DIMENSIONS.has(d)) : [];
      const inferred = autoPolicy ? inferDimensionsFromText(text) : ["happy"];
      const waivers = item.dimensionWaivers && typeof item.dimensionWaivers === "object" ? item.dimensionWaivers : {};
      // Union explicit dimensions with auto-inferred policy dimensions so manual JSON cannot silently drop required checks.
      // Dropping an auto-inferred dimension requires an explicit non-empty reason in `dimensionWaivers[dim]`.
      const merged = new Set([
        ...(priority === "must" ? ["happy"] : []),
        ...explicitDims,
        ...(autoPolicy ? inferred.filter((d) => !waivers[d]) : []),
      ]);
      const dims = [...merged].filter((d) => VALID_DIMENSIONS.has(d));
      reqList.push({
        id: item.id || `R${i + 1}`,
        text,
        source: item.source || "user_request",
        priority,
        dimensions: dims.length ? dims : ["happy"],
        ...(Object.keys(waivers).length ? { dimensionWaivers: waivers } : {}),
        ...(autoPolicy ? { inferredDimensions: inferred } : {}),
        risk: item.risk || (priority === "must" ? "high" : "medium"),
      });
    }
  } else {
    const clauses = splitRequestIntoClauses(request);
    clauses.forEach((clause, idx) => {
      const dims = autoPolicy ? inferDimensionsFromText(clause) : ["happy"];
      reqList.push({
        id: `R${idx + 1}`,
        text: clause,
        source: "user_request",
        priority: "must",
        dimensions: dims,
        risk: "high",
      });
    });

    // Map user-visible changed files that aren't pure tests/configs as diff tracking items if request was empty
    if (reqList.length === 0 && resolvedSubject.changedFiles?.length) {
      const uiFiles = resolvedSubject.changedFiles.filter(
        (f) => !f.startsWith("test") && !f.endsWith(".md") && !f.endsWith(".lock"),
      );
      uiFiles.slice(0, 8).forEach((file, idx) => {
        reqList.push({
          id: `R${idx + 1}`,
          text: `Verify user-visible behavior modified in ${file}`,
          source: `pr_diff:${file}`,
          priority: "must",
          dimensions: ["happy", "regression"],
          risk: "medium",
        });
      });
    }
  }

  // Evaluate 30-item checklist applicability
  const activeDimensions = new Set(["integrity"]);
  for (const r of reqList) {
    for (const d of r.dimensions || []) activeDimensions.add(d);
  }
  const checklistReview = THIRTY_SCENARIO_CHECKLIST.map((item) => {
    const override = checklistOverrides[item.id];
    const applicable =
      override?.applicable ??
      (item.id === "C11" || item.id === "C28" || activeDimensions.has(item.dimension));
    return {
      id: item.id,
      dimension: item.dimension,
      title: item.title,
      applicable,
      reason:
        override?.reason ||
        (applicable
          ? `Triggered by active dimension "${item.dimension}"`
          : `Dimension "${item.dimension}" not in scope for this change`),
    };
  });

  const dateTag = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const contract = {
    version: 2,
    id: id || `acc-${dateTag}-${resolvedSubject.repo || "app"}`,
    createdAt: new Date().toISOString(),
    subject: resolvedSubject,
    requiredGlobalDimensions: ["integrity"],
    requirements: reqList,
    nonGoals: nonGoals.map((n, i) =>
      typeof n === "string"
        ? { id: `N${i + 1}`, text: n, reason: "Out of scope / external boundary" }
        : { id: n.id || `N${i + 1}`, text: n.text, reason: n.reason || "Declared non-goal" },
    ),
    checklistReview,
    environment: {
      isolation: "Fresh temporary directory / dedicated port & storage (never mutate live user profile)",
      credentials: [],
      ...environment,
    },
  };
  contract.hash = computeContractHash(contract);
  return contract;
}

export function validateContract(contract) {
  const errors = [];
  if (!contract || typeof contract !== "object") {
    return { valid: false, errors: ["Contract must be a JSON object."] };
  }
  if (contract.version !== 2) {
    errors.push(`Expected contract.version === 2, got ${JSON.stringify(contract.version)}.`);
  }
  if (!contract.id || typeof contract.id !== "string") {
    errors.push("contract.id must be a non-empty string.");
  }
  if (!Array.isArray(contract.requirements) || contract.requirements.length === 0) {
    errors.push("contract.requirements must be a non-empty array.");
  } else {
    const ids = new Set();
    for (const r of contract.requirements) {
      if (!r.id || typeof r.id !== "string") {
        errors.push("Every requirement must have a string id.");
      } else if (ids.has(r.id)) {
        errors.push(`Duplicate requirement id "${r.id}".`);
      } else {
        ids.add(r.id);
      }
      if (!r.text || typeof r.text !== "string") {
        errors.push(`Requirement "${r.id || "?"}" must have non-empty text.`);
      }
      if (!["must", "should", "nice"].includes(r.priority)) {
        errors.push(`Requirement "${r.id}" has invalid priority "${r.priority}" (expected must|should|nice).`);
      }
      if (!Array.isArray(r.dimensions) || r.dimensions.length === 0) {
        errors.push(`Requirement "${r.id}" must declare at least one dimension.`);
      } else {
        for (const d of r.dimensions) {
          if (!VALID_DIMENSIONS.has(d)) {
            errors.push(`Requirement "${r.id}" references unknown dimension "${d}".`);
          }
        }
      }
    }
  }
  if (!contract.hash || typeof contract.hash !== "string") {
    errors.push("contract.hash is missing (contract is not frozen).");
  } else {
    const expectedHash = computeContractHash(contract);
    if (contract.hash !== expectedHash) {
      errors.push(
        `Contract hash mismatch (frozen=${contract.hash}, computed=${expectedHash}). Contract was modified without re-freezing.`,
      );
    }
  }
  return { valid: errors.length === 0, errors };
}

export function appendVerifierGapsToContract(contract, gaps = []) {
  const mustIds = new Set(
    (contract.requirements || []).filter((r) => r.priority === "must").map((r) => r.id),
  );
  const relevant = gaps.filter((g) => g && mustIds.has(g.requirementId));
  if (relevant.length === 0) return { updated: false, contract };

  const cloned = structuredClone(contract);
  cloned.previousHash = contract.hash;
  let seq = cloned.requirements.length + 1;
  for (const gap of relevant) {
    const dim = VALID_DIMENSIONS.has(gap.dimension) ? gap.dimension : "happy";
    cloned.requirements.push({
      id: `RV${seq++}`,
      parentRequirementId: gap.requirementId,
      text: `[Verifier gap on ${gap.requirementId}] ${gap.why}${gap.suggestedCheck ? ` — Check: ${gap.suggestedCheck}` : ""}`,
      source: "verifier",
      priority: "must",
      dimensions: [dim],
      risk: "high",
    });
  }
  cloned.contractChanged = true;
  cloned.hash = computeContractHash(cloned);
  return { updated: true, contract: cloned };
}

export function loadContract(path) {
  const raw = JSON.parse(readFileSync(resolve(path), "utf8"));
  const check = validateContract(raw);
  return { contract: raw, ...check };
}

export function saveContract(path, contract) {
  const toSave = { ...contract };
  toSave.hash = computeContractHash(toSave);
  writeFileSync(resolve(path), `${JSON.stringify(toSave, null, 2)}\n`);
  return toSave;
}
