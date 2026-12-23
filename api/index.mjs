var __defProp = Object.defineProperty;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __esm = (fn, res) => function __init() {
  return fn && (res = (0, fn[__getOwnPropNames(fn)[0]])(fn = 0)), res;
};
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};

// server/src/business-timezone.ts
var BUSINESS_TIME_ZONE;
var init_business_timezone = __esm({
  "server/src/business-timezone.ts"() {
    "use strict";
    BUSINESS_TIME_ZONE = "Asia/Ho_Chi_Minh";
    process.env.TZ = BUSINESS_TIME_ZONE;
  }
});

// server/src/worker/sla-scheduler.ts
function millisecondsUntilNextSlaRun(now) {
  const nextRun = new Date(now);
  nextRun.setHours(8, 30, 0, 0);
  if (nextRun.getTime() <= now.getTime()) nextRun.setDate(nextRun.getDate() + 1);
  return nextRun.getTime() - now.getTime();
}
function shouldStartEmbeddedSlaRuntime(env = process.env) {
  return env.NODE_ENV !== "test" && env.NODE_ENV !== "production";
}
function startDailySlaRuntime(runEvaluation, options = {}) {
  const now = options.now ?? (() => /* @__PURE__ */ new Date());
  const timers = options.timers ?? systemTimers;
  const onError = options.onError ?? ((error) => console.error("[SLA Scheduler] Evaluation failed; the next run remains scheduled.", error));
  let timer;
  let stopped = false;
  const schedule = (delay) => {
    timer = timers.setTimeout(() => {
      if (stopped) return;
      executeAndSchedule();
    }, delay);
  };
  const reportError = (error) => {
    try {
      onError(error);
    } catch (reportingError) {
      console.error("[SLA Scheduler] Error reporter failed.", reportingError);
    }
  };
  const scheduleNext = () => {
    if (!stopped) schedule(millisecondsUntilNextSlaRun(now()));
  };
  const executeAndSchedule = () => {
    try {
      const result = runEvaluation();
      if (result && typeof result.then === "function") {
        void Promise.resolve(result).catch(reportError).finally(scheduleNext);
        return;
      }
    } catch (error) {
      reportError(error);
    }
    scheduleNext();
  };
  executeAndSchedule();
  return () => {
    stopped = true;
    if (timer !== void 0) timers.clearTimeout(timer);
  };
}
var systemTimers;
var init_sla_scheduler = __esm({
  "server/src/worker/sla-scheduler.ts"() {
    "use strict";
    systemTimers = {
      setTimeout: (callback, delay) => globalThis.setTimeout(callback, delay),
      clearTimeout: (handle) => globalThis.clearTimeout(handle)
    };
  }
});

// server/src/repositories/postgres-transaction.ts
async function withBackendTransaction(pool2, operation) {
  const client = await pool2.connect();
  try {
    await client.query("BEGIN; SET LOCAL app.runtime_role = 'backend'");
    const result = await operation(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
    }
    throw error;
  } finally {
    client.release();
  }
}
var init_postgres_transaction = __esm({
  "server/src/repositories/postgres-transaction.ts"() {
    "use strict";
  }
});

// server/src/repositories/user-drafts.ts
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
function cutoff(now) {
  return new Date(now.getTime() - DRAFT_LIMITS.retentionDays * 24 * 60 * 60 * 1e3).toISOString();
}
var DRAFT_SCOPES, DRAFT_LIMITS, DraftScopeSchema, DraftChangesBodySchema, UnavailableUserDraftStore, DraftStoreUnavailableError, FileUserDraftStore, PostgresUserDrafts;
var init_user_drafts = __esm({
  "server/src/repositories/user-drafts.ts"() {
    "use strict";
    init_postgres_transaction();
    DRAFT_SCOPES = ["grid-explanations"];
    DRAFT_LIMITS = {
      /** Số nháp tối đa mỗi người dùng trong một nhóm. */
      maxPerScope: 200,
      maxKeyLength: 128,
      maxTextLength: 8e3,
      /** Nháp không ai sửa quá ngần này ngày thì bị dọn. */
      retentionDays: 90
    };
    DraftScopeSchema = z.enum(DRAFT_SCOPES);
    DraftChangesBodySchema = z.object({
      drafts: z.record(
        z.string().min(1).max(DRAFT_LIMITS.maxKeyLength).refine((key) => key !== "__proto__", "Kh\xF3a nh\xE1p kh\xF4ng h\u1EE3p l\u1EC7."),
        z.union([z.null(), z.object({ text: z.string().max(DRAFT_LIMITS.maxTextLength), updatedAt: z.string().datetime() })])
      ).refine((value) => Object.keys(value).length <= DRAFT_LIMITS.maxPerScope, `M\u1ED7i l\u1EA7n g\u1EEDi t\u1ED1i \u0111a ${DRAFT_LIMITS.maxPerScope} nh\xE1p.`)
    });
    UnavailableUserDraftStore = class {
      constructor(reason) {
        this.reason = reason;
      }
      async list() {
        throw new DraftStoreUnavailableError(this.reason);
      }
      async apply() {
        throw new DraftStoreUnavailableError(this.reason);
      }
    };
    DraftStoreUnavailableError = class extends Error {
      constructor(message) {
        super(message);
        this.name = "DraftStoreUnavailableError";
      }
    };
    FileUserDraftStore = class {
      constructor(filePath) {
        this.filePath = filePath;
        if (filePath && fs.existsSync(filePath)) {
          try {
            const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) this.tree = parsed;
          } catch {
            this.tree = {};
          }
        }
      }
      tree = {};
      queue = Promise.resolve();
      async list(userId, scope) {
        return structuredClone(this.tree[userId]?.[scope] ?? {});
      }
      apply(userId, scope, changes, now) {
        const run = this.queue.then(async () => {
          const mine = this.tree[userId] ??= {};
          const drafts = mine[scope] ??= {};
          const oldest = cutoff(now);
          for (const [key, entry] of Object.entries(drafts)) if (entry.updatedAt < oldest) delete drafts[key];
          for (const [key, change] of Object.entries(changes)) {
            const existing = drafts[key];
            if (change === null) {
              delete drafts[key];
              continue;
            }
            if (existing && existing.updatedAt > change.updatedAt) continue;
            drafts[key] = { text: change.text, updatedAt: change.updatedAt };
          }
          const overflow = Object.entries(drafts).sort(([, a], [, b]) => b.updatedAt.localeCompare(a.updatedAt)).slice(DRAFT_LIMITS.maxPerScope);
          for (const [key] of overflow) delete drafts[key];
          if (Object.keys(drafts).length === 0) delete mine[scope];
          if (Object.keys(mine).length === 0) delete this.tree[userId];
          await this.flush();
          return structuredClone(this.tree[userId]?.[scope] ?? {});
        });
        this.queue = run.then(() => void 0, () => void 0);
        return run;
      }
      async flush() {
        if (!this.filePath) return;
        await fs.promises.mkdir(path.dirname(this.filePath), { recursive: true });
        const temporary = `${this.filePath}.tmp`;
        await fs.promises.writeFile(temporary, JSON.stringify(this.tree), "utf8");
        await fs.promises.rename(temporary, this.filePath);
      }
    };
    PostgresUserDrafts = class {
      constructor(pool2) {
        this.pool = pool2;
      }
      async list(userId, scope) {
        return withBackendTransaction(this.pool, async (client) => this.read(client, userId, scope));
      }
      async apply(userId, scope, changes, now) {
        return withBackendTransaction(this.pool, async (client) => {
          await client.query("DELETE FROM user_drafts WHERE user_id = $1 AND updated_at < $2", [userId, cutoff(now)]);
          for (const [key, change] of Object.entries(changes)) {
            if (change === null) {
              await client.query("DELETE FROM user_drafts WHERE user_id = $1 AND scope = $2 AND draft_key = $3", [userId, scope, key]);
              continue;
            }
            await client.query(
              `INSERT INTO user_drafts(user_id, scope, draft_key, body, updated_at)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (user_id, scope, draft_key)
           DO UPDATE SET body = EXCLUDED.body, updated_at = EXCLUDED.updated_at
           WHERE user_drafts.updated_at <= EXCLUDED.updated_at`,
              [userId, scope, key, change.text, change.updatedAt]
            );
          }
          await client.query(
            `DELETE FROM user_drafts
          WHERE user_id = $1 AND scope = $2 AND draft_key IN (
            SELECT draft_key FROM user_drafts WHERE user_id = $1 AND scope = $2 ORDER BY updated_at DESC OFFSET $3)`,
            [userId, scope, DRAFT_LIMITS.maxPerScope]
          );
          return this.read(client, userId, scope);
        });
      }
      async read(client, userId, scope) {
        const result = await client.query(
          "SELECT draft_key, body, updated_at FROM user_drafts WHERE user_id = $1 AND scope = $2 ORDER BY draft_key",
          [userId, scope]
        );
        const drafts = {};
        for (const row of result.rows) {
          const updatedAt = row.updated_at instanceof Date ? row.updated_at.toISOString() : new Date(String(row.updated_at)).toISOString();
          drafts[String(row.draft_key)] = { text: String(row.body), updatedAt };
        }
        return drafts;
      }
    };
  }
});

// shared/contracts/common.ts
import { z as z2 } from "zod";
var RISK_LEVELS, BUSINESS_LINES, riskLevelLabels, businessLineLabels, SyncSnapshotQuerySchema, PaginationQuerySchema;
var init_common = __esm({
  "shared/contracts/common.ts"() {
    "use strict";
    RISK_LEVELS = ["CAO", "TRUNG_BINH", "THAP"];
    BUSINESS_LINES = ["TIN_DUNG", "PHI_TIN_DUNG"];
    riskLevelLabels = {
      CAO: "Cao",
      TRUNG_BINH: "Trung b\xECnh",
      THAP: "Th\u1EA5p"
    };
    businessLineLabels = {
      TIN_DUNG: "T\xEDn d\u1EE5ng",
      PHI_TIN_DUNG: "Phi t\xEDn d\u1EE5ng"
    };
    SyncSnapshotQuerySchema = z2.object({
      after: z2.string().max(200).optional(),
      limit: z2.coerce.number().int().min(1).max(500).default(500)
    });
    PaginationQuerySchema = z2.object({
      page: z2.coerce.number().min(1).default(1),
      limit: z2.coerce.number().min(1).max(100).default(20),
      cursor: z2.string().optional(),
      sortBy: z2.string().optional(),
      sortOrder: z2.enum(["asc", "desc"]).default("desc")
    });
  }
});

// shared/contracts/coplus-roles.ts
import { z as z3 } from "zod";
var COPLUS_ROLE_CODES, CoPlusRoleCodeSchema, COPLUS_ROLE_CATALOG, BY_CODE, capabilitiesForCoPlusRole, inferCoPlusRole;
var init_coplus_roles = __esm({
  "shared/contracts/coplus-roles.ts"() {
    "use strict";
    COPLUS_ROLE_CODES = [
      "ROLE_BANLD",
      "ROLE_GDBTT",
      "ROLE_PGDBANTT",
      "ROLE_CBBANTT",
      "GD_KTGSTT",
      "PGD1_KTGSTT",
      "CB1_KTGSTT",
      "PGD2_KTGSTT",
      "CB2_KTGSTT",
      "CBHT_CN",
      "CB_GSKT_TH",
      "LD_CN",
      "LD_GSKT_TH",
      "ADMIN_HT"
    ];
    CoPlusRoleCodeSchema = z3.enum(COPLUS_ROLE_CODES);
    COPLUS_ROLE_CATALOG = [
      {
        code: "ROLE_BANLD",
        label: "Ban l\xE3nh \u0111\u1EA1o BIDV",
        group: "BAN_LANH_DAO",
        responsibility: "Tra c\u1EE9u ti\u1EBFn \u0111\u1ED9 kh\u1EAFc ph\u1EE5c, xem v\xE0 xu\u1EA5t b\xE1o c\xE1o to\xE0n h\xE0ng.",
        capabilities: ["VIEWER"]
      },
      {
        code: "ROLE_GDBTT",
        label: "Gi\xE1m \u0111\u1ED1c Ban/TT ngo\xE0i KT&GSTT",
        group: "BAN_TT_NGOAI_KTGSTT",
        responsibility: "Tra c\u1EE9u h\u1ED3 s\u01A1 kh\u1EAFc ph\u1EE5c thu\u1ED9c \u0111o\xE0n ki\u1EC3m tra \u0111\u01B0\u1EE3c ph\xE2n c\xF4ng.",
        capabilities: ["VIEWER"]
      },
      {
        code: "ROLE_PGDBANTT",
        label: "Ph\xF3 Gi\xE1m \u0111\u1ED1c Ban/TT ngo\xE0i KT&GSTT",
        group: "BAN_TT_NGOAI_KTGSTT",
        responsibility: "Tra c\u1EE9u h\u1ED3 s\u01A1 kh\u1EAFc ph\u1EE5c thu\u1ED9c \u0111o\xE0n ki\u1EC3m tra \u0111\u01B0\u1EE3c ph\xE2n c\xF4ng.",
        capabilities: ["VIEWER"]
      },
      {
        code: "ROLE_CBBANTT",
        label: "C\xE1n b\u1ED9 Ban/TT ngo\xE0i KT&GSTT",
        group: "BAN_TT_NGOAI_KTGSTT",
        responsibility: "Tra c\u1EE9u h\u1ED3 s\u01A1 kh\u1EAFc ph\u1EE5c thu\u1ED9c \u0111o\xE0n ki\u1EC3m tra \u0111\u01B0\u1EE3c ph\xE2n c\xF4ng.",
        capabilities: ["VIEWER"]
      },
      {
        code: "GD_KTGSTT",
        label: "Gi\xE1m \u0111\u1ED1c Ban KT&GSTT",
        group: "KTGSTT_THAM_GIA_DOAN",
        responsibility: "Ph\xEA duy\u1EC7t \u0111\xF3ng l\u1ED7i, ch\u1ED1t k\u1EBFt qu\u1EA3 kh\u1EAFc ph\u1EE5c c\u1EE7a \u0111o\xE0n ki\u1EC3m tra.",
        capabilities: ["INTERNAL_APPROVER", "SUPERVISOR"]
      },
      {
        code: "PGD1_KTGSTT",
        label: "Ph\xF3 Gi\xE1m \u0111\u1ED1c Ban KT&GSTT (tham gia \u0111o\xE0n)",
        group: "KTGSTT_THAM_GIA_DOAN",
        responsibility: "Ph\xEA duy\u1EC7t ho\u1EB7c chuy\u1EC3n tr\u1EA3 h\u1ED3 s\u01A1 kh\u1EAFc ph\u1EE5c c\u1EE7a \u0111o\xE0n m\xECnh ph\u1EE5 tr\xE1ch.",
        capabilities: ["INTERNAL_APPROVER"]
      },
      {
        code: "CB1_KTGSTT",
        label: "C\xE1n b\u1ED9 Ban KT&GSTT (tham gia \u0111o\xE0n)",
        group: "KTGSTT_THAM_GIA_DOAN",
        responsibility: "Chuy\u1EC3n sai s\xF3t t\u1EEB ti\u1EC3u bi\xEAn b\u1EA3n sang theo d\xF5i kh\u1EAFc ph\u1EE5c, c\u1EADp nh\u1EADt h\u1ED3 s\u01A1.",
        capabilities: ["INTERNAL_OFFICER"]
      },
      {
        code: "PGD2_KTGSTT",
        label: "Ph\xF3 Gi\xE1m \u0111\u1ED1c Ban KT&GSTT (kh\xF4ng tham gia \u0111o\xE0n)",
        group: "KTGSTT_KHONG_THAM_GIA_DOAN",
        responsibility: "Tra c\u1EE9u v\xE0 ph\xEA duy\u1EC7t thay khi \u0111\u01B0\u1EE3c ph\xE2n c\xF4ng.",
        capabilities: ["INTERNAL_APPROVER"]
      },
      {
        code: "CB2_KTGSTT",
        label: "C\xE1n b\u1ED9 Ban KT&GSTT (kh\xF4ng tham gia \u0111o\xE0n)",
        group: "KTGSTT_KHONG_THAM_GIA_DOAN",
        responsibility: "Tra c\u1EE9u h\u1ED3 s\u01A1, c\u1EADp nh\u1EADt khi \u0111\u01B0\u1EE3c ph\xE2n quy\u1EC1n.",
        capabilities: ["INTERNAL_OFFICER"]
      },
      {
        code: "CBHT_CN",
        label: "C\xE1n b\u1ED9 h\u1ED7 tr\u1EE3 chi nh\xE1nh",
        group: "HO_TRO_GIAM_SAT",
        responsibility: "Nh\u1EADp gi\u1EA3i tr\xECnh v\xE0 t\xE0i li\u1EC7u kh\u1EAFc ph\u1EE5c cho chi nh\xE1nh \u0111\u01B0\u1EE3c ph\xE2n c\xF4ng.",
        capabilities: ["BRANCH_INPUT"]
      },
      {
        code: "CB_GSKT_TH",
        label: "C\xE1n b\u1ED9 nh\xF3m Gi\xE1m s\xE1t H\u0110KT / T\u1ED5ng h\u1EE3p",
        group: "HO_TRO_GIAM_SAT",
        responsibility: "R\xE0 so\xE1t h\u1ED3 s\u01A1 kh\u1EAFc ph\u1EE5c tr\u01B0\u1EDBc khi tr\xECnh Kh\u1ED1i N\u1ED9i b\u1ED9, theo d\xF5i ti\u1EBFn \u0111\u1ED9 to\xE0n h\xE0ng.",
        capabilities: ["BRANCH_CONTROLLER"]
      },
      {
        code: "LD_CN",
        label: "L\xE3nh \u0111\u1EA1o chi nh\xE1nh",
        group: "CHI_NHANH",
        responsibility: "Ph\xEA duy\u1EC7t h\u1ED3 s\u01A1 kh\u1EAFc ph\u1EE5c khi tuy\u1EBFn duy\u1EC7t c\u1EE7a h\u1ED3 s\u01A1 y\xEAu c\u1EA7u c\u1EA5p l\xE3nh \u0111\u1EA1o chi nh\xE1nh.",
        capabilities: ["BRANCH_LEADER"]
      },
      {
        code: "LD_GSKT_TH",
        label: "L\xE3nh \u0111\u1EA1o nh\xF3m Gi\xE1m s\xE1t H\u0110KT / T\u1ED5ng h\u1EE3p",
        group: "HO_TRO_GIAM_SAT",
        responsibility: "Duy\u1EC7t k\u1EBFt qu\u1EA3 r\xE0 so\xE1t, theo d\xF5i t\u1ED5ng h\u1EE3p v\xE0 xu\u1EA5t b\xE1o c\xE1o to\xE0n h\xE0ng.",
        capabilities: ["SUPERVISOR"]
      },
      {
        code: "ADMIN_HT",
        label: "Qu\u1EA3n tr\u1ECB h\u1EC7 th\u1ED1ng",
        group: "QUAN_TRI",
        responsibility: "C\u1EA5u h\xECnh lo\u1EA1i b\xE1o c\xE1o, tham s\u1ED1, ng\u01B0\u1EDDi d\xF9ng v\xE0 ph\xE2n quy\u1EC1n.",
        capabilities: ["ADMIN"]
      }
    ];
    BY_CODE = new Map(COPLUS_ROLE_CATALOG.map((role) => [role.code, role]));
    capabilitiesForCoPlusRole = (code) => [...new Set(BY_CODE.get(code)?.capabilities ?? [])];
    inferCoPlusRole = (roles) => {
      const held = new Set(roles);
      const matches = COPLUS_ROLE_CATALOG.filter((role) => role.capabilities.every((capability) => held.has(capability))).sort((left, right) => right.capabilities.length - left.capabilities.length);
      return matches[0]?.code;
    };
  }
});

// shared/contracts/auth.ts
import { z as z4 } from "zod";
var LoginSchema, StepUpSchema, ChangePasswordSchema, UpdateUserSchema, UpdateAuthenticatorSchema, ConfirmAuthenticatorEnrollmentSchema, MfaPolicySchema, SecuritySettingsSchema, mfaPolicyLabels, mfaPolicyCovers, UserRoleSchema, CreateUserSchema, BulkUserImportSchema, ResetUserPasswordSchema;
var init_auth = __esm({
  "shared/contracts/auth.ts"() {
    "use strict";
    init_coplus_roles();
    LoginSchema = z4.object({
      username: z4.string().trim().min(2).max(100),
      password: z4.string().min(1).max(200),
      mfaCode: z4.string().trim().regex(/^(?:\d{6}|[A-Za-z0-9]{4}(?:-[A-Za-z0-9]{4}){2})$/, "Nh\u1EADp m\xE3 Authenticator 6 ch\u1EEF s\u1ED1 ho\u1EB7c m\xE3 d\u1EF1 ph\xF2ng d\u1EA1ng XXXX-XXXX-XXXX.").optional()
    });
    StepUpSchema = z4.object({
      password: z4.string().min(1).max(200),
      mfaCode: z4.string().trim().regex(/^\d{6}$/, "M\xE3 Authenticator ph\u1EA3i g\u1ED3m 6 ch\u1EEF s\u1ED1.").optional()
    });
    ChangePasswordSchema = z4.object({
      currentPassword: z4.string().min(1).max(200).optional(),
      password: z4.string().min(12, "M\u1EADt kh\u1EA9u t\u1ED1i thi\u1EC3u 12 k\xFD t\u1EF1").max(200)
    });
    UpdateUserSchema = z4.object({
      username: z4.string().trim().min(2).max(100).optional(),
      email: z4.string().email().optional(),
      fullName: z4.string().trim().min(2).max(255).optional(),
      phone: z4.string().max(50).optional(),
      googleWorkspaceEmail: z4.union([z4.string().email(), z4.literal("")]).optional(),
      isActive: z4.boolean().optional(),
      /** Assignment is nullable so an account can be provisioned first and routed later. */
      internalTeamId: z4.string().min(1).nullable().optional(),
      teamRole: z4.enum(["MEMBER", "LEAD"]).nullable().optional(),
      clusterId: z4.string().min(1).nullable().optional(),
      branchCode: z4.string().min(1).nullable().optional(),
      departmentId: z4.string().min(1).nullable().optional(),
      department: z4.string().trim().min(2).nullable().optional()
    });
    UpdateAuthenticatorSchema = z4.object({
      enabled: z4.boolean()
    });
    ConfirmAuthenticatorEnrollmentSchema = z4.object({
      code: z4.string().trim().regex(/^\d{6}$/, "M\xE3 Authenticator ph\u1EA3i g\u1ED3m 6 ch\u1EEF s\u1ED1.")
    });
    MfaPolicySchema = z4.enum(["DISABLED", "REQUIRED_INTERNAL", "REQUIRED_ALL"]);
    SecuritySettingsSchema = z4.object({
      mfaPolicy: MfaPolicySchema
    });
    mfaPolicyLabels = {
      DISABLED: "T\u1EAFt, kh\xF4ng y\xEAu c\u1EA7u m\xE3",
      REQUIRED_INTERNAL: "B\u1EAFt bu\u1ED9c v\u1EDBi kh\u1ED1i n\u1ED9i b\u1ED9",
      REQUIRED_ALL: "B\u1EAFt bu\u1ED9c v\u1EDBi to\xE0n b\u1ED9 ng\u01B0\u1EDDi d\xF9ng"
    };
    mfaPolicyCovers = (policy, portal) => policy === "REQUIRED_ALL" || policy === "REQUIRED_INTERNAL" && portal === "INTERNAL";
    UserRoleSchema = z4.enum([
      "ADMIN",
      "SUPERVISOR",
      "INTERNAL_APPROVER",
      "INTERNAL_OFFICER",
      "BRANCH_CONTROLLER",
      "BRANCH_LEADER",
      "BRANCH_INPUT",
      "VIEWER"
    ]);
    CreateUserSchema = z4.object({
      username: z4.string().min(2).max(100).optional(),
      email: z4.string().email(),
      fullName: z4.string().trim().min(2).max(255),
      phone: z4.string().max(50).optional(),
      portal: z4.enum(["INTERNAL", "BRANCH"]),
      roles: z4.array(UserRoleSchema).min(1),
      coplusRole: CoPlusRoleCodeSchema.optional(),
      /**
       * Mật khẩu ban đầu. Bỏ trống thì hệ thống sinh mật khẩu tạm và trả về đúng một lần trong
       * phản hồi tạo tài khoản — không lưu ở dạng đọc được và không hiển thị lại lần nào nữa.
       */
      password: z4.string().min(12, "M\u1EADt kh\u1EA9u t\u1ED1i thi\u1EC3u 12 k\xFD t\u1EF1").max(200).optional(),
      primaryRole: UserRoleSchema,
      internalTeamId: z4.string().min(1).optional(),
      teamRole: z4.enum(["MEMBER", "LEAD"]).optional(),
      clusterName: z4.string().min(2).optional(),
      branchCode: z4.string().min(1).optional(),
      branchName: z4.string().min(2).optional(),
      department: z4.string().min(2).optional(),
      googleWorkspaceEmail: z4.string().email().optional(),
      isActive: z4.boolean().default(true)
    }).superRefine((value, context) => {
      if (!value.roles.includes(value.primaryRole)) {
        context.addIssue({
          code: z4.ZodIssueCode.custom,
          path: ["primaryRole"],
          message: "primaryRole ph\u1EA3i n\u1EB1m trong roles"
        });
      }
      const branchRoles = /* @__PURE__ */ new Set(["BRANCH_INPUT", "BRANCH_CONTROLLER", "BRANCH_LEADER"]);
      const internalRoles = /* @__PURE__ */ new Set(["ADMIN", "SUPERVISOR", "INTERNAL_APPROVER", "INTERNAL_OFFICER"]);
      if (value.portal === "BRANCH" && value.roles.some((role) => internalRoles.has(role))) {
        context.addIssue({
          code: z4.ZodIssueCode.custom,
          path: ["roles"],
          message: "User chi nh\xE1nh kh\xF4ng \u0111\u01B0\u1EE3c mang vai tr\xF2 n\u1ED9i b\u1ED9"
        });
      }
      if (value.portal === "INTERNAL" && value.roles.some((role) => branchRoles.has(role))) {
        context.addIssue({
          code: z4.ZodIssueCode.custom,
          path: ["roles"],
          message: "User n\u1ED9i b\u1ED9 kh\xF4ng \u0111\u01B0\u1EE3c mang vai tr\xF2 chi nh\xE1nh"
        });
      }
      if (value.department && !value.branchCode) {
        context.addIssue({
          code: z4.ZodIssueCode.custom,
          path: ["branchCode"],
          message: "Ph\xF2ng / PGD ph\u1EA3i \u0111i c\xF9ng branchCode \u0111\u1EC3 x\xE1c \u0111\u1ECBnh chi nh\xE1nh"
        });
      }
      if (value.branchName && !value.branchCode) {
        context.addIssue({
          code: z4.ZodIssueCode.custom,
          path: ["branchCode"],
          message: "T\xEAn chi nh\xE1nh ch\u1EC9 \u0111\u01B0\u1EE3c nh\u1EADp khi \u0111\xE3 c\xF3 branchCode"
        });
      }
      const hasInternalAssignment = Boolean(value.internalTeamId || value.teamRole);
      if (hasInternalAssignment && value.primaryRole === "INTERNAL_OFFICER" && (!value.internalTeamId || value.teamRole !== "MEMBER")) {
        context.addIssue({
          code: z4.ZodIssueCode.custom,
          path: ["internalTeamId"],
          message: "C\xE1n b\u1ED9 n\u1ED9i b\u1ED9 ph\u1EA3i thu\u1ED9c m\u1ED9t nh\xF3m v\u1EDBi vai tr\xF2 th\xE0nh vi\xEAn"
        });
      }
      if (hasInternalAssignment && value.primaryRole === "INTERNAL_APPROVER" && (!value.internalTeamId || value.teamRole !== "LEAD")) {
        context.addIssue({
          code: z4.ZodIssueCode.custom,
          path: ["teamRole"],
          message: "Ng\u01B0\u1EDDi ki\u1EC3m so\xE1t duy\u1EC7t c\u1EE7a nh\xF3m ph\u1EA3i l\xE0 tr\u01B0\u1EDFng nh\xF3m"
        });
      }
      if (value.teamRole && !value.internalTeamId) {
        context.addIssue({
          code: z4.ZodIssueCode.custom,
          path: ["internalTeamId"],
          message: "teamRole y\xEAu c\u1EA7u internalTeamId"
        });
      }
      if (value.coplusRole) {
        const missing2 = capabilitiesForCoPlusRole(value.coplusRole).filter((capability) => !value.roles.includes(capability));
        if (missing2.length) {
          context.addIssue({
            code: z4.ZodIssueCode.custom,
            path: ["coplusRole"],
            message: `Vai tr\xF2 ${value.coplusRole} c\u1EA7n th\xEAm quy\u1EC1n: ${missing2.join(", ")}`
          });
        }
      }
    });
    BulkUserImportSchema = z4.object({
      rows: z4.array(z4.object({
        rowNumber: z4.number().int().min(2),
        user: CreateUserSchema
      })).min(1).max(500)
    });
    ResetUserPasswordSchema = z4.object({
      password: z4.string().min(12, "M\u1EADt kh\u1EA9u t\u1ED1i thi\u1EC3u 12 k\xFD t\u1EF1").max(200).optional()
    });
  }
});

// shared/contracts/org.ts
import { z as z5 } from "zod";
var CreateOrgUnitSchema, UpdateOrgUnitSchema, BulkOrgUnitImportSchema;
var init_org = __esm({
  "shared/contracts/org.ts"() {
    "use strict";
    CreateOrgUnitSchema = z5.object({
      code: z5.string().min(1).max(50),
      name: z5.string().min(1).max(200),
      type: z5.enum(["HEAD_OFFICE", "INTERNAL_TEAM", "CLUSTER", "BRANCH", "DEPARTMENT"]),
      // IDs are opaque strings at the HTTP boundary; PostgreSQL uses UUIDs while local mode uses readable seed IDs.
      parentId: z5.string().min(1).optional(),
      leaderUserId: z5.string().min(1).optional(),
      isActive: z5.boolean().default(true),
      metadata: z5.record(z5.string(), z5.any()).optional()
    });
    UpdateOrgUnitSchema = z5.object({
      code: z5.string().trim().min(1).max(50).optional(),
      name: z5.string().trim().min(1).max(200).optional(),
      parentId: z5.string().trim().min(1).nullable().optional(),
      leaderUserId: z5.string().trim().min(1).nullable().optional(),
      isActive: z5.boolean().optional(),
      metadata: z5.record(z5.string(), z5.any()).nullable().optional(),
      expectedUpdatedAt: z5.string().datetime()
    }).refine((value) => Object.keys(value).some((key) => key !== "expectedUpdatedAt"), {
      message: "C\u1EA7n c\xF3 \xEDt nh\u1EA5t m\u1ED9t thay \u0111\u1ED5i cho \u0111\u01A1n v\u1ECB."
    });
    BulkOrgUnitImportSchema = z5.object({
      rows: z5.array(z5.object({ rowNumber: z5.number().int().positive(), unit: CreateOrgUnitSchema })).min(1).max(1e3)
    });
  }
});

// shared/contracts/channels.ts
import { z as z6 } from "zod";
var UserRoleSchema2, WorkflowStatusSchema, DynamicFieldDefinitionSchema, ReportFormBlockSchema, ReportFormTemplateSchema, DynamicSchemaConfigSchema, ButtonActionConfigSchema, DynamicWorkflowStageSchema, DynamicWorkflowConfigSchema, SlaHolidayDateSchema, DynamicSlaConfigSchema, ReportChannelIntegrationConfigSchema, CreateReportSpreadsheetSchema, ReportChannelWritableFieldsSchema, CreateReportChannelSchema, UpdateReportChannelSchema;
var init_channels = __esm({
  "shared/contracts/channels.ts"() {
    "use strict";
    UserRoleSchema2 = z6.enum([
      "ADMIN",
      "SUPERVISOR",
      "INTERNAL_APPROVER",
      "INTERNAL_OFFICER",
      "BRANCH_CONTROLLER",
      "BRANCH_LEADER",
      "BRANCH_INPUT",
      "VIEWER"
    ]);
    WorkflowStatusSchema = z6.enum([
      "PENDING",
      "SUBMITTED_BRANCH",
      "SUBMITTED_BRANCH_LEADER",
      "SUBMITTED_INTERNAL",
      "REJECTED",
      "WAIVED_RESOLVED"
    ]);
    DynamicFieldDefinitionSchema = z6.object({
      fieldKey: z6.string().trim().min(2).max(80).regex(/^[a-z][a-z0-9_]*$/, "M\xE3 tr\u01B0\u1EDDng ch\u1EC9 g\u1ED3m ch\u1EEF th\u01B0\u1EDDng, s\u1ED1 v\xE0 d\u1EA5u g\u1EA1ch d\u01B0\u1EDBi."),
      label: z6.string().trim().min(2).max(150),
      dataType: z6.enum(["string", "number", "currency", "date", "select", "file", "textarea"]),
      isRequired: z6.boolean(),
      isSystemCoreField: z6.boolean().optional(),
      coreFieldRole: z6.enum([
        "CUSTOMER_IDENTIFIER",
        "ERROR_CODE",
        "ERROR_TITLE",
        "BRANCH_CODE",
        "CLUSTER_NAME",
        "EXPOSURE_AMOUNT",
        "DEADLINE"
      ]).optional(),
      dropdownOptions: z6.array(z6.object({ label: z6.string().trim().min(1), value: z6.string().trim().min(1) })).optional(),
      excelHeaderAliases: z6.array(z6.string().trim().min(1)).default([]),
      displayOrder: z6.number().int().nonnegative(),
      showInTableGrid: z6.boolean(),
      helpText: z6.string().trim().max(500).optional(),
      excelColumnIndex: z6.number().int().min(1).max(1e3).optional(),
      isEmphasized: z6.boolean().optional()
    }).superRefine((field, context) => {
      if (field.dataType === "select" && !field.dropdownOptions?.length) {
        context.addIssue({ code: z6.ZodIssueCode.custom, path: ["dropdownOptions"], message: "Tr\u01B0\u1EDDng l\u1EF1a ch\u1ECDn c\u1EA7n \xEDt nh\u1EA5t m\u1ED9t ph\u01B0\u01A1ng \xE1n." });
      }
      if (field.dataType === "file" && field.isRequired) {
        context.addIssue({ code: z6.ZodIssueCode.custom, path: ["isRequired"], message: "T\u1EC7p minh ch\u1EE9ng \u0111\u01B0\u1EE3c t\u1EA3i sau khi t\u1EA1o h\u1ED3 s\u01A1 n\xEAn kh\xF4ng th\u1EC3 \u0111\u1EB7t b\u1EAFt bu\u1ED9c trong form." });
      }
    });
    ReportFormBlockSchema = z6.object({
      id: z6.string().trim().min(1).max(100),
      type: z6.enum(["CAMPAIGN_CONTEXT", "SECTION", "SUBSECTION", "TEXT", "FIELD", "FIELD_GROUP", "DIVIDER"]),
      title: z6.string().trim().max(200).optional(),
      content: z6.string().trim().max(2e3).optional(),
      fieldKey: z6.string().trim().optional(),
      fieldKeys: z6.array(z6.string().trim().min(1)).max(30).optional(),
      width: z6.enum(["FULL", "HALF", "THIRD"])
    }).superRefine((block, context) => {
      if (block.type === "FIELD" && !block.fieldKey) context.addIssue({ code: z6.ZodIssueCode.custom, path: ["fieldKey"], message: "Block tr\u01B0\u1EDDng nh\u1EADp ph\u1EA3i g\u1EAFn v\u1EDBi m\u1ED9t tr\u01B0\u1EDDng." });
      if (block.type === "FIELD_GROUP" && !block.fieldKeys?.length) context.addIssue({ code: z6.ZodIssueCode.custom, path: ["fieldKeys"], message: "Nh\xF3m tr\u01B0\u1EDDng ph\u1EA3i c\xF3 \xEDt nh\u1EA5t m\u1ED9t tr\u01B0\u1EDDng." });
    });
    ReportFormTemplateSchema = z6.object({
      name: z6.string().trim().min(2).max(200),
      source: z6.enum(["MANUAL", "EXCEL"]),
      sourceFileName: z6.string().trim().max(255).optional(),
      sheetName: z6.string().trim().max(100).optional(),
      presentationMode: z6.enum(["CASE_REVIEW", "EXCEL_GRID", "FORM_ONLY"]).default("CASE_REVIEW"),
      allowEvidenceAttachments: z6.boolean().default(true),
      blocks: z6.array(ReportFormBlockSchema).max(150)
    });
    DynamicSchemaConfigSchema = z6.object({
      tableName: z6.string().trim().min(1).max(100),
      fields: z6.array(DynamicFieldDefinitionSchema).max(100),
      excelHeaderRowIndex: z6.number().int().min(1).max(100),
      dataStartRowIndex: z6.number().int().min(2).max(1e3),
      formTemplate: ReportFormTemplateSchema.optional()
    }).superRefine((schema, context) => {
      const keys = schema.fields.map((field) => field.fieldKey);
      if (new Set(keys).size !== keys.length) {
        context.addIssue({ code: z6.ZodIssueCode.custom, path: ["fields"], message: "M\xE3 tr\u01B0\u1EDDng kh\xF4ng \u0111\u01B0\u1EE3c tr\xF9ng nhau." });
      }
      const coreRoles = schema.fields.flatMap((field) => field.coreFieldRole ? [field.coreFieldRole] : []);
      if (new Set(coreRoles).size !== coreRoles.length) {
        context.addIssue({ code: z6.ZodIssueCode.custom, path: ["fields"], message: "M\u1ED7i tr\u01B0\u1EDDng h\u1EC7 th\u1ED1ng ch\u1EC9 \u0111\u01B0\u1EE3c \xE1nh x\u1EA1 m\u1ED9t l\u1EA7n." });
      }
      const blockIds = schema.formTemplate?.blocks.map((block) => block.id) ?? [];
      if (new Set(blockIds).size !== blockIds.length) {
        context.addIssue({ code: z6.ZodIssueCode.custom, path: ["formTemplate", "blocks"], message: "M\xE3 block kh\xF4ng \u0111\u01B0\u1EE3c tr\xF9ng nhau." });
      }
      const knownFields = new Set(keys);
      schema.formTemplate?.blocks.forEach((block, index) => {
        const references = block.type === "FIELD" ? [block.fieldKey] : block.type === "FIELD_GROUP" ? block.fieldKeys : [];
        references?.filter(Boolean).forEach((fieldKey) => {
          if (!knownFields.has(fieldKey)) context.addIssue({ code: z6.ZodIssueCode.custom, path: ["formTemplate", "blocks", index], message: "Block \u0111ang g\u1EAFn v\u1EDBi tr\u01B0\u1EDDng kh\xF4ng t\u1ED3n t\u1EA1i." });
        });
      });
    });
    ButtonActionConfigSchema = z6.object({
      buttonId: z6.string().trim().min(1),
      buttonLabel: z6.string().trim().min(2).max(100),
      buttonColor: z6.enum(["green", "red", "blue", "amber", "purple", "slate"]),
      targetStatusCode: WorkflowStatusSchema,
      allowedRoles: z6.array(UserRoleSchema2).min(1),
      requireReasonNotes: z6.boolean(),
      requireFileAttachment: z6.boolean().optional(),
      sendEmailNotification: z6.boolean(),
      emailRecipientRoles: z6.array(UserRoleSchema2)
    });
    DynamicWorkflowStageSchema = z6.object({
      stageId: z6.string().trim().min(1),
      stageName: z6.string().trim().min(2).max(150),
      statusCode: WorkflowStatusSchema,
      allowedRoles: z6.array(UserRoleSchema2).min(1),
      availableButtons: z6.array(ButtonActionConfigSchema),
      maxExecutionHours: z6.number().int().positive().max(8760).optional()
    });
    DynamicWorkflowConfigSchema = z6.object({
      id: z6.string().trim().min(1),
      channelId: z6.string(),
      workflowType: z6.enum(["ONE_TIER", "TWO_TIER", "THREE_TIER"]),
      stages: z6.array(DynamicWorkflowStageSchema).min(2).max(4)
    });
    SlaHolidayDateSchema = z6.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Ng\xE0y ngh\u1EC9 ph\u1EA3i nh\u1EADp theo d\u1EA1ng DD/MM/YYYY").refine((value) => {
      const [year, month, day] = value.split("-").map(Number);
      const date = new Date(Date.UTC(year, month - 1, day));
      return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
    }, "Ng\xE0y ngh\u1EC9 kh\xF4ng h\u1EE3p l\u1EC7");
    DynamicSlaConfigSchema = z6.object({
      defaultDays: z6.number().int().min(1).max(365),
      highRiskDays: z6.number().int().min(1).max(365),
      mediumRiskDays: z6.number().int().min(1).max(365),
      lowRiskDays: z6.number().int().min(1).max(365),
      escalationAfterDaysOverdue: z6.number().int().min(0).max(90),
      reminderDaysBefore: z6.array(z6.number().int().min(0).max(365)).max(20),
      businessDaysOnly: z6.boolean().default(false),
      holidayDates: z6.array(SlaHolidayDateSchema).max(366).default([]).refine((values) => new Set(values).size === values.length, "Ng\xE0y ngh\u1EC9 kh\xF4ng \u0111\u01B0\u1EE3c tr\xF9ng l\u1EB7p")
    });
    ReportChannelIntegrationConfigSchema = z6.object({
      googleSheets: z6.object({
        enabled: z6.boolean(),
        spreadsheetId: z6.string().trim().max(300).optional(),
        sheetName: z6.string().trim().min(1).max(100),
        syncMode: z6.enum(["APPEND", "UPSERT"])
      }),
      email: z6.object({
        enabled: z6.boolean(),
        sendOnSubmission: z6.boolean(),
        sendBeforeDeadline: z6.boolean(),
        sendWhenOverdue: z6.boolean(),
        sendTime: z6.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
        recipientRoles: z6.array(UserRoleSchema2),
        additionalRecipients: z6.array(z6.string().email()).max(50),
        subjectTemplate: z6.string().trim().min(3).max(250)
      })
    });
    CreateReportSpreadsheetSchema = z6.object({
      reportName: z6.string().trim().min(3).max(255),
      sheetName: z6.string().trim().min(1).max(100),
      columns: z6.array(z6.object({
        key: z6.string().trim().min(1).max(150),
        label: z6.string().trim().min(1).max(255)
      })).min(1).max(200)
    });
    ReportChannelWritableFieldsSchema = z6.object({
      code: z6.string().trim().min(2).max(100).regex(/^[A-Z0-9_]+$/, "M\xE3 lo\u1EA1i b\xE1o c\xE1o ch\u1EC9 g\u1ED3m ch\u1EEF in hoa, s\u1ED1 v\xE0 d\u1EA5u g\u1EA1ch d\u01B0\u1EDBi."),
      name: z6.string().trim().min(3).max(255),
      description: z6.string().trim().max(2e3).default(""),
      category: z6.enum(["REGULAR_AUDIT", "THEMATIC_AUDIT", "COMPLIANCE_AML", "OPERATIONAL_RISK", "CREDIT_INSPECTION", "BRANCH_REPORT"]),
      icon: z6.string().trim().min(1).max(50).default("FileSpreadsheet"),
      badgeColor: z6.string().trim().min(1).max(50).default("teal"),
      inputMethods: z6.array(z6.enum(["EXCEL_IMPORT", "WEB_FORM", "API"])).min(1),
      issuingDepartment: z6.string().trim().min(2).max(255),
      isActive: z6.boolean().default(true),
      schemaConfig: DynamicSchemaConfigSchema,
      workflowConfig: DynamicWorkflowConfigSchema,
      slaConfig: DynamicSlaConfigSchema,
      integrationConfig: ReportChannelIntegrationConfigSchema
    });
    CreateReportChannelSchema = ReportChannelWritableFieldsSchema;
    UpdateReportChannelSchema = ReportChannelWritableFieldsSchema.partial().refine(
      (value) => Object.keys(value).length > 0,
      "C\u1EA7n \xEDt nh\u1EA5t m\u1ED9t n\u1ED9i dung c\u1EADp nh\u1EADt."
    );
  }
});

// shared/contracts/evidence.ts
import { z as z7 } from "zod";
var RevokeEvidenceSchema, EvidenceUploadMetadataSchema, CreateEvidenceUploadSessionSchema, CompleteEvidenceDirectUploadSchema, CompleteEvidenceScanSchema, canManageEvidenceAtBranch;
var init_evidence = __esm({
  "shared/contracts/evidence.ts"() {
    "use strict";
    RevokeEvidenceSchema = z7.object({
      reason: z7.string().trim().min(5).max(500)
    });
    EvidenceUploadMetadataSchema = z7.object({
      fileName: z7.string().trim().min(1).max(255),
      mimeType: z7.string().trim().min(1).max(150),
      fileSize: z7.number().int().positive().max(25 * 1024 * 1024),
      sha256Checksum: z7.string().regex(/^[a-f0-9]{64}$/i)
    });
    CreateEvidenceUploadSessionSchema = EvidenceUploadMetadataSchema;
    CompleteEvidenceDirectUploadSchema = EvidenceUploadMetadataSchema.extend({
      driveFileId: z7.string().trim().min(1).max(255)
    });
    CompleteEvidenceScanSchema = z7.object({
      verdict: z7.enum(["CLEAN", "REJECTED"]),
      sha256Checksum: z7.string().regex(/^[a-f0-9]{64}$/i),
      provider: z7.string().trim().min(1).max(100).optional(),
      scanReference: z7.string().trim().min(1).max(255).optional(),
      detail: z7.string().trim().min(1).max(500).optional()
    });
    canManageEvidenceAtBranch = (status) => status === "PENDING" || status === "REJECTED";
  }
});

// shared/contracts/workflow.ts
import { z as z8 } from "zod";
var stageCommands, nextApproverUserId, ApproverSelectionsSchema, SubmitBranchCommandSchema, BranchControlApproveCommandSchema, BranchControlRejectCommandSchema, BranchLeaderApproveCommandSchema, BranchLeaderRejectCommandSchema, SetFindingSpecialCaseSchema, ReassignApprovalRouteSchema, InternalWaiveCommandSchema, InternalRejectCommandSchema;
var init_workflow = __esm({
  "shared/contracts/workflow.ts"() {
    "use strict";
    stageCommands = [
      "SUBMIT_BRANCH",
      "BRANCH_CONTROL_APPROVE",
      "BRANCH_CONTROL_REJECT",
      "BRANCH_LEADER_APPROVE",
      "BRANCH_LEADER_REJECT",
      "INTERNAL_WAIVE",
      "INTERNAL_REJECT"
    ];
    nextApproverUserId = z8.string().trim().min(1).max(120).optional();
    ApproverSelectionsSchema = z8.object({
      BRANCH_CONTROLLER: nextApproverUserId,
      BRANCH_LEADER: nextApproverUserId,
      INTERNAL_APPROVER: nextApproverUserId
    });
    SubmitBranchCommandSchema = z8.object({
      expectedVersion: z8.number().int().min(1),
      resolutionNotes: z8.string().min(5, "Gi\u1EA3i tr\xECnh kh\u1EAFc ph\u1EE5c b\u1EAFt bu\u1ED9c t\u1ED1i thi\u1EC3u 5 k\xFD t\u1EF1"),
      nextApproverUserId,
      approverSelections: ApproverSelectionsSchema.optional()
    });
    BranchControlApproveCommandSchema = z8.object({
      expectedVersion: z8.number().int().min(1),
      notes: z8.string().optional(),
      nextApproverUserId
    });
    BranchControlRejectCommandSchema = z8.object({
      expectedVersion: z8.number().int().min(1),
      reason: z8.string().min(5, "L\xFD do tr\u1EA3 v\u1EC1 b\u1EAFt bu\u1ED9c t\u1ED1i thi\u1EC3u 5 k\xFD t\u1EF1")
    });
    BranchLeaderApproveCommandSchema = z8.object({
      expectedVersion: z8.number().int().min(1),
      notes: z8.string().optional(),
      nextApproverUserId
    });
    BranchLeaderRejectCommandSchema = z8.object({
      expectedVersion: z8.number().int().min(1),
      reason: z8.string().min(5, "L\xFD do tr\u1EA3 v\u1EC1 b\u1EAFt bu\u1ED9c t\u1ED1i thi\u1EC3u 5 k\xFD t\u1EF1")
    });
    SetFindingSpecialCaseSchema = z8.object({
      isSpecialCase: z8.boolean(),
      expectedVersion: z8.number().int().min(1)
    });
    ReassignApprovalRouteSchema = z8.object({
      expectedVersion: z8.number().int().min(1),
      stage: z8.enum(["BRANCH_CONTROLLER", "BRANCH_LEADER", "INTERNAL_APPROVER"]),
      assigneeUserId: z8.string().trim().min(1).max(120),
      reason: z8.string().trim().min(5).max(2e3),
      validUntil: z8.string().datetime({ offset: true }).optional()
    });
    InternalWaiveCommandSchema = z8.object({
      expectedVersion: z8.number().int().min(1),
      decisionNumber: z8.string().min(2, "S\u1ED1 c\xF4ng v\u0103n/quy\u1EBFt \u0111\u1ECBnh b\u1ECF l\u1ED7i b\u1EAFt bu\u1ED9c"),
      notes: z8.string().optional()
    });
    InternalRejectCommandSchema = z8.object({
      expectedVersion: z8.number().int().min(1),
      reason: z8.string().min(5, "L\xFD do t\u1EEB ch\u1ED1i b\u1ECF l\u1ED7i b\u1EAFt bu\u1ED9c t\u1ED1i thi\u1EC3u 5 k\xFD t\u1EF1"),
      regulatoryBasis: z8.string().optional()
    });
  }
});

// shared/contracts/handover.ts
import { z as z9 } from "zod";
var HANDOVER_MAX_ITEMS, HandoverItemSchema, ExecuteHandoverSchema;
var init_handover = __esm({
  "shared/contracts/handover.ts"() {
    "use strict";
    HANDOVER_MAX_ITEMS = 500;
    HandoverItemSchema = z9.object({
      findingId: z9.string().trim().min(1).max(120),
      stage: z9.enum(["BRANCH_CONTROLLER", "BRANCH_LEADER", "INTERNAL_APPROVER"]),
      expectedVersion: z9.number().int().min(1)
    });
    ExecuteHandoverSchema = z9.object({
      fromUserId: z9.string().trim().min(1).max(120),
      toUserId: z9.string().trim().min(1).max(120),
      reason: z9.string().trim().min(5, "L\xFD do b\xE0n giao b\u1EAFt bu\u1ED9c t\u1ED1i thi\u1EC3u 5 k\xFD t\u1EF1").max(2e3),
      items: z9.array(HandoverItemSchema).min(1).max(HANDOVER_MAX_ITEMS)
    });
  }
});

// shared/contracts/sla.ts
import { z as z10 } from "zod";
var CreateSlaExtensionRequestSchema, DecideSlaExtensionSchema;
var init_sla = __esm({
  "shared/contracts/sla.ts"() {
    "use strict";
    CreateSlaExtensionRequestSchema = z10.object({
      requestedDeadline: z10.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Ng\xE0y ph\u1EA3i nh\u1EADp theo d\u1EA1ng DD/MM/YYYY"),
      reason: z10.string().min(10, "L\xFD do xin gia h\u1EA1n b\u1EAFt bu\u1ED9c t\u1ED1i thi\u1EC3u 10 k\xFD t\u1EF1"),
      evidenceDriveUrl: z10.string().url().optional()
    });
    DecideSlaExtensionSchema = z10.object({
      action: z10.enum(["APPROVE", "REJECT"]),
      notes: z10.string().optional()
    });
  }
});

// shared/contracts/ingestion.ts
import { z as z11 } from "zod";
function oneClientIdPerRow(value, context) {
  if (value.clientIds && (value.clientIds.length !== value.rows.length || new Set(value.clientIds).size !== value.clientIds.length)) {
    context.addIssue({ code: z11.ZodIssueCode.custom, path: ["clientIds"], message: "M\u1ED7i d\xF2ng c\u1EA7n \u0111\xFAng m\u1ED9t m\xE3 h\u1ED3 s\u01A1 ri\xEAng." });
  }
}
var CalendarDateSchema, WebFormFindingSchema, clientIdsSchema, BulkFindingImportSchema, StageFindingImportSchema, CommitStagedFindingImportSchema, ScheduleStagedFindingImportSchema, compactIdentifier, buildFindingBusinessKey;
var init_ingestion = __esm({
  "shared/contracts/ingestion.ts"() {
    "use strict";
    init_common();
    CalendarDateSchema = z11.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Ng\xE0y ph\u1EA3i nh\u1EADp theo d\u1EA1ng DD/MM/YYYY").refine((value) => {
      const [year, month, day] = value.split("-").map(Number);
      const date = new Date(Date.UTC(year, month - 1, day));
      return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
    }, "Ng\xE0y l\u1ECBch kh\xF4ng h\u1EE3p l\u1EC7");
    WebFormFindingSchema = z11.object({
      campaignId: z11.string().min(1).optional(),
      channelId: z11.string().min(1),
      cif: z11.string().min(3).max(20),
      customerName: z11.string().min(2).max(255),
      clusterName: z11.string().min(2),
      branchCode: z11.string().min(1),
      branchName: z11.string().min(2),
      department: z11.string().optional(),
      decisionNo: z11.string().optional(),
      auditDate: CalendarDateSchema.optional(),
      deadlineDate: CalendarDateSchema.optional(),
      loanGroup: z11.string().trim().min(1).optional(),
      collateralValue: z11.number().nonnegative().optional(),
      loanPurpose: z11.string().trim().min(1).max(2e3).optional(),
      errorCode: z11.string().min(2),
      errorGroup: z11.string().optional(),
      errorTitle: z11.string().min(3),
      description: z11.string().min(5),
      quantity: z11.number().int().positive().optional(),
      exposureAmount: z11.number().nonnegative().default(0),
      // Provenance carried over from the upstream CoPlus inspection record.
      inspectionTeamCode: z11.string().trim().min(1).max(50).optional(),
      sourceRecordCode: z11.string().trim().min(1).max(60).optional(),
      businessLine: z11.enum(BUSINESS_LINES).optional(),
      riskLevel: z11.enum(RISK_LEVELS).optional(),
      penaltyProposalCode: z11.string().trim().min(1).max(30).optional(),
      referenceDocument: z11.string().trim().min(1).max(500).optional(),
      creditBalance: z11.number().nonnegative().optional(),
      officerName: z11.string().optional(),
      deptHeadName: z11.string().optional(),
      inspectorName: z11.string().optional(),
      customPayload: z11.record(z11.string(), z11.any()).optional()
    });
    clientIdsSchema = z11.array(z11.string().regex(/^find-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)).optional();
    BulkFindingImportSchema = z11.object({
      sourceFileName: z11.string().trim().min(1).max(255),
      sourceType: z11.enum(["XLSX", "ZIP_XLSX", "CLIPBOARD", "DOCX", "PDF", "API_BULK", "WEB_FORM"]).default("API_BULK"),
      atomic: z11.boolean().optional(),
      rows: z11.array(WebFormFindingSchema).min(1).max(5e3),
      clientIds: clientIdsSchema
    }).superRefine((value, context) => {
      oneClientIdPerRow(value, context);
      if (value.sourceType !== "API_BULK" && value.rows.some((row) => !row.campaignId?.trim())) {
        context.addIssue({ code: z11.ZodIssueCode.custom, path: ["rows"], message: "Chuy\xEAn \u0111\u1EC1 l\xE0 b\u1EAFt bu\u1ED9c \u0111\u1ED1i v\u1EDBi d\u1EEF li\u1EC7u nh\u1EADp t\u1EEB giao di\u1EC7n." });
      }
      if (value.sourceType !== "API_BULK" && value.rows.some((row) => row.channelId !== value.rows[0]?.channelId || row.campaignId !== value.rows[0]?.campaignId)) {
        context.addIssue({ code: z11.ZodIssueCode.custom, path: ["rows"], message: "M\u1ED9t l\u1EA7n nh\u1EADp ch\u1EC9 \u0111\u01B0\u1EE3c d\xF9ng m\u1ED9t lo\u1EA1i b\xE1o c\xE1o v\xE0 m\u1ED9t chuy\xEAn \u0111\u1EC1." });
      }
    });
    StageFindingImportSchema = z11.object({
      sourceFileName: z11.string().trim().min(1).max(255),
      sourceType: z11.enum(["XLSX", "ZIP_XLSX", "CLIPBOARD", "DOCX", "PDF", "API_BULK", "WEB_FORM"]).default("API_BULK"),
      rows: z11.array(z11.record(z11.string(), z11.unknown())).min(1).max(5e3),
      clientIds: clientIdsSchema
    }).superRefine(oneClientIdPerRow);
    CommitStagedFindingImportSchema = z11.object({
      maxRows: z11.coerce.number().int().min(1).max(1e3).default(250),
      allowPartial: z11.boolean().default(false)
    });
    ScheduleStagedFindingImportSchema = z11.object({
      maxRows: z11.coerce.number().int().min(1).max(1e3).default(250)
    });
    compactIdentifier = (value) => (value || "").trim().replace(/\s+/g, " ");
    buildFindingBusinessKey = (finding) => [
      compactIdentifier(finding.channelId),
      compactIdentifier(finding.campaignId),
      compactIdentifier(finding.branchCode).replace(/^[A-Z](?=\d)/i, ""),
      compactIdentifier(finding.cif).replace(/\s+/g, ""),
      compactIdentifier(finding.errorCode).toUpperCase(),
      compactIdentifier(finding.decisionNo)
    ].join("|");
  }
});

// shared/contracts/findings.ts
import { z as z12 } from "zod";
var WorkspaceTargetCommandSchema, SetWorkspacePrioritySchema, CreateFindingSubItemSchema, ReviewFindingSubItemsSchema;
var init_findings = __esm({
  "shared/contracts/findings.ts"() {
    "use strict";
    WorkspaceTargetCommandSchema = z12.object({
      targetType: z12.enum(["CLUSTER", "BRANCH", "CUSTOMER"]),
      clusterName: z12.string().trim().min(1).max(200).optional(),
      branchCode: z12.string().trim().min(1).max(50).optional(),
      cif: z12.string().trim().min(1).max(100).optional()
    }).superRefine((value, context) => {
      if (value.targetType === "CLUSTER" && !value.clusterName) context.addIssue({ code: z12.ZodIssueCode.custom, path: ["clusterName"], message: "C\u1EE5m \u0111\u1ECBa b\xE0n l\xE0 b\u1EAFt bu\u1ED9c." });
      if (value.targetType === "BRANCH" && !value.branchCode) context.addIssue({ code: z12.ZodIssueCode.custom, path: ["branchCode"], message: "Chi nh\xE1nh l\xE0 b\u1EAFt bu\u1ED9c." });
      if (value.targetType === "CUSTOMER" && (!value.branchCode || !value.cif)) context.addIssue({ code: z12.ZodIssueCode.custom, path: ["cif"], message: "Kh\xE1ch h\xE0ng v\xE0 chi nh\xE1nh l\xE0 b\u1EAFt bu\u1ED9c." });
    });
    SetWorkspacePrioritySchema = z12.object({
      isPriority: z12.boolean()
    });
    CreateFindingSubItemSchema = z12.object({
      content: z12.string().trim().min(5).max(1e3),
      /** Phiên bản hồ sơ người dùng đang xem; gửi lặp sau khi đã thêm thì lệch phiên bản và bị từ chối thay vì nhân đôi ý. */
      expectedVersion: z12.number().int().min(1)
    });
    ReviewFindingSubItemsSchema = z12.object({
      decisions: z12.array(z12.object({
        subItemId: z12.string().min(1),
        decision: z12.enum(["ACCEPT", "RETURN"])
      })).min(1),
      reviewNote: z12.string().trim().min(5).max(2e3)
    });
  }
});

// shared/contracts/dashboards.ts
import { z as z13 } from "zod";
function formatReportMetricValue(value, format) {
  const decimals = format?.decimals ?? 0;
  const text = value.toLocaleString("vi-VN", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  return format?.suffix ? `${text} ${format.suffix}` : text;
}
function reportHighlightTone(value, format) {
  const rule = format?.highlight;
  if (!rule) return void 0;
  const hit = rule.operator === "gt" ? value > rule.value : rule.operator === "gte" ? value >= rule.value : rule.operator === "lt" ? value < rule.value : value <= rule.value;
  return hit ? rule.tone : void 0;
}
var ReportFilterSchema, ReportColumnSchema, REPORT_FIELD_KEYS, ReportFieldKeySchema, REPORT_OPERATOR_KEYS, ReportOperatorKeySchema, REPORT_METRIC_KEYS, ReportMetricKeySchema, TEXT_OPERATORS, ENUM_OPERATORS, RANGE_OPERATORS, REPORT_FIELD_CATALOG, REPORT_OPERATOR_CATALOG, isHiddenForRoles, REPORT_METRIC_CATALOG, firstDuplicateLabel, ReportHiddenRoleSchema, ReportCatalogFieldConfigurationInputSchema, ReportCatalogMetricConfigurationInputSchema, UpdateReportCatalogConfigurationSchema, ReportRuleValueSchema, ReportFilterRuleSchema, ReportRunRequestSchema, REPORT_HIGHLIGHT_TONES, ReportMetricFormatSchema, ReportPresentationOptionsSchema, ReportExportSectionSchema, ReportExportRequestSchema, REPORT_DEFINITION_VISIBILITIES, ReportDefinitionVisibilitySchema, ReportShareRoleSchema, CreateReportDefinitionSchema, UpdateReportDefinitionSchema, CreateDashboardDefinitionSchema, ReportExportLogSchema, ReportDrillRequestSchema, preset, REPORT_PRESETS;
var init_dashboards = __esm({
  "shared/contracts/dashboards.ts"() {
    "use strict";
    ReportFilterSchema = z13.object({
      branchCode: z13.string().trim().min(1).max(50).optional(),
      department: z13.string().trim().min(1).max(255).optional(),
      workflowStatus: z13.enum(["PENDING", "SUBMITTED_BRANCH", "SUBMITTED_BRANCH_LEADER", "SUBMITTED_INTERNAL", "REJECTED", "WAIVED_RESOLVED"]).optional(),
      errorCode: z13.string().trim().min(2).max(50).optional(),
      dateFrom: z13.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      dateTo: z13.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()
    }).superRefine((value, context) => {
      if (value.dateFrom && value.dateTo && value.dateFrom > value.dateTo) {
        context.addIssue({ code: z13.ZodIssueCode.custom, path: ["dateTo"], message: "dateTo ph\u1EA3i l\u1EDBn h\u01A1n ho\u1EB7c b\u1EB1ng dateFrom" });
      }
    });
    ReportColumnSchema = z13.enum([
      "cif",
      "customerName",
      "clusterName",
      "branchCode",
      "branchName",
      "department",
      "officerName",
      "errorCode",
      "errorTitle",
      "description",
      "workflowStatus",
      "creditBalance",
      "exposureAmount",
      "deadlineDate"
    ]);
    REPORT_FIELD_KEYS = [
      "dimension.channel",
      "dimension.campaign",
      "dimension.campaign_decision",
      "dimension.cluster",
      "dimension.branch",
      "dimension.department",
      "dimension.cif",
      "dimension.customer",
      "dimension.officer",
      "dimension.error_code",
      "dimension.error_group",
      "dimension.workflow_status",
      "dimension.sla_status",
      // Carried over from the CoPlus inspection record so its Report Builder columns are reproducible.
      "dimension.inspection_team",
      "dimension.source_record",
      "dimension.business_line",
      "dimension.risk_level",
      "dimension.penalty_proposal",
      "date.audit",
      "date.deadline",
      "measure.credit_balance",
      "measure.collateral_value",
      "measure.exposure",
      "measure.quantity",
      "flag.overdue"
    ];
    ReportFieldKeySchema = z13.enum(REPORT_FIELD_KEYS);
    REPORT_OPERATOR_KEYS = [
      "op.eq",
      "op.neq",
      "op.contains",
      "op.in",
      "op.gte",
      "op.lte",
      "op.between",
      "op.is_true",
      "op.is_false"
    ];
    ReportOperatorKeySchema = z13.enum(REPORT_OPERATOR_KEYS);
    REPORT_METRIC_KEYS = [
      "metric.customer_count",
      "metric.finding_count",
      "metric.exposure_sum",
      "metric.credit_balance_sum",
      "metric.collateral_value_sum",
      "metric.quantity_sum",
      "metric.overdue_count",
      "metric.resolved_count",
      "metric.remediation_rate"
    ];
    ReportMetricKeySchema = z13.enum(REPORT_METRIC_KEYS);
    TEXT_OPERATORS = ["op.eq", "op.neq", "op.contains", "op.in"];
    ENUM_OPERATORS = ["op.eq", "op.neq", "op.in"];
    RANGE_OPERATORS = ["op.eq", "op.neq", "op.gte", "op.lte", "op.between"];
    REPORT_FIELD_CATALOG = [
      { key: "dimension.channel", label: "K\xEAnh d\u1EEF li\u1EC7u", category: "DIMENSION", valueType: "ENUM", operators: ENUM_OPERATORS, groupable: true, exportable: true },
      { key: "dimension.campaign", label: "Chuy\xEAn \u0111\u1EC1", category: "DIMENSION", valueType: "ENUM", operators: ENUM_OPERATORS, groupable: true, exportable: true },
      { key: "dimension.campaign_decision", label: "Quy\u1EBFt \u0111\u1ECBnh chuy\xEAn \u0111\u1EC1", category: "DIMENSION", valueType: "TEXT", operators: TEXT_OPERATORS, groupable: true, exportable: true },
      { key: "dimension.cluster", label: "C\u1EE5m \u0111\u1ECBa b\xE0n", category: "DIMENSION", valueType: "ENUM", operators: ENUM_OPERATORS, groupable: true, exportable: true },
      { key: "dimension.branch", label: "Chi nh\xE1nh", category: "DIMENSION", valueType: "ENUM", operators: ENUM_OPERATORS, groupable: true, exportable: true },
      { key: "dimension.department", label: "Ph\xF2ng / PGD", category: "DIMENSION", valueType: "ENUM", operators: ENUM_OPERATORS, groupable: true, exportable: true },
      { key: "dimension.cif", label: "CIF", category: "DIMENSION", valueType: "TEXT", operators: TEXT_OPERATORS, groupable: true, exportable: true },
      { key: "dimension.customer", label: "T\xEAn kh\xE1ch h\xE0ng", category: "DIMENSION", valueType: "TEXT", operators: TEXT_OPERATORS, groupable: true, exportable: true },
      { key: "dimension.officer", label: "C\xE1n b\u1ED9 QLKH", category: "DIMENSION", valueType: "TEXT", operators: TEXT_OPERATORS, groupable: true, exportable: true },
      { key: "dimension.error_code", label: "M\xE3 l\u1ED7i", category: "DIMENSION", valueType: "ENUM", operators: ENUM_OPERATORS, groupable: true, exportable: true },
      { key: "dimension.error_group", label: "Nh\xF3m l\u1ED7i", category: "DIMENSION", valueType: "ENUM", operators: ENUM_OPERATORS, groupable: true, exportable: true },
      { key: "dimension.workflow_status", label: "Tr\u1EA1ng th\xE1i x\u1EED l\xFD", category: "DIMENSION", valueType: "ENUM", operators: ENUM_OPERATORS, groupable: true, exportable: true },
      { key: "dimension.sla_status", label: "Tr\u1EA1ng th\xE1i SLA", category: "DIMENSION", valueType: "ENUM", operators: ENUM_OPERATORS, groupable: true, exportable: true },
      { key: "dimension.inspection_team", label: "M\xE3 \u0111o\xE0n ki\u1EC3m tra", category: "DIMENSION", valueType: "ENUM", operators: ENUM_OPERATORS, groupable: true, exportable: true },
      { key: "dimension.source_record", label: "M\xE3 ti\u1EC3u bi\xEAn b\u1EA3n", category: "DIMENSION", valueType: "TEXT", operators: TEXT_OPERATORS, groupable: true, exportable: true },
      { key: "dimension.business_line", label: "Lo\u1EA1i nghi\u1EC7p v\u1EE5", category: "DIMENSION", valueType: "ENUM", operators: ENUM_OPERATORS, groupable: true, exportable: true },
      { key: "dimension.risk_level", label: "M\u1EE9c \u0111\u1ED9 r\u1EE7i ro", category: "DIMENSION", valueType: "ENUM", operators: ENUM_OPERATORS, groupable: true, exportable: true },
      { key: "dimension.penalty_proposal", label: "\u0110\u1EC1 xu\u1EA5t x\u1EED ph\u1EA1t", category: "DIMENSION", valueType: "TEXT", operators: TEXT_OPERATORS, groupable: true, exportable: true },
      { key: "date.audit", label: "Ng\xE0y ki\u1EC3m tra", category: "DATE", valueType: "DATE", operators: RANGE_OPERATORS, groupable: true, exportable: true },
      { key: "date.deadline", label: "H\u1EA1n x\u1EED l\xFD", category: "DATE", valueType: "DATE", operators: RANGE_OPERATORS, groupable: true, exportable: true },
      { key: "measure.credit_balance", label: "D\u01B0 n\u1EE3", category: "MEASURE", valueType: "NUMBER", operators: RANGE_OPERATORS, groupable: false, exportable: true },
      { key: "measure.collateral_value", label: "Gi\xE1 tr\u1ECB TSB\u0110", category: "MEASURE", valueType: "NUMBER", operators: RANGE_OPERATORS, groupable: false, exportable: true },
      { key: "measure.exposure", label: "Gi\xE1 tr\u1ECB \u1EA3nh h\u01B0\u1EDFng", category: "MEASURE", valueType: "NUMBER", operators: RANGE_OPERATORS, groupable: false, exportable: true },
      { key: "measure.quantity", label: "S\u1ED1 l\u01B0\u1EE3ng sai s\xF3t", category: "MEASURE", valueType: "NUMBER", operators: RANGE_OPERATORS, groupable: false, exportable: true },
      { key: "flag.overdue", label: "Qu\xE1 h\u1EA1n", category: "FLAG", valueType: "BOOLEAN", operators: ["op.is_true", "op.is_false"], groupable: true, exportable: true }
    ];
    REPORT_OPERATOR_CATALOG = [
      { key: "op.eq", label: "B\u1EB1ng", requires: "VALUE" },
      { key: "op.neq", label: "Kh\xE1c", requires: "VALUE" },
      { key: "op.contains", label: "C\xF3 ch\u1EE9a", requires: "VALUE" },
      { key: "op.in", label: "Thu\u1ED9c danh s\xE1ch", requires: "VALUES" },
      { key: "op.gte", label: "L\u1EDBn h\u01A1n ho\u1EB7c b\u1EB1ng", requires: "VALUE" },
      { key: "op.lte", label: "Nh\u1ECF h\u01A1n ho\u1EB7c b\u1EB1ng", requires: "VALUE" },
      { key: "op.between", label: "Trong kho\u1EA3ng", requires: "RANGE" },
      { key: "op.is_true", label: "\u0110\xFAng", requires: "NONE" },
      { key: "op.is_false", label: "Sai", requires: "NONE" }
    ];
    isHiddenForRoles = (item, roles) => {
      const hidden = item.hiddenForRoles ?? [];
      return roles.length > 0 && !roles.includes("ADMIN") && roles.every((role) => hidden.includes(role));
    };
    REPORT_METRIC_CATALOG = [
      { key: "metric.customer_count", label: "Kh\xE1ch h\xE0ng", unit: "COUNT" },
      { key: "metric.finding_count", label: "M\xE3 l\u1ED7i", unit: "COUNT" },
      { key: "metric.exposure_sum", label: "T\u1ED5ng gi\xE1 tr\u1ECB \u1EA3nh h\u01B0\u1EDFng", unit: "MILLION_VND" },
      { key: "metric.credit_balance_sum", label: "T\u1ED5ng d\u01B0 n\u1EE3 kh\xE1ch h\xE0ng", unit: "MILLION_VND" },
      { key: "metric.collateral_value_sum", label: "T\u1ED5ng gi\xE1 tr\u1ECB TSB\u0110", unit: "MILLION_VND" },
      { key: "metric.quantity_sum", label: "T\u1ED5ng s\u1ED1 l\u01B0\u1EE3ng sai s\xF3t", unit: "COUNT" },
      { key: "metric.overdue_count", label: "Sai s\xF3t qu\xE1 h\u1EA1n", unit: "COUNT" },
      { key: "metric.resolved_count", label: "Sai s\xF3t \u0111\xE3 \u0111\xF3ng", unit: "COUNT" },
      { key: "metric.remediation_rate", label: "T\u1EF7 l\u1EC7 kh\u1EAFc ph\u1EE5c", unit: "PERCENT" }
    ];
    firstDuplicateLabel = (labels2) => {
      const seen = /* @__PURE__ */ new Set();
      for (const label of labels2) {
        const key = label.trim().toLocaleLowerCase("vi-VN");
        if (seen.has(key)) return label;
        seen.add(key);
      }
      return void 0;
    };
    ReportHiddenRoleSchema = z13.enum([
      "SUPERVISOR",
      "INTERNAL_APPROVER",
      "INTERNAL_OFFICER",
      "BRANCH_CONTROLLER",
      "BRANCH_LEADER",
      "BRANCH_INPUT",
      "VIEWER"
    ]);
    ReportCatalogFieldConfigurationInputSchema = z13.object({
      key: ReportFieldKeySchema,
      label: z13.string().trim().min(1).max(100),
      isActive: z13.boolean(),
      filterable: z13.boolean(),
      groupable: z13.boolean(),
      exportable: z13.boolean(),
      defaultExport: z13.boolean(),
      sortOrder: z13.number().int().min(0).max(999),
      hiddenForRoles: z13.array(ReportHiddenRoleSchema).max(8).default([])
    });
    ReportCatalogMetricConfigurationInputSchema = z13.object({
      key: ReportMetricKeySchema,
      label: z13.string().trim().min(1).max(100),
      isActive: z13.boolean(),
      sortOrder: z13.number().int().min(0).max(999),
      hiddenForRoles: z13.array(ReportHiddenRoleSchema).max(8).default([])
    });
    UpdateReportCatalogConfigurationSchema = z13.object({
      expectedVersion: z13.number().int().min(1),
      fields: z13.array(ReportCatalogFieldConfigurationInputSchema).length(REPORT_FIELD_KEYS.length),
      metrics: z13.array(ReportCatalogMetricConfigurationInputSchema).length(REPORT_METRIC_KEYS.length)
    }).superRefine((configuration, context) => {
      const fieldKeys = new Set(configuration.fields.map((field) => field.key));
      const metricKeys = new Set(configuration.metrics.map((metric) => metric.key));
      if (fieldKeys.size !== REPORT_FIELD_KEYS.length) {
        context.addIssue({ code: z13.ZodIssueCode.custom, path: ["fields"], message: "Danh s\xE1ch tr\u01B0\u1EDDng b\xE1o c\xE1o ph\u1EA3i \u0111\u1EA7y \u0111\u1EE7 v\xE0 kh\xF4ng \u0111\u01B0\u1EE3c l\u1EB7p" });
      }
      if (metricKeys.size !== REPORT_METRIC_KEYS.length) {
        context.addIssue({ code: z13.ZodIssueCode.custom, path: ["metrics"], message: "Danh s\xE1ch ch\u1EC9 s\u1ED1 b\xE1o c\xE1o ph\u1EA3i \u0111\u1EA7y \u0111\u1EE7 v\xE0 kh\xF4ng \u0111\u01B0\u1EE3c l\u1EB7p" });
      }
      configuration.fields.forEach((field, index) => {
        const base = REPORT_FIELD_CATALOG.find((item) => item.key === field.key);
        if (field.groupable && !base.groupable) {
          context.addIssue({ code: z13.ZodIssueCode.custom, path: ["fields", index, "groupable"], message: "Tr\u01B0\u1EDDng n\xE0y kh\xF4ng h\u1ED7 tr\u1EE3 ph\xE2n nh\xF3m" });
        }
        if (field.exportable && !base.exportable) {
          context.addIssue({ code: z13.ZodIssueCode.custom, path: ["fields", index, "exportable"], message: "Tr\u01B0\u1EDDng n\xE0y kh\xF4ng h\u1ED7 tr\u1EE3 xu\u1EA5t d\u1EEF li\u1EC7u" });
        }
        if (field.defaultExport && (!field.isActive || !field.exportable)) {
          context.addIssue({ code: z13.ZodIssueCode.custom, path: ["fields", index, "defaultExport"], message: "C\u1ED9t xu\u1EA5t m\u1EB7c \u0111\u1ECBnh ph\u1EA3i \u0111ang b\u1EADt v\xE0 \u0111\u01B0\u1EE3c ph\xE9p xu\u1EA5t" });
        }
        if (field.filterable && !field.isActive) {
          context.addIssue({ code: z13.ZodIssueCode.custom, path: ["fields", index, "filterable"], message: "Tr\u01B0\u1EDDng d\xF9ng \u0111\u1EC3 l\u1ECDc ph\u1EA3i \u0111ang hi\u1EC3n th\u1ECB" });
        }
      });
      if (!configuration.fields.some((field) => field.isActive && field.groupable)) {
        context.addIssue({ code: z13.ZodIssueCode.custom, path: ["fields"], message: "C\u1EA7n \xEDt nh\u1EA5t m\u1ED9t tr\u01B0\u1EDDng d\xF9ng \u0111\u1EC3 xem theo nh\xF3m" });
      }
      if (!configuration.fields.some((field) => field.isActive && field.defaultExport)) {
        context.addIssue({ code: z13.ZodIssueCode.custom, path: ["fields"], message: "C\u1EA7n \xEDt nh\u1EA5t m\u1ED9t c\u1ED9t xu\u1EA5t m\u1EB7c \u0111\u1ECBnh" });
      }
      if (!configuration.metrics.some((metric) => metric.isActive)) {
        context.addIssue({ code: z13.ZodIssueCode.custom, path: ["metrics"], message: "C\u1EA7n \xEDt nh\u1EA5t m\u1ED9t ch\u1EC9 s\u1ED1 \u0111ang b\u1EADt" });
      }
      for (const role of ReportHiddenRoleSchema.options) {
        const hasGroup = configuration.fields.some((field) => field.isActive && field.groupable && !field.hiddenForRoles.includes(role));
        const hasMetric = configuration.metrics.some((metric) => metric.isActive && !metric.hiddenForRoles.includes(role));
        if (!hasGroup || !hasMetric) {
          context.addIssue({ code: z13.ZodIssueCode.custom, path: ["fields"], message: `Vai tr\xF2 ${role} c\u1EA7n c\xF2n \xEDt nh\u1EA5t m\u1ED9t tr\u01B0\u1EDDng \u0111\u1EC3 nh\xF3m v\xE0 m\u1ED9t ch\u1EC9 s\u1ED1; hi\u1EC7n \u0111ang b\u1ECB \u1EA9n h\u1EBFt.` });
        }
      }
      const duplicateFieldLabel = firstDuplicateLabel(configuration.fields.filter((field) => field.isActive).map((field) => field.label));
      if (duplicateFieldLabel) {
        context.addIssue({ code: z13.ZodIssueCode.custom, path: ["fields"], message: `T\xEAn hi\u1EC3n th\u1ECB "${duplicateFieldLabel}" b\u1ECB tr\xF9ng; m\u1ED7i tr\u01B0\u1EDDng c\u1EA7n m\u1ED9t t\xEAn ri\xEAng \u0111\u1EC3 xu\u1EA5t Excel.` });
      }
      const duplicateMetricLabel = firstDuplicateLabel(configuration.metrics.filter((metric) => metric.isActive).map((metric) => metric.label));
      if (duplicateMetricLabel) {
        context.addIssue({ code: z13.ZodIssueCode.custom, path: ["metrics"], message: `T\xEAn hi\u1EC3n th\u1ECB "${duplicateMetricLabel}" b\u1ECB tr\xF9ng; m\u1ED7i ch\u1EC9 s\u1ED1 c\u1EA7n m\u1ED9t t\xEAn ri\xEAng \u0111\u1EC3 xu\u1EA5t Excel.` });
      }
    });
    ReportRuleValueSchema = z13.union([z13.string().max(500), z13.number().finite(), z13.boolean()]);
    ReportFilterRuleSchema = z13.object({
      key: ReportFieldKeySchema,
      operator: ReportOperatorKeySchema,
      value: ReportRuleValueSchema.optional(),
      values: z13.array(ReportRuleValueSchema).min(1).max(100).optional(),
      from: z13.union([z13.string().max(50), z13.number().finite()]).optional(),
      to: z13.union([z13.string().max(50), z13.number().finite()]).optional()
    }).superRefine((rule, context) => {
      const field = REPORT_FIELD_CATALOG.find((item) => item.key === rule.key);
      if (!field.operators.includes(rule.operator)) {
        context.addIssue({ code: z13.ZodIssueCode.custom, path: ["operator"], message: `To\xE1n t\u1EED ${rule.operator} kh\xF4ng d\xF9ng \u0111\u01B0\u1EE3c cho ${rule.key}` });
        return;
      }
      const operator = REPORT_OPERATOR_CATALOG.find((item) => item.key === rule.operator);
      if (operator.requires === "VALUE" && (rule.value === void 0 || rule.value === "")) {
        context.addIssue({ code: z13.ZodIssueCode.custom, path: ["value"], message: "B\u1ED9 l\u1ECDc c\u1EA7n m\u1ED9t gi\xE1 tr\u1ECB" });
      }
      if (operator.requires === "VALUES" && !rule.values?.length) {
        context.addIssue({ code: z13.ZodIssueCode.custom, path: ["values"], message: "B\u1ED9 l\u1ECDc c\u1EA7n danh s\xE1ch gi\xE1 tr\u1ECB" });
      }
      if (operator.requires === "RANGE" && (rule.from === void 0 || rule.to === void 0)) {
        context.addIssue({ code: z13.ZodIssueCode.custom, path: ["from"], message: "B\u1ED9 l\u1ECDc c\u1EA7n \u0111\u1EE7 gi\xE1 tr\u1ECB t\u1EEB v\xE0 \u0111\u1EBFn" });
      }
      const supplied = [rule.value, ...rule.values || [], rule.from, rule.to].filter((value) => value !== void 0);
      if (field.valueType === "NUMBER" && supplied.some((value) => typeof value !== "number")) {
        context.addIssue({ code: z13.ZodIssueCode.custom, path: ["value"], message: "Key ki\u1EC3u NUMBER ch\u1EC9 nh\u1EADn gi\xE1 tr\u1ECB s\u1ED1" });
      }
      if (field.valueType === "DATE" && supplied.some((value) => typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))) {
        context.addIssue({ code: z13.ZodIssueCode.custom, path: ["value"], message: "\u0110i\u1EC1u ki\u1EC7n theo ng\xE0y ch\u1EC9 nh\u1EADn ng\xE0y h\u1EE3p l\u1EC7, nh\u1EADp theo d\u1EA1ng DD/MM/YYYY" });
      }
      if (rule.operator === "op.between" && rule.from !== void 0 && rule.to !== void 0 && rule.from > rule.to) {
        context.addIssue({ code: z13.ZodIssueCode.custom, path: ["to"], message: "Gi\xE1 tr\u1ECB \u0111\u1EBFn ph\u1EA3i l\u1EDBn h\u01A1n ho\u1EB7c b\u1EB1ng gi\xE1 tr\u1ECB t\u1EEB" });
      }
    });
    ReportRunRequestSchema = z13.object({
      rules: z13.array(ReportFilterRuleSchema).max(20).default([]),
      match: z13.enum(["ALL", "ANY"]).default("ALL"),
      groupBy: ReportFieldKeySchema.default("dimension.branch"),
      pivotBy: ReportFieldKeySchema.optional(),
      metrics: z13.array(ReportMetricKeySchema).min(1).max(REPORT_METRIC_KEYS.length).default([
        "metric.customer_count",
        "metric.finding_count",
        "metric.exposure_sum"
      ]),
      sort: z13.object({ key: ReportMetricKeySchema, direction: z13.enum(["asc", "desc"]).default("desc") }).optional(),
      limit: z13.number().int().min(1).max(100).default(25)
    }).superRefine((query, context) => {
      const groupField = REPORT_FIELD_CATALOG.find((item) => item.key === query.groupBy);
      if (!groupField.groupable) {
        context.addIssue({ code: z13.ZodIssueCode.custom, path: ["groupBy"], message: `${query.groupBy} kh\xF4ng ph\u1EA3i key ph\xE2n nh\xF3m` });
      }
      if (query.pivotBy && query.pivotBy === query.groupBy) {
        context.addIssue({ code: z13.ZodIssueCode.custom, path: ["pivotBy"], message: "Tr\u01B0\u1EDDng c\u1ED9t c\u1EE7a b\u1EA3ng ch\xE9o ph\u1EA3i kh\xE1c tr\u01B0\u1EDDng h\xE0ng." });
      }
      if (query.pivotBy && !REPORT_FIELD_CATALOG.find((item) => item.key === query.pivotBy)?.groupable) {
        context.addIssue({ code: z13.ZodIssueCode.custom, path: ["pivotBy"], message: `${query.pivotBy} kh\xF4ng ph\u1EA3i key ph\xE2n nh\xF3m` });
      }
      if (new Set(query.metrics).size !== query.metrics.length) {
        context.addIssue({ code: z13.ZodIssueCode.custom, path: ["metrics"], message: "Key ch\u1EC9 s\u1ED1 kh\xF4ng \u0111\u01B0\u1EE3c l\u1EB7p" });
      }
    });
    REPORT_HIGHLIGHT_TONES = ["risk", "warn", "ok"];
    ReportMetricFormatSchema = z13.object({
      /** Tên cột do người dùng đặt; bỏ trống thì dùng tên trong danh mục. */
      label: z13.string().trim().max(60).optional(),
      decimals: z13.number().int().min(0).max(4).optional(),
      /** Hậu tố dán sau con số, ví dụ "hồ sơ" hoặc "%". */
      suffix: z13.string().trim().max(16).optional(),
      highlight: z13.object({
        operator: z13.enum(["gt", "gte", "lt", "lte"]),
        value: z13.number(),
        tone: z13.enum(REPORT_HIGHLIGHT_TONES)
      }).optional()
    });
    ReportPresentationOptionsSchema = z13.object({
      title: z13.string().trim().max(150).optional(),
      /** Đổi tên cột đầu tiên (trường ở vùng Hàng). */
      rowLabel: z13.string().trim().max(60).optional(),
      // partialRecord: người dùng chỉ đặt định dạng cho vài chỉ số; z.record với khóa enum bắt buộc đủ mọi khóa.
      metrics: z13.partialRecord(ReportMetricKeySchema, ReportMetricFormatSchema).default({})
    });
    ReportExportSectionSchema = z13.enum(["design", "detail"]);
    ReportExportRequestSchema = z13.object({
      query: ReportRunRequestSchema,
      columns: z13.array(ReportFieldKeySchema).min(1).max(REPORT_FIELD_KEYS.length),
      format: z13.enum(["csv", "html", "xlsx"]).default("csv"),
      section: ReportExportSectionSchema.default("design"),
      presentation: ReportPresentationOptionsSchema.optional(),
      /** Tên báo cáo đang xem (mẫu dựng sẵn hoặc mẫu đã lưu); dùng làm tiêu đề và tên tệp khi người dùng chưa tự đặt tiêu đề. */
      reportName: z13.string().trim().max(150).optional()
    }).superRefine((request, context) => {
      request.columns.forEach((key, index) => {
        if (!REPORT_FIELD_CATALOG.find((item) => item.key === key)?.exportable) {
          context.addIssue({ code: z13.ZodIssueCode.custom, path: ["columns", index], message: `${key} kh\xF4ng th\u1EC3 xu\u1EA5t d\u1EEF li\u1EC7u` });
        }
      });
      if (new Set(request.columns).size !== request.columns.length) {
        context.addIssue({ code: z13.ZodIssueCode.custom, path: ["columns"], message: "Key c\u1ED9t xu\u1EA5t kh\xF4ng \u0111\u01B0\u1EE3c l\u1EB7p" });
      }
    });
    REPORT_DEFINITION_VISIBILITIES = ["PRIVATE", "ROLE_SHARED"];
    ReportDefinitionVisibilitySchema = z13.enum(REPORT_DEFINITION_VISIBILITIES);
    ReportShareRoleSchema = z13.enum([
      "ADMIN",
      "SUPERVISOR",
      "INTERNAL_APPROVER",
      "INTERNAL_OFFICER",
      "BRANCH_CONTROLLER",
      "BRANCH_LEADER",
      "BRANCH_INPUT",
      "VIEWER"
    ]);
    CreateReportDefinitionSchema = z13.object({
      /** Ứng dụng trên máy đặt mã trước để lưu được khi mất mạng và gửi lại không sinh bản thứ hai. */
      id: z13.string().regex(/^report-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/).optional(),
      name: z13.string().trim().min(3).max(150),
      description: z13.string().trim().max(500).optional(),
      filters: ReportFilterSchema.default({}),
      columns: z13.array(ReportColumnSchema).max(15).default([]),
      query: ReportRunRequestSchema.optional(),
      exportColumns: z13.array(ReportFieldKeySchema).max(REPORT_FIELD_KEYS.length).default([]),
      presentation: ReportPresentationOptionsSchema.optional(),
      visibility: ReportDefinitionVisibilitySchema.default("PRIVATE"),
      sharedWithRoles: z13.array(ReportShareRoleSchema).max(8).default([]),
      sourceReportDefinitionId: z13.string().min(1).max(200).optional()
    }).superRefine((definition, context) => {
      if (definition.columns.length === 0 && definition.exportColumns.length === 0) {
        context.addIssue({ code: z13.ZodIssueCode.custom, path: ["exportColumns"], message: "Ph\u1EA3i ch\u1ECDn \xEDt nh\u1EA5t m\u1ED9t c\u1ED9t xu\u1EA5t b\xE1o c\xE1o" });
      }
      if (definition.visibility === "ROLE_SHARED" && definition.sharedWithRoles.length === 0) {
        context.addIssue({ code: z13.ZodIssueCode.custom, path: ["sharedWithRoles"], message: "Ch\u1ECDn \xEDt nh\u1EA5t m\u1ED9t vai tr\xF2 \u0111\u01B0\u1EE3c xem b\xE1o c\xE1o chia s\u1EBB" });
      }
    });
    UpdateReportDefinitionSchema = z13.object({
      name: z13.string().trim().min(3).max(150).optional(),
      description: z13.string().trim().max(500).optional(),
      visibility: ReportDefinitionVisibilitySchema.optional(),
      sharedWithRoles: z13.array(ReportShareRoleSchema).max(8).optional(),
      /** Chỉ quản trị viên được đặt; máy chủ từ chối với người khác. */
      isStandard: z13.boolean().optional()
    }).superRefine((update, context) => {
      if (update.visibility === "ROLE_SHARED" && (update.sharedWithRoles?.length ?? 0) === 0) {
        context.addIssue({ code: z13.ZodIssueCode.custom, path: ["sharedWithRoles"], message: "Ch\u1ECDn \xEDt nh\u1EA5t m\u1ED9t vai tr\xF2 \u0111\u01B0\u1EE3c xem b\xE1o c\xE1o chia s\u1EBB" });
      }
    });
    CreateDashboardDefinitionSchema = z13.object({
      name: z13.string().trim().min(3).max(150),
      reportDefinitionIds: z13.array(z13.string().min(1)).min(1).max(6),
      visibility: ReportDefinitionVisibilitySchema.default("PRIVATE"),
      sharedWithRoles: z13.array(ReportShareRoleSchema).max(8).default([])
    }).superRefine((dashboard, context) => {
      if (new Set(dashboard.reportDefinitionIds).size !== dashboard.reportDefinitionIds.length) {
        context.addIssue({ code: z13.ZodIssueCode.custom, path: ["reportDefinitionIds"], message: "M\u1ED9t b\xE1o c\xE1o ch\u1EC9 \u0111\u01B0\u1EE3c th\xEAm m\u1ED9t l\u1EA7n v\xE0o dashboard" });
      }
      if (dashboard.visibility === "ROLE_SHARED" && dashboard.sharedWithRoles.length === 0) {
        context.addIssue({ code: z13.ZodIssueCode.custom, path: ["sharedWithRoles"], message: "Ch\u1ECDn \xEDt nh\u1EA5t m\u1ED9t vai tr\xF2 \u0111\u01B0\u1EE3c xem dashboard chia s\u1EBB" });
      }
    });
    ReportExportLogSchema = z13.object({
      format: z13.enum(["csv", "html", "xlsx"]),
      section: ReportExportSectionSchema,
      rowCount: z13.number().int().min(0).max(1e6),
      takenAt: z13.string().datetime(),
      exportedAt: z13.string().datetime()
    });
    ReportDrillRequestSchema = z13.object({
      query: ReportRunRequestSchema,
      /** Value of `query.groupBy` for the clicked row; omitted when drilling a grand total. */
      rowKey: z13.string().max(300).optional(),
      /** Value of `query.pivotBy` for the clicked crosstab column. */
      columnKey: z13.string().max(300).optional(),
      page: z13.number().int().min(1).max(500).default(1),
      pageSize: z13.number().int().min(5).max(100).default(25)
    });
    preset = (id, name, description, query, presentation = "table", chartType) => ({
      id,
      name,
      description,
      presentation,
      chartType,
      query: { rules: [], match: "ALL", limit: 25, ...query }
    });
    REPORT_PRESETS = [
      preset(
        "preset.branch_overview",
        "T\u1ED5ng h\u1EE3p theo chi nh\xE1nh",
        "S\u1ED1 kh\xE1ch h\xE0ng, s\u1ED1 m\xE3 l\u1ED7i v\xE0 gi\xE1 tr\u1ECB \u1EA3nh h\u01B0\u1EDFng c\u1EE7a t\u1EEBng chi nh\xE1nh.",
        {
          groupBy: "dimension.branch",
          metrics: ["metric.customer_count", "metric.finding_count", "metric.exposure_sum"],
          sort: { key: "metric.exposure_sum", direction: "desc" }
        }
      ),
      preset(
        "preset.overdue_by_branch",
        "Sai s\xF3t qu\xE1 h\u1EA1n theo chi nh\xE1nh",
        "Ch\u1EC9 c\xE1c sai s\xF3t \u0111\xE3 qu\xE1 h\u1EA1n, x\u1EBFp theo chi nh\xE1nh nhi\u1EC1u nh\u1EA5t.",
        {
          rules: [{ key: "flag.overdue", operator: "op.is_true" }],
          groupBy: "dimension.branch",
          metrics: ["metric.overdue_count", "metric.finding_count", "metric.exposure_sum"],
          sort: { key: "metric.overdue_count", direction: "desc" }
        }
      ),
      preset(
        "preset.remediation_progress",
        "Ti\u1EBFn \u0111\u1ED9 kh\u1EAFc ph\u1EE5c theo c\u1EE5m",
        "T\u1EF7 l\u1EC7 kh\u1EAFc ph\u1EE5c v\xE0 s\u1ED1 l\u1ED7i \u0111\xE3 \u0111\xF3ng c\u1EE7a t\u1EEBng c\u1EE5m \u0111\u1ECBa b\xE0n.",
        {
          groupBy: "dimension.cluster",
          metrics: ["metric.finding_count", "metric.resolved_count", "metric.remediation_rate"],
          sort: { key: "metric.remediation_rate", direction: "asc" }
        }
      ),
      preset(
        "preset.status_by_branch",
        "B\u1EA3ng ch\xE9o chi nh\xE1nh \xD7 tr\u1EA1ng th\xE1i",
        "H\u1ED3 s\u01A1 \u0111ang n\u1EB1m \u1EDF b\u01B0\u1EDBc n\xE0o c\u1EE7a t\u1EEBng chi nh\xE1nh.",
        {
          groupBy: "dimension.branch",
          pivotBy: "dimension.workflow_status",
          metrics: ["metric.finding_count"]
        },
        "pivot"
      ),
      preset(
        "preset.top_error_codes",
        "M\xE3 l\u1ED7i ph\u1ED5 bi\u1EBFn nh\u1EA5t",
        "Nh\xF3m theo m\xE3 l\u1ED7i \u0111\u1EC3 th\u1EA5y sai s\xF3t n\xE0o l\u1EB7p l\u1EA1i nhi\u1EC1u nh\u1EA5t.",
        {
          groupBy: "dimension.error_code",
          metrics: ["metric.finding_count", "metric.customer_count", "metric.exposure_sum"],
          sort: { key: "metric.finding_count", direction: "desc" },
          limit: 15
        },
        "chart",
        "bar"
      ),
      preset(
        "preset.sla_pressure",
        "\xC1p l\u1EF1c SLA",
        "Ph\xE2n b\u1ED1 h\u1ED3 s\u01A1 theo tr\u1EA1ng th\xE1i SLA \u0111\u1EC3 bi\u1EBFt kh\u1ED1i l\u01B0\u1EE3ng s\u1EAFp \u0111\u1EBFn h\u1EA1n.",
        {
          groupBy: "dimension.sla_status",
          metrics: ["metric.finding_count", "metric.exposure_sum"],
          sort: { key: "metric.finding_count", direction: "desc" }
        },
        "chart",
        "pie"
      ),
      preset(
        "preset.officer_workload",
        "Kh\u1ED1i l\u01B0\u1EE3ng theo c\xE1n b\u1ED9 QLKH",
        "C\xE1n b\u1ED9 n\xE0o \u0111ang gi\u1EEF nhi\u1EC1u sai s\xF3t ch\u01B0a \u0111\xF3ng nh\u1EA5t.",
        {
          groupBy: "dimension.officer",
          metrics: ["metric.finding_count", "metric.overdue_count", "metric.credit_balance_sum"],
          sort: { key: "metric.finding_count", direction: "desc" },
          limit: 20
        }
      ),
      preset(
        "preset.campaign_summary",
        "K\u1EBFt qu\u1EA3 theo chuy\xEAn \u0111\u1EC1",
        "So s\xE1nh kh\u1ED1i l\u01B0\u1EE3ng v\xE0 ti\u1EBFn \u0111\u1ED9 kh\u1EAFc ph\u1EE5c gi\u1EEFa c\xE1c chuy\xEAn \u0111\u1EC1 ki\u1EC3m tra.",
        {
          groupBy: "dimension.campaign",
          metrics: ["metric.finding_count", "metric.resolved_count", "metric.remediation_rate"],
          sort: { key: "metric.finding_count", direction: "desc" }
        }
      )
    ];
  }
});

// shared/contracts/audit.ts
var init_audit = __esm({
  "shared/contracts/audit.ts"() {
    "use strict";
  }
});

// shared/contracts/campaigns.ts
import { z as z14 } from "zod";
function validateCampaignInput(value, context) {
  if (value.endDate < value.startDate) context.addIssue({ code: z14.ZodIssueCode.custom, path: ["endDate"], message: "Ng\xE0y k\u1EBFt th\xFAc ph\u1EA3i t\u1EEB ng\xE0y b\u1EAFt \u0111\u1EA7u tr\u1EDF \u0111i." });
  const userIds = value.members.map((member) => member.userId);
  if (new Set(userIds).size !== userIds.length) context.addIssue({ code: z14.ZodIssueCode.custom, path: ["members"], message: "Th\xE0nh vi\xEAn kh\xF4ng \u0111\u01B0\u1EE3c tr\xF9ng." });
  const lead = value.members.find((member) => member.userId === value.leadUserId && member.memberRole === "LEAD");
  if (!lead) context.addIssue({ code: z14.ZodIssueCode.custom, path: ["leadUserId"], message: "Tr\u01B0\u1EDFng \u0111o\xE0n ph\u1EA3i c\xF3 trong danh s\xE1ch v\u1EDBi vai tr\xF2 LEAD." });
  const branches = new Set(value.branchCodes);
  if (value.members.some((member) => member.assignedBranchCodes.some((code) => !branches.has(code)))) context.addIssue({ code: z14.ZodIssueCode.custom, path: ["members"], message: "Chi nh\xE1nh ph\xE2n c\xF4ng ph\u1EA3i thu\u1ED9c ph\u1EA1m vi chuy\xEAn \u0111\u1EC1." });
}
var CampaignMemberSchema, CampaignInputSchema, CreateAuditCampaignSchema, UpdateAuditCampaignSchema;
var init_campaigns = __esm({
  "shared/contracts/campaigns.ts"() {
    "use strict";
    CampaignMemberSchema = z14.object({
      userId: z14.string().trim().min(1),
      memberRole: z14.enum(["LEAD", "MEMBER"]),
      assignedBranchCodes: z14.array(z14.string().trim().min(1)).default([])
    });
    CampaignInputSchema = z14.object({
      code: z14.string().trim().min(2).max(80),
      name: z14.string().trim().min(3).max(255),
      description: z14.string().trim().max(1e3).optional(),
      decisionNo: z14.string().trim().min(2).max(150),
      startDate: z14.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      endDate: z14.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      leadUserId: z14.string().trim().min(1),
      members: z14.array(CampaignMemberSchema).min(1),
      branchCodes: z14.array(z14.string().trim().min(1)).min(1),
      reportChannelIds: z14.array(z14.string().trim().min(1)).min(1)
    });
    CreateAuditCampaignSchema = CampaignInputSchema.extend({
      /** Ứng dụng trên máy đặt mã trước để tạo được khi mất mạng và gửi lại không sinh bản thứ hai. */
      id: z14.string().regex(/^campaign-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/).optional()
    }).superRefine(validateCampaignInput);
    UpdateAuditCampaignSchema = CampaignInputSchema.partial().extend({
      expectedVersion: z14.number().int().positive(),
      status: z14.enum(["DRAFT", "ACTIVE", "CLOSED", "ARCHIVED"]).optional()
    });
  }
});

// shared/contracts/permissions.ts
function hasAppCapability(roles, capability) {
  return APP_CAPABILITY_ROLES[capability].some((role) => roles.includes(role));
}
var APP_CAPABILITY_ROLES;
var init_permissions = __esm({
  "shared/contracts/permissions.ts"() {
    "use strict";
    APP_CAPABILITY_ROLES = {
      CONFIGURE_CATALOG: ["ADMIN", "SUPERVISOR", "INTERNAL_APPROVER", "INTERNAL_OFFICER"],
      IMPORT_FINDINGS: ["ADMIN", "SUPERVISOR", "INTERNAL_OFFICER"],
      CREATE_FINDING: ["ADMIN", "INTERNAL_OFFICER"]
    };
  }
});

// shared/contracts/index.ts
var init_contracts = __esm({
  "shared/contracts/index.ts"() {
    "use strict";
    init_common();
    init_coplus_roles();
    init_auth();
    init_org();
    init_channels();
    init_evidence();
    init_workflow();
    init_handover();
    init_sla();
    init_ingestion();
    init_findings();
    init_dashboards();
    init_audit();
    init_campaigns();
    init_permissions();
  }
});

// server/src/state/three-way-state-merge.ts
import { isDeepStrictEqual } from "node:util";
function equal(left, right) {
  if (left === missing || right === missing) return left === right;
  return isDeepStrictEqual(left, right);
}
function isPlainObject(value) {
  return value !== missing && value !== null && typeof value === "object" && !Array.isArray(value);
}
function entityKey(value) {
  if (!isPlainObject(value)) return void 0;
  if (typeof value.id === "string") return `id:${value.id}`;
  if (typeof value.userId === "string" && typeof value.findingId === "string") {
    return `user-finding:${value.userId}:${value.findingId}`;
  }
  if (typeof value.userId === "string" && typeof value.targetKey === "string") {
    return `user-target:${value.userId}:${value.targetKey}`;
  }
  if (typeof value.userId === "string") return `user:${value.userId}`;
  if (typeof value.code === "string") return `code:${value.code}`;
  if (typeof value.key === "string") return `key:${value.key}`;
  return void 0;
}
function keyedArray(values) {
  const result = /* @__PURE__ */ new Map();
  for (const value of values) {
    const key = entityKey(value);
    if (!key || result.has(key)) return void 0;
    result.set(key, value);
  }
  return result;
}
function mergeArrays(base, local, remote, path7) {
  const baseByKey = keyedArray(base);
  const localByKey = keyedArray(local);
  const remoteByKey = keyedArray(remote);
  if (!baseByKey || !localByKey || !remoteByKey) throw new StateMergeConflictError(path7);
  const orderedKeys = [
    ...remoteByKey.keys(),
    ...[...localByKey.keys()].filter((key) => !remoteByKey.has(key))
  ];
  const merged = [];
  for (const key of orderedKeys) {
    const value = mergeValue(
      baseByKey.get(key) ?? missing,
      localByKey.get(key) ?? missing,
      remoteByKey.get(key) ?? missing,
      `${path7}[${key.replace(/^[^:]+:/, "")}]`
    );
    if (value !== missing) merged.push(value);
  }
  return merged;
}
function mergeObjects(base, local, remote, path7) {
  const result = {};
  const keys = /* @__PURE__ */ new Set([...Object.keys(base), ...Object.keys(remote), ...Object.keys(local)]);
  for (const key of keys) {
    const merged = mergeValue(
      Object.prototype.hasOwnProperty.call(base, key) ? base[key] : missing,
      Object.prototype.hasOwnProperty.call(local, key) ? local[key] : missing,
      Object.prototype.hasOwnProperty.call(remote, key) ? remote[key] : missing,
      path7 ? `${path7}.${key}` : key
    );
    if (merged !== missing) result[key] = merged;
  }
  return result;
}
function mergeValue(base, local, remote, path7) {
  if (equal(local, base)) return remote;
  if (equal(remote, base)) return local;
  if (equal(local, remote)) return local;
  if (base === missing || local === missing || remote === missing) {
    throw new StateMergeConflictError(path7);
  }
  if (Array.isArray(base) && Array.isArray(local) && Array.isArray(remote)) {
    return mergeArrays(base, local, remote, path7);
  }
  if (isPlainObject(base) && isPlainObject(local) && isPlainObject(remote)) {
    return mergeObjects(base, local, remote, path7);
  }
  throw new StateMergeConflictError(path7);
}
function jsonSnapshot(value) {
  const serialized = JSON.stringify(value);
  if (serialized === void 0) {
    throw new TypeError("State snapshot must be JSON-serializable.");
  }
  return JSON.parse(serialized);
}
function threeWayMergeState(base, local, remote) {
  return mergeValue(jsonSnapshot(base), jsonSnapshot(local), jsonSnapshot(remote), "");
}
var missing, StateMergeConflictError;
var init_three_way_state_merge = __esm({
  "server/src/state/three-way-state-merge.ts"() {
    "use strict";
    missing = Symbol("missing");
    StateMergeConflictError = class extends Error {
      constructor(conflictPath) {
        super(`STATE_MERGE_CONFLICT \u2014 D\u1EEF li\u1EC7u \u0111\xE3 \u0111\u01B0\u1EE3c thay \u0111\u1ED5i \u0111\u1ED3ng th\u1EDDi t\u1EA1i ${conflictPath}. H\xE3y t\u1EA3i l\u1EA1i v\xE0 th\u1EED l\u1EA1i.`);
        this.conflictPath = conflictPath;
        this.name = "StateMergeConflictError";
      }
      code = "STATE_MERGE_CONFLICT";
    };
  }
});

// server/src/modules/workflow/workflow-service.ts
var deny, WorkflowError, versionConflict, WorkflowCommandService, workflowService;
var init_workflow_service = __esm({
  "server/src/modules/workflow/workflow-service.ts"() {
    "use strict";
    init_contracts();
    deny = (status, code, detail) => ({ status, code, detail });
    WorkflowError = class extends Error {
      status;
      code;
      constructor(denial) {
        super(denial.detail);
        this.name = "WorkflowError";
        this.status = denial.status;
        this.code = denial.code;
      }
    };
    versionConflict = (finding, expectedVersion) => new WorkflowError(deny(
      409,
      "VERSION_CONFLICT",
      `H\u1ED3 s\u01A1 \u0111\xE3 \u0111\u01B0\u1EE3c ng\u01B0\u1EDDi kh\xE1c c\u1EADp nh\u1EADt (phi\xEAn b\u1EA3n hi\u1EC7n t\u1EA1i ${finding.version}, b\u1EA1n \u0111ang xem ${expectedVersion}). H\xE3y t\u1EA3i l\u1EA1i r\u1ED3i th\u1EED l\u1EA1i.`
    ));
    WorkflowCommandService = class {
      /** Lý do từ chối nếu người dùng không phải người được giao ở bước này, ngược lại null. */
      approverDenial(finding, user, field, stage, label) {
        const selectedUserId = finding.approvalRoute?.[field];
        if (selectedUserId && selectedUserId !== user.id) {
          return deny(403, "APPROVER_NOT_ASSIGNED", `H\u1ED3 s\u01A1 n\xE0y \u0111\u01B0\u1EE3c ph\xE2n cho ${label} kh\xE1c duy\u1EC7t.`);
        }
        const latestAssignment = finding.approvalRoute?.assignmentHistory?.filter((assignment) => assignment.stage === stage).at(-1);
        if (latestAssignment?.validUntil && latestAssignment.assignedUserId === selectedUserId && Date.parse(latestAssignment.validUntil) <= Date.now()) {
          return deny(409, "APPROVAL_ASSIGNMENT_EXPIRED", `Th\u1EDDi h\u1EA1n \u0111\u01B0\u1EE3c giao cho ${label} \u0111\xE3 k\u1EBFt th\xFAc; qu\u1EA3n tr\u1ECB vi\xEAn ph\u1EA3i giao l\u1EA1i ng\u01B0\u1EDDi duy\u1EC7t.`);
        }
        return null;
      }
      /**
       * Trạng thái hồ sơ sẽ sang khi người đang giữ bước hiện tại chuyển nó đi. Các lệnh nộp và duyệt
       * dưới đây và màn hình chọn người nhận cùng đọc hàm này nên không thể lệch nhau về việc ai nhận.
       * Trả về `undefined` khi không có bước nào để chuyển tiếp (đã đóng, hoặc đang ở Hội sở).
       */
      nextStatusAfterForward(finding, workflowType = "TWO_TIER") {
        switch (finding.workflowStatus) {
          case "PENDING":
          case "REJECTED":
            return workflowType === "ONE_TIER" ? "SUBMITTED_INTERNAL" : "SUBMITTED_BRANCH";
          case "SUBMITTED_BRANCH":
            return finding.approvalRoute?.requiresBranchLeaderApproval || finding.isSpecialCase ? "SUBMITTED_BRANCH_LEADER" : "SUBMITTED_INTERNAL";
          case "SUBMITTED_BRANCH_LEADER":
            return "SUBMITTED_INTERNAL";
          default:
            return void 0;
        }
      }
      /**
       * Nguồn duy nhất cho câu hỏi "người này làm được lệnh này với hồ sơ này không". Trả về lý do từ
       * chối có cấu trúc (mã HTTP, mã lỗi, câu giải thích) hoặc null nếu được.
       * Không ném lỗi để màn hình danh sách hỏi được cho hàng nghìn hồ sơ mà không tốn chi phí tạo lỗi.
       */
      transitionDenial(finding, command, user) {
        if (finding.workflowStatus === "WAIVED_RESOLVED") {
          return deny(409, "FINDING_IS_TERMINAL", "H\u1ED3 s\u01A1 \u0111\xE3 \u0111\u01B0\u1EE3c b\u1ECF l\u1ED7i v\u0129nh vi\u1EC5n, kh\xF4ng th\u1EC3 ch\u1EC9nh s\u1EEDa.");
        }
        switch (command) {
          case "SUBMIT_BRANCH": {
            if (finding.workflowStatus !== "PENDING" && finding.workflowStatus !== "REJECTED") {
              return deny(409, "INVALID_TRANSITION", `Kh\xF4ng th\u1EC3 n\u1ED9p duy\u1EC7t t\u1EEB tr\u1EA1ng th\xE1i ${finding.workflowStatus}`);
            }
            if (!user.roles.includes("BRANCH_INPUT")) {
              return deny(403, "FORBIDDEN", "Ch\u1EC9 C\xE1n b\u1ED9 Chi nh\xE1nh m\u1EDBi \u0111\u01B0\u1EE3c th\u1EF1c hi\u1EC7n n\u1ED9p h\u1ED3 s\u01A1.");
            }
            return null;
          }
          case "BRANCH_CONTROL_APPROVE": {
            if (finding.workflowStatus !== "SUBMITTED_BRANCH") {
              return deny(409, "INVALID_TRANSITION", `H\u1ED3 s\u01A1 ph\u1EA3i \u1EDF tr\u1EA1ng th\xE1i CH\u1EDC KI\u1EC2M SO\xC1T CHI NH\xC1NH (hi\u1EC7n t\u1EA1i: ${finding.workflowStatus})`);
            }
            if (!user.roles.includes("BRANCH_CONTROLLER")) {
              return deny(403, "FORBIDDEN", "Ch\u1EC9 Ki\u1EC3m so\xE1t chi nh\xE1nh m\u1EDBi c\xF3 quy\u1EC1n \u0111\u1ED3ng \xFD x\u1EED l\xFD l\u1ED7i.");
            }
            return this.approverDenial(finding, user, "branchControllerUserId", "BRANCH_CONTROLLER", "ng\u01B0\u1EDDi ki\u1EC3m so\xE1t chi nh\xE1nh");
          }
          case "BRANCH_CONTROL_REJECT": {
            if (finding.workflowStatus !== "SUBMITTED_BRANCH") {
              return deny(409, "INVALID_TRANSITION", `H\u1ED3 s\u01A1 ph\u1EA3i \u1EDF tr\u1EA1ng th\xE1i CH\u1EDC KI\u1EC2M SO\xC1T CHI NH\xC1NH (hi\u1EC7n t\u1EA1i: ${finding.workflowStatus})`);
            }
            if (!user.roles.includes("BRANCH_CONTROLLER")) {
              return deny(403, "FORBIDDEN", "Ch\u1EC9 Ki\u1EC3m so\xE1t chi nh\xE1nh m\u1EDBi c\xF3 quy\u1EC1n chuy\u1EC3n tr\u1EA3 h\u1ED3 s\u01A1.");
            }
            return this.approverDenial(finding, user, "branchControllerUserId", "BRANCH_CONTROLLER", "ng\u01B0\u1EDDi ki\u1EC3m so\xE1t chi nh\xE1nh");
          }
          case "BRANCH_LEADER_APPROVE": {
            if (finding.workflowStatus !== "SUBMITTED_BRANCH_LEADER") {
              return deny(409, "INVALID_TRANSITION", `H\u1ED3 s\u01A1 ph\u1EA3i \u1EDF tr\u1EA1ng th\xE1i CH\u1EDC L\xC3NH \u0110\u1EA0O CHI NH\xC1NH (hi\u1EC7n t\u1EA1i: ${finding.workflowStatus})`);
            }
            if (!user.roles.includes("BRANCH_LEADER")) {
              return deny(403, "FORBIDDEN", "Ch\u1EC9 L\xE3nh \u0111\u1EA1o chi nh\xE1nh m\u1EDBi c\xF3 quy\u1EC1n ph\xEA duy\u1EC7t b\u01B0\u1EDBc n\xE0y.");
            }
            return this.approverDenial(finding, user, "branchLeaderUserId", "BRANCH_LEADER", "l\xE3nh \u0111\u1EA1o chi nh\xE1nh");
          }
          case "BRANCH_LEADER_REJECT": {
            if (finding.workflowStatus !== "SUBMITTED_BRANCH_LEADER") {
              return deny(409, "INVALID_TRANSITION", `H\u1ED3 s\u01A1 ph\u1EA3i \u1EDF tr\u1EA1ng th\xE1i CH\u1EDC L\xC3NH \u0110\u1EA0O CHI NH\xC1NH (hi\u1EC7n t\u1EA1i: ${finding.workflowStatus})`);
            }
            if (!user.roles.includes("BRANCH_LEADER")) {
              return deny(403, "FORBIDDEN", "Ch\u1EC9 L\xE3nh \u0111\u1EA1o chi nh\xE1nh m\u1EDBi c\xF3 quy\u1EC1n chuy\u1EC3n tr\u1EA3 h\u1ED3 s\u01A1.");
            }
            return this.approverDenial(finding, user, "branchLeaderUserId", "BRANCH_LEADER", "l\xE3nh \u0111\u1EA1o chi nh\xE1nh");
          }
          case "INTERNAL_WAIVE": {
            if (finding.workflowStatus !== "SUBMITTED_INTERNAL") {
              return deny(409, "INVALID_TRANSITION", `H\u1ED3 s\u01A1 ph\u1EA3i \u0111\u01B0\u1EE3c Ki\u1EC3m so\xE1t chi nh\xE1nh chuy\u1EC3n l\xEAn Kh\u1ED1i N\u1ED9i B\u1ED9 tr\u01B0\u1EDBc khi b\u1ECF l\u1ED7i (hi\u1EC7n t\u1EA1i: ${finding.workflowStatus})`);
            }
            if (!user.roles.includes("INTERNAL_APPROVER") && !user.roles.includes("SUPERVISOR")) {
              return deny(403, "FORBIDDEN", "Ch\u1EC9 Kh\u1ED1i N\u1ED9i B\u1ED9 / L\xE3nh \u0111\u1EA1o m\u1EDBi c\xF3 quy\u1EC1n ph\xEA duy\u1EC7t b\u1ECF l\u1ED7i.");
            }
            return this.approverDenial(finding, user, "internalApproverUserId", "INTERNAL_APPROVER", "ng\u01B0\u1EDDi duy\u1EC7t n\u1ED9i b\u1ED9");
          }
          case "INTERNAL_REJECT": {
            if (finding.workflowStatus !== "SUBMITTED_INTERNAL") {
              return deny(409, "INVALID_TRANSITION", `H\u1ED3 s\u01A1 ph\u1EA3i \u1EDF tr\u1EA1ng th\xE1i CH\u1EDC N\u1ED8I B\u1ED8 DUY\u1EC6T (hi\u1EC7n t\u1EA1i: ${finding.workflowStatus})`);
            }
            if (!user.roles.includes("INTERNAL_APPROVER") && !user.roles.includes("SUPERVISOR")) {
              return deny(403, "FORBIDDEN", "Ch\u1EC9 Kh\u1ED1i N\u1ED9i B\u1ED9 m\u1EDBi c\xF3 quy\u1EC1n t\u1EEB ch\u1ED1i b\u1ECF l\u1ED7i.");
            }
            return this.approverDenial(finding, user, "internalApproverUserId", "INTERNAL_APPROVER", "ng\u01B0\u1EDDi duy\u1EC7t n\u1ED9i b\u1ED9");
          }
          default:
            return deny(400, "UNKNOWN_COMMAND", `L\u1EC7nh kh\xF4ng h\u1EE3p l\u1EC7: ${command}`);
        }
      }
      validateTransition(finding, command, user) {
        const denial = this.transitionDenial(finding, command, user);
        if (denial) throw new WorkflowError(denial);
      }
      /**
       * Các lệnh chuyển bước mà người dùng này làm được ngay với hồ sơ này. Dùng đúng luật của
       * validateTransition nên danh sách này, nút trên màn hình và việc chờ xử lý không thể lệch nhau.
       * Chưa tính điều kiện nội dung như minh chứng hay ý sai sót chưa duyệt; các điều kiện đó vẫn do
       * từng lệnh kiểm khi thực hiện.
       */
      allowedCommands(finding, user) {
        return stageCommands.filter((command) => this.transitionDenial(finding, command, user) === null);
      }
      executeSubmitBranch(finding, dto, user, workflowType = "TWO_TIER") {
        this.validateTransition(finding, "SUBMIT_BRANCH", user);
        if (dto.expectedVersion !== finding.version) {
          throw versionConflict(finding, dto.expectedVersion);
        }
        const updated = {
          ...finding,
          workflowStatus: this.nextStatusAfterForward(finding, workflowType),
          resolutionNotes: dto.resolutionNotes,
          version: finding.version + 1,
          rejectedFromStage: void 0,
          rejectionReason: void 0,
          rejectedByUserName: void 0,
          rejectedAt: void 0,
          updatedAt: (/* @__PURE__ */ new Date()).toISOString()
        };
        return updated;
      }
      executeBranchControlApprove(finding, dto, user) {
        this.validateTransition(finding, "BRANCH_CONTROL_APPROVE", user);
        if (dto.expectedVersion !== finding.version) {
          throw versionConflict(finding, dto.expectedVersion);
        }
        const updated = {
          ...finding,
          workflowStatus: this.nextStatusAfterForward(finding),
          version: finding.version + 1,
          updatedAt: (/* @__PURE__ */ new Date()).toISOString()
        };
        return updated;
      }
      executeBranchControlReject(finding, dto, user) {
        this.validateTransition(finding, "BRANCH_CONTROL_REJECT", user);
        if (dto.expectedVersion !== finding.version) {
          throw versionConflict(finding, dto.expectedVersion);
        }
        const updated = {
          ...finding,
          workflowStatus: "REJECTED",
          rejectedFromStage: "BRANCH_CONTROL_REVIEW",
          rejectionReason: dto.reason,
          rejectedByUserName: user.fullName,
          rejectedAt: (/* @__PURE__ */ new Date()).toISOString(),
          version: finding.version + 1,
          updatedAt: (/* @__PURE__ */ new Date()).toISOString()
        };
        return updated;
      }
      executeBranchLeaderApprove(finding, dto, user) {
        this.validateTransition(finding, "BRANCH_LEADER_APPROVE", user);
        if (dto.expectedVersion !== finding.version) {
          throw versionConflict(finding, dto.expectedVersion);
        }
        return {
          ...finding,
          workflowStatus: this.nextStatusAfterForward(finding),
          version: finding.version + 1,
          updatedAt: (/* @__PURE__ */ new Date()).toISOString()
        };
      }
      executeBranchLeaderReject(finding, dto, user) {
        this.validateTransition(finding, "BRANCH_LEADER_REJECT", user);
        if (dto.expectedVersion !== finding.version) {
          throw versionConflict(finding, dto.expectedVersion);
        }
        return {
          ...finding,
          workflowStatus: "REJECTED",
          rejectedFromStage: "BRANCH_LEADER_REVIEW",
          rejectionReason: dto.reason,
          rejectedByUserName: user.fullName,
          rejectedAt: (/* @__PURE__ */ new Date()).toISOString(),
          version: finding.version + 1,
          updatedAt: (/* @__PURE__ */ new Date()).toISOString()
        };
      }
      executeInternalWaive(finding, dto, user) {
        this.validateTransition(finding, "INTERNAL_WAIVE", user);
        if (dto.expectedVersion !== finding.version) {
          throw versionConflict(finding, dto.expectedVersion);
        }
        const updated = {
          ...finding,
          workflowStatus: "WAIVED_RESOLVED",
          slaStatus: "CLOSED",
          version: finding.version + 1,
          updatedAt: (/* @__PURE__ */ new Date()).toISOString()
        };
        return updated;
      }
      executeInternalReject(finding, dto, user) {
        this.validateTransition(finding, "INTERNAL_REJECT", user);
        if (dto.expectedVersion !== finding.version) {
          throw versionConflict(finding, dto.expectedVersion);
        }
        const updated = {
          ...finding,
          workflowStatus: "REJECTED",
          rejectedFromStage: "INTERNAL_REVIEW",
          rejectionReason: dto.reason,
          rejectedByUserName: user.fullName,
          rejectedAt: (/* @__PURE__ */ new Date()).toISOString(),
          version: finding.version + 1,
          updatedAt: (/* @__PURE__ */ new Date()).toISOString()
        };
        return updated;
      }
    };
    workflowService = new WorkflowCommandService();
  }
});

// server/src/http/problem.ts
import { ZodError } from "zod";
function workflowErrorToProblem(error) {
  if (error instanceof HttpProblem) return error;
  if (error instanceof WorkflowError) {
    return new HttpProblem(error.status, error.code, titleByCode[error.code] ?? "L\u1ED7i workflow", error.message);
  }
  return new HttpProblem(500, "INTERNAL_ERROR", "L\u1ED7i x\u1EED l\xFD workflow", "Kh\xF4ng th\u1EC3 ho\xE0n t\u1EA5t l\u1EC7nh workflow.");
}
function normalizeProblem(error) {
  if (error instanceof HttpProblem) return error;
  if (error instanceof StateMergeConflictError) {
    return new HttpProblem(
      409,
      error.code,
      "Xung \u0111\u1ED9t c\u1EADp nh\u1EADt \u0111\u1ED3ng th\u1EDDi",
      "D\u1EEF li\u1EC7u v\u1EEBa \u0111\u01B0\u1EE3c thay \u0111\u1ED5i \u1EDF m\u1ED9t phi\xEAn kh\xE1c. H\xE3y t\u1EA3i l\u1EA1i d\u1EEF li\u1EC7u m\u1EDBi nh\u1EA5t r\u1ED3i th\u1EED l\u1EA1i.",
      [{ name: error.conflictPath, reason: "Tr\u01B0\u1EDDng n\xE0y \u0111\xE3 thay \u0111\u1ED5i sau snapshot c\u1EE7a y\xEAu c\u1EA7u." }]
    );
  }
  if (error instanceof ZodError) {
    return new HttpProblem(
      422,
      "VALIDATION_ERROR",
      "D\u1EEF li\u1EC7u kh\xF4ng h\u1EE3p l\u1EC7",
      "Y\xEAu c\u1EA7u ch\u1EE9a d\u1EEF li\u1EC7u thi\u1EBFu ho\u1EB7c sai \u0111\u1ECBnh d\u1EA1ng.",
      error.issues.map((issue) => ({
        name: issue.path.join(".") || "body",
        reason: issue.message
      }))
    );
  }
  const statusCode = typeof error === "object" && error !== null && "statusCode" in error ? Number(error.statusCode) : NaN;
  if (Number.isInteger(statusCode) && statusCode >= 400 && statusCode < 500) {
    return new HttpProblem(
      statusCode,
      "INVALID_REQUEST_BODY",
      "Y\xEAu c\u1EA7u kh\xF4ng h\u1EE3p l\u1EC7",
      "N\u1ED9i dung ho\u1EB7c \u0111\u1ECBnh d\u1EA1ng y\xEAu c\u1EA7u kh\xF4ng h\u1EE3p l\u1EC7."
    );
  }
  return new HttpProblem(500, "INTERNAL_ERROR", "L\u1ED7i m\xE1y ch\u1EE7", "\u0110\xE3 x\u1EA3y ra l\u1ED7i ngo\xE0i d\u1EF1 ki\u1EBFn.");
}
function problemType(code) {
  return `https://audit-bgs.local/problems/${code.toLowerCase().replaceAll("_", "-")}`;
}
function sendProblem(reply, problem, request) {
  return reply.status(problem.status).type("application/problem+json").send({
    type: problemType(problem.code),
    title: problem.title,
    status: problem.status,
    detail: problem.message,
    instance: request?.url,
    code: problem.code,
    ...problem.invalidParams ? { invalidParams: problem.invalidParams } : {}
  });
}
var HttpProblem, titleByCode;
var init_problem = __esm({
  "server/src/http/problem.ts"() {
    "use strict";
    init_three_way_state_merge();
    init_workflow_service();
    HttpProblem = class extends Error {
      constructor(status, code, title, detail, invalidParams) {
        super(detail);
        this.status = status;
        this.code = code;
        this.title = title;
        this.invalidParams = invalidParams;
        this.name = "HttpProblem";
      }
    };
    titleByCode = {
      FINDING_IS_TERMINAL: "H\u1ED3 s\u01A1 \u0111\xE3 \u0111\xF3ng",
      FORBIDDEN: "Kh\xF4ng \u0111\u1EE7 quy\u1EC1n th\u1EF1c hi\u1EC7n",
      INVALID_TRANSITION: "Chuy\u1EC3n tr\u1EA1ng th\xE1i kh\xF4ng h\u1EE3p l\u1EC7",
      VERSION_CONFLICT: "Xung \u0111\u1ED9t phi\xEAn b\u1EA3n h\u1ED3 s\u01A1",
      UNKNOWN_COMMAND: "L\u1EC7nh workflow kh\xF4ng h\u1EE3p l\u1EC7"
    };
  }
});

// server/src/security/scope-predicate.ts
function branchMatchFor(scope, user) {
  const code = scope.orgUnitCode ?? user.branchCode;
  return code ? { by: "code", code } : { by: "name", name: scope.branchName ?? user.branchName };
}
function buildScopeClauses(user) {
  if (!user.isActive) return [];
  const scopes = Array.isArray(user.scopes) ? user.scopes : [];
  if (scopes.some((scope) => scope.scopeType === "ALL")) return [{ kind: "ALL" }];
  const clauses = [];
  for (const scope of scopes) {
    if (scope.scopeType === "CLUSTER") {
      clauses.push({ kind: "CLUSTER", clusterName: scope.clusterName ?? user.clusterName });
    } else if (scope.scopeType === "BRANCH") {
      clauses.push({ kind: "BRANCH", branch: branchMatchFor(scope, user) });
    } else if (scope.scopeType === "DEPARTMENT") {
      clauses.push({
        kind: "DEPARTMENT",
        branch: branchMatchFor(scope, user),
        departmentName: scope.departmentName ?? user.department
      });
    }
  }
  return clauses;
}
function branchMatches(branch, finding) {
  return branch.by === "code" ? branch.code === finding.branchCode : normalizeScopeValue(branch.name) === normalizeScopeValue(finding.branchName);
}
function matchesScopeClauses(clauses, finding) {
  return clauses.some((clause) => {
    switch (clause.kind) {
      case "ALL":
        return true;
      case "CLUSTER":
        return normalizeScopeValue(clause.clusterName) === normalizeScopeValue(finding.clusterName);
      case "BRANCH":
        return branchMatches(clause.branch, finding);
      case "DEPARTMENT": {
        if (!branchMatches(clause.branch, finding)) return false;
        if (!normalizeScopeValue(finding.department)) return true;
        return normalizeScopeValue(clause.departmentName) === normalizeScopeValue(finding.department);
      }
      default:
        return false;
    }
  });
}
function renderScopeSql(clauses, alias = "f", nextParamIndex = 1) {
  if (clauses.length === 0) return { sql: "false", params: [] };
  if (clauses.some((clause) => clause.kind === "ALL")) return { sql: "true", params: [] };
  const params = [];
  let index = nextParamIndex;
  const placeholder = (value) => {
    params.push(value);
    return `$${index++}`;
  };
  const sameText = (column, value) => `lower(btrim(${column})) IS NOT DISTINCT FROM ${placeholder(normalizeScopeValue(value) ?? null)}`;
  const branchSql = (branch) => branch.by === "code" ? `${alias}.branch_code = ${placeholder(branch.code)}` : sameText(`${alias}.branch_name`, branch.name);
  const rendered = clauses.map((clause) => {
    switch (clause.kind) {
      case "CLUSTER":
        return sameText(`${alias}.cluster_name`, clause.clusterName);
      case "BRANCH":
        return branchSql(clause.branch);
      case "DEPARTMENT": {
        const branch = branchSql(clause.branch);
        const noDepartment = `btrim(coalesce(${alias}.department, '')) = ''`;
        const sameDepartment = sameText(`${alias}.department`, clause.departmentName);
        return `(${branch} AND (${noDepartment} OR ${sameDepartment}))`;
      }
      default:
        return "false";
    }
  });
  return { sql: rendered.length === 1 ? rendered[0] : `(${rendered.join(" OR ")})`, params };
}
function scopeSqlForUser(user, alias = "f", nextParamIndex = 1) {
  return renderScopeSql(buildScopeClauses(user), alias, nextParamIndex);
}
var normalizeScopeValue;
var init_scope_predicate = __esm({
  "server/src/security/scope-predicate.ts"() {
    "use strict";
    normalizeScopeValue = (value) => value?.trim().toLocaleLowerCase("vi-VN");
  }
});

// server/src/security/access-control.ts
function resolveLocalUser(headerValue, users) {
  const requestedId = Array.isArray(headerValue) ? headerValue[0] : headerValue;
  if (!requestedId) {
    throw new HttpProblem(401, "AUTH_REQUIRED", "Ch\u01B0a x\xE1c th\u1EF1c", "Local API y\xEAu c\u1EA7u header x-user-id h\u1EE3p l\u1EC7.");
  }
  const user = users.find((item) => item.id === requestedId || item.username === requestedId);
  if (!user) {
    throw new HttpProblem(401, "INVALID_LOCAL_USER", "T\xE0i kho\u1EA3n local kh\xF4ng h\u1EE3p l\u1EC7", "Kh\xF4ng t\xECm th\u1EA5y t\xE0i kho\u1EA3n t\u01B0\u01A1ng \u1EE9ng v\u1EDBi x-user-id.");
  }
  if (!user.isActive) {
    throw new HttpProblem(403, "USER_DISABLED", "T\xE0i kho\u1EA3n \u0111\xE3 b\u1ECB kh\xF3a", "T\xE0i kho\u1EA3n hi\u1EC7n kh\xF4ng \u0111\u01B0\u1EE3c ph\xE9p truy c\u1EADp.");
  }
  return user;
}
function requireRoles(user, allowedRoles) {
  if (!allowedRoles.some((role) => user.roles.includes(role))) {
    throw new HttpProblem(403, "FORBIDDEN", "Kh\xF4ng \u0111\u1EE7 quy\u1EC1n th\u1EF1c hi\u1EC7n", "Vai tr\xF2 hi\u1EC7n t\u1EA1i kh\xF4ng \u0111\u01B0\u1EE3c ph\xE9p th\u1EF1c hi\u1EC7n thao t\xE1c n\xE0y.");
  }
}
function requireAdmin(user) {
  if (!user.roles.includes("ADMIN")) {
    throw new HttpProblem(403, "ADMIN_REQUIRED", "Kh\xF4ng \u0111\u1EE7 quy\u1EC1n qu\u1EA3n tr\u1ECB", "Ch\u1EC9 qu\u1EA3n tr\u1ECB vi\xEAn \u0111\u01B0\u1EE3c truy c\u1EADp t\xE0i nguy\xEAn n\xE0y.");
  }
}
function branchScopeTypeForRole(primaryRole) {
  return primaryRole === "BRANCH_INPUT" ? "DEPARTMENT" : "BRANCH";
}
function hasFindingAccess(user, finding) {
  return matchesScopeClauses(buildScopeClauses(user), finding);
}
var init_access_control = __esm({
  "server/src/security/access-control.ts"() {
    "use strict";
    init_problem();
    init_scope_predicate();
  }
});

// server/src/runtime/access.ts
function getCurrentUser(req) {
  const user = requestUsers.get(req);
  if (!user) {
    throw new HttpProblem(401, "AUTH_REQUIRED", "Ch\u01B0a x\xE1c th\u1EF1c", "Kh\xF4ng t\xECm th\u1EA5y ng\u1EEF c\u1EA3nh ng\u01B0\u1EDDi d\xF9ng cho y\xEAu c\u1EA7u.");
  }
  return user;
}
function requireCatalogManager(user) {
  if (!hasAppCapability(user.roles, "CONFIGURE_CATALOG")) requireRoles(user, [...catalogManagerRoles]);
}
var requestUsers, catalogManagerRoles;
var init_access = __esm({
  "server/src/runtime/access.ts"() {
    "use strict";
    init_contracts();
    init_problem();
    init_access_control();
    requestUsers = /* @__PURE__ */ new WeakMap();
    catalogManagerRoles = APP_CAPABILITY_ROLES.CONFIGURE_CATALOG;
  }
});

// server/src/adapters/postgres.ts
import { Pool } from "pg";
import dotenv from "dotenv";
function assertDatabaseConfigured() {
  if (!databaseUrl) {
    throw new Error("DATABASE_URL_REQUIRED \u2014 H\xE3y khai b\xE1o database AuditBGS r\xF5 r\xE0ng tr\u01B0\u1EDBc khi migrate/seed.");
  }
}
var databaseUrl, pool;
var init_postgres = __esm({
  "server/src/adapters/postgres.ts"() {
    "use strict";
    if (process.env.NODE_ENV !== "test") dotenv.config();
    databaseUrl = process.env.DATABASE_URL;
    pool = new Pool({
      connectionString: databaseUrl,
      max: 4,
      idleTimeoutMillis: 1e4,
      connectionTimeoutMillis: 1e4,
      keepAlive: true,
      allowExitOnIdle: true
    });
    pool.on("error", (error) => {
      console.error("[pg] Client r\u1EA3nh b\u1ECB l\u1ED7i; pool s\u1EBD t\u1EF1 m\u1EDF l\u1EA1i k\u1EBFt n\u1ED1i.", error);
    });
  }
});

// server/src/repositories/local-state.ts
import fs2 from "node:fs";
import path2 from "node:path";
import { randomUUID } from "node:crypto";
function createLocalStateRepository(options) {
  const dataStoreMode = options.dataStoreMode ?? "local-json";
  if (dataStoreMode !== "local-json" && dataStoreMode !== "memory") {
    throw new Error(`INVALID_DATA_STORE_MODE: DATA_STORE_MODE must be local-json or memory; received ${dataStoreMode}.`);
  }
  const status = dataStoreMode === "local-json" ? { mode: "local-json", durable: true } : { mode: "memory", durable: false };
  return new LocalStateRepository({
    filePath: options.filePath,
    enabled: status.durable && options.persistenceEnabled !== false,
    status
  });
}
var LOCK_RETRY_ATTEMPTS, LOCK_RETRY_DELAY_MS, MALFORMED_LOCK_GRACE_MS, LocalStateRepository;
var init_local_state = __esm({
  "server/src/repositories/local-state.ts"() {
    "use strict";
    LOCK_RETRY_ATTEMPTS = 21;
    LOCK_RETRY_DELAY_MS = 10;
    MALFORMED_LOCK_GRACE_MS = 1e3;
    LocalStateRepository = class {
      filePath;
      enabled;
      status;
      activeLockToken;
      recoverableSelfLockTokens = /* @__PURE__ */ new Set();
      constructor(options) {
        this.filePath = path2.resolve(options.filePath);
        this.enabled = options.enabled;
        this.status = options.status ?? (this.enabled ? { mode: "local-json", durable: true } : { mode: "memory", durable: false });
      }
      getStatus() {
        return this.status;
      }
      readEnvelope(snapshotPath) {
        const envelope = JSON.parse(fs2.readFileSync(snapshotPath, "utf8"));
        if (envelope.schemaVersion !== 1 || envelope.data === void 0) throw new Error("invalid envelope");
        return envelope;
      }
      readSnapshot(snapshotPath) {
        return this.readEnvelope(snapshotPath).data;
      }
      get lockPath() {
        return `${this.filePath}.lock`;
      }
      readLockOwner(lockPath = this.lockPath) {
        try {
          const candidate = JSON.parse(fs2.readFileSync(lockPath, "utf8"));
          return typeof candidate.pid === "number" && Number.isInteger(candidate.pid) && typeof candidate.createdAt === "number" && Number.isFinite(candidate.createdAt) && typeof candidate.token === "string" && candidate.token.length > 0 ? candidate : void 0;
        } catch {
          return void 0;
        }
      }
      isProcessAlive(pid) {
        if (!Number.isInteger(pid) || pid <= 0) return false;
        if (pid === process.pid) return true;
        try {
          process.kill(pid, 0);
          return true;
        } catch (error) {
          return error.code === "EPERM";
        }
      }
      recoverAbandonedLock() {
        if (!fs2.existsSync(this.lockPath)) return true;
        const owner = this.readLockOwner();
        const selfOwnedOrphan = owner?.pid === process.pid && owner.token !== this.activeLockToken && this.recoverableSelfLockTokens.has(owner.token);
        if (owner && this.isProcessAlive(owner.pid) && !selfOwnedOrphan) return false;
        if (!owner) {
          try {
            if (Date.now() - fs2.statSync(this.lockPath).mtimeMs < MALFORMED_LOCK_GRACE_MS) return false;
          } catch {
            return true;
          }
        }
        const quarantinedPath = `${this.lockPath}.abandoned.${process.pid}.${randomUUID()}`;
        try {
          fs2.renameSync(this.lockPath, quarantinedPath);
        } catch (error) {
          if (error.code === "ENOENT") return true;
          return false;
        }
        const movedOwner = this.readLockOwner(quarantinedPath);
        const ownerChangedDuringQuarantine = owner ? movedOwner?.token !== owner.token : movedOwner !== void 0;
        if (ownerChangedDuringQuarantine) {
          this.restoreQuarantinedPath(quarantinedPath, this.lockPath);
          return false;
        }
        try {
          fs2.rmSync(quarantinedPath, { force: true });
        } catch {
          return false;
        }
        if (owner?.token) this.recoverableSelfLockTokens.delete(owner.token);
        return true;
      }
      restoreQuarantinedPath(quarantinedPath, targetPath) {
        if (fs2.existsSync(targetPath)) return;
        try {
          fs2.renameSync(quarantinedPath, targetPath);
        } catch {
        }
      }
      waitBeforeRetry() {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, LOCK_RETRY_DELAY_MS);
      }
      transientLockError(error) {
        const code = error.code;
        return code === "EPERM" || code === "EACCES" || code === "EBUSY";
      }
      releaseLock(owner) {
        let lastError;
        for (let attempt = 0; attempt < LOCK_RETRY_ATTEMPTS; attempt++) {
          const currentOwner = this.readLockOwner();
          if (currentOwner?.token !== owner.token) return void 0;
          const releasedPath = `${this.lockPath}.released.${owner.pid}.${owner.token}.${randomUUID()}`;
          try {
            fs2.renameSync(this.lockPath, releasedPath);
          } catch (error) {
            if (error.code === "ENOENT") return void 0;
            lastError = error instanceof Error ? error : new Error(String(error));
            if (!this.transientLockError(error) || attempt === LOCK_RETRY_ATTEMPTS - 1) return lastError;
            this.waitBeforeRetry();
            continue;
          }
          const releasedOwner = this.readLockOwner(releasedPath);
          if (releasedOwner?.token !== owner.token) {
            this.restoreQuarantinedPath(releasedPath, this.lockPath);
            return void 0;
          }
          try {
            fs2.rmSync(releasedPath, { force: true });
            return void 0;
          } catch (error) {
            lastError = error instanceof Error ? error : new Error(String(error));
            this.restoreQuarantinedPath(releasedPath, this.lockPath);
            if (!this.transientLockError(error) || attempt === LOCK_RETRY_ATTEMPTS - 1) return lastError;
            this.waitBeforeRetry();
          }
        }
        return lastError;
      }
      acquireExclusiveLock() {
        fs2.mkdirSync(path2.dirname(this.filePath), { recursive: true });
        const owner = { pid: process.pid, createdAt: Date.now(), token: randomUUID() };
        for (let attempt = 0; attempt < LOCK_RETRY_ATTEMPTS; attempt++) {
          let lockHandle;
          try {
            lockHandle = fs2.openSync(this.lockPath, "wx");
          } catch (error) {
            if (error.code !== "EEXIST") throw error;
            if (this.recoverAbandonedLock()) continue;
            if (attempt < LOCK_RETRY_ATTEMPTS - 1) this.waitBeforeRetry();
            continue;
          }
          try {
            fs2.writeFileSync(lockHandle, JSON.stringify(owner), "utf8");
          } catch (error) {
            if (lockHandle !== void 0) fs2.closeSync(lockHandle);
            const releaseError = this.releaseLock(owner);
            throw releaseError ?? error;
          }
          fs2.closeSync(lockHandle);
          return owner;
        }
        throw new Error(`LOCAL_STATE_BUSY \u2014 \u0110ang c\xF3 ti\u1EBFn tr\xECnh kh\xE1c c\u1EADp nh\u1EADt ${this.filePath}.`);
      }
      withExclusiveLock(operation) {
        const owner = this.acquireExclusiveLock();
        this.activeLockToken = owner.token;
        let operationError;
        try {
          return operation(owner);
        } catch (error) {
          operationError = error;
          throw error;
        } finally {
          const releaseError = this.releaseLock(owner);
          this.activeLockToken = void 0;
          if (releaseError) {
            this.recoverableSelfLockTokens.add(owner.token);
            console.error(
              operationError === void 0 ? "[LocalStateRepository] Snapshot \u0111\xE3 ghi th\xE0nh c\xF4ng nh\u01B0ng ch\u01B0a d\u1ECDn \u0111\u01B0\u1EE3c lock; l\u1EA7n thao t\xE1c sau s\u1EBD t\u1EF1 ph\u1EE5c h\u1ED3i." : "[LocalStateRepository] Kh\xF4ng d\u1ECDn \u0111\u01B0\u1EE3c lock sau khi thao t\xE1c th\u1EA5t b\u1EA1i.",
              releaseError
            );
          } else {
            this.recoverableSelfLockTokens.delete(owner.token);
          }
        }
      }
      temporarySnapshotPaths() {
        const directory = path2.dirname(this.filePath);
        const prefix = `${path2.basename(this.filePath)}.tmp`;
        try {
          return fs2.readdirSync(directory).filter((name) => name === prefix || name.startsWith(`${prefix}.`)).map((name) => path2.join(directory, name));
        } catch {
          return [];
        }
      }
      removeTemporarySnapshots(temporaryPaths) {
        for (const temporaryPath of temporaryPaths) fs2.rmSync(temporaryPath, { force: true });
      }
      temporarySnapshotCandidates(temporaryPaths) {
        return temporaryPaths.flatMap((temporaryPath) => {
          try {
            const envelope = this.readEnvelope(temporaryPath);
            const savedAt = Date.parse(envelope.savedAt);
            return Number.isFinite(savedAt) ? [{ temporaryPath, savedAt, data: envelope.data }] : [];
          } catch {
            return [];
          }
        }).sort((left, right) => right.savedAt - left.savedAt);
      }
      replaceTemporarySnapshot(temporaryPath, owner) {
        try {
          fs2.renameSync(temporaryPath, this.filePath);
          return;
        } catch (firstError) {
          const code = firstError.code;
          if (code !== "EEXIST" && code !== "EPERM") throw firstError;
        }
        const backupPath = `${this.filePath}.backup.${owner.pid}.${owner.token}`;
        let mainBackedUp = false;
        if (fs2.existsSync(this.filePath)) {
          fs2.renameSync(this.filePath, backupPath);
          mainBackedUp = true;
        }
        try {
          fs2.renameSync(temporaryPath, this.filePath);
        } catch (secondError) {
          if (mainBackedUp && !fs2.existsSync(this.filePath)) this.restoreQuarantinedPath(backupPath, this.filePath);
          throw secondError;
        }
        if (mainBackedUp) {
          try {
            fs2.rmSync(backupPath, { force: true });
          } catch {
          }
        }
      }
      recoverNewestTemporarySnapshot(temporaryPaths, owner) {
        const candidates = this.temporarySnapshotCandidates(temporaryPaths);
        const newest = candidates[0];
        if (!newest) return void 0;
        this.replaceTemporarySnapshot(newest.temporaryPath, owner);
        this.removeTemporarySnapshots(temporaryPaths.filter((temporaryPath) => temporaryPath !== newest.temporaryPath));
        return newest.data;
      }
      loadUnlocked(fallback, owner) {
        const temporaryPaths = this.temporarySnapshotPaths();
        const mainExists = fs2.existsSync(this.filePath);
        if (!mainExists) {
          const recovered = this.recoverNewestTemporarySnapshot(temporaryPaths, owner);
          if (recovered !== void 0) return recovered;
          if (!temporaryPaths.length) return structuredClone(fallback);
          throw new Error(`LOCAL_STATE_CORRUPTED \u2014 Kh\xF4ng th\u1EC3 ph\u1EE5c h\u1ED3i ${this.filePath} t\u1EEB snapshot t\u1EA1m.`);
        }
        try {
          const mainEnvelope = this.readEnvelope(this.filePath);
          const newestTemporary = this.temporarySnapshotCandidates(temporaryPaths)[0];
          const mainSavedAt = Date.parse(mainEnvelope.savedAt);
          if (newestTemporary && (!Number.isFinite(mainSavedAt) || newestTemporary.savedAt > mainSavedAt)) {
            this.replaceTemporarySnapshot(newestTemporary.temporaryPath, owner);
            this.removeTemporarySnapshots(temporaryPaths.filter((temporaryPath) => temporaryPath !== newestTemporary.temporaryPath));
            return newestTemporary.data;
          }
          this.removeTemporarySnapshots(temporaryPaths);
          return mainEnvelope.data;
        } catch (error) {
          const recovered = this.recoverNewestTemporarySnapshot(temporaryPaths, owner);
          if (recovered !== void 0) return recovered;
          this.removeTemporarySnapshots(temporaryPaths);
          throw new Error(`LOCAL_STATE_CORRUPTED \u2014 Kh\xF4ng th\u1EC3 \u0111\u1ECDc ${this.filePath}: ${error instanceof Error ? error.message : "invalid JSON"}`);
        }
      }
      load(fallback) {
        if (!this.enabled) return structuredClone(fallback);
        return this.withExclusiveLock((owner) => this.loadUnlocked(fallback, owner));
      }
      writeSnapshot(data, owner) {
        const temporaryPath = `${this.filePath}.tmp.${owner.pid}.${owner.token}`;
        const envelope = {
          schemaVersion: 1,
          savedAt: (/* @__PURE__ */ new Date()).toISOString(),
          data
        };
        fs2.writeFileSync(temporaryPath, `${JSON.stringify(envelope, null, 2)}
`, { encoding: "utf8", flag: "w" });
        this.replaceTemporarySnapshot(temporaryPath, owner);
      }
      save(data) {
        if (!this.enabled) return;
        this.withExclusiveLock((owner) => this.writeSnapshot(data, owner));
      }
      update(fallback, transform) {
        if (!this.enabled) {
          const latest = structuredClone(fallback);
          return transform(latest) ?? latest;
        }
        return this.withExclusiveLock((owner) => {
          const latest = this.loadUnlocked(fallback, owner);
          const next = transform(latest) ?? latest;
          this.writeSnapshot(next, owner);
          return next;
        });
      }
    };
  }
});

// server/src/repositories/workflow-event-ledger.ts
async function insertWorkflowEvents(client, events) {
  if (events.length === 0) return;
  const params = [];
  const values = events.map((event, index) => {
    const offset = index * 13;
    params.push(
      event.id,
      event.findingId,
      event.command,
      event.fromStatus,
      event.toStatus,
      event.actorUserId,
      event.actorName,
      event.actorRole,
      event.notes ?? null,
      event.rejectionReason ?? null,
      event.rejectedFromStage ?? null,
      JSON.stringify(event.evidenceSnapshot ?? []),
      event.createdAt
    );
    return `($${offset + 1}, $${offset + 2}, $${offset + 3}, $${offset + 4}, $${offset + 5}, $${offset + 6}, $${offset + 7}, $${offset + 8}, $${offset + 9}, $${offset + 10}, $${offset + 11}, $${offset + 12}::jsonb, $${offset + 13}::timestamptz)`;
  });
  await client.query(
    `INSERT INTO workflow_event_ledger(
       event_id, finding_id, command, from_status, to_status, actor_user_id,
       actor_name, actor_role, notes, rejection_reason, rejected_from_stage,
       evidence_snapshot, created_at
     ) VALUES ${values.join(", ")}
     ON CONFLICT (event_id) DO NOTHING`,
    params
  );
}
function mapWorkflowEvent(row) {
  const evidenceSnapshot = Array.isArray(row.evidence_snapshot) ? row.evidence_snapshot : [];
  return {
    id: String(row.event_id),
    findingId: String(row.finding_id),
    command: String(row.command),
    fromStatus: String(row.from_status),
    toStatus: String(row.to_status),
    actorUserId: String(row.actor_user_id),
    actorName: String(row.actor_name),
    actorRole: String(row.actor_role),
    ...row.notes === null || row.notes === void 0 ? {} : { notes: String(row.notes) },
    ...row.rejection_reason === null || row.rejection_reason === void 0 ? {} : { rejectionReason: String(row.rejection_reason) },
    ...row.rejected_from_stage === null || row.rejected_from_stage === void 0 ? {} : { rejectedFromStage: String(row.rejected_from_stage) },
    ...evidenceSnapshot.length > 0 ? { evidenceSnapshot } : {},
    createdAt: toIsoString(row.created_at)
  };
}
function toIsoString(value) {
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isFinite(date.getTime()) ? date.toISOString() : (/* @__PURE__ */ new Date(0)).toISOString();
}
var PostgresWorkflowEventLedger;
var init_workflow_event_ledger = __esm({
  "server/src/repositories/workflow-event-ledger.ts"() {
    "use strict";
    init_postgres_transaction();
    PostgresWorkflowEventLedger = class {
      pool;
      constructor(options) {
        this.pool = options.pool;
      }
      async loadAll() {
        return withBackendTransaction(this.pool, async (client) => {
          const result = await client.query(
            `SELECT event_id, finding_id, command, from_status, to_status, actor_user_id,
                actor_name, actor_role, notes, rejection_reason, rejected_from_stage,
                evidence_snapshot, created_at
           FROM workflow_event_ledger
          ORDER BY created_at ASC, event_id ASC`
          );
          return result.rows.map(mapWorkflowEvent);
        });
      }
      async append(events) {
        if (events.length === 0) return;
        await withBackendTransaction(this.pool, (client) => insertWorkflowEvents(client, events));
      }
    };
  }
});

// server/src/repositories/postgres-state.ts
function ownedPayload(row, fallback) {
  const stored = row?.payload;
  return stored === void 0 || stored === null ? structuredClone(fallback) : stored;
}
function readVersion(row) {
  const version = row?.version;
  return version === void 0 || version === null ? void 0 : String(version);
}
var PostgresStateRepository;
var init_postgres_state = __esm({
  "server/src/repositories/postgres-state.ts"() {
    "use strict";
    init_postgres_transaction();
    init_workflow_event_ledger();
    PostgresStateRepository = class {
      pool;
      snapshotId;
      /**
       * Version của snapshot mà tiến trình này đang giữ trong bộ nhớ; `undefined` khi chưa đọc lần nào.
       * Giữ nguyên dạng chuỗi vì cột là `BIGINT` và `pg` trả bigint về dưới dạng chuỗi để không mất
       * độ chính xác — so sánh chuỗi với chuỗi thì không có chỗ nào để sai lệch len vào.
       */
      observedVersion;
      constructor(options) {
        this.pool = options.pool;
        this.snapshotId = options.snapshotId ?? "primary";
      }
      async getStatus() {
        let client;
        try {
          client = await this.pool.connect();
          await client.query("SELECT 1");
          return { mode: "postgres", durable: true, ready: true };
        } catch (error) {
          return {
            mode: "postgres",
            durable: false,
            ready: false,
            warning: `POSTGRES_UNAVAILABLE \u2014 ${error instanceof Error ? error.message : "Kh\xF4ng th\u1EC3 k\u1EBFt n\u1ED1i database."}`
          };
        } finally {
          client?.release();
        }
      }
      async load(fallback) {
        return this.withTransaction(async (client) => {
          const row = await this.loadRow(client);
          this.observedVersion = readVersion(row);
          return ownedPayload(row, fallback);
        });
      }
      /**
       * Đọc snapshot chỉ khi nó đã đổi kể từ lần đọc gần nhất của tiến trình này; trả `undefined` khi
       * không đổi, để phía gọi bỏ qua luôn việc dựng lại state trong bộ nhớ.
       *
       * Phép so `version` nằm ngay trong database, nên khi state không đổi thì cột `payload` không hề
       * được trả về: không tốn băng thông, không `JSON.parse`, không `structuredClone`, và phía gọi
       * cũng không phải chiếu lại toàn bộ mảng. Đó là gần như toàn bộ chi phí của một request GET.
       *
       * Vẫn phải nằm trong transaction vì RLS của `app_state_snapshots` đòi
       * `current_setting('app.runtime_role') = 'backend'`, mà `set_config(..., true)` chỉ có hiệu lực
       * trong transaction hiện tại. Chạy ngoài transaction thì policy lọc sạch dòng và câu lệnh trả về
       * rỗng — không phải lỗi, mà là "chưa có snapshot", đúng kiểu hỏng dữ liệu âm thầm.
       *
       * Vẫn đúng tuyệt đối: `version` chỉ tăng khi `saveRow` ghi, nên "không đổi" nghĩa là state trong
       * bộ nhớ bằng đúng state dưới database, chứ không phải chấp nhận đọc dữ liệu cũ.
       */
      async loadIfChanged() {
        return this.withTransaction(async (client) => {
          const result = await client.query(
            `SELECT version, CASE WHEN version = $2::bigint THEN NULL ELSE payload END AS payload
         FROM app_state_snapshots WHERE id = $1`,
            [this.snapshotId, this.observedVersion ?? "-1"]
          );
          const row = result.rows[0];
          if (!row) return void 0;
          const version = readVersion(row);
          if (version !== void 0 && version === this.observedVersion) return void 0;
          this.observedVersion = version;
          return row.payload;
        });
      }
      async hasSnapshot() {
        return this.withTransaction(async (client) => await this.loadRow(client) !== void 0);
      }
      /**
       * Revision của snapshot vừa được tiến trình này commit. Projection bất đồng bộ phải mang revision
       * này xuống bảng đọc để một bản snapshot cũ hoàn tất muộn không thể ghi lùi dữ liệu mới hơn.
       */
      currentVersion() {
        return this.observedVersion;
      }
      async save(data) {
        await this.saveWithWorkflowEvents(data, []);
      }
      async update(fallback, transform) {
        return this.updateWithWorkflowEvents(fallback, transform, []);
      }
      /**
       * Ghi snapshot và các sự kiện workflow mới trong cùng một transaction.
       * Snapshot không chứa mảng lịch sử nữa; ledger append-only là nguồn đọc lịch sử.
       */
      async saveWithWorkflowEvents(data, events) {
        await this.withTransaction(async (client) => {
          await this.acquireWriteLock(client);
          await this.saveRow(client, data);
          await insertWorkflowEvents(client, events);
        });
      }
      async updateWithWorkflowEvents(fallback, transform, events, finalize) {
        return this.withTransaction(async (client) => {
          await this.acquireWriteLock(client);
          const row = await this.loadRow(client);
          const latest = ownedPayload(row, fallback);
          const transformed = await transform(latest, client);
          const next = transformed ?? latest;
          await this.saveRow(client, next);
          await insertWorkflowEvents(client, events);
          await finalize?.(client, next);
          return next;
        });
      }
      async withTransaction(operation) {
        const previousObservedVersion = this.observedVersion;
        try {
          return await withBackendTransaction(this.pool, operation);
        } catch (error) {
          this.observedVersion = previousObservedVersion;
          throw error;
        }
      }
      async acquireWriteLock(client) {
        await client.query("SELECT pg_advisory_xact_lock(hashtext('audit_bgs_app_state'))");
      }
      async loadRow(client) {
        const result = await client.query(
          "SELECT payload, version FROM app_state_snapshots WHERE id = $1",
          [this.snapshotId]
        );
        return result.rows[0];
      }
      async saveRow(client, data) {
        const result = await client.query(
          `INSERT INTO app_state_snapshots(id, payload, version, updated_at)
       VALUES ($1, $2::jsonb, 1, NOW())
       ON CONFLICT (id) DO UPDATE SET
         payload = EXCLUDED.payload,
         version = app_state_snapshots.version + 1,
         updated_at = NOW()
       RETURNING version`,
          [this.snapshotId, data]
        );
        this.observedVersion = readVersion(result.rows[0]);
      }
    };
  }
});

// server/src/repositories/state-repository.ts
function createStateRepository(options) {
  const dataStoreMode = options.dataStoreMode ?? "local-json";
  if (dataStoreMode === "postgres") {
    if (!options.postgresPool) assertDatabaseConfigured();
    return new PostgresStateRepository({
      pool: options.postgresPool ?? pool,
      snapshotId: options.snapshotId
    });
  }
  if (dataStoreMode === "local-json" || dataStoreMode === "memory") {
    return createLocalStateRepository({
      filePath: options.filePath,
      dataStoreMode,
      persistenceEnabled: options.persistenceEnabled
    });
  }
  throw new Error(
    `INVALID_DATA_STORE_MODE: DATA_STORE_MODE must be postgres, local-json or memory; received ${dataStoreMode}.`
  );
}
var init_state_repository = __esm({
  "server/src/repositories/state-repository.ts"() {
    "use strict";
    init_postgres();
    init_local_state();
    init_postgres_state();
  }
});

// server/src/repositories/outbox.ts
async function insertOutboxEvents(client, events) {
  for (const event of events) {
    await client.query(
      `INSERT INTO outbox_events(event_type, aggregate_type, aggregate_id, payload, dedupe_key)
       VALUES ($1, $2, $3, $4::jsonb, $5)
       ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING`,
      [event.eventType, event.aggregateType, event.aggregateId, JSON.stringify(event.payload), event.dedupeKey]
    );
  }
}
var PostgresOutbox;
var init_outbox = __esm({
  "server/src/repositories/outbox.ts"() {
    "use strict";
    init_postgres_transaction();
    PostgresOutbox = class {
      constructor(pool2) {
        this.pool = pool2;
      }
      async enqueue(event) {
        await withBackendTransaction(this.pool, (client) => insertOutboxEvents(client, [event]));
      }
      /** Bounded operational summary; deliberately excludes event payloads and error details. */
      async metrics() {
        return withBackendTransaction(this.pool, async (client) => {
          const result = await client.query(
            `SELECT
           COUNT(*) FILTER (WHERE status = 'PENDING') AS pending_count,
           COUNT(*) FILTER (WHERE status = 'PROCESSING') AS processing_count,
           COUNT(*) FILTER (WHERE status = 'DEAD_LETTER') AS dead_letter_count,
           EXTRACT(EPOCH FROM (NOW() - MIN(created_at) FILTER (WHERE status = 'PENDING'))) * 1000
             AS oldest_pending_age_ms
         FROM outbox_events`
          );
          const row = result.rows[0];
          const oldestPendingAgeMs = row?.oldest_pending_age_ms;
          return {
            pendingCount: Number(row?.pending_count ?? 0),
            processingCount: Number(row?.processing_count ?? 0),
            deadLetterCount: Number(row?.dead_letter_count ?? 0),
            oldestPendingAgeMs: oldestPendingAgeMs == null ? null : Math.max(0, Number(oldestPendingAgeMs))
          };
        });
      }
      async list(limit) {
        return withBackendTransaction(this.pool, async (client) => {
          const result = await client.query(
            `SELECT id, event_type, aggregate_type, aggregate_id, payload, retry_count, dedupe_key,
              status, error_message, created_at, next_retry_at
         FROM outbox_events
        ORDER BY created_at DESC
        LIMIT $1`,
            [limit]
          );
          return result.rows.map((row) => ({
            id: String(row.id),
            eventType: String(row.event_type),
            aggregateType: String(row.aggregate_type),
            aggregateId: String(row.aggregate_id),
            payload: row.payload && typeof row.payload === "object" ? row.payload : {},
            retryCount: Number(row.retry_count ?? 0),
            status: String(row.status),
            createdAt: new Date(row.created_at).toISOString(),
            ...row.dedupe_key == null ? {} : { dedupeKey: String(row.dedupe_key) },
            ...row.error_message == null ? {} : { errorMessage: String(row.error_message) },
            ...row.next_retry_at == null ? {} : { nextRetryAt: new Date(row.next_retry_at).toISOString() }
          }));
        });
      }
      async retryDeadLetter(id) {
        return withBackendTransaction(this.pool, async (client) => {
          const result = await client.query(
            `UPDATE outbox_events
          SET status = 'PENDING', retry_count = 0, next_retry_at = NOW(), error_message = NULL,
              processed_at = NULL, lease_owner = NULL, lease_until = NULL
        WHERE id = $1 AND status = 'DEAD_LETTER'`,
            [id]
          );
          return Number(result.rowCount ?? 0) === 1;
        });
      }
      async claim(workerId, leaseMs, limit) {
        return withBackendTransaction(this.pool, async (client) => {
          const result = await client.query(
            `WITH candidates AS (
           SELECT id
             FROM outbox_events
            WHERE (
              status = 'PENDING' AND (next_retry_at IS NULL OR next_retry_at <= NOW())
            ) OR (
              status = 'PROCESSING' AND lease_until IS NOT NULL AND lease_until <= NOW()
            )
            ORDER BY created_at ASC
            FOR UPDATE SKIP LOCKED
            LIMIT $3
         )
         UPDATE outbox_events AS event
            SET status = 'PROCESSING',
                lease_owner = $1,
                lease_until = NOW() + ($2 || ' milliseconds')::interval,
                last_attempt_at = NOW()
           FROM candidates
          WHERE event.id = candidates.id
         RETURNING event.id, event.event_type, event.aggregate_type, event.aggregate_id,
                   event.payload, event.retry_count, event.dedupe_key`,
            [workerId, String(leaseMs), limit]
          );
          return result.rows.map((row) => ({
            id: String(row.id),
            eventType: String(row.event_type),
            aggregateType: String(row.aggregate_type),
            aggregateId: String(row.aggregate_id),
            payload: row.payload && typeof row.payload === "object" ? row.payload : {},
            retryCount: Number(row.retry_count ?? 0),
            ...row.dedupe_key === null || row.dedupe_key === void 0 ? {} : { dedupeKey: String(row.dedupe_key) }
          }));
        });
      }
      async markDelivered(id, workerId) {
        await withBackendTransaction(this.pool, async (client) => {
          await client.query(
            `UPDATE outbox_events
            SET status = 'DELIVERED', processed_at = NOW(), delivered_at = NOW(),
                lease_owner = NULL, lease_until = NULL, error_message = NULL
          WHERE id = $1 AND status = 'PROCESSING' AND lease_owner = $2`,
            [id, workerId]
          );
        });
      }
      async markFailed(id, workerId, errorMessage, retryDelayMs, maxAttempts) {
        await withBackendTransaction(this.pool, async (client) => {
          await client.query(
            `UPDATE outbox_events
            SET retry_count = retry_count + 1,
                status = CASE WHEN retry_count + 1 >= $5 THEN 'DEAD_LETTER' ELSE 'PENDING' END,
                next_retry_at = CASE WHEN retry_count + 1 >= $5 THEN NULL ELSE NOW() + ($4 || ' milliseconds')::interval END,
                error_message = LEFT($3, 1000),
                lease_owner = NULL,
                lease_until = NULL,
                processed_at = CASE WHEN retry_count + 1 >= $5 THEN NOW() ELSE NULL END
          WHERE id = $1 AND status = 'PROCESSING' AND lease_owner = $2`,
            [id, workerId, errorMessage, String(retryDelayMs), maxAttempts]
          );
        });
      }
    };
  }
});

// server/src/runtime/repositories.ts
import path3 from "node:path";
import crypto from "node:crypto";
async function publicTableExists(poolLike, name) {
  const client = await poolLike.connect();
  try {
    const result = await client.query("SELECT to_regclass($1) IS NOT NULL AS present", [`public.${name}`]);
    return result.rows[0]?.present === true;
  } catch {
    return false;
  } finally {
    client.release();
  }
}
function draftStoreUnavailable(error) {
  if (error instanceof DraftStoreUnavailableError) {
    throw new HttpProblem(503, "DRAFT_STORE_UNAVAILABLE", "Ch\u01B0a l\u01B0u nh\xE1p l\xEAn m\xE1y ch\u1EE7 \u0111\u01B0\u1EE3c", "M\xE1y ch\u1EE7 ch\u01B0a s\u1EB5n s\xE0ng l\u01B0u nh\xE1p. Nh\xE1p v\u1EABn \u0111\u01B0\u1EE3c gi\u1EEF tr\xEAn m\xE1y n\xE0y.");
  }
  throw error;
}
var stateRepository, postgresOutbox, userDraftStore;
var init_repositories = __esm({
  async "server/src/runtime/repositories.ts"() {
    "use strict";
    init_state_repository();
    init_postgres_state();
    init_outbox();
    init_postgres();
    init_user_drafts();
    init_problem();
    stateRepository = createStateRepository({
      filePath: process.env.LOCAL_STATE_FILE ?? path3.join(process.cwd(), "data", "local-state.json"),
      dataStoreMode: process.env.DATA_STORE_MODE,
      persistenceEnabled: process.env.NODE_ENV !== "test",
      snapshotId: process.env.STATE_SNAPSHOT_ID ?? (process.env.NODE_ENV === "test" ? `test-${process.pid}-${crypto.randomUUID().slice(0, 8)}` : void 0)
    });
    postgresOutbox = stateRepository instanceof PostgresStateRepository ? new PostgresOutbox(pool) : void 0;
    userDraftStore = stateRepository instanceof PostgresStateRepository ? await publicTableExists(pool, "user_drafts") ? new PostgresUserDrafts(pool) : new UnavailableUserDraftStore("Ch\u01B0a c\xF3 b\u1EA3ng user_drafts (migration 0133).") : new FileUserDraftStore(process.env.NODE_ENV === "test" ? void 0 : path3.join(process.cwd(), "data", "user-drafts.json"));
  }
});

// server/src/routes/me.ts
function registerMeRoutes(app2) {
  app2.get("/api/v1/me", async (req) => {
    const user = getCurrentUser(req);
    return { user };
  });
  app2.get("/api/v1/me/drafts/:scope", async (req) => {
    const user = getCurrentUser(req);
    const scope = DraftScopeSchema.parse(req.params.scope);
    return { scope, drafts: await userDraftStore.list(user.id, scope).catch(draftStoreUnavailable) };
  });
  app2.put("/api/v1/me/drafts/:scope", async (req) => {
    const user = getCurrentUser(req);
    const scope = DraftScopeSchema.parse(req.params.scope);
    const body = DraftChangesBodySchema.parse(req.body);
    const now = /* @__PURE__ */ new Date();
    const latest = new Date(now.getTime() + 5 * 6e4).toISOString();
    const changes = {};
    for (const [key, change] of Object.entries(body.drafts)) {
      changes[key] = change === null ? null : { text: change.text, updatedAt: change.updatedAt > latest ? now.toISOString() : change.updatedAt };
    }
    return { scope, drafts: await userDraftStore.apply(user.id, scope, changes, now).catch(draftStoreUnavailable) };
  });
}
var init_me = __esm({
  async "server/src/routes/me.ts"() {
    "use strict";
    init_user_drafts();
    init_access();
    await init_repositories();
  }
});

// server/src/security/evidence-content.ts
import path4 from "node:path";
function beginsWith(bytes, signature) {
  return bytes.length >= signature.length && signature.every((value, index) => bytes[index] === value);
}
function containsAscii(bytes, text) {
  return bytes.includes(Buffer.from(text, "ascii"));
}
function rejectUnsafeArchive() {
  throw new HttpProblem(
    422,
    "EVIDENCE_ARCHIVE_UNSAFE",
    "T\u1EC7p n\xE9n minh ch\u1EE9ng kh\xF4ng an to\xE0n",
    "G\xF3i DOCX/XLSX v\u01B0\u1EE3t gi\u1EDBi h\u1EA1n gi\u1EA3i n\xE9n ho\u1EB7c c\xF3 c\u1EA5u tr\xFAc ZIP kh\xF4ng an to\xE0n."
  );
}
function findEndOfCentralDirectory(bytes) {
  const earliestOffset = Math.max(0, bytes.length - 65535 - 22);
  for (let offset = bytes.length - 22; offset >= earliestOffset; offset -= 1) {
    if (bytes.readUInt32LE(offset) === 101010256) return offset;
  }
  return -1;
}
function inspectOoxmlArchive(bytes) {
  const endOffset = findEndOfCentralDirectory(bytes);
  if (endOffset < 0) rejectUnsafeArchive();
  const disk = bytes.readUInt16LE(endOffset + 4);
  const centralDirectoryDisk = bytes.readUInt16LE(endOffset + 6);
  const diskEntries = bytes.readUInt16LE(endOffset + 8);
  const entryCount = bytes.readUInt16LE(endOffset + 10);
  const centralDirectorySize = bytes.readUInt32LE(endOffset + 12);
  const centralDirectoryOffset = bytes.readUInt32LE(endOffset + 16);
  const centralDirectoryEnd = centralDirectoryOffset + centralDirectorySize;
  if (disk !== 0 || centralDirectoryDisk !== 0 || diskEntries !== entryCount || entryCount === 0 || entryCount > MAX_OOXML_ENTRIES || centralDirectoryOffset > endOffset || centralDirectoryEnd > endOffset) {
    rejectUnsafeArchive();
  }
  let offset = centralDirectoryOffset;
  let totalUncompressedBytes = 0;
  const paths = /* @__PURE__ */ new Set();
  for (let index = 0; index < entryCount; index += 1) {
    if (offset + 46 > centralDirectoryEnd || bytes.readUInt32LE(offset) !== 33639248) rejectUnsafeArchive();
    const flags2 = bytes.readUInt16LE(offset + 8);
    const compressedSize = bytes.readUInt32LE(offset + 20);
    const uncompressedSize = bytes.readUInt32LE(offset + 24);
    const fileNameLength = bytes.readUInt16LE(offset + 28);
    const extraLength = bytes.readUInt16LE(offset + 30);
    const commentLength = bytes.readUInt16LE(offset + 32);
    const nextOffset = offset + 46 + fileNameLength + extraLength + commentLength;
    if ((flags2 & 1) !== 0 || nextOffset > centralDirectoryEnd) rejectUnsafeArchive();
    const localHeaderOffset = bytes.readUInt32LE(offset + 42);
    if (localHeaderOffset + 30 > centralDirectoryOffset || bytes.readUInt32LE(localHeaderOffset) !== 67324752) rejectUnsafeArchive();
    const localFileNameLength = bytes.readUInt16LE(localHeaderOffset + 26);
    const localExtraLength = bytes.readUInt16LE(localHeaderOffset + 28);
    const fileDataOffset = localHeaderOffset + 30 + localFileNameLength + localExtraLength;
    if (fileDataOffset + compressedSize > centralDirectoryOffset) rejectUnsafeArchive();
    totalUncompressedBytes += uncompressedSize;
    if (totalUncompressedBytes > MAX_OOXML_UNCOMPRESSED_BYTES || uncompressedSize > 0 && (compressedSize === 0 || uncompressedSize / compressedSize > MAX_OOXML_COMPRESSION_RATIO)) {
      rejectUnsafeArchive();
    }
    paths.add(bytes.subarray(offset + 46, offset + 46 + fileNameLength).toString("utf8"));
    offset = nextOffset;
  }
  if (offset !== centralDirectoryEnd) rejectUnsafeArchive();
  return paths;
}
function validateEvidenceContent(bytes, fileName, mimeType) {
  const extension = path4.extname(fileName).toLowerCase();
  const mime = mimeType.toLowerCase();
  const invalid = () => {
    throw new HttpProblem(
      415,
      "EVIDENCE_SIGNATURE_INVALID",
      "N\u1ED9i dung t\u1EC7p kh\xF4ng h\u1EE3p l\u1EC7",
      "N\u1ED9i dung t\u1EC7p kh\xF4ng kh\u1EDBp v\u1EDBi \u0111\u1ECBnh d\u1EA1ng minh ch\u1EE9ng \u0111\xE3 khai b\xE1o."
    );
  };
  if (extension === ".pdf" && mime === "application/pdf") {
    if (!beginsWith(bytes, [37, 80, 68, 70, 45])) invalid();
    return;
  }
  if ((extension === ".jpg" || extension === ".jpeg") && mime === "image/jpeg") {
    if (!beginsWith(bytes, [255, 216, 255])) invalid();
    return;
  }
  if (extension === ".png" && mime === "image/png") {
    if (!beginsWith(bytes, [137, 80, 78, 71, 13, 10, 26, 10])) invalid();
    return;
  }
  if (extension === ".docx" && mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") {
    if (!beginsWith(bytes, [80, 75, 3, 4]) || !containsAscii(bytes, "[Content_Types].xml") || !containsAscii(bytes, "word/document.xml")) invalid();
    const paths = inspectOoxmlArchive(bytes);
    if (!paths.has("[Content_Types].xml") || !paths.has("word/document.xml")) invalid();
    return;
  }
  if (extension === ".xlsx" && mime === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet") {
    if (!beginsWith(bytes, [80, 75, 3, 4]) || !containsAscii(bytes, "[Content_Types].xml") || !containsAscii(bytes, "xl/workbook.xml")) invalid();
    const paths = inspectOoxmlArchive(bytes);
    if (!paths.has("[Content_Types].xml") || !paths.has("xl/workbook.xml")) invalid();
    return;
  }
  invalid();
}
var MAX_OOXML_ENTRIES, MAX_OOXML_UNCOMPRESSED_BYTES, MAX_OOXML_COMPRESSION_RATIO;
var init_evidence_content = __esm({
  "server/src/security/evidence-content.ts"() {
    "use strict";
    init_problem();
    MAX_OOXML_ENTRIES = 2e3;
    MAX_OOXML_UNCOMPRESSED_BYTES = 100 * 1024 * 1024;
    MAX_OOXML_COMPRESSION_RATIO = 100;
  }
});

// server/src/adapters/google-drive.ts
import dotenv2 from "dotenv";
import fs3 from "fs";
import path5 from "path";
import crypto2 from "crypto";
import { Readable } from "node:stream";
import { JWT, OAuth2Client } from "google-auth-library";
function createLocalPreviewPdf() {
  const pageStream = (page) => {
    const content = `BT /F1 18 Tf 72 720 Td (AUDIT BGS - Local evidence preview - Page ${page} of 3) Tj ET`;
    return `<< /Length ${Buffer.byteLength(content, "ascii")} >>
stream
${content}
endstream`;
  };
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R 6 0 R 8 0 R] /Count 3 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>", pageStream(1), "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 7 0 R >>", pageStream(2), "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 9 0 R >>", pageStream(3)];
  let document = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((body, index) => {
    offsets.push(Buffer.byteLength(document, "ascii"));
    document += `${index + 1} 0 obj
${body}
endobj
`;
  });
  const xrefOffset = Buffer.byteLength(document, "ascii");
  const xrefPadding = " ";
  const xrefEntries = offsets.slice(1).map((offset) => `${String(offset).padStart(10, "0")} 00000 n${xrefPadding}`).join("\n");
  document += `xref
0 ${objects.length + 1}
0000000000 65535 f${xrefPadding}
${xrefEntries}
trailer
<< /Size ${objects.length + 1} /Root 1 0 R >>
startxref
${xrefOffset}
%%EOF
`;
  return Buffer.from(document, "ascii");
}
function parseServiceAccount(raw) {
  if (!raw) return null;
  try {
    const decoded = raw.trim().startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8");
    const parsed = JSON.parse(decoded);
    if (!parsed.client_email || !parsed.private_key) return null;
    return { client_email: parsed.client_email, private_key: parsed.private_key.replace(/\\n/g, "\n") };
  } catch {
    return null;
  }
}
function escapeDriveQuery(value) {
  return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}
function sanitizeDriveFolderSegment(value) {
  return value.normalize("NFC").replace(/[^a-zA-Z0-9_\u00C0-\u1EF9-]/g, "_").replace(/_+/g, "_").replace(/^_|_$/g, "");
}
function spreadsheetColumnName(columnCount) {
  let value = columnCount;
  let result = "";
  while (value > 0) {
    value -= 1;
    result = String.fromCharCode(65 + value % 26) + result;
    value = Math.floor(value / 26);
  }
  return result;
}
var DRIVE_SCOPE, DRIVE_API, DRIVE_UPLOAD_API, SHEETS_API, FOLDER_MIME_TYPE, SPREADSHEET_MIME_TYPE, QUARANTINE_FOLDER_NAME, GoogleDriveAdapter, googleDriveService;
var init_google_drive = __esm({
  "server/src/adapters/google-drive.ts"() {
    "use strict";
    init_problem();
    init_evidence_content();
    if (process.env.NODE_ENV !== "test") dotenv2.config();
    DRIVE_SCOPE = "https://www.googleapis.com/auth/drive";
    DRIVE_API = "https://www.googleapis.com/drive/v3";
    DRIVE_UPLOAD_API = "https://www.googleapis.com/upload/drive/v3";
    SHEETS_API = "https://sheets.googleapis.com/v4";
    FOLDER_MIME_TYPE = "application/vnd.google-apps.folder";
    SPREADSHEET_MIME_TYPE = "application/vnd.google-apps.spreadsheet";
    QUARANTINE_FOLDER_NAME = "_quarantine";
    GoogleDriveAdapter = class {
      localFallbackDir;
      storageMode;
      googleDriveRootFolderId;
      googleDriveAuthMode;
      serviceAccount;
      googleOAuthClientId;
      googleOAuthClientSecret;
      googleOAuthRedirectUri;
      googleOAuthRefreshToken;
      accessTokenProvider;
      fetchImpl;
      constructor(options = {}) {
        this.storageMode = options.storageMode ?? process.env.EVIDENCE_STORAGE_MODE ?? "local";
        this.googleDriveRootFolderId = options.googleDriveRootFolderId ?? process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID;
        this.googleDriveAuthMode = options.googleDriveAuthMode ?? (process.env.GOOGLE_DRIVE_AUTH_MODE === "oauth-user" ? "oauth-user" : "service-account");
        this.serviceAccount = parseServiceAccount(options.googleServiceAccountKey ?? process.env.GOOGLE_SERVICE_ACCOUNT_JSON ?? process.env.GOOGLE_SERVICE_ACCOUNT_KEY);
        this.googleOAuthClientId = options.googleOAuthClientId ?? process.env.GOOGLE_OAUTH_CLIENT_ID;
        this.googleOAuthClientSecret = options.googleOAuthClientSecret ?? process.env.GOOGLE_OAUTH_CLIENT_SECRET;
        this.googleOAuthRedirectUri = options.googleOAuthRedirectUri ?? process.env.GOOGLE_OAUTH_REDIRECT_URI;
        this.googleOAuthRefreshToken = options.googleOAuthRefreshToken ?? process.env.GOOGLE_OAUTH_REFRESH_TOKEN;
        this.accessTokenProvider = options.accessTokenProvider;
        this.fetchImpl = options.fetchImpl ?? fetch;
        this.localFallbackDir = path5.resolve(options.localEvidenceDir ?? process.env.LOCAL_EVIDENCE_DIR ?? path5.join(process.cwd(), "data", "drive_storage"));
        if (this.storageMode === "local" && !fs3.existsSync(this.localFallbackDir)) fs3.mkdirSync(this.localFallbackDir, { recursive: true });
      }
      async getStorageStatus() {
        if (this.storageMode === "local") return { mode: "local", durable: true, ready: true };
        if (this.storageMode !== "google-drive") return { mode: "misconfigured", durable: false, ready: false, warning: `EVIDENCE_STORAGE_MODE=${this.storageMode} kh\xF4ng h\u1EE3p l\u1EC7; h\u1EC7 th\u1ED1ng kh\xF4ng fallback local.` };
        if (!this.googleDriveRootFolderId) return this.googleNotReady("Thi\u1EBFu c\u1EA5u h\xECnh GOOGLE_DRIVE_ROOT_FOLDER_ID; h\u1EC7 th\u1ED1ng kh\xF4ng fallback local.");
        if (!this.hasCredential()) return this.googleNotReady(this.credentialWarning());
        try {
          await this.requireGoogleRootFolder();
          return { mode: "google-drive", durable: true, ready: true };
        } catch (error) {
          return this.googleNotReady(error instanceof HttpProblem ? error.message : "Kh\xF4ng th\u1EC3 x\xE1c minh Google Drive API v3.");
        }
      }
      validateUploadMetadata(fileName, mimeType, fileSize) {
        const allowedByExtension = { ".pdf": ["application/pdf"], ".docx": ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"], ".xlsx": ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"], ".jpg": ["image/jpeg"], ".jpeg": ["image/jpeg"], ".png": ["image/png"] };
        const dangerousSegments = /* @__PURE__ */ new Set(["exe", "com", "bat", "cmd", "ps1", "js", "mjs", "vbs", "scr", "msi", "jar"]);
        const baseName = path5.basename(fileName.replaceAll("\\", "/"));
        if (!baseName || baseName !== fileName) throw new HttpProblem(415, "UNSAFE_FILE_NAME", "T\xEAn t\u1EC7p kh\xF4ng an to\xE0n", "T\xEAn t\u1EC7p kh\xF4ng \u0111\u01B0\u1EE3c ch\u1EE9a \u0111\u01B0\u1EDDng d\u1EABn.");
        if (!Number.isSafeInteger(fileSize) || fileSize <= 0 || fileSize > 25 * 1024 * 1024) throw new HttpProblem(413, "EVIDENCE_SIZE_INVALID", "K\xEDch th\u01B0\u1EDBc t\u1EC7p kh\xF4ng h\u1EE3p l\u1EC7", "Minh ch\u1EE9ng ph\u1EA3i l\u1EDBn h\u01A1n 0 byte v\xE0 kh\xF4ng v\u01B0\u1EE3t qu\xE1 25 MB.");
        if (!allowedByExtension[path5.extname(baseName).toLowerCase()]?.includes(mimeType.toLowerCase())) throw new HttpProblem(415, "EVIDENCE_TYPE_NOT_ALLOWED", "Lo\u1EA1i t\u1EC7p kh\xF4ng \u0111\u01B0\u1EE3c h\u1ED7 tr\u1EE3", "Ch\u1EC9 ch\u1EA5p nh\u1EADn PDF, DOCX, XLSX, JPG v\xE0 PNG \u0111\xFAng MIME type.");
        if (baseName.toLowerCase().split(".").slice(0, -1).some((segment) => dangerousSegments.has(segment))) throw new HttpProblem(415, "DOUBLE_EXTENSION_REJECTED", "T\u1EC7p c\xF3 ph\u1EA7n m\u1EDF r\u1ED9ng k\xE9p nguy hi\u1EC3m", "T\xEAn t\u1EC7p ch\u1EE9a ph\u1EA7n m\u1EDF r\u1ED9ng th\u1EF1c thi \u1EA9n.");
        const sanitized = baseName.normalize("NFC").replace(/[^\p{L}\p{N}._ -]/gu, "_").replace(/\s+/g, " ").trim();
        if (!sanitized) throw new HttpProblem(415, "UNSAFE_FILE_NAME", "T\xEAn t\u1EC7p kh\xF4ng an to\xE0n", "T\xEAn t\u1EC7p kh\xF4ng c\xF2n k\xFD t\u1EF1 h\u1EE3p l\u1EC7 sau khi chu\u1EA9n h\xF3a.");
        return sanitized;
      }
      createOAuthAuthorizationUrl(state) {
        if (!state) throw new HttpProblem(422, "GOOGLE_OAUTH_STATE_INVALID", "OAuth state kh\xF4ng h\u1EE3p l\u1EC7", "Kh\xF4ng th\u1EC3 b\u1EAFt \u0111\u1EA7u k\u1EBFt n\u1ED1i Google Drive do thi\u1EBFu OAuth state.");
        const client = this.requireOAuthClient();
        return client.generateAuthUrl({
          access_type: "offline",
          include_granted_scopes: true,
          prompt: "consent",
          scope: [DRIVE_SCOPE],
          state
        });
      }
      async exchangeOAuthCode(code) {
        if (!code) throw new HttpProblem(422, "GOOGLE_OAUTH_CODE_INVALID", "OAuth code kh\xF4ng h\u1EE3p l\u1EC7", "Google kh\xF4ng g\u1EEDi authorization code.");
        const client = this.requireOAuthClient();
        try {
          const { tokens } = await client.getToken(code);
          if (!tokens.refresh_token) throw new HttpProblem(409, "GOOGLE_OAUTH_REFRESH_TOKEN_MISSING", "Google ch\u01B0a c\u1EA5p refresh token", "H\xE3y thu h\u1ED3i quy\u1EC1n \u1EE9ng d\u1EE5ng r\u1ED3i k\u1EBFt n\u1ED1i l\u1EA1i \u0111\u1EC3 Google hi\u1EC3n th\u1ECB m\xE0n h\xECnh ch\u1EA5p thu\u1EADn.");
          this.googleOAuthRefreshToken = tokens.refresh_token;
          return tokens.refresh_token;
        } catch (error) {
          if (error instanceof HttpProblem) throw error;
          throw new HttpProblem(503, "GOOGLE_OAUTH_EXCHANGE_FAILED", "Kh\xF4ng th\u1EC3 ho\xE0n t\u1EA5t k\u1EBFt n\u1ED1i Google Drive", "Google t\u1EEB ch\u1ED1i ho\u1EB7c kh\xF4ng th\u1EC3 \u0111\u1ED5i authorization code.");
        }
      }
      setOAuthRefreshToken(refreshToken) {
        this.googleOAuthRefreshToken = refreshToken?.trim() || void 0;
      }
      async getReportSpreadsheetStatus() {
        try {
          await this.requireGoogleRootFolderAccess();
          return { ready: true, message: "Google Drive \u0111\xE3 s\u1EB5n s\xE0ng \u0111\u1EC3 t\u1EA1o b\u1EA3ng." };
        } catch (error) {
          return { ready: false, message: error instanceof Error ? error.message : "Google Drive ch\u01B0a s\u1EB5n s\xE0ng." };
        }
      }
      async createReportSpreadsheet(params) {
        await this.requireGoogleRootFolderAccess();
        const reportName = params.reportName.normalize("NFC").trim().slice(0, 255);
        const sheetName = params.sheetName.normalize("NFC").trim().slice(0, 100);
        const headers = params.columns.map((column) => column.label.normalize("NFC").trim()).filter(Boolean);
        if (!reportName || !sheetName || !headers.length || headers.length > 200) {
          throw new HttpProblem(422, "REPORT_SPREADSHEET_INVALID", "C\u1EA5u h\xECnh Google Sheet ch\u01B0a h\u1EE3p l\u1EC7", "C\u1EA7n t\xEAn b\xE1o c\xE1o, t\xEAn sheet v\xE0 t\u1EEB 1 \u0111\u1EBFn 200 c\u1ED9t d\u1EEF li\u1EC7u.");
        }
        const created = await this.driveFetchJson(
          `${DRIVE_API}/files?${new URLSearchParams({ supportsAllDrives: "true", fields: "id,name,webViewLink" })}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json; charset=UTF-8" },
            body: JSON.stringify({ name: reportName, mimeType: SPREADSHEET_MIME_TYPE, parents: [this.googleDriveRootFolderId] })
          }
        );
        try {
          const metadata = await this.googleFetchJson(
            `${SHEETS_API}/spreadsheets/${encodeURIComponent(created.id)}?fields=sheets(properties(sheetId,title))`,
            void 0,
            "Google Sheets"
          );
          const firstSheet = metadata.sheets?.[0]?.properties;
          if (firstSheet?.sheetId === void 0) {
            throw new HttpProblem(503, "GOOGLE_SHEETS_INVALID_RESPONSE", "Kh\xF4ng th\u1EC3 chu\u1EA9n b\u1ECB Google Sheet", "Google Sheets kh\xF4ng tr\u1EA3 v\u1EC1 trang t\xEDnh m\u1EB7c \u0111\u1ECBnh.");
          }
          if (firstSheet.title !== sheetName) {
            await this.googleFetch(`${SHEETS_API}/spreadsheets/${encodeURIComponent(created.id)}:batchUpdate`, {
              method: "POST",
              headers: { "Content-Type": "application/json; charset=UTF-8" },
              body: JSON.stringify({ requests: [{ updateSheetProperties: { properties: { sheetId: firstSheet.sheetId, title: sheetName }, fields: "title" } }] })
            }, "Google Sheets");
          }
          const range = `'${sheetName.replaceAll("'", "''")}'!A1:${spreadsheetColumnName(headers.length)}1`;
          await this.googleFetch(`${SHEETS_API}/spreadsheets/${encodeURIComponent(created.id)}/values/${encodeURIComponent(range)}?valueInputOption=RAW`, {
            method: "PUT",
            headers: { "Content-Type": "application/json; charset=UTF-8" },
            body: JSON.stringify({ majorDimension: "ROWS", values: [headers] })
          }, "Google Sheets");
          return {
            spreadsheetId: created.id,
            spreadsheetUrl: created.webViewLink ?? `https://docs.google.com/spreadsheets/d/${created.id}/edit`,
            sheetName
          };
        } catch (error) {
          await this.driveFetch(`${DRIVE_API}/files/${encodeURIComponent(created.id)}?supportsAllDrives=true`, { method: "DELETE" }).catch(() => void 0);
          throw error;
        }
      }
      generateFolderPath(params) {
        const campaign = sanitizeDriveFolderSegment(params.campaignCode ?? "KHONG_CHUYEN_DE");
        return `/${campaign}/${sanitizeDriveFolderSegment(params.channelCode)}/${params.year}/${sanitizeDriveFolderSegment(params.clusterName)}/CN_${sanitizeDriveFolderSegment(params.branchCode)}/KHACH_HANG/${sanitizeDriveFolderSegment(params.cif)}_${sanitizeDriveFolderSegment(params.customerName ?? "KHACH_HANG")}/LOI_${sanitizeDriveFolderSegment(params.errorCode)}`;
      }
      generateCampaignEvidenceFolderPath(params) {
        return `/KHACH_HANG/${sanitizeDriveFolderSegment(params.cif)}_${sanitizeDriveFolderSegment(params.customerName ?? "KHACH_HANG")}/LOI_${sanitizeDriveFolderSegment(params.errorCode)}`;
      }
      async createResumableUploadSession(params) {
        this.requireGoogleMode();
        const fileName = this.validateUploadMetadata(params.fileName, params.mimeType, params.fileSize);
        this.requireChecksum(params.sha256Checksum);
        const parentId = await this.ensureGoogleFolderPath(params.folderPath, params.rootFolderId);
        const driveFileId = await this.generateDriveFileId();
        const response = await this.driveFetch(`${DRIVE_UPLOAD_API}/files?uploadType=resumable&supportsAllDrives=true`, { method: "POST", headers: { "Content-Type": "application/json; charset=UTF-8", "X-Upload-Content-Type": params.mimeType, "X-Upload-Content-Length": String(params.fileSize) }, body: JSON.stringify({ id: driveFileId, name: fileName, mimeType: params.mimeType, parents: [parentId], appProperties: { auditBgsFindingId: params.findingId, auditBgsSha256: params.sha256Checksum } }) });
        const uploadUrl = response.headers.get("location");
        if (!uploadUrl) throw new HttpProblem(503, "GOOGLE_DRIVE_UPLOAD_SESSION_FAILED", "Kh\xF4ng t\u1EA1o \u0111\u01B0\u1EE3c phi\xEAn t\u1EA3i Google Drive", "Google Drive kh\xF4ng tr\u1EA3 v\u1EC1 URL t\u1EA3i l\xEAn c\xF3 th\u1EC3 ti\u1EBFp t\u1EE5c.");
        return { uploadMode: "google-drive", uploadUrl, driveFileId, fileName, mimeType: params.mimeType, fileSize: params.fileSize, sha256Checksum: params.sha256Checksum };
      }
      async completeResumableUpload(params) {
        this.requireGoogleMode();
        const fileName = this.validateUploadMetadata(params.fileName, params.mimeType, params.fileSize);
        this.requireChecksum(params.sha256Checksum);
        const expectedParentId = await this.ensureGoogleFolderPath(params.folderPath, params.rootFolderId);
        const metadata = await this.driveFetchJson(`${DRIVE_API}/files/${encodeURIComponent(params.driveFileId)}?fields=id,name,mimeType,size,parents,trashed,appProperties&supportsAllDrives=true`);
        if (metadata.id !== params.driveFileId || metadata.name !== fileName || metadata.mimeType !== params.mimeType || Number(metadata.size) !== params.fileSize || metadata.trashed || !metadata.parents?.includes(expectedParentId) || metadata.appProperties?.auditBgsFindingId !== params.findingId || metadata.appProperties?.auditBgsSha256 !== params.sha256Checksum) throw new HttpProblem(409, "GOOGLE_DRIVE_UPLOAD_VERIFICATION_FAILED", "Kh\xF4ng x\xE1c minh \u0111\u01B0\u1EE3c t\u1EC7p Google Drive", "Metadata t\u1EC7p t\u1EA3i l\xEAn kh\xF4ng kh\u1EDBp v\u1EDBi phi\xEAn minh ch\u1EE9ng \u0111\xE3 y\xEAu c\u1EA7u.");
        return { driveFileId: metadata.id, driveUrl: `/api/v1/evidence/${metadata.id}/content`, sha256Checksum: params.sha256Checksum, fileSize: params.fileSize, mimeType: params.mimeType, folderPath: params.folderPath };
      }
      async verifyCompletedEvidenceContent(params) {
        this.requireGoogleMode();
        const response = await this.driveFetch(`${DRIVE_API}/files/${encodeURIComponent(params.driveFileId)}?alt=media&supportsAllDrives=true`);
        const bytes = Buffer.from(await response.arrayBuffer());
        const checksum = crypto2.createHash("sha256").update(bytes).digest("hex");
        if (checksum !== params.sha256Checksum.toLowerCase()) {
          throw new HttpProblem(409, "EVIDENCE_CHECKSUM_MISMATCH", "Kh\xF4ng x\xE1c minh \u0111\u01B0\u1EE3c n\u1ED9i dung minh ch\u1EE9ng", "N\u1ED9i dung t\u1EC7p Google Drive kh\xF4ng kh\u1EDBp checksum c\u1EE7a phi\xEAn t\u1EA3i l\xEAn.");
        }
        validateEvidenceContent(bytes, params.fileName, params.mimeType);
      }
      usesGoogleDriveStorage() {
        return this.storageMode === "google-drive";
      }
      async uploadEvidenceFile(params) {
        if (this.storageMode === "google-drive") {
          if (!this.googleDriveRootFolderId || !this.accessTokenProvider && !this.serviceAccount) this.requireGoogleMode();
          throw new HttpProblem(503, "GOOGLE_DRIVE_DIRECT_UPLOAD_REQUIRED", "C\u1EA7n t\u1EA3i tr\u1EF1c ti\u1EBFp l\xEAn Google Drive", "D\xF9ng API upload-session \u0111\u1EC3 tr\xECnh duy\u1EC7t t\u1EA3i t\u1EC7p tr\u1EF1c ti\u1EBFp l\xEAn Google Drive.");
        }
        if (this.storageMode !== "local") throw this.invalidModeProblem();
        const fileSize = params.fileBuffer.length;
        const safeFileName = this.validateUploadMetadata(params.fileName, params.mimeType, fileSize);
        const sha256Checksum = crypto2.createHash("sha256").update(params.fileBuffer).digest("hex");
        const fileId = `drive_${crypto2.randomUUID()}`;
        const targetFolder = path5.resolve(this.localFallbackDir, params.folderPath.replace(/^[/\\]+/, ""));
        if (targetFolder !== this.localFallbackDir && !targetFolder.startsWith(`${this.localFallbackDir}${path5.sep}`)) throw new HttpProblem(400, "UNSAFE_STORAGE_PATH", "\u0110\u01B0\u1EDDng d\u1EABn l\u01B0u tr\u1EEF kh\xF4ng h\u1EE3p l\u1EC7", "\u0110\u01B0\u1EDDng d\u1EABn th\u01B0 m\u1EE5c minh ch\u1EE9ng v\u01B0\u1EE3t ngo\xE0i th\u01B0 m\u1EE5c local cho ph\xE9p.");
        if (!fs3.existsSync(targetFolder)) fs3.mkdirSync(targetFolder, { recursive: true });
        fs3.writeFileSync(path5.join(targetFolder, `${fileId}_${safeFileName}`), params.fileBuffer);
        return { driveFileId: fileId, driveUrl: `/api/v1/evidence/${fileId}/content`, sha256Checksum, fileSize, mimeType: params.mimeType, folderPath: params.folderPath };
      }
      /**
       * Removes a file reserved for a resumable upload that was never registered as evidence.
       * Callers must only pass an ID from their own pending-upload registry; this is deliberately
       * not used when a user revokes an already-audited evidence record.
       */
      async deleteEvidenceFile(driveFileId) {
        if (!/^[A-Za-z0-9_-]{1,255}$/.test(driveFileId)) {
          throw new HttpProblem(422, "EVIDENCE_FILE_ID_INVALID", "M\xE3 t\u1EC7p minh ch\u1EE9ng kh\xF4ng h\u1EE3p l\u1EC7", "M\xE3 t\u1EC7p kh\xF4ng \u0111\u01B0\u1EE3c ch\u1EE9a \u0111\u01B0\u1EDDng d\u1EABn ho\u1EB7c k\xFD t\u1EF1 kh\xF4ng h\u1EE3p l\u1EC7.");
        }
        if (this.storageMode === "google-drive") {
          this.requireGoogleMode();
          let response;
          try {
            response = await this.fetchImpl(
              `${DRIVE_API}/files/${encodeURIComponent(driveFileId)}?supportsAllDrives=true`,
              { method: "DELETE", headers: { Authorization: `Bearer ${await this.getAccessToken()}` } }
            );
          } catch {
            throw new HttpProblem(503, "GOOGLE_API_UNAVAILABLE", "Google Drive kh\xF4ng kh\u1EA3 d\u1EE5ng", "Kh\xF4ng k\u1EBFt n\u1ED1i \u0111\u01B0\u1EE3c Google Drive \u0111\u1EC3 d\u1ECDn t\u1EC7p t\u1EA3i d\u1EDF.");
          }
          if (response.status === 404) return false;
          if (!response.ok) {
            throw new HttpProblem(503, "GOOGLE_API_UNAVAILABLE", "Google Drive kh\xF4ng kh\u1EA3 d\u1EE5ng", `Google Drive tr\u1EA3 HTTP ${response.status} khi d\u1ECDn t\u1EC7p t\u1EA3i d\u1EDF.`);
          }
          return true;
        }
        if (this.storageMode !== "local") throw this.invalidModeProblem();
        const matchingFile = this.findLocalFile(driveFileId);
        if (!matchingFile) return false;
        const target = path5.resolve(this.localFallbackDir, matchingFile);
        if (target !== this.localFallbackDir && !target.startsWith(`${this.localFallbackDir}${path5.sep}`)) {
          throw new HttpProblem(400, "UNSAFE_STORAGE_PATH", "\u0110\u01B0\u1EDDng d\u1EABn l\u01B0u tr\u1EEF kh\xF4ng h\u1EE3p l\u1EC7", "\u0110\u01B0\u1EDDng d\u1EABn t\u1EC7p minh ch\u1EE9ng v\u01B0\u1EE3t ngo\xE0i th\u01B0 m\u1EE5c local cho ph\xE9p.");
        }
        fs3.unlinkSync(target);
        return true;
      }
      /**
       * Đưa tệp của minh chứng đã thu hồi ra khỏi thư mục làm việc: không xóa, vì hồ sơ kiểm toán có thể
       * cần đối chiếu lại, nhưng không còn nằm ở nơi người khác được chia sẻ hay đọc. Chạy lại an toàn.
       * Trả `false` khi không tìm thấy tệp.
       */
      async quarantineEvidenceFile(driveFileId) {
        if (!/^[A-Za-z0-9_-]{1,255}$/.test(driveFileId)) {
          throw new HttpProblem(422, "EVIDENCE_FILE_ID_INVALID", "M\xE3 t\u1EC7p minh ch\u1EE9ng kh\xF4ng h\u1EE3p l\u1EC7", "M\xE3 t\u1EC7p kh\xF4ng \u0111\u01B0\u1EE3c ch\u1EE9a \u0111\u01B0\u1EDDng d\u1EABn ho\u1EB7c k\xFD t\u1EF1 kh\xF4ng h\u1EE3p l\u1EC7.");
        }
        if (this.storageMode === "google-drive") return this.quarantineGoogleFile(driveFileId);
        if (this.storageMode !== "local") throw this.invalidModeProblem();
        const matchingFile = this.findLocalFile(driveFileId);
        if (!matchingFile) return false;
        const source = path5.resolve(this.localFallbackDir, matchingFile);
        const target = path5.resolve(this.localFallbackDir, QUARANTINE_FOLDER_NAME, matchingFile);
        for (const candidate of [source, target]) {
          if (!candidate.startsWith(`${this.localFallbackDir}${path5.sep}`)) {
            throw new HttpProblem(400, "UNSAFE_STORAGE_PATH", "\u0110\u01B0\u1EDDng d\u1EABn l\u01B0u tr\u1EEF kh\xF4ng h\u1EE3p l\u1EC7", "\u0110\u01B0\u1EDDng d\u1EABn t\u1EC7p minh ch\u1EE9ng v\u01B0\u1EE3t ngo\xE0i th\u01B0 m\u1EE5c local cho ph\xE9p.");
          }
        }
        fs3.mkdirSync(path5.dirname(target), { recursive: true });
        fs3.renameSync(source, target);
        return true;
      }
      findLocalFile(driveFileId) {
        return fs3.readdirSync(this.localFallbackDir, { recursive: true }).find((file) => path5.basename(file).startsWith(`${driveFileId}_`) && file.split(path5.sep)[0] !== QUARANTINE_FOLDER_NAME);
      }
      async quarantineGoogleFile(driveFileId) {
        this.requireGoogleMode();
        const fileUrl = `${DRIVE_API}/files/${encodeURIComponent(driveFileId)}`;
        let lookup;
        try {
          lookup = await this.fetchImpl(`${fileUrl}?fields=id,parents&supportsAllDrives=true`, { headers: { Authorization: `Bearer ${await this.getAccessToken()}` } });
        } catch {
          throw new HttpProblem(503, "GOOGLE_API_UNAVAILABLE", "Google Drive kh\xF4ng kh\u1EA3 d\u1EE5ng", "Kh\xF4ng k\u1EBFt n\u1ED1i \u0111\u01B0\u1EE3c Google Drive \u0111\u1EC3 c\xE1ch ly t\u1EC7p.");
        }
        if (lookup.status === 404) return false;
        if (!lookup.ok) throw new HttpProblem(503, "GOOGLE_API_UNAVAILABLE", "Google Drive kh\xF4ng kh\u1EA3 d\u1EE5ng", `Google Drive tr\u1EA3 HTTP ${lookup.status} khi c\xE1ch ly t\u1EC7p.`);
        const metadata = await lookup.json();
        const quarantineFolderId = await this.ensureGoogleFolderPath(QUARANTINE_FOLDER_NAME);
        const currentParents = metadata.parents ?? [];
        if (!currentParents.includes(quarantineFolderId)) {
          const move = new URLSearchParams({ addParents: quarantineFolderId, supportsAllDrives: "true" });
          if (currentParents.length) move.set("removeParents", currentParents.join(","));
          await this.driveFetch(`${fileUrl}?${move}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: "{}" });
        }
        const listed = await this.driveFetchJson(
          `${fileUrl}/permissions?${new URLSearchParams({ fields: "permissions(id,role,permissionDetails(inherited))", supportsAllDrives: "true" })}`
        );
        for (const permission of listed.permissions ?? []) {
          const inheritedOnly = Boolean(permission.permissionDetails?.length) && permission.permissionDetails.every((detail) => detail.inherited);
          if (permission.role === "owner" || inheritedOnly) continue;
          await this.driveFetch(`${fileUrl}/permissions/${encodeURIComponent(permission.id)}?supportsAllDrives=true`, { method: "DELETE" });
        }
        return true;
      }
      async getFileContentStream(driveFileId) {
        if (this.storageMode === "google-drive") {
          this.requireGoogleMode();
          const metadata = await this.driveFetchJson(`${DRIVE_API}/files/${encodeURIComponent(driveFileId)}?fields=id,name,mimeType&supportsAllDrives=true`);
          const response = await this.driveFetch(`${DRIVE_API}/files/${encodeURIComponent(driveFileId)}?alt=media&supportsAllDrives=true`);
          if (!response.body) throw new HttpProblem(503, "GOOGLE_DRIVE_CONTENT_UNAVAILABLE", "Kh\xF4ng \u0111\u1ECDc \u0111\u01B0\u1EE3c n\u1ED9i dung Google Drive", "Google Drive kh\xF4ng tr\u1EA3 v\u1EC1 lu\u1ED3ng n\u1ED9i dung t\u1EC7p.");
          return { stream: Readable.fromWeb(response.body), fileName: metadata.name, mimeType: metadata.mimeType };
        }
        if (this.storageMode !== "local") throw this.invalidModeProblem();
        if (driveFileId === "drive_mock_001" || driveFileId === "drive_mock_002") return { stream: Readable.from(createLocalPreviewPdf()), fileName: `${driveFileId}_local-preview.pdf`, mimeType: "application/pdf" };
        const matchingFile = this.findLocalFile(driveFileId);
        if (!matchingFile) return null;
        const mimeTypes = { ".pdf": "application/pdf", ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png" };
        return { stream: fs3.createReadStream(path5.join(this.localFallbackDir, matchingFile)), fileName: path5.basename(matchingFile).replace(`${driveFileId}_`, ""), mimeType: mimeTypes[path5.extname(matchingFile).toLowerCase()] ?? "application/octet-stream" };
      }
      googleNotReady(warning) {
        return { mode: "google-drive", durable: false, ready: false, warning };
      }
      invalidModeProblem() {
        return new HttpProblem(503, "EVIDENCE_STORAGE_MODE_INVALID", "Ch\u1EBF \u0111\u1ED9 l\u01B0u minh ch\u1EE9ng kh\xF4ng h\u1EE3p l\u1EC7", `EVIDENCE_STORAGE_MODE=${this.storageMode} kh\xF4ng \u0111\u01B0\u1EE3c h\u1ED7 tr\u1EE3; h\u1EC7 th\u1ED1ng kh\xF4ng fallback local.`);
      }
      requireChecksum(value) {
        if (!/^[a-f0-9]{64}$/i.test(value)) throw new HttpProblem(422, "EVIDENCE_CHECKSUM_INVALID", "Checksum kh\xF4ng h\u1EE3p l\u1EC7", "SHA-256 c\u1EE7a t\u1EC7p ph\u1EA3i c\xF3 \u0111\xFAng 64 k\xFD t\u1EF1 hexadecimal.");
      }
      hasCredential() {
        return Boolean(this.accessTokenProvider) || (this.googleDriveAuthMode === "oauth-user" ? Boolean(this.googleOAuthClientId && this.googleOAuthClientSecret && this.googleOAuthRedirectUri && this.googleOAuthRefreshToken) : Boolean(this.serviceAccount));
      }
      credentialWarning() {
        if (this.googleDriveAuthMode === "oauth-user") {
          if (!this.googleOAuthClientId || !this.googleOAuthClientSecret || !this.googleOAuthRedirectUri) {
            return "Thi\u1EBFu GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET ho\u1EB7c GOOGLE_OAUTH_REDIRECT_URI; h\u1EC7 th\u1ED1ng kh\xF4ng fallback local.";
          }
          return "Ch\u01B0a k\u1EBFt n\u1ED1i Google Drive c\xE1 nh\xE2n. Qu\u1EA3n tr\u1ECB vi\xEAn h\xE3y m\u1EDF /api/v1/integrations/google-drive/connect sau khi \u0111\u0103ng nh\u1EADp; h\u1EC7 th\u1ED1ng kh\xF4ng fallback local.";
        }
        return "Thi\u1EBFu ho\u1EB7c kh\xF4ng \u0111\u1ECDc \u0111\u01B0\u1EE3c c\u1EA5u h\xECnh credential GOOGLE_SERVICE_ACCOUNT_JSON; h\u1EC7 th\u1ED1ng kh\xF4ng fallback local.";
      }
      requireGoogleMode() {
        if (this.storageMode !== "google-drive") throw this.invalidModeProblem();
        if (!this.googleDriveRootFolderId || !this.hasCredential()) throw new HttpProblem(503, "GOOGLE_DRIVE_ADAPTER_NOT_READY", "Google Drive ch\u01B0a s\u1EB5n s\xE0ng", `${this.credentialWarning()} GOOGLE_DRIVE_ROOT_FOLDER_ID l\xE0 b\u1EAFt bu\u1ED9c.`);
      }
      requireOAuthClient() {
        if (this.googleDriveAuthMode !== "oauth-user" || !this.googleOAuthClientId || !this.googleOAuthClientSecret || !this.googleOAuthRedirectUri) {
          throw new HttpProblem(503, "GOOGLE_OAUTH_NOT_CONFIGURED", "OAuth Google Drive ch\u01B0a \u0111\u01B0\u1EE3c c\u1EA5u h\xECnh", "C\u1EA7n GOOGLE_DRIVE_AUTH_MODE=oauth-user c\xF9ng GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET v\xE0 GOOGLE_OAUTH_REDIRECT_URI.");
        }
        return new OAuth2Client(this.googleOAuthClientId, this.googleOAuthClientSecret, this.googleOAuthRedirectUri);
      }
      async getAccessToken() {
        if (this.accessTokenProvider) return this.accessTokenProvider();
        if (this.googleDriveAuthMode === "oauth-user") {
          if (!this.googleOAuthRefreshToken) throw new HttpProblem(503, "GOOGLE_DRIVE_ADAPTER_NOT_READY", "Google Drive ch\u01B0a s\u1EB5n s\xE0ng", "Ch\u01B0a c\xF3 refresh token OAuth cho Google Drive.");
          const client2 = this.requireOAuthClient();
          client2.setCredentials({ refresh_token: this.googleOAuthRefreshToken });
          const token2 = await client2.getAccessToken();
          if (!token2.token) throw new HttpProblem(503, "GOOGLE_DRIVE_AUTH_FAILED", "Kh\xF4ng x\xE1c th\u1EF1c \u0111\u01B0\u1EE3c Google Drive", "Google kh\xF4ng tr\u1EA3 access token cho t\xE0i kho\u1EA3n OAuth.");
          return token2.token;
        }
        if (!this.serviceAccount) throw new HttpProblem(503, "GOOGLE_DRIVE_ADAPTER_NOT_READY", "Google Drive ch\u01B0a s\u1EB5n s\xE0ng", "Kh\xF4ng \u0111\u1ECDc \u0111\u01B0\u1EE3c GOOGLE_SERVICE_ACCOUNT_JSON.");
        const client = new JWT({ email: this.serviceAccount.client_email, key: this.serviceAccount.private_key, scopes: [DRIVE_SCOPE] });
        const token = await client.getAccessToken();
        if (!token.token) throw new HttpProblem(503, "GOOGLE_DRIVE_AUTH_FAILED", "Kh\xF4ng x\xE1c th\u1EF1c \u0111\u01B0\u1EE3c Google Drive", "Google kh\xF4ng tr\u1EA3 access token cho service account.");
        return token.token;
      }
      async googleFetch(url, init = {}, service = "Google Drive") {
        let response;
        try {
          response = await this.fetchImpl(url, { ...init, headers: { Authorization: `Bearer ${await this.getAccessToken()}`, ...init.headers } });
        } catch {
          throw new HttpProblem(503, "GOOGLE_API_UNAVAILABLE", `${service} kh\xF4ng kh\u1EA3 d\u1EE5ng`, `Kh\xF4ng k\u1EBFt n\u1ED1i \u0111\u01B0\u1EE3c ${service}.`);
        }
        if (!response.ok) throw new HttpProblem(503, "GOOGLE_API_UNAVAILABLE", `${service} kh\xF4ng kh\u1EA3 d\u1EE5ng`, `${service} tr\u1EA3 HTTP ${response.status}.`);
        return response;
      }
      async googleFetchJson(url, init, service) {
        return (await this.googleFetch(url, init, service)).json();
      }
      async driveFetch(url, init = {}) {
        return this.googleFetch(url, init, "Google Drive");
      }
      async driveFetchJson(url, init) {
        return (await this.driveFetch(url, init)).json();
      }
      async requireGoogleRootFolder(rootFolderId = this.googleDriveRootFolderId) {
        this.requireGoogleMode();
        await this.requireGoogleRootFolderAccess(rootFolderId);
      }
      async requireGoogleRootFolderAccess(rootFolderId = this.googleDriveRootFolderId) {
        if (!rootFolderId || !this.hasCredential()) throw new HttpProblem(503, "GOOGLE_DRIVE_ADAPTER_NOT_READY", "Google Drive ch\u01B0a s\u1EB5n s\xE0ng", `${this.credentialWarning()} GOOGLE_DRIVE_ROOT_FOLDER_ID l\xE0 b\u1EAFt bu\u1ED9c.`);
        const folder = await this.driveFetchJson(`${DRIVE_API}/files/${encodeURIComponent(rootFolderId)}?fields=id,driveId,mimeType,trashed,capabilities(canAddChildren)&supportsAllDrives=true`);
        if (folder.id !== rootFolderId || folder.mimeType !== FOLDER_MIME_TYPE || folder.trashed || folder.capabilities?.canAddChildren === false) throw new HttpProblem(503, "GOOGLE_DRIVE_ROOT_UNAVAILABLE", "Th\u01B0 m\u1EE5c Google Drive ch\u01B0a s\u1EB5n s\xE0ng", "Credential hi\u1EC7n t\u1EA1i kh\xF4ng c\xF3 quy\u1EC1n th\xEAm t\u1EC7p v\xE0o th\u01B0 m\u1EE5c g\u1ED1c \u0111\xE3 c\u1EA5u h\xECnh.");
        if (this.googleDriveAuthMode === "service-account" && !folder.driveId) throw new HttpProblem(503, "GOOGLE_DRIVE_SHARED_DRIVE_REQUIRED", "C\u1EA7n d\xF9ng Shared Drive cho Google Drive", "Service account kh\xF4ng c\xF3 storage quota trong My Drive; h\xE3y \u0111\u1EB7t th\u01B0 m\u1EE5c g\u1ED1c trong Shared Drive v\xE0 c\u1EA5p quy\u1EC1n Contributor ho\u1EB7c Content manager.");
      }
      async ensureGoogleFolderPath(folderPath, rootFolderId = this.googleDriveRootFolderId) {
        await this.requireGoogleRootFolder(rootFolderId);
        let parentId = rootFolderId;
        for (const folderName of folderPath.split("/").filter(Boolean)) {
          const query = `name = '${escapeDriveQuery(folderName)}' and '${escapeDriveQuery(parentId)}' in parents and mimeType = '${FOLDER_MIME_TYPE}' and trashed = false`;
          const search = await this.driveFetchJson(`${DRIVE_API}/files?${new URLSearchParams({ q: query, fields: "files(id)", supportsAllDrives: "true", includeItemsFromAllDrives: "true" })}`);
          if (search.files?.[0]?.id) {
            parentId = search.files[0].id;
            continue;
          }
          const created = await this.driveFetchJson(`${DRIVE_API}/files?supportsAllDrives=true`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: folderName, mimeType: FOLDER_MIME_TYPE, parents: [parentId] }) });
          parentId = created.id;
        }
        return parentId;
      }
      async generateDriveFileId() {
        const result = await this.driveFetchJson(`${DRIVE_API}/files/generateIds?count=1&space=drive`);
        const id = result.ids?.[0];
        if (!id) throw new HttpProblem(503, "GOOGLE_DRIVE_ID_ALLOCATION_FAILED", "Kh\xF4ng t\u1EA1o \u0111\u01B0\u1EE3c ID t\u1EC7p Google Drive", "Google Drive kh\xF4ng tr\u1EA3 file ID cho phi\xEAn t\u1EA3i l\xEAn.");
        return id;
      }
    };
    googleDriveService = new GoogleDriveAdapter();
  }
});

// server/src/runtime/runtime-checks.ts
function buildReadinessPayload(dataStore, evidenceStorage, options = {}) {
  const includeDiagnostics = options.includeDiagnostics ?? false;
  const authMode = options.authMode ?? "local-credential-session";
  const runtimeEnvironment = options.runtimeEnvironment ?? process.env.NODE_ENV;
  const scannerRequired = runtimeEnvironment === "production";
  const scannerConfigured = options.scannerConfigured ?? evidenceScannerConfigurationStatus(process.env) === "configured";
  const scannerReady = !scannerRequired || scannerConfigured;
  const productionSafeAuth = authMode === "credentials" || authMode === "oidc";
  const diagnostic = (warning, fallback) => includeDiagnostics ? warning ?? fallback : REDACTED_DIAGNOSTIC;
  const postgresUnavailable = dataStore.mode === "postgres" && !dataStore.ready;
  const dataStoreMessage = dataStore.mode === "postgres" ? postgresUnavailable ? `Postgres kh\xF4ng s\u1EB5n s\xE0ng. ${diagnostic(dataStore.warning, "Kh\xF4ng th\u1EC3 x\xE1c nh\u1EADn k\u1EBFt n\u1ED1i database.")}` : "Postgres \u0111\xE3 k\u1EBFt n\u1ED1i; state \u0111ang l\u01B0u b\u1EC1n v\u1EEFng ngo\xE0i filesystem serverless." : dataStore.durable ? "Local mode \u0111ang l\u01B0u tr\u1EA1ng th\xE1i b\u1EC1n v\u1EEFng b\u1EB1ng JSON nguy\xEAn t\u1EED." : "Local mode \u0111ang ch\u1EA1y b\u1EB1ng b\u1ED9 nh\u1EDB; d\u1EEF li\u1EC7u s\u1EBD m\u1EA5t khi ti\u1EBFn tr\xECnh d\u1EEBng.";
  const evidenceMessage = evidenceStorage.ready ? "" : evidenceStorage.mode === "google-drive" ? ` Google Drive ch\u01B0a s\u1EB5n s\xE0ng. ${diagnostic(evidenceStorage.warning, "Adapter API v3 ch\u01B0a \u0111\u01B0\u1EE3c c\xE0i \u0111\u1EB7t.")} H\u1EC7 th\u1ED1ng kh\xF4ng fallback local.` : ` Ch\u1EBF \u0111\u1ED9 l\u01B0u minh ch\u1EE9ng kh\xF4ng h\u1EE3p l\u1EC7. ${diagnostic(evidenceStorage.warning, "C\u1EA7n c\u1EA5u h\xECnh EVIDENCE_STORAGE_MODE h\u1EE3p l\u1EC7.")} H\u1EC7 th\u1ED1ng kh\xF4ng fallback local.`;
  const scannerMessage = scannerReady ? "" : " Scanner minh ch\u1EE9ng ch\u01B0a c\u1EA5u h\xECnh; m\u1ECDi t\u1EC7p m\u1EDBi v\u1EABn b\u1ECB gi\u1EEF QUARANTINED v\xE0 kh\xF4ng th\u1EC3 \u0111\u01B0\u1EE3c d\xF9ng.";
  const ready = !postgresUnavailable && evidenceStorage.ready && scannerReady;
  const message = ready ? `${dataStoreMessage}${evidenceMessage}${scannerMessage} C\xE1c dependency ch\xEDnh \u0111\xE3 s\u1EB5n s\xE0ng.` : `${dataStoreMessage}${evidenceMessage}${scannerMessage} Ch\u01B0a \u0111\u1EE7 \u0111i\u1EC1u ki\u1EC7n ph\u1EE5c v\u1EE5 production.`;
  const redactedDataStore = includeDiagnostics || !("warning" in dataStore) || dataStore.warning === void 0 ? dataStore : { ...dataStore, warning: REDACTED_DIAGNOSTIC };
  const redactedEvidenceStorage = includeDiagnostics || evidenceStorage.warning === void 0 ? evidenceStorage : { ...evidenceStorage, warning: REDACTED_DIAGNOSTIC };
  return {
    status: ready ? "READY" : "DEGRADED",
    ready,
    checks: {
      dataStore: redactedDataStore,
      evidenceStorage: redactedEvidenceStorage,
      evidenceScanner: { configured: scannerConfigured, required: scannerRequired },
      auth: { mode: authMode, productionSafe: productionSafeAuth }
    },
    message
  };
}
function isProductionScannerEndpoint(value) {
  if (!value) return false;
  try {
    const endpoint = new URL(value);
    return endpoint.protocol === "https:" && !endpoint.username && !endpoint.password && !endpoint.search && !endpoint.hash;
  } catch {
    return false;
  }
}
function hasProductionScannerToken(value) {
  return Boolean(value?.trim()) && Buffer.byteLength(value, "utf8") >= 32;
}
function evidenceScannerConfigurationStatus(env) {
  const values = [
    env.EVIDENCE_SCANNER_WEBHOOK_URL,
    env.EVIDENCE_SCANNER_WEBHOOK_TOKEN,
    env.EVIDENCE_SCANNER_CALLBACK_BASE_URL,
    env.EVIDENCE_SCANNER_CALLBACK_TOKEN
  ];
  if (values.every((value) => !value?.trim())) return "absent";
  return isProductionScannerEndpoint(env.EVIDENCE_SCANNER_WEBHOOK_URL) && isProductionScannerEndpoint(env.EVIDENCE_SCANNER_CALLBACK_BASE_URL) && hasProductionScannerToken(env.EVIDENCE_SCANNER_WEBHOOK_TOKEN) && hasProductionScannerToken(env.EVIDENCE_SCANNER_CALLBACK_TOKEN) ? "configured" : "invalid";
}
function assertSafeRuntimeConfiguration(env = process.env) {
  if (env.NODE_ENV !== "production") return;
  const violations = [];
  const credentialAuth = env.AUTH_MODE === "credentials" || env.AUTH_MODE === "local-credential-session";
  const supabaseAuth = env.AUTH_MODE === "supabase";
  if (!credentialAuth && env.AUTH_MODE !== "oidc" && !supabaseAuth) violations.push("AUTH_MODE ph\u1EA3i l\xE0 credentials, supabase ho\u1EB7c oidc");
  if (env.SEED_DEMO_DATA === "true" || env.SEED_DEMO_USERS === "true") violations.push("SEED_DEMO_DATA kh\xF4ng \u0111\u01B0\u1EE3c b\u1EADt \u1EDF production");
  if (!supabaseAuth && (!env.BOOTSTRAP_ADMIN_USERNAME || !env.BOOTSTRAP_ADMIN_PASSWORD_HASH)) {
    violations.push("thi\u1EBFu BOOTSTRAP_ADMIN_USERNAME/BOOTSTRAP_ADMIN_PASSWORD_HASH");
  }
  if (!supabaseAuth && !env.BOOTSTRAP_ADMIN_EMAIL?.trim()) {
    violations.push("thi\u1EBFu BOOTSTRAP_ADMIN_EMAIL");
  }
  if (supabaseAuth) {
    if (!env.SUPABASE_URL || !(env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY) || !(env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY)) {
      violations.push("thi\u1EBFu SUPABASE_URL/SUPABASE_PUBLISHABLE_KEY/SUPABASE_SECRET_KEY");
    }
  } else if (!credentialAuth) {
    if (!env.OIDC_ISSUER_URL || !env.OIDC_AUDIENCE) violations.push("thi\u1EBFu OIDC_ISSUER_URL/OIDC_AUDIENCE");
    if (!env.GOOGLE_OIDC_CLIENT_ID || !env.GOOGLE_OIDC_CLIENT_SECRET || !env.GOOGLE_OIDC_REDIRECT_URI || !env.GOOGLE_OIDC_STATE_SECRET) {
      violations.push("thi\u1EBFu c\u1EA5u h\xECnh Google OIDC");
    }
  } else if (!env.AUTHENTICATOR_ENCRYPTION_KEY) {
    violations.push("thi\u1EBFu AUTHENTICATOR_ENCRYPTION_KEY cho m\xE3 h\xF3a secret Authenticator");
  }
  if (env.DATA_STORE_MODE !== "postgres" || !env.DATABASE_URL) violations.push("DATA_STORE_MODE=postgres v\xE0 DATABASE_URL l\xE0 b\u1EAFt bu\u1ED9c");
  if (!env.CRON_SECRET) violations.push("thi\u1EBFu CRON_SECRET");
  if (env.EVIDENCE_STORAGE_MODE !== "google-drive") violations.push("EVIDENCE_STORAGE_MODE ph\u1EA3i l\xE0 google-drive");
  if (evidenceScannerConfigurationStatus(env) === "invalid") {
    violations.push("c\u1EA5u h\xECnh scanner minh ch\u1EE9ng ph\u1EA3i c\xF3 webhook/callback HTTPS kh\xF4ng k\xE8m credential ho\u1EB7c query v\xE0 hai token t\u1ED1i thi\u1EC3u 32 byte");
  }
  const oauthUserDrive = env.GOOGLE_DRIVE_AUTH_MODE === "oauth-user";
  const googleDriveConfigured = oauthUserDrive ? Boolean(env.GOOGLE_OAUTH_CLIENT_ID && env.GOOGLE_OAUTH_CLIENT_SECRET && env.GOOGLE_OAUTH_REDIRECT_URI && env.GOOGLE_OAUTH_STATE_SECRET && env.GOOGLE_OAUTH_TOKEN_ENCRYPTION_KEY) : Boolean(env.GOOGLE_SERVICE_ACCOUNT_JSON || env.GOOGLE_SERVICE_ACCOUNT_KEY);
  if (!googleDriveConfigured || !env.GOOGLE_DRIVE_ROOT_FOLDER_ID) violations.push("thi\u1EBFu c\u1EA5u h\xECnh Google Drive");
  if (violations.length > 0) {
    throw new Error(`UNSAFE_PRODUCTION_CONFIGURATION: ${violations.join("; ")}`);
  }
}
var REDACTED_DIAGNOSTIC;
var init_runtime_checks = __esm({
  "server/src/runtime/runtime-checks.ts"() {
    "use strict";
    REDACTED_DIAGNOSTIC = "Chi ti\u1EBFt l\u1ED7i ch\u1EC9 hi\u1EC3n th\u1ECB cho qu\u1EA3n tr\u1ECB vi\xEAn \u0111\xE3 \u0111\u0103ng nh\u1EADp.";
  }
});

// server/src/runtime/metrics.ts
function percentile(values, percentileValue) {
  if (!values.length) return 0;
  const ordered = [...values].sort((left, right) => left - right);
  return ordered[Math.min(ordered.length - 1, Math.ceil(ordered.length * percentileValue) - 1)];
}
var requestMeasurements;
var init_metrics = __esm({
  "server/src/runtime/metrics.ts"() {
    "use strict";
    requestMeasurements = [];
  }
});

// server/src/runtime/state.ts
function createHeadOfficeOrgUnit() {
  const now = (/* @__PURE__ */ new Date()).toISOString();
  return {
    id: "org-ho",
    code: "HO_AUDIT",
    name: "Ban Ki\u1EC3m To\xE1n N\u1ED9i B\u1ED9 & H\u1ED9i S\u1EDF",
    type: "HEAD_OFFICE",
    isActive: true,
    createdAt: now,
    updatedAt: now
  };
}
function createDefaultReportCatalogConfiguration() {
  return {
    version: 1,
    updatedAt: (/* @__PURE__ */ new Date()).toISOString(),
    fields: REPORT_FIELD_CATALOG.map((field, index) => ({
      ...field,
      isActive: true,
      filterable: DEFAULT_REPORT_FILTER_FIELDS.has(field.key),
      defaultExport: DEFAULT_REPORT_EXPORT_FIELDS.has(field.key),
      sortOrder: index,
      hiddenForRoles: []
    })),
    metrics: REPORT_METRIC_CATALOG.map((metric, index) => ({
      ...metric,
      isActive: DEFAULT_REPORT_METRICS.has(metric.key),
      sortOrder: index,
      hiddenForRoles: []
    }))
  };
}
function createDefaultSecuritySettings() {
  return { mfaPolicy: "DISABLED", updatedAt: (/* @__PURE__ */ new Date(0)).toISOString() };
}
var localCredentialDirectory, defaultSlaConfig, DEFAULT_REPORT_EXPORT_FIELDS, DEFAULT_REPORT_FILTER_FIELDS, DEFAULT_REPORT_METRICS, appState;
var init_state = __esm({
  "server/src/runtime/state.ts"() {
    "use strict";
    init_contracts();
    localCredentialDirectory = [
      { userId: "user-admin", username: "admin.hethong", passwordHash: "scrypt$Iz-9-bO6hiTIOLX98U_7eA$EVcAruaxiY8MajQHWtmaspzx4cYKGqHQZ0FRYT3t8w2mRXhmv89aFfhTA6Y0FXTllT_AEz-5jPN4JLhg1xfORw" },
      { userId: "user-internal-supervisor", username: "linhlbk", passwordHash: "scrypt$zAXoKo_uSEcAI8Dvpv8hRw$UJzSMH8-o7huRxrV6WFS_d_GMTCmGGbhk5HyIKGuMkZj7R5s__dIHpQyAGMyKWkbdTIwijGhdGYoUOTKzNc7QA" },
      { userId: "user-internal-officer", username: "bachtd", passwordHash: "scrypt$lVdTI3PuwA54RehGTQZBxQ$IGT21IRWsvZrqmdrQ-zUJXRkaDq0YXAWN13QHvp_EcYWMcS4z6DHoTDTmJT0xT54dBLUR6Fl4C5gWOSvwTBKcw" },
      { userId: "user-branch-635", username: "cbht635", passwordHash: "scrypt$UXll5zvffNMvKlxnna_zug$BtNbTsIRF1lwmfw_v6XMmUp6QlIUYNflrLcWv-za0kWtFhWN_U37jvUnqLWp_NY3jKC17qBD4Ww4cRlp5EhlrA" },
      { userId: "user-branch-controller-635", username: "lyltk1", passwordHash: "scrypt$nvyImPhtUF9nPkzkyy23Mg$420xPsZvvCZdtmQphbG8SyekPNOhR4rR_BOk-LX5eLydqrAj6HnagKgple4hUgZ6IFBPMamSKwqcJj6l3Xx9xw" }
    ];
    defaultSlaConfig = () => ({
      defaultDays: 15,
      highRiskDays: 7,
      mediumRiskDays: 15,
      lowRiskDays: 30,
      escalationAfterDaysOverdue: 1,
      reminderDaysBefore: [3, 1],
      businessDaysOnly: false,
      holidayDates: []
    });
    DEFAULT_REPORT_EXPORT_FIELDS = /* @__PURE__ */ new Set([
      "dimension.campaign",
      "dimension.campaign_decision",
      "dimension.cif",
      "dimension.customer",
      "dimension.cluster",
      "dimension.branch",
      "dimension.department",
      "dimension.officer",
      "dimension.error_code",
      "dimension.workflow_status",
      "measure.credit_balance",
      "measure.exposure",
      "date.deadline"
    ]);
    DEFAULT_REPORT_FILTER_FIELDS = new Set(REPORT_FIELD_CATALOG.map((field) => field.key));
    DEFAULT_REPORT_METRICS = new Set(REPORT_METRIC_CATALOG.map((metric) => metric.key));
    appState = {
      lastSuccessfulSlaRunAt: null,
      authSessionStore: void 0,
      sessionBackend: void 0,
      orgUnits: [
        createHeadOfficeOrgUnit(),
        { id: "org-team-credit-audit", code: "TEAM_CREDIT_AUDIT_01", name: "Nh\xF3m Ki\u1EC3m to\xE1n T\xEDn d\u1EE5ng 01", type: "INTERNAL_TEAM", parentId: "org-ho", leaderUserId: "user-internal-supervisor", leaderName: "Tr\u1EA7n L\xE3nh \u0110\u1EA1o (Gi\xE1m \u0110\u1ED1c Ban Ki\u1EC3m To\xE1n)", isActive: true, createdAt: (/* @__PURE__ */ new Date()).toISOString(), updatedAt: (/* @__PURE__ */ new Date()).toISOString() },
        { id: "org-team-compliance", code: "TEAM_COMPLIANCE_01", name: "Nh\xF3m Gi\xE1m s\xE1t Tu\xE2n th\u1EE7 01", type: "INTERNAL_TEAM", parentId: "org-ho", isActive: true, createdAt: (/* @__PURE__ */ new Date()).toISOString(), updatedAt: (/* @__PURE__ */ new Date()).toISOString() },
        { id: "org-cluster-tn", code: "CUM_TAY_NGUYEN", name: "C\u1EE5m T\xE2y Nguy\xEAn", type: "CLUSTER", parentId: "org-ho", isActive: true, createdAt: (/* @__PURE__ */ new Date()).toISOString(), updatedAt: (/* @__PURE__ */ new Date()).toISOString() },
        { id: "org-cluster-hcm", code: "CUM_TPHCM", name: "C\u1EE5m TP. H\u1ED3 Ch\xED Minh", type: "CLUSTER", parentId: "org-ho", isActive: true, createdAt: (/* @__PURE__ */ new Date()).toISOString(), updatedAt: (/* @__PURE__ */ new Date()).toISOString() },
        { id: "org-cluster-mb", code: "CUM_MIEN_BAC", name: "C\u1EE5m Mi\u1EC1n B\u1EAFc", type: "CLUSTER", parentId: "org-ho", isActive: true, createdAt: (/* @__PURE__ */ new Date()).toISOString(), updatedAt: (/* @__PURE__ */ new Date()).toISOString() },
        { id: "org-br-635", code: "635", name: "Chi nh\xE1nh Nam Bu\xF4n H\u1ED3", type: "BRANCH", parentId: "org-cluster-tn", isActive: true, createdAt: (/* @__PURE__ */ new Date()).toISOString(), updatedAt: (/* @__PURE__ */ new Date()).toISOString() },
        { id: "org-br-428", code: "428", name: "Chi nh\xE1nh B\xECnh T\xE2y S\xE0i G\xF2n", type: "BRANCH", parentId: "org-cluster-hcm", isActive: true, createdAt: (/* @__PURE__ */ new Date()).toISOString(), updatedAt: (/* @__PURE__ */ new Date()).toISOString() },
        { id: "org-br-102", code: "102", name: "Chi nh\xE1nh H\xE0 N\u1ED9i", type: "BRANCH", parentId: "org-cluster-mb", isActive: true, createdAt: (/* @__PURE__ */ new Date()).toISOString(), updatedAt: (/* @__PURE__ */ new Date()).toISOString() },
        { id: "org-dept-635-qlkh1", code: "635-QLKH1", name: "Ph\xF2ng QLKH 1", type: "DEPARTMENT", parentId: "org-br-635", isActive: true, createdAt: (/* @__PURE__ */ new Date()).toISOString(), updatedAt: (/* @__PURE__ */ new Date()).toISOString() },
        { id: "org-dept-635-pgd1", code: "635-PGD-NBH1", name: "PGD Nam Bu\xF4n H\u1ED3 1", type: "DEPARTMENT", parentId: "org-br-635", isActive: true, createdAt: (/* @__PURE__ */ new Date()).toISOString(), updatedAt: (/* @__PURE__ */ new Date()).toISOString() },
        { id: "org-dept-635-control", code: "635-KSCN", name: "Ph\xF2ng Ki\u1EC3m so\xE1t chi nh\xE1nh", type: "DEPARTMENT", parentId: "org-br-635", isActive: true, createdAt: (/* @__PURE__ */ new Date()).toISOString(), updatedAt: (/* @__PURE__ */ new Date()).toISOString() },
        { id: "org-dept-428-control", code: "428-KSCN", name: "Ph\xF2ng Ki\u1EC3m so\xE1t chi nh\xE1nh", type: "DEPARTMENT", parentId: "org-br-428", isActive: true, createdAt: (/* @__PURE__ */ new Date()).toISOString(), updatedAt: (/* @__PURE__ */ new Date()).toISOString() },
        // Demo hồ sơ find-002 / find-003 name these phòng; without the org units they describe a
        // department that does not exist, which department-level scoping cannot resolve.
        { id: "org-dept-428-qlkh2", code: "428-QLKH2", name: "Ph\xF2ng QLKH 2", type: "DEPARTMENT", parentId: "org-br-428", isActive: true, createdAt: (/* @__PURE__ */ new Date()).toISOString(), updatedAt: (/* @__PURE__ */ new Date()).toISOString() },
        { id: "org-dept-102-control", code: "102-KSCN", name: "Ph\xF2ng Ki\u1EC3m so\xE1t chi nh\xE1nh", type: "DEPARTMENT", parentId: "org-br-102", isActive: true, createdAt: (/* @__PURE__ */ new Date()).toISOString(), updatedAt: (/* @__PURE__ */ new Date()).toISOString() },
        { id: "org-dept-102-qlkh1", code: "102-QLKH1", name: "Ph\xF2ng QLKH 1", type: "DEPARTMENT", parentId: "org-br-102", isActive: true, createdAt: (/* @__PURE__ */ new Date()).toISOString(), updatedAt: (/* @__PURE__ */ new Date()).toISOString() }
      ],
      appUsers: [
        {
          id: "user-admin",
          username: "admin.hethong",
          email: "admin.hethong@bidv.com.vn",
          googleWorkspaceEmail: "admin.hethong@bidv.com.vn",
          fullName: "Qu\u1EA3n tr\u1ECB h\u1EC7 th\u1ED1ng",
          portal: "INTERNAL",
          roles: ["ADMIN"],
          primaryRole: "ADMIN",
          coplusRole: "ADMIN_HT",
          isActive: true,
          scopes: [{ scopeType: "ALL" }]
        },
        {
          id: "user-internal-supervisor",
          username: "linhlbk",
          email: "linhlbk@bidv.com.vn",
          googleWorkspaceEmail: "linhlbk@bidv.com.vn",
          fullName: "L\xEA B\xE1 Kh\xE1nh Linh",
          portal: "INTERNAL",
          roles: ["SUPERVISOR", "INTERNAL_APPROVER"],
          primaryRole: "SUPERVISOR",
          coplusRole: "GD_KTGSTT",
          orgUnitId: "org-team-credit-audit",
          internalTeamId: "org-team-credit-audit",
          internalTeamName: "Nh\xF3m Ki\u1EC3m to\xE1n T\xEDn d\u1EE5ng 01",
          teamRole: "LEAD",
          isActive: true,
          scopes: [{ scopeType: "ALL" }]
        },
        {
          id: "user-internal-officer",
          username: "bachtd",
          email: "bachtd@bidv.com.vn",
          googleWorkspaceEmail: "bachtd@bidv.com.vn",
          fullName: "Tr\u1EA7n \u0110\u1EE9c B\xE1ch",
          portal: "INTERNAL",
          roles: ["INTERNAL_OFFICER"],
          primaryRole: "INTERNAL_OFFICER",
          coplusRole: "CB1_KTGSTT",
          orgUnitId: "org-team-credit-audit",
          internalTeamId: "org-team-credit-audit",
          internalTeamName: "Nh\xF3m Ki\u1EC3m to\xE1n T\xEDn d\u1EE5ng 01",
          teamRole: "MEMBER",
          isActive: true,
          scopes: [{ scopeType: "ALL" }]
        },
        {
          id: "user-branch-controller-635",
          username: "lyltk1",
          email: "lyltk1@bidv.com.vn",
          googleWorkspaceEmail: "lyltk1@bidv.com.vn",
          fullName: "L\xEA Tr\u1EA7n Kh\xE1nh Ly",
          portal: "BRANCH",
          roles: ["BRANCH_CONTROLLER"],
          primaryRole: "BRANCH_CONTROLLER",
          coplusRole: "CB_GSKT_TH",
          clusterName: "C\u1EE5m T\xE2y Nguy\xEAn",
          branchCode: "635",
          branchName: "Chi nh\xE1nh Nam Bu\xF4n H\u1ED3",
          department: "Ph\xF2ng Ki\u1EC3m so\xE1t chi nh\xE1nh",
          orgUnitId: "org-dept-635-control",
          isActive: true,
          scopes: [{ scopeType: "BRANCH", orgUnitCode: "635", branchName: "Chi nh\xE1nh Nam Bu\xF4n H\u1ED3", departmentName: "Ph\xF2ng Ki\u1EC3m so\xE1t chi nh\xE1nh" }]
        },
        {
          id: "user-branch-635",
          username: "cbht635",
          email: "cbht635@bidv.com.vn",
          googleWorkspaceEmail: "cbht635@bidv.com.vn",
          fullName: "C\xE1n b\u1ED9 h\u1ED7 tr\u1EE3 Chi nh\xE1nh 635",
          portal: "BRANCH",
          roles: ["BRANCH_INPUT"],
          primaryRole: "BRANCH_INPUT",
          coplusRole: "CBHT_CN",
          clusterName: "C\u1EE5m T\xE2y Nguy\xEAn",
          branchCode: "635",
          branchName: "Chi nh\xE1nh Nam Bu\xF4n H\u1ED3",
          department: "Ph\xF2ng QLKH 1",
          orgUnitId: "org-dept-635-qlkh1",
          isActive: true,
          scopes: [{ scopeType: "BRANCH", orgUnitCode: "635", branchName: "Chi nh\xE1nh Nam Bu\xF4n H\u1ED3", departmentName: "Ph\xF2ng QLKH 1" }]
        }
      ],
      auditCampaigns: [{
        id: "campaign-regular-2026",
        code: "TX-2026",
        name: "Ki\u1EC3m tra th\u01B0\u1EDDng xuy\xEAn 2026",
        decisionNo: "Q\u0110-KTNB-2026",
        startDate: "2026-01-01",
        endDate: "2026-12-31",
        status: "ACTIVE",
        leadUserId: "user-internal-supervisor",
        members: [
          { userId: "user-internal-supervisor", memberRole: "LEAD", assignedBranchCodes: ["635", "428", "102"] },
          { userId: "user-internal-officer", memberRole: "MEMBER", assignedBranchCodes: ["635", "428", "102"] }
        ],
        branchCodes: ["635", "428", "102"],
        reportChannelIds: ["chan-audit-bgs"],
        driveProvisionStatus: "NOT_CONFIGURED",
        version: 1,
        createdByUserId: "user-admin",
        createdAt: (/* @__PURE__ */ new Date()).toISOString(),
        updatedAt: (/* @__PURE__ */ new Date()).toISOString()
      }],
      reportChannels: [
        {
          id: "chan-audit-bgs",
          code: "AUDIT_BGS",
          name: "Ki\u1EC3m to\xE1n T\xEDn d\u1EE5ng & Sai s\xF3t BGS Th\u01B0\u1EDDng xuy\xEAn",
          description: "K\xEAnh b\xE1o c\xE1o ki\u1EC3m to\xE1n th\u01B0\u1EDDng xuy\xEAn theo Quy\u1EBFt \u0111\u1ECBnh \u0111\u1ECBnh k\u1EF3 to\xE0n qu\u1ED1c.",
          category: "REGULAR_AUDIT",
          icon: "ShieldAlert",
          badgeColor: "blue",
          inputMethods: ["EXCEL_IMPORT", "WEB_FORM"],
          issuingDepartment: "Ban Ki\u1EC3m to\xE1n N\u1ED9i b\u1ED9",
          slaConfig: defaultSlaConfig(),
          isActive: true,
          configVersion: 1,
          currentVersionId: "chan-audit-bgs-v1",
          createdAt: (/* @__PURE__ */ new Date()).toISOString(),
          updatedAt: (/* @__PURE__ */ new Date()).toISOString()
        },
        {
          id: "chan-aml",
          code: "COMPLIANCE_AML",
          name: "Gi\xE1m s\xE1t Tu\xE2n th\u1EE7 & Ph\xF2ng ch\u1ED1ng R\u1EEDa ti\u1EC1n (AML)",
          description: "Theo d\xF5i c\xE1c s\u1EF1 v\u1EE5 ph\xE1t sinh t\u1EEB h\u1EC7 th\u1ED1ng l\u1ECDc giao d\u1ECBch \u0111\xE1ng ng\u1EDD.",
          category: "COMPLIANCE_AML",
          icon: "FileSpreadsheet",
          badgeColor: "emerald",
          inputMethods: ["EXCEL_IMPORT", "WEB_FORM"],
          issuingDepartment: "Kh\u1ED1i Gi\xE1m s\xE1t & Tu\xE2n th\u1EE7",
          slaConfig: defaultSlaConfig(),
          isActive: true,
          configVersion: 1,
          currentVersionId: "chan-aml-v1",
          createdAt: (/* @__PURE__ */ new Date()).toISOString(),
          updatedAt: (/* @__PURE__ */ new Date()).toISOString()
        },
        {
          id: "chan-op-risk",
          code: "OPERATIONAL_RISK",
          name: "B\xE1o c\xE1o R\u1EE7i ro V\u1EADn h\xE0nh & S\u1EF1 v\u1EE5 Chi nh\xE1nh",
          description: "K\xEAnh ti\u1EBFp nh\u1EADn c\xE1c s\u1EF1 c\u1ED1 v\u1EADn h\xE0nh ph\xE1t sinh \u0111\u1ED9t xu\u1EA5t.",
          category: "OPERATIONAL_RISK",
          icon: "Flame",
          badgeColor: "purple",
          inputMethods: ["WEB_FORM"],
          issuingDepartment: "Kh\u1ED1i Qu\u1EA3n tr\u1ECB R\u1EE7i ro",
          slaConfig: defaultSlaConfig(),
          isActive: true,
          configVersion: 1,
          currentVersionId: "chan-oprisk-v1",
          createdAt: (/* @__PURE__ */ new Date()).toISOString(),
          updatedAt: (/* @__PURE__ */ new Date()).toISOString()
        }
      ],
      findings: [
        {
          id: "find-001",
          channelId: "chan-audit-bgs",
          channelCode: "AUDIT_BGS",
          channelName: "Ki\u1EC3m to\xE1n T\xEDn d\u1EE5ng & Sai s\xF3t BGS Th\u01B0\u1EDDng xuy\xEAn",
          channelVersionId: "v1",
          workflowVersionId: "wf-v1",
          slaPolicyVersionId: "sla-v1",
          cif: "10482910",
          customerName: "C\xF4ng ty TNHH C\xE0 Ph\xEA T\xE2y Nguy\xEAn Xanh",
          clusterName: "C\u1EE5m T\xE2y Nguy\xEAn",
          branchCode: "635",
          branchName: "Chi nh\xE1nh Nam Bu\xF4n H\u1ED3",
          department: "Ph\xF2ng QLKH 1",
          decisionNo: "Q\u0110-KTNB-2026/08",
          auditDate: "2026-08-15",
          inspectorName: "L\xEA C\xE1n B\u1ED9 Ki\u1EC3m Tra",
          creditBalance: 14500,
          loanGroup: "Nh\xF3m 1",
          collateralValue: 22e3,
          loanPurpose: "B\u1ED5 sung v\u1ED1n l\u01B0u \u0111\u1ED9ng thu mua c\xE0 ph\xEA v\u1EE5 m\xF9a 2026",
          officerName: "Ph\u1EA1m C\xE1n B\u1ED9 QLKH",
          deptHeadName: "Tr\u1EA7n Tr\u01B0\u1EDFng Ph\xF2ng",
          errorCode: "TD01.01",
          inspectionTeamCode: "635.2026.1",
          sourceRecordCode: "635.TBBTD.2026.1",
          businessLine: "TIN_DUNG",
          riskLevel: "CAO",
          penaltyProposalCode: "1.1.2",
          referenceDocument: "Q\u0110 1234/Q\u0110-BIDV v\u1EC1 c\u1EA5p t\xEDn d\u1EE5ng",
          errorGroup: "TD01",
          errorTitle: "Ch\u01B0a thu th\u1EADp \u0111\u1EA7y \u0111\u1EE7 ch\u1EE9ng t\u1EEB gi\u1EA3i ng\xE2n m\u1EE5c \u0111\xEDch s\u1EED d\u1EE5ng v\u1ED1n",
          description: "Kh\xE1ch h\xE0ng ch\u01B0a cung c\u1EA5p h\xF3a \u0111\u01A1n GTGT \u0111i\u1EC7n t\u1EED \u0111\u1EE3t gi\u1EA3i ng\xE2n ng\xE0y 10/05/2026 tr\u1ECB gi\xE1 3.5 t\u1EF7 VN\u0110 theo cam k\u1EBFt h\u1EE3p \u0111\u1ED3ng t\xEDn d\u1EE5ng.",
          quantity: 1,
          exposureAmount: 3500,
          workflowStatus: "PENDING",
          slaStatus: "DUE_SOON",
          version: 1,
          deadlineDate: "2026-08-30",
          isOverdue: false,
          evidenceCount: 0,
          createdAt: "2026-08-15T08:00:00.000Z",
          updatedAt: "2026-08-15T08:00:00.000Z"
        },
        {
          id: "find-002",
          channelId: "chan-audit-bgs",
          channelCode: "AUDIT_BGS",
          channelName: "Ki\u1EC3m to\xE1n T\xEDn d\u1EE5ng & Sai s\xF3t BGS Th\u01B0\u1EDDng xuy\xEAn",
          channelVersionId: "v1",
          workflowVersionId: "wf-v1",
          slaPolicyVersionId: "sla-v1",
          cif: "10849201",
          customerName: "Doanh nghi\u1EC7p T\u01B0 nh\xE2n V\u1EADn t\u1EA3i Ho\xE0ng Long",
          clusterName: "C\u1EE5m TP. H\u1ED3 Ch\xED Minh",
          branchCode: "428",
          branchName: "Chi nh\xE1nh B\xECnh T\xE2y S\xE0i G\xF2n",
          department: "Ph\xF2ng QLKH 2",
          decisionNo: "Q\u0110-KTNB-2026/08",
          auditDate: "2026-08-15",
          inspectorName: "L\xEA C\xE1n B\u1ED9 Ki\u1EC3m Tra",
          creditBalance: 8200,
          loanGroup: "Nh\xF3m 1",
          collateralValue: 15e3,
          loanPurpose: "Mua xe \u0111\u1EA7u k\xE9o v\u1EADn t\u1EA3i container",
          officerName: "Nguy\u1EC5n V\u0103n Minh",
          deptHeadName: "L\xEA Qu\u1ED1c B\u1EA3o",
          errorCode: "TD02.05",
          inspectionTeamCode: "428.2026.1",
          sourceRecordCode: "428.TBBTD.2026.1",
          businessLine: "TIN_DUNG",
          riskLevel: "TRUNG_BINH",
          penaltyProposalCode: "5.3.2",
          referenceDocument: "Q\u0110 1234/Q\u0110-BIDV v\u1EC1 h\u1ED3 s\u01A1 ph\xE1p l\xFD",
          errorGroup: "TD02",
          errorTitle: "Ch\u01B0a ho\xE0n t\u1EA5t \u0111\u0103ng k\xFD bi\u1EBFn \u0111\u1ED9ng giao d\u1ECBch b\u1EA3o \u0111\u1EA3m t\xE0i s\u1EA3n",
          description: "H\u1ED3 s\u01A1 th\u1EBF ch\u1EA5p quy\u1EC1n s\u1EED d\u1EE5ng \u0111\u1EA5t s\u1ED1 AB123456 ch\u01B0a c\xF3 d\u1EA5u x\xE1c nh\u1EADn c\u1EE7a V\u0103n ph\xF2ng \u0110\u0103ng k\xFD \u0111\u1EA5t \u0111ai chi nh\xE1nh Qu\u1EADn 6.",
          quantity: 1,
          exposureAmount: 4200,
          workflowStatus: "SUBMITTED_BRANCH",
          slaStatus: "ON_TRACK",
          version: 2,
          deadlineDate: "2026-09-10",
          isOverdue: false,
          resolutionNotes: "Chi nh\xE1nh \u0111\xE3 n\u1ED9p h\u1ED3 s\u01A1 xin c\u1EA5p s\u1ED5 v\xE0 b\u1ED5 sung phi\u1EBFu h\u1EB9n c\u1EE7a VP \u0110\u0103ng k\xFD \u0111\u1EA5t \u0111ai.",
          evidenceCount: 1,
          createdAt: "2026-08-15T08:00:00.000Z",
          updatedAt: "2026-08-20T10:30:00.000Z"
        },
        {
          id: "find-003",
          channelId: "chan-audit-bgs",
          channelCode: "AUDIT_BGS",
          channelName: "Ki\u1EC3m to\xE1n T\xEDn d\u1EE5ng & Sai s\xF3t BGS Th\u01B0\u1EDDng xuy\xEAn",
          channelVersionId: "v1",
          workflowVersionId: "wf-v1",
          slaPolicyVersionId: "sla-v1",
          cif: "10993821",
          customerName: "C\xF4ng ty CP May Xu\u1EA5t Kh\u1EA9u H\xE0 N\u1ED9i",
          clusterName: "C\u1EE5m Mi\u1EC1n B\u1EAFc",
          branchCode: "102",
          branchName: "Chi nh\xE1nh H\xE0 N\u1ED9i",
          department: "Ph\xF2ng QLKH 1",
          decisionNo: "Q\u0110-KTNB-2026/07",
          auditDate: "2026-07-20",
          inspectorName: "V\u0169 Ki\u1EC3m To\xE1n Vi\xEAn",
          creditBalance: 25e3,
          loanGroup: "Nh\xF3m 1",
          collateralValue: 4e4,
          errorCode: "TD03.02",
          inspectionTeamCode: "102.2026.1",
          sourceRecordCode: "102.TBBTD.2026.1",
          businessLine: "TIN_DUNG",
          riskLevel: "CAO",
          penaltyProposalCode: "7.4",
          referenceDocument: "Q\u0110 5678/Q\u0110-BIDV v\u1EC1 m\u1EE5c \u0111\xEDch vay v\u1ED1n",
          errorGroup: "TD03",
          errorTitle: "Bi\xEAn b\u1EA3n ki\u1EC3m tra th\u1EF1c \u0111\u1ECBa sau vay v\u01B0\u1EE3t qu\xE1 90 ng\xE0y",
          description: "Ch\u01B0a th\u1EF1c hi\u1EC7n ki\u1EC3m tra t\xECnh h\xECnh ho\u1EA1t \u0111\u1ED9ng kho x\u01B0\u1EDFng \u0111\u1ECBnh k\u1EF3 Qu\xFD 2/2026.",
          quantity: 1,
          exposureAmount: 6e3,
          workflowStatus: "SUBMITTED_INTERNAL",
          slaStatus: "ON_TRACK",
          version: 3,
          deadlineDate: "2026-08-28",
          isOverdue: false,
          resolutionNotes: "C\xE1n b\u1ED9 \u0111\xE3 l\u1EADp bi\xEAn b\u1EA3n ki\u1EC3m tra th\u1EF1c t\u1EBF kho x\u01B0\u1EDFng ng\xE0y 18/08/2026, \u0111\xEDnh k\xE8m \u0111\u1EA7y \u0111\u1EE7 \u1EA3nh ch\u1EE5p v\xE0 h\xF3a \u0111\u01A1n xu\u1EA5t nh\u1EADp kho.",
          evidenceCount: 2,
          createdAt: "2026-07-20T08:00:00.000Z",
          updatedAt: "2026-08-22T14:15:00.000Z"
        },
        {
          id: "find-004",
          channelId: "chan-audit-bgs",
          channelCode: "AUDIT_BGS",
          channelName: "Ki\u1EC3m to\xE1n T\xEDn d\u1EE5ng & Sai s\xF3t BGS Th\u01B0\u1EDDng xuy\xEAn",
          channelVersionId: "v1",
          workflowVersionId: "wf-v1",
          slaPolicyVersionId: "sla-v1",
          cif: "10482910",
          customerName: "C\xF4ng ty TNHH C\xE0 Ph\xEA T\xE2y Nguy\xEAn Xanh",
          clusterName: "C\u1EE5m T\xE2y Nguy\xEAn",
          branchCode: "635",
          branchName: "Chi nh\xE1nh Nam Bu\xF4n H\u1ED3",
          department: "Ph\xF2ng QLKH 1",
          decisionNo: "Q\u0110-KTNB-2026/08",
          auditDate: "2026-08-15",
          inspectorName: "L\xEA C\xE1n B\u1ED9 Ki\u1EC3m Tra",
          creditBalance: 14500,
          loanGroup: "Nh\xF3m 1",
          collateralValue: 22e3,
          loanPurpose: "B\u1ED5 sung v\u1ED1n l\u01B0u \u0111\u1ED9ng thu mua c\xE0 ph\xEA v\u1EE5 m\xF9a 2026",
          officerName: "Ph\u1EA1m C\xE1n B\u1ED9 QLKH",
          deptHeadName: "Tr\u1EA7n Tr\u01B0\u1EDFng Ph\xF2ng",
          errorCode: "TD05.05",
          inspectionTeamCode: "635.2026.1",
          sourceRecordCode: "635.TBBTD.2026.2",
          businessLine: "PHI_TIN_DUNG",
          riskLevel: "THAP",
          penaltyProposalCode: "9.1.4",
          referenceDocument: "Q\u0110 5678/Q\u0110-BIDV v\u1EC1 ki\u1EC3m tra sau vay",
          errorGroup: "TD05",
          errorTitle: "Ch\u01B0a r\xE0 so\xE1t \u0111\u1EA7y \u0111\u1EE7 \u0111i\u1EC1u ki\u1EC7n gi\u1EA3i ng\xE2n",
          description: "H\u1ED3 s\u01A1 gi\u1EA3i ng\xE2n ch\u01B0a c\xF3 bi\xEAn b\u1EA3n \u0111\u1ED1i chi\u1EBFu \u0111i\u1EC1u ki\u1EC7n c\u1EA5p t\xEDn d\u1EE5ng theo danh m\u1EE5c ki\u1EC3m tra b\u1EAFt bu\u1ED9c.",
          quantity: 1,
          exposureAmount: 2100,
          workflowStatus: "SUBMITTED_BRANCH",
          slaStatus: "ON_TRACK",
          version: 2,
          deadlineDate: "2026-09-05",
          isOverdue: false,
          resolutionNotes: "Chi nh\xE1nh \u0111\xE3 b\u1ED5 sung bi\xEAn b\u1EA3n \u0111\u1ED1i chi\u1EBFu v\xE0 g\u1EEDi Ki\u1EC3m so\xE1t chi nh\xE1nh xem x\xE9t.",
          evidenceCount: 0,
          createdAt: "2026-08-15T08:05:00.000Z",
          updatedAt: "2026-08-23T09:10:00.000Z"
        }
      ],
      workflowEvents: [
        {
          id: "evt-001",
          findingId: "find-002",
          command: "SUBMIT_BRANCH",
          fromStatus: "PENDING",
          toStatus: "SUBMITTED_BRANCH",
          actorUserId: "user-branch-428",
          actorName: "Nguy\u1EC5n V\u0103n Minh",
          actorRole: "BRANCH_INPUT",
          notes: "Chi nh\xE1nh \u0111\xE3 n\u1ED9p h\u1ED3 s\u01A1 xin c\u1EA5p s\u1ED5 v\xE0 b\u1ED5 sung phi\u1EBFu h\u1EB9n c\u1EE7a VP \u0110\u0103ng k\xFD \u0111\u1EA5t \u0111ai.",
          createdAt: "2026-08-20T10:30:00.000Z"
        },
        {
          id: "evt-002",
          findingId: "find-003",
          command: "SUBMIT_BRANCH",
          fromStatus: "PENDING",
          toStatus: "SUBMITTED_BRANCH",
          actorUserId: "user-branch-102",
          actorName: "Tr\u1EA7n V\u0103n C\xE1n B\u1ED9",
          actorRole: "BRANCH_INPUT",
          notes: "\u0110\xE3 ho\xE0n th\xE0nh ki\u1EC3m tra kho x\u01B0\u1EDFng th\u1EF1c t\u1EBF.",
          createdAt: "2026-08-21T09:00:00.000Z"
        },
        {
          id: "evt-003",
          findingId: "find-003",
          command: "BRANCH_CONTROL_APPROVE",
          fromStatus: "SUBMITTED_BRANCH",
          toStatus: "SUBMITTED_INTERNAL",
          actorUserId: "user-branch-controller-102",
          actorName: "Ki\u1EC3m so\xE1t Chi nh\xE1nh H\xE0 N\u1ED9i",
          actorRole: "BRANCH_CONTROLLER",
          notes: "Ki\u1EC3m so\xE1t chi nh\xE1nh \u0111\xE3 th\u1EA9m tra h\u1ED3 s\u01A1 \u0111\u1EA7y \u0111\u1EE7, chuy\u1EC3n Kh\u1ED1i N\u1ED9i B\u1ED9 ph\xEA duy\u1EC7t b\u1ECF l\u1ED7i.",
          createdAt: "2026-08-22T14:15:00.000Z"
        }
      ],
      pendingWorkflowEvents: [],
      evidences: [
        {
          id: "evi-001",
          findingId: "find-002",
          fileName: "Phieu_hen_dang_ky_bien_dong_dat_dai.pdf",
          fileSize: 1048576,
          mimeType: "application/pdf",
          driveFileId: "drive_mock_001",
          driveUrl: "/api/v1/evidence/drive_mock_001/content",
          sha256Checksum: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
          status: "AVAILABLE",
          uploadedByUserId: "user-branch-428",
          uploadedByName: "Nguy\u1EC5n V\u0103n Minh",
          uploadedByRole: "BRANCH_INPUT",
          versionNumber: 1,
          notes: "B\u1EA3n scan phi\u1EBFu h\u1EB9n c\xF3 d\u1EA5u \u0111\u1ECF c\u1EE7a c\u01A1 quan nh\xE0 n\u01B0\u1EDBc.",
          createdAt: "2026-08-20T10:28:00.000Z",
          updatedAt: "2026-08-20T10:28:00.000Z"
        },
        {
          id: "evi-002",
          findingId: "find-003",
          fileName: "Bien_ban_kiem_tra_kho_xuong_thuc_dia.pdf",
          fileSize: 2097152,
          mimeType: "application/pdf",
          driveFileId: "drive_mock_002",
          driveUrl: "/api/v1/evidence/drive_mock_002/content",
          sha256Checksum: "a591a6d40bf420404a011733cfb7b190d62c65bf0bcda32b57b277d9ad9f146e",
          status: "AVAILABLE",
          uploadedByUserId: "user-branch-102",
          uploadedByName: "Tr\u1EA7n V\u0103n C\xE1n B\u1ED9",
          uploadedByRole: "BRANCH_INPUT",
          versionNumber: 1,
          notes: "Bi\xEAn b\u1EA3n ki\u1EC3m tra c\xF3 ch\u1EEF k\xFD \u0111\u1EA1i di\u1EC7n doanh nghi\u1EC7p v\xE0 \u1EA3nh ch\u1EE5p t\xE0i s\u1EA3n.",
          createdAt: "2026-08-21T08:50:00.000Z",
          updatedAt: "2026-08-21T08:50:00.000Z"
        }
      ],
      importBatches: [],
      stagingRows: [],
      pendingEvidenceUploads: [],
      slaExtensions: [],
      reportDefinitions: [],
      dashboardDefinitions: [],
      reportCatalogConfiguration: createDefaultReportCatalogConfiguration(),
      securitySettings: createDefaultSecuritySettings(),
      idempotencyRecords: {},
      findingFollows: [],
      workspaceAccepted: [],
      workspaceWatchTargets: [],
      reportChannelVersions: [],
      authSessions: [],
      authenticatorCredentials: [],
      googleDriveOAuthCredential: void 0,
      securityEvents: [],
      pendingSecurityEvents: [],
      loginAttempts: [],
      usedTotpCounters: [],
      recoveryCodeSets: [],
      credentialDirectory: [...localCredentialDirectory],
      repositoryHydrationBaseline: void 0,
      loginBurstWindowStartedAt: 0,
      loginBurstCount: 0
    };
  }
});

// server/src/auth/supabase-auth.ts
function parseError(status, body) {
  let message = body || `Supabase Auth request failed (${status})`;
  try {
    const parsed = JSON.parse(body);
    message = parsed.msg || parsed.message || parsed.error_description || message;
  } catch {
  }
  return new Error(`Supabase Auth ${status}: ${message}`);
}
function createSupabaseAuthAdapter(options) {
  const url = options.url.trim().replace(/\/$/, "");
  const publishableKey = options.publishableKey.trim();
  const secretKey = options.secretKey?.trim();
  const fetchImpl = options.fetchImpl ?? fetch;
  if (!url || !publishableKey) {
    throw new SupabaseAuthConfigurationError("Thi\u1EBFu SUPABASE_URL ho\u1EB7c SUPABASE_PUBLISHABLE_KEY.");
  }
  async function request(path7, init, key, bearer) {
    const response = await fetchImpl(`${url}${path7}`, {
      ...init,
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        apikey: key,
        ...bearer ? { Authorization: `Bearer ${bearer}` } : {},
        ...init.headers ?? {}
      }
    });
    const body = await response.text();
    if (!response.ok) throw parseError(response.status, body);
    if (!body) return void 0;
    return JSON.parse(body);
  }
  function adminKey() {
    if (!secretKey) throw new SupabaseAuthConfigurationError("Thi\u1EBFu SUPABASE_SECRET_KEY cho t\xE1c v\u1EE5 qu\u1EA3n tr\u1ECB Auth.");
    return secretKey;
  }
  return {
    async verifyAccessToken(accessToken) {
      if (!accessToken.trim()) return null;
      try {
        return await request("/auth/v1/user", { method: "GET" }, publishableKey, accessToken);
      } catch (error) {
        if (error instanceof Error && error.message.startsWith("Supabase Auth 401:")) return null;
        throw error;
      }
    },
    async signInWithPassword(email, password) {
      const response = await request("/auth/v1/token?grant_type=password", {
        method: "POST",
        body: JSON.stringify({ email, password })
      }, publishableKey);
      return {
        accessToken: response.access_token,
        refreshToken: response.refresh_token,
        expiresIn: response.expires_in,
        user: response.user
      };
    },
    async refreshSession(refreshToken) {
      const response = await request("/auth/v1/token?grant_type=refresh_token", {
        method: "POST",
        body: JSON.stringify({ refresh_token: refreshToken })
      }, publishableKey);
      return {
        accessToken: response.access_token,
        refreshToken: response.refresh_token,
        expiresIn: response.expires_in,
        user: response.user
      };
    },
    async signOut(accessToken) {
      await request("/auth/v1/logout", { method: "POST" }, publishableKey, accessToken);
    },
    async changePassword(accessToken, password) {
      await request("/auth/v1/user", {
        method: "PUT",
        body: JSON.stringify({ password })
      }, publishableKey, accessToken);
    },
    createUser(attributes) {
      return request("/auth/v1/admin/users", { method: "POST", body: JSON.stringify(attributes) }, adminKey(), adminKey());
    },
    inviteUser(email, options2 = {}) {
      return request("/auth/v1/invite", {
        method: "POST",
        body: JSON.stringify({
          email,
          ...options2.userMetadata ? { data: options2.userMetadata } : {},
          ...options2.redirectTo ? { redirect_to: options2.redirectTo } : {}
        })
      }, adminKey(), adminKey());
    },
    updateUser(id, attributes) {
      return request(`/auth/v1/admin/users/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(attributes) }, adminKey(), adminKey());
    },
    async deleteUser(id, options2 = {}) {
      const query = options2.shouldSoftDelete ? "?should_soft_delete=true" : "";
      await request(`/auth/v1/admin/users/${encodeURIComponent(id)}${query}`, { method: "DELETE" }, adminKey(), adminKey());
    },
    async sendPasswordReset(email, redirectTo) {
      await request("/auth/v1/recover", { method: "POST", body: JSON.stringify({ email, redirect_to: redirectTo }) }, publishableKey);
    }
  };
}
var SupabaseAuthConfigurationError;
var init_supabase_auth = __esm({
  "server/src/auth/supabase-auth.ts"() {
    "use strict";
    SupabaseAuthConfigurationError = class extends Error {
      constructor(message) {
        super(message);
        this.name = "SupabaseAuthConfigurationError";
      }
    };
  }
});

// server/src/runtime/auth-session.ts
function resolveRequestSession(request) {
  let pending = requestSessions.get(request);
  if (!pending) {
    pending = appState.sessionBackend.resolve(cookieValue(request, "audit_bgs_session") ?? "");
    requestSessions.set(request, pending);
  }
  return pending;
}
function cookieValue(request, name) {
  const cookieHeader = request.headers.cookie;
  if (!cookieHeader) return void 0;
  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() === name) {
      try {
        return decodeURIComponent(part.slice(separator + 1).trim());
      } catch {
        return void 0;
      }
    }
  }
  return void 0;
}
async function requireRecentStepUp(req) {
  if (process.env.NODE_ENV === "test" && process.env.ALLOW_TEST_USER_HEADER !== "false" && typeof req.headers["x-user-id"] === "string") return;
  const session = await resolveRequestSession(req);
  const steppedUpAt = session?.stepUpAt ? Date.parse(session.stepUpAt) : Number.NaN;
  if (!session || !Number.isFinite(steppedUpAt) || Date.now() - steppedUpAt > STEP_UP_TTL_MS) {
    throw new HttpProblem(403, "STEP_UP_REQUIRED", "C\u1EA7n x\xE1c th\u1EF1c l\u1EA1i", "Nh\u1EADp l\u1EA1i m\u1EADt kh\u1EA9u hi\u1EC7n t\u1EA1i tr\u01B0\u1EDBc khi thay \u0111\u1ED5i c\u1EA5u h\xECnh b\u1EA3o m\u1EADt.");
  }
}
var requestSessions, supabaseAuthAdapter, STEP_UP_TTL_MS;
var init_auth_session = __esm({
  "server/src/runtime/auth-session.ts"() {
    "use strict";
    init_state();
    init_supabase_auth();
    init_problem();
    requestSessions = /* @__PURE__ */ new WeakMap();
    supabaseAuthAdapter = process.env.AUTH_MODE === "supabase" && process.env.SUPABASE_URL && (process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY) ? createSupabaseAuthAdapter({
      url: process.env.SUPABASE_URL,
      publishableKey: process.env.SUPABASE_PUBLISHABLE_KEY ?? process.env.SUPABASE_ANON_KEY ?? "",
      secretKey: process.env.SUPABASE_SECRET_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY
    }) : void 0;
    STEP_UP_TTL_MS = 10 * 60 * 1e3;
  }
});

// server/src/runtime/auth-cookies.ts
import crypto3 from "node:crypto";
function csrfCookieValue() {
  return crypto3.randomBytes(32).toString("base64url");
}
function csrfCookie(token, maxAge) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `${CSRF_COOKIE}=${encodeURIComponent(token)}; Path=/; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}
function supabaseAccessToken(request) {
  const cookie = cookieValue(request, "audit_bgs_supabase_access");
  if (cookie) return cookie;
  const authorization = request.headers.authorization;
  return authorization?.startsWith("Bearer ") ? authorization.slice("Bearer ".length).trim() : void 0;
}
var CSRF_COOKIE, CSRF_TOKEN_TTL_SECONDS;
var init_auth_cookies = __esm({
  "server/src/runtime/auth-cookies.ts"() {
    "use strict";
    init_auth_session();
    CSRF_COOKIE = "audit_bgs_csrf";
    CSRF_TOKEN_TTL_SECONDS = 8 * 60 * 60;
  }
});

// server/src/runtime/request-security.ts
import crypto4 from "node:crypto";
function recordRequestMeasurement(request, statusCode) {
  const startedAt = requestStartedAt.get(request.id);
  requestStartedAt.delete(request.id);
  if (!startedAt || !request.url.startsWith("/api/")) return;
  requestMeasurements.push({ durationMs: Math.max(0, Date.now() - startedAt), statusCode, path: request.url.split("?")[0] });
  if (requestMeasurements.length > REQUEST_MEASUREMENT_LIMIT) requestMeasurements.splice(0, requestMeasurements.length - REQUEST_MEASUREMENT_LIMIT);
}
function hasBrowserSessionCookie(request) {
  return Boolean(
    cookieValue(request, "audit_bgs_session") || cookieValue(request, "audit_bgs_supabase_access") || cookieValue(request, "audit_bgs_supabase_refresh")
  );
}
function isTrustedWriteOrigin(request, origin) {
  if (allowedOrigins.includes(origin)) return true;
  return origin === `${request.protocol}://${request.host}`;
}
function assertTrustedOriginForCookieWrite(request) {
  if (!unsafeHttpMethods.has(request.method) || !hasBrowserSessionCookie(request)) return;
  const origin = request.headers.origin;
  if (typeof origin !== "string" || !isTrustedWriteOrigin(request, origin)) {
    throw new HttpProblem(
      403,
      "CSRF_ORIGIN_REJECTED",
      "Ngu\u1ED3n y\xEAu c\u1EA7u kh\xF4ng h\u1EE3p l\u1EC7",
      "Y\xEAu c\u1EA7u thay \u0111\u1ED5i d\u1EEF li\u1EC7u t\u1EEB phi\xEAn tr\xECnh duy\u1EC7t ph\u1EA3i \u0111\u1EBFn t\u1EEB \u1EE9ng d\u1EE5ng \u0111\xE3 \u0111\u01B0\u1EE3c c\u1EA5u h\xECnh."
    );
  }
  const cookieToken = cookieValue(request, CSRF_COOKIE);
  const requestToken = request.headers[CSRF_HEADER];
  if (typeof requestToken !== "string" || !cookieToken) {
    throw new HttpProblem(403, "CSRF_TOKEN_REQUIRED", "Thi\u1EBFu m\xE3 b\u1EA3o v\u1EC7 y\xEAu c\u1EA7u", "H\xE3y t\u1EA3i l\u1EA1i trang r\u1ED3i th\u1EED l\u1EA1i thao t\xE1c.");
  }
  const expected = Buffer.from(cookieToken, "utf8");
  const received = Buffer.from(requestToken, "utf8");
  if (expected.length === 0 || expected.length !== received.length || !crypto4.timingSafeEqual(expected, received)) {
    throw new HttpProblem(403, "CSRF_TOKEN_INVALID", "M\xE3 b\u1EA3o v\u1EC7 y\xEAu c\u1EA7u kh\xF4ng h\u1EE3p l\u1EC7", "H\xE3y t\u1EA3i l\u1EA1i trang r\u1ED3i th\u1EED l\u1EA1i thao t\xE1c.");
  }
}
function releaseRuntimeRequest(request) {
  const release = runtimeRequestReleases.get(request);
  runtimeRequestReleases.delete(request);
  release?.();
}
async function optionalAdminViewer(request) {
  const session = await resolveRequestSession(request);
  if (!session) return void 0;
  const user = appState.appUsers.find((item) => item.id === session.userId && item.isActive);
  return user?.roles.includes("ADMIN") ? user : void 0;
}
function requireCronAuthorization(request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    throw new HttpProblem(503, "CRON_NOT_CONFIGURED", "Cron SLA ch\u01B0a \u0111\u01B0\u1EE3c c\u1EA5u h\xECnh", "M\xE1y ch\u1EE7 ch\u01B0a c\xF3 CRON_SECRET.");
  }
  const expected = Buffer.from(`Bearer ${secret}`, "utf8");
  const received = Buffer.from(request.headers.authorization ?? "", "utf8");
  const authorized = expected.length === received.length && crypto4.timingSafeEqual(expected, received);
  if (!authorized) {
    throw new HttpProblem(401, "CRON_AUTH_REQUIRED", "Kh\xF4ng th\u1EC3 x\xE1c th\u1EF1c cron", "Authorization Bearer kh\xF4ng h\u1EE3p l\u1EC7.");
  }
}
var internalSlaPath, internalOutboxPath, allowedOrigins, API_CONTENT_SECURITY_POLICY, requestStartedAt, REQUEST_MEASUREMENT_LIMIT, unsafeHttpMethods, CSRF_HEADER, runtimeRequestReleases;
var init_request_security = __esm({
  "server/src/runtime/request-security.ts"() {
    "use strict";
    init_metrics();
    init_auth_session();
    init_problem();
    init_auth_cookies();
    init_state();
    internalSlaPath = "/api/v1/internal/sla/run";
    internalOutboxPath = "/api/v1/internal/outbox/run";
    allowedOrigins = (process.env.CORS_ALLOWED_ORIGINS ?? "http://localhost:3000,http://127.0.0.1:3000").split(",").map((origin) => origin.trim()).filter(Boolean);
    API_CONTENT_SECURITY_POLICY = [
      "default-src 'none'",
      "frame-ancestors 'none'",
      "base-uri 'none'",
      "form-action 'none'",
      // Tệp HTML báo cáo tự chứa toàn bộ CSS trong thẻ <style> nội tuyến và không nạp gì từ bên ngoài.
      "img-src 'self' data:",
      "style-src 'unsafe-inline'"
    ].join("; ");
    requestStartedAt = /* @__PURE__ */ new Map();
    REQUEST_MEASUREMENT_LIMIT = 500;
    unsafeHttpMethods = /* @__PURE__ */ new Set(["POST", "PUT", "PATCH", "DELETE"]);
    CSRF_HEADER = "x-csrf-token";
    runtimeRequestReleases = /* @__PURE__ */ new WeakMap();
  }
});

// server/src/routes/system.ts
function registerSystemRoutes(app2) {
  app2.get("/api/v1/health", async () => ({ status: "UP", timestamp: (/* @__PURE__ */ new Date()).toISOString() }));
  app2.get("/api/v1/ready", async (req) => buildReadinessPayload(
    await stateRepository.getStatus(),
    await googleDriveService.getStorageStatus(),
    {
      includeDiagnostics: Boolean(await optionalAdminViewer(req)),
      authMode: process.env.AUTH_MODE,
      runtimeEnvironment: process.env.NODE_ENV,
      scannerConfigured: evidenceScannerConfigurationStatus(process.env) === "configured"
    }
  ));
  app2.get("/api/v1/admin/outbox", async (req) => {
    requireAdmin(getCurrentUser(req));
    if (!postgresOutbox) throw new HttpProblem(503, "OUTBOX_NOT_DURABLE", "Outbox ch\u01B0a s\u1EB5n s\xE0ng", "Ch\u1EE9c n\u0103ng n\xE0y y\xEAu c\u1EA7u kho PostgreSQL b\u1EC1n v\u1EEFng.");
    const limit = Math.min(100, Math.max(1, Number(req.query.limit ?? 50)) || 50);
    return { items: await postgresOutbox.list(limit) };
  });
  app2.post("/api/v1/admin/outbox/:id/retry", async (req) => {
    requireAdmin(getCurrentUser(req));
    if (!postgresOutbox) throw new HttpProblem(503, "OUTBOX_NOT_DURABLE", "Outbox ch\u01B0a s\u1EB5n s\xE0ng", "Ch\u1EE9c n\u0103ng n\xE0y y\xEAu c\u1EA7u kho PostgreSQL b\u1EC1n v\u1EEFng.");
    if (!await postgresOutbox.retryDeadLetter(req.params.id)) {
      throw new HttpProblem(404, "OUTBOX_DEAD_LETTER_NOT_FOUND", "Kh\xF4ng t\xECm th\u1EA5y delivery c\u1EA7n g\u1EEDi l\u1EA1i", "Ch\u1EC9 c\xF3 th\u1EC3 g\u1EEDi l\u1EA1i delivery \u0111ang \u1EDF dead-letter.");
    }
    return { id: req.params.id, status: "PENDING" };
  });
}
var init_system = __esm({
  async "server/src/routes/system.ts"() {
    "use strict";
    init_access_control();
    init_problem();
    init_access();
    await init_repositories();
    init_google_drive();
    init_runtime_checks();
    init_request_security();
  }
});

// server/src/modules/campaigns/campaign-service.ts
function canAccessCampaign(user, campaign) {
  if (!user.isActive || campaign.status === "ARCHIVED") return false;
  if (user.roles.includes("ADMIN")) return true;
  if (campaign.members.some((member) => member.userId === user.id)) return true;
  return Boolean(user.branchCode && campaign.branchCodes.includes(user.branchCode));
}
function validateCampaignTransition(from, to) {
  if (from === to) return;
  if (to === "ARCHIVED" && from !== "CLOSED") throw new Error("CAMPAIGN_MUST_BE_CLOSED");
  const allowed = {
    DRAFT: ["ACTIVE"],
    ACTIVE: ["CLOSED"],
    CLOSED: ["ARCHIVED", "ACTIVE"],
    ARCHIVED: []
  };
  if (!allowed[from].includes(to)) throw new Error("CAMPAIGN_TRANSITION_INVALID");
}
var init_campaign_service = __esm({
  "server/src/modules/campaigns/campaign-service.ts"() {
    "use strict";
  }
});

// server/src/runtime/projections.ts
function getScopedBranchesForUser(user) {
  const seesEverything = user.scopes.some((scope) => scope.scopeType === "ALL");
  const scopedBranchCodes = new Set(user.scopes.flatMap((scope) => scope.orgUnitCode ? [scope.orgUnitCode] : []));
  const scopedClusters = new Set(user.scopes.flatMap((scope) => scope.clusterName ? [scope.clusterName] : []));
  return appState.orgUnits.filter((unit) => unit.type === "BRANCH" && unit.isActive).map((unit) => ({ ...unit, parentName: appState.orgUnits.find((candidate) => candidate.id === unit.parentId)?.name })).filter((unit) => seesEverything || scopedBranchCodes.has(unit.code) || (unit.parentName ? scopedClusters.has(unit.parentName) : false) || unit.code === user.branchCode);
}
function buildOrgUnitLookup() {
  return {
    unitById: new Map(appState.orgUnits.map((unit) => [unit.id, unit])),
    userById: new Map(appState.appUsers.map((user) => [user.id, user]))
  };
}
function projectOrgUnit(unit, lookup) {
  const parent = unit.parentId ? lookup?.unitById.get(unit.parentId) ?? appState.orgUnits.find((candidate) => candidate.id === unit.parentId) : void 0;
  const leader = unit.leaderUserId ? lookup?.userById.get(unit.leaderUserId) ?? appState.appUsers.find((candidate) => candidate.id === unit.leaderUserId) : void 0;
  return { ...unit, parentName: parent?.name, leaderName: leader?.fullName ?? unit.leaderName };
}
function adminUsersResponse() {
  const unitById = new Map(appState.orgUnits.map((unit) => [unit.id, unit]));
  const branchByCode = new Map(
    appState.orgUnits.filter((unit) => unit.type === "BRANCH").map((unit) => [unit.code, unit])
  );
  return appState.appUsers.map((user) => {
    const team = user.internalTeamId ? unitById.get(user.internalTeamId) : void 0;
    const branch = user.branchCode ? branchByCode.get(user.branchCode) : void 0;
    const parent = branch?.parentId ? unitById.get(branch.parentId) : void 0;
    const cluster = parent?.type === "CLUSTER" ? parent : void 0;
    return {
      ...user,
      // `team` tra theo id nên phải kiểm lại kiểu; bản cũ lọc kiểu ngay trong `find`.
      internalTeamName: team?.type === "INTERNAL_TEAM" ? team.name : user.internalTeamName,
      branchName: branch?.name ?? user.branchName,
      clusterName: cluster?.name ?? user.clusterName
    };
  });
}
var init_projections = __esm({
  "server/src/runtime/projections.ts"() {
    "use strict";
    init_access_control();
    init_state();
  }
});

// server/src/routes/directory.ts
function registerDirectoryRoutes(app2) {
  app2.get("/api/v1/campaigns", async (req) => {
    const user = getCurrentUser(req);
    return appState.auditCampaigns.filter((campaign) => canAccessCampaign(user, campaign));
  });
  app2.get("/api/v1/org-units/branches", async (req) => getScopedBranchesForUser(getCurrentUser(req)));
  app2.get("/api/v1/channels/active", async () => appState.reportChannels.filter((c) => c.isActive));
}
var init_directory = __esm({
  "server/src/routes/directory.ts"() {
    "use strict";
    init_state();
    init_campaign_service();
    init_access();
    init_projections();
  }
});

// server/src/routes/admin-catalog.ts
function adminCatalog() {
  const lookup = buildOrgUnitLookup();
  return {
    users: adminUsersResponse(),
    orgUnits: appState.orgUnits.map((unit) => projectOrgUnit(unit, lookup)),
    channels: appState.reportChannels
  };
}
function registerAdminCatalogRoutes(app2) {
  app2.get("/api/v1/admin/bootstrap", async (req) => {
    requireCatalogManager(getCurrentUser(req));
    return adminCatalog();
  });
  app2.post("/api/v1/admin/report-spreadsheets", async (req) => {
    requireCatalogManager(getCurrentUser(req));
    const body = CreateReportSpreadsheetSchema.parse(req.body);
    return googleDriveService.createReportSpreadsheet(body);
  });
}
var init_admin_catalog = __esm({
  "server/src/routes/admin-catalog.ts"() {
    "use strict";
    init_state();
    init_contracts();
    init_google_drive();
    init_access();
    init_projections();
  }
});

// server/src/runtime/finding-views.ts
function availableEvidencesForFinding(findingId) {
  return appState.evidences.filter((evidence) => evidence.findingId === findingId && evidence.status === "AVAILABLE");
}
function visibleEvidencesForFinding(findingId) {
  return appState.evidences.filter((evidence) => evidence.findingId === findingId && evidence.status !== "REVOKED");
}
function reportPresentationForFinding(finding) {
  const pinnedChannel = appState.reportChannelVersions.find((version) => version.id === finding.channelVersionId)?.snapshot;
  const currentChannel = appState.reportChannels.find((channel) => channel.id === finding.channelId);
  const template = (pinnedChannel ?? currentChannel)?.schemaConfig?.formTemplate;
  return {
    evidenceRequired: template?.allowEvidenceAttachments !== false,
    presentationMode: template?.presentationMode ?? "CASE_REVIEW"
  };
}
var init_finding_views = __esm({
  "server/src/runtime/finding-views.ts"() {
    "use strict";
    init_state();
  }
});

// server/src/runtime/finding-store.ts
var findingStore;
var init_finding_store = __esm({
  "server/src/runtime/finding-store.ts"() {
    "use strict";
    init_access_control();
    init_state();
    findingStore = {
      /** Một hồ sơ theo mã, chưa kiểm phạm vi người xem. */
      get(id) {
        return appState.findings.find((finding) => finding.id === id);
      },
      /** Có hồ sơ nào thuộc đợt kiểm toán này không (chặn xóa đợt đang được tham chiếu). */
      anyForCampaign(campaignId) {
        return appState.findings.some((finding) => finding.campaignId === campaignId);
      },
      /** Có hồ sơ nào đi qua kênh báo cáo này không. */
      anyForChannel(channelId) {
        return appState.findings.some((finding) => finding.channelId === channelId);
      },
      /** Có hồ sơ nào mang mã chi nhánh này không. */
      anyForBranch(branchCode) {
        return appState.findings.some((finding) => finding.branchCode === branchCode);
      },
      /** Hồ sơ nằm trong phạm vi dữ liệu của người xem, theo thứ tự đang lưu (mới nhất trước). */
      inScope(user) {
        return appState.findings.filter((finding) => hasFindingAccess(user, finding));
      },
      /** Hồ sơ sinh ra từ một đợt nhập. */
      byImportBatch(batchId) {
        return appState.findings.filter((finding) => finding.importBatchId === batchId);
      },
      /** Mọi hồ sơ của một khách hàng trong một chi nhánh, không lọc theo phạm vi người xem. */
      byCustomer(branchCode, cif) {
        return appState.findings.filter((finding) => finding.branchCode === branchCode && finding.cif === cif);
      },
      /**
       * Quét toàn bộ hồ sơ. Trả về chính mảng đang lưu, không phải bản sao, vì `cascadeOrgUnitChange`
       * sửa các phần tử tại chỗ. Mỗi chỗ gọi là một việc phải thay bằng truy vấn riêng ở B5 (tập hợp
       * khóa nghiệp vụ khi nhập, hồ sơ đang giữ bước duyệt của một người, đổi mã đơn vị, nhật ký).
       */
      scanAll() {
        return appState.findings;
      },
      /** Thêm hồ sơ mới vào đầu danh sách, cùng thứ tự với `Array.prototype.unshift`. */
      addNewest(...findings) {
        appState.findings.unshift(...findings);
      }
    };
  }
});

// server/src/routes/customers.ts
function registerCustomerRoutes(app2) {
  app2.get("/api/v1/customers/:cif/case", async (req) => {
    const user = getCurrentUser(req);
    const accessibleFindings = findingStore.inScope(user).filter((item) => item.cif === req.params.cif);
    const branchCodes = new Set(accessibleFindings.map((item) => item.branchCode));
    if (!req.query.branchCode && branchCodes.size > 1) {
      throw new HttpProblem(409, "CUSTOMER_CASE_AMBIGUOUS", "CIF t\u1ED3n t\u1EA1i t\u1EA1i nhi\u1EC1u chi nh\xE1nh", "H\xE3y truy\u1EC1n branchCode \u0111\u1EC3 x\xE1c \u0111\u1ECBnh \u0111\xFAng h\u1ED3 s\u01A1 kh\xE1ch h\xE0ng, tr\xE1nh g\u1ED9p sai d\u1EEF li\u1EC7u gi\u1EEFa c\xE1c chi nh\xE1nh.");
    }
    const customerFindings = accessibleFindings.filter((item) => !req.query.branchCode || item.branchCode === req.query.branchCode).map((item) => ({
      ...item,
      ...reportPresentationForFinding(item),
      allowedActions: workflowService.allowedCommands(item, user),
      evidenceCount: availableEvidencesForFinding(item.id).length,
      evidences: visibleEvidencesForFinding(item.id),
      history: appState.workflowEvents.filter((event) => event.findingId === item.id)
    })).sort((a, b) => a.errorCode.localeCompare(b.errorCode));
    if (customerFindings.length === 0) {
      throw new HttpProblem(404, "CUSTOMER_CASE_NOT_FOUND", "Kh\xF4ng t\xECm th\u1EA5y h\u1ED3 s\u01A1 kh\xE1ch h\xE0ng", "Kh\xE1ch h\xE0ng kh\xF4ng t\u1ED3n t\u1EA1i ho\u1EB7c n\u1EB1m ngo\xE0i ph\u1EA1m vi d\u1EEF li\u1EC7u \u0111\u01B0\u1EE3c c\u1EA5p.");
    }
    const first = customerFindings[0];
    return {
      cif: first.cif,
      customerName: first.customerName,
      clusterName: first.clusterName,
      branchCode: first.branchCode,
      branchName: first.branchName,
      department: first.department,
      officerName: first.officerName,
      deptHeadName: first.deptHeadName,
      creditBalance: first.creditBalance,
      totalExposureAmount: customerFindings.reduce((sum, finding) => sum + finding.exposureAmount, 0),
      totalFindings: customerFindings.length,
      openFindings: customerFindings.filter((finding) => finding.workflowStatus !== "WAIVED_RESOLVED").length,
      findings: customerFindings
    };
  });
}
var init_customers = __esm({
  "server/src/routes/customers.ts"() {
    "use strict";
    init_state();
    init_problem();
    init_workflow_service();
    init_access();
    init_finding_views();
    init_finding_store();
  }
});

// server/src/modules/campaigns/campaign-document-import.ts
import JSZip from "jszip";
import { readSheet } from "read-excel-file/node";
function assertUploadSize(buffer) {
  if (buffer.length > MAX_UPLOAD_BYTES) throw new CampaignDocumentImportError("T\u1EC7p t\u1EA3i l\xEAn v\u01B0\u1EE3t qu\xE1 gi\u1EDBi h\u1EA1n 25 MB.");
}
function assertSafeZip(zip) {
  const entries = Object.values(zip.files);
  if (entries.length > MAX_ZIP_ENTRIES) throw new CampaignDocumentImportError("T\u1EC7p n\xE9n ch\u1EE9a qu\xE1 nhi\u1EC1u m\u1EE5c d\u1EEF li\u1EC7u.");
  let totalUncompressed = 0;
  for (const entry of entries) {
    const item = entry;
    const metadata = item._data;
    const compressed = metadata?.compressedSize ?? 0;
    const uncompressed = metadata?.uncompressedSize ?? 0;
    totalUncompressed += uncompressed;
    if (!item.dir && compressed > 0 && uncompressed / compressed > MAX_ZIP_COMPRESSION_RATIO) {
      throw new CampaignDocumentImportError("T\u1EC7p n\xE9n c\xF3 t\u1EF7 l\u1EC7 gi\u1EA3i n\xE9n b\u1EA5t th\u01B0\u1EDDng.");
    }
  }
  if (totalUncompressed > MAX_ZIP_UNCOMPRESSED_BYTES) throw new CampaignDocumentImportError("N\u1ED9i dung gi\u1EA3i n\xE9n v\u01B0\u1EE3t qu\xE1 gi\u1EDBi h\u1EA1n an to\xE0n.");
}
function documentKind(fileName) {
  const extension = fileName.trim().toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  if (extension === "docx") return "DOCX";
  if (extension === "pdf") return "PDF";
  if (extension === "xlsx" || extension === "xls") return "EXCEL";
  throw new CampaignDocumentImportError("Ch\u1EC9 h\u1ED7 tr\u1EE3 t\u1EC7p DOCX, PDF ho\u1EB7c Excel (.xlsx, .xls).");
}
function decodeXml(value) {
  return value.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'");
}
function cleanText(value) {
  return value.replace(/\u00a0/g, " ").replace(/[ \t]+/g, " ").replace(/\r/g, "").trim();
}
function normalizeLabel(value) {
  return cleanText(value).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/đ/g, "d");
}
function toIsoDate(value) {
  if (value instanceof Date && !Number.isNaN(value.valueOf())) {
    return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
  }
  const text = cleanText(String(value ?? ""));
  const iso = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(text);
  if (iso) return `${iso[1]}-${iso[2].padStart(2, "0")}-${iso[3].padStart(2, "0")}`;
  const vietnamese = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(text);
  if (vietnamese) return `${vietnamese[3]}-${vietnamese[2].padStart(2, "0")}-${vietnamese[1].padStart(2, "0")}`;
  return void 0;
}
function textDraft(lines) {
  const draft = {};
  for (const [field, fieldLabels] of Object.entries(labels)) {
    const found = lines.find((line) => {
      const normalized = normalizeLabel(line);
      return fieldLabels.some((label) => normalized.startsWith(normalizeLabel(label)));
    });
    if (!found) continue;
    const value = cleanText(found.replace(/^.*?(?::|–|-)/, ""));
    if (!value || value === cleanText(found)) continue;
    if (field === "startDate" || field === "endDate") {
      const date = toIsoDate(value);
      if (date) draft[field] = date;
    } else {
      draft[field] = value;
    }
  }
  if (!draft.name) {
    const heading = lines.find((line) => /^chuyên đề(?: kiểm tra)?\b/i.test(line));
    if (heading) draft.name = cleanText(heading.replace(/^chuyên đề(?: kiểm tra)?\s*[:\-–]?\s*/i, "")) || heading;
  }
  return draft;
}
function warningsFor(draft) {
  const missing2 = [
    ["code", "m\xE3 chuy\xEAn \u0111\u1EC1"],
    ["name", "t\xEAn chuy\xEAn \u0111\u1EC1"],
    ["decisionNo", "s\u1ED1 quy\u1EBFt \u0111\u1ECBnh"],
    ["startDate", "ng\xE0y b\u1EAFt \u0111\u1EA7u"],
    ["endDate", "ng\xE0y k\u1EBFt th\xFAc"]
  ].filter(([key]) => !draft[key]).map(([, label]) => label);
  return [
    ...missing2.length ? [`Ch\u01B0a tr\xEDch xu\u1EA5t \u0111\u01B0\u1EE3c ${missing2.join(", ")}; h\xE3y b\u1ED5 sung tr\u01B0\u1EDBc khi l\u01B0u.`] : [],
    "Tr\u01B0\u1EDFng \u0111o\xE0n, th\xE0nh vi\xEAn, chi nh\xE1nh v\xE0 lo\u1EA1i b\xE1o c\xE1o kh\xF4ng t\u1EF1 suy di\u1EC5n t\u1EEB t\u1EC7p; qu\u1EA3n tr\u1ECB vi\xEAn ph\u1EA3i ch\u1ECDn tr\u01B0\u1EDBc khi l\u01B0u."
  ];
}
async function extractDocxLines(buffer) {
  let zip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    throw new CampaignDocumentImportError("T\u1EC7p DOCX kh\xF4ng h\u1EE3p l\u1EC7 ho\u1EB7c kh\xF4ng th\u1EC3 m\u1EDF.");
  }
  assertSafeZip(zip);
  const source = zip.file("word/document.xml");
  if (!source) throw new CampaignDocumentImportError("T\u1EC7p DOCX kh\xF4ng c\xF3 n\u1ED9i dung v\u0103n b\u1EA3n \u0111\u1EC3 tr\xEDch xu\u1EA5t.");
  const xml = await source.async("string");
  if (Buffer.byteLength(xml, "utf8") > MAX_EXTRACTED_TEXT_BYTES) throw new CampaignDocumentImportError("V\u0103n b\u1EA3n DOCX v\u01B0\u1EE3t qu\xE1 gi\u1EDBi h\u1EA1n tr\xEDch xu\u1EA5t.");
  return (xml.match(/<w:p\b[\s\S]*?<\/w:p>/g) ?? []).map((paragraph) => cleanText(decodeXml(paragraph.replace(/<w:tab\s*\/>/g, " ").replace(/<w:t[^>]*>/g, "").replace(/<\/w:t>/g, "").replace(/<[^>]+>/g, " ")))).filter(Boolean);
}
async function extractPdfLines(buffer) {
  try {
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const document = await pdfjs.getDocument({ data: new Uint8Array(buffer) }).promise;
    if (document.numPages > MAX_PDF_PAGES) throw new CampaignDocumentImportError("PDF v\u01B0\u1EE3t qu\xE1 gi\u1EDBi h\u1EA1n 100 trang.");
    let extractedBytes = 0;
    const pages = await Promise.all(Array.from({ length: document.numPages }, async (_, index) => {
      const content = await (await document.getPage(index + 1)).getTextContent();
      const text = cleanText(content.items.map((item) => "str" in item ? item.str : "").join(" "));
      extractedBytes += Buffer.byteLength(text, "utf8");
      if (extractedBytes > MAX_EXTRACTED_TEXT_BYTES) throw new CampaignDocumentImportError("V\u0103n b\u1EA3n PDF v\u01B0\u1EE3t qu\xE1 gi\u1EDBi h\u1EA1n tr\xEDch xu\u1EA5t.");
      return text;
    }));
    return pages.filter(Boolean);
  } catch {
    throw new CampaignDocumentImportError("Kh\xF4ng th\u1EC3 \u0111\u1ECDc v\u0103n b\u1EA3n trong PDF. N\u1EBFu \u0111\xE2y l\xE0 b\u1EA3n scan, h\xE3y d\xF9ng PDF c\xF3 OCR ho\u1EB7c nh\u1EADp th\u1EE7 c\xF4ng.");
  }
}
async function extractExcelDraft(buffer) {
  let rows;
  try {
    rows = await readSheet(buffer);
  } catch {
    throw new CampaignDocumentImportError("T\u1EC7p Excel kh\xF4ng h\u1EE3p l\u1EC7 ho\u1EB7c kh\xF4ng th\u1EC3 \u0111\u1ECDc.");
  }
  const headerIndex = rows.findIndex((row) => row.some((cell) => labels.name.some((label) => normalizeLabel(String(cell ?? "")).includes(normalizeLabel(label)))));
  if (headerIndex < 0) throw new CampaignDocumentImportError("Kh\xF4ng t\xECm th\u1EA5y d\xF2ng ti\xEAu \u0111\u1EC1 Excel cho chuy\xEAn \u0111\u1EC1.");
  const headers = rows[headerIndex].map((cell) => normalizeLabel(String(cell ?? "")));
  const values = rows.slice(headerIndex + 1).find((row) => row.some((cell) => cleanText(String(cell ?? ""))));
  if (!values) throw new CampaignDocumentImportError("Excel ch\u01B0a c\xF3 d\xF2ng d\u1EEF li\u1EC7u chuy\xEAn \u0111\u1EC1 \u0111\u1EC3 tr\xEDch xu\u1EA5t.");
  const draft = {};
  for (const [field, fieldLabels] of Object.entries(labels)) {
    const column = headers.findIndex((header) => fieldLabels.some((label) => header.includes(normalizeLabel(label))));
    if (column < 0) continue;
    const value = values[column];
    if (value === null || value === void 0 || cleanText(String(value)) === "") continue;
    if (field === "startDate" || field === "endDate") {
      const date = toIsoDate(value);
      if (date) draft[field] = date;
    } else {
      draft[field] = cleanText(String(value));
    }
  }
  return draft;
}
async function extractCampaignImportDraft(fileName, buffer) {
  if (!buffer.length) throw new CampaignDocumentImportError("T\u1EC7p t\u1EA3i l\xEAn \u0111ang tr\u1ED1ng.");
  assertUploadSize(buffer);
  const kind = documentKind(fileName);
  if (kind === "EXCEL" && fileName.trim().toLowerCase().endsWith(".xlsx")) {
    try {
      const zip = await JSZip.loadAsync(buffer);
      assertSafeZip(zip);
    } catch (error) {
      if (error instanceof CampaignDocumentImportError) throw error;
      throw new CampaignDocumentImportError("T\u1EC7p XLSX kh\xF4ng h\u1EE3p l\u1EC7 ho\u1EB7c kh\xF4ng th\u1EC3 m\u1EDF.");
    }
  }
  const draft = kind === "EXCEL" ? await extractExcelDraft(buffer) : textDraft(kind === "DOCX" ? await extractDocxLines(buffer) : await extractPdfLines(buffer));
  return { source: { fileName, kind }, draft, warnings: warningsFor(draft) };
}
var CampaignDocumentImportError, MAX_UPLOAD_BYTES, MAX_ZIP_ENTRIES, MAX_ZIP_UNCOMPRESSED_BYTES, MAX_ZIP_COMPRESSION_RATIO, MAX_PDF_PAGES, MAX_EXTRACTED_TEXT_BYTES, labels;
var init_campaign_document_import = __esm({
  "server/src/modules/campaigns/campaign-document-import.ts"() {
    "use strict";
    CampaignDocumentImportError = class extends Error {
      constructor(message) {
        super(message);
        this.name = "CampaignDocumentImportError";
      }
    };
    MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
    MAX_ZIP_ENTRIES = 2e3;
    MAX_ZIP_UNCOMPRESSED_BYTES = 20 * 1024 * 1024;
    MAX_ZIP_COMPRESSION_RATIO = 100;
    MAX_PDF_PAGES = 100;
    MAX_EXTRACTED_TEXT_BYTES = 5 * 1024 * 1024;
    labels = {
      code: ["m\xE3 chuy\xEAn \u0111\u1EC1", "m\xE3 k\u1EBF ho\u1EA1ch", "m\xE3 ct"],
      name: ["t\xEAn chuy\xEAn \u0111\u1EC1", "chuy\xEAn \u0111\u1EC1 ki\u1EC3m tra", "t\xEAn k\u1EBF ho\u1EA1ch"],
      description: ["m\xF4 t\u1EA3", "n\u1ED9i dung ki\u1EC3m tra", "ph\u1EA1m vi ki\u1EC3m tra"],
      decisionNo: ["s\u1ED1 quy\u1EBFt \u0111\u1ECBnh", "quy\u1EBFt \u0111\u1ECBnh", "s\u1ED1 q\u0111"],
      startDate: ["t\u1EEB ng\xE0y", "ng\xE0y b\u1EAFt \u0111\u1EA7u", "th\u1EDDi gian b\u1EAFt \u0111\u1EA7u"],
      endDate: ["\u0111\u1EBFn ng\xE0y", "ng\xE0y k\u1EBFt th\xFAc", "th\u1EDDi gian k\u1EBFt th\xFAc"]
    };
  }
});

// server/src/adapters/apps-script-drive.ts
import crypto5 from "node:crypto";
function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).filter(([, nested]) => nested !== void 0).sort(([left], [right]) => left.localeCompare(right)).map(([key, nested]) => [key, stableValue(nested)])
    );
  }
  return value;
}
function canonicalJson(value) {
  return JSON.stringify(stableValue(value));
}
function signDriveRequest(request, secret) {
  const canonicalPayload = canonicalJson(request.payload);
  const message = `${request.timestamp}.${request.nonce}.${request.action}.${canonicalPayload}`;
  return {
    ...request,
    signature: crypto5.createHmac("sha256", secret).update(message, "utf8").digest("hex")
  };
}
var AppsScriptDriveGateway, appsScriptDriveGateway;
var init_apps_script_drive = __esm({
  "server/src/adapters/apps-script-drive.ts"() {
    "use strict";
    init_problem();
    AppsScriptDriveGateway = class {
      endpointUrl;
      secret;
      fetchImpl;
      now;
      nonce;
      timeoutMs;
      constructor(options = {}) {
        this.endpointUrl = options.endpointUrl ?? process.env.GOOGLE_APPS_SCRIPT_URL ?? "";
        this.secret = options.secret ?? process.env.GOOGLE_APPS_SCRIPT_SECRET ?? "";
        this.fetchImpl = options.fetchImpl ?? fetch;
        this.now = options.now ?? Date.now;
        this.nonce = options.nonce ?? crypto5.randomUUID;
        this.timeoutMs = options.timeoutMs ?? 15e3;
      }
      isConfigured() {
        return Boolean(this.endpointUrl && this.secret);
      }
      async execute(action, payload) {
        if (!this.isConfigured()) {
          throw new HttpProblem(
            503,
            "DRIVE_NOT_CONFIGURED",
            "Google Drive ch\u01B0a \u0111\u01B0\u1EE3c c\u1EA5u h\xECnh",
            "Qu\u1EA3n tr\u1ECB vi\xEAn c\u1EA7n khai b\xE1o URL Apps Script v\xE0 kh\xF3a b\xED m\u1EADt tr\u01B0\u1EDBc khi t\u1EA1o kho d\u1EEF li\u1EC7u."
          );
        }
        const request = signDriveRequest({
          action,
          payload,
          timestamp: this.now(),
          nonce: this.nonce()
        }, this.secret);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), this.timeoutMs);
        try {
          const response = await this.fetchImpl(this.endpointUrl, {
            method: "POST",
            headers: { "content-type": "application/json; charset=utf-8" },
            body: JSON.stringify(request),
            redirect: "follow",
            signal: controller.signal
          });
          const result = await response.json().catch(() => null);
          if (!response.ok || !result?.ok || !result.data) {
            throw new HttpProblem(
              502,
              result?.error?.code ?? "DRIVE_GATEWAY_FAILED",
              "Kh\xF4ng th\u1EC3 c\u1EADp nh\u1EADt Google Drive",
              result?.error?.message ?? "Apps Script kh\xF4ng tr\u1EA3 v\u1EC1 k\u1EBFt qu\u1EA3 h\u1EE3p l\u1EC7."
            );
          }
          return result;
        } catch (error) {
          if (error instanceof HttpProblem) throw error;
          const timedOut = error instanceof Error && error.name === "AbortError";
          throw new HttpProblem(
            503,
            timedOut ? "DRIVE_GATEWAY_TIMEOUT" : "DRIVE_GATEWAY_UNAVAILABLE",
            "Google Drive t\u1EA1m th\u1EDDi kh\xF4ng kh\u1EA3 d\u1EE5ng",
            timedOut ? "Apps Script kh\xF4ng ph\u1EA3n h\u1ED3i trong th\u1EDDi gian cho ph\xE9p." : "Kh\xF4ng th\u1EC3 k\u1EBFt n\u1ED1i t\u1EDBi Apps Script."
          );
        } finally {
          clearTimeout(timer);
        }
      }
    };
    appsScriptDriveGateway = new AppsScriptDriveGateway();
  }
});

// server/src/security/google-drive-oauth-state.ts
import crypto6 from "node:crypto";
function base64Url(value) {
  return Buffer.from(value).toString("base64url");
}
function decodeBase64Url(value) {
  return Buffer.from(value, "base64url");
}
function requireSecret(value, label) {
  if (!value || value.length < 16) throw new Error(`${label} is not configured.`);
}
function secureEqual(left, right) {
  return left.length === right.length && crypto6.timingSafeEqual(left, right);
}
function createGoogleDriveOAuthState({ userId, secret, now = Date.now() }) {
  requireSecret(secret, "Google OAuth state secret");
  if (!userId) throw new Error("Google OAuth state requires a user.");
  const payload = { version: 1, userId, expiresAt: now + STATE_TTL_MS, nonce: crypto6.randomUUID() };
  const encodedPayload = base64Url(JSON.stringify(payload));
  const signature = crypto6.createHmac("sha256", secret).update(encodedPayload, "utf8").digest();
  return `${encodedPayload}.${base64Url(signature)}`;
}
function verifyGoogleDriveOAuthState({ state, secret, now = Date.now() }) {
  requireSecret(secret, "Google OAuth state secret");
  const [encodedPayload, encodedSignature, ...extra] = state.split(".");
  if (!encodedPayload || !encodedSignature || extra.length) throw new Error("OAuth state is invalid.");
  const expectedSignature = crypto6.createHmac("sha256", secret).update(encodedPayload, "utf8").digest();
  if (!secureEqual(expectedSignature, decodeBase64Url(encodedSignature))) throw new Error("OAuth state signature is invalid.");
  let payload;
  try {
    payload = JSON.parse(decodeBase64Url(encodedPayload).toString("utf8"));
  } catch {
    throw new Error("OAuth state is invalid.");
  }
  if (payload.version !== 1 || !payload.userId || !Number.isSafeInteger(payload.expiresAt) || payload.expiresAt < now) throw new Error("OAuth state is expired or invalid.");
  return { userId: payload.userId };
}
function encryptionKey(rawKey) {
  if (!/^[a-f0-9]{64}$/i.test(rawKey)) throw new Error("Google OAuth credential encryption key is invalid.");
  return Buffer.from(rawKey, "hex");
}
function encryptGoogleDriveRefreshToken(refreshToken, rawKey) {
  if (!refreshToken) throw new Error("Google OAuth refresh token is missing.");
  const iv = crypto6.randomBytes(12);
  const cipher = crypto6.createCipheriv("aes-256-gcm", encryptionKey(rawKey), iv);
  const ciphertext = Buffer.concat([cipher.update(refreshToken, "utf8"), cipher.final()]);
  return ["v1", base64Url(iv), base64Url(cipher.getAuthTag()), base64Url(ciphertext)].join(".");
}
function decryptGoogleDriveRefreshToken(storedCredential, rawKey) {
  const [version, encodedIv, encodedTag, encodedCiphertext, ...extra] = storedCredential.split(".");
  if (version !== "v1" || !encodedIv || !encodedTag || !encodedCiphertext || extra.length) throw new Error("Google OAuth credential is invalid.");
  try {
    const decipher = crypto6.createDecipheriv("aes-256-gcm", encryptionKey(rawKey), decodeBase64Url(encodedIv));
    decipher.setAuthTag(decodeBase64Url(encodedTag));
    return Buffer.concat([decipher.update(decodeBase64Url(encodedCiphertext)), decipher.final()]).toString("utf8");
  } catch {
    throw new Error("Google OAuth credential cannot be decrypted.");
  }
}
var STATE_TTL_MS;
var init_google_drive_oauth_state = __esm({
  "server/src/security/google-drive-oauth-state.ts"() {
    "use strict";
    STATE_TTL_MS = 10 * 60 * 1e3;
  }
});

// server/src/runtime/credentials.ts
import crypto7 from "node:crypto";
function generateTemporaryPassword() {
  const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
  const bytes = crypto7.randomBytes(20);
  return Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join("");
}
function applyAuthenticatorProjection() {
  const configured = new Set(appState.authenticatorCredentials.filter(isAuthenticatorConfirmed).map((item) => item.userId));
  appState.appUsers = appState.appUsers.map((user) => ({
    ...user,
    // Derived from the system policy, never from a per-account flag, so the profile the UI
    // reads and the check the login performs can never disagree.
    authenticatorRequired: mfaPolicyCovers(appState.securitySettings.mfaPolicy, user.portal),
    authenticatorConfigured: configured.has(user.id)
  }));
}
function googleOAuthEncryptionKey() {
  const key = process.env.GOOGLE_OAUTH_TOKEN_ENCRYPTION_KEY;
  if (!key) throw new HttpProblem(503, "GOOGLE_OAUTH_NOT_CONFIGURED", "OAuth Google Drive ch\u01B0a \u0111\u01B0\u1EE3c c\u1EA5u h\xECnh", "Thi\u1EBFu GOOGLE_OAUTH_TOKEN_ENCRYPTION_KEY tr\xEAn m\xE1y ch\u1EE7.");
  return key;
}
function authenticatorEncryptionKey() {
  const configured = process.env.AUTHENTICATOR_ENCRYPTION_KEY?.trim();
  if (configured) return configured;
  if (process.env.NODE_ENV === "production") {
    throw new HttpProblem(503, "AUTHENTICATOR_NOT_CONFIGURED", "Authenticator ch\u01B0a \u0111\u01B0\u1EE3c c\u1EA5u h\xECnh", "Thi\u1EBFu AUTHENTICATOR_ENCRYPTION_KEY tr\xEAn m\xE1y ch\u1EE7.");
  }
  return crypto7.createHash("sha256").update(`auditbgs-local-authenticator:${process.cwd()}`).digest("base64");
}
function isAuthenticatorConfirmed(credential) {
  return Boolean(credential.confirmedAt ?? credential.configuredAt);
}
function normalizeRecoveryCode(code) {
  return code.replace(/-/g, "").toUpperCase();
}
var init_credentials = __esm({
  "server/src/runtime/credentials.ts"() {
    "use strict";
    init_state();
    init_contracts();
    init_problem();
  }
});

// server/src/state/durable-state-coordinator.ts
var DurableStateCoordinator;
var init_durable_state_coordinator = __esm({
  "server/src/state/durable-state-coordinator.ts"() {
    "use strict";
    DurableStateCoordinator = class {
      lastDurableState;
      constructor(hydratedState) {
        this.lastDurableState = structuredClone(hydratedState);
      }
      snapshot() {
        return structuredClone(this.lastDurableState);
      }
      /**
       * Mượn điểm kiểm tra để đọc, không sao chép. Người mượn không được sửa nó. Điểm kiểm tra chỉ bị thay
       * cả đối tượng (khi lưu xong hoặc nạp lại), không bao giờ sửa tại chỗ, nên đối tượng đã mượn vẫn là
       * trạng thái tại lúc mượn. Cần bản riêng để sửa thì dùng `snapshot()`.
       */
      peek() {
        return this.lastDurableState;
      }
      hydrate(state) {
        this.lastDurableState = structuredClone(state);
      }
      persist(write, restore) {
        try {
          const savedState = write();
          this.lastDurableState = structuredClone(savedState);
          return savedState;
        } catch (error) {
          restore(structuredClone(this.lastDurableState));
          throw error;
        }
      }
      async persistAsync(write, restore) {
        try {
          const savedState = await write();
          this.lastDurableState = structuredClone(savedState);
          return savedState;
        } catch (error) {
          restore(structuredClone(this.lastDurableState));
          throw error;
        }
      }
    };
  }
});

// server/src/worker/sla-worker.ts
import fs4 from "node:fs";
import path6 from "node:path";
function calendarDate(value) {
  if (value instanceof Date) return new Date(value.getFullYear(), value.getMonth(), value.getDate());
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) throw new Error(`INVALID_SLA_DATE: ${value}`);
  const [, yearText, monthText, dayText] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const result = new Date(year, month - 1, day);
  if (result.getFullYear() !== year || result.getMonth() !== month - 1 || result.getDate() !== day) throw new Error(`INVALID_SLA_DATE: ${value}`);
  return result;
}
function toCalendarDateString(value) {
  const date = calendarDate(value);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
function addCalendarDays(baseDate, days) {
  const result = calendarDate(baseDate);
  result.setDate(result.getDate() + days);
  return toCalendarDateString(result);
}
function holidaySet(calendar) {
  return new Set(calendar?.holidayDates ?? []);
}
function isBusinessDay(value, calendar) {
  const date = calendarDate(value);
  const weekday = date.getDay();
  return weekday !== 0 && weekday !== 6 && !holidaySet(calendar).has(toCalendarDateString(date));
}
function nextBusinessDay(value, calendar) {
  const date = calendarDate(value);
  while (!isBusinessDay(date, calendar)) date.setDate(date.getDate() + 1);
  return date;
}
function addSlaDays(baseDate, days, calendar) {
  if (!calendar?.businessDaysOnly) return addCalendarDays(baseDate, days);
  const result = calendarDate(baseDate);
  let remaining = days;
  while (remaining > 0) {
    result.setDate(result.getDate() + 1);
    if (isBusinessDay(result, calendar)) remaining -= 1;
  }
  return toCalendarDateString(result);
}
function slaDaysRemaining(deadlineDate, asOfDate, calendar) {
  const asOf = calendarDate(asOfDate);
  const deadline = calendar?.businessDaysOnly ? nextBusinessDay(deadlineDate, calendar) : calendarDate(deadlineDate);
  if (!calendar?.businessDaysOnly) return Math.round((deadline.getTime() - asOf.getTime()) / DAY_MS);
  if (deadline.getTime() === asOf.getTime()) return 0;
  const direction = deadline.getTime() > asOf.getTime() ? 1 : -1;
  const cursor = calendarDate(asOf);
  let count = 0;
  while (cursor.getTime() !== deadline.getTime()) {
    cursor.setDate(cursor.getDate() + direction);
    if (isBusinessDay(cursor, calendar)) count += direction;
  }
  return count;
}
function runSlaEvaluation(findings, asOfDate = /* @__PURE__ */ new Date(), dueSoonDaysForFinding, calendarForFinding) {
  return slaWorker.runDailyEvaluation(findings, asOfDate, dueSoonDaysForFinding, calendarForFinding);
}
function runStandaloneSlaEvaluation(filePath = process.env.LOCAL_STATE_FILE ?? path6.join(process.cwd(), "data", "local-state.json")) {
  const resolvedPath = path6.resolve(filePath);
  if (!fs4.existsSync(resolvedPath)) {
    console.warn(`[SLA Worker] Kh\xF4ng t\xECm th\u1EA5y local state t\u1EA1i ${resolvedPath}; kh\xF4ng t\u1EA1o state r\u1ED7ng.`);
    return { skipped: true, updatedCount: 0, overdueCount: 0, dueSoonCount: 0 };
  }
  const repository = new LocalStateRepository({ filePath: resolvedPath, enabled: true });
  let result = { updatedCount: 0, overdueCount: 0, dueSoonCount: 0 };
  repository.update({ findings: [] }, (latest) => {
    result = runSlaEvaluation(latest.findings);
  });
  return { skipped: false, ...result };
}
var DAY_MS, SlaEvaluationWorker, slaWorker;
var init_sla_worker = __esm({
  "server/src/worker/sla-worker.ts"() {
    "use strict";
    init_business_timezone();
    init_local_state();
    DAY_MS = 24 * 60 * 60 * 1e3;
    SlaEvaluationWorker = class {
      evaluateFindingSla(finding, asOfDate = /* @__PURE__ */ new Date(), dueSoonDays = 3, calendar) {
        if (finding.workflowStatus === "WAIVED_RESOLVED") {
          return { slaStatus: "CLOSED", isOverdue: false, daysRemaining: 0 };
        }
        const daysRemaining = slaDaysRemaining(finding.deadlineDate, asOfDate, calendar);
        let slaStatus = "ON_TRACK";
        let isOverdue = false;
        if (daysRemaining < 0) {
          slaStatus = "OVERDUE";
          isOverdue = true;
        } else if (daysRemaining <= dueSoonDays) {
          slaStatus = "DUE_SOON";
          isOverdue = false;
        } else {
          slaStatus = "ON_TRACK";
          isOverdue = false;
        }
        return { slaStatus, isOverdue, daysRemaining };
      }
      runDailyEvaluation(findings, asOfDate = /* @__PURE__ */ new Date(), dueSoonDaysForFinding = () => 3, calendarForFinding = () => void 0) {
        let updatedCount = 0;
        let overdueCount = 0;
        let dueSoonCount = 0;
        for (const finding of findings) {
          const evaluation = this.evaluateFindingSla(finding, asOfDate, dueSoonDaysForFinding(finding), calendarForFinding(finding));
          if (finding.slaStatus !== evaluation.slaStatus || finding.isOverdue !== evaluation.isOverdue) {
            finding.slaStatus = evaluation.slaStatus;
            finding.isOverdue = evaluation.isOverdue;
            updatedCount++;
          }
          if (evaluation.slaStatus === "OVERDUE") overdueCount++;
          if (evaluation.slaStatus === "DUE_SOON") dueSoonCount++;
        }
        console.log(`[SLA Worker 08:30] Evaluated ${findings.length} findings. Overdue: ${overdueCount}, Due Soon: ${dueSoonCount}, Updated: ${updatedCount}`);
        return { updatedCount, overdueCount, dueSoonCount };
      }
    };
    slaWorker = new SlaEvaluationWorker();
    if (process.argv[1] && process.argv[1].includes("sla-worker.ts")) {
      console.log("\u26A1 Starting standalone SLA & Escalation Worker...");
      runStandaloneSlaEvaluation();
    }
  }
});

// server/src/runtime/finding-support.ts
import crypto8 from "node:crypto";
function normalizeFindingSpecialCase(finding) {
  if (typeof finding.isSpecialCase === "boolean") return finding;
  return { ...finding, isSpecialCase: Boolean(finding.approvalRoute?.requiresBranchLeaderApproval) };
}
function getScopedFindingOrThrow(id, user) {
  const finding = findingStore.get(id);
  if (!finding || !hasFindingAccess(user, finding)) {
    throw new HttpProblem(404, "FINDING_NOT_FOUND", "Kh\xF4ng t\xECm th\u1EA5y h\u1ED3 s\u01A1", "H\u1ED3 s\u01A1 kh\xF4ng t\u1ED3n t\u1EA1i ho\u1EB7c n\u1EB1m ngo\xE0i ph\u1EA1m vi d\u1EEF li\u1EC7u \u0111\u01B0\u1EE3c c\u1EA5p.");
  }
  return finding;
}
function ensureFindingSubItems(finding) {
  if (finding.subItems?.length) return finding;
  const contents = finding.id === "find-003" ? [
    "Ch\u01B0a th\u1EF1c hi\u1EC7n ki\u1EC3m tra t\xECnh h\xECnh ho\u1EA1t \u0111\u1ED9ng kho x\u01B0\u1EDFng \u0111\u1ECBnh k\u1EF3 Qu\xFD 2/2026.",
    "Ch\u01B0a l\u01B0u \u0111\u1EA7y \u0111\u1EE7 \u1EA3nh ch\u1EE5p hi\u1EC7n tr\u1EA1ng h\xE0ng t\u1ED3n kho t\u1EA1i th\u1EDDi \u0111i\u1EC3m ki\u1EC3m tra.",
    "Ch\u01B0a \u0111\u1ED1i chi\u1EBFu s\u1ED1 li\u1EC7u nh\u1EADp xu\u1EA5t kho v\u1EDBi h\xF3a \u0111\u01A1n v\xE0 s\u1ED5 theo d\xF5i c\u1EE7a kh\xE1ch h\xE0ng."
  ] : [finding.description];
  return {
    ...finding,
    subItems: contents.map((content, index) => ({
      id: `${finding.id}-item-${index + 1}`,
      findingId: finding.id,
      content,
      order: index + 1,
      status: "OPEN",
      createdAt: finding.createdAt,
      updatedAt: finding.updatedAt
    }))
  };
}
function withEvidenceProjection(finding) {
  return { ...finding, ...reportPresentationForFinding(finding), evidenceCount: availableEvidencesForFinding(finding.id).length };
}
function withAllowedActions(finding, user) {
  return { ...finding, allowedActions: workflowService.allowedCommands(finding, user) };
}
function findingDetailFor(finding, user) {
  return {
    ...finding,
    ...reportPresentationForFinding(finding),
    allowedActions: workflowService.allowedCommands(finding, user),
    evidenceCount: availableEvidencesForFinding(finding.id).length,
    evidences: visibleEvidencesForFinding(finding.id),
    history: appState.workflowEvents.filter((event) => event.findingId === finding.id)
  };
}
function validateDynamicPayload(channel, dto) {
  const payload = dto.customPayload ?? {};
  for (const field of channel.schemaConfig?.fields ?? []) {
    if (field.isSystemCoreField) continue;
    const value = payload[field.fieldKey];
    const missing2 = value === void 0 || value === null || value === "";
    if (field.isRequired && missing2) {
      throw new HttpProblem(422, "DYNAMIC_FORM_INVALID", "Form b\xE1o c\xE1o ch\u01B0a h\u1EE3p l\u1EC7", `Tr\u01B0\u1EDDng "${field.label}" l\xE0 b\u1EAFt bu\u1ED9c.`);
    }
    if (missing2) continue;
    if ((field.dataType === "number" || field.dataType === "currency") && (typeof value !== "number" || !Number.isFinite(value))) {
      throw new HttpProblem(422, "DYNAMIC_FORM_INVALID", "Form b\xE1o c\xE1o ch\u01B0a h\u1EE3p l\u1EC7", `Tr\u01B0\u1EDDng "${field.label}" ph\u1EA3i l\xE0 s\u1ED1.`);
    }
    if (field.dataType === "date" && (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))) {
      throw new HttpProblem(422, "DYNAMIC_FORM_INVALID", "Form b\xE1o c\xE1o ch\u01B0a h\u1EE3p l\u1EC7", `Tr\u01B0\u1EDDng "${field.label}" ph\u1EA3i l\xE0 ng\xE0y h\u1EE3p l\u1EC7.`);
    }
    if (field.dataType === "select" && !field.dropdownOptions?.some((option) => option.value === value)) {
      throw new HttpProblem(422, "DYNAMIC_FORM_INVALID", "Form b\xE1o c\xE1o ch\u01B0a h\u1EE3p l\u1EC7", `Gi\xE1 tr\u1ECB c\u1EE7a "${field.label}" kh\xF4ng n\u1EB1m trong danh s\xE1ch c\u1EA5u h\xECnh.`);
    }
  }
}
function createFindingFromDto(dto, user, id = `find-${crypto8.randomUUID()}`) {
  const channel = appState.reportChannels.find((item) => item.id === dto.channelId && item.isActive);
  if (!channel) {
    throw new HttpProblem(422, "CHANNEL_NOT_ACTIVE", "K\xEAnh b\xE1o c\xE1o kh\xF4ng h\u1EE3p l\u1EC7", "K\xEAnh b\xE1o c\xE1o kh\xF4ng t\u1ED3n t\u1EA1i ho\u1EB7c \u0111\xE3 ng\u1EEBng ho\u1EA1t \u0111\u1ED9ng.");
  }
  const campaign = dto.campaignId ? appState.auditCampaigns.find((item) => item.id === dto.campaignId) : void 0;
  if (dto.campaignId && (!campaign || !canAccessCampaign(user, campaign))) {
    throw new HttpProblem(422, "CAMPAIGN_NOT_AVAILABLE", "Chuy\xEAn \u0111\u1EC1 kh\xF4ng h\u1EE3p l\u1EC7", "Chuy\xEAn \u0111\u1EC1 kh\xF4ng t\u1ED3n t\u1EA1i ho\u1EB7c t\xE0i kho\u1EA3n kh\xF4ng \u0111\u01B0\u1EE3c ph\xE2n c\xF4ng.");
  }
  if (campaign && (!campaign.branchCodes.includes(dto.branchCode) || !campaign.reportChannelIds.includes(dto.channelId))) {
    throw new HttpProblem(422, "CAMPAIGN_SCOPE_MISMATCH", "Ph\u1EA1m vi chuy\xEAn \u0111\u1EC1 kh\xF4ng ph\xF9 h\u1EE3p", "Chi nh\xE1nh ho\u1EB7c lo\u1EA1i b\xE1o c\xE1o kh\xF4ng thu\u1ED9c chuy\xEAn \u0111\u1EC1 \u0111\xE3 ch\u1ECDn.");
  }
  validateDynamicPayload(channel, dto);
  const nowDate = /* @__PURE__ */ new Date();
  const now = nowDate.toISOString();
  const deadlineDate = dto.deadlineDate ?? addSlaDays(dto.auditDate ?? toCalendarDateString(nowDate), channel.slaConfig.defaultDays, channel.slaConfig);
  const newFinding = {
    id,
    campaignId: campaign?.id ?? "campaign-regular-2026",
    channelId: channel.id,
    channelCode: channel.code,
    channelName: channel.name,
    channelVersionId: channel.currentVersionId,
    workflowVersionId: `${channel.currentVersionId}-workflow`,
    slaPolicyVersionId: `${channel.currentVersionId}-sla`,
    cif: dto.cif,
    customerName: dto.customerName,
    clusterName: dto.clusterName,
    branchCode: dto.branchCode,
    branchName: dto.branchName,
    department: dto.department,
    decisionNo: dto.decisionNo,
    auditDate: dto.auditDate,
    inspectorName: dto.inspectorName || user.fullName,
    creditBalance: Number(dto.creditBalance) || 0,
    loanGroup: dto.loanGroup || "Ch\u01B0a x\xE1c \u0111\u1ECBnh",
    collateralValue: dto.collateralValue ?? 0,
    loanPurpose: dto.loanPurpose,
    officerName: dto.officerName,
    deptHeadName: dto.deptHeadName,
    errorCode: dto.errorCode,
    errorGroup: dto.errorGroup || dto.errorCode.split(".")[0],
    errorTitle: dto.errorTitle,
    description: dto.description,
    quantity: dto.quantity ?? 1,
    exposureAmount: dto.exposureAmount,
    // Provenance from the CoPlus inspection record; the campaign code stands in for the đoàn when
    // a finding is captured directly here rather than lifted from a Tiểu biên bản.
    inspectionTeamCode: dto.inspectionTeamCode ?? campaign?.code,
    sourceRecordCode: dto.sourceRecordCode,
    businessLine: dto.businessLine,
    riskLevel: dto.riskLevel,
    penaltyProposalCode: dto.penaltyProposalCode,
    referenceDocument: dto.referenceDocument,
    dynamicPayload: dto.customPayload,
    workflowStatus: "PENDING",
    slaStatus: "ON_TRACK",
    version: 1,
    deadlineDate,
    isOverdue: false,
    evidenceCount: 0,
    subItems: [{
      id: `${id}-item-1`,
      findingId: id,
      content: dto.description,
      order: 1,
      status: "OPEN",
      createdAt: now,
      updatedAt: now
    }],
    createdAt: now,
    updatedAt: now
  };
  const evaluation = slaWorker.evaluateFindingSla(newFinding, nowDate, Math.max(0, ...channel.slaConfig.reminderDaysBefore), channel.slaConfig);
  newFinding.slaStatus = evaluation.slaStatus;
  newFinding.isOverdue = evaluation.isOverdue;
  assertFindingCreationAccess(user, newFinding);
  return newFinding;
}
function assertFindingCreationAccess(user, finding) {
  if (user.roles.includes("ADMIN")) return;
  if (user.scopes.length === 0) {
    throw new HttpProblem(403, "USER_ASSIGNMENT_REQUIRED", "T\xE0i kho\u1EA3n ch\u01B0a \u0111\u01B0\u1EE3c ph\xE2n lu\u1ED3ng", "T\xE0i kho\u1EA3n \u0111\xE3 t\u1EA1o nh\u01B0ng ch\u01B0a \u0111\u01B0\u1EE3c ph\xE2n v\xE0o nh\xF3m, c\u1EE5m, chi nh\xE1nh ho\u1EB7c ph\xF2ng ban n\xEAn ch\u01B0a th\u1EC3 t\u1EA1o h\u1ED3 s\u01A1.");
  }
  if (!hasFindingAccess(user, finding)) {
    throw new HttpProblem(403, "FINDING_SCOPE_FORBIDDEN", "Ngo\xE0i ph\u1EA1m vi d\u1EEF li\u1EC7u", "H\u1ED3 s\u01A1 thu\u1ED9c c\u1EE5m, chi nh\xE1nh ho\u1EB7c ph\xF2ng ban ngo\xE0i ph\u1EA1m vi \u0111\u01B0\u1EE3c ph\xE2n c\xF4ng.");
  }
  const campaign = appState.auditCampaigns.find((item) => item.id === finding.campaignId);
  if (campaign && !canAccessCampaign(user, campaign)) {
    throw new HttpProblem(403, "CAMPAIGN_NOT_AVAILABLE", "Chuy\xEAn \u0111\u1EC1 ch\u01B0a \u0111\u01B0\u1EE3c ph\xE2n c\xF4ng", "T\xE0i kho\u1EA3n ch\u01B0a \u0111\u01B0\u1EE3c c\u1EA5p quy\u1EC1n tr\xEAn chuy\xEAn \u0111\u1EC1 n\xE0y.");
  }
}
async function ensureFindingDriveFolder(finding) {
  const campaign = appState.auditCampaigns.find((item) => item.id === finding.campaignId);
  if (!campaign || campaign.driveProvisionStatus !== "READY") return;
  if (!campaign.driveRootFolderId) {
    throw new HttpProblem(503, "CAMPAIGN_DRIVE_FOLDER_MISSING", "Kho chuy\xEAn \u0111\u1EC1 ch\u01B0a s\u1EB5n s\xE0ng", "Chuy\xEAn \u0111\u1EC1 \u0111ang thi\u1EBFu ID th\u01B0 m\u1EE5c Google Drive.");
  }
  await appsScriptDriveGateway.execute("ENSURE_ERROR_FOLDER", {
    campaignId: campaign.id,
    campaignFolderId: campaign.driveRootFolderId,
    cif: finding.cif,
    customerName: finding.customerName,
    errorCode: finding.errorCode
  });
}
function uniqueCustomerCount(items) {
  return new Set(items.map((item) => `${item.branchCode}:${item.cif}`)).size;
}
async function ensureFindingDriveFolders(findingsToProvision) {
  const concurrency = Math.min(8, findingsToProvision.length);
  let nextIndex = 0;
  const worker = async () => {
    while (nextIndex < findingsToProvision.length) {
      const finding = findingsToProvision[nextIndex];
      nextIndex += 1;
      await ensureFindingDriveFolder(finding);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
}
var init_finding_support = __esm({
  "server/src/runtime/finding-support.ts"() {
    "use strict";
    init_state();
    init_access_control();
    init_problem();
    init_finding_views();
    init_workflow_service();
    init_campaign_service();
    init_sla_worker();
    init_apps_script_drive();
    init_finding_store();
  }
});

// server/src/security/session-store.ts
import { createHash, randomBytes } from "node:crypto";
function sessionTokenDigest(token) {
  return createHash("sha256").update(token).digest("hex");
}
var PURGE_INTERVAL_MS, AuthSessionStore;
var init_session_store = __esm({
  "server/src/security/session-store.ts"() {
    "use strict";
    PURGE_INTERVAL_MS = 6e4;
    AuthSessionStore = class {
      now;
      ttlMs;
      onChange;
      sessionRecords;
      lastPurgeAtMs = 0;
      constructor(options = {}) {
        this.now = options.now ?? (() => /* @__PURE__ */ new Date());
        this.ttlMs = options.ttlMs ?? 8 * 60 * 60 * 1e3;
        this.sessionRecords = structuredClone(options.records ?? []);
        this.onChange = options.onChange;
      }
      digest(token) {
        return sessionTokenDigest(token);
      }
      publish() {
        this.onChange?.(this.records());
      }
      create(userId) {
        this.purgeExpired();
        const token = randomBytes(32).toString("hex");
        const createdAt = this.now();
        const record = {
          id: `session-${randomBytes(16).toString("hex")}`,
          userId,
          tokenDigest: this.digest(token),
          createdAt: createdAt.toISOString(),
          lastSeenAt: createdAt.toISOString(),
          expiresAt: new Date(createdAt.getTime() + this.ttlMs).toISOString()
        };
        this.sessionRecords.push(record);
        this.publish();
        return { token, record: structuredClone(record) };
      }
      resolve(token) {
        if (!token) return void 0;
        const nowMs = this.now().getTime();
        if (nowMs - this.lastPurgeAtMs >= PURGE_INTERVAL_MS) this.purgeExpired();
        const digest = this.digest(token);
        const record = this.sessionRecords.find((item) => item.tokenDigest === digest && !item.revokedAt);
        if (!record || Date.parse(record.expiresAt) <= nowMs) return void 0;
        record.lastSeenAt = new Date(nowMs).toISOString();
        return structuredClone(record);
      }
      revoke(token) {
        if (!token) return false;
        const record = this.sessionRecords.find((item) => item.tokenDigest === this.digest(token) && !item.revokedAt);
        if (!record) return false;
        record.revokedAt = this.now().toISOString();
        this.publish();
        return true;
      }
      /** Marks exactly this active browser session as recently re-authenticated. */
      markStepUp(token) {
        if (!token) return false;
        const record = this.sessionRecords.find((item) => item.tokenDigest === this.digest(token) && !item.revokedAt);
        if (!record) return false;
        record.stepUpAt = this.now().toISOString();
        this.publish();
        return true;
      }
      /**
       * Thu hồi mọi phiên đang mở của một tài khoản. Dùng khi đổi hoặc đặt lại mật khẩu: nếu không,
       * phiên cấp bằng mật khẩu cũ vẫn dùng được và việc đặt lại mật khẩu không có tác dụng bảo vệ.
       */
      revokeAllForUser(userId) {
        const revokedAt = this.now().toISOString();
        let revoked = 0;
        for (const record of this.sessionRecords) {
          if (record.userId !== userId || record.revokedAt) continue;
          record.revokedAt = revokedAt;
          revoked += 1;
        }
        if (revoked > 0) this.publish();
        return revoked;
      }
      purgeExpired() {
        const nowMs = this.now().getTime();
        this.lastPurgeAtMs = nowMs;
        const before = this.sessionRecords.length;
        this.sessionRecords = this.sessionRecords.filter((item) => !item.revokedAt && Date.parse(item.expiresAt) > nowMs);
        if (this.sessionRecords.length !== before) this.publish();
        return before - this.sessionRecords.length;
      }
      records() {
        return structuredClone(this.sessionRecords);
      }
    };
  }
});

// server/src/state/idempotency-retention.ts
function pruneExpiredIdempotencyRecords(records, nowMs = Date.now(), retentionMs = IDEMPOTENCY_RETENTION_MS) {
  let removed = 0;
  for (const [key, entry] of Object.entries(records)) {
    const storedAtMs = entry.storedAt ? Date.parse(entry.storedAt) : Number.NaN;
    if (Number.isFinite(storedAtMs) && nowMs - storedAtMs < retentionMs) continue;
    delete records[key];
    removed += 1;
  }
  return removed;
}
var IDEMPOTENCY_RETENTION_MS;
var init_idempotency_retention = __esm({
  "server/src/state/idempotency-retention.ts"() {
    "use strict";
    IDEMPOTENCY_RETENTION_MS = 24 * 60 * 6e4;
  }
});

// server/src/repositories/idempotency-store.ts
import crypto9 from "node:crypto";
async function completeIdempotencyClaim(client, key, record, options) {
  const result = await client.query(
    `UPDATE idempotency_keys
        SET response_status = $3,
            response_body = $4::jsonb,
            expires_at = NOW() + ($5 || ' milliseconds')::interval
      WHERE key = $1 AND request_hash = $2 AND response_status = $6 AND claim_token = $7`,
    [
      key,
      record.requestHash,
      options.status,
      JSON.stringify(record.response ?? null),
      String(IDEMPOTENCY_RETENTION_MS),
      IDEMPOTENCY_PENDING_STATUS,
      record.claimToken ?? ""
    ]
  );
  if (result.rowCount !== 1) throw new Error("IDEMPOTENCY_CLAIM_LOST \u2014 kh\xF4ng t\xECm th\u1EA5y claim \u0111ang ch\u1EDD \u0111\u1EC3 ho\xE0n t\u1EA5t.");
}
var IDEMPOTENCY_PENDING_STATUS, IDEMPOTENCY_PENDING_RETENTION_MS, MemoryIdempotencyStore, PostgresIdempotencyStore;
var init_idempotency_store = __esm({
  "server/src/repositories/idempotency-store.ts"() {
    "use strict";
    init_postgres_transaction();
    init_idempotency_retention();
    IDEMPOTENCY_PENDING_STATUS = 102;
    IDEMPOTENCY_PENDING_RETENTION_MS = 2 * 6e4;
    MemoryIdempotencyStore = class {
      constructor(read) {
        this.read = read;
      }
      async get(key) {
        const records = this.read();
        pruneExpiredIdempotencyRecords(records);
        return records[key];
      }
      async claim(key, requestHash, _options) {
        const records = this.read();
        pruneExpiredIdempotencyRecords(records);
        const existing = records[key];
        if (!existing) {
          records[key] = {
            requestHash,
            response: void 0,
            status: IDEMPOTENCY_PENDING_STATUS,
            storedAt: (/* @__PURE__ */ new Date()).toISOString()
          };
          const claimToken = crypto9.randomUUID();
          records[key].claimToken = claimToken;
          return { state: "CLAIMED", claimToken };
        }
        if (existing.requestHash !== requestHash) return { state: "CONFLICT" };
        if (existing.status === IDEMPOTENCY_PENDING_STATUS) {
          const pendingSince = existing.storedAt ? Date.parse(existing.storedAt) : Number.NaN;
          if (!Number.isFinite(pendingSince) || Date.now() - pendingSince < IDEMPOTENCY_PENDING_RETENTION_MS) {
            return { state: "IN_PROGRESS" };
          }
          delete records[key];
          records[key] = {
            requestHash,
            response: void 0,
            status: IDEMPOTENCY_PENDING_STATUS,
            storedAt: (/* @__PURE__ */ new Date()).toISOString()
          };
          const claimToken = crypto9.randomUUID();
          records[key].claimToken = claimToken;
          return { state: "CLAIMED", claimToken };
        }
        return { state: "REPLAY", record: structuredClone(existing) };
      }
      async put(key, record) {
        const records = this.read();
        const existing = records[key];
        if (!existing || existing.requestHash !== record.requestHash || existing.claimToken !== record.claimToken || existing.status !== IDEMPOTENCY_PENDING_STATUS) {
          throw new Error("IDEMPOTENCY_CLAIM_LOST \u2014 kh\xF4ng t\xECm th\u1EA5y claim \u0111ang ch\u1EDD \u0111\u1EC3 ho\xE0n t\u1EA5t.");
        }
        records[key] = { ...record, status: void 0, storedAt: (/* @__PURE__ */ new Date()).toISOString() };
      }
      async release(key, requestHash, claimToken) {
        const records = this.read();
        if (records[key]?.requestHash === requestHash && records[key]?.claimToken === claimToken && records[key]?.status === IDEMPOTENCY_PENDING_STATUS) {
          delete records[key];
        }
      }
      async prune() {
        return pruneExpiredIdempotencyRecords(this.read());
      }
    };
    PostgresIdempotencyStore = class {
      constructor(pool2) {
        this.pool = pool2;
      }
      async get(key) {
        return withBackendTransaction(this.pool, async (client) => {
          const result = await client.query(
            `SELECT request_hash, response_status, response_body, created_at
           FROM idempotency_keys
          WHERE key = $1 AND expires_at > NOW()`,
            [key]
          );
          const row = result.rows[0];
          if (!row) return void 0;
          return {
            requestHash: String(row.request_hash),
            response: row.response_body,
            status: Number(row.response_status),
            storedAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at)
          };
        });
      }
      async claim(key, requestHash, options) {
        return withBackendTransaction(this.pool, async (client) => {
          await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [key]);
          await client.query("DELETE FROM idempotency_keys WHERE key = $1 AND expires_at <= NOW()", [key]);
          const result = await client.query(
            `SELECT request_hash, response_status, response_body, created_at
           FROM idempotency_keys
          WHERE key = $1 AND expires_at > NOW()
          FOR UPDATE`,
            [key]
          );
          const row = result.rows[0];
          if (row) {
            if (String(row.request_hash) !== requestHash) return { state: "CONFLICT" };
            if (Number(row.response_status) === IDEMPOTENCY_PENDING_STATUS) return { state: "IN_PROGRESS" };
            return { state: "REPLAY", record: {
              requestHash: String(row.request_hash),
              response: row.response_body,
              status: Number(row.response_status),
              storedAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at)
            } };
          }
          const claimToken = crypto9.randomUUID();
          await client.query(
            `INSERT INTO idempotency_keys(
           key, request_path, request_method, request_hash,
           response_status, response_body, expires_at, claim_token
         ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, NOW() + ($7 || ' milliseconds')::interval, $8)`,
            [key, options.path.slice(0, 255), options.method, requestHash, IDEMPOTENCY_PENDING_STATUS, JSON.stringify(null), String(IDEMPOTENCY_PENDING_RETENTION_MS), claimToken]
          );
          return { state: "CLAIMED", claimToken };
        });
      }
      async put(key, record, options) {
        await withBackendTransaction(this.pool, async (client) => {
          await completeIdempotencyClaim(client, key, record, options);
        });
      }
      async release(key, requestHash, claimToken) {
        await withBackendTransaction(this.pool, (client) => client.query(
          "DELETE FROM idempotency_keys WHERE key = $1 AND request_hash = $2 AND response_status = $3 AND claim_token = $4",
          [key, requestHash, IDEMPOTENCY_PENDING_STATUS, claimToken ?? ""]
        ).then(() => void 0));
      }
      async prune() {
        return withBackendTransaction(this.pool, async (client) => {
          const result = await client.query("DELETE FROM idempotency_keys WHERE expires_at < NOW()");
          return result.rowCount ?? 0;
        });
      }
    };
  }
});

// server/src/repositories/approval-assignment-history.ts
async function insertApprovalAssignmentHistory(client, entries) {
  if (!entries.length) return;
  const params = [];
  const values = entries.map((entry, index) => {
    const offset = index * 9;
    params.push(
      entry.eventId,
      entry.findingId,
      entry.assignment.stage,
      entry.assignment.previousUserId ?? null,
      entry.assignment.assignedUserId,
      entry.assignment.assignedByUserId,
      entry.assignment.reason,
      entry.assignment.assignedAt,
      entry.assignment.validUntil ?? null
    );
    return `($${offset + 1}, $${offset + 2}, $${offset + 3}, $${offset + 4}, $${offset + 5}, $${offset + 6}, $${offset + 7}, $${offset + 8}::timestamptz, $${offset + 9}::timestamptz)`;
  });
  await client.query(
    `INSERT INTO approval_assignment_history(
       event_id, finding_id, stage, previous_user_id, assigned_user_id,
       assigned_by_user_id, reason, assigned_at, valid_until
     ) VALUES ${values.join(", ")}
     ON CONFLICT (event_id) DO NOTHING`,
    params
  );
}
var init_approval_assignment_history = __esm({
  "server/src/repositories/approval-assignment-history.ts"() {
    "use strict";
  }
});

// server/src/state/security-event-queue.ts
async function flushPendingEventIds(pending, append) {
  if (pending.length === 0) return /* @__PURE__ */ new Set();
  const flushing = structuredClone(pending);
  await append(flushing);
  return new Set(flushing.map((event) => event.id));
}
var init_security_event_queue = __esm({
  "server/src/state/security-event-queue.ts"() {
    "use strict";
  }
});

// server/src/repositories/security-event-ledger.ts
async function insertSecurityEvents(client, events) {
  if (events.length === 0) return;
  const params = [];
  const values = events.map((event, index) => {
    const offset = index * 10;
    params.push(
      event.id,
      event.type,
      event.outcome,
      event.detail,
      event.actorUserId ?? null,
      event.actorName ?? null,
      event.actorRole ?? null,
      event.subject ?? null,
      event.ipAddress ?? null,
      event.occurredAt
    );
    return `($${offset + 1}, $${offset + 2}, $${offset + 3}, $${offset + 4}, $${offset + 5}, $${offset + 6}, $${offset + 7}, $${offset + 8}, $${offset + 9}, $${offset + 10}::timestamptz)`;
  });
  await client.query(
    `INSERT INTO security_event_ledger(
       event_id, event_type, outcome, detail, actor_user_id,
       actor_name, actor_role, subject, ip_address, occurred_at
     ) VALUES ${values.join(", ")}
     ON CONFLICT (event_id) DO NOTHING`,
    params
  );
}
function mapSecurityEvent(row) {
  const optional = (value) => value === null || value === void 0 ? void 0 : String(value);
  return {
    id: String(row.event_id),
    type: String(row.event_type),
    outcome: String(row.outcome) === "FAILURE" ? "FAILURE" : "SUCCESS",
    detail: String(row.detail ?? ""),
    ...optional(row.actor_user_id) ? { actorUserId: String(row.actor_user_id) } : {},
    ...optional(row.actor_name) ? { actorName: String(row.actor_name) } : {},
    ...optional(row.actor_role) ? { actorRole: String(row.actor_role) } : {},
    ...optional(row.subject) ? { subject: String(row.subject) } : {},
    ...optional(row.ip_address) ? { ipAddress: String(row.ip_address) } : {},
    occurredAt: toIsoString2(row.occurred_at)
  };
}
function toIsoString2(value) {
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isFinite(date.getTime()) ? date.toISOString() : (/* @__PURE__ */ new Date(0)).toISOString();
}
var PostgresSecurityEventLedger;
var init_security_event_ledger = __esm({
  "server/src/repositories/security-event-ledger.ts"() {
    "use strict";
    init_postgres_transaction();
    PostgresSecurityEventLedger = class {
      pool;
      constructor(options) {
        this.pool = options.pool;
      }
      /**
       * Nạp `limit` sự kiện gần nhất, trả về theo thứ tự thời gian tăng dần để khớp với thứ tự mà
       * mảng trong bộ nhớ vẫn giữ. Có LIMIT ngay từ đầu: màn hình Nhật ký chỉ hiển thị phần gần đây,
       * còn toàn bộ lịch sử thì đã nằm an toàn trong sổ và tra bằng SQL khi cần.
       */
      async loadRecent(limit) {
        return withBackendTransaction(this.pool, async (client) => {
          const result = await client.query(
            `SELECT event_id, event_type, outcome, detail, actor_user_id,
                actor_name, actor_role, subject, ip_address, occurred_at
           FROM (
             SELECT * FROM security_event_ledger
              ORDER BY occurred_at DESC, event_id DESC
              LIMIT $1
           ) AS recent
          ORDER BY occurred_at ASC, event_id ASC`,
            [limit]
          );
          return result.rows.map(mapSecurityEvent);
        });
      }
      /** Ghi sổ mà không đụng tới snapshot. Đây là đường mà các endpoint chỉ đọc dùng. */
      async append(events) {
        if (events.length === 0) return;
        await withBackendTransaction(this.pool, (client) => insertSecurityEvents(client, events));
      }
    };
  }
});

// server/src/repositories/auth-security-state.ts
import crypto10 from "node:crypto";
function hashedLoginKey(loginKey) {
  return crypto10.createHash("sha256").update(`auditbgs:login:${loginKey}`, "utf8").digest("hex");
}
function toIso(value) {
  if (value instanceof Date) return value.toISOString();
  if (typeof value !== "string") return void 0;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : void 0;
}
var PostgresAuthSecurityState;
var init_auth_security_state = __esm({
  "server/src/repositories/auth-security-state.ts"() {
    "use strict";
    init_postgres_transaction();
    PostgresAuthSecurityState = class {
      constructor(pool2) {
        this.pool = pool2;
      }
      async lockedUntil(loginKey, nowMs) {
        const digest = hashedLoginKey(loginKey);
        return withBackendTransaction(this.pool, async (client) => {
          await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [digest]);
          const result = await client.query(
            `SELECT locked_until
           FROM auth_login_attempts
          WHERE login_key = $1
          FOR UPDATE`,
            [digest]
          );
          const lockedUntil = toIso(result.rows[0]?.locked_until);
          if (!lockedUntil || Date.parse(lockedUntil) <= nowMs) return void 0;
          return lockedUntil;
        });
      }
      async recordLoginFailure(loginKey, nowMs, failureLimit, failureWindowMs, lockoutMs) {
        const digest = hashedLoginKey(loginKey);
        const now = new Date(nowMs).toISOString();
        return withBackendTransaction(this.pool, async (client) => {
          await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [digest]);
          const existingResult = await client.query(
            `SELECT failed_count, first_failed_at
           FROM auth_login_attempts
          WHERE login_key = $1
          FOR UPDATE`,
            [digest]
          );
          const existing = existingResult.rows[0];
          const firstFailedAt = toIso(existing?.first_failed_at);
          const inWindow = firstFailedAt !== void 0 && nowMs - Date.parse(firstFailedAt) <= failureWindowMs;
          const failedCount = (inWindow ? Number(existing?.failed_count ?? 0) : 0) + 1;
          const lockedUntil = failedCount >= failureLimit ? new Date(nowMs + lockoutMs).toISOString() : null;
          await client.query(
            `INSERT INTO auth_login_attempts(
           login_key, failed_count, first_failed_at, last_failed_at, locked_until, updated_at
         ) VALUES ($1, $2, $3, $4, $5, NOW())
         ON CONFLICT (login_key) DO UPDATE
           SET failed_count = EXCLUDED.failed_count,
               first_failed_at = EXCLUDED.first_failed_at,
               last_failed_at = EXCLUDED.last_failed_at,
               locked_until = EXCLUDED.locked_until,
               updated_at = NOW()`,
            [digest, failedCount, inWindow ? firstFailedAt : now, now, lockedUntil]
          );
          return { locked: lockedUntil !== null };
        });
      }
      async clearLoginFailures(loginKey) {
        const digest = hashedLoginKey(loginKey);
        await withBackendTransaction(this.pool, async (client) => {
          await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [digest]);
          await client.query("DELETE FROM auth_login_attempts WHERE login_key = $1", [digest]);
        });
      }
      async consumeTotpCounter(userId, counter, nowMs, retentionSteps) {
        const lockKey = crypto10.createHash("sha256").update(`auditbgs:totp:${userId}:${counter}`, "utf8").digest("hex");
        const oldestCounter = Math.floor(nowMs / 3e4) - retentionSteps;
        return withBackendTransaction(this.pool, async (client) => {
          await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [lockKey]);
          await client.query("DELETE FROM auth_used_totp_counters WHERE counter < $1", [oldestCounter]);
          const result = await client.query(
            `INSERT INTO auth_used_totp_counters(user_id, counter, used_at)
         VALUES ($1, $2, NOW())
         ON CONFLICT (user_id, counter) DO NOTHING`,
            [userId, counter]
          );
          return result.rowCount === 1;
        });
      }
    };
  }
});

// server/src/repositories/auth-sessions.ts
function toIso2(value) {
  if (value instanceof Date) return value.toISOString();
  if (typeof value !== "string") return void 0;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : void 0;
}
function toRecord(row) {
  return {
    id: String(row.session_id),
    userId: String(row.user_id),
    tokenDigest: String(row.token_digest),
    createdAt: toIso2(row.created_at) ?? (/* @__PURE__ */ new Date(0)).toISOString(),
    lastSeenAt: toIso2(row.last_seen_at) ?? (/* @__PURE__ */ new Date(0)).toISOString(),
    expiresAt: toIso2(row.expires_at) ?? (/* @__PURE__ */ new Date(0)).toISOString(),
    ...toIso2(row.step_up_at) ? { stepUpAt: toIso2(row.step_up_at) } : {},
    ...toIso2(row.revoked_at) ? { revokedAt: toIso2(row.revoked_at) } : {}
  };
}
var PostgresAuthSessions;
var init_auth_sessions = __esm({
  "server/src/repositories/auth-sessions.ts"() {
    "use strict";
    init_postgres_transaction();
    PostgresAuthSessions = class {
      constructor(pool2) {
        this.pool = pool2;
      }
      async insert(record) {
        await withBackendTransaction(this.pool, async (client) => {
          await client.query(
            `INSERT INTO auth_sessions(session_id, user_id, token_digest, created_at, last_seen_at, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6)`,
            [record.id, record.userId, record.tokenDigest, record.createdAt, record.lastSeenAt, record.expiresAt]
          );
        });
      }
      /** Phiên còn hiệu lực theo digest, hoặc `undefined`. Việc kiểm hạn do người gọi quyết định. */
      async findActiveByDigest(tokenDigest) {
        return withBackendTransaction(this.pool, async (client) => {
          const result = await client.query(
            `SELECT session_id, user_id, token_digest, created_at, last_seen_at, expires_at, step_up_at, revoked_at
           FROM auth_sessions
          WHERE token_digest = $1 AND revoked_at IS NULL`,
            [tokenDigest]
          );
          return result.rows[0] ? toRecord(result.rows[0]) : void 0;
        });
      }
      async touch(sessionId, seenAt) {
        await withBackendTransaction(this.pool, async (client) => {
          await client.query("UPDATE auth_sessions SET last_seen_at = $2 WHERE session_id = $1", [sessionId, seenAt]);
        });
      }
      async markStepUp(tokenDigest, at) {
        return withBackendTransaction(this.pool, async (client) => {
          const result = await client.query(
            "UPDATE auth_sessions SET step_up_at = $2 WHERE token_digest = $1 AND revoked_at IS NULL",
            [tokenDigest, at]
          );
          return (result.rowCount ?? 0) > 0;
        });
      }
      async revokeByDigest(tokenDigest, at) {
        return withBackendTransaction(this.pool, async (client) => {
          const result = await client.query(
            "UPDATE auth_sessions SET revoked_at = $2 WHERE token_digest = $1 AND revoked_at IS NULL",
            [tokenDigest, at]
          );
          return (result.rowCount ?? 0) > 0;
        });
      }
      async revokeById(sessionId, at) {
        await withBackendTransaction(this.pool, async (client) => {
          await client.query("UPDATE auth_sessions SET revoked_at = $2 WHERE session_id = $1", [sessionId, at]);
        });
      }
      async revokeAllForUser(userId, at) {
        return withBackendTransaction(this.pool, async (client) => {
          const result = await client.query(
            "UPDATE auth_sessions SET revoked_at = $2 WHERE user_id = $1 AND revoked_at IS NULL",
            [userId, at]
          );
          return result.rowCount ?? 0;
        });
      }
      /** Xóa phiên đã hết hạn hoặc đã thu hồi trước mốc `before` để bảng không phình. */
      async purge(before) {
        await withBackendTransaction(this.pool, async (client) => {
          await client.query("DELETE FROM auth_sessions WHERE expires_at < $1 OR revoked_at < $1", [before]);
        });
      }
    };
  }
});

// server/src/repositories/finding-records.ts
import crypto11 from "node:crypto";
function encodeFindingListCursor(cursor) {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}
function decodeFindingListCursor(value) {
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (typeof parsed.createdAt !== "string" || typeof parsed.id !== "string" || !parsed.id || parsed.id.length > 200) {
      throw new Error("invalid cursor shape");
    }
    const parsedDate = new Date(parsed.createdAt);
    if (!Number.isFinite(parsedDate.getTime())) throw new Error("invalid cursor timestamp");
    return { createdAt: parsedDate.toISOString(), id: parsed.id };
  } catch {
    throw new Error("INVALID_FINDING_CURSOR");
  }
}
function compareJsonbKeys(left, right) {
  const leftBytes = Buffer.from(left);
  const rightBytes = Buffer.from(right);
  return leftBytes.length - rightBytes.length || Buffer.compare(leftBytes, rightBytes);
}
function inJsonbKeyOrder(value) {
  if (value === null || typeof value !== "object") return value;
  const { toJSON } = value;
  if (typeof toJSON === "function") return inJsonbKeyOrder(toJSON.call(value));
  if (Array.isArray(value)) return value.map(inJsonbKeyOrder);
  const record = value;
  return Object.fromEntries(Object.keys(record).sort(compareJsonbKeys).map((key) => [key, inJsonbKeyOrder(record[key])]));
}
function findingContentHash(finding, evidenceCount) {
  return crypto11.createHash("sha256").update(JSON.stringify(inJsonbKeyOrder(finding))).update(`|evidence:${evidenceCount}`).digest("hex");
}
function rowValues(finding, evidenceCount, hash, sourceRevision) {
  return [
    finding.id,
    asText(finding.campaignId),
    finding.channelId,
    asText(finding.channelCode),
    finding.cif,
    finding.customerName,
    asText(finding.clusterName),
    asText(finding.branchCode),
    asText(finding.branchName),
    asText(finding.department),
    asText(finding.officerName),
    finding.errorCode,
    asText(finding.errorGroup),
    asText(finding.errorTitle),
    asText(finding.businessLine),
    asText(finding.riskLevel),
    finding.workflowStatus,
    finding.slaStatus,
    Boolean(finding.isOverdue),
    Boolean(finding.isSpecialCase),
    asDate(finding.auditDate),
    asDate(finding.deadlineDate),
    Number(finding.exposureAmount ?? 0),
    Number(finding.creditBalance ?? 0),
    Number(finding.version ?? 1),
    evidenceCount,
    finding.createdAt,
    finding.updatedAt,
    JSON.stringify(finding),
    hash,
    sourceRevision
  ];
}
function toFindingRecordRow(row) {
  return {
    finding: row.payload,
    evidenceCount: Number(row.evidence_count ?? 0),
    sourceRevision: String(row.source_revision)
  };
}
function buildListQuery(options) {
  const { user, query, page, limit, cursor } = options;
  const params = [];
  const placeholder = (value) => {
    params.push(value);
    return `$${params.length}`;
  };
  const scope = scopeSqlForUser(user, "f", 1);
  params.push(...scope.params);
  const conditions = [scope.sql];
  const eq = (column, value) => {
    if (value) conditions.push(`${column} = ${placeholder(value)}`);
  };
  const eqNullable = (column, value) => {
    if (value === void 0) return;
    conditions.push(`coalesce(${column}, '') = ${placeholder(value)}`);
  };
  if (query.channelId) {
    const value = placeholder(query.channelId);
    conditions.push(`(f.channel_id = ${value} OR f.channel_code = ${value})`);
  }
  eq("f.campaign_id", query.campaignId);
  eq("f.workflow_status", query.workflowStatus);
  if (query.slaStatus) {
    conditions.push(query.slaStatus === "OVERDUE" ? `(f.is_overdue OR f.sla_status = ${placeholder("OVERDUE")})` : `(NOT f.is_overdue AND f.sla_status = ${placeholder(query.slaStatus)})`);
  }
  eq("f.branch_code", query.branchCode);
  eqNullable("f.department", query.department);
  eq("f.cluster_name", query.clusterName);
  eq("f.error_code", query.errorCode);
  eqNullable("f.error_group", query.errorGroup);
  eqNullable("f.officer_name", query.officerName);
  eq("f.risk_level", query.riskLevel);
  eq("f.business_line", query.businessLine);
  if (query.unresolvedOnly === "true") {
    conditions.push(`f.workflow_status <> ${placeholder("WAIVED_RESOLVED")}`);
  }
  if (query.specialOnly === "true") conditions.push("f.is_special_case");
  if (query.hasEvidence === "YES") conditions.push("f.evidence_count > 0");
  if (query.hasEvidence === "NO") conditions.push("f.evidence_count = 0");
  const findingDate = "coalesce(f.audit_date, (f.created_at AT TIME ZONE 'UTC')::date)";
  if (query.dateFrom) conditions.push(`${findingDate} >= ${placeholder(query.dateFrom)}::date`);
  if (query.dateTo) conditions.push(`${findingDate} <= ${placeholder(query.dateTo)}::date`);
  if (query.search) {
    const needle = query.search.toLowerCase();
    const like = placeholder(`%${needle}%`);
    const term = placeholder(needle);
    conditions.push(`(f.search_text LIKE ${like} AND (
      position(${term} in f.cif) > 0
      OR position(${term} in lower(f.customer_name)) > 0
      OR position(${term} in lower(f.error_code)) > 0
      OR position(${term} in lower(coalesce(f.branch_name, ''))) > 0
      OR position(${term} in lower(coalesce(f.cluster_name, ''))) > 0
    ))`);
  }
  if (cursor) {
    const cursorCreatedAt = placeholder(cursor.createdAt);
    const cursorId = placeholder(cursor.id);
    const cursorLimit = placeholder(limit + 1);
    const sql2 = `WITH scoped_findings AS (
      SELECT f.payload, f.created_at, f.finding_id, count(*) OVER () AS total_count
        FROM finding_records f
       WHERE ${conditions.join(" AND ")}
    )
    SELECT payload, total_count, created_at, finding_id
      FROM scoped_findings
     WHERE (created_at, finding_id) < (${cursorCreatedAt}::timestamptz, ${cursorId})
     ORDER BY created_at DESC, finding_id DESC
     LIMIT ${cursorLimit}`;
    return { sql: sql2, params };
  }
  const offset = Math.max(0, (page - 1) * limit);
  const sql = `SELECT f.payload, count(*) OVER () AS total_count
                 FROM finding_records f
                WHERE ${conditions.join(" AND ")}
                ORDER BY f.created_at DESC, f.finding_id DESC
                LIMIT ${placeholder(limit)} OFFSET ${placeholder(offset)}`;
  return { sql, params };
}
var asDate, asText, COLUMNS, COLUMN_CASTS, UPSERT_BATCH_SIZE, ROW_ORDER, PostgresFindingRecords;
var init_finding_records = __esm({
  "server/src/repositories/finding-records.ts"() {
    "use strict";
    init_scope_predicate();
    init_postgres_transaction();
    asDate = (value) => value && value.trim() ? value.slice(0, 10) : null;
    asText = (value) => value === void 0 || value === null || value === "" ? null : value;
    COLUMNS = [
      "finding_id",
      "campaign_id",
      "channel_id",
      "channel_code",
      "cif",
      "customer_name",
      "cluster_name",
      "branch_code",
      "branch_name",
      "department",
      "officer_name",
      "error_code",
      "error_group",
      "error_title",
      "business_line",
      "risk_level",
      "workflow_status",
      "sla_status",
      "is_overdue",
      "is_special_case",
      "audit_date",
      "deadline_date",
      "exposure_amount",
      "credit_balance",
      "version",
      "evidence_count",
      "created_at",
      "updated_at",
      "payload",
      "content_hash",
      "source_revision"
    ];
    COLUMN_CASTS = {
      audit_date: "::date",
      deadline_date: "::date",
      created_at: "::timestamptz",
      updated_at: "::timestamptz",
      payload: "::jsonb",
      source_revision: "::bigint"
    };
    UPSERT_BATCH_SIZE = 200;
    ROW_ORDER = "ORDER BY created_at DESC, finding_id DESC";
    PostgresFindingRecords = class {
      pool;
      /**
       * Vân tay của những dòng tiến trình này tin là đang nằm dưới database. Có nó thì mỗi lượt đồng bộ
       * chỉ gửi đi những hồ sơ thật sự đổi, thay vì đẩy cả 20.000 dòng mỗi lần ai đó bấm một nút.
       * `undefined` nghĩa là chưa đọc lần nào — lần đồng bộ đầu của mỗi instance sẽ nạp nó.
       */
      knownHashes;
      constructor(options) {
        this.pool = options.pool;
      }
      async sync(findings, evidenceCountById, sourceRevision) {
        return withBackendTransaction(this.pool, async (client) => {
          const known = this.knownHashes ?? await this.loadHashes(client);
          const { result, nextHashes } = await this.applyDiff(client, known, findings, evidenceCountById, sourceRevision);
          this.knownHashes = nextHashes;
          return result;
        }).catch((error) => {
          this.knownHashes = void 0;
          throw error;
        });
      }
      /**
       * Như `sync` nhưng chạy trên giao dịch có sẵn của người gọi, để bản chiếu cùng COMMIT hoặc cùng
       * ROLLBACK với snapshot (`FINDINGS_WRITE_PATH=dual`). Lỗi ở đây làm hỏng cả lệnh chứ không chỉ ghi
       * log, nên không có gì lệch nhịp giữa hai nơi.
       *
       * Luôn đọc vân tay từ database và không dùng bộ nhớ đệm: giao dịch này chưa chắc COMMIT, và nơi gọi
       * đang giữ khóa ghi của snapshot nên không ai khác sửa bảng trong lúc so.
       */
      async syncWithin(client, findings, evidenceCountById, sourceRevision) {
        this.knownHashes = void 0;
        const known = await this.loadHashes(client);
        return (await this.applyDiff(client, known, findings, evidenceCountById, sourceRevision)).result;
      }
      async applyDiff(client, known, findings, evidenceCountById, sourceRevision) {
        const changed = [];
        const nextHashes = /* @__PURE__ */ new Map();
        for (const finding of findings) {
          const evidenceCount = evidenceCountById.get(finding.id) ?? 0;
          const hash = findingContentHash(finding, evidenceCount);
          nextHashes.set(finding.id, hash);
          if (known.get(finding.id) !== hash) changed.push(finding);
        }
        const removed = [...known.keys()].filter((id) => !nextHashes.has(id));
        for (let start = 0; start < changed.length; start += UPSERT_BATCH_SIZE) {
          await this.upsertBatch(client, changed.slice(start, start + UPSERT_BATCH_SIZE), evidenceCountById, nextHashes, sourceRevision);
        }
        if (removed.length > 0) {
          await client.query(
            "DELETE FROM finding_records WHERE finding_id = ANY($1::text[]) AND source_revision <= $2::bigint",
            [removed, sourceRevision]
          );
        }
        return { result: { upserted: changed.length, deleted: removed.length }, nextHashes };
      }
      async loadHashes(client) {
        const result = await client.query("SELECT finding_id, content_hash FROM finding_records");
        return new Map(result.rows.map((row) => [String(row.finding_id), String(row.content_hash)]));
      }
      /**
       * Vân tay lưu sẵn có thể được tính theo cách khác: bản phát hành trước băm theo thứ tự khóa lúc ghi.
       * Trước khi kết luận là lệch, băm lại chính nội dung đang nằm trong bảng rồi so với snapshot.
       */
      async contentMismatches(client, ids, expected) {
        if (ids.length === 0) return [];
        const result = await client.query(
          "SELECT finding_id, payload, evidence_count FROM finding_records WHERE finding_id = ANY($1::text[])",
          [ids]
        );
        const matching = new Set(result.rows.filter((row) => findingContentHash(row.payload, Number(row.evidence_count)) === expected.get(String(row.finding_id))).map((row) => String(row.finding_id)));
        return ids.filter((id) => !matching.has(id));
      }
      async upsertBatch(client, batch, evidenceCountById, hashes, sourceRevision) {
        if (batch.length === 0) return;
        const params = [];
        const tuples = batch.map((finding) => {
          const offset = params.length;
          params.push(...rowValues(finding, evidenceCountById.get(finding.id) ?? 0, hashes.get(finding.id), sourceRevision));
          return `(${COLUMNS.map((column, index) => `$${offset + index + 1}${COLUMN_CASTS[column] ?? ""}`).join(", ")})`;
        });
        const updates = COLUMNS.filter((column) => column !== "finding_id").map((column) => `${column} = EXCLUDED.${column}`).join(", ");
        await client.query(
          `INSERT INTO finding_records(${COLUMNS.join(", ")}) VALUES ${tuples.join(", ")}
       ON CONFLICT (finding_id) DO UPDATE SET ${updates}
       WHERE finding_records.source_revision <= EXCLUDED.source_revision`,
          params
        );
      }
      /**
       * Bảng chiếu đã sẵn sàng chưa.
       *
       * Bật cờ đọc bằng SQL mà chưa chạy migration thì *mọi* lần mở danh sách hồ sơ trả về 500 kèm
       * thông báo thô của driver — người dùng chỉ thấy màn hình hỏng, còn nguyên nhân thật thì nằm ở
       * cấu hình triển khai. Hỏi một câu lúc khởi động để hỏng ở chỗ có người đọc được.
       */
      async assertReady() {
        try {
          await withBackendTransaction(this.pool, (client) => client.query("SELECT 1 FROM finding_records LIMIT 1"));
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          throw new Error(
            "FINDINGS_READ_PATH=sql nh\u01B0ng kh\xF4ng \u0111\u1ECDc \u0111\u01B0\u1EE3c b\u1EA3ng finding_records. H\xE3y ch\u1EA1y `npm run db:migrate` tr\u01B0\u1EDBc khi b\u1EADt c\u1EDD n\xE0y. Chi ti\u1EBFt: " + reason
          );
        }
      }
      /**
       * Kiểm tra bảng chiếu đã bắt kịp snapshot trước khi cho phép đường đọc SQL phục vụ người dùng.
       * Chỉ đếm dòng là chưa đủ: một lần backfill dở dang có thể vô tình thay một hồ sơ bằng hồ sơ cũ
       * nhưng vẫn giữ nguyên tổng số. So vân tay giúp phát hiện cả thiếu, thừa và lệch nội dung.
       */
      async assertCoverage(findings, evidenceCountById) {
        const expected = new Map(
          findings.map((item) => [item.id, findingContentHash(item, evidenceCountById.get(item.id) ?? 0)])
        );
        await withBackendTransaction(this.pool, async (client) => {
          const actual = await this.loadHashes(client);
          const missing2 = [...expected.keys()].filter((id) => !actual.has(id));
          const stale = [...actual.keys()].filter((id) => !expected.has(id));
          const differing = [...expected.keys()].filter((id) => actual.has(id) && actual.get(id) !== expected.get(id));
          const changed = await this.contentMismatches(client, differing, expected);
          if (missing2.length === 0 && stale.length === 0 && changed.length === 0) return;
          throw new Error(
            `FINDING_RECORDS_NOT_BACKFILLED \u2014 b\u1EA3ng finding_records ch\u01B0a kh\u1EDBp snapshot. missing=${missing2.length}; stale=${stale.length}; changed=${changed.length}. Ch\u1EA1y \`npm run db:backfill:finding-records:dry-run\`, \u0111\u1ED1i chi\u1EBFu s\u1ED1 l\u01B0\u1EE3ng, r\u1ED3i m\u1EDBi backfill.`
          );
        });
      }
      /**
       * Toàn bộ dòng, mới nhất trước (cùng thứ tự đường đọc SQL). Đây là cách nạp hồ sơ khi `FINDINGS_STORAGE=records`:
       * bảng này là nơi lưu hồ sơ, snapshot không còn mang chúng.
       */
      async loadAllWithin(client) {
        const result = await client.query(`SELECT payload, evidence_count, source_revision FROM finding_records ${ROW_ORDER}`);
        return result.rows.map(toFindingRecordRow);
      }
      /** Những dòng ghi sau `revision`, tức do lượt ghi của nơi khác mà bộ nhớ này chưa thấy. */
      async loadChangedSinceWithin(client, revision2) {
        const result = await client.query(
          `SELECT payload, evidence_count, source_revision FROM finding_records WHERE source_revision > $1::bigint ${ROW_ORDER}`,
          [revision2]
        );
        return result.rows.map(toFindingRecordRow);
      }
      async countWithin(client) {
        const result = await client.query("SELECT count(*)::int AS total FROM finding_records");
        return Number(result.rows[0]?.total ?? 0);
      }
      async loadAll() {
        return withBackendTransaction(this.pool, (client) => this.loadAllWithin(client));
      }
      /** Dòng đổi sau `revision` cùng tổng số dòng, đọc trong một giao dịch để hai con số cùng một thời điểm. */
      async pullChangesSince(revision2) {
        return withBackendTransaction(this.pool, async (client) => ({
          rows: await this.loadChangedSinceWithin(client, revision2),
          total: await this.countWithin(client)
        }));
      }
      /**
       * Ghi các hồ sơ đã gộp và xóa các hồ sơ đã bị gỡ, trên giao dịch của người gọi. Người gọi giữ khóa ghi của
       * snapshot nên không ai khác sửa bảng giữa lúc đọc và lúc ghi; `sourceRevision` là phiên bản snapshot vừa ghi.
       */
      async writeWithin(client, upserts, deletedIds, sourceRevision) {
        const evidenceCountById = new Map(upserts.map((item) => [item.finding.id, item.evidenceCount]));
        const hashes = new Map(upserts.map((item) => [item.finding.id, findingContentHash(item.finding, item.evidenceCount)]));
        const findings = upserts.map((item) => item.finding);
        for (let start = 0; start < findings.length; start += UPSERT_BATCH_SIZE) {
          await this.upsertBatch(client, findings.slice(start, start + UPSERT_BATCH_SIZE), evidenceCountById, hashes, sourceRevision);
        }
        if (deletedIds.length > 0) {
          await client.query("DELETE FROM finding_records WHERE finding_id = ANY($1::text[])", [deletedIds]);
        }
        return { upserted: findings.length, deleted: deletedIds.length };
      }
      async list(options) {
        const { sql, params } = buildListQuery(options);
        return withBackendTransaction(this.pool, async (client) => {
          const result = await client.query(sql, params);
          const rows = options.cursor ? result.rows.slice(0, options.limit) : result.rows;
          const total = result.rows.length > 0 ? Number(result.rows[0].total_count) : 0;
          const hasMore = options.cursor ? result.rows.length > options.limit : (options.page - 1) * options.limit + rows.length < total;
          const last = rows.at(-1);
          return {
            // `payload` là bản ghi hồ sơ nguyên vẹn, nên không có bước dựng lại nào để mà sai.
            items: rows.map((row) => row.payload),
            total,
            hasMore,
            ...hasMore && last ? {
              nextCursor: {
                createdAt: new Date(last.created_at).toISOString(),
                id: String(last.finding_id)
              }
            } : {}
          };
        });
      }
      /** Load a caller's full SQL-filtered scope for analytics without hydrating the global snapshot. */
      async listAll(options) {
        const items = [];
        const pageSize = 1e3;
        let cursor = options.cursor;
        while (true) {
          const result = await this.list({ ...options, page: 1, limit: pageSize, cursor });
          items.push(...result.items);
          if (!result.hasMore || !result.nextCursor) break;
          cursor = result.nextCursor;
        }
        return items;
      }
    };
  }
});

// server/src/runtime/ledgers.ts
async function authSessionsTableExists(poolLike) {
  const client = await poolLike.connect();
  try {
    const result = await client.query(
      "SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'auth_sessions' AND column_name = 'session_id') AS present"
    );
    return result.rows[0]?.present === true;
  } catch {
    return false;
  } finally {
    client.release();
  }
}
var workflowEventLedger, securityEventLedger, postgresAuthSecurityState, postgresAuthSessions, usesSessionTable, findingRecords, findingsReadPath, findingsWritePath, findingsStorage, usesPostgresIdempotency, idempotencyStore;
var init_ledgers = __esm({
  async "server/src/runtime/ledgers.ts"() {
    "use strict";
    await init_repositories();
    init_postgres_state();
    init_workflow_event_ledger();
    init_postgres();
    init_security_event_ledger();
    init_auth_security_state();
    init_auth_sessions();
    init_finding_records();
    init_idempotency_store();
    init_state();
    workflowEventLedger = stateRepository instanceof PostgresStateRepository ? new PostgresWorkflowEventLedger({ pool }) : void 0;
    securityEventLedger = stateRepository instanceof PostgresStateRepository ? new PostgresSecurityEventLedger({ pool }) : void 0;
    postgresAuthSecurityState = stateRepository instanceof PostgresStateRepository ? new PostgresAuthSecurityState(pool) : void 0;
    postgresAuthSessions = stateRepository instanceof PostgresStateRepository && await authSessionsTableExists(pool) ? new PostgresAuthSessions(pool) : void 0;
    usesSessionTable = Boolean(postgresAuthSessions);
    findingRecords = stateRepository instanceof PostgresStateRepository ? new PostgresFindingRecords({ pool }) : void 0;
    findingsReadPath = process.env.FINDINGS_READ_PATH === "sql" && findingRecords ? "sql" : "memory";
    findingsWritePath = process.env.FINDINGS_WRITE_PATH === "dual" && findingRecords ? "dual" : "async";
    findingsStorage = process.env.FINDINGS_STORAGE === "records" && findingRecords ? "records" : "snapshot";
    usesPostgresIdempotency = stateRepository instanceof PostgresStateRepository;
    idempotencyStore = usesPostgresIdempotency ? new PostgresIdempotencyStore(pool) : new MemoryIdempotencyStore(() => appState.idempotencyRecords);
  }
});

// server/src/runtime/app-instance.ts
import fastify from "fastify";
var app;
var init_app_instance = __esm({
  "server/src/runtime/app-instance.ts"() {
    "use strict";
    app = fastify({
      logger: process.env.NODE_ENV !== "test",
      // Trên Vercel mọi yêu cầu đi qua edge proxy, nên nếu không tin x-forwarded-for thì req.ip luôn
      // là IP của proxy và nhật ký an ninh sẽ ghi cùng một địa chỉ cho tất cả mọi người. Bật ở đây
      // chỉ ảnh hưởng tới việc ghi nhật ký: không có quyết định phân quyền nào dựa trên IP.
      trustProxy: process.env.TRUST_PROXY === "true" || process.env.VERCEL === "1"
    });
  }
});

// server/src/runtime/idempotency.ts
import crypto12 from "node:crypto";
async function idempotencyContext(request, user, body) {
  const rawKey = request.headers["idempotency-key"];
  const key = Array.isArray(rawKey) ? rawKey[0] : rawKey;
  if (!key) {
    throw new HttpProblem(422, "IDEMPOTENCY_KEY_REQUIRED", "Thi\u1EBFu Idempotency-Key", "M\u1ECDi l\u1EC7nh thay \u0111\u1ED5i tr\u1EA1ng th\xE1i ph\u1EA3i c\xF3 Idempotency-Key \u0111\u1EC3 ch\u1ED1ng x\u1EED l\xFD l\u1EB7p.");
  }
  if (key.length > 255) {
    throw new HttpProblem(422, "INVALID_IDEMPOTENCY_KEY", "Idempotency-Key kh\xF4ng h\u1EE3p l\u1EC7", "Idempotency-Key kh\xF4ng \u0111\u01B0\u1EE3c d\xE0i qu\xE1 255 k\xFD t\u1EF1.");
  }
  const path7 = request.url.split("?")[0];
  const cacheKey = `${user.id}:${request.method}:${request.url}:${key}`;
  const requestHash = crypto12.createHash("sha256").update(JSON.stringify(body)).digest("hex");
  const claim = await idempotencyStore.claim(cacheKey, requestHash, { method: request.method, path: path7 });
  if (claim.state === "CONFLICT") {
    throw new HttpProblem(409, "IDEMPOTENCY_CONFLICT", "Xung \u0111\u1ED9t Idempotency-Key", "Idempotency-Key \u0111\xE3 \u0111\u01B0\u1EE3c d\xF9ng v\u1EDBi n\u1ED9i dung y\xEAu c\u1EA7u kh\xE1c.");
  }
  if (claim.state === "IN_PROGRESS") {
    throw new HttpProblem(409, "IDEMPOTENCY_IN_PROGRESS", "Y\xEAu c\u1EA7u \u0111ang \u0111\u01B0\u1EE3c x\u1EED l\xFD", "M\u1ED9t y\xEAu c\u1EA7u c\xF9ng Idempotency-Key \u0111ang x\u1EED l\xFD. H\xE3y ch\u1EDD k\u1EBFt qu\u1EA3 ho\u1EB7c d\xF9ng kh\xF3a m\u1EDBi cho n\u1ED9i dung kh\xE1c.");
  }
  if (claim.state === "REPLAY") {
    return {
      cacheKey,
      requestHash,
      method: request.method,
      path: path7,
      replay: structuredClone(claim.record.response)
    };
  }
  const context = { cacheKey, requestHash, claimToken: claim.claimToken, method: request.method, path: path7, claimed: true };
  idempotencyRequests.set(request, context);
  return context;
}
async function rememberIdempotentResponse(context, response, status = 200) {
  if (!context.cacheKey || !context.requestHash) return;
  await idempotencyStore.put(
    context.cacheKey,
    { requestHash: context.requestHash, claimToken: context.claimToken, response: structuredClone(response) },
    { method: context.method ?? "POST", path: context.path ?? "", status }
  );
  context.claimed = false;
}
var idempotencyRequests;
var init_idempotency = __esm({
  async "server/src/runtime/idempotency.ts"() {
    "use strict";
    init_problem();
    await init_ledgers();
    idempotencyRequests = /* @__PURE__ */ new WeakMap();
  }
});

// server/src/state/finding-record-merge.ts
import { isDeepStrictEqual as isDeepStrictEqual2 } from "node:util";
function sameJsonValue(left, right) {
  if (left === right) return true;
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) {
    return Number.isNaN(left) && Number.isNaN(right);
  }
  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) return false;
    for (let index = 0; index < left.length; index += 1) {
      if (!sameJsonValue(left[index], right[index])) return false;
    }
    return true;
  }
  if (Object.getPrototypeOf(left) !== Object.prototype || Object.getPrototypeOf(right) !== Object.prototype) {
    return isDeepStrictEqual2(left, right);
  }
  const first = left;
  const second = right;
  let unmatched = 0;
  for (const key in first) {
    if (first[key] === void 0) continue;
    if (!sameJsonValue(first[key], second[key])) return false;
    unmatched += 1;
  }
  for (const key in second) {
    if (second[key] !== void 0) unmatched -= 1;
  }
  return unmatched === 0;
}
function diffAgainstBaseline(findings, baseline2) {
  const changed = [];
  const seen = /* @__PURE__ */ new Set();
  for (const finding of findings) {
    seen.add(finding.id);
    const base = baseline2.get(finding.id);
    if (!base || !sameJsonValue(finding, base.finding)) changed.push(finding);
  }
  const removedIds = [];
  for (const id of baseline2.keys()) if (!seen.has(id)) removedIds.push(id);
  return { changed, removedIds };
}
function mergeFindingChanges(input) {
  const { baseline: baseline2, diff, remote, evidenceCounts, normalize: normalize2 = (finding) => finding } = input;
  const changedById = new Map(diff.changed.map((finding) => [finding.id, finding]));
  const removed = new Set(diff.removedIds);
  const touched = /* @__PURE__ */ new Set([...changedById.keys(), ...removed, ...remote.keys()]);
  for (const [id, entry] of baseline2) {
    if ((evidenceCounts.get(id) ?? 0) !== entry.evidenceCount) touched.add(id);
  }
  const baseArray = [];
  const localArray = [];
  const remoteArray = [];
  for (const id of touched) {
    const base = baseline2.get(id)?.finding;
    const remoteFinding = remote.get(id)?.finding ?? base;
    const local = removed.has(id) ? void 0 : changedById.get(id) ?? base;
    if (base) baseArray.push(base);
    if (local) localArray.push(local);
    if (remoteFinding) remoteArray.push(remoteFinding);
  }
  const merged = threeWayMergeState(
    { findings: baseArray },
    { findings: localArray },
    { findings: remoteArray }
  ).findings;
  const mergedById = new Map(merged.map((finding) => [finding.id, finding]));
  const outcome2 = { writes: [], deletedIds: [], adopted: [], droppedIds: [] };
  for (const id of touched) {
    const mergedFinding = mergedById.get(id);
    const result = mergedFinding && normalize2(mergedFinding);
    const remoteRow = remote.get(id);
    const underDatabase = remoteRow?.finding ?? baseline2.get(id)?.finding;
    if (!result) {
      outcome2.droppedIds.push(id);
      if (underDatabase) outcome2.deletedIds.push(id);
      continue;
    }
    const evidenceCount = evidenceCounts.get(id) ?? 0;
    const databaseCount = remoteRow ? remoteRow.evidenceCount : baseline2.get(id)?.evidenceCount;
    if (!underDatabase || !sameJsonValue(result, underDatabase) || evidenceCount !== databaseCount) {
      outcome2.writes.push({ finding: result, evidenceCount });
    }
    if (changedById.has(id) || remoteRow) outcome2.adopted.push({ finding: result, evidenceCount });
  }
  return outcome2;
}
var init_finding_record_merge = __esm({
  "server/src/state/finding-record-merge.ts"() {
    "use strict";
    init_three_way_state_merge();
  }
});

// server/src/runtime/finding-storage.ts
function requireRecords() {
  if (!findingRecords) throw new Error("FINDINGS_STORAGE_REQUIRES_POSTGRES");
  return findingRecords;
}
function availableEvidenceCounts(evidences) {
  const counts = /* @__PURE__ */ new Map();
  for (const evidence of evidences) {
    if (evidence.status !== "AVAILABLE") continue;
    counts.set(evidence.findingId, (counts.get(evidence.findingId) ?? 0) + 1);
  }
  return counts;
}
function toWorkingCopy(finding) {
  return ensureFindingSubItems(normalizeFindingSpecialCase(finding));
}
function newestFirst(left, right) {
  if (left.createdAt !== right.createdAt) return left.createdAt < right.createdAt ? 1 : -1;
  return left.id < right.id ? 1 : left.id > right.id ? -1 : 0;
}
function applyToMemory(replacements, droppedIds) {
  const byId = new Map(replacements.map((finding) => [finding.id, toWorkingCopy(finding)]));
  const dropped = new Set(droppedIds);
  const placed = /* @__PURE__ */ new Set();
  const next = [];
  for (const existing of appState.findings) {
    if (dropped.has(existing.id)) continue;
    const replacement = byId.get(existing.id);
    if (replacement) placed.add(existing.id);
    next.push(replacement ?? existing);
  }
  const fresh = [...byId.values()].filter((finding) => !placed.has(finding.id) && !dropped.has(finding.id)).sort(newestFirst);
  appState.findings = [...fresh, ...next];
}
function setBaseline(entries) {
  for (const entry of entries) baseline.set(entry.finding.id, { finding: structuredClone(entry.finding), evidenceCount: entry.evidenceCount });
}
function resetFrom(rows, floor) {
  baseline = new Map(rows.map((row) => [row.finding.id, { finding: structuredClone(row.finding), evidenceCount: row.evidenceCount }]));
  revision = maxRevision(floor, ...rows.map((row) => row.sourceRevision));
  appState.findings = rows.map((row) => toWorkingCopy(row.finding));
}
async function loadFindingsFromRecords(snapshotVersion) {
  resetFrom(await requireRecords().loadAll(), snapshotVersion);
}
async function bootstrapFindingsFromRecords(state, snapshotExists, snapshotVersion) {
  const records = requireRecords();
  const rows = await records.loadAll();
  if (!snapshotExists && rows.length === 0) {
    resetFindingBaselineFrom([], /* @__PURE__ */ new Map(), snapshotVersion);
    return state.findings ?? [];
  }
  if (snapshotExists && Array.isArray(state.findings) && state.findings.length > 0) {
    await records.assertCoverage(state.findings, availableEvidenceCounts(state.evidences));
  }
  resetFrom(rows, snapshotVersion);
  return rows.map((row) => row.finding);
}
function resetFindingBaselineFrom(findings, evidenceCounts, snapshotVersion) {
  baseline = /* @__PURE__ */ new Map();
  revision = maxRevision(snapshotVersion);
  setBaseline(findings.map((finding) => ({ finding, evidenceCount: evidenceCounts.get(finding.id) ?? 0 })));
}
async function refreshFindingsFromRecords(snapshotVersion) {
  const { rows, total } = await requireRecords().pullChangesSince(revision);
  if (rows.length > 0) {
    applyToMemory(rows.map((row) => row.finding), []);
    setBaseline(rows);
  }
  revision = maxRevision(revision, snapshotVersion, ...rows.map((row) => row.sourceRevision));
  if (total !== appState.findings.length) await loadFindingsFromRecords(snapshotVersion);
}
function localFindingDiff() {
  return diffAgainstBaseline(appState.findings, baseline);
}
async function mergeFindingsWithin(client, diff, mergedEvidences) {
  const remoteRows = await requireRecords().loadChangedSinceWithin(client, revision);
  return mergeFindingChanges({
    baseline,
    diff,
    remote: new Map(remoteRows.map((row) => [row.finding.id, { finding: row.finding, evidenceCount: row.evidenceCount }])),
    evidenceCounts: availableEvidenceCounts(mergedEvidences),
    normalize: toWorkingCopy
  });
}
async function writeFindingsWithin(client, outcome2, version) {
  await requireRecords().writeWithin(client, outcome2.writes, outcome2.deletedIds, version);
}
function adoptFindingOutcome(outcome2, version) {
  if (outcome2.adopted.length > 0 || outcome2.droppedIds.length > 0) {
    applyToMemory(outcome2.adopted.map((item) => item.finding), outcome2.droppedIds);
  }
  for (const id of outcome2.droppedIds) baseline.delete(id);
  setBaseline(outcome2.adopted);
  for (const write of outcome2.writes) {
    const entry = baseline.get(write.finding.id);
    if (entry) entry.evidenceCount = write.evidenceCount;
    else baseline.set(write.finding.id, { finding: structuredClone(write.finding), evidenceCount: write.evidenceCount });
  }
  revision = maxRevision(revision, version);
}
function revertLocalFindings(diff) {
  const restored = [];
  const dropped = [];
  for (const finding of diff.changed) {
    const base = baseline.get(finding.id);
    if (base) restored.push(structuredClone(base.finding));
    else dropped.push(finding.id);
  }
  for (const id of diff.removedIds) {
    const base = baseline.get(id);
    if (base) restored.push(structuredClone(base.finding));
  }
  applyToMemory(restored, dropped);
}
function replaceFindingsAfterWrite(rows, version) {
  baseline = /* @__PURE__ */ new Map();
  setBaseline(rows);
  revision = maxRevision(version);
  appState.findings = rows.map((row) => toWorkingCopy(structuredClone(row.finding)));
}
var baseline, revision, maxRevision;
var init_finding_storage = __esm({
  async "server/src/runtime/finding-storage.ts"() {
    "use strict";
    init_finding_record_merge();
    await init_ledgers();
    init_finding_support();
    init_state();
    baseline = /* @__PURE__ */ new Map();
    revision = "0";
    maxRevision = (...values) => values.filter((value) => value !== void 0).reduce((best, value) => BigInt(value) > BigInt(best) ? value : best, "0");
  }
});

// server/src/runtime/persistence.ts
import crypto13 from "node:crypto";
function hydrateReportCatalogConfiguration(stored) {
  if (!stored) return createDefaultReportCatalogConfiguration();
  if (stored.updatedByUserId) return stored;
  const defaults = createDefaultReportCatalogConfiguration();
  return stored.updatedAt ? { ...defaults, updatedAt: stored.updatedAt } : defaults;
}
function normalizeReportDefinition(definition) {
  return {
    ...definition,
    visibility: definition.visibility ?? "PRIVATE",
    sharedWithRoles: definition.sharedWithRoles ?? []
  };
}
function normalizeDashboardDefinition(definition) {
  return {
    ...definition,
    visibility: definition.visibility ?? "PRIVATE",
    sharedWithRoles: definition.sharedWithRoles ?? []
  };
}
function recordWorkflowEvent(event) {
  appState.workflowEvents.push(event);
  if (workflowEventLedger) appState.pendingWorkflowEvents.push(structuredClone(event));
}
function applyBranchScopeProjection() {
  appState.appUsers = appState.appUsers.map((user) => {
    const hasPersistedScopes = Array.isArray(user.scopes);
    const scopes = hasPersistedScopes ? user.scopes : [];
    if (user.portal !== "BRANCH") return hasPersistedScopes ? user : { ...user, scopes };
    const expected = branchScopeTypeForRole(user.primaryRole);
    const needsChange = scopes.some((scope) => {
      if (scope.scopeType !== "BRANCH" && scope.scopeType !== "DEPARTMENT") return false;
      const partialBranchScope = scope.scopeType === "BRANCH" && !scope.departmentName && !user.department;
      return scope.scopeType !== (partialBranchScope ? "BRANCH" : expected);
    }) || !hasPersistedScopes;
    if (!needsChange) return user;
    return {
      ...user,
      scopes: scopes.map((scope) => scope.scopeType === "BRANCH" || scope.scopeType === "DEPARTMENT" ? {
        ...scope,
        scopeType: scope.scopeType === "BRANCH" && !scope.departmentName && !user.department ? "BRANCH" : expected,
        departmentName: scope.departmentName ?? user.department
      } : scope)
    };
  });
}
function hydrateGoogleDriveOAuthCredential(credential) {
  appState.googleDriveOAuthCredential = credential;
  if (!credential) return;
  try {
    googleDriveService.setOAuthRefreshToken(decryptGoogleDriveRefreshToken(credential.encryptedRefreshToken, googleOAuthEncryptionKey()));
  } catch {
    googleDriveService.setOAuthRefreshToken(void 0);
  }
}
function currentLocalState() {
  return {
    orgUnits: appState.orgUnits,
    appUsers: appState.appUsers,
    reportChannels: appState.reportChannels,
    reportChannelVersions: appState.reportChannelVersions,
    findings: appState.findings,
    workflowEvents: appState.workflowEvents,
    evidences: appState.evidences,
    importBatches: appState.importBatches,
    stagingRows: appState.stagingRows,
    pendingEvidenceUploads: appState.pendingEvidenceUploads,
    slaExtensions: appState.slaExtensions,
    reportDefinitions: appState.reportDefinitions,
    dashboardDefinitions: appState.dashboardDefinitions,
    reportCatalogConfiguration: appState.reportCatalogConfiguration,
    securitySettings: appState.securitySettings,
    idempotencyRecords: appState.idempotencyRecords,
    findingFollows: appState.findingFollows,
    workspaceAccepted: appState.workspaceAccepted,
    workspaceWatchTargets: appState.workspaceWatchTargets,
    authSessions: appState.authSessions,
    auditCampaigns: appState.auditCampaigns,
    credentials: appState.credentialDirectory,
    authenticatorCredentials: appState.authenticatorCredentials,
    googleDriveOAuthCredential: appState.googleDriveOAuthCredential,
    securityEvents: appState.securityEvents,
    loginAttempts: appState.loginAttempts,
    usedTotpCounters: appState.usedTotpCounters,
    recoveryCodeSets: appState.recoveryCodeSets
  };
}
function withoutLedgerArrays(state) {
  return structuredClone(omitLedgerArrays(state));
}
function omitLedgerArrays(state) {
  const persisted = { ...state };
  if (workflowEventLedger) delete persisted.workflowEvents;
  if (securityEventLedger) delete persisted.securityEvents;
  if (usesPostgresIdempotency) delete persisted.idempotencyRecords;
  if (findingsStorage === "records") delete persisted.findings;
  return persisted;
}
function persistedLocalState() {
  return withoutLedgerArrays(currentLocalState());
}
function initializeDurableState() {
  durableState = new DurableStateCoordinator(persistedLocalState());
}
function assertSnapshotCarriesFindings(state) {
  if (findingsStorage !== "records" && !Array.isArray(state.findings)) {
    throw new Error("FINDINGS_STORAGE_MISMATCH: b\u1EA3n l\u01B0u kh\xF4ng c\xF2n m\u1EA3ng h\u1ED3 s\u01A1 (\u0111\xE3 chuy\u1EC3n sang b\u1EA3ng finding_records). \u0110\u1EB7t FINDINGS_STORAGE=records, ho\u1EB7c \u0111\u01B0a h\u1ED3 s\u01A1 v\u1EC1 b\u1EA3n l\u01B0u theo runbook tr\u01B0\u1EDBc khi d\xF9ng ch\u1EBF \u0111\u1ED9 snapshot.");
  }
}
function restoreDurableLocalState(restored, workflowEventsOverride) {
  assertSnapshotCarriesFindings(restored);
  appState.orgUnits = restored.orgUnits;
  appState.appUsers = restored.appUsers;
  appState.reportChannels = restored.reportChannels;
  appState.reportChannelVersions = restored.reportChannelVersions ?? [];
  if (findingsStorage !== "records") appState.findings = restored.findings.map((finding) => ensureFindingSubItems(normalizeFindingSpecialCase(finding)));
  appState.workflowEvents = workflowEventsOverride ?? restored.workflowEvents ?? [];
  appState.evidences = restored.evidences;
  appState.importBatches = restored.importBatches;
  appState.stagingRows = restored.stagingRows ?? [];
  appState.pendingEvidenceUploads = restored.pendingEvidenceUploads ?? [];
  appState.slaExtensions = restored.slaExtensions;
  appState.reportDefinitions = restored.reportDefinitions.map(normalizeReportDefinition);
  appState.dashboardDefinitions = (restored.dashboardDefinitions ?? []).map(normalizeDashboardDefinition);
  appState.reportCatalogConfiguration = hydrateReportCatalogConfiguration(restored.reportCatalogConfiguration);
  appState.securitySettings = restored.securitySettings ?? createDefaultSecuritySettings();
  appState.idempotencyRecords = usesPostgresIdempotency ? {} : restored.idempotencyRecords ?? {};
  appState.findingFollows = restored.findingFollows ?? [];
  appState.workspaceAccepted = restored.workspaceAccepted ?? [];
  appState.workspaceWatchTargets = restored.workspaceWatchTargets ?? [];
  appState.authSessions = usesSessionTable ? [] : restored.authSessions ?? [];
  appState.authenticatorCredentials = restored.authenticatorCredentials ?? [];
  appState.securityEvents = securityEventLedger ? appState.securityEvents : restored.securityEvents ?? [];
  appState.loginAttempts = restored.loginAttempts ?? [];
  appState.usedTotpCounters = restored.usedTotpCounters ?? [];
  appState.recoveryCodeSets = restored.recoveryCodeSets ?? [];
  appState.authSessionStore = new AuthSessionStore({ records: appState.authSessions });
  appState.auditCampaigns = restored.auditCampaigns?.length ? restored.auditCampaigns : appState.auditCampaigns;
  if (restored.credentials?.length) appState.credentialDirectory = restored.credentials;
  applyAuthenticatorProjection();
  applyBranchScopeProjection();
  hydrateGoogleDriveOAuthCredential(restored.googleDriveOAuthCredential);
}
function currentSourceRevision() {
  const sourceRevision = stateRepository instanceof PostgresStateRepository ? stateRepository.currentVersion() : void 0;
  if (!sourceRevision) throw new Error("FINDING_RECORDS_SOURCE_REVISION_MISSING");
  return sourceRevision;
}
async function projectFindingRecordsWithin(client, state) {
  if (findingsStorage === "records" || findingsWritePath !== "dual" || !findingRecords) return;
  await findingRecords.syncWithin(client, state.findings, availableEvidenceCounts(state.evidences), currentSourceRevision());
}
async function syncFindingRecords() {
  if (!findingRecords || findingsStorage === "records") return;
  try {
    await findingRecords.sync(appState.findings, availableEvidenceCounts(appState.evidences), currentSourceRevision());
  } catch (error) {
    app.log.warn({ err: error }, "Kh\xF4ng c\u1EADp nh\u1EADt \u0111\u01B0\u1EE3c b\u1EA3ng chi\u1EBFu h\u1ED3 s\u01A1; l\u01B0\u1EE3t ghi sau s\u1EBD b\u1EAFt k\u1ECBp.");
  }
}
async function persistLocalState(options = {}) {
  await appendPendingSecurityEvents();
  const base = durableState.peek();
  const completion = options.completeIdempotency;
  const approvalAssignments = options.approvalAssignmentHistory ?? [];
  const outboxEvents = options.outboxEvents ?? [];
  if (completion && !usesPostgresIdempotency) {
    await rememberIdempotentResponse(completion.context, completion.response, completion.status);
  }
  const snapshot = persistedLocalState();
  const mergeBase = appState.repositoryHydrationBaseline ?? base;
  const findingDiff = findingsStorage === "records" ? localFindingDiff() : void 0;
  let findingOutcome;
  const events = workflowEventLedger ? structuredClone(appState.pendingWorkflowEvents) : [];
  const eventIds = new Set(events.map((event) => event.id));
  let saved;
  try {
    saved = await durableState.persistAsync(
      async () => stateRepository instanceof PostgresStateRepository ? stateRepository.updateWithWorkflowEvents(
        snapshot,
        async (latest, client) => {
          assertSnapshotCarriesFindings(latest);
          const merged = threeWayMergeState(mergeBase, snapshot, omitLedgerArrays(latest));
          if (findingDiff) findingOutcome = await mergeFindingsWithin(client, findingDiff, merged.evidences);
          return merged;
        },
        events,
        completion?.context.cacheKey && completion.context.requestHash || approvalAssignments.length || outboxEvents.length || findingsWritePath === "dual" || findingDiff ? async (client, state) => {
          if (completion?.context.cacheKey && completion.context.requestHash) {
            await completeIdempotencyClaim(
              client,
              completion.context.cacheKey,
              { requestHash: completion.context.requestHash, claimToken: completion.context.claimToken, response: completion.response },
              {
                method: completion.context.method,
                path: completion.context.path,
                status: completion.status ?? 200
              }
            );
          }
          await insertApprovalAssignmentHistory(client, approvalAssignments);
          await insertOutboxEvents(client, outboxEvents);
          await projectFindingRecordsWithin(client, state);
          if (findingOutcome) await writeFindingsWithin(client, findingOutcome, currentSourceRevision());
        } : void 0
      ) : stateRepository.update(snapshot, (latest) => threeWayMergeState(mergeBase, snapshot, latest)),
      (restored) => restoreDurableLocalState(
        restored,
        workflowEventLedger ? appState.workflowEvents.filter((event) => !eventIds.has(event.id)) : void 0
      )
    );
  } catch (error) {
    if (eventIds.size > 0) appState.pendingWorkflowEvents = appState.pendingWorkflowEvents.filter((event) => !eventIds.has(event.id));
    if (findingDiff) revertLocalFindings(findingDiff);
    throw error;
  }
  appState.repositoryHydrationBaseline = void 0;
  if (completion) completion.context.claimed = false;
  if (eventIds.size > 0) appState.pendingWorkflowEvents = appState.pendingWorkflowEvents.filter((event) => !eventIds.has(event.id));
  restoreDurableLocalState(saved, workflowEventLedger ? appState.workflowEvents : void 0);
  if (findingOutcome) adoptFindingOutcome(findingOutcome, currentSourceRevision());
  if (findingsWritePath !== "dual") await syncFindingRecords();
}
function recordSecurityEvent(event) {
  const recorded = {
    ...event,
    id: `sec-${crypto13.randomUUID()}`,
    occurredAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  appState.securityEvents.push(recorded);
  if (securityEventLedger) appState.pendingSecurityEvents.push(structuredClone(recorded));
  if (appState.securityEvents.length > SECURITY_EVENT_RETENTION) {
    appState.securityEvents = appState.securityEvents.slice(-SECURITY_EVENT_RETENTION);
  }
}
async function appendPendingSecurityEvents() {
  if (!securityEventLedger || appState.pendingSecurityEvents.length === 0) return;
  const ledger = securityEventLedger;
  const flushedIds = await flushPendingEventIds(appState.pendingSecurityEvents, (events) => ledger.append(events));
  appState.pendingSecurityEvents = appState.pendingSecurityEvents.filter((event) => !flushedIds.has(event.id));
}
async function flushSecurityEvents() {
  if (!securityEventLedger) {
    await persistLocalState();
    return;
  }
  await appendPendingSecurityEvents();
}
function recordUserSecurityEvent(req, user, event) {
  recordSecurityEvent({
    ...event,
    actorUserId: user.id,
    actorName: user.fullName,
    actorRole: user.primaryRole,
    ipAddress: req.ip
  });
}
var SECURITY_EVENT_RETENTION, durableState;
var init_persistence = __esm({
  async "server/src/runtime/persistence.ts"() {
    "use strict";
    init_state();
    init_access_control();
    init_google_drive();
    init_google_drive_oauth_state();
    init_credentials();
    init_durable_state_coordinator();
    init_finding_support();
    init_session_store();
    await init_repositories();
    init_postgres_state();
    init_three_way_state_merge();
    init_idempotency_store();
    init_approval_assignment_history();
    init_outbox();
    init_security_event_queue();
    await init_ledgers();
    init_app_instance();
    await init_idempotency();
    await init_finding_storage();
    SECURITY_EVENT_RETENTION = 5e3;
  }
});

// server/src/routes/admin-campaigns.ts
import crypto14 from "node:crypto";
function registerAdminCampaignRoutes(app2) {
  app2.post("/api/v1/admin/campaigns", async (req, reply) => {
    const user = getCurrentUser(req);
    requireCatalogManager(user);
    const body = CreateAuditCampaignSchema.parse(req.body);
    const made = body.id ? appState.auditCampaigns.find((item) => item.id === body.id) : void 0;
    if (made) {
      if (made.createdByUserId !== user.id) throw new HttpProblem(409, "CAMPAIGN_ID_EXISTS", "Chuy\xEAn \u0111\u1EC1 n\xE0y \u0111\xE3 c\xF3", "T\u1EA1o l\u1EA1i chuy\xEAn \u0111\u1EC1 \u0111\u1EC3 l\u1EA5y m\xE3 m\u1EDBi.");
      return reply.code(200).send(made);
    }
    if (appState.auditCampaigns.some((item) => item.code.toLocaleLowerCase("vi-VN") === body.code.toLocaleLowerCase("vi-VN"))) {
      throw new HttpProblem(409, "CAMPAIGN_CODE_EXISTS", "M\xE3 chuy\xEAn \u0111\u1EC1 \u0111\xE3 t\u1ED3n t\u1EA1i", "H\xE3y s\u1EED d\u1EE5ng m\xE3 chuy\xEAn \u0111\u1EC1 kh\xE1c.");
    }
    if (!appState.appUsers.some((item) => item.id === body.leadUserId && item.isActive)) throw new HttpProblem(422, "CAMPAIGN_LEAD_INVALID", "Tr\u01B0\u1EDFng \u0111o\xE0n kh\xF4ng h\u1EE3p l\u1EC7", "T\xE0i kho\u1EA3n tr\u01B0\u1EDFng \u0111o\xE0n kh\xF4ng t\u1ED3n t\u1EA1i ho\u1EB7c \u0111\xE3 b\u1ECB kh\xF3a.");
    if (body.members.some((member) => !appState.appUsers.some((item) => item.id === member.userId && item.isActive))) throw new HttpProblem(422, "CAMPAIGN_MEMBER_INVALID", "Th\xE0nh vi\xEAn kh\xF4ng h\u1EE3p l\u1EC7", "Danh s\xE1ch c\xF3 t\xE0i kho\u1EA3n kh\xF4ng t\u1ED3n t\u1EA1i ho\u1EB7c \u0111\xE3 b\u1ECB kh\xF3a.");
    if (body.reportChannelIds.some((id) => !appState.reportChannels.some((channel) => channel.id === id && channel.isActive))) throw new HttpProblem(422, "CAMPAIGN_CHANNEL_INVALID", "Lo\u1EA1i b\xE1o c\xE1o kh\xF4ng h\u1EE3p l\u1EC7", "Danh s\xE1ch c\xF3 lo\u1EA1i b\xE1o c\xE1o kh\xF4ng ho\u1EA1t \u0111\u1ED9ng.");
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const campaign = {
      ...body,
      id: body.id ?? `campaign-${crypto14.randomUUID()}`,
      status: "DRAFT",
      driveProvisionStatus: "NOT_CONFIGURED",
      version: 1,
      createdByUserId: user.id,
      createdAt: now,
      updatedAt: now
    };
    appState.auditCampaigns.push(campaign);
    await persistLocalState();
    return reply.code(201).send(campaign);
  });
  app2.patch("/api/v1/admin/campaigns/:id", async (req) => {
    const user = getCurrentUser(req);
    requireCatalogManager(user);
    const body = UpdateAuditCampaignSchema.parse(req.body);
    const idempotency = req.headers["idempotency-key"] ? await idempotencyContext(req, user, body) : void 0;
    if (idempotency?.replay) return idempotency.replay;
    const index = appState.auditCampaigns.findIndex((item) => item.id === req.params.id);
    if (index < 0) throw new HttpProblem(404, "CAMPAIGN_NOT_FOUND", "Kh\xF4ng t\xECm th\u1EA5y chuy\xEAn \u0111\u1EC1", "Chuy\xEAn \u0111\u1EC1 kh\xF4ng t\u1ED3n t\u1EA1i.");
    const current = appState.auditCampaigns[index];
    if (current.version !== body.expectedVersion) throw new HttpProblem(409, "CAMPAIGN_VERSION_CONFLICT", "Chuy\xEAn \u0111\u1EC1 \u0111\xE3 thay \u0111\u1ED5i", "H\xE3y t\u1EA3i l\u1EA1i d\u1EEF li\u1EC7u tr\u01B0\u1EDBc khi l\u01B0u.");
    if (body.status) {
      try {
        validateCampaignTransition(current.status, body.status);
      } catch {
        throw new HttpProblem(409, "CAMPAIGN_TRANSITION_INVALID", "Kh\xF4ng th\u1EC3 \u0111\u1ED5i tr\u1EA1ng th\xE1i", "Chuy\xEAn \u0111\u1EC1 ph\u1EA3i \u0111\xF3ng tr\u01B0\u1EDBc khi l\u01B0u tr\u1EEF.");
      }
    }
    const { expectedVersion: _expectedVersion, ...changes } = body;
    const next = { ...current, ...changes, version: current.version + 1, updatedAt: (/* @__PURE__ */ new Date()).toISOString() };
    appState.auditCampaigns[index] = next;
    await persistLocalState(idempotency ? { completeIdempotency: { context: idempotency, response: next } } : {});
    return next;
  });
  app2.delete("/api/v1/admin/campaigns/:id", async (req, reply) => {
    requireCatalogManager(getCurrentUser(req));
    const index = appState.auditCampaigns.findIndex((item) => item.id === req.params.id);
    if (index < 0) throw new HttpProblem(404, "CAMPAIGN_NOT_FOUND", "Kh\xF4ng t\xECm th\u1EA5y chuy\xEAn \u0111\u1EC1", "Chuy\xEAn \u0111\u1EC1 kh\xF4ng t\u1ED3n t\u1EA1i.");
    const campaign = appState.auditCampaigns[index];
    if (campaign.status !== "DRAFT") {
      throw new HttpProblem(409, "CAMPAIGN_DELETE_REQUIRES_DRAFT", "Ch\u01B0a th\u1EC3 x\xF3a chuy\xEAn \u0111\u1EC1", "Ch\u1EC9 c\xF3 th\u1EC3 x\xF3a chuy\xEAn \u0111\u1EC1 \u1EDF tr\u1EA1ng th\xE1i nh\xE1p. H\xE3y \u0111\xF3ng v\xE0 l\u01B0u tr\u1EEF chuy\xEAn \u0111\u1EC1 \u0111\xE3 v\u1EADn h\xE0nh.");
    }
    if (findingStore.anyForCampaign(campaign.id)) {
      throw new HttpProblem(409, "CAMPAIGN_HAS_FINDINGS", "Ch\u01B0a th\u1EC3 x\xF3a chuy\xEAn \u0111\u1EC1", "Chuy\xEAn \u0111\u1EC1 \u0111\xE3 c\xF3 h\u1ED3 s\u01A1 li\xEAn quan n\xEAn kh\xF4ng \u0111\u01B0\u1EE3c x\xF3a \u0111\u1EC3 b\u1EA3o to\xE0n l\u1ECBch s\u1EED.");
    }
    appState.auditCampaigns.splice(index, 1);
    await persistLocalState();
    return reply.code(204).send();
  });
  app2.post("/api/v1/admin/campaigns/import-draft", async (req, reply) => {
    requireCatalogManager(getCurrentUser(req));
    const data = await req.file();
    if (!data) throw new HttpProblem(422, "CAMPAIGN_IMPORT_FILE_REQUIRED", "Thi\u1EBFu t\u1EC7p chuy\xEAn \u0111\u1EC1", "H\xE3y t\u1EA3i l\xEAn m\u1ED9t t\u1EC7p DOCX, PDF ho\u1EB7c Excel.");
    const buffer = await data.toBuffer();
    try {
      return reply.send(await extractCampaignImportDraft(data.filename, buffer));
    } catch (error) {
      if (error instanceof CampaignDocumentImportError) {
        throw new HttpProblem(422, "CAMPAIGN_IMPORT_UNREADABLE", "Kh\xF4ng th\u1EC3 b\xF3c t\xE1ch t\u1EC7p chuy\xEAn \u0111\u1EC1", error.message);
      }
      throw error;
    }
  });
  app2.post("/api/v1/admin/campaigns/:id/provision-drive", async (req) => {
    const user = getCurrentUser(req);
    requireAdmin(user);
    const index = appState.auditCampaigns.findIndex((item) => item.id === req.params.id);
    if (index < 0) throw new HttpProblem(404, "CAMPAIGN_NOT_FOUND", "Kh\xF4ng t\xECm th\u1EA5y chuy\xEAn \u0111\u1EC1", "Chuy\xEAn \u0111\u1EC1 kh\xF4ng t\u1ED3n t\u1EA1i.");
    if (!appsScriptDriveGateway.isConfigured()) {
      throw new HttpProblem(503, "DRIVE_NOT_CONFIGURED", "Google Drive ch\u01B0a \u0111\u01B0\u1EE3c c\u1EA5u h\xECnh", "Qu\u1EA3n tr\u1ECB vi\xEAn c\u1EA7n khai b\xE1o URL Apps Script v\xE0 kh\xF3a b\xED m\u1EADt tr\u01B0\u1EDBc khi t\u1EA1o kho d\u1EEF li\u1EC7u.");
    }
    const campaign = appState.auditCampaigns[index];
    const aclByEmail = /* @__PURE__ */ new Map();
    const grant = (candidate, access) => {
      const email = (candidate.googleWorkspaceEmail ?? candidate.email).trim().toLowerCase();
      if (!email) return;
      const current = aclByEmail.get(email);
      if (current !== "WRITER") aclByEmail.set(email, access);
    };
    for (const member of campaign.members) {
      const candidate = appState.appUsers.find((item) => item.id === member.userId && item.isActive);
      if (candidate) grant(candidate, "WRITER");
    }
    for (const candidate of appState.appUsers.filter((item) => item.isActive && item.branchCode && campaign.branchCodes.includes(item.branchCode))) {
      grant(candidate, candidate.roles.includes("BRANCH_INPUT") ? "WRITER" : "READER");
    }
    for (const candidate of appState.appUsers.filter((item) => item.isActive && item.roles.includes("ADMIN"))) grant(candidate, "WRITER");
    appState.auditCampaigns[index] = {
      ...campaign,
      driveProvisionStatus: "PROVISIONING",
      driveLastError: void 0,
      version: campaign.version + 1,
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    };
    await persistLocalState();
    try {
      const provisioned = await appsScriptDriveGateway.execute("PROVISION_CAMPAIGN", {
        campaignId: campaign.id,
        campaignCode: campaign.code,
        campaignName: campaign.name,
        decisionNo: campaign.decisionNo
      });
      if (!provisioned.data.folderId || !provisioned.data.folderUrl) {
        throw new HttpProblem(502, "DRIVE_FOLDER_RESPONSE_INVALID", "Kh\xF4ng th\u1EC3 t\u1EA1o kho Google Drive", "Apps Script kh\xF4ng tr\u1EA3 v\u1EC1 ID th\u01B0 m\u1EE5c chuy\xEAn \u0111\u1EC1.");
      }
      await appsScriptDriveGateway.execute("SYNC_CAMPAIGN_ACL", {
        campaignId: campaign.id,
        campaignFolderId: provisioned.data.folderId,
        members: [...aclByEmail.entries()].map(([email, access]) => ({ email, access }))
      });
      appState.auditCampaigns[index] = {
        ...appState.auditCampaigns[index],
        driveRootFolderId: provisioned.data.folderId,
        driveRootUrl: provisioned.data.folderUrl,
        driveProvisionStatus: "READY",
        driveLastError: void 0,
        version: appState.auditCampaigns[index].version + 1,
        updatedAt: (/* @__PURE__ */ new Date()).toISOString()
      };
      await persistLocalState();
      return appState.auditCampaigns[index];
    } catch (error) {
      appState.auditCampaigns[index] = {
        ...appState.auditCampaigns[index],
        driveProvisionStatus: "FAILED",
        driveLastError: error instanceof Error ? error.message : "Kh\xF4ng th\u1EC3 t\u1EA1o kho d\u1EEF li\u1EC7u.",
        version: appState.auditCampaigns[index].version + 1,
        updatedAt: (/* @__PURE__ */ new Date()).toISOString()
      };
      await persistLocalState();
      throw error;
    }
  });
}
var init_admin_campaigns = __esm({
  async "server/src/routes/admin-campaigns.ts"() {
    "use strict";
    init_access();
    init_contracts();
    init_state();
    init_problem();
    init_campaign_service();
    init_campaign_document_import();
    init_access_control();
    init_apps_script_drive();
    await init_persistence();
    await init_idempotency();
    init_finding_store();
  }
});

// server/src/runtime/report-channels.ts
function normalizedSlaConfig(config) {
  const fallback = defaultSlaConfig();
  return {
    defaultDays: wholeNumberAtLeast(config?.defaultDays, 1) ?? fallback.defaultDays,
    highRiskDays: wholeNumberAtLeast(config?.highRiskDays, 1) ?? fallback.highRiskDays,
    mediumRiskDays: wholeNumberAtLeast(config?.mediumRiskDays, 1) ?? fallback.mediumRiskDays,
    lowRiskDays: wholeNumberAtLeast(config?.lowRiskDays, 1) ?? fallback.lowRiskDays,
    escalationAfterDaysOverdue: wholeNumberAtLeast(config?.escalationAfterDaysOverdue, 0) ?? fallback.escalationAfterDaysOverdue,
    reminderDaysBefore: Array.isArray(config?.reminderDaysBefore) && config.reminderDaysBefore.every((day) => Number.isInteger(day) && day >= 0) ? config.reminderDaysBefore : fallback.reminderDaysBefore,
    businessDaysOnly: config?.businessDaysOnly === true,
    holidayDates: Array.isArray(config?.holidayDates) ? [...new Set(config.holidayDates.filter((date) => {
      try {
        calendarDate(date);
        return true;
      } catch {
        return false;
      }
    }))].sort() : fallback.holidayDates
  };
}
function defaultSchemaConfig(channelCode = "report_type") {
  return {
    tableName: channelCode.toLowerCase(),
    fields: [],
    excelHeaderRowIndex: 1,
    dataStartRowIndex: 2,
    formTemplate: {
      name: "M\u1EABu nh\u1EADp b\xE1o c\xE1o",
      source: "MANUAL",
      presentationMode: "CASE_REVIEW",
      allowEvidenceAttachments: true,
      blocks: [{ id: "section_default", type: "SECTION", title: "Th\xF4ng tin b\xE1o c\xE1o", width: "FULL" }]
    }
  };
}
function defaultWorkflowConfig(channelId = "", workflowType = "TWO_TIER") {
  const branchStage = {
    stageId: "branch-remediation",
    stageName: "Chi nh\xE1nh kh\u1EAFc ph\u1EE5c",
    statusCode: "PENDING",
    allowedRoles: ["BRANCH_INPUT"],
    availableButtons: []
  };
  const branchControlStage = {
    stageId: "branch-control",
    stageName: "Ki\u1EC3m so\xE1t chi nh\xE1nh",
    statusCode: "SUBMITTED_BRANCH",
    allowedRoles: ["BRANCH_CONTROLLER"],
    availableButtons: []
  };
  const headOfficeStage = {
    stageId: "head-office-approval",
    stageName: "Ph\xEA duy\u1EC7t HT",
    statusCode: "SUBMITTED_INTERNAL",
    allowedRoles: ["INTERNAL_APPROVER", "SUPERVISOR"],
    availableButtons: []
  };
  const branchLeaderStage = {
    stageId: "branch-leader",
    stageName: "L\xE3nh \u0111\u1EA1o chi nh\xE1nh",
    statusCode: "SUBMITTED_BRANCH_LEADER",
    allowedRoles: ["BRANCH_LEADER"],
    availableButtons: []
  };
  return {
    id: `workflow-${channelId || "draft"}`,
    channelId,
    workflowType,
    stages: workflowType === "ONE_TIER" ? [branchStage, headOfficeStage] : workflowType === "THREE_TIER" ? [branchStage, branchControlStage, branchLeaderStage, headOfficeStage] : [branchStage, branchControlStage, headOfficeStage]
  };
}
function defaultIntegrationConfig() {
  return {
    googleSheets: {
      enabled: false,
      sheetName: "AuditBGS",
      syncMode: "APPEND"
    },
    email: {
      enabled: false,
      sendOnSubmission: true,
      sendBeforeDeadline: true,
      sendWhenOverdue: true,
      sendTime: "08:00",
      recipientRoles: ["INTERNAL_APPROVER"],
      additionalRecipients: [],
      subjectTemplate: "[Audit BGS] {{reportName}} - {{status}}"
    }
  };
}
function normalizedReportChannel(channel) {
  const configVersion = Number.isInteger(channel.configVersion) && channel.configVersion > 0 ? channel.configVersion : 1;
  const currentVersionId = channel.currentVersionId || `${channel.id}-v${configVersion}`;
  const workflowType = channel.workflowConfig?.workflowType === "ONE_TIER" ? "ONE_TIER" : channel.workflowConfig?.workflowType === "THREE_TIER" ? "THREE_TIER" : "TWO_TIER";
  return {
    ...channel,
    configVersion,
    currentVersionId,
    schemaConfig: channel.schemaConfig ?? defaultSchemaConfig(channel.code),
    workflowConfig: channel.workflowConfig ? { ...channel.workflowConfig, id: `${currentVersionId}-workflow`, channelId: channel.id, workflowType } : { ...defaultWorkflowConfig(channel.id, workflowType), id: `${currentVersionId}-workflow` },
    slaConfig: normalizedSlaConfig(channel.slaConfig),
    integrationConfig: channel.integrationConfig ?? defaultIntegrationConfig()
  };
}
function normalizedReportCatalogConfiguration() {
  const configuredFields = new Map(appState.reportCatalogConfiguration.fields.map((field) => [field.key, field]));
  const configuredMetrics = new Map(appState.reportCatalogConfiguration.metrics.map((metric) => [metric.key, metric]));
  return {
    ...appState.reportCatalogConfiguration,
    fields: REPORT_FIELD_CATALOG.map((base, index) => {
      const configured = configuredFields.get(base.key);
      return {
        ...base,
        label: configured?.label || base.label,
        isActive: configured?.isActive ?? true,
        filterable: (configured?.isActive ?? true) && (configured?.filterable ?? DEFAULT_REPORT_FILTER_FIELDS.has(base.key)),
        groupable: base.groupable && (configured?.groupable ?? base.groupable),
        exportable: base.exportable && (configured?.exportable ?? base.exportable),
        defaultExport: configured?.defaultExport ?? DEFAULT_REPORT_EXPORT_FIELDS.has(base.key),
        sortOrder: configured?.sortOrder ?? index,
        hiddenForRoles: configured?.hiddenForRoles ?? []
      };
    }).sort((left, right) => left.sortOrder - right.sortOrder || left.label.localeCompare(right.label, "vi-VN")),
    metrics: REPORT_METRIC_CATALOG.map((base, index) => {
      const configured = configuredMetrics.get(base.key);
      return {
        ...base,
        label: configured?.label || base.label,
        isActive: configured?.isActive ?? DEFAULT_REPORT_METRICS.has(base.key),
        sortOrder: configured?.sortOrder ?? index,
        hiddenForRoles: configured?.hiddenForRoles ?? []
      };
    }).sort((left, right) => left.sortOrder - right.sortOrder || left.label.localeCompare(right.label, "vi-VN"))
  };
}
var wholeNumberAtLeast;
var init_report_channels = __esm({
  "server/src/runtime/report-channels.ts"() {
    "use strict";
    init_contracts();
    init_state();
    init_sla_worker();
    wholeNumberAtLeast = (value, minimum) => Number.isInteger(value) && value >= minimum ? value : void 0;
  }
});

// server/src/routes/admin-channels.ts
import crypto15 from "node:crypto";
function registerAdminChannelRoutes(app2) {
  app2.get("/api/v1/admin/channels", async (req) => {
    requireCatalogManager(getCurrentUser(req));
    return appState.reportChannels;
  });
  app2.post("/api/v1/admin/channels", async (req) => {
    const user = getCurrentUser(req);
    requireCatalogManager(user);
    const id = `chan-${crypto15.randomUUID()}`;
    const payload = req.body ?? {};
    const body = CreateReportChannelSchema.parse({
      ...payload,
      description: payload.description ?? "",
      category: payload.category ?? "REGULAR_AUDIT",
      icon: payload.icon ?? "FileSpreadsheet",
      badgeColor: payload.badgeColor ?? "teal",
      inputMethods: payload.inputMethods ?? ["EXCEL_IMPORT", "WEB_FORM"],
      issuingDepartment: payload.issuingDepartment ?? "Ban Ki\u1EC3m to\xE1n N\u1ED9i b\u1ED9",
      isActive: payload.isActive ?? true,
      schemaConfig: payload.schemaConfig ?? defaultSchemaConfig(typeof payload.code === "string" ? payload.code : void 0),
      workflowConfig: payload.workflowConfig ?? defaultWorkflowConfig(id),
      slaConfig: payload.slaConfig ?? defaultSlaConfig(),
      integrationConfig: payload.integrationConfig ?? defaultIntegrationConfig()
    });
    if (appState.reportChannels.some((channel) => channel.code.toUpperCase() === body.code.toUpperCase())) {
      throw new HttpProblem(409, "REPORT_TYPE_CODE_EXISTS", "M\xE3 lo\u1EA1i b\xE1o c\xE1o \u0111\xE3 t\u1ED3n t\u1EA1i", "H\xE3y ch\u1ECDn m\xE3 lo\u1EA1i b\xE1o c\xE1o kh\xE1c.");
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const currentVersionId = `${id}-v1`;
    const newChan = {
      ...body,
      id,
      code: body.code.toUpperCase(),
      configVersion: 1,
      currentVersionId,
      workflowConfig: { ...body.workflowConfig, id: `${currentVersionId}-workflow`, channelId: id },
      createdAt: now,
      updatedAt: now
    };
    appState.reportChannels.push(newChan);
    appState.reportChannelVersions.push({
      id: currentVersionId,
      channelId: id,
      versionNumber: 1,
      snapshot: structuredClone(newChan),
      createdByUserId: user.id,
      createdAt: now
    });
    await persistLocalState();
    return newChan;
  });
  app2.patch("/api/v1/admin/channels/:id", async (req) => {
    const user = getCurrentUser(req);
    requireCatalogManager(user);
    const index = appState.reportChannels.findIndex((channel) => channel.id === req.params.id);
    if (index < 0) throw new HttpProblem(404, "REPORT_TYPE_NOT_FOUND", "Kh\xF4ng t\xECm th\u1EA5y lo\u1EA1i b\xE1o c\xE1o", "Lo\u1EA1i b\xE1o c\xE1o kh\xF4ng t\u1ED3n t\u1EA1i.");
    const body = UpdateReportChannelSchema.parse(req.body);
    if (body.code && appState.reportChannels.some((channel) => channel.id !== req.params.id && channel.code.toUpperCase() === body.code.toUpperCase())) {
      throw new HttpProblem(409, "REPORT_TYPE_CODE_EXISTS", "M\xE3 lo\u1EA1i b\xE1o c\xE1o \u0111\xE3 t\u1ED3n t\u1EA1i", "H\xE3y ch\u1ECDn m\xE3 lo\u1EA1i b\xE1o c\xE1o kh\xE1c.");
    }
    const current = appState.reportChannels[index];
    const configVersion = current.configVersion + 1;
    const currentVersionId = `${current.id}-v${configVersion}`;
    const updated = normalizedReportChannel({
      ...current,
      ...body,
      code: (body.code ?? current.code).toUpperCase(),
      configVersion,
      currentVersionId,
      workflowConfig: body.workflowConfig ? { ...body.workflowConfig, id: `${currentVersionId}-workflow`, channelId: current.id } : { ...current.workflowConfig, id: `${currentVersionId}-workflow`, channelId: current.id },
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    });
    appState.reportChannels[index] = updated;
    appState.reportChannelVersions.push({
      id: currentVersionId,
      channelId: current.id,
      versionNumber: configVersion,
      snapshot: structuredClone(updated),
      createdByUserId: user.id,
      createdAt: updated.updatedAt
    });
    await persistLocalState();
    return updated;
  });
  app2.get("/api/v1/admin/channels/:id/versions", async (req) => {
    requireCatalogManager(getCurrentUser(req));
    if (!appState.reportChannels.some((channel) => channel.id === req.params.id)) {
      throw new HttpProblem(404, "REPORT_TYPE_NOT_FOUND", "Kh\xF4ng t\xECm th\u1EA5y lo\u1EA1i b\xE1o c\xE1o", "Lo\u1EA1i b\xE1o c\xE1o kh\xF4ng t\u1ED3n t\u1EA1i.");
    }
    return appState.reportChannelVersions.filter((version) => version.channelId === req.params.id).sort((left, right) => right.versionNumber - left.versionNumber);
  });
  app2.get("/api/v1/admin/channels/:id/integration-readiness", async (req) => {
    requireCatalogManager(getCurrentUser(req));
    const channel = appState.reportChannels.find((item) => item.id === req.params.id);
    if (!channel) throw new HttpProblem(404, "REPORT_TYPE_NOT_FOUND", "Kh\xF4ng t\xECm th\u1EA5y lo\u1EA1i b\xE1o c\xE1o", "Lo\u1EA1i b\xE1o c\xE1o kh\xF4ng t\u1ED3n t\u1EA1i.");
    const googleStatus = channel.integrationConfig?.googleSheets.enabled ? await googleDriveService.getReportSpreadsheetStatus() : { ready: true, message: "\u0110ang t\u1EAFt." };
    const smtpReady = Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASSWORD && process.env.EMAIL_FROM);
    return {
      googleSheets: {
        configured: googleStatus.ready,
        message: googleStatus.message
      },
      email: {
        configured: !channel.integrationConfig?.email.enabled || smtpReady,
        message: channel.integrationConfig?.email.enabled && !smtpReady ? "Thi\u1EBFu SMTP_HOST, SMTP_USER, SMTP_PASSWORD ho\u1EB7c EMAIL_FROM tr\xEAn m\xE1y ch\u1EE7." : channel.integrationConfig?.email.enabled ? "M\xE1y ch\u1EE7 \u0111\xE3 c\xF3 c\u1EA5u h\xECnh SMTP." : "\u0110ang t\u1EAFt."
      }
    };
  });
  app2.delete("/api/v1/admin/channels/:id", async (req, reply) => {
    requireCatalogManager(getCurrentUser(req));
    const index = appState.reportChannels.findIndex((channel) => channel.id === req.params.id);
    if (index < 0) throw new HttpProblem(404, "REPORT_TYPE_NOT_FOUND", "Kh\xF4ng t\xECm th\u1EA5y lo\u1EA1i b\xE1o c\xE1o", "Lo\u1EA1i b\xE1o c\xE1o kh\xF4ng t\u1ED3n t\u1EA1i.");
    if (findingStore.anyForChannel(req.params.id)) {
      throw new HttpProblem(409, "REPORT_TYPE_IN_USE", "Kh\xF4ng th\u1EC3 x\xF3a lo\u1EA1i b\xE1o c\xE1o \u0111ang c\xF3 d\u1EEF li\u1EC7u", "H\xE3y chuy\u1EC3n lo\u1EA1i b\xE1o c\xE1o sang tr\u1EA1ng th\xE1i t\u1EA1m ng\u1EEBng \u0111\u1EC3 gi\u1EEF nguy\xEAn l\u1ECBch s\u1EED h\u1ED3 s\u01A1.");
    }
    appState.reportChannels.splice(index, 1);
    appState.reportChannelVersions = appState.reportChannelVersions.filter((version) => version.channelId !== req.params.id);
    await persistLocalState();
    return reply.code(204).send();
  });
  app2.get("/api/v1/admin/report-catalog", async (req) => {
    requireAdmin(getCurrentUser(req));
    return normalizedReportCatalogConfiguration();
  });
  app2.put("/api/v1/admin/report-catalog", async (req) => {
    const user = getCurrentUser(req);
    requireAdmin(user);
    const body = UpdateReportCatalogConfigurationSchema.parse(req.body);
    if (body.expectedVersion !== appState.reportCatalogConfiguration.version) {
      throw new HttpProblem(409, "REPORT_CATALOG_VERSION_CONFLICT", "C\u1EA5u h\xECnh \u0111\xE3 thay \u0111\u1ED5i", "H\xE3y t\u1EA3i l\u1EA1i c\u1EA5u h\xECnh m\u1EDBi nh\u1EA5t tr\u01B0\u1EDBc khi l\u01B0u.");
    }
    const baseFields = new Map(REPORT_FIELD_CATALOG.map((field) => [field.key, field]));
    const baseMetrics = new Map(REPORT_METRIC_CATALOG.map((metric) => [metric.key, metric]));
    appState.reportCatalogConfiguration = {
      version: appState.reportCatalogConfiguration.version + 1,
      updatedAt: (/* @__PURE__ */ new Date()).toISOString(),
      updatedByUserId: user.id,
      fields: body.fields.map((field) => ({ ...baseFields.get(field.key), ...field })),
      metrics: body.metrics.map((metric) => ({ ...baseMetrics.get(metric.key), ...metric }))
    };
    await persistLocalState();
    return normalizedReportCatalogConfiguration();
  });
}
var init_admin_channels = __esm({
  async "server/src/routes/admin-channels.ts"() {
    "use strict";
    init_access();
    init_state();
    init_contracts();
    init_problem();
    init_google_drive();
    init_access_control();
    init_report_channels();
    await init_persistence();
    init_finding_store();
  }
});

// shared/date-format.ts
function partsOf(value) {
  if (value === null || value === void 0) return null;
  if (value instanceof Date) {
    const parts2 = partsOfInstant(value.getTime());
    return parts2 && { ...parts2, timeKnown: true };
  }
  if (typeof value === "number") {
    const parts2 = partsOfInstant(value);
    return parts2 && { ...parts2, timeKnown: true };
  }
  const text = value.trim();
  if (!text) return null;
  const dateOnly = DATE_ONLY.exec(text);
  if (dateOnly) {
    const [year, month, day] = [Number(dateOnly[1]), Number(dateOnly[2]), Number(dateOnly[3])];
    return isCalendarDate(year, month, day) ? { year, month, day, hour: 0, minute: 0, second: 0, timeKnown: false } : null;
  }
  const display = DISPLAY_DATE.exec(text);
  if (display) {
    const [day, month, year] = [Number(display[1]), Number(display[2]), Number(display[3])];
    return isCalendarDate(year, month, day) ? { year, month, day, hour: 0, minute: 0, second: 0, timeKnown: false } : null;
  }
  const local = LOCAL_DATE_TIME.exec(text);
  if (local) {
    const parts2 = {
      year: Number(local[1]),
      month: Number(local[2]),
      day: Number(local[3]),
      hour: Number(local[4]),
      minute: Number(local[5]),
      second: Number(local[6] ?? 0)
    };
    return isCalendarDate(parts2.year, parts2.month, parts2.day) ? { ...parts2, timeKnown: true } : null;
  }
  const parsed = Date.parse(text);
  if (Number.isNaN(parsed)) return null;
  const parts = partsOfInstant(parsed);
  return parts && { ...parts, timeKnown: true };
}
function formatDate(value, fallback = "") {
  const parts = partsOf(value);
  if (parts) return dateText(parts);
  if (typeof value === "string" && value.trim()) return value.trim();
  return fallback;
}
function formatDateTime(value, options = {}) {
  const parts = partsOf(value);
  if (!parts) return typeof value === "string" && value.trim() ? value.trim() : options.fallback ?? "";
  if (!parts.timeKnown) return dateText(parts);
  const clock = `${pad(parts.hour)}:${pad(parts.minute)}${options.seconds ? `:${pad(parts.second)}` : ""}`;
  return `${dateText(parts)} ${clock}`;
}
function formatFilterBound(value) {
  if (value === null || value === void 0 || value === "" || value === "1900-01-01" || value === "2999-12-31") return "...";
  return formatDate(value);
}
function fileNameDate(now = /* @__PURE__ */ new Date()) {
  const parts = partsOfInstant(now.getTime());
  return parts ? `${pad(parts.day)}-${pad(parts.month)}-${parts.year}` : "";
}
var VIETNAM_OFFSET_MS, DATE_ONLY, LOCAL_DATE_TIME, DISPLAY_DATE, pad, isCalendarDate, partsOfInstant, dateText;
var init_date_format = __esm({
  "shared/date-format.ts"() {
    "use strict";
    VIETNAM_OFFSET_MS = 7 * 60 * 60 * 1e3;
    DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
    LOCAL_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/;
    DISPLAY_DATE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;
    pad = (value) => String(value).padStart(2, "0");
    isCalendarDate = (year, month, day) => {
      if (year < 1900 || year > 2999 || month < 1 || month > 12 || day < 1) return false;
      return day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
    };
    partsOfInstant = (milliseconds) => {
      if (!Number.isFinite(milliseconds)) return null;
      const shifted = new Date(milliseconds + VIETNAM_OFFSET_MS);
      if (Number.isNaN(shifted.getTime())) return null;
      return {
        year: shifted.getUTCFullYear(),
        month: shifted.getUTCMonth() + 1,
        day: shifted.getUTCDate(),
        hour: shifted.getUTCHours(),
        minute: shifted.getUTCMinutes(),
        second: shifted.getUTCSeconds()
      };
    };
    dateText = (parts) => `${pad(parts.day)}/${pad(parts.month)}/${parts.year}`;
  }
});

// server/src/runtime/config.ts
var DEMO_SEED_ENABLED;
var init_config = __esm({
  "server/src/runtime/config.ts"() {
    "use strict";
    DEMO_SEED_ENABLED = process.env.NODE_ENV === "production" ? false : process.env.SEED_DEMO_DATA !== "false";
  }
});

// server/src/runtime/audit-log.ts
function getAuditLogEntries() {
  const findingById = new Map(findingStore.scanAll().map((finding) => [finding.id, finding]));
  return appState.workflowEvents.map((event) => {
    const finding = findingById.get(event.findingId);
    return {
      id: event.id,
      timestamp: event.createdAt,
      eventType: event.command,
      actorName: event.actorName,
      actorRole: event.actorRole,
      targetEntity: finding ? `CIF ${finding.cif} (${finding.errorCode})` : `H\u1ED3 s\u01A1 ${event.findingId}`,
      details: event.rejectionReason || event.notes || `${event.fromStatus} \u2192 ${event.toStatus}`,
      findingId: event.findingId,
      cif: finding?.cif ?? "",
      errorCode: finding?.errorCode ?? "",
      branchCode: finding?.branchCode ?? ""
    };
  }).concat(appState.securityEvents.map((event) => ({
    id: event.id,
    timestamp: event.occurredAt,
    eventType: event.type,
    actorName: event.actorName ?? event.subject ?? "Kh\xF4ng x\xE1c \u0111\u1ECBnh",
    actorRole: event.actorRole ?? "",
    targetEntity: event.subject ?? "H\u1EC7 th\u1ED1ng",
    details: event.ipAddress ? `${event.detail} (IP ${event.ipAddress})` : event.detail,
    findingId: "",
    cif: "",
    errorCode: "",
    branchCode: ""
  }))).sort((left, right) => right.timestamp.localeCompare(left.timestamp));
}
function filterAuditLogEntries(entries, query) {
  const keyword = query?.trim().toLocaleLowerCase("vi");
  if (!keyword) return entries;
  return entries.filter((entry) => [
    entry.eventType,
    entry.actorName,
    entry.actorRole,
    entry.targetEntity,
    entry.details,
    entry.cif,
    entry.errorCode,
    entry.branchCode
  ].some((value) => value.toLocaleLowerCase("vi").includes(keyword)));
}
function paginateAuditLogEntries(page, limit, query) {
  const filtered = filterAuditLogEntries(getAuditLogEntries(), query);
  const offset = (page - 1) * limit;
  const items = filtered.slice(offset, offset + limit);
  return {
    items,
    total: filtered.length,
    page,
    limit,
    hasMore: offset + items.length < filtered.length
  };
}
function auditCsvCell(value) {
  return `"${value.replaceAll('"', '""')}"`;
}
function canClearTestAuditEvents() {
  return DEMO_SEED_ENABLED && process.env.NODE_ENV !== "production" && process.env.DATA_STORE_MODE !== "postgres";
}
var init_audit_log = __esm({
  "server/src/runtime/audit-log.ts"() {
    "use strict";
    init_state();
    init_config();
    init_finding_store();
  }
});

// server/src/routes/admin-audit.ts
function registerAdminAuditRoutes(app2) {
  app2.get("/api/v1/admin/audit-events", async (req) => {
    requireAdmin(getCurrentUser(req));
    const { page, limit } = PaginationQuerySchema.parse(req.query);
    return paginateAuditLogEntries(page, limit, req.query.query);
  });
  app2.get("/api/v1/admin/audit-events/export", async (req, reply) => {
    requireAdmin(getCurrentUser(req));
    const rows = filterAuditLogEntries(getAuditLogEntries(), req.query.query).map((entry) => [
      formatDateTime(entry.timestamp, { seconds: true }),
      entry.eventType,
      entry.actorName,
      entry.actorRole,
      entry.targetEntity,
      entry.details,
      entry.cif,
      entry.errorCode,
      entry.branchCode
    ].map(auditCsvCell).join(","));
    const csv = [
      "Th\u1EDDi gian,S\u1EF1 ki\u1EC7n,Ng\u01B0\u1EDDi thao t\xE1c,Vai tr\xF2,\u0110\u1ED1i t\u01B0\u1EE3ng,Chi ti\u1EBFt,CIF,M\xE3 l\u1ED7i,M\xE3 chi nh\xE1nh",
      ...rows
    ].join("\n");
    const date = fileNameDate();
    return reply.type("text/csv; charset=utf-8").header("Content-Disposition", `attachment; filename="nhat-ky-xu-ly-${date}.csv"`).send(`\uFEFF${csv}`);
  });
  app2.delete("/api/v1/admin/audit-events", async (req) => {
    requireAdmin(getCurrentUser(req));
    if (!canClearTestAuditEvents()) {
      throw new HttpProblem(
        409,
        "AUDIT_LOG_CLEAR_FORBIDDEN",
        "Kh\xF4ng th\u1EC3 x\xF3a nh\u1EADt k\xFD v\u1EADn h\xE0nh",
        "Ch\u1EC9 m\xF4i tr\u01B0\u1EDDng local/test c\xF3 d\u1EEF li\u1EC7u th\u1EED nghi\u1EC7m m\u1EDBi cho ph\xE9p x\xF3a nh\u1EADt k\xFD."
      );
    }
    const cleared = appState.workflowEvents.length + appState.securityEvents.length;
    appState.workflowEvents = [];
    appState.securityEvents = [];
    await persistLocalState();
    return { cleared };
  });
  app2.get("/api/v1/admin/operational-metrics", async (req) => {
    requireAdmin(getCurrentUser(req));
    const durations = requestMeasurements.map((item) => item.durationMs);
    const statusCount = (predicate) => requestMeasurements.filter((item) => predicate(item.statusCode)).length;
    let outbox = { durable: false };
    try {
      const dataStoreStatus = await stateRepository.getStatus();
      const outboxStore = postgresOutbox;
      const durablePostgresOutbox = outboxStore && dataStoreStatus.mode === "postgres" && dataStoreStatus.durable && dataStoreStatus.ready;
      if (durablePostgresOutbox) outbox = { durable: true, ...await outboxStore.metrics() };
    } catch (error) {
      app2.log.warn({ err: error }, "Kh\xF4ng l\u1EA5y \u0111\u01B0\u1EE3c ch\u1EC9 s\u1ED1 outbox; tr\u1EA3 v\u1EC1 metrics l\xF5i.");
    }
    return {
      windowSize: requestMeasurements.length,
      latencyMs: { p50: percentile(durations, 0.5), p95: percentile(durations, 0.95) },
      statusCounts: {
        conflict409: statusCount((statusCode) => statusCode === 409),
        throttled429: statusCount((statusCode) => statusCode === 429),
        serverError5xx: statusCount((statusCode) => statusCode >= 500)
      },
      outbox,
      sla: { lastSuccessfulRunAt: appState.lastSuccessfulSlaRunAt }
    };
  });
}
var init_admin_audit = __esm({
  async "server/src/routes/admin-audit.ts"() {
    "use strict";
    init_access_control();
    init_access();
    init_contracts();
    init_date_format();
    init_problem();
    init_state();
    await init_repositories();
    init_audit_log();
    init_metrics();
    await init_persistence();
  }
});

// server/src/runtime/scanner-callback.ts
import crypto16 from "node:crypto";
function scannerCallbackToken() {
  return process.env.EVIDENCE_SCANNER_CALLBACK_TOKEN ?? (process.env.NODE_ENV === "test" ? "test-evidence-scanner-callback-token" : void 0);
}
function requireEvidenceScannerCallback(request) {
  const expectedValue = scannerCallbackToken();
  if (!expectedValue) {
    throw new HttpProblem(503, "EVIDENCE_SCANNER_NOT_CONFIGURED", "D\u1ECBch v\u1EE5 qu\xE9t ch\u01B0a s\u1EB5n s\xE0ng", "M\xE1y ch\u1EE7 ch\u01B0a c\xF3 EVIDENCE_SCANNER_CALLBACK_TOKEN.");
  }
  const expected = Buffer.from(expectedValue, "utf8");
  const received = Buffer.from(String(request.headers["x-evidence-scanner-token"] ?? ""), "utf8");
  if (expected.length === 0 || expected.length !== received.length || !crypto16.timingSafeEqual(expected, received)) {
    throw new HttpProblem(401, "EVIDENCE_SCANNER_CALLBACK_UNAUTHORIZED", "Kh\xF4ng th\u1EC3 x\xE1c th\u1EF1c scanner", "Callback scanner kh\xF4ng c\xF3 m\xE3 x\xE1c th\u1EF1c h\u1EE3p l\u1EC7.");
  }
}
var init_scanner_callback = __esm({
  "server/src/runtime/scanner-callback.ts"() {
    "use strict";
    init_problem();
  }
});

// server/src/runtime/evidence-cleanup.ts
async function quarantineRevokedEvidenceFile(evidence) {
  try {
    await googleDriveService.quarantineEvidenceFile(evidence.driveFileId);
    evidence.storageQuarantinedAt = (/* @__PURE__ */ new Date()).toISOString();
    return true;
  } catch (error) {
    app.log.warn({ err: error, evidenceId: evidence.id }, "Ch\u01B0a c\xE1ch ly \u0111\u01B0\u1EE3c t\u1EC7p c\u1EE7a minh ch\u1EE9ng \u0111\xE3 thu h\u1ED3i; s\u1EBD th\u1EED l\u1EA1i \u1EDF l\u01B0\u1EE3t b\u1EA3o tr\xEC sau.");
    return false;
  }
}
async function sweepRevokedEvidenceQuarantine() {
  const pending = appState.evidences.filter((evidence) => evidence.status === "REVOKED" && !evidence.storageQuarantinedAt);
  let quarantinedCount = 0;
  for (const evidence of pending) {
    if (await quarantineRevokedEvidenceFile(evidence)) quarantinedCount += 1;
  }
  if (quarantinedCount > 0) await persistLocalState();
  return { pendingCount: pending.length, quarantinedCount, failedCount: pending.length - quarantinedCount };
}
async function cleanupExpiredEvidenceUploads(asOf = /* @__PURE__ */ new Date()) {
  const expired = appState.pendingEvidenceUploads.filter((upload) => {
    const expiresAt = Date.parse(upload.expiresAt);
    return !Number.isFinite(expiresAt) || expiresAt <= asOf.getTime();
  });
  let deletedCount = 0;
  let alreadyRegisteredCount = 0;
  let failedCount = 0;
  for (const upload of expired) {
    if (appState.evidences.some((evidence) => evidence.driveFileId === upload.driveFileId)) {
      appState.pendingEvidenceUploads = appState.pendingEvidenceUploads.filter((candidate) => candidate.id !== upload.id);
      alreadyRegisteredCount += 1;
      continue;
    }
    try {
      await googleDriveService.deleteEvidenceFile(upload.driveFileId);
      appState.pendingEvidenceUploads = appState.pendingEvidenceUploads.filter((candidate) => candidate.id !== upload.id);
      deletedCount += 1;
    } catch (error) {
      failedCount += 1;
      app.log.warn({ error, uploadId: upload.id, findingId: upload.findingId }, "Kh\xF4ng th\u1EC3 d\u1ECDn t\u1EC7p Drive t\u1EA3i d\u1EDF; s\u1EBD th\u1EED l\u1EA1i \u1EDF l\u01B0\u1EE3t cron sau.");
    }
  }
  if (deletedCount > 0 || alreadyRegisteredCount > 0) await persistLocalState();
  return { expiredCount: expired.length, deletedCount, alreadyRegisteredCount, failedCount };
}
var init_evidence_cleanup = __esm({
  async "server/src/runtime/evidence-cleanup.ts"() {
    "use strict";
    init_google_drive();
    init_app_instance();
    init_state();
    await init_persistence();
  }
});

// server/src/runtime/sla.ts
function dueSlaOutboxEvents(latestFindings, channels, asOfDate) {
  if (!postgresOutbox) return [];
  const events = latestFindings.flatMap((finding) => {
    if (finding.workflowStatus === "WAIVED_RESOLVED") return [];
    const channel = channels.find((item) => item.id === finding.channelId);
    const slaConfig = normalizedSlaConfig(channel?.slaConfig);
    const daysRemaining = slaDaysRemaining(finding.deadlineDate, asOfDate, slaConfig);
    const payload = {
      findingId: finding.id,
      deadlineDate: finding.deadlineDate,
      daysRemaining,
      workflowStatus: finding.workflowStatus
    };
    if (slaConfig.reminderDaysBefore.includes(daysRemaining)) {
      return [{
        eventType: "SLA_REMINDER",
        aggregateType: "FINDING",
        aggregateId: finding.id,
        payload,
        dedupeKey: `sla-reminder:${finding.id}:${finding.deadlineDate}:${daysRemaining}`
      }];
    }
    const overdueDays = Math.max(0, -daysRemaining);
    if (daysRemaining < 0 && overdueDays >= slaConfig.escalationAfterDaysOverdue) {
      return [{
        eventType: "SLA_ESCALATION",
        aggregateType: "FINDING",
        aggregateId: finding.id,
        payload: { ...payload, overdueDays },
        dedupeKey: `sla-escalation:${finding.id}:${finding.deadlineDate}:${overdueDays}`
      }];
    }
    return [];
  });
  return events;
}
async function evaluateCurrentSlaState() {
  try {
    await idempotencyStore.prune();
  } catch (error) {
    app.log.warn({ err: error }, "Kh\xF4ng d\u1ECDn \u0111\u01B0\u1EE3c kho\xE1 ch\u1ED1ng l\u1EB7p h\u1EBFt h\u1EA1n; b\u1ECF qua l\u01B0\u1EE3t n\xE0y.");
  }
  let result = { updatedCount: 0, overdueCount: 0, dueSoonCount: 0 };
  const runtimeWorkflowEvents = workflowEventLedger ? appState.workflowEvents : void 0;
  const asOfDate = /* @__PURE__ */ new Date();
  let dueEvents = [];
  let evaluatedRows = [];
  let changedRows = [];
  const evaluateOnRecords = async (client, channels) => {
    evaluatedRows = await findingRecords.loadAllWithin(client);
    const findings = evaluatedRows.map((row) => row.finding);
    const before = findings.map((finding) => JSON.stringify(finding));
    result = runSlaEvaluation(findings, asOfDate, (finding) => {
      const channel = channels.find((item) => item.id === finding.channelId);
      return Math.max(0, ...normalizedSlaConfig(channel?.slaConfig).reminderDaysBefore);
    }, (finding) => normalizedSlaConfig(channels.find((item) => item.id === finding.channelId)?.slaConfig));
    dueEvents = dueSlaOutboxEvents(findings, channels, asOfDate);
    changedRows = evaluatedRows.filter((row, index) => JSON.stringify(row.finding) !== before[index]);
  };
  const saved = await durableState.persistAsync(
    async () => stateRepository instanceof PostgresStateRepository ? stateRepository.updateWithWorkflowEvents(
      persistedLocalState(),
      async (latest, client) => {
        if (findingsStorage === "records") {
          await evaluateOnRecords(client, latest.reportChannels);
          return;
        }
        result = runSlaEvaluation(latest.findings, asOfDate, (finding) => {
          const channel = latest.reportChannels.find((item) => item.id === finding.channelId);
          const reminderDays = normalizedSlaConfig(channel?.slaConfig).reminderDaysBefore;
          return Math.max(0, ...reminderDays);
        }, (finding) => normalizedSlaConfig(latest.reportChannels.find((item) => item.id === finding.channelId)?.slaConfig));
        dueEvents = dueSlaOutboxEvents(latest.findings, latest.reportChannels, asOfDate);
      },
      [],
      async (client, state) => {
        await insertOutboxEvents(client, dueEvents);
        if (findingsWritePath === "dual") await projectFindingRecordsWithin(client, state);
        if (findingsStorage === "records") {
          await findingRecords.writeWithin(client, changedRows.map((row) => ({ finding: row.finding, evidenceCount: row.evidenceCount })), [], currentSourceRevision());
        }
      }
    ) : stateRepository.update(persistedLocalState(), (latest) => {
      result = runSlaEvaluation(latest.findings, asOfDate, (finding) => {
        const channel = latest.reportChannels.find((item) => item.id === finding.channelId);
        const reminderDays = normalizedSlaConfig(channel?.slaConfig).reminderDaysBefore;
        return Math.max(0, ...reminderDays);
      }, (finding) => normalizedSlaConfig(latest.reportChannels.find((item) => item.id === finding.channelId)?.slaConfig));
    }),
    (restored) => restoreDurableLocalState(restored, runtimeWorkflowEvents)
  );
  restoreDurableLocalState(saved, workflowEventLedger ? appState.workflowEvents : void 0);
  if (findingsStorage === "records") replaceFindingsAfterWrite(evaluatedRows.map((row) => ({ finding: row.finding, evidenceCount: row.evidenceCount })), currentSourceRevision());
  appState.lastSuccessfulSlaRunAt = (/* @__PURE__ */ new Date()).toISOString();
  return { evaluatedCount: findingsStorage === "records" ? evaluatedRows.length : saved.findings.length, ...result };
}
var init_sla2 = __esm({
  async "server/src/runtime/sla.ts"() {
    "use strict";
    init_outbox();
    await init_repositories();
    init_report_channels();
    init_sla_worker();
    await init_ledgers();
    init_app_instance();
    init_state();
    await init_persistence();
    await init_finding_storage();
    init_postgres_state();
  }
});

// server/src/worker/outbox-worker.ts
function outboxRetryDelayMs(retryCount, baseRetryMs, maxRetryMs) {
  return Math.min(maxRetryMs, baseRetryMs * 2 ** Math.max(0, retryCount));
}
var OutboxWorker;
var init_outbox_worker = __esm({
  "server/src/worker/outbox-worker.ts"() {
    "use strict";
    OutboxWorker = class {
      constructor(store, deliver, options) {
        this.store = store;
        this.deliver = deliver;
        this.leaseMs = options.leaseMs ?? 10 * 6e4;
        this.batchSize = options.batchSize ?? 20;
        this.maxAttempts = options.maxAttempts ?? 5;
        this.baseRetryMs = options.baseRetryMs ?? 6e4;
        this.maxRetryMs = options.maxRetryMs ?? 60 * 6e4;
        this.workerId = options.workerId;
      }
      leaseMs;
      batchSize;
      maxAttempts;
      baseRetryMs;
      maxRetryMs;
      workerId;
      async runOnce() {
        const events = await this.store.claim(this.workerId, this.leaseMs, this.batchSize);
        let delivered = 0;
        let failed = 0;
        for (const event of events) {
          try {
            await this.deliver(event);
            await this.store.markDelivered(event.id, this.workerId);
            delivered += 1;
          } catch (error) {
            const detail = error instanceof Error ? error.message : "delivery failed";
            await this.store.markFailed(
              event.id,
              this.workerId,
              detail,
              outboxRetryDelayMs(event.retryCount, this.baseRetryMs, this.maxRetryMs),
              this.maxAttempts
            );
            failed += 1;
          }
        }
        return { claimed: events.length, delivered, failed };
      }
    };
  }
});

// server/src/worker/outbox-runner.ts
var outbox_runner_exports = {};
__export(outbox_runner_exports, {
  buildEvidenceScannerCallbackUrl: () => buildEvidenceScannerCallbackUrl,
  deliverOutboxEvent: () => deliverOutboxEvent,
  runOutboxOnce: () => runOutboxOnce
});
import crypto17 from "node:crypto";
function webhookUrl(environmentKey) {
  const value = process.env[environmentKey];
  if (!value) throw new Error(`${environmentKey}_REQUIRED`);
  const url = new URL(value);
  if (url.protocol !== "https:" && process.env.NODE_ENV === "production") {
    throw new Error("NOTIFICATION_WEBHOOK_HTTPS_REQUIRED");
  }
  return url;
}
function buildEvidenceScannerCallbackUrl(callbackBaseUrl, evidenceId) {
  const base = new URL(callbackBaseUrl);
  base.search = "";
  base.hash = "";
  if (!base.pathname.endsWith("/")) base.pathname += "/";
  return new URL(`${encodeURIComponent(evidenceId)}/complete`, base);
}
async function deliverWebhook(event) {
  const url = webhookUrl("NOTIFICATION_WEBHOOK_URL");
  const token = process.env.NOTIFICATION_WEBHOOK_TOKEN;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "idempotency-key": event.dedupeKey ?? event.id,
      ...token ? { authorization: `Bearer ${token}` } : {}
    },
    body: JSON.stringify({
      id: event.id,
      type: event.eventType,
      aggregate: { type: event.aggregateType, id: event.aggregateId },
      payload: event.payload
    })
  });
  if (!response.ok) throw new Error(`NOTIFICATION_WEBHOOK_HTTP_${response.status}`);
}
async function deliverEvidenceScanRequest(event) {
  const url = webhookUrl("EVIDENCE_SCANNER_WEBHOOK_URL");
  const callbackBaseUrl = webhookUrl("EVIDENCE_SCANNER_CALLBACK_BASE_URL");
  const callbackUrl = buildEvidenceScannerCallbackUrl(callbackBaseUrl, event.aggregateId);
  const token = process.env.EVIDENCE_SCANNER_WEBHOOK_TOKEN;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "idempotency-key": event.dedupeKey ?? event.id,
      ...token ? { authorization: `Bearer ${token}` } : {}
    },
    body: JSON.stringify({
      id: event.id,
      type: event.eventType,
      evidence: event.payload,
      callbackUrl: callbackUrl.toString()
    })
  });
  if (!response.ok) throw new Error(`EVIDENCE_SCANNER_WEBHOOK_HTTP_${response.status}`);
}
async function deliverOutboxEvent(event) {
  if (event.eventType === "EVIDENCE_SCAN_REQUEST") return deliverEvidenceScanRequest(event);
  if (event.eventType === "STAGED_IMPORT_CHECKPOINT") {
    const { runStagedImportBackgroundCheckpoint: runStagedImportBackgroundCheckpoint2 } = await init_app().then(() => app_exports);
    await runStagedImportBackgroundCheckpoint2(event.payload);
    return;
  }
  return deliverWebhook(event);
}
async function runOutboxOnce() {
  const worker = new OutboxWorker(
    new PostgresOutbox(pool),
    deliverOutboxEvent,
    { workerId: `outbox-${process.env.VERCEL_REGION ?? process.pid}-${crypto17.randomUUID()}` }
  );
  return worker.runOnce();
}
var init_outbox_runner = __esm({
  "server/src/worker/outbox-runner.ts"() {
    "use strict";
    init_postgres();
    init_outbox();
    init_outbox_worker();
    if (process.argv[1] && process.argv[1].includes("outbox-runner.ts")) {
      runOutboxOnce().then((result) => console.log(JSON.stringify(result))).catch((error) => {
        console.error("[Outbox Worker] Delivery run failed.", error);
        process.exitCode = 1;
      }).finally(() => pool.end());
    }
  }
});

// server/src/routes/internal.ts
function registerInternalRoutes(app2) {
  app2.route({
    method: ["GET", "POST"],
    url: internalSlaPath,
    handler: async (request) => {
      requireCronAuthorization(request);
      const dataStore = await stateRepository.getStatus();
      if ("ready" in dataStore && !dataStore.ready) {
        throw new HttpProblem(503, "CRON_DATABASE_UNAVAILABLE", "Database ch\u01B0a s\u1EB5n s\xE0ng", dataStore.warning ?? "Cron kh\xF4ng th\u1EC3 k\u1EBFt n\u1ED1i PostgreSQL.");
      }
      const orphanEvidenceUploads = await cleanupExpiredEvidenceUploads();
      const revokedEvidenceQuarantine = await sweepRevokedEvidenceQuarantine();
      return {
        success: true,
        maintenance: {
          databaseActivity: true,
          dataStore: { mode: dataStore.mode, durable: dataStore.durable },
          orphanEvidenceUploads,
          revokedEvidenceQuarantine
        },
        ...await evaluateCurrentSlaState()
      };
    }
  });
  app2.route({
    method: ["GET", "POST"],
    url: internalOutboxPath,
    handler: async (request) => {
      requireCronAuthorization(request);
      if (!postgresOutbox) {
        throw new HttpProblem(503, "OUTBOX_NOT_DURABLE", "Outbox ch\u01B0a s\u1EB5n s\xE0ng", "Worker ch\u1EC9 \u0111\u01B0\u1EE3c ch\u1EA1y tr\xEAn PostgreSQL outbox b\u1EC1n v\u1EEFng.");
      }
      const { runOutboxOnce: runOutboxOnce2 } = await Promise.resolve().then(() => (init_outbox_runner(), outbox_runner_exports));
      return { success: true, outbox: await runOutboxOnce2() };
    }
  });
  app2.post("/api/v1/internal/evidence-scans/:id/complete", async (req) => {
    requireEvidenceScannerCallback(req);
    const dto = CompleteEvidenceScanSchema.parse(req.body);
    const evidence = appState.evidences.find((item) => item.id === req.params.id);
    if (!evidence) throw new HttpProblem(404, "EVIDENCE_NOT_FOUND", "Kh\xF4ng t\xECm th\u1EA5y minh ch\u1EE9ng", "Scanner g\u1EEDi k\u1EBFt qu\u1EA3 cho minh ch\u1EE9ng kh\xF4ng t\u1ED3n t\u1EA1i.");
    if (evidence.sha256Checksum !== dto.sha256Checksum) {
      throw new HttpProblem(409, "EVIDENCE_SCAN_CHECKSUM_MISMATCH", "K\u1EBFt qu\u1EA3 qu\xE9t kh\xF4ng kh\u1EDBp", "Checksum scanner tr\u1EA3 v\u1EC1 kh\xF4ng kh\u1EDBp phi\xEAn b\u1EA3n minh ch\u1EE9ng \u0111ang ch\u1EDD.");
    }
    const targetStatus = dto.verdict === "CLEAN" ? "AVAILABLE" : "REJECTED";
    if (evidence.status !== "QUARANTINED" && evidence.status !== "SCANNING") {
      if (evidence.status === targetStatus) return { id: evidence.id, status: evidence.status };
      throw new HttpProblem(409, "EVIDENCE_SCAN_STATE_CONFLICT", "Minh ch\u1EE9ng kh\xF4ng c\xF2n ch\u1EDD qu\xE9t", "K\u1EBFt qu\u1EA3 scanner tr\u1EC5 kh\xF4ng \u0111\u01B0\u1EE3c ph\xE9p ghi \u0111\xE8 tr\u1EA1ng th\xE1i hi\u1EC7n t\u1EA1i.");
    }
    const completedAt = (/* @__PURE__ */ new Date()).toISOString();
    evidence.status = targetStatus;
    evidence.notes = dto.detail ?? (targetStatus === "AVAILABLE" ? "Scanner \u0111\xE3 x\xE1c nh\u1EADn t\u1EC7p an to\xE0n." : "Scanner t\u1EEB ch\u1ED1i t\u1EC7p minh ch\u1EE9ng.");
    evidence.scanResult = {
      verdict: dto.verdict,
      scannedAt: completedAt,
      ...dto.provider ? { provider: dto.provider } : {},
      ...dto.scanReference ? { scanReference: dto.scanReference } : {},
      ...dto.detail ? { detail: dto.detail } : {}
    };
    evidence.updatedAt = completedAt;
    const finding = findingStore.get(evidence.findingId);
    if (finding) {
      finding.evidenceCount = availableEvidencesForFinding(finding.id).length;
      finding.updatedAt = completedAt;
    }
    await persistLocalState();
    return { id: evidence.id, status: evidence.status };
  });
}
var init_internal = __esm({
  async "server/src/routes/internal.ts"() {
    "use strict";
    init_contracts();
    init_state();
    init_problem();
    init_finding_views();
    init_scanner_callback();
    await init_persistence();
    init_request_security();
    await init_repositories();
    await init_evidence_cleanup();
    await init_sla2();
    init_finding_store();
  }
});

// server/src/modules/workspace/workspace-priority.ts
function sortWatchTargets(items) {
  return [...items].sort((left, right) => {
    if (Boolean(left.isPriority) !== Boolean(right.isPriority)) return left.isPriority ? -1 : 1;
    if (left.isPriority && right.isPriority) {
      const priorityOrder = (right.prioritizedAt ?? "").localeCompare(left.prioritizedAt ?? "");
      if (priorityOrder !== 0) return priorityOrder;
    }
    return right.createdAt.localeCompare(left.createdAt);
  });
}
var init_workspace_priority = __esm({
  "server/src/modules/workspace/workspace-priority.ts"() {
    "use strict";
  }
});

// server/src/runtime/workspace.ts
function isActionableForUser(finding, user) {
  return workflowService.allowedCommands(finding, user).length > 0;
}
function withWorkspaceProjection(finding, user) {
  return {
    ...withAllowedActions(withEvidenceProjection(finding), user),
    isFollowing: appState.findingFollows.some((item) => item.userId === user.id && item.findingId === finding.id)
  };
}
function workspaceTargetKey(target) {
  if (target.targetType === "CLUSTER") return `CLUSTER:${target.clusterName}`;
  if (target.targetType === "BRANCH") return `BRANCH:${target.branchCode}`;
  return `CUSTOMER:${target.branchCode}:${target.cif}`;
}
function findingsForWorkspaceTarget(target, user) {
  return findingStore.inScope(user).filter((finding) => {
    if (target.targetType === "CLUSTER") return finding.clusterName === target.clusterName;
    if (target.targetType === "BRANCH") return finding.branchCode === target.branchCode;
    return finding.branchCode === target.branchCode && finding.cif === target.cif;
  });
}
function projectWorkspaceTarget(target, user) {
  const matches = findingsForWorkspaceTarget(target, user);
  const representative = matches[0];
  if (!representative) return null;
  const label = target.targetType === "CLUSTER" ? representative.clusterName : target.targetType === "BRANCH" ? `${representative.branchCode} \xB7 ${representative.branchName}` : representative.customerName;
  return {
    id: target.id,
    targetType: target.targetType,
    targetKey: workspaceTargetKey(target),
    label,
    clusterName: representative.clusterName,
    branchCode: target.targetType === "CLUSTER" ? void 0 : representative.branchCode,
    branchName: target.targetType === "CLUSTER" ? void 0 : representative.branchName,
    cif: target.targetType === "CUSTOMER" ? representative.cif : void 0,
    customerName: target.targetType === "CUSTOMER" ? representative.customerName : void 0,
    representativeFindingId: representative.id,
    channelId: representative.channelId,
    matchedFindingCount: matches.length,
    createdAt: target.createdAt,
    isPriority: Boolean(target.isPriority),
    prioritizedAt: target.prioritizedAt
  };
}
function getMyWorkForUser(user) {
  const scoped = findingStore.inScope(user);
  const actionable = scoped.filter((finding) => isActionableForUser(finding, user)).map((finding) => withWorkspaceProjection(finding, user)).sort((left, right) => left.deadlineDate.localeCompare(right.deadlineDate));
  const followingIds = new Set(
    appState.findingFollows.filter((item) => item.userId === user.id).map((item) => item.findingId)
  );
  const following = scoped.filter((finding) => followingIds.has(finding.id)).map((finding) => withWorkspaceProjection(finding, user)).sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  const accepted = appState.workspaceAccepted.filter((target) => target.userId === user.id).map((target) => projectWorkspaceTarget(target, user)).filter((target) => Boolean(target)).sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  const watchTargets = sortWatchTargets(appState.workspaceWatchTargets.filter((target) => target.userId === user.id).map((target) => projectWorkspaceTarget(target, user)).filter((target) => Boolean(target)));
  return { actionable, following, accepted, watchTargets };
}
var init_workspace = __esm({
  "server/src/runtime/workspace.ts"() {
    "use strict";
    init_workflow_service();
    init_state();
    init_workspace_priority();
    init_finding_support();
    init_finding_store();
  }
});

// server/src/runtime/workspace-targets.ts
import crypto18 from "node:crypto";
async function addWorkspaceTarget(collection, dto, user) {
  const matches = findingsForWorkspaceTarget(dto, user);
  if (!matches.length) {
    throw new HttpProblem(404, "WORKSPACE_TARGET_NOT_FOUND", "Kh\xF4ng t\xECm th\u1EA5y ph\u1EA1m vi", "C\u1EE5m, chi nh\xE1nh ho\u1EB7c kh\xE1ch h\xE0ng kh\xF4ng t\u1ED3n t\u1EA1i trong ph\u1EA1m vi d\u1EEF li\u1EC7u \u0111\u01B0\u1EE3c c\u1EA5p.");
  }
  const key = workspaceTargetKey(dto);
  let record = collection.find((item) => item.userId === user.id && workspaceTargetKey(item) === key);
  if (!record) {
    record = { id: `workspace-${crypto18.randomUUID()}`, userId: user.id, ...dto, createdAt: (/* @__PURE__ */ new Date()).toISOString() };
    collection.push(record);
    await persistLocalState();
  }
  return projectWorkspaceTarget(record, user);
}
var init_workspace_targets = __esm({
  async "server/src/runtime/workspace-targets.ts"() {
    "use strict";
    init_workspace();
    init_problem();
    await init_persistence();
  }
});

// server/src/routes/workspace.ts
function registerWorkspaceRoutes(app2) {
  app2.get("/api/v1/workspace/my-work", async (req) => getMyWorkForUser(getCurrentUser(req)));
  app2.put("/api/v1/workspace/accepted", async (req) => {
    const user = getCurrentUser(req);
    requireRoles(user, ["INTERNAL_OFFICER", "SUPERVISOR", "INTERNAL_APPROVER", "BRANCH_INPUT", "BRANCH_CONTROLLER"]);
    const dto = WorkspaceTargetCommandSchema.parse(req.body);
    return addWorkspaceTarget(appState.workspaceAccepted, dto, user);
  });
  app2.delete("/api/v1/workspace/accepted/:id", async (req, reply) => {
    const user = getCurrentUser(req);
    const exists = appState.workspaceAccepted.some((target) => target.id === req.params.id && target.userId === user.id);
    if (!exists) throw new HttpProblem(404, "WORKSPACE_TARGET_NOT_FOUND", "Kh\xF4ng t\xECm th\u1EA5y c\xF4ng vi\u1EC7c", "C\xF4ng vi\u1EC7c kh\xF4ng t\u1ED3n t\u1EA1i ho\u1EB7c kh\xF4ng thu\u1ED9c ng\u01B0\u1EDDi d\xF9ng hi\u1EC7n t\u1EA1i.");
    appState.workspaceAccepted = appState.workspaceAccepted.filter((target) => target.id !== req.params.id || target.userId !== user.id);
    await persistLocalState();
    return reply.code(204).send();
  });
  app2.put("/api/v1/workspace/watch-targets", async (req) => {
    const user = getCurrentUser(req);
    requireRoles(user, ["INTERNAL_OFFICER", "SUPERVISOR", "INTERNAL_APPROVER", "BRANCH_INPUT", "BRANCH_CONTROLLER"]);
    const dto = WorkspaceTargetCommandSchema.parse(req.body);
    return addWorkspaceTarget(appState.workspaceWatchTargets, dto, user);
  });
  app2.patch("/api/v1/workspace/watch-targets/:id/priority", async (req) => {
    const user = getCurrentUser(req);
    const body = SetWorkspacePrioritySchema.parse(req.body);
    const target = appState.workspaceWatchTargets.find((item) => item.id === req.params.id && item.userId === user.id);
    if (!target) throw new HttpProblem(404, "WORKSPACE_TARGET_NOT_FOUND", "Kh\xF4ng t\xECm th\u1EA5y theo d\xF5i", "M\u1EE5c theo d\xF5i kh\xF4ng t\u1ED3n t\u1EA1i ho\u1EB7c kh\xF4ng thu\u1ED9c ng\u01B0\u1EDDi d\xF9ng hi\u1EC7n t\u1EA1i.");
    target.isPriority = body.isPriority;
    target.prioritizedAt = body.isPriority ? (/* @__PURE__ */ new Date()).toISOString() : void 0;
    await persistLocalState();
    return projectWorkspaceTarget(target, user);
  });
  app2.delete("/api/v1/workspace/watch-targets/:id", async (req, reply) => {
    const user = getCurrentUser(req);
    const exists = appState.workspaceWatchTargets.some((target) => target.id === req.params.id && target.userId === user.id);
    if (!exists) throw new HttpProblem(404, "WORKSPACE_TARGET_NOT_FOUND", "Kh\xF4ng t\xECm th\u1EA5y theo d\xF5i", "M\u1EE5c theo d\xF5i kh\xF4ng t\u1ED3n t\u1EA1i ho\u1EB7c kh\xF4ng thu\u1ED9c ng\u01B0\u1EDDi d\xF9ng hi\u1EC7n t\u1EA1i.");
    appState.workspaceWatchTargets = appState.workspaceWatchTargets.filter((target) => target.id !== req.params.id || target.userId !== user.id);
    await persistLocalState();
    return reply.code(204).send();
  });
}
var init_workspace2 = __esm({
  async "server/src/routes/workspace.ts"() {
    "use strict";
    init_access();
    init_access_control();
    init_contracts();
    init_state();
    init_problem();
    init_workspace();
    await init_persistence();
    await init_workspace_targets();
  }
});

// server/src/routes/admin-security.ts
function securitySettingsResponse() {
  const configured = new Set(appState.authenticatorCredentials.filter(isAuthenticatorConfirmed).map((item) => item.userId));
  const covered = appState.appUsers.filter((user) => user.isActive && mfaPolicyCovers(appState.securitySettings.mfaPolicy, user.portal));
  return {
    settings: appState.securitySettings,
    coveredUserCount: covered.length,
    pendingEnrolment: covered.filter((user) => !configured.has(user.id)).map((user) => ({ id: user.id, fullName: user.fullName, email: user.email, portal: user.portal })),
    enrolment: appState.appUsers.filter((user) => user.isActive).map((user) => ({
      id: user.id,
      fullName: user.fullName,
      email: user.email,
      portal: user.portal,
      configured: configured.has(user.id),
      covered: mfaPolicyCovers(appState.securitySettings.mfaPolicy, user.portal)
    })).sort((a, b) => Number(b.covered) - Number(a.covered) || Number(a.configured) - Number(b.configured) || a.fullName.localeCompare(b.fullName, "vi"))
  };
}
function registerAdminSecurityRoutes(app2) {
  app2.get("/api/v1/admin/security-settings", async (req) => {
    requireAdmin(getCurrentUser(req));
    return securitySettingsResponse();
  });
  app2.put("/api/v1/admin/security-settings", async (req) => {
    const actor = getCurrentUser(req);
    requireAdmin(actor);
    await requireRecentStepUp(req);
    const body = SecuritySettingsSchema.parse(req.body);
    const previous = appState.securitySettings.mfaPolicy;
    const configured = new Set(appState.authenticatorCredentials.filter(isAuthenticatorConfirmed).map((item) => item.userId));
    const pendingEnrolment = appState.appUsers.filter((user) => user.isActive && mfaPolicyCovers(body.mfaPolicy, user.portal) && !configured.has(user.id));
    if (pendingEnrolment.length > 0) {
      throw new HttpProblem(409, "MFA_ENROLMENT_INCOMPLETE", "Ch\u01B0a ho\xE0n t\u1EA5t ghi danh Authenticator", `Kh\xF4ng th\u1EC3 \xE1p ch\xEDnh s\xE1ch khi c\xF2n ${pendingEnrolment.length} t\xE0i kho\u1EA3n ch\u01B0a x\xE1c nh\u1EADn Google Authenticator.`);
    }
    appState.securitySettings = {
      mfaPolicy: body.mfaPolicy,
      updatedAt: (/* @__PURE__ */ new Date()).toISOString(),
      updatedByUserId: actor.id,
      updatedByName: actor.fullName
    };
    applyAuthenticatorProjection();
    recordUserSecurityEvent(req, actor, {
      type: "ADMIN_MFA_POLICY_CHANGED",
      outcome: "SUCCESS",
      subject: actor.username,
      detail: `\u0110\u1ED5i ch\xEDnh s\xE1ch Google Authenticator: ${mfaPolicyLabels[previous]} \u2192 ${mfaPolicyLabels[body.mfaPolicy]}.`
    });
    await persistLocalState();
    return securitySettingsResponse();
  });
}
var init_admin_security = __esm({
  async "server/src/routes/admin-security.ts"() {
    "use strict";
    init_access_control();
    init_access();
    init_contracts();
    init_state();
    init_problem();
    init_auth_session();
    init_credentials();
    await init_persistence();
  }
});

// server/src/routes/integrations.ts
function googleOAuthStateSecret() {
  const secret = process.env.GOOGLE_OAUTH_STATE_SECRET;
  if (!secret || secret.length < 16) throw new HttpProblem(503, "GOOGLE_OAUTH_NOT_CONFIGURED", "OAuth Google Drive ch\u01B0a \u0111\u01B0\u1EE3c c\u1EA5u h\xECnh", "Thi\u1EBFu GOOGLE_OAUTH_STATE_SECRET tr\xEAn m\xE1y ch\u1EE7.");
  return secret;
}
function registerIntegrationRoutes(app2) {
  app2.get("/api/v1/integrations/google-drive/connect", async (req, reply) => {
    const user = getCurrentUser(req);
    requireAdmin(user);
    const state = createGoogleDriveOAuthState({ userId: user.id, secret: googleOAuthStateSecret() });
    return reply.redirect(googleDriveService.createOAuthAuthorizationUrl(state));
  });
  app2.get("/api/v1/integrations/google-drive/callback", async (req, reply) => {
    const user = getCurrentUser(req);
    requireAdmin(user);
    if (req.query.error) throw new HttpProblem(422, "GOOGLE_OAUTH_DENIED", "K\u1EBFt n\u1ED1i Google Drive b\u1ECB t\u1EEB ch\u1ED1i", "T\xE0i kho\u1EA3n Google kh\xF4ng ch\u1EA5p thu\u1EADn quy\u1EC1n truy c\u1EADp Drive.");
    if (!req.query.code || !req.query.state) throw new HttpProblem(422, "GOOGLE_OAUTH_CALLBACK_INVALID", "OAuth callback kh\xF4ng h\u1EE3p l\u1EC7", "Google kh\xF4ng tr\u1EA3 authorization code ho\u1EB7c state.");
    const state = verifyGoogleDriveOAuthState({ state: req.query.state, secret: googleOAuthStateSecret() });
    if (state.userId !== user.id) throw new HttpProblem(403, "GOOGLE_OAUTH_STATE_USER_MISMATCH", "OAuth callback kh\xF4ng h\u1EE3p l\u1EC7", "K\u1EBFt n\u1ED1i Google Drive ph\u1EA3i \u0111\u01B0\u1EE3c ho\xE0n t\u1EA5t b\u1EDFi \u0111\xFAng qu\u1EA3n tr\u1ECB vi\xEAn \u0111\xE3 b\u1EAFt \u0111\u1EA7u.");
    const refreshToken = await googleDriveService.exchangeOAuthCode(req.query.code);
    try {
      appState.googleDriveOAuthCredential = {
        encryptedRefreshToken: encryptGoogleDriveRefreshToken(refreshToken, googleOAuthEncryptionKey()),
        connectedByUserId: user.id,
        connectedAt: (/* @__PURE__ */ new Date()).toISOString()
      };
    } catch {
      googleDriveService.setOAuthRefreshToken(void 0);
      throw new HttpProblem(503, "GOOGLE_OAUTH_TOKEN_STORAGE_FAILED", "Kh\xF4ng th\u1EC3 l\u01B0u k\u1EBFt n\u1ED1i Google Drive", "Ki\u1EC3m tra GOOGLE_OAUTH_TOKEN_ENCRYPTION_KEY r\u1ED3i k\u1EBFt n\u1ED1i l\u1EA1i.");
    }
    recordUserSecurityEvent(req, user, {
      type: "ADMIN_GOOGLE_DRIVE_CONNECTED",
      outcome: "SUCCESS",
      detail: "\u0110\u1EA5u n\u1ED1i Google Drive c\xE1 nh\xE2n l\xE0m kho minh ch\u1EE9ng."
    });
    await persistLocalState();
    return reply.type("text/html; charset=utf-8").send('<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>Google Drive \u0111\xE3 k\u1EBFt n\u1ED1i</title></head><body><p>\u0110\xE3 k\u1EBFt n\u1ED1i Google Drive c\xE1 nh\xE2n. B\u1EA1n c\xF3 th\u1EC3 \u0111\xF3ng c\u1EEDa s\u1ED5 n\xE0y v\xE0 quay l\u1EA1i AuditBGS.</p></body></html>');
  });
}
var init_integrations = __esm({
  async "server/src/routes/integrations.ts"() {
    "use strict";
    init_access();
    init_access_control();
    init_google_drive_oauth_state();
    init_google_drive();
    init_problem();
    init_state();
    init_credentials();
    await init_persistence();
  }
});

// server/src/modules/org-unit-cascade.ts
function branchBelongsToCluster(orgUnits, branchCode, clusterId) {
  const branch = orgUnits.find((unit) => unit.type === "BRANCH" && unit.code === branchCode);
  return branch?.parentId === clusterId;
}
function cascadeOrgUnitChange(current, next, collections) {
  const { orgUnits, users, findings, campaigns, acceptedTargets, watchTargets, now } = collections;
  const nextClusterName = next.type === "BRANCH" && next.parentId ? orgUnits.find((unit) => unit.id === next.parentId)?.name : next.type === "CLUSTER" ? next.name : void 0;
  const parentBranchCode = current.type === "DEPARTMENT" ? orgUnits.find((unit) => unit.id === current.parentId)?.code : void 0;
  for (const user of users) {
    if (current.type === "INTERNAL_TEAM" && user.internalTeamId === current.id) {
      user.internalTeamName = next.name;
    }
    if (current.type === "CLUSTER" && (user.clusterName === current.name || branchBelongsToCluster(orgUnits, user.branchCode, current.id))) {
      user.clusterName = next.name;
      user.scopes = user.scopes.map((scope) => scope.clusterName === current.name ? { ...scope, clusterName: next.name } : scope);
    }
    if (current.type === "BRANCH" && user.branchCode === current.code) {
      user.branchCode = next.code;
      user.branchName = next.name;
      if (nextClusterName) user.clusterName = nextClusterName;
      user.scopes = user.scopes.map((scope) => scope.orgUnitCode === current.code ? { ...scope, orgUnitCode: next.code, branchName: next.name, clusterName: nextClusterName } : scope);
    }
    if (current.type === "DEPARTMENT" && (user.orgUnitId === current.id || user.branchCode === parentBranchCode && user.department === current.name)) {
      user.orgUnitId = next.id;
      user.department = next.name;
      user.scopes = user.scopes.map((scope) => scope.orgUnitId === current.id || scope.departmentName === current.name ? { ...scope, orgUnitId: next.id, departmentName: next.name } : scope);
    }
  }
  for (const finding of findings) {
    let changed = false;
    if (current.type === "CLUSTER" && (finding.clusterName === current.name || branchBelongsToCluster(orgUnits, finding.branchCode, current.id))) {
      finding.clusterName = next.name;
      changed = true;
    }
    if (current.type === "BRANCH" && finding.branchCode === current.code) {
      finding.branchCode = next.code;
      finding.branchName = next.name;
      if (nextClusterName) finding.clusterName = nextClusterName;
      changed = true;
    }
    if (current.type === "DEPARTMENT" && finding.branchCode === parentBranchCode && finding.department === current.name) {
      finding.department = next.name;
      changed = true;
    }
    if (changed) finding.updatedAt = now;
  }
  for (const campaign of campaigns) {
    if (current.type !== "BRANCH" || !campaign.branchCodes.includes(current.code)) continue;
    campaign.branchCodes = campaign.branchCodes.map((code) => code === current.code ? next.code : code);
    campaign.members = campaign.members.map((member) => ({
      ...member,
      assignedBranchCodes: member.assignedBranchCodes.map((code) => code === current.code ? next.code : code)
    }));
    campaign.version += 1;
    campaign.updatedAt = now;
  }
  for (const target of [...acceptedTargets, ...watchTargets]) {
    if (current.type === "CLUSTER" && target.clusterName === current.name) target.clusterName = next.name;
    if (current.type === "BRANCH" && target.branchCode === current.code) {
      target.branchCode = next.code;
      if (nextClusterName) target.clusterName = nextClusterName;
    }
  }
}
var init_org_unit_cascade = __esm({
  "server/src/modules/org-unit-cascade.ts"() {
    "use strict";
  }
});

// server/src/runtime/finding-commit.ts
async function commitFindings(change = {}) {
  const { events, ...options } = change;
  for (const event of events ?? []) recordWorkflowEvent(event);
  await persistLocalState(options);
}
var init_finding_commit = __esm({
  async "server/src/runtime/finding-commit.ts"() {
    "use strict";
    await init_persistence();
  }
});

// server/src/routes/admin-org-units.ts
import crypto19 from "node:crypto";
function assertOrgUnitParent(type, parentId, ownId) {
  const expectedParentType = {
    INTERNAL_TEAM: "HEAD_OFFICE",
    CLUSTER: "HEAD_OFFICE",
    BRANCH: "CLUSTER",
    DEPARTMENT: "BRANCH"
  };
  if (type === "HEAD_OFFICE") {
    if (parentId) throw new HttpProblem(422, "ORG_PARENT_INVALID", "\u0110\u01A1n v\u1ECB cha kh\xF4ng h\u1EE3p l\u1EC7", "H\u1ED9i s\u1EDF kh\xF4ng \u0111\u01B0\u1EE3c tr\u1EF1c thu\u1ED9c \u0111\u01A1n v\u1ECB kh\xE1c.");
    return;
  }
  const parent = appState.orgUnits.find((unit) => unit.id === parentId);
  const requiredType = expectedParentType[type];
  if (!parent || parent.id === ownId || parent.type !== requiredType) {
    throw new HttpProblem(422, "ORG_PARENT_INVALID", "\u0110\u01A1n v\u1ECB cha kh\xF4ng h\u1EE3p l\u1EC7", `${type} ph\u1EA3i tr\u1EF1c thu\u1ED9c ${requiredType}.`);
  }
}
function assertOrgUnitLeader(leaderUserId) {
  if (leaderUserId && !appState.appUsers.some((user) => user.id === leaderUserId && user.isActive)) {
    throw new HttpProblem(422, "ORG_LEADER_INVALID", "Ng\u01B0\u1EDDi ph\u1EE5 tr\xE1ch kh\xF4ng h\u1EE3p l\u1EC7", "Ng\u01B0\u1EDDi ph\u1EE5 tr\xE1ch ph\u1EA3i l\xE0 t\xE0i kho\u1EA3n \u0111ang ho\u1EA1t \u0111\u1ED9ng.");
  }
}
function dependentOrgUnitReferences(unit) {
  const references = [];
  if (appState.orgUnits.some((candidate) => candidate.parentId === unit.id)) references.push("\u0111\u01A1n v\u1ECB con");
  if (appState.appUsers.some((user) => user.orgUnitId === unit.id || user.internalTeamId === unit.id || user.branchCode === unit.code)) references.push("ng\u01B0\u1EDDi d\xF9ng \u0111ang ph\xE2n c\xF4ng");
  if (findingStore.anyForBranch(unit.code)) references.push("h\u1ED3 s\u01A1 l\u1ECBch s\u1EED");
  if (appState.auditCampaigns.some((campaign) => campaign.branchCodes.includes(unit.code))) references.push("chuy\xEAn \u0111\u1EC1 \u0111ang tham chi\u1EBFu");
  return references;
}
function registerAdminOrgUnitRoutes(app2) {
  app2.get("/api/v1/admin/org-units", async (req) => {
    requireCatalogManager(getCurrentUser(req));
    const index = buildOrgUnitLookup();
    return appState.orgUnits.map((unit) => projectOrgUnit(unit, index));
  });
  app2.post("/api/v1/admin/org-units", async (req) => {
    requireAdmin(getCurrentUser(req));
    const body = CreateOrgUnitSchema.parse(req.body);
    if (appState.orgUnits.some((unit) => unit.code.toLowerCase() === body.code.toLowerCase())) {
      throw new HttpProblem(409, "ORG_UNIT_CODE_EXISTS", "M\xE3 \u0111\u01A1n v\u1ECB \u0111\xE3 t\u1ED3n t\u1EA1i", "Vui l\xF2ng s\u1EED d\u1EE5ng m\u1ED9t m\xE3 \u0111\u01A1n v\u1ECB kh\xE1c.");
    }
    assertOrgUnitParent(body.type, body.parentId);
    assertOrgUnitLeader(body.leaderUserId);
    const newUnit = {
      id: `org-${crypto19.randomUUID()}`,
      code: body.code,
      name: body.name,
      type: body.type,
      parentId: body.parentId,
      leaderUserId: body.leaderUserId,
      isActive: body.isActive,
      metadata: body.metadata,
      createdAt: (/* @__PURE__ */ new Date()).toISOString(),
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    };
    appState.orgUnits.push(newUnit);
    await persistLocalState();
    return projectOrgUnit(newUnit);
  });
  app2.post("/api/v1/admin/org-units/imports/commit", async (req, reply) => {
    const actor = getCurrentUser(req);
    requireAdmin(actor);
    const body = BulkOrgUnitImportSchema.parse(req.body);
    const batchId = `org-import-${crypto19.randomUUID()}`;
    const result = { batchId, created: [], failed: [] };
    for (const row of body.rows) {
      try {
        const parentRef = row.unit.parentId;
        const parent = parentRef ? appState.orgUnits.find((unit2) => unit2.id === parentRef || unit2.code.toLocaleLowerCase("vi-VN") === parentRef.toLocaleLowerCase("vi-VN") || unit2.name.toLocaleLowerCase("vi-VN") === parentRef.toLocaleLowerCase("vi-VN")) : void 0;
        const payload = { ...row.unit, parentId: parent?.id };
        const created = CreateOrgUnitSchema.parse(payload);
        const duplicate = appState.orgUnits.some((unit2) => unit2.code.toLocaleLowerCase("vi-VN") === created.code.toLocaleLowerCase("vi-VN"));
        if (duplicate) throw new HttpProblem(409, "ORG_UNIT_CODE_EXISTS", "M\xE3 \u0111\u01A1n v\u1ECB \u0111\xE3 t\u1ED3n t\u1EA1i", "Vui l\xF2ng s\u1EED d\u1EE5ng m\xE3 \u0111\u01A1n v\u1ECB kh\xE1c.");
        if (created.type !== "HEAD_OFFICE" && !parent) throw new HttpProblem(422, "ORG_UNIT_PARENT_INVALID", "\u0110\u01A1n v\u1ECB cha kh\xF4ng h\u1EE3p l\u1EC7", "H\xE3y d\xF9ng m\xE3 ho\u1EB7c t\xEAn \u0111\u01A1n v\u1ECB cha \u0111\xE3 c\xF3 trong h\u1EC7 th\u1ED1ng ho\u1EB7c \u1EDF d\xF2ng tr\u01B0\u1EDBc.");
        assertOrgUnitParent(created.type, created.parentId, void 0);
        const now = (/* @__PURE__ */ new Date()).toISOString();
        const unit = { id: `org-${crypto19.randomUUID()}`, ...created, createdAt: now, updatedAt: now };
        appState.orgUnits.push(unit);
        result.created.push({ rowNumber: row.rowNumber, unit: projectOrgUnit(unit) });
      } catch (error) {
        const problem = normalizeProblem(error);
        if (problem.status >= 500) throw error;
        result.failed.push({ rowNumber: row.rowNumber, code: problem.code, message: problem.message });
      }
    }
    recordUserSecurityEvent(req, actor, { type: "ADMIN_ORG_IMPORT_COMMITTED", outcome: "SUCCESS", subject: batchId, detail: `Nh\u1EADp \u0111\u01A1n v\u1ECB theo l\xF4: t\u1EA1o ${result.created.length}, l\u1ED7i ${result.failed.length}.` });
    await persistLocalState();
    return reply.code(201).send(result);
  });
  app2.patch("/api/v1/admin/org-units/:id", async (req) => {
    requireAdmin(getCurrentUser(req));
    const body = UpdateOrgUnitSchema.parse(req.body);
    const index = appState.orgUnits.findIndex((unit) => unit.id === req.params.id);
    if (index < 0) throw new HttpProblem(404, "ORG_UNIT_NOT_FOUND", "Kh\xF4ng t\xECm th\u1EA5y \u0111\u01A1n v\u1ECB", "\u0110\u01A1n v\u1ECB kh\xF4ng t\u1ED3n t\u1EA1i.");
    const current = appState.orgUnits[index];
    if (current.updatedAt !== body.expectedUpdatedAt) {
      throw new HttpProblem(409, "ORG_UNIT_VERSION_CONFLICT", "\u0110\u01A1n v\u1ECB \u0111\xE3 thay \u0111\u1ED5i", "H\xE3y t\u1EA3i l\u1EA1i d\u1EEF li\u1EC7u m\u1EDBi nh\u1EA5t tr\u01B0\u1EDBc khi l\u01B0u.");
    }
    const requestedCode = body.code;
    if (requestedCode !== void 0 && appState.orgUnits.some((unit) => unit.id !== current.id && unit.code.toLocaleLowerCase("vi-VN") === requestedCode.toLocaleLowerCase("vi-VN"))) {
      throw new HttpProblem(409, "ORG_UNIT_CODE_EXISTS", "M\xE3 \u0111\u01A1n v\u1ECB \u0111\xE3 t\u1ED3n t\u1EA1i", "Vui l\xF2ng s\u1EED d\u1EE5ng m\u1ED9t m\xE3 \u0111\u01A1n v\u1ECB kh\xE1c.");
    }
    const nextParentId = body.parentId === null ? void 0 : body.parentId ?? current.parentId;
    assertOrgUnitParent(current.type, nextParentId, current.id);
    const nextLeaderUserId = body.leaderUserId === null ? void 0 : body.leaderUserId ?? current.leaderUserId;
    assertOrgUnitLeader(nextLeaderUserId);
    if (body.isActive === false) {
      const references = dependentOrgUnitReferences(current);
      if (references.length) throw new HttpProblem(409, "ORG_UNIT_HAS_DEPENDENCIES", "Ch\u01B0a th\u1EC3 ng\u1EEBng ho\u1EA1t \u0111\u1ED9ng \u0111\u01A1n v\u1ECB", `H\xE3y x\u1EED l\xFD ${references.join(", ")} tr\u01B0\u1EDBc khi ng\u1EEBng ho\u1EA1t \u0111\u1ED9ng \u0111\u01A1n v\u1ECB.`);
    }
    const { expectedUpdatedAt: _expectedUpdatedAt, ...changes } = body;
    const updatedUnit = {
      ...current,
      ...changes,
      parentId: nextParentId,
      leaderUserId: nextLeaderUserId,
      metadata: body.metadata === null ? void 0 : body.metadata ?? current.metadata,
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    };
    cascadeOrgUnitChange(current, updatedUnit, {
      orgUnits: appState.orgUnits,
      users: appState.appUsers,
      findings: findingStore.scanAll(),
      campaigns: appState.auditCampaigns,
      acceptedTargets: appState.workspaceAccepted,
      watchTargets: appState.workspaceWatchTargets,
      now: updatedUnit.updatedAt
    });
    appState.orgUnits[index] = updatedUnit;
    await commitFindings();
    return projectOrgUnit(appState.orgUnits[index]);
  });
  app2.delete("/api/v1/admin/org-units/:id", async (req, reply) => {
    requireAdmin(getCurrentUser(req));
    const index = appState.orgUnits.findIndex((unit) => unit.id === req.params.id);
    if (index < 0) throw new HttpProblem(404, "ORG_UNIT_NOT_FOUND", "Kh\xF4ng t\xECm th\u1EA5y \u0111\u01A1n v\u1ECB", "\u0110\u01A1n v\u1ECB kh\xF4ng t\u1ED3n t\u1EA1i.");
    const current = appState.orgUnits[index];
    if (current.type === "HEAD_OFFICE") {
      throw new HttpProblem(409, "ORG_UNIT_ROOT_PROTECTED", "Kh\xF4ng th\u1EC3 x\xF3a H\u1ED9i s\u1EDF", "H\u1ED9i s\u1EDF l\xE0 \u0111\u01A1n v\u1ECB g\u1ED1c c\u1EE7a c\u01A1 c\u1EA5u t\u1ED5 ch\u1EE9c.");
    }
    const references = dependentOrgUnitReferences(current);
    if (references.length) {
      throw new HttpProblem(409, "ORG_UNIT_HAS_DEPENDENCIES", "Ch\u01B0a th\u1EC3 x\xF3a \u0111\u01A1n v\u1ECB", `H\xE3y x\u1EED l\xFD ${references.join(", ")} tr\u01B0\u1EDBc khi x\xF3a \u0111\u01A1n v\u1ECB.`);
    }
    appState.orgUnits.splice(index, 1);
    await persistLocalState();
    return reply.code(204).send();
  });
}
var init_admin_org_units = __esm({
  async "server/src/routes/admin-org-units.ts"() {
    "use strict";
    init_access();
    init_projections();
    init_state();
    init_access_control();
    init_contracts();
    init_problem();
    init_org_unit_cascade();
    await init_persistence();
    init_finding_store();
    await init_finding_commit();
  }
});

// server/src/http/content-disposition.ts
var encodeRfc5987Value, asciiFallback, buildContentDisposition, buildInlineContentDisposition, buildAttachmentContentDisposition, INLINE_SAFE_MIME_TYPES, isInlineSafeMimeType;
var init_content_disposition = __esm({
  "server/src/http/content-disposition.ts"() {
    "use strict";
    encodeRfc5987Value = (value) => encodeURIComponent(value).replace(/['()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
    asciiFallback = (fileName) => {
      const normalized = fileName.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^\x20-\x7E]/g, "_").replace(/["\\\r\n]/g, "_").trim();
      return normalized || "evidence";
    };
    buildContentDisposition = (mode, fileName) => `${mode}; filename="${asciiFallback(fileName)}"; filename*=UTF-8''${encodeRfc5987Value(fileName.normalize("NFC"))}`;
    buildInlineContentDisposition = (fileName) => buildContentDisposition("inline", fileName);
    buildAttachmentContentDisposition = (fileName) => buildContentDisposition("attachment", fileName);
    INLINE_SAFE_MIME_TYPES = /* @__PURE__ */ new Set(["application/pdf", "image/jpeg", "image/png"]);
    isInlineSafeMimeType = (mimeType) => INLINE_SAFE_MIME_TYPES.has(mimeType.toLowerCase());
  }
});

// server/src/routes/evidence.ts
function registerEvidenceRoutes(app2) {
  app2.get("/api/v1/evidence/:driveFileId/content", async (req, reply) => {
    const user = getCurrentUser(req);
    const evidence = appState.evidences.find((item) => item.driveFileId === req.params.driveFileId && item.status === "AVAILABLE");
    if (!evidence) {
      throw new HttpProblem(404, "EVIDENCE_NOT_FOUND", "Kh\xF4ng t\xECm th\u1EA5y minh ch\u1EE9ng", "Minh ch\u1EE9ng kh\xF4ng t\u1ED3n t\u1EA1i ho\u1EB7c \u0111\xE3 b\u1ECB thu h\u1ED3i.");
    }
    getScopedFindingOrThrow(evidence.findingId, user);
    if (googleDriveService.usesGoogleDriveStorage()) {
      try {
        await googleDriveService.verifyCompletedEvidenceContent({
          driveFileId: evidence.driveFileId,
          fileName: evidence.fileName,
          mimeType: evidence.mimeType,
          sha256Checksum: evidence.sha256Checksum
        });
      } catch (error) {
        if (error instanceof HttpProblem && ["EVIDENCE_CHECKSUM_MISMATCH", "EVIDENCE_SIGNATURE_INVALID"].includes(error.code ?? "")) {
          const rejectedAt = (/* @__PURE__ */ new Date()).toISOString();
          evidence.status = "REJECTED";
          evidence.notes = "N\u1ED9i dung ngu\u1ED3n kh\xF4ng c\xF2n kh\u1EDBp b\u1EA3n minh ch\u1EE9ng \u0111\xE3 \u0111\u01B0\u1EE3c x\xE1c minh.";
          evidence.updatedAt = rejectedAt;
          const finding = findingStore.get(evidence.findingId);
          if (finding) {
            finding.evidenceCount = availableEvidencesForFinding(finding.id).length;
            finding.updatedAt = rejectedAt;
          }
          await persistLocalState();
        }
        throw error;
      }
    }
    const result = await googleDriveService.getFileContentStream(req.params.driveFileId);
    if (!result) {
      throw new HttpProblem(404, "EVIDENCE_CONTENT_NOT_FOUND", "Kh\xF4ng t\xECm th\u1EA5y n\u1ED9i dung minh ch\u1EE9ng", "Metadata t\u1ED3n t\u1EA1i nh\u01B0ng n\u1ED9i dung t\u1EC7p hi\u1EC7n kh\xF4ng kh\u1EA3 d\u1EE5ng.");
    }
    const mimeType = evidence.mimeType;
    const fileName = evidence.fileName || result.fileName;
    reply.header("Content-Disposition", isInlineSafeMimeType(mimeType) ? buildInlineContentDisposition(fileName) : buildAttachmentContentDisposition(fileName));
    reply.header("Content-Type", mimeType);
    reply.header("X-Content-Type-Options", "nosniff");
    recordUserSecurityEvent(req, user, {
      type: "DATA_EVIDENCE_DOWNLOADED",
      outcome: "SUCCESS",
      subject: evidence.findingId,
      detail: `Xem/t\u1EA3i minh ch\u1EE9ng ${fileName} c\u1EE7a h\u1ED3 s\u01A1 ${evidence.findingId}.`
    });
    await flushSecurityEvents();
    return reply.send(result.stream);
  });
}
var init_evidence2 = __esm({
  async "server/src/routes/evidence.ts"() {
    "use strict";
    init_access();
    init_state();
    init_problem();
    init_google_drive();
    init_finding_views();
    init_content_disposition();
    init_finding_support();
    await init_persistence();
    init_finding_store();
  }
});

// server/src/modules/workflow/approval-assignment.ts
function approvalCandidatesForFinding(finding, users) {
  const branchUsers = users.filter((user) => user.isActive && user.branchCode === finding.branchCode);
  return {
    branchControllers: branchUsers.filter((user) => user.roles.includes("BRANCH_CONTROLLER")),
    branchLeaders: branchUsers.filter((user) => user.roles.includes("BRANCH_LEADER")),
    internalApprovers: users.filter(
      (user) => user.isActive && (user.roles.includes("INTERNAL_APPROVER") || user.roles.includes("SUPERVISOR")) && hasFindingAccess(user, finding)
    )
  };
}
function selectIndependentApprover(submittingUserId, candidates) {
  return candidates.find((candidate) => candidate.id !== submittingUserId)?.id;
}
function approvalStageForStatus(status) {
  switch (status) {
    case "SUBMITTED_BRANCH":
      return "BRANCH_CONTROLLER";
    case "SUBMITTED_BRANCH_LEADER":
      return "BRANCH_LEADER";
    case "SUBMITTED_INTERNAL":
      return "INTERNAL_APPROVER";
    default:
      return void 0;
  }
}
function approvalStagesHeldBy(findings, userId) {
  const held = [];
  for (const finding of findings) {
    const current = approvalStageForStatus(finding.workflowStatus);
    const route = finding.approvalRoute;
    if (!current || !route) continue;
    const leaderApplies = route.requiresBranchLeaderApproval || Boolean(finding.isSpecialCase);
    for (const stage of stageOrder.slice(stageOrder.indexOf(current))) {
      if (stage === "BRANCH_LEADER" && !leaderApplies) continue;
      if (route[fieldByStage[stage]] === userId) held.push({ finding, stage, isCurrentStage: stage === current });
    }
  }
  return held;
}
function eligibleRecipientsForStage(finding, stage, actorUserId, route, users) {
  const candidates = approvalCandidatesForFinding(finding, users);
  const pool2 = stage === "BRANCH_CONTROLLER" ? candidates.branchControllers : stage === "BRANCH_LEADER" ? candidates.branchLeaders : candidates.internalApprovers;
  const taken = /* @__PURE__ */ new Set([actorUserId]);
  if (route?.assignedByUserId) taken.add(route.assignedByUserId);
  if (stage !== "BRANCH_CONTROLLER" && route?.branchControllerUserId) taken.add(route.branchControllerUserId);
  if (stage === "INTERNAL_APPROVER" && route?.branchLeaderUserId) taken.add(route.branchLeaderUserId);
  return pool2.filter((user) => !taken.has(user.id));
}
function pinnedApproverForStage(route, stage) {
  return route?.[fieldByStage[stage]];
}
function pinStageApprover(route, stage, userId, assignedAt) {
  const base = route ?? {
    requiresBranchLeaderApproval: stage === "BRANCH_LEADER",
    assignedAt
  };
  return { ...base, [fieldByStage[stage]]: userId };
}
function routeStagesFor(workflowType, isSpecialCase) {
  if (workflowType === "ONE_TIER") return ["INTERNAL_APPROVER"];
  return workflowType === "THREE_TIER" || isSpecialCase ? ["BRANCH_CONTROLLER", "BRANCH_LEADER", "INTERNAL_APPROVER"] : ["BRANCH_CONTROLLER", "INTERNAL_APPROVER"];
}
function strictestWorkflowType(left, right) {
  return workflowTypeRank[right] > workflowTypeRank[left] ? right : left;
}
function submitWorkflowType(configured, selections) {
  const requested = selections.BRANCH_LEADER ? "THREE_TIER" : selections.BRANCH_CONTROLLER ? "TWO_TIER" : "ONE_TIER";
  return strictestWorkflowType(configured, requested);
}
function addableStagesFor(configured, isSpecialCase) {
  if (configured === "ONE_TIER") return ["BRANCH_CONTROLLER", "BRANCH_LEADER"];
  return configured === "TWO_TIER" && !isSpecialCase ? ["BRANCH_LEADER"] : [];
}
function resolveApprovalRoute(finding, workflowType, actor, users, assignedAt, options = {}) {
  const candidates = approvalCandidatesForFinding(finding, users);
  const requiresBranchLeaderApproval = workflowType === "THREE_TIER" || Boolean(finding.isSpecialCase);
  const stillEligible = (pool2, userId) => userId && userId !== actor.id && pool2.some((candidate) => candidate.id === userId) ? userId : void 0;
  const controllerChoices = options.controllerUserId ? [options.controllerUserId] : [...new Set([
    stillEligible(candidates.branchControllers, options.previous?.branchControllerUserId),
    ...candidates.branchControllers.filter((candidate) => candidate.id !== actor.id).map((candidate) => candidate.id)
  ].filter((id) => Boolean(id)))];
  for (const branchControllerUserId of controllerChoices) {
    const leaderPool = candidates.branchLeaders.filter((candidate) => candidate.id !== branchControllerUserId);
    const branchLeaderUserId = requiresBranchLeaderApproval ? options.leaderUserId ?? stillEligible(leaderPool, options.previous?.branchLeaderUserId) ?? selectIndependentApprover(actor.id, leaderPool) : void 0;
    if (requiresBranchLeaderApproval && !branchLeaderUserId) continue;
    const internalPool = candidates.internalApprovers.filter((candidate) => candidate.id !== branchControllerUserId && candidate.id !== branchLeaderUserId);
    return {
      branchControllerUserId,
      branchLeaderUserId,
      internalApproverUserId: options.internalApproverUserId ?? stillEligible(internalPool, options.previous?.internalApproverUserId),
      requiresBranchLeaderApproval,
      assignedByUserId: actor.id,
      assignedAt,
      assignmentHistory: options.previous?.assignmentHistory
    };
  }
  return void 0;
}
function reassignApprovalStage(route, stage, assignedUserId, record) {
  const field = fieldByStage[stage];
  const previousUserId = route[field];
  return {
    ...route,
    [field]: assignedUserId,
    assignmentHistory: [
      ...route.assignmentHistory ?? [],
      {
        stage,
        previousUserId,
        assignedUserId,
        assignedByUserId: record.actorUserId,
        reason: record.reason,
        assignedAt: record.assignedAt,
        validUntil: record.validUntil
      }
    ]
  };
}
var fieldByStage, stageOrder, workflowTypeRank;
var init_approval_assignment = __esm({
  "server/src/modules/workflow/approval-assignment.ts"() {
    "use strict";
    init_access_control();
    fieldByStage = {
      BRANCH_CONTROLLER: "branchControllerUserId",
      BRANCH_LEADER: "branchLeaderUserId",
      INTERNAL_APPROVER: "internalApproverUserId"
    };
    stageOrder = ["BRANCH_CONTROLLER", "BRANCH_LEADER", "INTERNAL_APPROVER"];
    workflowTypeRank = { ONE_TIER: 1, TWO_TIER: 2, THREE_TIER: 3 };
  }
});

// server/src/runtime/handover.ts
function requireHandoverUser(id, label) {
  const found = appState.appUsers.find((candidate) => candidate.id === id);
  if (!found) throw new HttpProblem(404, "USER_NOT_FOUND", "Kh\xF4ng t\xECm th\u1EA5y t\xE0i kho\u1EA3n", `${label} kh\xF4ng t\u1ED3n t\u1EA1i.`);
  return found;
}
var HANDOVER_INELIGIBLE_MESSAGE, handoverStageLabels;
var init_handover2 = __esm({
  "server/src/runtime/handover.ts"() {
    "use strict";
    init_state();
    init_problem();
    HANDOVER_INELIGIBLE_MESSAGE = "Ng\u01B0\u1EDDi nh\u1EADn kh\xF4ng \u0111\u1EE7 \u0111i\u1EC1u ki\u1EC7n: thi\u1EBFu vai tr\xF2, ngo\xE0i ph\u1EA1m vi, ho\u1EB7c \u0111\xE3 gi\u1EEF m\u1ED9t b\u01B0\u1EDBc kh\xE1c c\u1EE7a h\u1ED3 s\u01A1 n\xE0y.";
    handoverStageLabels = {
      BRANCH_CONTROLLER: "Ki\u1EC3m so\xE1t chi nh\xE1nh",
      BRANCH_LEADER: "L\xE3nh \u0111\u1EA1o chi nh\xE1nh",
      INTERNAL_APPROVER: "Ph\xEA duy\u1EC7t HT"
    };
  }
});

// server/src/routes/admin-handovers.ts
import crypto20 from "node:crypto";
function registerAdminHandoverRoutes(app2) {
  app2.post("/api/v1/admin/handovers", async (req) => {
    const actor = getCurrentUser(req);
    requireAdmin(actor);
    await requireRecentStepUp(req);
    const dto = ExecuteHandoverSchema.parse(req.body);
    const from = requireHandoverUser(dto.fromUserId, "Ng\u01B0\u1EDDi b\xE0n giao");
    const to = requireHandoverUser(dto.toUserId, "Ng\u01B0\u1EDDi nh\u1EADn");
    if (from.id === to.id) {
      throw new HttpProblem(422, "HANDOVER_SAME_USER", "Ng\u01B0\u1EDDi nh\u1EADn tr\xF9ng ng\u01B0\u1EDDi b\xE0n giao", "H\xE3y ch\u1ECDn m\u1ED9t ng\u01B0\u1EDDi nh\u1EADn kh\xE1c.");
    }
    if (!to.isActive) {
      throw new HttpProblem(422, "HANDOVER_RECIPIENT_INELIGIBLE", "Ng\u01B0\u1EDDi nh\u1EADn kh\xF4ng ph\xF9 h\u1EE3p", "Ng\u01B0\u1EDDi nh\u1EADn ph\u1EA3i l\xE0 t\xE0i kho\u1EA3n \u0111ang ho\u1EA1t \u0111\u1ED9ng.");
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const skipped = [];
    const assignmentWrites = [];
    let moved = 0;
    for (const item of dto.items) {
      const skip = (code, message) => skipped.push({ findingId: item.findingId, stage: item.stage, code, message });
      const finding = findingStore.get(item.findingId);
      if (!finding || !hasFindingAccess(actor, finding)) {
        skip("FINDING_NOT_FOUND", "H\u1ED3 s\u01A1 kh\xF4ng t\u1ED3n t\u1EA1i ho\u1EB7c n\u1EB1m ngo\xE0i ph\u1EA1m vi c\u1EE7a b\u1EA1n.");
        continue;
      }
      const route = finding.approvalRoute;
      const stillHeld = Boolean(route) && approvalStagesHeldBy([finding], from.id).some((entry) => entry.stage === item.stage);
      if (!route || !stillHeld || finding.version !== item.expectedVersion) {
        skip("HANDOVER_ITEM_CHANGED", "H\u1ED3 s\u01A1 \u0111\xE3 thay \u0111\u1ED5i sau khi xem tr\u01B0\u1EDBc; h\xE3y t\u1EA3i l\u1EA1i danh s\xE1ch.");
        continue;
      }
      const eligible = eligibleRecipientsForStage(finding, item.stage, from.id, route, appState.appUsers);
      if (!eligible.some((candidate) => candidate.id === to.id)) {
        skip("HANDOVER_RECIPIENT_INELIGIBLE", HANDOVER_INELIGIBLE_MESSAGE);
        continue;
      }
      finding.approvalRoute = reassignApprovalStage(route, item.stage, to.id, {
        actorUserId: actor.id,
        reason: `B\xE0n giao: ${dto.reason}`,
        assignedAt: now
      });
      finding.version += 1;
      finding.updatedAt = now;
      const assignment = finding.approvalRoute.assignmentHistory?.at(-1);
      if (!assignment) throw new Error("APPROVAL_ASSIGNMENT_HISTORY_MISSING");
      const eventId = `evt-${crypto20.randomUUID()}`;
      recordWorkflowEvent({
        id: eventId,
        findingId: finding.id,
        command: "HANDOVER_APPROVAL",
        fromStatus: finding.workflowStatus,
        toStatus: finding.workflowStatus,
        actorUserId: actor.id,
        actorName: actor.fullName,
        actorRole: actor.primaryRole,
        notes: `B\xE0n giao b\u01B0\u1EDBc ${handoverStageLabels[item.stage]} t\u1EEB ${from.fullName} sang ${to.fullName}: ${dto.reason}`,
        createdAt: now
      });
      assignmentWrites.push({ eventId, findingId: finding.id, assignment });
      moved += 1;
    }
    if (moved > 0) {
      recordUserSecurityEvent(req, actor, {
        type: "ADMIN_HANDOVER_EXECUTED",
        outcome: "SUCCESS",
        subject: from.username,
        detail: `B\xE0n giao ${moved} b\u01B0\u1EDBc duy\u1EC7t t\u1EEB ${from.fullName} sang ${to.fullName}; b\u1ECF qua ${skipped.length}.`
      });
      await commitFindings({ approvalAssignmentHistory: assignmentWrites });
    }
    return { moved, skipped, remaining: approvalStagesHeldBy(findingStore.scanAll(), from.id).length };
  });
}
var init_admin_handovers = __esm({
  async "server/src/routes/admin-handovers.ts"() {
    "use strict";
    init_contracts();
    init_access();
    init_access_control();
    init_problem();
    init_state();
    init_approval_assignment();
    init_auth_session();
    init_handover2();
    await init_persistence();
    init_finding_store();
    await init_finding_commit();
  }
});

// server/src/runtime/finding-query.ts
function applyFindingQueryFilters(items, query) {
  const {
    channelId,
    campaignId,
    workflowStatus,
    slaStatus,
    branchCode,
    department,
    clusterName,
    errorCode,
    errorGroup,
    officerName,
    riskLevel,
    businessLine,
    unresolvedOnly,
    specialOnly,
    hasEvidence,
    dateFrom,
    dateTo,
    search
  } = query;
  let result = items;
  if (channelId) result = result.filter((f) => f.channelId === channelId || f.channelCode === channelId);
  if (campaignId) result = result.filter((f) => f.campaignId === campaignId);
  if (workflowStatus) result = result.filter((f) => f.workflowStatus === workflowStatus);
  if (slaStatus) {
    result = slaStatus === "OVERDUE" ? result.filter((f) => f.isOverdue || f.slaStatus === "OVERDUE") : result.filter((f) => !f.isOverdue && f.slaStatus === slaStatus);
  }
  if (branchCode) result = result.filter((f) => f.branchCode === branchCode);
  if (department) result = result.filter((f) => (f.department || "") === department);
  if (clusterName) result = result.filter((f) => f.clusterName === clusterName);
  if (errorCode) result = result.filter((f) => f.errorCode === errorCode);
  if (errorGroup) result = result.filter((f) => (f.errorGroup || "") === errorGroup);
  if (officerName) result = result.filter((f) => (f.officerName || "") === officerName);
  if (riskLevel) result = result.filter((f) => f.riskLevel === riskLevel);
  if (businessLine) result = result.filter((f) => f.businessLine === businessLine);
  if (unresolvedOnly === "true") result = result.filter((f) => f.workflowStatus !== "WAIVED_RESOLVED");
  if (specialOnly === "true") result = result.filter((f) => Boolean(f.isSpecialCase));
  if (hasEvidence === "YES" || hasEvidence === "NO") {
    const withEvidence = new Set(
      appState.evidences.filter((evidence) => evidence.status === "AVAILABLE").map((evidence) => evidence.findingId)
    );
    const wanted = hasEvidence === "YES";
    result = result.filter((f) => withEvidence.has(f.id) === wanted);
  }
  if (dateFrom) result = result.filter((f) => (f.auditDate || f.createdAt.slice(0, 10)) >= dateFrom);
  if (dateTo) result = result.filter((f) => (f.auditDate || f.createdAt.slice(0, 10)) <= dateTo);
  if (search) {
    const s = search.toLowerCase();
    result = result.filter((f) => f.cif.includes(s) || f.customerName.toLowerCase().includes(s) || f.errorCode.toLowerCase().includes(s) || f.branchName.toLowerCase().includes(s) || (f.clusterName ?? "").toLowerCase().includes(s));
  }
  return result;
}
var init_finding_query = __esm({
  "server/src/runtime/finding-query.ts"() {
    "use strict";
    init_state();
  }
});

// server/src/runtime/dashboard-summary.ts
async function readScopedFindingsForAnalytics(user, query = {}) {
  if (findingsReadPath === "sql" && findingRecords) {
    return findingRecords.listAll({ user, query });
  }
  return applyFindingQueryFilters(findingStore.inScope(user), query);
}
async function getDashboardSummaryForUser(user, query = {}) {
  const scoped = await readScopedFindingsForAnalytics(user, query);
  const active = scoped.filter((f) => f.workflowStatus !== "WAIVED_RESOLVED");
  const resolved = scoped.filter((f) => f.workflowStatus === "WAIVED_RESOLVED");
  const totalExposure = scoped.reduce((acc, f) => acc + (f.exposureAmount || 0), 0);
  const resolvedExposure = resolved.reduce((acc, f) => acc + (f.exposureAmount || 0), 0);
  const summary = {
    totalFindings: scoped.length,
    activeFindings: active.length,
    pendingRemediation: scoped.filter((f) => f.workflowStatus === "PENDING").length,
    submittedBranch: scoped.filter((f) => f.workflowStatus === "SUBMITTED_BRANCH").length,
    submittedInternal: scoped.filter((f) => f.workflowStatus === "SUBMITTED_INTERNAL").length,
    rejected: scoped.filter((f) => f.workflowStatus === "REJECTED").length,
    waivedResolved: resolved.length,
    onTrackCount: scoped.filter((f) => f.slaStatus === "ON_TRACK").length,
    dueSoonCount: scoped.filter((f) => f.slaStatus === "DUE_SOON").length,
    // `isOverdue` là cờ suy ra lúc chạy và có thể bật trước khi `slaStatus` được ghi lại; giao diện
    // đọc cả hai, nên thẻ số cũng phải đọc cả hai, nếu không con số sẽ chỏi với danh sách bên dưới.
    overdueCount: scoped.filter((f) => f.isOverdue || f.slaStatus === "OVERDUE").length,
    totalExposureAmount: totalExposure,
    resolvedExposureAmount: resolvedExposure,
    remediationRatePercent: scoped.length ? Math.round(resolved.length / scoped.length * 100) : 0
  };
  return summary;
}
var init_dashboard_summary = __esm({
  async "server/src/runtime/dashboard-summary.ts"() {
    "use strict";
    await init_ledgers();
    init_finding_query();
    init_finding_store();
  }
});

// server/src/routes/dashboards.ts
async function bootstrapFor(user) {
  return {
    channels: appState.reportChannels.filter((channel) => channel.isActive),
    campaigns: appState.auditCampaigns.filter((campaign) => canAccessCampaign(user, campaign)),
    branches: getScopedBranchesForUser(user),
    summary: await getDashboardSummaryForUser(user),
    work: getMyWorkForUser(user)
  };
}
function registerDashboardRoutes(app2) {
  app2.get("/api/v1/dashboards/summary", async (req) => {
    const query = req.query ?? {};
    return getDashboardSummaryForUser(getCurrentUser(req), query);
  });
  app2.get("/api/v1/bootstrap", async (req) => bootstrapFor(getCurrentUser(req)));
}
var init_dashboards2 = __esm({
  async "server/src/routes/dashboards.ts"() {
    "use strict";
    init_access();
    init_state();
    init_campaign_service();
    init_projections();
    init_workspace();
    await init_dashboard_summary();
  }
});

// server/src/modules/ingestion/staged-import-background.ts
function createStagedImportCheckpointEvent(job) {
  if (job.remainingRows <= 0) return null;
  return {
    eventType: "STAGED_IMPORT_CHECKPOINT",
    aggregateType: "IMPORT_BATCH",
    aggregateId: job.batchId,
    payload: { batchId: job.batchId, userId: job.userId, maxRows: job.maxRows, checkpointRowNumber: job.checkpointRowNumber },
    dedupeKey: `staged-import:${job.batchId}:${job.checkpointRowNumber}`
  };
}
var init_staged_import_background = __esm({
  "server/src/modules/ingestion/staged-import-background.ts"() {
    "use strict";
  }
});

// server/src/modules/ingestion/finding-document-import.ts
import JSZip2 from "jszip";
function assertUploadSize2(buffer) {
  if (buffer.length > MAX_UPLOAD_BYTES2) throw new FindingDocumentImportError("T\u1EC7p t\u1EA3i l\xEAn v\u01B0\u1EE3t qu\xE1 gi\u1EDBi h\u1EA1n 25 MB.");
}
function assertSafeZip2(zip) {
  const entries = Object.values(zip.files);
  if (entries.length > MAX_ZIP_ENTRIES2) throw new FindingDocumentImportError("T\u1EC7p n\xE9n ch\u1EE9a qu\xE1 nhi\u1EC1u m\u1EE5c d\u1EEF li\u1EC7u.");
  let totalUncompressed = 0;
  for (const entry of entries) {
    const item = entry;
    const metadata = item._data;
    const compressed = metadata?.compressedSize ?? 0;
    const uncompressed = metadata?.uncompressedSize ?? 0;
    totalUncompressed += uncompressed;
    if (!item.dir && compressed > 0 && uncompressed / compressed > MAX_ZIP_COMPRESSION_RATIO2) {
      throw new FindingDocumentImportError("T\u1EC7p n\xE9n c\xF3 t\u1EF7 l\u1EC7 gi\u1EA3i n\xE9n b\u1EA5t th\u01B0\u1EDDng.");
    }
  }
  if (totalUncompressed > MAX_ZIP_UNCOMPRESSED_BYTES2) throw new FindingDocumentImportError("N\u1ED9i dung gi\u1EA3i n\xE9n v\u01B0\u1EE3t qu\xE1 gi\u1EDBi h\u1EA1n an to\xE0n.");
}
async function parseFindingDocx(buffer) {
  assertUploadSize2(buffer);
  let zip;
  try {
    zip = await JSZip2.loadAsync(buffer);
  } catch {
    throw new FindingDocumentImportError("T\u1EC7p DOCX kh\xF4ng h\u1EE3p l\u1EC7 ho\u1EB7c kh\xF4ng th\u1EC3 m\u1EDF.");
  }
  assertSafeZip2(zip);
  const document = zip.file("word/document.xml");
  if (!document) throw new FindingDocumentImportError("T\u1EC7p DOCX kh\xF4ng c\xF3 n\u1ED9i dung \u0111\u1EC3 b\xF3c t\xE1ch.");
  const xml = await document.async("string");
  if (Buffer.byteLength(xml, "utf8") > MAX_EXTRACTED_TEXT_BYTES2) throw new FindingDocumentImportError("V\u0103n b\u1EA3n DOCX v\u01B0\u1EE3t qu\xE1 gi\u1EDBi h\u1EA1n tr\xEDch xu\u1EA5t.");
  const tables = xml.match(/<w:tbl\b[\s\S]*?<\/w:tbl>/g) ?? [];
  for (const table of tables) {
    const rows = (table.match(/<w:tr\b[\s\S]*?<\/w:tr>/g) ?? []).map((row) => (row.match(/<w:tc\b[\s\S]*?<\/w:tc>/g) ?? []).map(cellText));
    if (rows.length < 2) continue;
    const headers = rows[0].map(normalize);
    const column = (key) => headers.findIndex((header) => aliases[key].some((alias) => header === alias || header.includes(alias)));
    const columns = Object.fromEntries(Object.keys(aliases).map((key) => [key, column(key)]));
    if (columns.cif < 0 || columns.customerName < 0 || columns.branchCode < 0 || columns.errorCode < 0) continue;
    const parsed = [];
    rows.slice(1).forEach((row, rowIndex) => {
      const at = (key) => columns[key] < 0 ? "" : (row[columns[key]] || "").trim();
      const cif = at("cif").replace(/\s+/g, "");
      const customerName = at("customerName");
      const branchCode = at("branchCode").replace(/^[A-Z](?=\d)/i, "");
      const codes = at("errorCode").split(/[,;\n]+/).map((code) => code.trim().toUpperCase()).filter(Boolean);
      if (!cif || !customerName || !branchCode || !codes.length) return;
      codes.forEach((errorCode) => parsed.push({
        rowNumber: rowIndex + 2,
        cif,
        customerName,
        branchCode,
        branchName: at("branchName") || `Chi nh\xE1nh ${branchCode}`,
        department: at("department") || void 0,
        decisionNo: at("decisionNo") || void 0,
        errorCode,
        errorTitle: at("errorTitle") || `Sai s\xF3t ${errorCode}`,
        description: at("description") || at("errorTitle") || `Sai s\xF3t ${errorCode} \u0111\u01B0\u1EE3c tr\xEDch xu\u1EA5t t\u1EEB DOCX.`
      }));
    });
    if (parsed.length) return parsed;
  }
  throw new FindingDocumentImportError("Kh\xF4ng t\xECm th\u1EA5y b\u1EA3ng DOCX c\xF3 \u0111\u1EE7 c\u1ED9t T\xEAn kh\xE1ch h\xE0ng, CIF, M\xE3 chi nh\xE1nh v\xE0 M\xE3 sai s\xF3t.");
}
async function parseFindingPdf(buffer) {
  assertUploadSize2(buffer);
  try {
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const document = await pdfjs.getDocument({ data: new Uint8Array(buffer) }).promise;
    if (document.numPages > MAX_PDF_PAGES2) throw new FindingDocumentImportError("PDF v\u01B0\u1EE3t qu\xE1 gi\u1EDBi h\u1EA1n 100 trang.");
    let extractedBytes = 0;
    const pages = await Promise.all(Array.from({ length: document.numPages }, async (_, index) => {
      const page = await document.getPage(index + 1);
      const content = await page.getTextContent();
      const text2 = cleanPdfText(content.items.map((item) => "str" in item ? item.str : "").join(" "));
      extractedBytes += Buffer.byteLength(text2, "utf8");
      if (extractedBytes > MAX_EXTRACTED_TEXT_BYTES2) throw new FindingDocumentImportError("V\u0103n b\u1EA3n PDF v\u01B0\u1EE3t qu\xE1 gi\u1EDBi h\u1EA1n tr\xEDch xu\u1EA5t.");
      return text2;
    }));
    const text = pages.filter(Boolean).join("\n");
    const rows = [];
    const segments = text.split(/(?=(?:CIF|Mã\s*KH)\s*[:#-]?\s*[A-Z0-9.-]{3,20})/i).filter(Boolean);
    segments.forEach((segment, segmentIndex) => {
      const cifMatch = segment.match(/(?:CIF|Mã\s*KH)\s*[:#-]?\s*([A-Z0-9.-]{3,20})/i);
      if (!cifMatch) return;
      const cif = cifMatch[1].replace(/\s+/g, "");
      const customerName = segment.slice(0, segment.indexOf(cifMatch[0])).replace(/^.*?[:：]\s*/, "").trim() || `Kh\xE1ch h\xE0ng ${cif}`;
      const branch = segment.match(/(?:Mã\s*chi\s*nhánh|Mã\s*CN)\s*[:#-]?\s*([A-Z]?\d{3,4})/i)?.[1]?.replace(/^[A-Z](?=\d)/i, "");
      if (!branch) return;
      const branchName = segment.match(/Tên\s*chi\s*nhánh\s*[:：-]?\s*([^\n]+?)(?=\s+(?:Mã\s*chi|CIF|Mã\s*KH)\b|$)/i)?.[1]?.trim();
      const decisionNo = segment.match(/(?:Số\s*quyết\s*định|Quyết\s*định|Số\s*QĐ)\s*[:：-]?\s*([^\n]+?)(?=\s+(?:Mã\s*chi|CIF|Mã\s*KH)\b|$)/i)?.[1]?.trim();
      const codes = [...segment.matchAll(/\b((?:TD|PNTD)\d{2}(?:\.\d{2})?)\b/gi)];
      codes.forEach((match, codeIndex) => {
        const code = match[1].toUpperCase();
        const nextCodeAt = codes[codeIndex + 1]?.index ?? segment.length;
        const detail = cleanPdfText(segment.slice((match.index ?? 0) + match[0].length, nextCodeAt)).replace(/^\s*[-:–]\s*/, "").trim();
        rows.push({
          rowNumber: segmentIndex + 1,
          cif,
          customerName,
          branchCode: branch,
          branchName: branchName || `Chi nh\xE1nh ${branch}`,
          decisionNo,
          errorCode: code,
          errorTitle: detail.split(/[.;]/)[0]?.trim() || `Sai s\xF3t ${code}`,
          description: detail || `Sai s\xF3t ${code} \u0111\u01B0\u1EE3c tr\xEDch xu\u1EA5t t\u1EEB PDF.`
        });
      });
    });
    if (!rows.length) throw new FindingDocumentImportError("Kh\xF4ng t\xECm th\u1EA5y d\u1EEF li\u1EC7u CIF, m\xE3 chi nh\xE1nh v\xE0 m\xE3 sai s\xF3t trong PDF. N\u1EBFu \u0111\xE2y l\xE0 b\u1EA3n scan, h\xE3y d\xF9ng PDF c\xF3 OCR ho\u1EB7c nh\u1EADp th\u1EE7 c\xF4ng.");
    return rows;
  } catch (error) {
    if (error instanceof FindingDocumentImportError) throw error;
    throw new FindingDocumentImportError("Kh\xF4ng th\u1EC3 \u0111\u1ECDc v\u0103n b\u1EA3n trong PDF. N\u1EBFu \u0111\xE2y l\xE0 b\u1EA3n scan, h\xE3y d\xF9ng PDF c\xF3 OCR ho\u1EB7c nh\u1EADp th\u1EE7 c\xF4ng.");
  }
}
var FindingDocumentImportError, MAX_UPLOAD_BYTES2, MAX_ZIP_ENTRIES2, MAX_ZIP_UNCOMPRESSED_BYTES2, MAX_ZIP_COMPRESSION_RATIO2, MAX_PDF_PAGES2, MAX_EXTRACTED_TEXT_BYTES2, decodeXml2, cellText, normalize, aliases, cleanPdfText;
var init_finding_document_import = __esm({
  "server/src/modules/ingestion/finding-document-import.ts"() {
    "use strict";
    FindingDocumentImportError = class extends Error {
      constructor(message) {
        super(message);
        this.name = "FindingDocumentImportError";
      }
    };
    MAX_UPLOAD_BYTES2 = 25 * 1024 * 1024;
    MAX_ZIP_ENTRIES2 = 2e3;
    MAX_ZIP_UNCOMPRESSED_BYTES2 = 20 * 1024 * 1024;
    MAX_ZIP_COMPRESSION_RATIO2 = 100;
    MAX_PDF_PAGES2 = 100;
    MAX_EXTRACTED_TEXT_BYTES2 = 5 * 1024 * 1024;
    decodeXml2 = (value) => value.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'");
    cellText = (xml) => decodeXml2([...xml.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)].map((match) => match[1]).join(" ")).replace(/\s+/g, " ").trim();
    normalize = (value) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    aliases = {
      cif: ["cif", "ma kh", "ma khach hang"],
      customerName: ["ten khach hang", "ten kh"],
      branchCode: ["ma chi nhanh", "ma cn"],
      branchName: ["ten chi nhanh", "chi nhanh"],
      department: ["phong pgd", "phong", "pgd"],
      decisionNo: ["so quyet dinh", "quyet dinh", "so qd"],
      errorCode: ["ma sai sot", "ma loi", "ma ss"],
      errorTitle: ["ten sai sot", "noi dung sai sot", "tieu de"],
      description: ["mo ta chi tiet", "chi tiet sai sot", "mo ta"]
    };
    cleanPdfText = (value) => value.replace(/\s+/g, " ").trim();
  }
});

// server/src/runtime/capabilities.ts
function requireAppCapability(user, capability) {
  if (!hasAppCapability(user.roles, capability)) {
    requireRoles(user, [...APP_CAPABILITY_ROLES[capability]]);
  }
}
var init_capabilities = __esm({
  "server/src/runtime/capabilities.ts"() {
    "use strict";
    init_contracts();
    init_access_control();
  }
});

// server/src/runtime/staged-import.ts
function stagedImportBatchOrThrow(batchId, user) {
  const batch = appState.importBatches.find((item) => item.id === batchId);
  if (!batch) throw new HttpProblem(404, "IMPORT_BATCH_NOT_FOUND", "Kh\xF4ng t\xECm th\u1EA5y l\xF4 nh\u1EADp", "L\xF4 nh\u1EADp staging kh\xF4ng t\u1ED3n t\u1EA1i.");
  const campaign = batch.campaignId ? appState.auditCampaigns.find((item) => item.id === batch.campaignId) : void 0;
  if (campaign && !canAccessCampaign(user, campaign)) {
    throw new HttpProblem(403, "SCOPE_FORBIDDEN", "Kh\xF4ng thu\u1ED9c ph\u1EA1m vi d\u1EEF li\u1EC7u", "B\u1EA1n kh\xF4ng c\xF3 quy\u1EC1n x\u1EED l\xFD l\xF4 nh\u1EADp c\u1EE7a chuy\xEAn \u0111\u1EC1 n\xE0y.");
  }
  return batch;
}
function stagedImportRemainingRows(batchId) {
  return appState.stagingRows.filter((row) => row.batchId === batchId && row.isValid && row.commitStatus === "PENDING").length;
}
var init_staged_import = __esm({
  "server/src/runtime/staged-import.ts"() {
    "use strict";
    init_state();
    init_problem();
    init_campaign_service();
  }
});

// server/src/runtime/staged-import-commit.ts
import { z as z15 } from "zod";
async function commitStagedFindingImport(batchId, user, dto, options = {}) {
  const batch = stagedImportBatchOrThrow(batchId, user);
  if (batch.status === "COMMITTED") {
    return { ...batch, remainingRows: 0, idempotentReplay: true };
  }
  const isBackgroundCheckpoint = options.expectedCheckpointRowNumber !== void 0;
  if (isBackgroundCheckpoint) {
    if (!batch.backgroundProcessing) {
      throw new HttpProblem(409, "IMPORT_BACKGROUND_NOT_ACTIVE", "L\xF4 nh\u1EADp n\u1EC1n kh\xF4ng c\xF2n ho\u1EA1t \u0111\u1ED9ng", "S\u1EF1 ki\u1EC7n n\u1EC1n kh\xF4ng c\xF2n ph\xF9 h\u1EE3p v\u1EDBi tr\u1EA1ng th\xE1i hi\u1EC7n t\u1EA1i c\u1EE7a l\xF4 nh\u1EADp.");
    }
    const currentCheckpoint = batch.checkpointRowNumber ?? 0;
    if (currentCheckpoint > options.expectedCheckpointRowNumber) {
      return { ...batch, remainingRows: stagedImportRemainingRows(batch.id), idempotentReplay: true };
    }
    if (currentCheckpoint < options.expectedCheckpointRowNumber) {
      throw new HttpProblem(409, "IMPORT_BACKGROUND_CHECKPOINT_STALE", "Checkpoint n\u1EC1n kh\xF4ng h\u1EE3p l\u1EC7", "S\u1EF1 ki\u1EC7n n\u1EC1n kh\xF4ng \u0111\u01B0\u1EE3c b\u1ECF qua checkpoint ch\u01B0a ho\xE0n t\u1EA5t.");
    }
  } else if (batch.backgroundProcessing) {
    throw new HttpProblem(409, "IMPORT_BACKGROUND_IN_PROGRESS", "L\xF4 nh\u1EADp \u0111ang ch\u1EA1y n\u1EC1n", "Kh\xF4ng th\u1EC3 ch\u1EA1y \u0111\u1ED3ng th\u1EDDi checkpoint th\u1EE7 c\xF4ng v\xE0 worker n\u1EC1n.");
  }
  const rows = appState.stagingRows.filter((row) => row.batchId === batch.id).sort((left, right) => left.rowNumber - right.rowNumber);
  if (batch.errorRowsCount > 0 && !dto.allowPartial) {
    throw new HttpProblem(409, "IMPORT_STAGING_HAS_ERRORS", "L\xF4 staging c\xF2n l\u1ED7i", "S\u1EEDa c\xE1c d\xF2ng l\u1ED7i ho\u1EB7c x\xE1c nh\u1EADn ch\u1EC9 commit c\xE1c d\xF2ng h\u1EE3p l\u1EC7.");
  }
  const candidates = rows.filter((row) => row.isValid && row.commitStatus === "PENDING").slice(0, dto.maxRows);
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const seenKeys = new Set(findingStore.scanAll().map((item) => buildFindingBusinessKey(item)));
  const imported = [];
  let duplicates = 0;
  for (const row of candidates) {
    const parsed = row.parsedData;
    const key = buildFindingBusinessKey(parsed);
    if (seenKeys.has(key)) {
      row.commitStatus = "DUPLICATE";
      row.errors.push({ rowNumber: row.rowNumber, fieldKey: "row", fieldLabel: "D\xF2ng d\u1EEF li\u1EC7u", rawValue: row.rawData, errorCode: "IMPORT_DUPLICATE", errorMessage: "D\xF2ng tr\xF9ng v\u1EDBi h\u1ED3 s\u01A1 \u0111\xE3 t\u1ED3n t\u1EA1i t\u1EA1i th\u1EDDi \u0111i\u1EC3m commit.", isBlocking: false });
      duplicates += 1;
      continue;
    }
    seenKeys.add(key);
    const id = row.clientId && !findingStore.get(row.clientId) ? row.clientId : void 0;
    imported.push(ensureFindingSubItems(normalizeFindingSpecialCase({
      ...createFindingFromDto(parsed, user, id),
      importBatchId: batch.id,
      importedByUserId: user.id,
      importedByName: user.fullName,
      importedAt: now,
      importSourceType: batch.sourceType,
      importSourceFileName: batch.fileName
    })));
  }
  await ensureFindingDriveFolders(imported);
  findingStore.addNewest(...imported);
  for (const row of candidates) {
    if (row.commitStatus === "PENDING") {
      row.commitStatus = "COMMITTED";
      row.committedAt = now;
    }
  }
  const remainingRows = stagedImportRemainingRows(batch.id);
  batch.committedFindingsCount = (batch.committedFindingsCount ?? 0) + imported.length;
  batch.committedDuplicateCount = (batch.committedDuplicateCount ?? 0) + duplicates;
  batch.checkpointRowNumber = candidates.at(-1)?.rowNumber ?? batch.checkpointRowNumber;
  batch.status = remainingRows === 0 ? "COMMITTED" : "COMMITTING";
  if (batch.status === "COMMITTED") batch.committedAt = now;
  let nextBackgroundEvent = null;
  if (isBackgroundCheckpoint) {
    if (remainingRows === 0) {
      delete batch.backgroundProcessing;
      delete batch.backgroundCheckpointSize;
    } else {
      nextBackgroundEvent = createStagedImportCheckpointEvent({
        batchId: batch.id,
        userId: batch.uploadedByUserId,
        checkpointRowNumber: batch.checkpointRowNumber ?? 0,
        maxRows: batch.backgroundCheckpointSize ?? dto.maxRows,
        remainingRows
      });
    }
  }
  const response = { ...batch, remainingRows, committedThisCheckpoint: imported.length, duplicateThisCheckpoint: duplicates };
  await commitFindings({
    ...options.idempotency ? { completeIdempotency: { context: options.idempotency, response } } : {},
    ...nextBackgroundEvent ? { outboxEvents: [nextBackgroundEvent] } : {}
  });
  return response;
}
async function runStagedImportBackgroundCheckpoint(payload) {
  const parsed = z15.object({
    batchId: z15.string().min(1),
    userId: z15.string().min(1),
    maxRows: z15.number().int().min(1).max(1e3),
    checkpointRowNumber: z15.number().int().nonnegative()
  }).parse(payload);
  const user = appState.appUsers.find((item) => item.id === parsed.userId);
  if (!user) throw new HttpProblem(409, "IMPORT_BACKGROUND_USER_NOT_FOUND", "Kh\xF4ng t\xECm th\u1EA5y ng\u01B0\u1EDDi nh\u1EADp", "Worker kh\xF4ng th\u1EC3 x\u1EED l\xFD l\xF4 khi t\xE0i kho\u1EA3n ng\u01B0\u1EDDi nh\u1EADp kh\xF4ng c\xF2n t\u1ED3n t\u1EA1i.");
  requireAppCapability(user, "IMPORT_FINDINGS");
  return commitStagedFindingImport(parsed.batchId, user, { maxRows: parsed.maxRows, allowPartial: false }, {
    expectedCheckpointRowNumber: parsed.checkpointRowNumber
  });
}
var init_staged_import_commit = __esm({
  async "server/src/runtime/staged-import-commit.ts"() {
    "use strict";
    init_contracts();
    init_staged_import();
    init_problem();
    init_state();
    init_finding_support();
    init_staged_import_background();
    init_capabilities();
    init_finding_store();
    await init_finding_commit();
  }
});

// server/src/routes/imports.ts
import crypto21 from "node:crypto";
function stagedRowForFindingImport(rawData, batchId, rowNumber) {
  const parsed = WebFormFindingSchema.safeParse(rawData);
  if (parsed.success) {
    return {
      id: `stage-${crypto21.randomUUID()}`,
      batchId,
      rowNumber,
      rawData,
      parsedData: parsed.data,
      isValid: true,
      errors: [],
      commitStatus: "PENDING"
    };
  }
  return {
    id: `stage-${crypto21.randomUUID()}`,
    batchId,
    rowNumber,
    rawData,
    parsedData: {},
    isValid: false,
    errors: parsed.error.issues.map((issue) => ({
      rowNumber,
      fieldKey: issue.path.map(String).join(".") || "row",
      fieldLabel: issue.path.map(String).join(".") || "D\xF2ng d\u1EEF li\u1EC7u",
      rawValue: issue.path.length === 1 ? rawData[String(issue.path[0])] : rawData,
      errorCode: issue.code,
      errorMessage: issue.message,
      isBlocking: true
    }))
  };
}
function registerImportRoutes(app2) {
  app2.post("/api/v1/imports/findings/stage", async (req, reply) => {
    const user = getCurrentUser(req);
    requireAppCapability(user, "IMPORT_FINDINGS");
    const dto = StageFindingImportSchema.parse(req.body);
    const idempotency = await idempotencyContext(req, user, dto);
    if (idempotency.replay) return reply.code(201).send(idempotency.replay);
    const candidateChannelId = dto.rows.map((row) => String(row.channelId ?? "")).find(Boolean);
    const channel = appState.reportChannels.find((item) => item.id === candidateChannelId);
    if (!channel) throw new HttpProblem(422, "IMPORT_CHANNEL_INVALID", "Lo\u1EA1i b\xE1o c\xE1o kh\xF4ng h\u1EE3p l\u1EC7", "M\u1ED7i l\xF4 staging ph\u1EA3i ch\u1EE9a m\xE3 lo\u1EA1i b\xE1o c\xE1o h\u1EE3p l\u1EC7.");
    const candidateCampaignId = dto.rows.map((row) => String(row.campaignId ?? "")).find(Boolean) || void 0;
    const campaign = candidateCampaignId ? appState.auditCampaigns.find((item) => item.id === candidateCampaignId) : void 0;
    if (candidateCampaignId && !campaign) throw new HttpProblem(422, "IMPORT_CAMPAIGN_INVALID", "Chuy\xEAn \u0111\u1EC1 kh\xF4ng h\u1EE3p l\u1EC7", "Chuy\xEAn \u0111\u1EC1 c\u1EE7a l\xF4 staging kh\xF4ng t\u1ED3n t\u1EA1i.");
    if (campaign && !canAccessCampaign(user, campaign)) throw new HttpProblem(403, "SCOPE_FORBIDDEN", "Kh\xF4ng thu\u1ED9c ph\u1EA1m vi d\u1EEF li\u1EC7u", "B\u1EA1n kh\xF4ng c\xF3 quy\u1EC1n nh\u1EADp d\u1EEF li\u1EC7u cho chuy\xEAn \u0111\u1EC1 n\xE0y.");
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const batchId = `batch-${crypto21.randomUUID()}`;
    const rows = dto.rows.map((row, index) => ({
      ...stagedRowForFindingImport(row, batchId, index + 1),
      ...dto.clientIds ? { clientId: dto.clientIds[index] } : {}
    }));
    const invalidRows = rows.filter((row) => !row.isValid);
    const batch = {
      id: batchId,
      channelId: channel.id,
      channelName: channel.name,
      campaignId: candidateCampaignId,
      channelVersionId: channel.currentVersionId || "v1",
      fileName: dto.sourceFileName,
      sourceType: dto.sourceType,
      totalRows: rows.length,
      validRowsCount: rows.length - invalidRows.length,
      errorRowsCount: invalidRows.length,
      status: invalidRows.length > 0 ? "VALIDATED_WITH_ERRORS" : "READY_TO_COMMIT",
      uploadedByUserId: user.id,
      uploadedByName: user.fullName,
      createdAt: now,
      checkpointRowNumber: 0,
      committedFindingsCount: 0,
      committedDuplicateCount: 0
    };
    appState.stagingRows.push(...rows);
    appState.importBatches.unshift(batch);
    await persistLocalState({
      completeIdempotency: { context: idempotency, response: batch, status: 201 }
    });
    return reply.code(201).send(batch);
  });
  app2.get("/api/v1/imports/findings/:batchId/staging", async (req) => {
    const user = getCurrentUser(req);
    requireAppCapability(user, "IMPORT_FINDINGS");
    const batch = stagedImportBatchOrThrow(req.params.batchId, user);
    const items = appState.stagingRows.filter((row) => row.batchId === batch.id).sort((left, right) => left.rowNumber - right.rowNumber);
    return { batch, items, total: items.length };
  });
  app2.post("/api/v1/imports/findings/:batchId/background", async (req, reply) => {
    const user = getCurrentUser(req);
    requireAppCapability(user, "IMPORT_FINDINGS");
    if (!postgresOutbox) {
      throw new HttpProblem(503, "BACKGROUND_IMPORT_REQUIRES_POSTGRES", "Nh\u1EADp n\u1EC1n ch\u01B0a s\u1EB5n s\xE0ng", "Ch\u1EE9c n\u0103ng n\xE0y ch\u1EC9 ch\u1EA1y khi PostgreSQL outbox b\u1EC1n v\u1EEFng \u0111\xE3 \u0111\u01B0\u1EE3c c\u1EA5u h\xECnh.");
    }
    const dto = ScheduleStagedFindingImportSchema.parse(req.body);
    const idempotency = await idempotencyContext(req, user, dto);
    if (idempotency.replay) return reply.code(202).send(idempotency.replay);
    const batch = stagedImportBatchOrThrow(req.params.batchId, user);
    if (batch.status === "COMMITTED") {
      const response2 = { ...batch, remainingRows: 0, idempotentReplay: true };
      await persistLocalState({ completeIdempotency: { context: idempotency, response: response2, status: 202 } });
      return reply.code(202).send(response2);
    }
    if (batch.backgroundProcessing) {
      throw new HttpProblem(409, "IMPORT_BACKGROUND_IN_PROGRESS", "L\xF4 nh\u1EADp \u0111ang ch\u1EA1y n\u1EC1n", "L\xF4 nh\u1EADp n\xE0y \u0111\xE3 c\xF3 worker n\u1EC1n \u0111ang x\u1EED l\xFD.");
    }
    if (batch.errorRowsCount > 0) {
      throw new HttpProblem(409, "IMPORT_STAGING_HAS_ERRORS", "L\xF4 staging c\xF2n l\u1ED7i", "S\u1EEDa c\xE1c d\xF2ng l\u1ED7i tr\u01B0\u1EDBc khi chuy\u1EC3n l\xF4 sang ch\u1EA1y n\u1EC1n.");
    }
    const remainingRows = stagedImportRemainingRows(batch.id);
    const event = createStagedImportCheckpointEvent({
      batchId: batch.id,
      userId: batch.uploadedByUserId,
      checkpointRowNumber: batch.checkpointRowNumber ?? 0,
      maxRows: dto.maxRows,
      remainingRows
    });
    batch.backgroundProcessing = remainingRows > 0;
    batch.backgroundCheckpointSize = dto.maxRows;
    batch.status = remainingRows === 0 ? "COMMITTED" : "COMMITTING";
    const response = { ...batch, remainingRows };
    await persistLocalState({
      completeIdempotency: { context: idempotency, response, status: 202 },
      ...event ? { outboxEvents: [event] } : {}
    });
    return reply.code(202).send(response);
  });
  app2.post("/api/v1/imports/findings/:batchId/commit", async (req, reply) => {
    const user = getCurrentUser(req);
    requireAppCapability(user, "IMPORT_FINDINGS");
    const dto = CommitStagedFindingImportSchema.parse(req.body);
    const idempotency = await idempotencyContext(req, user, dto);
    if (idempotency.replay) return reply.send(idempotency.replay);
    return commitStagedFindingImport(req.params.batchId, user, dto, { idempotency });
  });
  app2.get("/api/v1/imports/batches", async (req) => {
    const user = getCurrentUser(req);
    requireRoles(user, ["ADMIN", "INTERNAL_OFFICER", "SUPERVISOR"]);
    const { campaignId, channelId } = req.query;
    const items = appState.importBatches.filter((batch) => {
      if (campaignId && batch.campaignId !== campaignId) return false;
      if (channelId && batch.channelId !== channelId) return false;
      const campaign = batch.campaignId ? appState.auditCampaigns.find((item) => item.id === batch.campaignId) : void 0;
      return !campaign || canAccessCampaign(user, campaign);
    });
    return { items, total: items.length };
  });
  app2.post("/api/v1/imports/findings", async (req, reply) => {
    const user = getCurrentUser(req);
    requireAppCapability(user, "IMPORT_FINDINGS");
    const batch = BulkFindingImportSchema.parse(req.body);
    const idempotency = batch.sourceType === "API_BULK" ? void 0 : await idempotencyContext(req, user, batch);
    const replay = idempotency?.replay;
    if (replay) {
      return reply.code(201).send({
        ...replay,
        findings: findingStore.byImportBatch(replay.batchId)
      });
    }
    const imported = [];
    let duplicateCount = 0;
    const batchId = `batch-${crypto21.randomUUID()}`;
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const seenKeys = new Set(findingStore.scanAll().map((item) => buildFindingBusinessKey(item)));
    for (const [index, row] of batch.rows.entries()) {
      const key = buildFindingBusinessKey(row);
      if (seenKeys.has(key)) {
        duplicateCount += 1;
        continue;
      }
      seenKeys.add(key);
      const asked = batch.clientIds?.[index];
      const id = asked && !findingStore.get(asked) ? asked : void 0;
      imported.push(ensureFindingSubItems(normalizeFindingSpecialCase({
        ...createFindingFromDto(row, user, id),
        importBatchId: batchId,
        importedByUserId: user.id,
        importedByName: user.fullName,
        importedAt: now,
        importSourceType: batch.sourceType,
        importSourceFileName: batch.sourceFileName
      })));
    }
    if (batch.atomic && duplicateCount > 0) {
      throw new HttpProblem(409, "IMPORT_BATCH_DUPLICATE", "L\xF4 nh\u1EADp c\xF3 d\u1EEF li\u1EC7u tr\xF9ng", `Ph\xE1t hi\u1EC7n ${duplicateCount} d\xF2ng tr\xF9ng v\u1EDBi d\u1EEF li\u1EC7u hi\u1EC7n c\xF3. L\xF4 nguy\xEAn t\u1EED ch\u01B0a ghi d\u1EEF li\u1EC7u n\xE0o.`);
    }
    const channel = appState.reportChannels.find((item) => item.id === batch.rows[0].channelId);
    await ensureFindingDriveFolders(imported);
    findingStore.addNewest(...imported);
    appState.importBatches.unshift({
      id: batchId,
      channelId: channel.id,
      channelName: channel.name,
      campaignId: batch.rows[0].campaignId,
      channelVersionId: channel.currentVersionId || "v1",
      fileName: batch.sourceFileName,
      sourceType: batch.sourceType,
      totalRows: batch.rows.length,
      validRowsCount: imported.length,
      errorRowsCount: duplicateCount,
      status: "COMMITTED",
      uploadedByUserId: user.id,
      uploadedByName: user.fullName,
      createdAt: now,
      committedAt: now,
      committedFindingsCount: imported.length
    });
    const response = {
      batchId,
      sourceFileName: batch.sourceFileName,
      customerCount: uniqueCustomerCount(imported),
      findingCount: imported.length,
      duplicateCount,
      findings: imported
    };
    await commitFindings(idempotency ? { completeIdempotency: { context: idempotency, response: { ...response, findings: [] }, status: 201 } } : void 0);
    return reply.code(201).send(response);
  });
  app2.post("/api/v1/imports/findings/docx-preview", async (req, reply) => {
    const user = getCurrentUser(req);
    requireRoles(user, ["ADMIN", "INTERNAL_OFFICER", "SUPERVISOR"]);
    const data = await req.file();
    if (!data) throw new HttpProblem(422, "FINDING_DOCX_REQUIRED", "Thi\u1EBFu t\u1EC7p DOCX", "H\xE3y ch\u1ECDn t\u1EC7p DOCX c\xF3 b\u1EA3ng sai s\xF3t \u0111\u01B0\u1EE3c h\u1ED7 tr\u1EE3.");
    if (!data.filename.toLowerCase().endsWith(".docx")) throw new HttpProblem(422, "FINDING_DOCX_INVALID", "Sai \u0111\u1ECBnh d\u1EA1ng", "Ch\u1EC9 h\u1ED7 tr\u1EE3 t\u1EC7p .docx \u1EDF ngu\u1ED3n n\xE0y.");
    try {
      return reply.send({ fileName: data.filename, rows: await parseFindingDocx(await data.toBuffer()) });
    } catch (error) {
      if (error instanceof FindingDocumentImportError) throw new HttpProblem(422, "FINDING_DOCX_UNSUPPORTED", "Kh\xF4ng th\u1EC3 b\xF3c t\xE1ch DOCX", error.message);
      throw error;
    }
  });
  app2.post("/api/v1/imports/findings/document-preview", async (req, reply) => {
    const user = getCurrentUser(req);
    requireRoles(user, ["ADMIN", "INTERNAL_OFFICER", "SUPERVISOR"]);
    const data = await req.file();
    if (!data) throw new HttpProblem(422, "FINDING_DOCUMENT_REQUIRED", "Thi\u1EBFu t\u1EC7p ti\u1EC3u bi\xEAn b\u1EA3n", "H\xE3y ch\u1ECDn t\u1EC7p DOCX ho\u1EB7c PDF c\xF3 d\u1EEF li\u1EC7u sai s\xF3t.");
    const fileName = data.filename.toLowerCase();
    if (!fileName.endsWith(".docx") && !fileName.endsWith(".pdf")) {
      throw new HttpProblem(422, "FINDING_DOCUMENT_INVALID", "Sai \u0111\u1ECBnh d\u1EA1ng", "Ch\u1EC9 h\u1ED7 tr\u1EE3 t\u1EC7p .docx ho\u1EB7c .pdf \u1EDF ngu\u1ED3n n\xE0y.");
    }
    try {
      const buffer = await data.toBuffer();
      const rows = fileName.endsWith(".docx") ? await parseFindingDocx(buffer) : await parseFindingPdf(buffer);
      return reply.send({ fileName: data.filename, rows });
    } catch (error) {
      if (error instanceof FindingDocumentImportError) throw new HttpProblem(422, "FINDING_DOCUMENT_UNSUPPORTED", "Kh\xF4ng th\u1EC3 b\xF3c t\xE1ch ti\u1EC3u bi\xEAn b\u1EA3n", error.message);
      throw error;
    }
  });
}
var init_imports = __esm({
  async "server/src/routes/imports.ts"() {
    "use strict";
    init_access();
    init_contracts();
    init_state();
    init_problem();
    init_campaign_service();
    await init_repositories();
    init_staged_import_background();
    init_access_control();
    init_finding_document_import();
    init_capabilities();
    init_staged_import();
    init_finding_support();
    await init_idempotency();
    await init_persistence();
    await init_staged_import_commit();
    init_finding_store();
    await init_finding_commit();
  }
});

// server/src/report-xlsx.ts
import JSZip3 from "jszip";
function numberFormatCode(decimals, suffix) {
  const base = decimals > 0 ? `#,##0.${"0".repeat(decimals)}` : "#,##0";
  return suffix ? `${base}" ${suffix.replaceAll('"', "")}"` : base;
}
function metricNumberFormat(unit, decimals, suffix) {
  const places = decimals ?? (unit === "COUNT" ? 0 : 1);
  if (unit === "PERCENT") return `${places > 0 ? `0.${"0".repeat(places)}` : "0"}"%"${suffix ? ` "${suffix.replaceAll('"', "")}"` : ""}`;
  return numberFormatCode(places, suffix);
}
function excelDateSerial(value) {
  if (typeof value !== "string") return void 0;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!match) return void 0;
  const serial = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / 864e5 + 25569;
  return Number.isFinite(serial) ? serial : void 0;
}
function xlsxCell(ref, value, style) {
  if (typeof value === "number" && Number.isFinite(value)) return `<c r="${ref}" s="${style}" t="n"><v>${value}</v></c>`;
  if (value === null || value === void 0 || value === "") return `<c r="${ref}" s="${style}"/>`;
  const text = typeof value === "boolean" ? value ? "C\xF3" : "Kh\xF4ng" : value;
  return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(text)}</t></is></c>`;
}
function columnWidths(columns, rows) {
  return columns.map((column, index) => {
    const sample = rows.slice(0, 300).map((row) => {
      const value = row[index];
      return typeof value === "number" ? value.toLocaleString("vi-VN").length + 2 : String(value ?? "").length;
    });
    const widest = Math.max(column.label.length * 0.95, ...sample);
    return Math.min(46, Math.max(index === 0 ? 20 : 11, Math.ceil(widest * 1.1) + 3));
  });
}
function buildReportSheet(report, table, styles, title) {
  const { columns } = table;
  const last = Math.max(0, columns.length - 1);
  const hasData = table.rows.length > 0;
  const rows = hasData ? table.rows : [["Kh\xF4ng c\xF3 d\u1EEF li\u1EC7u ph\xF9 h\u1EE3p", ...columns.slice(1).map(() => "")]];
  const widths = columnWidths(columns, rows);
  const totalWidth = widths.reduce((sum, width) => sum + width, 0);
  const titleStyle = styles.register({ size: 18, bold: true, color: "FFFFFFFF", fill: BRAND, vertical: "center", horizontal: "left" });
  const subtitleStyle = styles.register({ size: 10, italic: true, color: MUTED, vertical: "center" });
  const filterStyle = styles.register({ size: 10, color: "FF334155", vertical: "top", wrap: true });
  const headerStyle = styles.register({ bold: true, color: "FFFFFFFF", fill: BRAND, border: "thin", horizontal: "center", vertical: "center", wrap: true });
  const emptyStyle = styles.register({ italic: true, color: MUTED, border: "thin", vertical: "center" });
  const filterText = report.filters.length ? `\u0110i\u1EC1u ki\u1EC7n \xE1p d\u1EE5ng: ${report.filters.join("  |  ")}` : "\u0110i\u1EC1u ki\u1EC7n \xE1p d\u1EE5ng: kh\xF4ng c\xF3 \u0111i\u1EC1u ki\u1EC7n l\u1ECDc";
  const filterLines = Math.max(1, Math.ceil(filterText.length / Math.max(30, totalWidth * 1.05)));
  const subtitle = [
    `Xu\u1EA5t l\xFAc ${vietnamTime(report.generatedAt)}`,
    report.generatedBy ? `Ng\u01B0\u1EDDi xu\u1EA5t: ${report.generatedBy}` : "",
    report.scope ? `Ph\u1EA1m vi: ${report.scope}` : ""
  ].filter(Boolean).join("   |   ");
  const rowXml = [];
  rowXml.push(`<row r="1" ht="34" customHeight="1">${xlsxCell("A1", title, titleStyle)}${columns.slice(1).map((_, column) => `<c r="${cellRef(1, column + 1)}" s="${titleStyle}"/>`).join("")}</row>`);
  rowXml.push(`<row r="2" ht="20" customHeight="1">${xlsxCell("A2", subtitle, subtitleStyle)}</row>`);
  rowXml.push(`<row r="3" ht="${Math.max(20, filterLines * 15 + 6)}" customHeight="1">${xlsxCell("A3", filterText, filterStyle)}</row>`);
  rowXml.push('<row r="4" ht="8" customHeight="1"/>');
  rowXml.push(`<row r="${HEADER_ROW}" ht="34" customHeight="1">${uniqueColumnNames(columns).map((label, column) => xlsxCell(cellRef(HEADER_ROW, column), label, headerStyle)).join("")}</row>`);
  rows.forEach((row, rowIndex) => {
    const rowNumber = FIRST_DATA_ROW + rowIndex;
    if (!hasData) {
      rowXml.push(`<row r="${rowNumber}">${xlsxCell(cellRef(rowNumber, 0), row[0], emptyStyle)}${columns.slice(1).map((_, column) => `<c r="${cellRef(rowNumber, column + 1)}" s="${emptyStyle}"/>`).join("")}</row>`);
      return;
    }
    const zebra = rowIndex % 2 === 1 ? ZEBRA : void 0;
    const cells = columns.map((column, columnIndex) => {
      const tone = table.tones?.[rowIndex]?.[columnIndex];
      const fill = tone ? TONES[tone].fill : zebra;
      const color = tone ? TONES[tone].font : void 0;
      const raw = row[columnIndex];
      const ref = cellRef(rowNumber, columnIndex);
      if (column.kind === "number") {
        return xlsxCell(ref, raw, styles.register({ border: "thin", fill, color, bold: Boolean(tone), numFmt: column.numFmt ?? "#,##0.00", horizontal: "right", vertical: "center" }));
      }
      if (column.kind === "date") {
        const serial = excelDateSerial(raw);
        return serial === void 0 ? xlsxCell(ref, raw, styles.register({ border: "thin", fill, horizontal: "center", vertical: "center" })) : xlsxCell(ref, serial, styles.register({ border: "thin", fill, numFmt: DATE_FORMAT, horizontal: "center", vertical: "center" }));
      }
      if (column.kind === "boolean") return xlsxCell(ref, raw, styles.register({ border: "thin", fill, horizontal: "center", vertical: "center" }));
      return xlsxCell(ref, raw, styles.register({ border: "thin", fill, vertical: "center", wrap: true }));
    });
    rowXml.push(`<row r="${rowNumber}">${cells.join("")}</row>`);
  });
  const dataEnd = FIRST_DATA_ROW + rows.length - 1;
  let lastRow = dataEnd;
  if (hasData && table.totals) {
    const totalRow = dataEnd + 1;
    lastRow = totalRow;
    const cells = columns.map((column, columnIndex) => {
      const ref = cellRef(totalRow, columnIndex);
      const value = columnIndex === 0 ? "T\u1ED5ng c\u1ED9ng" : table.totals?.[columnIndex];
      const numeric = column.kind === "number";
      return xlsxCell(ref, value, styles.register({
        bold: true,
        color: "FF00504E",
        fill: BRAND_SOFT,
        border: "total",
        numFmt: numeric ? column.numFmt ?? "#,##0.00" : void 0,
        horizontal: numeric ? "right" : "left",
        vertical: "center"
      }));
    });
    rowXml.push(`<row r="${totalRow}" ht="24" customHeight="1">${cells.join("")}</row>`);
  }
  const cols = widths.map((width, index) => `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`).join("");
  const merges = last > 0 ? ["1", "2", "3"].map((row) => `<mergeCell ref="A${row}:${columnName(last)}${row}"/>`) : [];
  const tableEnd = `${columnName(last)}${dataEnd}`;
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><dimension ref="A1:${columnName(last)}${lastRow}"/><sheetViews><sheetView showGridLines="0" workbookViewId="0"><pane ySplit="${HEADER_ROW}" topLeftCell="A${FIRST_DATA_ROW}" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A${FIRST_DATA_ROW}" sqref="A${FIRST_DATA_ROW}"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="20"/><cols>${cols}</cols><sheetData>${rowXml.join("")}</sheetData>${merges.length ? `<mergeCells count="${merges.length}">${merges.join("")}</mergeCells>` : ""}<pageMargins left="0.4" right="0.4" top="0.6" bottom="0.7" header="0.3" footer="0.3"/><pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/><headerFooter><oddFooter>&amp;L&amp;9Audit BGS&amp;C&amp;9Trang &amp;P / &amp;N&amp;R&amp;9&amp;D</oddFooter></headerFooter><tableParts count="1"><tablePart r:id="rId1"/></tableParts></worksheet>`;
  return {
    name: table.sheetName,
    xml,
    table: { name: table.tableName, ref: `A${HEADER_ROW}:${tableEnd}`, names: uniqueColumnNames(columns) },
    printTitles: true
  };
}
function buildInfoSheet(report, title, styles) {
  const titleStyle = styles.register({ size: 16, bold: true, color: "FFFFFFFF", fill: BRAND, vertical: "center" });
  const sectionStyle = styles.register({ bold: true, color: "FFFFFFFF", fill: BRAND, vertical: "center" });
  const labelStyle = styles.register({ bold: true, color: "FF334155", fill: BRAND_SOFT, border: "thin", vertical: "top", wrap: true });
  const valueStyle = styles.register({ border: "thin", vertical: "top", wrap: true });
  const numberStyle = (code) => styles.register({ border: "thin", vertical: "top", horizontal: "left", numFmt: code ?? "#,##0.##" });
  const noteStyle = styles.register({ size: 10, italic: true, color: MUTED, vertical: "top", wrap: true });
  const rows = [];
  const pair = (label, value, style = valueStyle) => ({ cells: [{ value: label, style: labelStyle }, { value, style }] });
  const section = (text) => ({ cells: [{ value: text, style: sectionStyle }, { value: "", style: sectionStyle }], height: 24, merged: true });
  rows.push({ cells: [{ value: "Th\xF4ng tin b\xE1o c\xE1o", style: titleStyle }, { value: "", style: titleStyle }], height: 32, merged: true });
  rows.push(pair("T\xEAn b\xE1o c\xE1o", title));
  rows.push(pair("N\u1ED9i dung t\u1EC7p", report.section === "detail" ? "D\xF2ng chi ti\u1EBFt t\u1EEBng h\u1ED3 s\u01A1" : report.pivot ? `B\u1EA3ng ch\xE9o ${report.pivot.rowLabel} theo ${report.pivot.columnLabel}` : `B\u1EA3ng ph\xE2n t\xEDch theo ${report.groupLabel}`));
  rows.push(pair("Th\u1EDDi \u0111i\u1EC3m xu\u1EA5t", vietnamTime(report.generatedAt)));
  if (report.generatedBy) rows.push(pair("Ng\u01B0\u1EDDi xu\u1EA5t", report.generatedBy));
  if (report.scope) rows.push(pair("Ph\u1EA1m vi d\u1EEF li\u1EC7u", report.scope));
  rows.push(pair("S\u1ED1 h\u1ED3 s\u01A1 ph\xF9 h\u1EE3p", report.matchedCount, numberStyle("#,##0")));
  rows.push({ cells: [{ value: "", style: 0 }, { value: "", style: 0 }], height: 10 });
  rows.push(section("\u0110i\u1EC1u ki\u1EC7n \xE1p d\u1EE5ng"));
  (report.filters.length ? report.filters : ["Kh\xF4ng c\xF3 \u0111i\u1EC1u ki\u1EC7n l\u1ECDc"]).forEach((filter, index) => rows.push(pair(report.filters.length ? `${index + 1}` : "-", filter)));
  if (report.summary.length) {
    rows.push({ cells: [{ value: "", style: 0 }, { value: "", style: 0 }], height: 10 });
    rows.push(section("Ch\u1EC9 s\u1ED1 t\u1ED5ng h\u1EE3p"));
    for (const item of report.summary) rows.push(pair(item.label, item.value, typeof item.value === "number" ? numberStyle(item.numFmt) : valueStyle));
  }
  rows.push({ cells: [{ value: "", style: 0 }, { value: "", style: 0 }], height: 10 });
  const notes = [
    "S\u1ED1 li\u1EC7u t\xEDnh tr\xEAn d\u1EEF li\u1EC7u thu\u1ED9c ph\u1EA1m vi \u0111\u01B0\u1EE3c c\u1EA5p cho ng\u01B0\u1EDDi xu\u1EA5t, t\u1EA1i th\u1EDDi \u0111i\u1EC3m xu\u1EA5t.",
    ...report.section === "design" ? ['D\xF2ng "T\u1ED5ng c\u1ED9ng" t\xEDnh tr\xEAn to\xE0n b\u1ED9 h\u1ED3 s\u01A1 ph\xF9 h\u1EE3p, kh\xF4ng ph\u1EA3i t\u1ED5ng c\u1ED9ng d\u1ED3n c\xE1c d\xF2ng \u0111ang hi\u1EC3n th\u1ECB.'] : [],
    'Ch\u1EC9 s\u1ED1 c\xF3 ghi ch\xFA "(tri\u1EC7u \u0111\u1ED3ng)" t\xEDnh theo \u0111\u01A1n v\u1ECB tri\u1EC7u \u0111\u1ED3ng.'
  ];
  notes.forEach((note) => rows.push({ cells: [{ value: note, style: noteStyle }, { value: "", style: noteStyle }], merged: true, height: 18 }));
  const merges = [];
  const rowXml = rows.map((row, index) => {
    const number = index + 1;
    if (row.merged) merges.push(`A${number}:B${number}`);
    return `<row r="${number}"${row.height ? ` ht="${row.height}" customHeight="1"` : ""}>${row.cells.map((cell, column) => xlsxCell(cellRef(number, column), cell.value, cell.style)).join("")}</row>`;
  }).join("");
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><dimension ref="A1:B${rows.length}"/><sheetViews><sheetView showGridLines="0" workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="20"/><cols><col min="1" max="1" width="28" customWidth="1"/><col min="2" max="2" width="72" customWidth="1"/></cols><sheetData>${rowXml}</sheetData><mergeCells count="${merges.length}">${merges.map((ref) => `<mergeCell ref="${ref}"/>`).join("")}</mergeCells><pageMargins left="0.5" right="0.5" top="0.6" bottom="0.7" header="0.3" footer="0.3"/><pageSetup paperSize="9" orientation="portrait" fitToWidth="1" fitToHeight="0"/><headerFooter><oddFooter>&amp;L&amp;9Audit BGS&amp;C&amp;9Trang &amp;P / &amp;N&amp;R&amp;9&amp;D</oddFooter></headerFooter></worksheet>`;
  return { name: "Th\xF4ng tin", xml, printTitles: false };
}
function pivotTable(report) {
  const pivot = report.pivot;
  const format = pivot.numFmt ?? "#,##0";
  const columns = [
    { label: pivot.rowLabel },
    ...pivot.columns.map((label) => ({ label, kind: "number", numFmt: format })),
    { label: "T\u1ED5ng", kind: "number", numFmt: format }
  ];
  return {
    sheetName: "B\u1EA3ng ch\xE9o",
    tableName: "BangCheo",
    columns,
    rows: pivot.rows.map((row) => [row.label, ...row.values, row.total]),
    totals: pivot.totals ? ["T\u1ED5ng c\u1ED9ng", ...pivot.totals, pivot.grandTotal ?? pivot.totals.reduce((sum, value) => sum + value, 0)] : void 0
  };
}
async function renderReportXlsx(report) {
  const title = report.title?.trim() || (report.section === "detail" ? "Danh s\xE1ch h\u1ED3 s\u01A1 chi ti\u1EBFt" : `B\xE1o c\xE1o theo ${report.groupLabel}`);
  const styles = new StyleBook();
  const main = report.section === "detail" ? { sheetName: "D\u1EEF li\u1EC7u chi ti\u1EBFt", tableName: "DuLieuChiTiet", columns: report.detailColumns, rows: report.detailRows } : report.pivot ? pivotTable(report) : {
    sheetName: "B\xE1o c\xE1o",
    tableName: "BaoCao",
    columns: report.groupColumns,
    rows: report.groupValues ?? report.groupRows,
    tones: report.groupTones,
    totals: report.groupTotals
  };
  const sheets = [
    buildReportSheet(report, { ...main, sheetName: sanitizeSheetName(main.sheetName) }, styles, title),
    buildInfoSheet(report, title, styles)
  ];
  const tableSheets = sheets.map((sheet, index) => ({ sheet, sheetIndex: index + 1 })).filter((entry) => entry.sheet.table);
  const createdAt = report.generatedAt;
  const zip = new JSZip3();
  zip.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>${sheets.map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}${tableSheets.map((_, index) => `<Override PartName="/xl/tables/table${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.table+xml"/>`).join("")}</Types>`);
  zip.folder("_rels").file(".rels", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>');
  zip.folder("docProps").file("core.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${xmlEscape(title)}</dc:title><dc:creator>${xmlEscape(report.generatedBy || "Audit BGS")}</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${xmlEscape(createdAt)}</dcterms:created></cp:coreProperties>`);
  const printTitles = sheets.map((sheet, index) => sheet.printTitles ? `<definedName name="_xlnm.Print_Titles" localSheetId="${index}">'${sheet.name.replaceAll("'", "''")}'!$${HEADER_ROW}:$${HEADER_ROW}</definedName>` : "").join("");
  const xl = zip.folder("xl");
  xl.file("workbook.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView activeTab="0"/></bookViews><sheets>${sheets.map((sheet, index) => `<sheet name="${xmlEscape(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join("")}</sheets>${printTitles ? `<definedNames>${printTitles}</definedNames>` : ""}<calcPr calcId="191029"/></workbook>`);
  xl.folder("_rels").file("workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join("")}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`);
  xl.file("styles.xml", styles.xml());
  const worksheets = xl.folder("worksheets");
  sheets.forEach((sheet, index) => worksheets.file(`sheet${index + 1}.xml`, sheet.xml));
  const sheetRels = worksheets.folder("_rels");
  const tables = xl.folder("tables");
  tableSheets.forEach((entry, tableIndex) => {
    const id = tableIndex + 1;
    sheetRels.file(`sheet${entry.sheetIndex}.xml.rels`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/table" Target="../tables/table${id}.xml"/></Relationships>`);
    tables.file(`table${id}.xml`, tableXml(id, entry.sheet.table));
  });
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 6 } });
}
var BRAND, BRAND_SOFT, ZEBRA, GRID, MUTED, TONES, HEADER_ROW, FIRST_DATA_ROW, xmlEscape, columnName, DATE_FORMAT, StyleBook, cellRef, vietnamTime, uniqueColumnNames, sanitizeSheetName, tableXml;
var init_report_xlsx = __esm({
  "server/src/report-xlsx.ts"() {
    "use strict";
    init_date_format();
    BRAND = "FF006B68";
    BRAND_SOFT = "FFE8F4F3";
    ZEBRA = "FFF7FAFA";
    GRID = "FFD9E2E8";
    MUTED = "FF5B6B7A";
    TONES = {
      risk: { fill: "FFFEE4E2", font: "FFB42318" },
      warn: { fill: "FFFEF0C7", font: "FFB54708" },
      ok: { fill: "FFD1FADF", font: "FF067647" }
    };
    HEADER_ROW = 5;
    FIRST_DATA_ROW = 6;
    xmlEscape = (value) => String(value ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");
    columnName = (index) => {
      let value = index + 1;
      let name = "";
      while (value > 0) {
        const remainder = (value - 1) % 26;
        name = String.fromCharCode(65 + remainder) + name;
        value = Math.floor((value - 1) / 26);
      }
      return name;
    };
    DATE_FORMAT = "dd/mm/yyyy";
    StyleBook = class {
      fonts = ['<font><sz val="11"/><color rgb="FF1E293B"/><name val="Calibri"/><family val="2"/></font>'];
      fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'];
      borders = ["<border><left/><right/><top/><bottom/><diagonal/></border>"];
      numFmts = /* @__PURE__ */ new Map();
      xfs = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'];
      xfIndex = /* @__PURE__ */ new Map();
      index(list, xml) {
        const found = list.indexOf(xml);
        if (found >= 0) return found;
        list.push(xml);
        return list.length - 1;
      }
      numFmtId(code) {
        if (!code) return 0;
        const known = this.numFmts.get(code);
        if (known) return known;
        const id = 164 + this.numFmts.size;
        this.numFmts.set(code, id);
        return id;
      }
      register(spec) {
        const key = JSON.stringify(spec);
        const existing = this.xfIndex.get(key);
        if (existing !== void 0) return existing;
        const font = this.index(this.fonts, `<font>${spec.bold ? "<b/>" : ""}${spec.italic ? "<i/>" : ""}<sz val="${spec.size ?? 11}"/><color rgb="${spec.color ?? "FF1E293B"}"/><name val="Calibri"/><family val="2"/></font>`);
        const fill = spec.fill ? this.index(this.fills, `<fill><patternFill patternType="solid"><fgColor rgb="${spec.fill}"/><bgColor indexed="64"/></patternFill></fill>`) : 0;
        let border = 0;
        if (spec.border === "thin") {
          const side = (tag) => `<${tag} style="thin"><color rgb="${GRID}"/></${tag}>`;
          border = this.index(this.borders, `<border>${side("left")}${side("right")}${side("top")}${side("bottom")}<diagonal/></border>`);
        } else if (spec.border === "total") {
          const thin = (tag) => `<${tag} style="thin"><color rgb="${GRID}"/></${tag}>`;
          border = this.index(this.borders, `<border>${thin("left")}${thin("right")}<top style="medium"><color rgb="${BRAND}"/></top><bottom style="medium"><color rgb="${BRAND}"/></bottom><diagonal/></border>`);
        }
        const numFmtId = this.numFmtId(spec.numFmt);
        const alignment = spec.horizontal || spec.vertical || spec.wrap ? `<alignment${spec.horizontal ? ` horizontal="${spec.horizontal}"` : ""} vertical="${spec.vertical ?? "center"}"${spec.wrap ? ' wrapText="1"' : ""}/>` : "";
        const xf = `<xf numFmtId="${numFmtId}" fontId="${font}" fillId="${fill}" borderId="${border}" xfId="0" applyNumberFormat="${numFmtId ? 1 : 0}" applyFont="1" applyFill="${fill ? 1 : 0}" applyBorder="${border ? 1 : 0}" applyAlignment="${alignment ? 1 : 0}">${alignment}</xf>`;
        this.xfs.push(xf);
        this.xfIndex.set(key, this.xfs.length - 1);
        return this.xfs.length - 1;
      }
      xml() {
        const formats = [...this.numFmts.entries()].map(([code, id]) => `<numFmt numFmtId="${id}" formatCode="${xmlEscape(code)}"/>`).join("");
        return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${formats ? `<numFmts count="${this.numFmts.size}">${formats}</numFmts>` : ""}<fonts count="${this.fonts.length}">${this.fonts.join("")}</fonts><fills count="${this.fills.length}">${this.fills.join("")}</fills><borders count="${this.borders.length}">${this.borders.join("")}</borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${this.xfs.length}">${this.xfs.join("")}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles><dxfs count="0"/><tableStyles count="0" defaultTableStyle="TableStyleMedium2" defaultPivotStyle="PivotStyleLight16"/></styleSheet>`;
      }
    };
    cellRef = (row, column) => `${columnName(column)}${row}`;
    vietnamTime = (iso) => formatDateTime(iso, { seconds: true });
    uniqueColumnNames = (columns) => {
      const used = /* @__PURE__ */ new Set();
      return columns.map((column, index) => {
        const base = column.label.trim() || `C\u1ED9t ${index + 1}`;
        let name = base;
        let suffix = 2;
        while (used.has(name.toLocaleLowerCase("vi-VN"))) name = `${base} (${suffix++})`;
        used.add(name.toLocaleLowerCase("vi-VN"));
        return name;
      });
    };
    sanitizeSheetName = (name) => name.replace(/[[\]:*?/\\]/g, " ").trim().slice(0, 31) || "B\xE1o c\xE1o";
    tableXml = (id, table) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<table xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" id="${id}" name="${table.name}" displayName="${table.name}" ref="${table.ref}" totalsRowShown="0"><autoFilter ref="${table.ref}"/><tableColumns count="${table.names.length}">${table.names.map((label, index) => `<tableColumn id="${index + 1}" name="${xmlEscape(label)}"/>`).join("")}</tableColumns><tableStyleInfo name="TableStyleLight1" showFirstColumn="0" showLastColumn="0" showRowStripes="0" showColumnStripes="0"/></table>`;
  }
});

// server/src/report-export.ts
function renderReportHtml(report) {
  const renderTable = (columns, rows) => `
    <div class="table-wrap">
      <table>
        <thead><tr>${columns.map((column) => `<th>${xmlEscape2(column.label)}</th>`).join("")}</tr></thead>
        <tbody>${rows.length > 0 ? rows.map((row) => `<tr>${row.map((value, index) => `<td class="${columns[index]?.kind === "number" ? "number" : ""}">${xmlEscape2(htmlValue(value, columns[index]?.kind))}</td>`).join("")}</tr>`).join("") : `<tr><td colspan="${columns.length}">Kh\xF4ng c\xF3 d\u1EEF li\u1EC7u ph\xF9 h\u1EE3p.</td></tr>`}</tbody>
      </table>
    </div>`;
  return `<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${xmlEscape2(report.title || "B\xE1o c\xE1o Audit BGS")}</title>
  <style>
    :root{color-scheme:light;--brand:#006b68;--brand-dark:#00504e;--ink:#172033;--muted:#64748b;--line:#dbe3ea;--soft:#f3f8f7}
    *{box-sizing:border-box}body{margin:0;background:#eef3f3;color:var(--ink);font:14px/1.5 Arial,"Helvetica Neue",sans-serif}
    main{width:min(1180px,calc(100% - 32px));margin:28px auto;background:#fff;border-radius:18px;box-shadow:0 18px 50px rgba(0,80,78,.10);overflow:hidden}
    header{padding:30px 34px;background:var(--brand);color:#fff}header p{margin:6px 0 0;color:#d8f3f1}h1{margin:0;font-size:26px;letter-spacing:-.02em}
    section{padding:24px 34px;border-bottom:1px solid var(--line)}h2{margin:0 0 14px;font-size:17px}h3{margin:22px 0 10px;font-size:14px;color:var(--brand-dark)}
    .meta{display:flex;flex-wrap:wrap;gap:8px;margin-top:14px}.tag{border:1px solid rgba(255,255,255,.35);border-radius:8px;padding:5px 9px;font-size:12px}
    .metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px}.metric{padding:15px;border:1px solid var(--line);border-radius:12px;background:var(--soft)}
    .metric span{display:block;color:var(--muted);font-size:12px}.metric strong{display:block;margin-top:5px;color:var(--brand-dark);font-size:20px;font-variant-numeric:tabular-nums}
    .filters{margin:0;padding-left:20px;color:#475569}.filters li+li{margin-top:5px}.table-wrap{max-width:100%;overflow:auto;border:1px solid var(--line);border-radius:12px}
    table{width:100%;border-collapse:collapse;white-space:nowrap}th{position:sticky;top:0;background:var(--brand);color:#fff;text-align:left;font-size:12px}th,td{padding:10px 12px;border-bottom:1px solid var(--line)}tbody tr:nth-child(even){background:#f8fafc}tbody tr:hover{background:#ecf7f6}.number{text-align:right;font-variant-numeric:tabular-nums;font-weight:600}
    footer{padding:16px 34px;color:var(--muted);font-size:11px;background:#f8fafc}
    @media(max-width:640px){main{width:100%;margin:0;border-radius:0}header,section,footer{padding-left:18px;padding-right:18px}.metrics{grid-template-columns:1fr 1fr}}
    @media print{body{background:#fff}main{width:100%;margin:0;box-shadow:none;border-radius:0}.table-wrap{overflow:visible}th{position:static}section{break-inside:avoid}.details{break-inside:auto}}
  </style>
</head>
<body><main>
  <header><h1>${xmlEscape2(report.title || "B\xE1o c\xE1o Audit BGS")}</h1><p>${report.section === "detail" ? "D\xF2ng chi ti\u1EBFt t\u1EEBng h\u1ED3 s\u01A1" : "B\u1EA3ng \u0111ang xem"} theo ph\u1EA1m vi d\u1EEF li\u1EC7u \u0111\u01B0\u1EE3c c\u1EA5p${report.scope ? `: ${xmlEscape2(report.scope)}` : ""}.</p><div class="meta"><span class="tag">Th\u1EDDi \u0111i\u1EC3m xu\u1EA5t: ${xmlEscape2(formatDateTime(report.generatedAt, { seconds: true }))}</span><span class="tag">${report.matchedCount} h\u1ED3 s\u01A1 ph\xF9 h\u1EE3p</span>${report.generatedBy ? `<span class="tag">Ng\u01B0\u1EDDi xu\u1EA5t: ${xmlEscape2(report.generatedBy)}</span>` : ""}</div></header>
  <section><h2>T\u1ED5ng quan</h2><div class="metrics">${report.summary.map((item) => `<div class="metric"><span>${xmlEscape2(item.label)}</span><strong>${xmlEscape2(htmlValue(item.value))}</strong></div>`).join("")}</div>
    <h3>\u0110i\u1EC1u ki\u1EC7n \xE1p d\u1EE5ng</h3><ul class="filters">${(report.filters.length ? report.filters : ["Kh\xF4ng c\xF3 \u0111i\u1EC1u ki\u1EC7n l\u1ECDc"]).map((item) => `<li>${xmlEscape2(item)}</li>`).join("")}</ul></section>
  ${report.section === "detail" ? "" : `<section><h2>Ph\xE2n t\xEDch theo ${xmlEscape2(report.groupLabel)}</h2>${renderTable(report.groupColumns, report.groupRows)}</section>`}
  ${report.section !== "detail" && report.pivot ? `<section><h2>B\u1EA3ng ch\xE9o: ${xmlEscape2(report.pivot.rowLabel)} \xD7 ${xmlEscape2(report.pivot.columnLabel)}</h2>
    <p style="margin:0 0 12px;color:var(--muted);font-size:12px">Ch\u1EC9 s\u1ED1: ${xmlEscape2(report.pivot.metricLabel)}</p>
    ${renderTable(
    [{ label: report.pivot.rowLabel }, ...report.pivot.columns.map((label) => ({ label, kind: "number" })), { label: "T\u1ED5ng", kind: "number" }],
    report.pivot.rows.map((row) => [row.label, ...row.values, row.total])
  )}</section>` : ""}
  ${report.section === "detail" ? `<section class="details"><h2>D\u1EEF li\u1EC7u chi ti\u1EBFt</h2>${renderTable(report.detailColumns, report.detailRows)}</section>` : ""}
  <footer>Audit BGS | T\u1EC7p \u0111\u1ED9c l\u1EADp, c\xF3 th\u1EC3 l\u01B0u tr\u1EEF ho\u1EB7c in tr\u1EF1c ti\u1EBFp.</footer>
</main></body></html>`;
}
var xmlEscape2, htmlValue;
var init_report_export = __esm({
  "server/src/report-export.ts"() {
    "use strict";
    init_date_format();
    init_report_xlsx();
    xmlEscape2 = (value) => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");
    htmlValue = (value, kind) => {
      if (kind === "date" && typeof value === "string") return formatDate(value);
      if (typeof value === "number") return value.toLocaleString("vi-VN");
      if (typeof value === "boolean") return value ? "C\xF3" : "Kh\xF4ng";
      return String(value ?? "");
    };
  }
});

// server/src/runtime/report-engine.ts
function canAccessReportDefinition(user, definition) {
  return user.roles.includes("ADMIN") || definition.createdByUserId === user.id || definition.visibility === "ROLE_SHARED" && definition.sharedWithRoles.some((role) => user.roles.includes(role));
}
function canAccessDashboardDefinition(user, definition) {
  return user.roles.includes("ADMIN") || definition.createdByUserId === user.id || definition.visibility === "ROLE_SHARED" && definition.sharedWithRoles.some((role) => user.roles.includes(role));
}
function dashboardsFor(user) {
  return appState.dashboardDefinitions.filter((definition) => canAccessDashboardDefinition(user, definition)).map((definition) => ({
    ...definition,
    reportDefinitionIds: definition.reportDefinitionIds.filter((id) => {
      const report = appState.reportDefinitions.find((item) => item.id === id);
      return report ? canAccessReportDefinition(user, report) : false;
    })
  })).filter((definition) => definition.reportDefinitionIds.length > 0);
}
function csvCell(value) {
  const raw = String(value ?? "").replace(/\r?\n/g, " ");
  const normalized = typeof value === "string" && /^[=+\-@]/.test(raw.trimStart()) ? `'${raw}` : raw;
  return `"${normalized.replace(/"/g, '""')}"`;
}
function normalizedReportValue(value) {
  return typeof value === "string" ? value.trim().toLocaleLowerCase("vi-VN") : value;
}
function valuesEqual(left, right) {
  return normalizedReportValue(left) === normalizedReportValue(right);
}
function matchesReportRule(finding, rule) {
  const actual = reportFieldAccessors[rule.key](finding);
  switch (rule.operator) {
    case "op.eq":
      return rule.value !== void 0 && valuesEqual(actual, rule.value);
    case "op.neq":
      return rule.value !== void 0 && !valuesEqual(actual, rule.value);
    case "op.contains":
      return String(actual).toLocaleLowerCase("vi-VN").includes(String(rule.value).toLocaleLowerCase("vi-VN"));
    case "op.in":
      return Boolean(rule.values?.some((value) => valuesEqual(actual, value)));
    case "op.gte":
      return rule.value !== void 0 && actual >= rule.value;
    case "op.lte":
      return rule.value !== void 0 && actual <= rule.value;
    case "op.between":
      return rule.from !== void 0 && rule.to !== void 0 && actual >= rule.from && actual <= rule.to;
    case "op.is_true":
      return actual === true;
    case "op.is_false":
      return actual === false;
  }
}
function applyCanonicalReportRules(items, rules, match) {
  if (rules.length === 0) return items;
  return items.filter((finding) => match === "ANY" ? rules.some((rule) => matchesReportRule(finding, rule)) : rules.every((rule) => matchesReportRule(finding, rule)));
}
function customerRepresentatives(items) {
  return [...new Map(items.map((item) => [`${item.branchCode}:${item.cif}`, item])).values()];
}
function calculateReportMetric(items, key) {
  const customers = customerRepresentatives(items);
  switch (key) {
    case "metric.customer_count":
      return customers.length;
    case "metric.finding_count":
      return items.length;
    case "metric.exposure_sum":
      return items.reduce((sum, item) => sum + item.exposureAmount, 0);
    case "metric.credit_balance_sum":
      return customers.reduce((sum, item) => sum + item.creditBalance, 0);
    case "metric.collateral_value_sum":
      return customers.reduce((sum, item) => sum + (item.collateralValue ?? 0), 0);
    case "metric.quantity_sum":
      return items.reduce((sum, item) => sum + item.quantity, 0);
    case "metric.overdue_count":
      return items.filter((item) => item.isOverdue).length;
    case "metric.resolved_count":
      return items.filter((item) => item.workflowStatus === "WAIVED_RESOLVED").length;
    case "metric.remediation_rate":
      return items.length ? Math.round(items.filter((item) => item.workflowStatus === "WAIVED_RESOLVED").length / items.length * 1e3) / 10 : 0;
  }
}
function calculateMetricValues(items, metrics) {
  return Object.fromEntries(metrics.map((key) => [key, calculateReportMetric(items, key)]));
}
function reportValueLabel(key, value, finding) {
  if (key === "dimension.branch") return `${finding.branchCode} \xB7 ${finding.branchName}`;
  if (key === "dimension.channel") return `${finding.channelCode} \xB7 ${finding.channelName}`;
  if (key === "dimension.campaign") {
    const campaign = appState.auditCampaigns.find((item) => item.id === finding.campaignId);
    return campaign ? `${campaign.code} \xB7 ${campaign.name}` : "Ch\u01B0a g\u1EAFn chuy\xEAn \u0111\u1EC1";
  }
  if (key === "dimension.workflow_status") return workflowStatusLabels[finding.workflowStatus];
  if (key === "dimension.sla_status") return slaStatusLabels[finding.slaStatus];
  if (key === "dimension.business_line") return finding.businessLine ? businessLineLabels[finding.businessLine] : "Ch\u01B0a ph\xE2n lo\u1EA1i";
  if (key === "dimension.risk_level") return finding.riskLevel ? riskLevelLabels[finding.riskLevel] : "Ch\u01B0a ch\u1EA5m";
  if (key === "dimension.inspection_team") return finding.inspectionTeamCode || "Ch\u01B0a g\u1EAFn \u0111o\xE0n";
  if (key === "flag.overdue") return value ? "Qu\xE1 h\u1EA1n" : "Ch\u01B0a qu\xE1 h\u1EA1n";
  if (key === "date.audit" || key === "date.deadline") return value ? formatDate(String(value)) : "Ch\u01B0a x\xE1c \u0111\u1ECBnh";
  return String(value || "Ch\u01B0a x\xE1c \u0111\u1ECBnh");
}
function executeReportRun(items, query) {
  const matched = applyCanonicalReportRules(items, query.rules, query.match);
  const groups = /* @__PURE__ */ new Map();
  for (const finding of matched) {
    const value = reportFieldAccessors[query.groupBy](finding);
    const key = String(value || "UNASSIGNED");
    const current = groups.get(key) || { label: reportValueLabel(query.groupBy, value, finding), items: [] };
    current.items.push(finding);
    groups.set(key, current);
  }
  const sortKey = query.sort?.key || query.metrics[0];
  const direction = query.sort?.direction === "asc" ? 1 : -1;
  const rows = [...groups.entries()].map(([key, group]) => ({
    key,
    label: group.label,
    metricValues: calculateMetricValues(group.items, query.metrics)
  })).sort((left, right) => {
    const delta = ((left.metricValues[sortKey] || 0) - (right.metricValues[sortKey] || 0)) * direction;
    return delta || left.label.localeCompare(right.label, "vi-VN");
  }).slice(0, query.limit);
  let pivot;
  if (query.pivotBy) {
    const columnGroups = /* @__PURE__ */ new Map();
    const rowGroups = /* @__PURE__ */ new Map();
    for (const finding of matched) {
      const rowValue = reportFieldAccessors[query.groupBy](finding);
      const columnValue = reportFieldAccessors[query.pivotBy](finding);
      const rowKey = String(rowValue || "UNASSIGNED");
      const columnKey = String(columnValue || "UNASSIGNED");
      const column = columnGroups.get(columnKey) || { label: reportValueLabel(query.pivotBy, columnValue, finding), items: [] };
      column.items.push(finding);
      columnGroups.set(columnKey, column);
      const row = rowGroups.get(rowKey) || { label: reportValueLabel(query.groupBy, rowValue, finding), cells: /* @__PURE__ */ new Map() };
      const cell = row.cells.get(columnKey);
      if (cell) cell.push(finding);
      else row.cells.set(columnKey, [finding]);
      rowGroups.set(rowKey, row);
    }
    if (columnGroups.size > 25) {
      throw new HttpProblem(422, "REPORT_PIVOT_TOO_WIDE", "B\u1EA3ng ch\xE9o c\xF3 qu\xE1 nhi\u1EC1u c\u1ED9t", `\u0110i\u1EC1u ki\u1EC7n hi\u1EC7n t\u1EA1i t\u1EA1o ${columnGroups.size} c\u1ED9t. H\xE3y l\u1ECDc th\xEAm d\u1EEF li\u1EC7u ho\u1EB7c ch\u1ECDn tr\u01B0\u1EDDng c\u1ED9t kh\xE1c \u0111\u1EC3 gi\u1EDBi h\u1EA1n t\u1ED1i \u0111a 25 c\u1ED9t.`);
    }
    const metric = query.metrics[0];
    const columns = [...columnGroups.entries()].map(([key, column]) => ({ key, label: column.label })).sort((left, right) => left.label.localeCompare(right.label, "vi-VN"));
    pivot = {
      rowField: query.groupBy,
      columnField: query.pivotBy,
      metric,
      columns,
      rows: [...rowGroups.entries()].map(([key, row]) => {
        const values = Object.fromEntries(columns.map((column) => [column.key, calculateReportMetric(row.cells.get(column.key) || [], metric)]));
        return { key, label: row.label, values, total: Object.values(values).reduce((sum, value) => sum + value, 0) };
      }).sort((left, right) => right.total - left.total || left.label.localeCompare(right.label, "vi-VN")).slice(0, query.limit)
    };
  }
  return {
    generatedAt: (/* @__PURE__ */ new Date()).toISOString(),
    query,
    matchedFindingCount: matched.length,
    metricValues: calculateMetricValues(matched, query.metrics),
    groups: rows,
    pivot
  };
}
function reportFieldKeysOfferedTo(roles, purpose) {
  return new Set(normalizedReportCatalogConfiguration().fields.filter((field) => field.isActive && !isHiddenForRoles(field, roles) && (purpose === "view" || field.exportable)).map((field) => field.key));
}
function executeReportDrill(items, request, roles) {
  const offered = reportFieldKeysOfferedTo(roles, "view");
  const { query, rowKey, columnKey } = request;
  const matched = applyCanonicalReportRules(items, query.rules, query.match);
  const inCell = matched.filter((finding) => {
    if (rowKey !== void 0 && String(reportFieldAccessors[query.groupBy](finding) || "UNASSIGNED") !== rowKey) return false;
    if (columnKey !== void 0 && query.pivotBy && String(reportFieldAccessors[query.pivotBy](finding) || "UNASSIGNED") !== columnKey) return false;
    return true;
  });
  const sample = inCell[0];
  const start = (request.page - 1) * request.pageSize;
  return {
    total: inCell.length,
    page: request.page,
    pageSize: request.pageSize,
    rowLabel: sample && rowKey !== void 0 ? reportValueLabel(query.groupBy, reportFieldAccessors[query.groupBy](sample), sample) : void 0,
    columnLabel: sample && columnKey !== void 0 && query.pivotBy ? reportValueLabel(query.pivotBy, reportFieldAccessors[query.pivotBy](sample), sample) : void 0,
    rows: [...inCell].sort((left, right) => right.exposureAmount - left.exposureAmount || left.cif.localeCompare(right.cif, "vi-VN")).slice(start, start + request.pageSize).map((finding) => ({
      findingId: finding.id,
      ...offered.has("dimension.cif") ? { cif: finding.cif } : {},
      ...offered.has("dimension.customer") ? { customerName: finding.customerName } : {},
      branchCode: finding.branchCode,
      branchName: finding.branchName,
      department: finding.department,
      ...offered.has("dimension.officer") ? { officerName: finding.officerName } : {},
      errorCode: finding.errorCode,
      errorTitle: finding.errorTitle,
      workflowStatusLabel: workflowStatusLabels[finding.workflowStatus],
      slaStatusLabel: slaStatusLabels[finding.slaStatus],
      deadlineDate: finding.deadlineDate,
      ...offered.has("measure.exposure") ? { exposureAmount: finding.exposureAmount } : {},
      ...offered.has("measure.credit_balance") ? { creditBalance: finding.creditBalance } : {}
    }))
  };
}
function buildReportCatalog(items, roles) {
  const configuration = normalizedReportCatalogConfiguration();
  const visible = (item) => !roles || !isHiddenForRoles(item, roles);
  const fields = configuration.fields.filter((field) => field.isActive && visible(field)).map((field) => {
    if (field.valueType !== "ENUM") return { ...field };
    const options = /* @__PURE__ */ new Map();
    for (const finding of items) {
      const value = reportFieldAccessors[field.key](finding);
      const key = String(value);
      options.set(key, reportValueLabel(field.key, value, finding));
    }
    return {
      ...field,
      options: [...options.entries()].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label, "vi-VN"))
    };
  });
  return {
    version: "report-keys.v1",
    fields,
    operators: REPORT_OPERATOR_CATALOG,
    metrics: configuration.metrics.filter((metric) => metric.isActive && visible(metric))
  };
}
function assertSharedRolesCanRun(query, columns, roles) {
  if (!query) return;
  for (const role of roles) {
    try {
      assertReportConfigurationAvailable(query, columns, [role]);
    } catch (reason) {
      if (reason instanceof HttpProblem && reason.status === 422) {
        throw new HttpProblem(422, "REPORT_NOT_AVAILABLE_FOR_ROLE", "B\xE1o c\xE1o d\xF9ng tr\u01B0\u1EDDng vai tr\xF2 n\xE0y kh\xF4ng \u0111\u01B0\u1EE3c xem", `Vai tr\xF2 ${role} kh\xF4ng \u0111\u01B0\u1EE3c xem m\u1ED9t tr\u01B0\u1EDDng ho\u1EB7c ch\u1EC9 s\u1ED1 c\u1EE7a b\xE1o c\xE1o n\xE0y. H\xE3y b\u1ECF vai tr\xF2 \u0111\xF3 ho\u1EB7c b\u1EADt l\u1EA1i tr\u01B0\u1EDDng trong c\u1EA5u h\xECnh tr\u01B0\u1EDDng b\xE1o c\xE1o.`);
      }
      throw reason;
    }
  }
}
function assertReportConfigurationAvailable(query, columns, roles) {
  const configuration = normalizedReportCatalogConfiguration();
  const offered = (item) => roles && isHiddenForRoles(item, roles) ? { ...item, isActive: false } : item;
  const fields = new Map(configuration.fields.map((field) => [field.key, offered(field)]));
  const metrics = new Map(configuration.metrics.map((metric) => [metric.key, offered(metric)]));
  const unavailableRule = query.rules.find((rule) => !fields.get(rule.key)?.isActive || !fields.get(rule.key)?.filterable);
  if (unavailableRule) {
    throw new HttpProblem(422, "REPORT_FIELD_DISABLED", "Tr\u01B0\u1EDDng b\xE1o c\xE1o \u0111\xE3 t\u1EAFt", "B\u1ED9 l\u1ECDc \u0111ang d\xF9ng m\u1ED9t tr\u01B0\u1EDDng kh\xF4ng c\xF2n \u0111\u01B0\u1EE3c qu\u1EA3n tr\u1ECB vi\xEAn cho ph\xE9p.");
  }
  const groupField = fields.get(query.groupBy);
  if (!groupField?.isActive || !groupField.groupable) {
    throw new HttpProblem(422, "REPORT_GROUP_DISABLED", "C\xE1ch xem kh\xF4ng c\xF2n \xE1p d\u1EE5ng", "Tr\u01B0\u1EDDng ph\xE2n nh\xF3m kh\xF4ng c\xF2n \u0111\u01B0\u1EE3c qu\u1EA3n tr\u1ECB vi\xEAn cho ph\xE9p.");
  }
  if (query.pivotBy) {
    const pivotField = fields.get(query.pivotBy);
    if (!pivotField?.isActive || !pivotField.groupable) {
      throw new HttpProblem(422, "REPORT_PIVOT_DISABLED", "C\xE1ch xem b\u1EA3ng ch\xE9o kh\xF4ng c\xF2n \xE1p d\u1EE5ng", "Tr\u01B0\u1EDDng c\u1ED9t c\u1EE7a b\u1EA3ng ch\xE9o kh\xF4ng c\xF2n \u0111\u01B0\u1EE3c qu\u1EA3n tr\u1ECB vi\xEAn cho ph\xE9p.");
    }
  }
  if (query.metrics.some((key) => !metrics.get(key)?.isActive)) {
    throw new HttpProblem(422, "REPORT_METRIC_DISABLED", "Ch\u1EC9 s\u1ED1 b\xE1o c\xE1o \u0111\xE3 t\u1EAFt", "B\xE1o c\xE1o \u0111ang d\xF9ng m\u1ED9t ch\u1EC9 s\u1ED1 kh\xF4ng c\xF2n \u0111\u01B0\u1EE3c qu\u1EA3n tr\u1ECB vi\xEAn cho ph\xE9p.");
  }
  if (columns?.some((key) => {
    const field = fields.get(key);
    return !field?.isActive || !field.exportable;
  })) {
    throw new HttpProblem(422, "REPORT_EXPORT_FIELD_DISABLED", "C\u1ED9t xu\u1EA5t \u0111\xE3 t\u1EAFt", "B\xE1o c\xE1o \u0111ang d\xF9ng m\u1ED9t c\u1ED9t kh\xF4ng c\xF2n \u0111\u01B0\u1EE3c qu\u1EA3n tr\u1ECB vi\xEAn cho ph\xE9p xu\u1EA5t.");
  }
}
function applyReportFilters(items, filters) {
  return items.filter((finding) => {
    if (filters.branchCode && finding.branchCode !== filters.branchCode) return false;
    if (filters.department && finding.department !== filters.department) return false;
    if (filters.workflowStatus && finding.workflowStatus !== filters.workflowStatus) return false;
    if (filters.errorCode && !finding.errorCode.toLocaleLowerCase("vi-VN").includes(filters.errorCode.toLocaleLowerCase("vi-VN"))) return false;
    const findingDate = finding.auditDate || finding.createdAt.slice(0, 10);
    if (filters.dateFrom && findingDate < filters.dateFrom) return false;
    if (filters.dateTo && findingDate > filters.dateTo) return false;
    return true;
  });
}
function reportDefinitionOwnedBy(user, definition) {
  return user.roles.includes("ADMIN") || definition.createdByUserId === user.id;
}
function requireManagedReportDefinition(id, user) {
  const definition = appState.reportDefinitions.find((item) => item.id === id);
  if (!definition || !canAccessReportDefinition(user, definition)) {
    throw new HttpProblem(404, "REPORT_DEFINITION_NOT_FOUND", "Kh\xF4ng t\xECm th\u1EA5y b\xE1o c\xE1o", "B\xE1o c\xE1o kh\xF4ng t\u1ED3n t\u1EA1i ho\u1EB7c b\u1EA1n kh\xF4ng c\xF3 quy\u1EC1n xem.");
  }
  if (definition.isStandard && !user.roles.includes("ADMIN")) {
    throw new HttpProblem(403, "REPORT_DEFINITION_STANDARD_LOCKED", "B\xE1o c\xE1o chu\u1EA9n do qu\u1EA3n tr\u1ECB vi\xEAn qu\u1EA3n l\xFD", "B\xE1o c\xE1o chu\u1EA9n ch\u1EC9 qu\u1EA3n tr\u1ECB vi\xEAn \u0111\u01B0\u1EE3c s\u1EEDa hay x\xF3a. H\xE3y l\u01B0u m\u1ED9t b\u1EA3n sao c\u1EE7a ri\xEAng b\u1EA1n n\u1EBFu c\u1EA7n ch\u1EC9nh.");
  }
  if (!reportDefinitionOwnedBy(user, definition)) {
    throw new HttpProblem(403, "REPORT_DEFINITION_NOT_OWNER", "Kh\xF4ng c\xF3 quy\u1EC1n s\u1EEDa b\xE1o c\xE1o", "Ch\u1EC9 ng\u01B0\u1EDDi t\u1EA1o ho\u1EB7c qu\u1EA3n tr\u1ECB vi\xEAn \u0111\u01B0\u1EE3c s\u1EEDa hay x\xF3a b\xE1o c\xE1o n\xE0y.");
  }
  return definition;
}
function describeUserScope(user) {
  const parts = user.scopes.map((scope) => scope.scopeType === "ALL" ? "To\xE0n b\u1ED9 d\u1EEF li\u1EC7u" : [scope.clusterName, scope.branchName ? `Chi nh\xE1nh ${scope.orgUnitCode ?? ""} ${scope.branchName}`.replace(/\s+/g, " ").trim() : void 0, scope.departmentName].filter(Boolean).join(" / ") || scope.scopeType);
  return [...new Set(parts)].join("; ") || "Ch\u01B0a x\xE1c \u0111\u1ECBnh";
}
function reportFileName(title, dateStamp, extension) {
  const cleaned = title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "B\xE1o c\xE1o";
  return `${cleaned} - ${dateStamp}.${extension}`;
}
var REPORT_EXPORT_MAX_ROWS, reportFieldAccessors, workflowStatusLabels, slaStatusLabels;
var init_report_engine = __esm({
  "server/src/runtime/report-engine.ts"() {
    "use strict";
    init_contracts();
    init_state();
    init_date_format();
    init_problem();
    init_report_channels();
    REPORT_EXPORT_MAX_ROWS = Math.max(1, Number(process.env.REPORT_EXPORT_MAX_ROWS) || 1e4);
    reportFieldAccessors = {
      "dimension.channel": (finding) => finding.channelCode,
      "dimension.campaign": (finding) => finding.campaignId ?? "",
      "dimension.campaign_decision": (finding) => appState.auditCampaigns.find((campaign) => campaign.id === finding.campaignId)?.decisionNo ?? "",
      "dimension.cluster": (finding) => finding.clusterName,
      "dimension.branch": (finding) => finding.branchCode,
      "dimension.department": (finding) => finding.department || "",
      "dimension.cif": (finding) => finding.cif,
      "dimension.customer": (finding) => finding.customerName,
      "dimension.officer": (finding) => finding.officerName || "",
      "dimension.error_code": (finding) => finding.errorCode,
      "dimension.error_group": (finding) => finding.errorGroup ?? "",
      "dimension.workflow_status": (finding) => finding.workflowStatus,
      "dimension.sla_status": (finding) => finding.slaStatus,
      "dimension.inspection_team": (finding) => finding.inspectionTeamCode ?? "",
      "dimension.source_record": (finding) => finding.sourceRecordCode ?? "",
      "dimension.business_line": (finding) => finding.businessLine ?? "",
      "dimension.risk_level": (finding) => finding.riskLevel ?? "",
      "dimension.penalty_proposal": (finding) => finding.penaltyProposalCode ?? "",
      "date.audit": (finding) => finding.auditDate || finding.createdAt.slice(0, 10),
      "date.deadline": (finding) => finding.deadlineDate,
      "measure.credit_balance": (finding) => finding.creditBalance,
      "measure.collateral_value": (finding) => finding.collateralValue ?? 0,
      "measure.exposure": (finding) => finding.exposureAmount,
      "measure.quantity": (finding) => finding.quantity,
      "flag.overdue": (finding) => finding.isOverdue
    };
    workflowStatusLabels = {
      PENDING: "Ch\u1EDD chi nh\xE1nh kh\u1EAFc ph\u1EE5c",
      SUBMITTED_BRANCH: "Ch\u1EDD Ki\u1EC3m so\xE1t chi nh\xE1nh",
      SUBMITTED_BRANCH_LEADER: "Ch\u1EDD L\xE3nh \u0111\u1EA1o chi nh\xE1nh",
      SUBMITTED_INTERNAL: "Ch\u1EDD Kh\u1ED1i N\u1ED9i B\u1ED9",
      REJECTED: "\u0110\xE3 chuy\u1EC3n tr\u1EA3",
      WAIVED_RESOLVED: "\u0110\xE3 \u0111\xF3ng l\u1ED7i"
    };
    slaStatusLabels = {
      ON_TRACK: "Trong h\u1EA1n",
      DUE_SOON: "S\u1EAFp \u0111\u1EBFn h\u1EA1n",
      OVERDUE: "Qu\xE1 h\u1EA1n",
      // Was missing: a closed finding grouped or exported by SLA status rendered an empty label.
      CLOSED: "\u0110\xE3 \u0111\xF3ng"
    };
  }
});

// server/src/routes/reports.ts
import crypto22 from "node:crypto";
function registerReportRoutes(app2) {
  app2.get("/api/v1/reports/definitions", async (req) => {
    const user = getCurrentUser(req);
    return appState.reportDefinitions.filter((definition) => canAccessReportDefinition(user, definition));
  });
  app2.post("/api/v1/reports/definitions", async (req, reply) => {
    const user = getCurrentUser(req);
    const body = CreateReportDefinitionSchema.parse(req.body);
    const made = body.id ? appState.reportDefinitions.find((item) => item.id === body.id) : void 0;
    if (made) {
      if (made.createdByUserId !== user.id) throw new HttpProblem(409, "REPORT_DEFINITION_ID_EXISTS", "M\u1EABu b\xE1o c\xE1o n\xE0y \u0111\xE3 c\xF3", "L\u01B0u l\u1EA1i m\u1EABu \u0111\u1EC3 l\u1EA5y m\xE3 m\u1EDBi.");
      return reply.code(200).send(made);
    }
    if (body.query) assertReportConfigurationAvailable(body.query, body.exportColumns);
    assertSharedRolesCanRun(body.query, body.exportColumns, body.visibility === "ROLE_SHARED" ? body.sharedWithRoles : []);
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const definition = {
      id: body.id ?? `report-${crypto22.randomUUID()}`,
      name: body.name,
      description: body.description,
      filters: body.filters,
      columns: body.columns,
      query: body.query,
      exportColumns: body.exportColumns,
      presentation: body.presentation,
      visibility: body.visibility,
      sharedWithRoles: body.sharedWithRoles,
      sourceReportDefinitionId: body.sourceReportDefinitionId,
      createdByUserId: user.id,
      createdByName: user.fullName,
      createdAt: now,
      updatedAt: now
    };
    appState.reportDefinitions.unshift(definition);
    await persistLocalState();
    return reply.code(201).send(definition);
  });
  app2.patch("/api/v1/reports/definitions/:id", async (req) => {
    const user = getCurrentUser(req);
    const definition = requireManagedReportDefinition(req.params.id, user);
    const body = UpdateReportDefinitionSchema.parse(req.body);
    if (body.isStandard !== void 0 && !user.roles.includes("ADMIN")) {
      throw new HttpProblem(403, "REPORT_STANDARD_ADMIN_ONLY", "Ch\u1EC9 qu\u1EA3n tr\u1ECB vi\xEAn \u0111\u1EB7t b\xE1o c\xE1o chu\u1EA9n", "Ch\u1EC9 qu\u1EA3n tr\u1ECB vi\xEAn \u0111\u01B0\u1EE3c xu\u1EA5t b\u1EA3n ho\u1EB7c thu h\u1ED3i b\xE1o c\xE1o chu\u1EA9n.");
    }
    const next = { ...definition };
    if (body.name !== void 0) next.name = body.name;
    if (body.description !== void 0) next.description = body.description;
    if (body.visibility !== void 0) {
      next.visibility = body.visibility;
      next.sharedWithRoles = body.visibility === "PRIVATE" ? [] : body.sharedWithRoles ?? definition.sharedWithRoles;
    } else if (body.sharedWithRoles !== void 0 && definition.visibility === "ROLE_SHARED") {
      next.sharedWithRoles = body.sharedWithRoles;
    }
    if (next.visibility === "ROLE_SHARED" && next.sharedWithRoles.length === 0) {
      throw new HttpProblem(422, "VALIDATION_ERROR", "D\u1EEF li\u1EC7u kh\xF4ng h\u1EE3p l\u1EC7", "Ch\u1ECDn \xEDt nh\u1EA5t m\u1ED9t vai tr\xF2 \u0111\u01B0\u1EE3c xem b\xE1o c\xE1o chia s\u1EBB.");
    }
    if (body.isStandard === true && next.visibility !== "ROLE_SHARED") {
      throw new HttpProblem(422, "REPORT_STANDARD_NEEDS_ROLES", "Ch\u1ECDn vai tr\xF2 \u0111\u01B0\u1EE3c xem", "B\xE1o c\xE1o chu\u1EA9n ph\u1EA3i \u0111\u01B0\u1EE3c chia s\u1EBB cho \xEDt nh\u1EA5t m\u1ED9t vai tr\xF2.");
    }
    if (body.isStandard !== void 0) next.isStandard = body.isStandard || void 0;
    if (next.visibility !== "ROLE_SHARED") next.isStandard = void 0;
    if (next.visibility === "ROLE_SHARED") assertSharedRolesCanRun(next.query, next.exportColumns, next.sharedWithRoles);
    next.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
    Object.assign(definition, next);
    if (!next.isStandard) delete definition.isStandard;
    await persistLocalState();
    return definition;
  });
  app2.delete("/api/v1/reports/definitions/:id", async (req, reply) => {
    const user = getCurrentUser(req);
    const definition = requireManagedReportDefinition(req.params.id, user);
    appState.reportDefinitions = appState.reportDefinitions.filter((item) => item.id !== definition.id);
    await persistLocalState();
    return reply.code(204).send();
  });
  app2.get("/api/v1/reports/dashboards", async (req) => {
    return dashboardsFor(getCurrentUser(req));
  });
  app2.post("/api/v1/reports/dashboards", async (req, reply) => {
    const user = getCurrentUser(req);
    const body = CreateDashboardDefinitionSchema.parse(req.body);
    const reports = body.reportDefinitionIds.map((id) => appState.reportDefinitions.find((definition2) => definition2.id === id));
    if (reports.some((report) => !report || !canAccessReportDefinition(user, report))) {
      throw new HttpProblem(403, "DASHBOARD_REPORT_ACCESS_DENIED", "Kh\xF4ng c\xF3 quy\u1EC1n t\u1EA1o dashboard", "Ch\u1EC9 c\xF3 th\u1EC3 th\xEAm c\xE1c b\xE1o c\xE1o b\u1EA1n \u0111\u01B0\u1EE3c ph\xE9p xem v\xE0o dashboard.");
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const definition = {
      id: `dashboard-${crypto22.randomUUID()}`,
      name: body.name,
      reportDefinitionIds: body.reportDefinitionIds,
      visibility: body.visibility,
      sharedWithRoles: body.sharedWithRoles,
      createdByUserId: user.id,
      createdByName: user.fullName,
      createdAt: now,
      updatedAt: now
    };
    appState.dashboardDefinitions.unshift(definition);
    await persistLocalState();
    return reply.code(201).send(definition);
  });
  app2.get("/api/v1/reports/catalog", async (req) => {
    const scoped = await readScopedFindingsForAnalytics(getCurrentUser(req));
    return buildReportCatalog(scoped, getCurrentUser(req).roles);
  });
  app2.post("/api/v1/reports/runs", async (req) => {
    const query = ReportRunRequestSchema.parse(req.body);
    const runningUser = getCurrentUser(req);
    assertReportConfigurationAvailable(query, void 0, runningUser.roles);
    const scoped = await readScopedFindingsForAnalytics(runningUser);
    return executeReportRun(scoped, query);
  });
  app2.post("/api/v1/reports/drill", async (req) => {
    const request = ReportDrillRequestSchema.parse(req.body);
    const drillingUser = getCurrentUser(req);
    assertReportConfigurationAvailable(request.query, void 0, drillingUser.roles);
    const scoped = await readScopedFindingsForAnalytics(drillingUser);
    return executeReportDrill(scoped, request, drillingUser.roles);
  });
  app2.post("/api/v1/reports/exports", async (req, reply) => {
    const exportingUser = getCurrentUser(req);
    const request = ReportExportRequestSchema.parse(req.body);
    assertReportConfigurationAvailable(request.query, request.columns, exportingUser.roles);
    const scoped = await readScopedFindingsForAnalytics(exportingUser);
    const rows = applyCanonicalReportRules(scoped, request.query.rules, request.query.match);
    if (rows.length > REPORT_EXPORT_MAX_ROWS) {
      throw new HttpProblem(
        422,
        "REPORT_EXPORT_TOO_LARGE",
        "B\xE1o c\xE1o qu\xE1 l\u1EDBn \u0111\u1EC3 xu\u1EA5t",
        `B\u1ED9 l\u1ECDc \u0111ang kh\u1EDBp ${rows.length.toLocaleString("vi-VN")} d\xF2ng, v\u01B0\u1EE3t m\u1EE9c ${REPORT_EXPORT_MAX_ROWS.toLocaleString("vi-VN")} d\xF2ng cho m\u1ED9t l\u1EA7n xu\u1EA5t. H\xE3y thu h\u1EB9p \u0111i\u1EC1u ki\u1EC7n l\u1ECDc (theo chi nh\xE1nh, \u0111o\xE0n ki\u1EC3m tra ho\u1EB7c kho\u1EA3ng th\u1EDDi gian) r\u1ED3i xu\u1EA5t l\u1EA1i.`
      );
    }
    recordUserSecurityEvent(req, exportingUser, {
      type: "DATA_REPORT_EXPORTED",
      outcome: "SUCCESS",
      detail: `Xu\u1EA5t b\xE1o c\xE1o ${request.format.toUpperCase()} g\u1ED3m ${rows.length} d\xF2ng trong ph\u1EA1m vi d\u1EEF li\u1EC7u \u0111\u01B0\u1EE3c c\u1EA5p.`
    });
    await flushSecurityEvents();
    const configuration = normalizedReportCatalogConfiguration();
    const configuredFields = configuration.fields;
    const configuredMetrics = configuration.metrics;
    const columns = request.columns.map((key) => configuredFields.find((field) => field.key === key));
    const dateStamp = fileNameDate();
    const exportValue = (key, finding) => {
      const field = configuredFields.find((item) => item.key === key);
      const value = reportFieldAccessors[key](finding);
      return field.valueType === "ENUM" || field.valueType === "BOOLEAN" ? reportValueLabel(key, value, finding) : value;
    };
    const run = executeReportRun(scoped, request.query);
    const presentation = request.presentation;
    const metricFormat = (key) => presentation?.metrics?.[key];
    const metricLabel = (key) => {
      const custom = metricFormat(key)?.label;
      if (custom) return custom;
      const metric = configuredMetrics.find((item) => item.key === key);
      if (metric.unit === "MILLION_VND") return `${metric.label} (tri\u1EC7u \u0111\u1ED3ng)`;
      if (metric.unit === "PERCENT") return `${metric.label} (%)`;
      return metric.label;
    };
    const groupFieldLabel = presentation?.rowLabel || configuredFields.find((item) => item.key === request.query.groupBy).label;
    const ruleValue = (rule) => {
      if (rule.operator === "op.is_true" || rule.operator === "op.is_false") return "";
      const isDateRule = configuredFields.find((item) => item.key === rule.key)?.valueType === "DATE";
      if (rule.operator === "op.between") return isDateRule ? `${formatFilterBound(rule.from)} \u0111\u1EBFn ${formatFilterBound(rule.to)}` : `${String(rule.from ?? "")} \u0111\u1EBFn ${String(rule.to ?? "")}`;
      if (rule.operator === "op.in") return (rule.values || []).join(", ");
      if (isDateRule) return rule.value === void 0 ? "" : formatDate(String(rule.value));
      const sample = scoped.find((finding) => String(reportFieldAccessors[rule.key](finding)) === String(rule.value));
      return sample ? reportValueLabel(rule.key, reportFieldAccessors[rule.key](sample), sample) : String(rule.value ?? "");
    };
    const additiveMetrics = /* @__PURE__ */ new Set([
      "metric.finding_count",
      "metric.exposure_sum",
      "metric.credit_balance_sum",
      "metric.collateral_value_sum",
      "metric.quantity_sum",
      "metric.overdue_count",
      "metric.resolved_count"
    ]);
    const metricUnit = (key) => configuredMetrics.find((item) => item.key === key).unit;
    const metricCode = (key) => metricNumberFormat(metricUnit(key), metricFormat(key)?.decimals, metricFormat(key)?.suffix);
    const title = presentation?.title?.trim() || request.reportName?.trim() || (request.section === "detail" ? "Danh s\xE1ch h\u1ED3 s\u01A1 chi ti\u1EBFt" : `B\xE1o c\xE1o theo ${groupFieldLabel}`);
    const pivotAccessor = request.query.pivotBy ? reportFieldAccessors[request.query.pivotBy] : void 0;
    const pivotMetric = run.pivot?.metric;
    const pivotColumnTotals = run.pivot && pivotMetric && pivotAccessor && additiveMetrics.has(pivotMetric) ? run.pivot.columns.map((column) => calculateReportMetric(rows.filter((finding) => String(pivotAccessor(finding) || "UNASSIGNED") === column.key), pivotMetric)) : void 0;
    const report = {
      generatedAt: run.generatedAt,
      generatedBy: exportingUser.fullName,
      scope: describeUserScope(exportingUser),
      matchedCount: run.matchedFindingCount,
      section: request.section,
      filters: request.query.rules.map((rule) => {
        const field = configuredFields.find((item) => item.key === rule.key);
        const operator = REPORT_OPERATOR_CATALOG.find((item) => item.key === rule.operator);
        const value = ruleValue(rule);
        return `${field.label}: ${operator.label}${value ? ` ${value}` : ""}`;
      }),
      summary: [
        { label: "D\xF2ng d\u1EEF li\u1EC7u ph\xF9 h\u1EE3p", value: run.matchedFindingCount, numFmt: "#,##0" },
        ...request.query.metrics.map((key) => ({ label: metricLabel(key), value: run.metricValues[key] || 0, numFmt: metricCode(key) }))
      ],
      title,
      groupLabel: groupFieldLabel,
      groupColumns: [
        { label: groupFieldLabel, kind: "text" },
        ...request.query.metrics.map((key) => ({ label: metricLabel(key), kind: "number", numFmt: metricCode(key) }))
      ],
      // Số đi ra dưới dạng chuỗi đã định dạng khi người dùng có đặt số lẻ hoặc hậu tố; nếu không thì
      // giữ nguyên kiểu số để Excel còn tính toán được trên đó.
      groupRows: run.groups.map((row) => [row.label, ...request.query.metrics.map((key) => {
        const value = row.metricValues[key] || 0;
        const format = metricFormat(key);
        return format?.decimals !== void 0 || format?.suffix ? formatReportMetricValue(value, format) : value;
      })]),
      // Excel luôn nhận số thật; số lẻ và hậu tố đi vào mã định dạng ô chứ không vào chuỗi.
      groupValues: run.groups.map((row) => [row.label, ...request.query.metrics.map((key) => row.metricValues[key] || 0)]),
      groupTones: run.groups.map((row) => [
        void 0,
        ...request.query.metrics.map((key) => reportHighlightTone(row.metricValues[key] || 0, metricFormat(key)))
      ]),
      groupTotals: ["T\u1ED5ng c\u1ED9ng", ...request.query.metrics.map((key) => run.metricValues[key] || 0)],
      // Trường ở vùng "Cột" đi vào tệp thay vì bị bỏ rơi. Không có phần này thì mọi thiết kế bảng chéo
      // đều xuất ra đúng một bảng một chiều, và người dùng không có dấu hiệu nào để nhận ra.
      pivot: run.pivot && {
        rowLabel: groupFieldLabel,
        columnLabel: configuredFields.find((item) => item.key === run.pivot.columnField).label,
        metricLabel: metricLabel(run.pivot.metric),
        columns: run.pivot.columns.map((column) => column.label),
        numFmt: metricCode(run.pivot.metric),
        rows: run.pivot.rows.map((row) => ({
          label: row.label,
          values: run.pivot.columns.map((column) => row.values[column.key] || 0),
          total: row.total
        })),
        ...pivotColumnTotals && pivotMetric ? { totals: pivotColumnTotals, grandTotal: calculateReportMetric(rows, pivotMetric) } : {}
      },
      detailColumns: columns.map((column) => ({
        label: column.label,
        kind: column.valueType === "NUMBER" ? "number" : column.valueType === "DATE" ? "date" : column.valueType === "BOOLEAN" ? "boolean" : "text",
        ...column.valueType === "NUMBER" ? { numFmt: column.key === "measure.quantity" ? "#,##0" : "#,##0.0" } : {}
      })),
      detailRows: rows.map((finding) => request.columns.map((key) => exportValue(key, finding)))
    };
    const sendFile = (extension, contentType) => reply.header("content-type", contentType).header("content-disposition", buildAttachmentContentDisposition(reportFileName(title, dateStamp, extension)));
    if (request.format === "csv") {
      const grid = request.section === "detail" ? { columns: report.detailColumns, rows: report.detailRows.map((row) => row.map((value, index) => report.detailColumns[index]?.kind === "date" ? formatDate(value) : value)) } : report.pivot ? {
        columns: [
          { label: report.pivot.rowLabel },
          ...report.pivot.columns.map((label) => ({ label })),
          { label: "T\u1ED5ng" }
        ],
        rows: report.pivot.rows.map((row) => [row.label, ...row.values, row.total])
      } : { columns: report.groupColumns, rows: report.groupRows };
      const header = grid.columns.map((column) => csvCell(column.label)).join(",");
      const csvRows = grid.rows.map((row) => row.map(csvCell).join(","));
      const csv = `\uFEFF${[header, ...csvRows].join("\r\n")}`;
      return sendFile("csv", "text/csv; charset=utf-8").send(csv);
    }
    if (request.format === "html") {
      return sendFile("html", "text/html; charset=utf-8").send(renderReportHtml(report));
    }
    return sendFile("xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet").send(await renderReportXlsx(report));
  });
  app2.post("/api/v1/reports/exports/log", async (req, reply) => {
    const user = getCurrentUser(req);
    const body = ReportExportLogSchema.parse(req.body);
    const idempotency = req.headers["idempotency-key"] ? await idempotencyContext(req, user, body) : void 0;
    if (idempotency?.replay) return reply.code(204).send();
    recordUserSecurityEvent(req, user, {
      type: "DATA_REPORT_EXPORTED",
      outcome: "SUCCESS",
      detail: `Xu\u1EA5t b\xE1o c\xE1o ${body.format.toUpperCase()} tr\xEAn m\xE1y g\u1ED3m ${body.rowCount} d\xF2ng (d\u1EEF li\u1EC7u t\xEDnh \u0111\u1EBFn ${formatDateTime(body.takenAt)}, xu\u1EA5t l\xFAc ${formatDateTime(body.exportedAt)}).`
    });
    await flushSecurityEvents();
    if (idempotency) await rememberIdempotentResponse(idempotency, { logged: true }, 204);
    return reply.code(204).send();
  });
  app2.get("/api/v1/reports/summary", async (req) => {
    const filters = ReportFilterSchema.parse(req.query);
    const scoped = applyReportFilters(await readScopedFindingsForAnalytics(getCurrentUser(req)), filters);
    const breakdown = (keyOf, labelOf) => {
      const groups = /* @__PURE__ */ new Map();
      for (const finding of scoped) {
        const key = keyOf(finding);
        const group = groups.get(key);
        if (group) group.push(finding);
        else groups.set(key, [finding]);
      }
      return [...groups.entries()].map(([key, items]) => ({
        key,
        label: labelOf(items[0]),
        customerCount: uniqueCustomerCount(items),
        findingCount: items.length,
        exposureAmount: items.reduce((sum, item) => sum + item.exposureAmount, 0)
      })).sort((a, b) => b.findingCount - a.findingCount || a.label.localeCompare(b.label));
    };
    const summary = {
      generatedAt: (/* @__PURE__ */ new Date()).toISOString(),
      totalCustomers: uniqueCustomerCount(scoped),
      totalFindings: scoped.length,
      totalExposure: scoped.reduce((sum, finding) => sum + finding.exposureAmount, 0),
      byBranch: breakdown((finding) => finding.branchCode, (finding) => `${finding.branchCode} \xB7 ${finding.branchName}`).map((row) => ({ ...row, branchCode: row.key })),
      byDepartment: breakdown((finding) => `${finding.branchCode}:${finding.department || "UNASSIGNED"}`, (finding) => finding.department || "Ch\u01B0a ph\xE2n ph\xF2ng").map((row) => ({ ...row, department: row.label })),
      byStatus: breakdown((finding) => finding.workflowStatus, (finding) => workflowStatusLabels[finding.workflowStatus]).map((row) => ({ ...row, workflowStatus: row.key }))
    };
    return summary;
  });
  app2.get("/api/v1/reports/findings.csv", async (req, reply) => {
    const exportingUser = getCurrentUser(req);
    const filters = ReportFilterSchema.parse(req.query);
    const scoped = applyReportFilters(await readScopedFindingsForAnalytics(exportingUser), filters);
    if (scoped.length > REPORT_EXPORT_MAX_ROWS) {
      throw new HttpProblem(
        422,
        "REPORT_EXPORT_TOO_LARGE",
        "B\xE1o c\xE1o qu\xE1 l\u1EDBn \u0111\u1EC3 xu\u1EA5t",
        `B\u1ED9 l\u1ECDc \u0111ang kh\u1EDBp ${scoped.length.toLocaleString("vi-VN")} d\xF2ng, v\u01B0\u1EE3t m\u1EE9c ${REPORT_EXPORT_MAX_ROWS.toLocaleString("vi-VN")} d\xF2ng cho m\u1ED9t l\u1EA7n xu\u1EA5t. H\xE3y thu h\u1EB9p \u0111i\u1EC1u ki\u1EC7n l\u1ECDc (theo chi nh\xE1nh, ph\xF2ng ho\u1EB7c kho\u1EA3ng th\u1EDDi gian) r\u1ED3i xu\u1EA5t l\u1EA1i.`
      );
    }
    recordUserSecurityEvent(req, exportingUser, {
      type: "DATA_REPORT_EXPORTED",
      outcome: "SUCCESS",
      detail: `Xu\u1EA5t CSV danh s\xE1ch h\u1ED3 s\u01A1 g\u1ED3m ${scoped.length} d\xF2ng trong ph\u1EA1m vi d\u1EEF li\u1EC7u \u0111\u01B0\u1EE3c c\u1EA5p.`
    });
    await flushSecurityEvents();
    const exportable = reportFieldKeysOfferedTo(exportingUser.roles, "export");
    const allLegacyColumns = [
      { label: "CIF", field: "dimension.cif", value: (item) => item.cif },
      { label: "T\xEAn kh\xE1ch h\xE0ng", field: "dimension.customer", value: (item) => item.customerName },
      { label: "C\u1EE5m", field: "dimension.cluster", value: (item) => item.clusterName },
      { label: "Chi nh\xE1nh", field: "dimension.branch", value: (item) => item.branchName },
      { label: "Ph\xF2ng", field: "dimension.department", value: (item) => item.department },
      { label: "M\xE3 chi nh\xE1nh", field: "dimension.branch", value: (item) => item.branchCode },
      { label: "C\xE1n b\u1ED9", field: "dimension.officer", value: (item) => item.officerName },
      { label: "M\xE3 l\u1ED7i", field: "dimension.error_code", value: (item) => item.errorCode },
      { label: "Ti\xEAu \u0111\u1EC1 l\u1ED7i", field: "dimension.error_code", value: (item) => item.errorTitle },
      { label: "Chi ti\u1EBFt l\u1ED7i", field: "dimension.error_code", value: (item) => item.description },
      { label: "Tr\u1EA1ng th\xE1i", field: "dimension.workflow_status", value: (item) => item.workflowStatus },
      { label: "D\u01B0 n\u1EE3", field: "measure.credit_balance", value: (item) => item.creditBalance },
      { label: "Gi\xE1 tr\u1ECB \u1EA3nh h\u01B0\u1EDFng", field: "measure.exposure", value: (item) => item.exposureAmount }
    ];
    const legacyColumns = allLegacyColumns.filter((column) => exportable.has(column.field));
    const header = legacyColumns.map((column) => column.label).join(",");
    const rows = scoped.map((item) => legacyColumns.map((column) => column.value(item)));
    const csv = `\uFEFF${header}\r
${rows.map((row) => row.map(csvCell).join(",")).join("\r\n")}`;
    return reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", `attachment; filename="audit-bgs-findings-${fileNameDate()}.csv"`).send(csv);
  });
}
var init_reports = __esm({
  async "server/src/routes/reports.ts"() {
    "use strict";
    init_access();
    init_state();
    init_contracts();
    init_problem();
    init_report_channels();
    init_date_format();
    init_report_xlsx();
    init_report_export();
    init_content_disposition();
    init_report_engine();
    init_finding_support();
    await init_persistence();
    await init_dashboard_summary();
    await init_idempotency();
  }
});

// server/src/security/totp.ts
import { createCipheriv, createDecipheriv, createHmac, randomBytes as randomBytes2, timingSafeEqual } from "node:crypto";
function decodeBase32(value) {
  const normalized = value.replace(/[=\s-]/g, "").toUpperCase();
  if (!normalized || !/^[A-Z2-7]+$/.test(normalized)) throw new Error("Invalid TOTP secret.");
  let bits = 0;
  let buffer = 0;
  const bytes = [];
  for (const character of normalized) {
    buffer = buffer << 5 | BASE32_ALPHABET.indexOf(character);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push(buffer >>> bits & 255);
    }
  }
  return Buffer.from(bytes);
}
function encodeBase32(value) {
  let bits = 0;
  let buffer = 0;
  let output = "";
  for (const byte of value) {
    buffer = buffer << 8 | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      output += BASE32_ALPHABET[buffer >>> bits & 31];
    }
  }
  if (bits > 0) output += BASE32_ALPHABET[buffer << 5 - bits & 31];
  return output;
}
function counterBuffer(counter) {
  const result = Buffer.alloc(8);
  result.writeUInt32BE(Math.floor(counter / 4294967296), 0);
  result.writeUInt32BE(counter >>> 0, 4);
  return result;
}
function generateTotpSecret() {
  return encodeBase32(randomBytes2(20));
}
function generateTotpCode(secret, timestampMs = Date.now(), digits = TOTP_DIGITS) {
  if (![6, 8].includes(digits)) throw new Error("TOTP digits must be 6 or 8.");
  const counter = Math.floor(timestampMs / 1e3 / TOTP_PERIOD_SECONDS);
  const digest = createHmac("sha1", decodeBase32(secret)).update(counterBuffer(counter)).digest();
  const offset = digest[digest.length - 1] & 15;
  const binary = (digest[offset] & 127) << 24 | (digest[offset + 1] & 255) << 16 | (digest[offset + 2] & 255) << 8 | digest[offset + 3] & 255;
  return String(binary % 10 ** digits).padStart(digits, "0");
}
function matchingTotpCounter(secret, submittedCode, timestampMs = Date.now(), window = 1) {
  if (!/^\d{6}$/.test(submittedCode) || !Number.isInteger(window) || window < 0 || window > 2) return void 0;
  try {
    for (let offset = -window; offset <= window; offset += 1) {
      const candidateTimestamp = timestampMs + offset * TOTP_PERIOD_SECONDS * 1e3;
      const expected = Buffer.from(generateTotpCode(secret, candidateTimestamp));
      const actual = Buffer.from(submittedCode);
      if (timingSafeEqual(expected, actual)) return Math.floor(candidateTimestamp / 1e3 / TOTP_PERIOD_SECONDS);
    }
  } catch {
    return void 0;
  }
  return void 0;
}
function verifyTotpCode(secret, submittedCode, timestampMs = Date.now(), window = 1) {
  return matchingTotpCounter(secret, submittedCode, timestampMs, window) !== void 0;
}
function buildOtpAuthUri(secret, accountName, issuer = "Audit Monitoring") {
  const normalizedSecret = secret.replace(/[=\s-]/g, "").toUpperCase();
  decodeBase32(normalizedSecret);
  const label = `${issuer}:${accountName}`;
  return `otpauth://totp/${encodeURIComponent(label)}?secret=${encodeURIComponent(normalizedSecret)}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}
function encryptionKey2(value) {
  const trimmed = value.trim();
  const key = /^[0-9a-f]{64}$/i.test(trimmed) ? Buffer.from(trimmed, "hex") : Buffer.from(trimmed, "base64");
  if (key.length !== 32) throw new Error("TOTP encryption key must be 32 bytes.");
  return key;
}
function encryptTotpSecret(secret, key) {
  decodeBase32(secret);
  const iv = randomBytes2(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey2(key), iv);
  const encrypted = Buffer.concat([cipher.update(secret), cipher.final()]);
  return ["v1", iv, cipher.getAuthTag(), encrypted].map((part) => part.toString("base64url")).join(".");
}
function decryptTotpSecret(payload, key) {
  const [version, ivEncoded, tagEncoded, dataEncoded] = payload.split(".");
  if (version !== "v1" || !ivEncoded || !tagEncoded || !dataEncoded) throw new Error("Invalid encrypted TOTP secret.");
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey2(key), Buffer.from(ivEncoded, "base64url"));
  decipher.setAuthTag(Buffer.from(tagEncoded, "base64url"));
  const plaintext = Buffer.concat([decipher.update(Buffer.from(dataEncoded, "base64url")), decipher.final()]).toString("utf8");
  decodeBase32(plaintext);
  return plaintext;
}
var BASE32_ALPHABET, TOTP_PERIOD_SECONDS, TOTP_DIGITS;
var init_totp = __esm({
  "server/src/security/totp.ts"() {
    "use strict";
    BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    TOTP_PERIOD_SECONDS = 30;
    TOTP_DIGITS = 6;
  }
});

// server/src/security/password.ts
import { randomBytes as randomBytes3, scrypt, timingSafeEqual as timingSafeEqual2 } from "node:crypto";
import { promisify } from "node:util";
async function hashPassword(password) {
  const salt = randomBytes3(16);
  const derivedKey = await scryptAsync(password, salt, KEY_LENGTH);
  return `scrypt$${salt.toString("base64url")}$${derivedKey.toString("base64url")}`;
}
async function verifyPassword(password, encoded) {
  const [algorithm, saltValue, keyValue, extra] = encoded.split("$");
  if (algorithm !== "scrypt" || !saltValue || !keyValue || extra !== void 0) return false;
  try {
    const salt = Buffer.from(saltValue, "base64url");
    const expected = Buffer.from(keyValue, "base64url");
    if (salt.length !== 16 || expected.length !== KEY_LENGTH) return false;
    const actual = await scryptAsync(password, salt, expected.length);
    return timingSafeEqual2(actual, expected);
  } catch {
    return false;
  }
}
var scryptAsync, KEY_LENGTH;
var init_password = __esm({
  "server/src/security/password.ts"() {
    "use strict";
    scryptAsync = promisify(scrypt);
    KEY_LENGTH = 64;
  }
});

// server/src/runtime/user-assignment.ts
function invalidUserAssignment(detail, code = "USER_ASSIGNMENT_INVALID") {
  throw new HttpProblem(422, code, "Ph\xE2n lu\u1ED3ng ng\u01B0\u1EDDi d\xF9ng kh\xF4ng h\u1EE3p l\u1EC7", detail);
}
function resolveUserAssignment(user, input) {
  const internalTeamId = input.internalTeamId || void 0;
  const clusterId = input.clusterId || void 0;
  const clusterName = input.clusterName || void 0;
  const branchCode = input.branchCode || void 0;
  const departmentId = input.departmentId || void 0;
  const departmentName = input.department || void 0;
  const hasBranchAssignment = Boolean(clusterId || clusterName || branchCode || departmentId || departmentName);
  if (user.portal === "INTERNAL") {
    if (hasBranchAssignment) invalidUserAssignment("T\xE0i kho\u1EA3n n\u1ED9i b\u1ED9 ch\u1EC9 \u0111\u01B0\u1EE3c ph\xE2n v\xE0o Nh\xF3m n\u1ED9i b\u1ED9.");
    if (!internalTeamId) {
      if (input.teamRole) invalidUserAssignment("Kh\xF4ng th\u1EC3 \u0111\u1EB7t vai tr\xF2 nh\xF3m khi ch\u01B0a ch\u1ECDn Nh\xF3m n\u1ED9i b\u1ED9.");
      return {
        orgUnitId: void 0,
        internalTeamId: void 0,
        internalTeamName: void 0,
        teamRole: void 0,
        clusterName: void 0,
        branchCode: void 0,
        branchName: void 0,
        department: void 0,
        scopes: ["ADMIN", "SUPERVISOR"].includes(user.primaryRole) ? [{ scopeType: "ALL" }] : []
      };
    }
    const internalTeam = appState.orgUnits.find((unit) => unit.id === internalTeamId && unit.type === "INTERNAL_TEAM" && unit.isActive);
    if (!internalTeam) invalidUserAssignment("Nh\xF3m n\u1ED9i b\u1ED9 kh\xF4ng t\u1ED3n t\u1EA1i ho\u1EB7c \u0111\xE3 ng\u1EEBng ho\u1EA1t \u0111\u1ED9ng.", "INTERNAL_TEAM_INVALID");
    const expectedTeamRole = user.primaryRole === "INTERNAL_APPROVER" ? "LEAD" : user.primaryRole === "INTERNAL_OFFICER" ? "MEMBER" : input.teamRole ?? void 0;
    if (expectedTeamRole && input.teamRole !== expectedTeamRole) {
      invalidUserAssignment(`Vai tr\xF2 nh\xF3m c\u1EE7a ${user.primaryRole} ph\u1EA3i l\xE0 ${expectedTeamRole}.`);
    }
    if (expectedTeamRole === "LEAD" && appState.appUsers.some((candidate) => candidate.id !== user.id && candidate.isActive && candidate.internalTeamId === internalTeam.id && candidate.teamRole === "LEAD")) {
      throw new HttpProblem(409, "INTERNAL_TEAM_LEAD_EXISTS", "Nh\xF3m \u0111\xE3 c\xF3 tr\u01B0\u1EDFng nh\xF3m", "M\u1ED7i nh\xF3m ch\u1EC9 c\xF3 m\u1ED9t Tr\u01B0\u1EDFng nh\xF3m ki\u1EC3m so\xE1t \u0111ang ho\u1EA1t \u0111\u1ED9ng.");
    }
    return {
      orgUnitId: internalTeam.id,
      internalTeamId: internalTeam.id,
      internalTeamName: internalTeam.name,
      teamRole: expectedTeamRole,
      clusterName: void 0,
      branchCode: void 0,
      branchName: void 0,
      department: void 0,
      scopes: [{ scopeType: "ALL" }]
    };
  }
  if (internalTeamId || input.teamRole) invalidUserAssignment("T\xE0i kho\u1EA3n chi nh\xE1nh kh\xF4ng \u0111\u01B0\u1EE3c ph\xE2n v\xE0o Nh\xF3m n\u1ED9i b\u1ED9.");
  if (!hasBranchAssignment) {
    return {
      orgUnitId: void 0,
      internalTeamId: void 0,
      internalTeamName: void 0,
      teamRole: void 0,
      clusterName: void 0,
      branchCode: void 0,
      branchName: void 0,
      department: void 0,
      scopes: []
    };
  }
  if (departmentName && !branchCode && !departmentId) {
    invalidUserAssignment("Ph\xF2ng / PGD ph\u1EA3i \u0111i c\xF9ng Chi nh\xE1nh ho\u1EB7c departmentId \u0111\u1EC3 x\xE1c \u0111\u1ECBnh \u0111\u1ECBa b\xE0n.");
  }
  const sameName = (left, right) => left !== void 0 && right !== void 0 && left.toLocaleLowerCase("vi-VN") === right.toLocaleLowerCase("vi-VN");
  const requestedCluster = clusterId ? appState.orgUnits.find((unit) => unit.id === clusterId && unit.type === "CLUSTER" && unit.isActive) : !branchCode && !departmentId && clusterName ? appState.orgUnits.find((unit) => unit.type === "CLUSTER" && unit.isActive && sameName(unit.name, clusterName)) : void 0;
  if ((clusterId || !branchCode && !departmentId && clusterName) && !requestedCluster) {
    invalidUserAssignment("C\u1EE5m \u0111\u1ECBa b\xE0n kh\xF4ng t\u1ED3n t\u1EA1i ho\u1EB7c \u0111\xE3 ng\u1EEBng ho\u1EA1t \u0111\u1ED9ng.", "CLUSTER_ASSIGNMENT_INVALID");
  }
  let branch = branchCode ? appState.orgUnits.find((unit) => unit.code === branchCode && unit.type === "BRANCH" && unit.isActive) : void 0;
  let cluster = requestedCluster;
  if (branch) {
    const branchCluster = appState.orgUnits.find((unit) => unit.id === branch.parentId && unit.type === "CLUSTER" && unit.isActive);
    if (!branchCluster || cluster && branchCluster.id !== cluster.id) {
      invalidUserAssignment("Chi nh\xE1nh kh\xF4ng thu\u1ED9c C\u1EE5m \u0111\u1ECBa b\xE0n \u0111\xE3 ch\u1ECDn.", "BRANCH_ASSIGNMENT_INVALID");
    }
    cluster = branchCluster;
  }
  const requestedDepartment = departmentId ? appState.orgUnits.find((unit) => unit.id === departmentId && unit.type === "DEPARTMENT" && unit.isActive) : void 0;
  if (departmentId && !requestedDepartment) {
    invalidUserAssignment("Ph\xF2ng / PGD kh\xF4ng t\u1ED3n t\u1EA1i ho\u1EB7c \u0111\xE3 ng\u1EEBng ho\u1EA1t \u0111\u1ED9ng.", "DEPARTMENT_ASSIGNMENT_INVALID");
  }
  if (requestedDepartment) {
    const departmentBranch = appState.orgUnits.find((unit) => unit.id === requestedDepartment.parentId && unit.type === "BRANCH" && unit.isActive);
    const departmentCluster = departmentBranch?.parentId ? appState.orgUnits.find((unit) => unit.id === departmentBranch.parentId && unit.type === "CLUSTER" && unit.isActive) : void 0;
    if (!departmentBranch || !departmentCluster || branch && departmentBranch.id !== branch.id || cluster && departmentCluster.id !== cluster.id) {
      invalidUserAssignment("Ph\xF2ng / PGD kh\xF4ng thu\u1ED9c Chi nh\xE1nh v\xE0 C\u1EE5m \u0111\u1ECBa b\xE0n \u0111\xE3 ch\u1ECDn.", "BRANCH_ASSIGNMENT_INVALID");
    }
    branch = departmentBranch;
    cluster = departmentCluster;
  }
  if (!branch && (branchCode || departmentName)) {
    invalidUserAssignment("Chi nh\xE1nh kh\xF4ng t\u1ED3n t\u1EA1i ho\u1EB7c \u0111\xE3 ng\u1EEBng ho\u1EA1t \u0111\u1ED9ng.", "BRANCH_ASSIGNMENT_INVALID");
  }
  const department = departmentId ? requestedDepartment : departmentName ? appState.orgUnits.find((unit) => unit.parentId === branch?.id && unit.type === "DEPARTMENT" && sameName(unit.name, departmentName) && unit.isActive) : void 0;
  if (departmentName && (!department || !sameName(department.name, departmentName))) {
    invalidUserAssignment("Ph\xF2ng / PGD kh\xF4ng t\u1ED3n t\u1EA1i trong Chi nh\xE1nh \u0111\xE3 ch\u1ECDn.", "DEPARTMENT_ASSIGNMENT_INVALID");
  }
  if (!cluster && !branch && !department) {
    invalidUserAssignment("Kh\xF4ng th\u1EC3 x\xE1c \u0111\u1ECBnh C\u1EE5m \u0111\u1ECBa b\xE0n t\u1EEB th\xF4ng tin ph\xE2n lu\u1ED3ng.", "CLUSTER_ASSIGNMENT_INVALID");
  }
  if (cluster && !branch && !department) {
    return {
      orgUnitId: cluster.id,
      internalTeamId: void 0,
      internalTeamName: void 0,
      teamRole: void 0,
      clusterName: cluster.name,
      branchCode: void 0,
      branchName: void 0,
      department: void 0,
      scopes: [{ scopeType: "CLUSTER", orgUnitId: cluster.id, clusterName: cluster.name }]
    };
  }
  if (!branch || !cluster) {
    invalidUserAssignment("Kh\xF4ng th\u1EC3 x\xE1c \u0111\u1ECBnh \u0111\u1EA7y \u0111\u1EE7 C\u1EE5m v\xE0 Chi nh\xE1nh t\u1EEB th\xF4ng tin ph\xE2n lu\u1ED3ng.", "BRANCH_ASSIGNMENT_INVALID");
  }
  return {
    orgUnitId: department?.id ?? branch.id,
    internalTeamId: void 0,
    internalTeamName: void 0,
    teamRole: void 0,
    clusterName: cluster.name,
    branchCode: branch.code,
    branchName: branch.name,
    department: department?.name,
    scopes: [{
      scopeType: department ? branchScopeTypeForRole(user.primaryRole) : "BRANCH",
      orgUnitId: branch.id,
      orgUnitCode: branch.code,
      clusterName: cluster.name,
      branchName: branch.name,
      ...department ? { departmentName: department.name } : {}
    }]
  };
}
var init_user_assignment = __esm({
  "server/src/runtime/user-assignment.ts"() {
    "use strict";
    init_problem();
    init_state();
    init_access_control();
  }
});

// server/src/runtime/login-limits.ts
var LOGIN_FAILURE_LIMIT, LOGIN_FAILURE_WINDOW_MS, LOGIN_LOCKOUT_MS;
var init_login_limits = __esm({
  "server/src/runtime/login-limits.ts"() {
    "use strict";
    LOGIN_FAILURE_LIMIT = 8;
    LOGIN_FAILURE_WINDOW_MS = 15 * 6e4;
    LOGIN_LOCKOUT_MS = 15 * 6e4;
  }
});

// server/src/runtime/login-security.ts
async function assertLoginNotLocked(usernameKey, nowMs) {
  if (postgresAuthSecurityState) {
    const lockedUntil = await postgresAuthSecurityState.lockedUntil(usernameKey, nowMs);
    if (!lockedUntil) return;
    const remainingMs2 = Date.parse(lockedUntil) - nowMs;
    const minutes2 = Math.max(1, Math.ceil(remainingMs2 / 6e4));
    throw new HttpProblem(
      429,
      "LOGIN_TEMPORARILY_LOCKED",
      "T\xE0i kho\u1EA3n t\u1EA1m kho\xE1",
      `\u0110\xE3 nh\u1EADp sai m\u1EADt kh\u1EA9u qu\xE1 ${LOGIN_FAILURE_LIMIT} l\u1EA7n. H\xE3y th\u1EED l\u1EA1i sau kho\u1EA3ng ${minutes2} ph\xFAt ho\u1EB7c li\xEAn h\u1EC7 qu\u1EA3n tr\u1ECB vi\xEAn \u0111\u1EC3 \u0111\u1EB7t l\u1EA1i m\u1EADt kh\u1EA9u.`
    );
  }
  const record = appState.loginAttempts.find((item) => item.key === usernameKey);
  if (!record?.lockedUntil) return;
  const remainingMs = Date.parse(record.lockedUntil) - nowMs;
  if (remainingMs <= 0) return;
  const minutes = Math.max(1, Math.ceil(remainingMs / 6e4));
  throw new HttpProblem(
    429,
    "LOGIN_TEMPORARILY_LOCKED",
    "T\xE0i kho\u1EA3n t\u1EA1m kho\xE1",
    `\u0110\xE3 nh\u1EADp sai m\u1EADt kh\u1EA9u qu\xE1 ${LOGIN_FAILURE_LIMIT} l\u1EA7n. H\xE3y th\u1EED l\u1EA1i sau kho\u1EA3ng ${minutes} ph\xFAt ho\u1EB7c li\xEAn h\u1EC7 qu\u1EA3n tr\u1ECB vi\xEAn \u0111\u1EC3 \u0111\u1EB7t l\u1EA1i m\u1EADt kh\u1EA9u.`
  );
}
async function recordLoginFailure(usernameKey, nowMs) {
  if (postgresAuthSecurityState) {
    return postgresAuthSecurityState.recordLoginFailure(
      usernameKey,
      nowMs,
      LOGIN_FAILURE_LIMIT,
      LOGIN_FAILURE_WINDOW_MS,
      LOGIN_LOCKOUT_MS
    );
  }
  const now = new Date(nowMs).toISOString();
  let record = appState.loginAttempts.find((item) => item.key === usernameKey);
  if (!record || nowMs - Date.parse(record.firstFailedAt) > LOGIN_FAILURE_WINDOW_MS) {
    record = { key: usernameKey, failedCount: 0, firstFailedAt: now, lastFailedAt: now };
    appState.loginAttempts = [...appState.loginAttempts.filter((item) => item.key !== usernameKey), record];
  }
  record.failedCount += 1;
  record.lastFailedAt = now;
  if (record.failedCount >= LOGIN_FAILURE_LIMIT) {
    record.lockedUntil = new Date(nowMs + LOGIN_LOCKOUT_MS).toISOString();
  }
  return { locked: Boolean(record.lockedUntil) };
}
async function clearLoginFailures(usernameKey) {
  if (postgresAuthSecurityState) {
    await postgresAuthSecurityState.clearLoginFailures(usernameKey);
    return true;
  }
  const before = appState.loginAttempts.length;
  appState.loginAttempts = appState.loginAttempts.filter((item) => item.key !== usernameKey);
  return appState.loginAttempts.length !== before;
}
async function assertAttemptsAllowed(req, key, subject, detail) {
  try {
    await assertLoginNotLocked(key, Date.now());
  } catch (error) {
    recordSecurityEvent({ type: "AUTH_LOGIN_THROTTLED", outcome: "FAILURE", subject, detail, ipAddress: req.ip });
    await persistLocalState();
    throw error;
  }
}
async function recordAttemptFailure(req, key, subject, type, detail) {
  const { locked } = await recordLoginFailure(key, Date.now());
  recordSecurityEvent({ type, outcome: "FAILURE", subject, detail: locked ? `${detail} \u0110\xE3 kh\xF3a t\u1EA1m th\u1EDDi.` : detail, ipAddress: req.ip });
  await persistLocalState();
}
async function consumeTotpCode(userId, secret, submittedCode, nowMs) {
  const counter = matchingTotpCounter(secret, submittedCode, nowMs);
  if (counter === void 0) return false;
  if (postgresAuthSecurityState) {
    return postgresAuthSecurityState.consumeTotpCounter(userId, counter, nowMs, TOTP_REPLAY_RETENTION_STEPS);
  }
  const oldestCounter = Math.floor(nowMs / 3e4) - TOTP_REPLAY_RETENTION_STEPS;
  appState.usedTotpCounters = appState.usedTotpCounters.filter((record) => record.counter >= oldestCounter);
  if (appState.usedTotpCounters.some((record) => record.userId === userId && record.counter === counter)) return false;
  appState.usedTotpCounters.push({ userId, counter, usedAt: new Date(nowMs).toISOString() });
  return true;
}
async function consumeRecoveryCode(userId, submittedCode) {
  const set = appState.recoveryCodeSets.find((item) => item.userId === userId);
  if (!set) return false;
  const normalized = normalizeRecoveryCode(submittedCode);
  for (const hash of set.codeHashes) {
    if (!await verifyPassword(normalized, hash)) continue;
    set.codeHashes = set.codeHashes.filter((item) => item !== hash);
    if (set.codeHashes.length === 0) appState.recoveryCodeSets = appState.recoveryCodeSets.filter((item) => item !== set);
    return true;
  }
  return false;
}
async function consumeMfaCode(userId, secret, submittedCode, nowMs) {
  return /^\d{6}$/.test(submittedCode) ? await consumeTotpCode(userId, secret, submittedCode, nowMs) : consumeRecoveryCode(userId, submittedCode);
}
var TOTP_REPLAY_RETENTION_STEPS;
var init_login_security = __esm({
  async "server/src/runtime/login-security.ts"() {
    "use strict";
    init_problem();
    init_login_limits();
    init_state();
    init_totp();
    init_credentials();
    init_password();
    await init_ledgers();
    await init_persistence();
    TOTP_REPLAY_RETENTION_STEPS = 3;
  }
});

// server/src/runtime/user-accounts.ts
import crypto23 from "node:crypto";
async function createUserAccount(req, body) {
  if (appState.appUsers.some((user) => user.email.toLowerCase() === body.email.toLowerCase())) {
    throw new HttpProblem(409, "USER_EMAIL_EXISTS", "Email \u0111\xE3 \u0111\u01B0\u1EE3c s\u1EED d\u1EE5ng", "\u0110\xE3 t\u1ED3n t\u1EA1i t\xE0i kho\u1EA3n v\u1EDBi email n\xE0y.");
  }
  const assignment = resolveUserAssignment({ id: `new-${crypto23.randomUUID()}`, portal: body.portal, primaryRole: body.primaryRole }, body);
  const newUser = {
    id: `user-${crypto23.randomUUID()}`,
    username: body.username || body.email.split("@")[0],
    email: body.email,
    fullName: body.fullName,
    phone: body.phone,
    portal: body.portal,
    roles: body.roles,
    primaryRole: body.primaryRole,
    googleWorkspaceEmail: body.googleWorkspaceEmail?.trim().toLowerCase(),
    // Every account carries a CoPlus code so the UI can name its role the way the handbook does;
    // fall back to the closest match when the caller did not state one.
    coplusRole: body.coplusRole ?? inferCoPlusRole(body.roles),
    ...assignment,
    isActive: body.isActive
  };
  const normalizedUsername = newUser.username.toLocaleLowerCase("vi-VN");
  if (appState.credentialDirectory.some((item) => item.username === normalizedUsername)) {
    throw new HttpProblem(409, "USER_NAME_EXISTS", "T\xEAn \u0111\u0103ng nh\u1EADp \u0111\xE3 t\u1ED3n t\u1EA1i", "Ch\u1ECDn m\u1ED9t t\xEAn \u0111\u0103ng nh\u1EADp kh\xE1c.");
  }
  newUser.username = normalizedUsername;
  const temporaryPassword = body.password ? void 0 : generateTemporaryPassword();
  const initialPassword = body.password ?? temporaryPassword;
  if (process.env.AUTH_MODE === "supabase") {
    if (!supabaseAuthAdapter) throw new HttpProblem(503, "SUPABASE_AUTH_NOT_CONFIGURED", "Supabase Auth ch\u01B0a s\u1EB5n s\xE0ng", "Qu\u1EA3n tr\u1ECB vi\xEAn c\u1EA7n c\u1EA5u h\xECnh Supabase Auth tr\u01B0\u1EDBc khi c\u1EA5p t\xE0i kho\u1EA3n.");
    try {
      const authUser = await supabaseAuthAdapter.createUser({
        email: body.email.toLocaleLowerCase("en-US"),
        password: initialPassword,
        email_confirm: true,
        user_metadata: { full_name: body.fullName, username: normalizedUsername }
      });
      newUser.authUserId = authUser.id;
    } catch (error) {
      throw new HttpProblem(422, "SUPABASE_USER_CREATE_FAILED", "Kh\xF4ng th\u1EC3 t\u1EA1o t\xE0i kho\u1EA3n Supabase", error instanceof Error ? error.message : "Supabase Auth t\u1EEB ch\u1ED1i t\xE0i kho\u1EA3n.");
    }
  } else {
    appState.credentialDirectory.push({
      userId: newUser.id,
      username: normalizedUsername,
      passwordHash: await hashPassword(initialPassword)
    });
  }
  appState.appUsers.push(newUser);
  recordUserSecurityEvent(req, getCurrentUser(req), {
    type: "ADMIN_USER_CREATED",
    outcome: "SUCCESS",
    subject: newUser.username,
    detail: `C\u1EA5p t\xE0i kho\u1EA3n ${newUser.fullName} v\u1EDBi vai tr\xF2 ${newUser.roles.join(", ")} (${newUser.portal}).`
  });
  if (newUser.internalTeamId && newUser.teamRole === "LEAD") {
    const internalTeam = appState.orgUnits.find((unit) => unit.id === newUser.internalTeamId);
    if (internalTeam) {
      internalTeam.leaderUserId = newUser.id;
      internalTeam.leaderName = newUser.fullName;
      internalTeam.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
    }
  }
  return { user: newUser, temporaryPassword };
}
var init_user_accounts = __esm({
  async "server/src/runtime/user-accounts.ts"() {
    "use strict";
    init_contracts();
    init_state();
    init_problem();
    init_user_assignment();
    init_credentials();
    init_auth_session();
    init_password();
    await init_persistence();
    init_access();
  }
});

// server/src/routes/admin-users.ts
import crypto24 from "node:crypto";
function formatRecoveryCode() {
  return crypto24.randomBytes(6).toString("hex").toUpperCase().match(/.{1,4}/g).join("-");
}
function hasUserAssignmentUpdate(input) {
  return ["internalTeamId", "teamRole", "clusterId", "clusterName", "branchCode", "departmentId", "department"].some((key) => Object.prototype.hasOwnProperty.call(input, key));
}
function assertNoOpenApprovalItems(user, action) {
  const held = approvalStagesHeldBy(findingStore.scanAll(), user.id);
  if (!held.length) return;
  throw new HttpProblem(
    409,
    "USER_HAS_OPEN_ITEMS",
    "T\xE0i kho\u1EA3n c\xF2n h\u1ED3 s\u01A1 \u0111ang gi\u1EEF",
    `${user.fullName} c\xF2n ${held.length} h\u1ED3 s\u01A1 \u0111ang gi\u1EEF \u1EDF b\u01B0\u1EDBc duy\u1EC7t. H\xE3y b\xE0n giao h\u1ED3 s\u01A1 tr\u01B0\u1EDBc khi ${action}.`
  );
}
function openItemsOf(user, viewer, recipient) {
  const held = approvalStagesHeldBy(findingStore.scanAll(), user.id);
  const visible = held.filter((entry) => hasFindingAccess(viewer, entry.finding));
  const eligibleCounts = /* @__PURE__ */ new Map();
  const items = [];
  for (const { finding, stage, isCurrentStage } of visible) {
    const eligible = eligibleRecipientsForStage(finding, stage, user.id, finding.approvalRoute, appState.appUsers);
    for (const candidate of eligible) eligibleCounts.set(candidate.id, (eligibleCounts.get(candidate.id) ?? 0) + 1);
    const transferable = recipient ? eligible.some((candidate) => candidate.id === recipient.id) : void 0;
    items.push({
      findingId: finding.id,
      cif: finding.cif,
      customerName: finding.customerName,
      errorCode: finding.errorCode,
      branchCode: finding.branchCode,
      branchName: finding.branchName,
      workflowStatus: finding.workflowStatus,
      deadlineDate: finding.deadlineDate,
      version: finding.version,
      stage,
      isCurrentStage,
      ...recipient ? { transferable, blockedReason: transferable ? void 0 : HANDOVER_INELIGIBLE_MESSAGE } : {}
    });
  }
  items.sort((left, right) => left.deadlineDate.localeCompare(right.deadlineDate) || left.cif.localeCompare(right.cif));
  const recipientOptions = appState.appUsers.filter((candidate) => eligibleCounts.has(candidate.id)).map((candidate) => ({
    id: candidate.id,
    fullName: candidate.fullName,
    department: candidate.department,
    eligibleCount: eligibleCounts.get(candidate.id)
  })).sort((left, right) => right.eligibleCount - left.eligibleCount || left.fullName.localeCompare(right.fullName, "vi"));
  return {
    userId: user.id,
    fullName: user.fullName,
    items: items.slice(0, HANDOVER_MAX_ITEMS),
    total: held.length,
    hiddenOutOfScope: held.length - visible.length,
    recipientOptions,
    acceptedTargets: appState.workspaceAccepted.filter((target) => target.userId === user.id).length,
    watchTargets: appState.workspaceWatchTargets.filter((target) => target.userId === user.id).length
  };
}
function registerAdminUserRoutes(app2) {
  app2.get("/api/v1/admin/users", async (req) => {
    requireCatalogManager(getCurrentUser(req));
    return adminUsersResponse();
  });
  app2.post("/api/v1/admin/users", async (req) => {
    requireAdmin(getCurrentUser(req));
    await requireRecentStepUp(req);
    const response = await createUserAccount(req, CreateUserSchema.parse(req.body));
    await persistLocalState();
    return response;
  });
  app2.post("/api/v1/admin/users/imports/commit", async (req, reply) => {
    const actor = getCurrentUser(req);
    requireAdmin(actor);
    await requireRecentStepUp(req);
    const body = BulkUserImportSchema.parse(req.body);
    const idempotency = await idempotencyContext(req, actor, body);
    if (idempotency.replay) return reply.code(201).send(idempotency.replay);
    const batchId = `user-import-${crypto24.randomUUID()}`;
    const result = { batchId, created: [], failed: [] };
    for (const row of body.rows) {
      try {
        const created = await createUserAccount(req, row.user);
        result.created.push({ rowNumber: row.rowNumber, ...created });
      } catch (error) {
        const problem = normalizeProblem(error);
        if (problem.status >= 500) throw error;
        result.failed.push({ rowNumber: row.rowNumber, code: problem.code, message: problem.message });
      }
    }
    recordUserSecurityEvent(req, actor, {
      type: "ADMIN_USER_IMPORT_COMMITTED",
      outcome: "SUCCESS",
      subject: batchId,
      detail: `Nh\u1EADp theo l\xF4: t\u1EA1o ${result.created.length} t\xE0i kho\u1EA3n, ${result.failed.length} d\xF2ng kh\xF4ng t\u1EA1o.`
    });
    await persistLocalState({
      completeIdempotency: { context: idempotency, response: result, status: 201 }
    });
    return reply.code(201).send(result);
  });
  app2.patch("/api/v1/admin/users/:id", async (req) => {
    const actor = getCurrentUser(req);
    requireAdmin(actor);
    await requireRecentStepUp(req);
    const body = UpdateUserSchema.parse(req.body);
    const user = appState.appUsers.find((item) => item.id === req.params.id);
    if (!user) throw new HttpProblem(404, "USER_NOT_FOUND", "Kh\xF4ng t\xECm th\u1EA5y t\xE0i kho\u1EA3n", "T\xE0i kho\u1EA3n kh\xF4ng t\u1ED3n t\u1EA1i.");
    if (user.id === actor.id && body.isActive === false) throw new HttpProblem(409, "USER_SELF_LOCK", "Kh\xF4ng th\u1EC3 t\u1EF1 kh\xF3a t\xE0i kho\u1EA3n", "H\xE3y c\u1EA5p quy\u1EC1n cho m\u1ED9t qu\u1EA3n tr\u1ECB vi\xEAn kh\xE1c tr\u01B0\u1EDBc.");
    const changesBranch = body.branchCode !== void 0 && (body.branchCode ?? void 0) !== user.branchCode;
    if (body.isActive === false && user.isActive) assertNoOpenApprovalItems(user, "kh\xF3a t\xE0i kho\u1EA3n");
    else if (changesBranch) assertNoOpenApprovalItems(user, "chuy\u1EC3n sang chi nh\xE1nh kh\xE1c");
    if (body.email && appState.appUsers.some((item) => item.id !== user.id && item.email.toLocaleLowerCase("en-US") === body.email.toLocaleLowerCase("en-US"))) {
      throw new HttpProblem(409, "USER_EMAIL_EXISTS", "Email \u0111\xE3 \u0111\u01B0\u1EE3c s\u1EED d\u1EE5ng", "\u0110\xE3 t\u1ED3n t\u1EA1i t\xE0i kho\u1EA3n v\u1EDBi email n\xE0y.");
    }
    if (body.username && appState.appUsers.some((item) => item.id !== user.id && item.username.toLocaleLowerCase("vi-VN") === body.username.toLocaleLowerCase("vi-VN"))) {
      throw new HttpProblem(409, "USER_NAME_EXISTS", "T\xEAn \u0111\u0103ng nh\u1EADp \u0111\xE3 t\u1ED3n t\u1EA1i", "Ch\u1ECDn m\u1ED9t t\xEAn \u0111\u0103ng nh\u1EADp kh\xE1c.");
    }
    const previousTeamId = user.internalTeamId;
    const assignmentInput = hasUserAssignmentUpdate(body) ? body : {
      internalTeamId: user.internalTeamId,
      teamRole: user.teamRole,
      clusterId: user.branchCode ? appState.orgUnits.find((unit) => unit.type === "BRANCH" && unit.code === user.branchCode)?.parentId : void 0,
      clusterName: user.branchCode ? void 0 : user.clusterName,
      branchCode: user.branchCode,
      department: user.department
    };
    const assignment = resolveUserAssignment(user, assignmentInput);
    if (process.env.AUTH_MODE === "supabase" && supabaseAuthAdapter && user.authUserId) {
      await supabaseAuthAdapter.updateUser(user.authUserId, {
        ...body.email ? { email: body.email.toLocaleLowerCase("en-US"), email_confirm: true } : {},
        ...body.fullName !== void 0 ? { user_metadata: { full_name: body.fullName } } : {},
        ...body.isActive !== void 0 ? { ban_duration: body.isActive ? "none" : "876000h" } : {}
      });
    }
    if (body.email) user.email = body.email.toLocaleLowerCase("en-US");
    if (body.username) user.username = body.username.toLocaleLowerCase("vi-VN");
    if (body.fullName !== void 0) user.fullName = body.fullName;
    if (body.phone !== void 0) user.phone = body.phone;
    if (body.googleWorkspaceEmail !== void 0) {
      user.googleWorkspaceEmail = body.googleWorkspaceEmail ? body.googleWorkspaceEmail.toLocaleLowerCase("en-US") : void 0;
    }
    Object.assign(user, assignment);
    if (body.isActive !== void 0) user.isActive = body.isActive;
    if (previousTeamId && (previousTeamId !== user.internalTeamId || user.teamRole !== "LEAD")) {
      const previousTeam = appState.orgUnits.find((unit) => unit.id === previousTeamId);
      if (previousTeam?.leaderUserId === user.id) {
        previousTeam.leaderUserId = void 0;
        previousTeam.leaderName = void 0;
        previousTeam.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
      }
    }
    if (user.internalTeamId && user.teamRole === "LEAD") {
      const nextTeam = appState.orgUnits.find((unit) => unit.id === user.internalTeamId);
      if (nextTeam) {
        nextTeam.leaderUserId = user.id;
        nextTeam.leaderName = user.fullName;
        nextTeam.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
      }
    }
    if (body.isActive === false) {
      const revokedSessions = await appState.sessionBackend.revokeAllForUser(user.id);
      recordUserSecurityEvent(req, actor, { type: "ADMIN_USER_DISABLED", outcome: "SUCCESS", subject: user.username, detail: `Kh\xF3a t\xE0i kho\u1EA3n ${user.fullName}; thu h\u1ED3i ${revokedSessions} phi\xEAn.` });
    } else {
      recordUserSecurityEvent(req, actor, { type: "ADMIN_USER_UPDATED", outcome: "SUCCESS", subject: user.username, detail: `C\u1EADp nh\u1EADt h\u1ED3 s\u01A1 t\xE0i kho\u1EA3n ${user.fullName}.` });
    }
    await persistLocalState();
    return { user };
  });
  app2.delete("/api/v1/admin/users/:id", async (req, reply) => {
    const actor = getCurrentUser(req);
    requireAdmin(actor);
    await requireRecentStepUp(req);
    const index = appState.appUsers.findIndex((item) => item.id === req.params.id);
    if (index < 0) throw new HttpProblem(404, "USER_NOT_FOUND", "Kh\xF4ng t\xECm th\u1EA5y t\xE0i kho\u1EA3n", "T\xE0i kho\u1EA3n kh\xF4ng t\u1ED3n t\u1EA1i.");
    const user = appState.appUsers[index];
    if (user.id === actor.id) throw new HttpProblem(409, "USER_SELF_DELETE", "Kh\xF4ng th\u1EC3 t\u1EF1 x\xF3a t\xE0i kho\u1EA3n", "H\xE3y c\u1EA5p quy\u1EC1n cho m\u1ED9t qu\u1EA3n tr\u1ECB vi\xEAn kh\xE1c tr\u01B0\u1EDBc.");
    assertNoOpenApprovalItems(user, "x\xF3a t\xE0i kho\u1EA3n");
    if (process.env.AUTH_MODE === "supabase" && supabaseAuthAdapter && user.authUserId) await supabaseAuthAdapter.deleteUser(user.authUserId, { shouldSoftDelete: true });
    appState.appUsers.splice(index, 1);
    appState.credentialDirectory = appState.credentialDirectory.filter((entry) => entry.userId !== user.id);
    appState.authenticatorCredentials = appState.authenticatorCredentials.filter((entry) => entry.userId !== user.id);
    await appState.sessionBackend.revokeAllForUser(user.id);
    recordUserSecurityEvent(req, actor, { type: "ADMIN_USER_DELETED", outcome: "SUCCESS", subject: user.username, detail: `X\xF3a t\xE0i kho\u1EA3n ${user.fullName}.` });
    await persistLocalState();
    return reply.code(204).send();
  });
  app2.get("/api/v1/admin/users/:id/open-items", async (req) => {
    const actor = getCurrentUser(req);
    requireAdmin(actor);
    const user = requireHandoverUser(req.params.id, "T\xE0i kho\u1EA3n");
    const toUserId = typeof req.query?.toUserId === "string" && req.query.toUserId ? req.query.toUserId : void 0;
    return openItemsOf(user, actor, toUserId ? requireHandoverUser(toUserId, "Ng\u01B0\u1EDDi nh\u1EADn") : void 0);
  });
  app2.put("/api/v1/admin/users/:id/authenticator", async (req) => {
    const actor = getCurrentUser(req);
    requireAdmin(actor);
    await requireRecentStepUp(req);
    const body = UpdateAuthenticatorSchema.parse(req.body);
    const user = appState.appUsers.find((item) => item.id === req.params.id);
    if (!user) throw new HttpProblem(404, "USER_NOT_FOUND", "Kh\xF4ng t\xECm th\u1EA5y t\xE0i kho\u1EA3n", "T\xE0i kho\u1EA3n kh\xF4ng t\u1ED3n t\u1EA1i.");
    if (!body.enabled && mfaPolicyCovers(appState.securitySettings.mfaPolicy, user.portal)) {
      throw new HttpProblem(409, "MFA_REQUIRED_BY_POLICY", "Ch\xEDnh s\xE1ch \u0111ang b\u1EAFt bu\u1ED9c Authenticator", `Kh\xF4ng th\u1EC3 thu h\u1ED3i m\xE3 c\u1EE7a ${user.fullName} khi ch\xEDnh s\xE1ch h\u1EC7 th\u1ED1ng l\xE0 "${mfaPolicyLabels[appState.securitySettings.mfaPolicy]}". H\xE3y \u0111\u1ED5i ch\xEDnh s\xE1ch tr\u01B0\u1EDBc.`);
    }
    let setup;
    const existing = appState.authenticatorCredentials.find((item) => item.userId === user.id);
    if (body.enabled) {
      if (!existing) {
        const secret = generateTotpSecret();
        appState.authenticatorCredentials.push({
          userId: user.id,
          encryptedSecret: encryptTotpSecret(secret, authenticatorEncryptionKey()),
          issuedAt: (/* @__PURE__ */ new Date()).toISOString()
        });
        appState.usedTotpCounters = appState.usedTotpCounters.filter((record) => record.userId !== user.id);
        setup = { secret, otpauthUri: buildOtpAuthUri(secret, user.email) };
      }
    } else {
      appState.authenticatorCredentials = appState.authenticatorCredentials.filter((item) => item.userId !== user.id);
      appState.usedTotpCounters = appState.usedTotpCounters.filter((record) => record.userId !== user.id);
      appState.recoveryCodeSets = appState.recoveryCodeSets.filter((record) => record.userId !== user.id);
      user.authenticatorConfigured = false;
      const revokedSessions = await appState.sessionBackend.revokeAllForUser(user.id);
      recordUserSecurityEvent(req, actor, {
        type: "ADMIN_AUTHENTICATOR_TOGGLED",
        outcome: "SUCCESS",
        subject: user.username,
        detail: `Thu h\u1ED3i m\xE3 Google Authenticator c\u1EE7a ${user.fullName}; thu h\u1ED3i ${revokedSessions} phi\xEAn.`
      });
      await persistLocalState();
      return { user };
    }
    recordUserSecurityEvent(req, actor, {
      type: "ADMIN_AUTHENTICATOR_TOGGLED",
      outcome: "SUCCESS",
      subject: user.username,
      detail: setup ? `C\u1EA5p m\xE3 thi\u1EBFt l\u1EADp Google Authenticator cho ${user.fullName}; \u0111ang ch\u1EDD x\xE1c nh\u1EADn m\xE3 TOTP.` : `Gi\u1EEF nguy\xEAn c\u1EA5u h\xECnh Google Authenticator hi\u1EC7n c\xF3 c\u1EE7a ${user.fullName}.`
    });
    applyAuthenticatorProjection();
    await persistLocalState();
    return { user, ...setup ? { setup } : {} };
  });
  app2.post("/api/v1/admin/users/:id/authenticator/confirm", async (req) => {
    const actor = getCurrentUser(req);
    requireAdmin(actor);
    await requireRecentStepUp(req);
    const body = ConfirmAuthenticatorEnrollmentSchema.parse(req.body);
    const user = appState.appUsers.find((item) => item.id === req.params.id);
    if (!user) throw new HttpProblem(404, "USER_NOT_FOUND", "Kh\xF4ng t\xECm th\u1EA5y t\xE0i kho\u1EA3n", "T\xE0i kho\u1EA3n kh\xF4ng t\u1ED3n t\u1EA1i.");
    const credential = appState.authenticatorCredentials.find((item) => item.userId === user.id);
    if (!credential) throw new HttpProblem(409, "MFA_ENROLMENT_NOT_STARTED", "Ch\u01B0a c\u1EA5p m\xE3 Authenticator", "H\xE3y c\u1EA5p m\xE3 Google Authenticator tr\u01B0\u1EDBc khi x\xE1c nh\u1EADn.");
    if (isAuthenticatorConfirmed(credential)) throw new HttpProblem(409, "MFA_ALREADY_CONFIGURED", "Authenticator \u0111\xE3 \u0111\u01B0\u1EE3c x\xE1c nh\u1EADn", "T\xE0i kho\u1EA3n n\xE0y \u0111\xE3 ho\xE0n t\u1EA5t ghi danh Google Authenticator.");
    let valid = false;
    try {
      valid = verifyTotpCode(decryptTotpSecret(credential.encryptedSecret, authenticatorEncryptionKey()), body.code, Date.now());
    } catch {
      throw new HttpProblem(503, "MFA_CREDENTIAL_INVALID", "Authenticator ch\u01B0a s\u1EB5n s\xE0ng", "Kh\xF4ng th\u1EC3 \u0111\u1ECDc c\u1EA5u h\xECnh Google Authenticator c\u1EE7a t\xE0i kho\u1EA3n.");
    }
    if (!valid) throw new HttpProblem(401, "MFA_INVALID_CODE", "M\xE3 Authenticator kh\xF4ng h\u1EE3p l\u1EC7", "Nh\u1EADp l\u1EA1i m\xE3 6 ch\u1EEF s\u1ED1 \u0111ang hi\u1EC3n th\u1ECB trong Google Authenticator.");
    credential.confirmedAt = (/* @__PURE__ */ new Date()).toISOString();
    applyAuthenticatorProjection();
    const confirmedUser = appState.appUsers.find((item) => item.id === user.id);
    recordUserSecurityEvent(req, actor, {
      type: "ADMIN_AUTHENTICATOR_ENROLLED",
      outcome: "SUCCESS",
      subject: user.username,
      detail: `X\xE1c nh\u1EADn thi\u1EBFt b\u1ECB Google Authenticator cho ${user.fullName}.`
    });
    await persistLocalState();
    return { user: confirmedUser };
  });
  app2.post("/api/v1/admin/users/:id/authenticator/recovery-codes", async (req) => {
    const actor = getCurrentUser(req);
    requireAdmin(actor);
    await requireRecentStepUp(req);
    const user = appState.appUsers.find((item) => item.id === req.params.id);
    if (!user) throw new HttpProblem(404, "USER_NOT_FOUND", "Kh\xF4ng t\xECm th\u1EA5y t\xE0i kho\u1EA3n", "T\xE0i kho\u1EA3n kh\xF4ng t\u1ED3n t\u1EA1i.");
    if (!appState.authenticatorCredentials.some((item) => item.userId === user.id && isAuthenticatorConfirmed(item))) {
      throw new HttpProblem(409, "MFA_ENROLMENT_INCOMPLETE", "Ch\u01B0a ho\xE0n t\u1EA5t Authenticator", "Ch\u1EC9 t\u1EA1o m\xE3 d\u1EF1 ph\xF2ng sau khi thi\u1EBFt b\u1ECB Google Authenticator \u0111\xE3 \u0111\u01B0\u1EE3c x\xE1c nh\u1EADn.");
    }
    const codes = Array.from({ length: 10 }, formatRecoveryCode);
    appState.recoveryCodeSets = [
      ...appState.recoveryCodeSets.filter((item) => item.userId !== user.id),
      { userId: user.id, codeHashes: await Promise.all(codes.map((code) => hashPassword(normalizeRecoveryCode(code)))), issuedAt: (/* @__PURE__ */ new Date()).toISOString() }
    ];
    recordUserSecurityEvent(req, actor, {
      type: "ADMIN_AUTHENTICATOR_RECOVERY_CODES_ISSUED",
      outcome: "SUCCESS",
      subject: user.username,
      detail: `C\u1EA5p l\u1EA1i 10 m\xE3 d\u1EF1 ph\xF2ng Google Authenticator cho ${user.fullName}.`
    });
    await persistLocalState();
    return { codes };
  });
  app2.post("/api/v1/admin/users/:id/password", async (req) => {
    requireAdmin(getCurrentUser(req));
    await requireRecentStepUp(req);
    const body = ResetUserPasswordSchema.parse(req.body ?? {});
    const user = appState.appUsers.find((item) => item.id === req.params.id);
    if (!user) {
      throw new HttpProblem(404, "USER_NOT_FOUND", "Kh\xF4ng t\xECm th\u1EA5y t\xE0i kho\u1EA3n", "T\xE0i kho\u1EA3n kh\xF4ng t\u1ED3n t\u1EA1i.");
    }
    const temporaryPassword = body.password ? void 0 : generateTemporaryPassword();
    const nextPassword = body.password ?? temporaryPassword;
    if (process.env.AUTH_MODE === "supabase") {
      if (!supabaseAuthAdapter || !user.authUserId) throw new HttpProblem(503, "SUPABASE_AUTH_NOT_LINKED", "T\xE0i kho\u1EA3n ch\u01B0a li\xEAn k\u1EBFt Supabase", "H\xE3y \u0111\u1ED3ng b\u1ED9 t\xE0i kho\u1EA3n Auth tr\u01B0\u1EDBc khi \u0111\u1EB7t l\u1EA1i m\u1EADt kh\u1EA9u.");
      await supabaseAuthAdapter.updateUser(user.authUserId, { password: nextPassword });
    } else {
      const passwordHash = await hashPassword(nextPassword);
      const existing = appState.credentialDirectory.find((item) => item.userId === user.id);
      if (existing) existing.passwordHash = passwordHash;
      else appState.credentialDirectory.push({ userId: user.id, username: user.username.toLocaleLowerCase("vi-VN"), passwordHash });
    }
    const revokedSessions = await appState.sessionBackend.revokeAllForUser(user.id);
    await clearLoginFailures(user.username.toLocaleLowerCase("vi-VN"));
    recordUserSecurityEvent(req, getCurrentUser(req), {
      type: "ADMIN_USER_PASSWORD_RESET",
      outcome: "SUCCESS",
      subject: user.username,
      detail: `\u0110\u1EB7t l\u1EA1i m\u1EADt kh\u1EA9u cho ${user.fullName}; thu h\u1ED3i ${revokedSessions} phi\xEAn \u0111ang m\u1EDF.`
    });
    await persistLocalState();
    return { user, temporaryPassword };
  });
  app2.post("/api/v1/admin/users/:id/password-reset-email", async (req, reply) => {
    const actor = getCurrentUser(req);
    requireAdmin(actor);
    await requireRecentStepUp(req);
    const user = appState.appUsers.find((item) => item.id === req.params.id);
    if (!user) throw new HttpProblem(404, "USER_NOT_FOUND", "Kh\xF4ng t\xECm th\u1EA5y t\xE0i kho\u1EA3n", "T\xE0i kho\u1EA3n kh\xF4ng t\u1ED3n t\u1EA1i.");
    if (process.env.AUTH_MODE !== "supabase" || !supabaseAuthAdapter) {
      throw new HttpProblem(503, "SUPABASE_AUTH_NOT_CONFIGURED", "Supabase Auth ch\u01B0a s\u1EB5n s\xE0ng", "Ch\u1EC9 c\xF3 th\u1EC3 g\u1EEDi email reset khi Supabase Auth \u0111\xE3 \u0111\u01B0\u1EE3c c\u1EA5u h\xECnh.");
    }
    const baseUrl = process.env.APP_BASE_URL?.trim() || `${req.protocol}://${req.headers.host ?? "localhost"}`;
    await supabaseAuthAdapter.sendPasswordReset(user.email.toLocaleLowerCase("en-US"), `${baseUrl}/reset-password`);
    recordUserSecurityEvent(req, actor, {
      type: "ADMIN_USER_PASSWORD_RESET_EMAIL_SENT",
      outcome: "SUCCESS",
      subject: user.username,
      detail: `G\u1EEDi email \u0111\u1EB7t l\u1EA1i m\u1EADt kh\u1EA9u t\u1EDBi ${user.email}.`
    });
    return reply.code(204).send();
  });
}
var init_admin_users = __esm({
  async "server/src/routes/admin-users.ts"() {
    "use strict";
    init_access();
    init_projections();
    init_access_control();
    init_contracts();
    init_problem();
    init_state();
    init_totp();
    init_password();
    init_approval_assignment();
    init_auth_session();
    init_user_assignment();
    init_handover2();
    init_credentials();
    await init_login_security();
    await init_idempotency();
    await init_persistence();
    await init_user_accounts();
    init_finding_store();
  }
});

// server/src/security/evidence-scan-policy.ts
function initialEvidenceScanDisposition(runtimeEnv = process.env.NODE_ENV, enforceQuarantine = process.env.EVIDENCE_SCAN_ENFORCE_QUARANTINE === "true") {
  if (runtimeEnv === "production" || enforceQuarantine) {
    return {
      status: "QUARANTINED",
      notes: "T\u1EC7p \u0111ang ch\u1EDD d\u1ECBch v\u1EE5 qu\xE9t minh ch\u1EE9ng x\xE1c nh\u1EADn tr\u01B0\u1EDBc khi \u0111\u01B0\u1EE3c d\xF9ng trong quy tr\xECnh."
    };
  }
  return { status: "AVAILABLE" };
}
var init_evidence_scan_policy = __esm({
  "server/src/security/evidence-scan-policy.ts"() {
    "use strict";
  }
});

// server/src/routes/findings.ts
import crypto25 from "node:crypto";
function requireAllSubItemsAccepted(finding) {
  const subItems = finding.subItems ?? [];
  if (subItems.some((item) => item.status !== "ACCEPTED")) {
    throw new HttpProblem(
      409,
      "SUB_ITEMS_NOT_ACCEPTED",
      "Ch\u01B0a ch\u1EA5p nh\u1EADn \u0111\u1EE7 c\xE1c \xFD sai s\xF3t",
      "M\u1ECDi \xFD sai s\xF3t ph\u1EA3i \u0111\u01B0\u1EE3c ng\u01B0\u1EDDi duy\u1EC7t ch\u1EA5p nh\u1EADn tr\u01B0\u1EDBc khi chuy\u1EC3n ti\u1EBFp ho\u1EB7c \u0111\xF3ng l\u1ED7i. H\xE3y \u0111\xE1nh gi\xE1 t\u1EEBng \xFD r\u1ED3i th\u1EED l\u1EA1i."
    );
  }
}
function requireAvailableEvidence(finding) {
  if (!reportPresentationForFinding(finding).evidenceRequired) return;
  if (availableEvidencesForFinding(finding.id).length === 0) {
    throw new HttpProblem(
      422,
      "EVIDENCE_REQUIRED_FOR_WORKFLOW",
      "Ch\u01B0a c\xF3 b\u1EB1ng ch\u1EE9ng kh\u1EA3 d\u1EE5ng",
      "Ph\u1EA3i t\u1EA3i l\xEAn \xEDt nh\u1EA5t m\u1ED9t b\u1EB1ng ch\u1EE9ng h\u1EE3p l\u1EC7 tr\u01B0\u1EDBc khi g\u1EEDi ho\u1EB7c ph\xEA duy\u1EC7t h\u1ED3 s\u01A1."
    );
  }
}
function configuredWorkflowTypeOf(finding) {
  const pinnedVersion = appState.reportChannelVersions.find((version) => version.id === finding.channelVersionId);
  return pinnedVersion?.snapshot.workflowConfig?.workflowType ?? appState.reportChannels.find((channel) => channel.id === finding.channelId)?.workflowConfig?.workflowType ?? "TWO_TIER";
}
function workflowTypeOf(finding) {
  const configured = configuredWorkflowTypeOf(finding);
  return finding.routeWorkflowType ? strictestWorkflowType(configured, finding.routeWorkflowType) : configured;
}
function requireEligibleRecipient(requestedUserId, eligible) {
  if (!requestedUserId) return void 0;
  if (!eligible.some((candidate) => candidate.id === requestedUserId)) {
    throw new HttpProblem(422, "APPROVAL_ASSIGNEE_INELIGIBLE", "Ng\u01B0\u1EDDi nh\u1EADn kh\xF4ng ph\xF9 h\u1EE3p", "Ng\u01B0\u1EDDi nh\u1EADn ph\u1EA3i \u0111ang ho\u1EA1t \u0111\u1ED9ng, \u0111\xFAng vai tr\xF2 v\xE0 \u0111\xFAng ph\u1EA1m vi c\u1EE7a b\u01B0\u1EDBc ph\xEA duy\u1EC7t, v\xE0 ch\u01B0a gi\u1EEF b\u01B0\u1EDBc n\xE0o kh\xE1c c\u1EE7a h\u1ED3 s\u01A1 n\xE0y.");
  }
  return requestedUserId;
}
function pinChosenRecipient(next, requestedUserId, actor) {
  const stage = approvalStageForStatus(next.workflowStatus);
  if (!stage) return;
  const eligible = eligibleRecipientsForStage(next, stage, actor.id, next.approvalRoute, appState.appUsers);
  const chosen = requireEligibleRecipient(requestedUserId, eligible);
  if (chosen) next.approvalRoute = pinStageApprover(next.approvalRoute, stage, chosen, (/* @__PURE__ */ new Date()).toISOString());
}
function recipientNote(next) {
  const stage = approvalStageForStatus(next.workflowStatus);
  const route = next.approvalRoute;
  const userId = stage === "BRANCH_CONTROLLER" ? route?.branchControllerUserId : stage === "BRANCH_LEADER" ? route?.branchLeaderUserId : stage === "INTERNAL_APPROVER" ? route?.internalApproverUserId : void 0;
  const name = appState.appUsers.find((candidate) => candidate.id === userId)?.fullName;
  return name ? ` Ng\u01B0\u1EDDi nh\u1EADn: ${name}.` : "";
}
function validateApproverSelections(finding, workflowType, actor, selections) {
  const stages = routeStagesFor(workflowType, Boolean(finding.isSpecialCase));
  let chosen;
  const assignedAt = (/* @__PURE__ */ new Date()).toISOString();
  for (const stage of stages) {
    const selected = selections[stage];
    if (!selected) continue;
    requireEligibleRecipient(selected, eligibleRecipientsForStage(finding, stage, actor.id, chosen, appState.appUsers));
    chosen = pinStageApprover(chosen, stage, selected, assignedAt);
  }
}
function buildFindingApprovalRoute(finding, history = appState.workflowEvents.filter((event) => event.findingId === finding.id)) {
  const pinnedVersion = appState.reportChannelVersions.find((version) => version.id === finding.channelVersionId);
  const configuredType = configuredWorkflowTypeOf(finding);
  const workflowType = workflowTypeOf(finding);
  const configured = workflowType === configuredType ? pinnedVersion?.snapshot.workflowConfig?.stages ?? appState.reportChannels.find((channel) => channel.id === finding.channelId)?.workflowConfig?.stages ?? defaultWorkflowConfig(finding.channelId, workflowType).stages : defaultWorkflowConfig(finding.channelId, workflowType).stages;
  const leaderApplies = workflowType === "THREE_TIER" || workflowType === "TWO_TIER" && Boolean(finding.approvalRoute?.requiresBranchLeaderApproval || finding.isSpecialCase);
  const leaderStage = configured.find((stage) => stage.statusCode === "SUBMITTED_BRANCH_LEADER") ?? defaultWorkflowConfig(finding.channelId, "THREE_TIER").stages.find((stage) => stage.statusCode === "SUBMITTED_BRANCH_LEADER");
  const ordered = configured.filter((stage) => stage.statusCode !== "SUBMITTED_BRANCH_LEADER");
  const stages = leaderApplies ? [
    ...ordered.slice(0, Math.max(1, ordered.findIndex((stage) => stage.statusCode === "SUBMITTED_INTERNAL"))),
    leaderStage,
    ...ordered.slice(Math.max(1, ordered.findIndex((stage) => stage.statusCode === "SUBMITTED_INTERNAL")))
  ] : ordered;
  const nameOf = (userId) => appState.appUsers.find((candidate) => candidate.id === userId)?.fullName;
  const assigneeFor = (statusCode) => {
    if (statusCode === "SUBMITTED_BRANCH") return nameOf(finding.approvalRoute?.branchControllerUserId);
    if (statusCode === "SUBMITTED_BRANCH_LEADER") return nameOf(finding.approvalRoute?.branchLeaderUserId);
    if (statusCode === "SUBMITTED_INTERNAL") return nameOf(finding.approvalRoute?.internalApproverUserId);
    return void 0;
  };
  const isClosed = finding.workflowStatus === "WAIVED_RESOLVED";
  const isReturned = finding.workflowStatus === "REJECTED";
  const activeStatus = isReturned ? stages[0].statusCode : finding.workflowStatus;
  const activeIndex = stages.findIndex((stage) => stage.statusCode === activeStatus);
  const steps = stages.map((stage, index) => {
    const completion = [...history].reverse().find((event) => event.fromStatus === stage.statusCode && event.toStatus !== "REJECTED");
    const state = isClosed || activeIndex >= 0 && index < activeIndex ? "DONE" : index === activeIndex ? "CURRENT" : "UPCOMING";
    return {
      stageId: stage.stageId,
      stageName: stage.stageName,
      statusCode: stage.statusCode,
      allowedRoles: stage.allowedRoles,
      assigneeName: assigneeFor(stage.statusCode),
      state,
      conditional: stage.statusCode === "SUBMITTED_BRANCH_LEADER" && workflowType !== "THREE_TIER",
      completedAt: state === "DONE" ? completion?.createdAt : void 0,
      completedByName: state === "DONE" ? completion?.actorName : void 0
    };
  });
  return {
    findingId: finding.id,
    workflowType,
    isSpecialCase: Boolean(finding.isSpecialCase),
    isClosed,
    returnedFromStageName: isReturned ? stages.find((stage) => stage.statusCode === history.filter((event) => event.toStatus === "REJECTED").at(-1)?.fromStatus)?.stageName : void 0,
    currentStepIndex: isClosed ? -1 : activeIndex,
    steps
  };
}
function evidenceFolderPath(finding) {
  const campaign = appState.auditCampaigns.find((item) => item.id === finding.campaignId);
  if (campaign?.driveProvisionStatus === "READY" && campaign.driveRootFolderId) {
    return googleDriveService.generateCampaignEvidenceFolderPath({
      cif: finding.cif,
      customerName: finding.customerName,
      errorCode: finding.errorCode
    });
  }
  return googleDriveService.generateFolderPath({
    campaignCode: campaign?.code,
    channelCode: finding.channelCode,
    year: Number((finding.auditDate || finding.createdAt).slice(0, 4)) || (/* @__PURE__ */ new Date()).getFullYear(),
    clusterName: finding.clusterName,
    branchCode: finding.branchCode,
    cif: finding.cif,
    customerName: finding.customerName,
    errorCode: finding.errorCode
  });
}
function requireProvisionedCampaignDriveRootFolderId(finding) {
  const campaign = appState.auditCampaigns.find((item) => item.id === finding.campaignId);
  if (!campaign || campaign.driveProvisionStatus !== "READY" || !campaign.driveRootFolderId) {
    throw new HttpProblem(409, "CAMPAIGN_DRIVE_NOT_READY", "Kho chuy\xEAn \u0111\u1EC1 ch\u01B0a s\u1EB5n s\xE0ng", "Qu\u1EA3n tr\u1ECB vi\xEAn ph\u1EA3i t\u1EA1o kho d\u1EEF li\u1EC7u Drive cho chuy\xEAn \u0111\u1EC1 tr\u01B0\u1EDBc khi t\u1EA3i minh ch\u1EE9ng.");
  }
  return campaign.driveRootFolderId;
}
function requireEvidenceUploadAccess(req, findingId) {
  const user = getCurrentUser(req);
  const finding = getScopedFindingOrThrow(findingId, user);
  requireRoles(user, ["BRANCH_INPUT"]);
  if (!canManageEvidenceAtBranch(finding.workflowStatus)) throw new HttpProblem(409, "EVIDENCE_LOCKED_AFTER_SUBMISSION", "T\xE0i li\u1EC7u \u0111\xE3 kh\xF3a", "Ch\u1EC9 \u0111\u01B0\u1EE3c thay \u0111\u1ED5i t\xE0i li\u1EC7u khi h\u1ED3 s\u01A1 \u0111ang \u1EDF b\u01B0\u1EDBc chi nh\xE1nh x\u1EED l\xFD.");
  return { user, finding };
}
function registerEvidence(finding, user, uploadResult, fileName) {
  const duplicate = appState.evidences.find((item) => item.findingId === finding.id && item.driveFileId === uploadResult.driveFileId && item.status !== "REVOKED");
  if (duplicate) return duplicate;
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const scan = initialEvidenceScanDisposition();
  const evidence = {
    id: `evi-${crypto25.randomUUID()}`,
    findingId: finding.id,
    fileName,
    fileSize: uploadResult.fileSize,
    mimeType: uploadResult.mimeType,
    driveFileId: uploadResult.driveFileId,
    driveUrl: uploadResult.driveUrl,
    sha256Checksum: uploadResult.sha256Checksum,
    status: scan.status,
    uploadedByUserId: user.id,
    uploadedByName: user.fullName,
    uploadedByRole: user.primaryRole,
    versionNumber: 1,
    createdAt: now,
    updatedAt: now,
    ...scan.notes ? { notes: scan.notes } : {}
  };
  appState.evidences.push(evidence);
  finding.evidenceCount = availableEvidencesForFinding(finding.id).length;
  return evidence;
}
function evidenceScanOutboxEvent(evidence) {
  if (evidence.status !== "QUARANTINED") return void 0;
  return {
    eventType: "EVIDENCE_SCAN_REQUEST",
    aggregateType: "EVIDENCE",
    aggregateId: evidence.id,
    payload: {
      evidenceId: evidence.id,
      driveFileId: evidence.driveFileId,
      sha256Checksum: evidence.sha256Checksum,
      fileName: evidence.fileName,
      mimeType: evidence.mimeType
    },
    dedupeKey: `evidence-scan:${evidence.id}:${evidence.sha256Checksum}`
  };
}
function evidenceOrphanRetentionMs() {
  const configuredHours = Number(process.env.EVIDENCE_ORPHAN_RETENTION_HOURS ?? "24");
  const hours = Number.isFinite(configuredHours) ? Math.min(168, Math.max(1, Math.floor(configuredHours))) : 24;
  return hours * 60 * 60 * 1e3;
}
function canAddSubItem(finding, user) {
  return SUB_ITEM_AUTHORS.some((role) => user.roles.includes(role)) && finding.workflowStatus !== "WAIVED_RESOLVED";
}
function canAddEvidence(finding, user) {
  return user.roles.includes("BRANCH_INPUT") && canManageEvidenceAtBranch(finding.workflowStatus);
}
function canToggleSpecialCase(finding, user) {
  return SPECIAL_CASE_ROLES.some((role) => user.roles.includes(role)) && findingStore.byCustomer(finding.branchCode, finding.cif).map((item) => item.id === finding.id ? finding : item).every((item) => item.workflowStatus === "PENDING" || item.workflowStatus === "REJECTED");
}
function subItemReviewDenial(finding, user) {
  const branchReview = user.roles.includes("BRANCH_CONTROLLER") && finding.workflowStatus === "SUBMITTED_BRANCH";
  const branchLeaderReview = user.roles.includes("BRANCH_LEADER") && finding.workflowStatus === "SUBMITTED_BRANCH_LEADER";
  const internalReview = user.roles.some((role) => ["SUPERVISOR", "INTERNAL_APPROVER"].includes(role)) && finding.workflowStatus === "SUBMITTED_INTERNAL";
  if (!branchReview && !branchLeaderReview && !internalReview) {
    return new HttpProblem(409, "SUB_ITEM_REVIEW_NOT_ALLOWED", "Ch\u01B0a \u0111\u1EBFn b\u01B0\u1EDBc \u0111\xE1nh gi\xE1 \xFD sai s\xF3t", "T\xE0i kho\u1EA3n ho\u1EB7c tr\u1EA1ng th\xE1i h\u1ED3 s\u01A1 kh\xF4ng ph\xF9 h\u1EE3p \u0111\u1EC3 \u0111\xE1nh gi\xE1 t\u1EEBng \xFD sai s\xF3t.");
  }
  const reviewStage = approvalStageForStatus(finding.workflowStatus);
  const assignedReviewer = reviewStage ? pinnedApproverForStage(finding.approvalRoute, reviewStage) : void 0;
  if (assignedReviewer && assignedReviewer !== user.id) {
    return new HttpProblem(403, "APPROVER_NOT_ASSIGNED", "H\u1ED3 s\u01A1 \u0111\xE3 giao cho ng\u01B0\u1EDDi kh\xE1c", "Ch\u1EC9 ng\u01B0\u1EDDi \u0111\u01B0\u1EE3c giao duy\u1EC7t b\u01B0\u1EDBc n\xE0y m\u1EDBi \u0111\xE1nh gi\xE1 \u0111\u01B0\u1EE3c c\xE1c \xFD sai s\xF3t.");
  }
  return null;
}
function submitRouteOptionsFor(finding, user) {
  if (!user.roles.includes("BRANCH_INPUT") || finding.workflowStatus !== "PENDING" && finding.workflowStatus !== "REJECTED") {
    return { steps: [], addableSteps: [], addedStages: [] };
  }
  const configuredType = configuredWorkflowTypeOf(finding);
  const isSpecialCase = Boolean(finding.isSpecialCase);
  const defaultNames = new Map(defaultWorkflowConfig(finding.channelId, "THREE_TIER").stages.flatMap((step) => {
    const stage = approvalStageForStatus(step.statusCode);
    return stage ? [[stage, step.stageName]] : [];
  }));
  const stageNames = new Map(buildFindingApprovalRoute(finding).steps.flatMap((step) => {
    const stage = approvalStageForStatus(step.statusCode);
    return stage ? [[stage, step.stageName]] : [];
  }));
  const previous = finding.approvalRoute;
  const suggestedSoFar = /* @__PURE__ */ new Set();
  const describeStage = (stage) => {
    const eligible = eligibleRecipientsForStage(finding, stage, user.id, void 0, appState.appUsers);
    const isHeadOffice = stage === "INTERNAL_APPROVER";
    const pinned = pinnedApproverForStage(previous, stage);
    const suggested = eligible.find((candidate) => candidate.id === pinned && !suggestedSoFar.has(candidate.id)) ?? (isHeadOffice ? void 0 : eligible.find((candidate) => !suggestedSoFar.has(candidate.id)));
    if (suggested) suggestedSoFar.add(suggested.id);
    return {
      stage,
      stageName: stageNames.get(stage) ?? defaultNames.get(stage) ?? handoverStageLabels[stage],
      options: eligible.map((candidate) => ({ id: candidate.id, fullName: candidate.fullName, department: candidate.department })),
      suggestedUserId: suggested?.id,
      allowSharedQueue: isHeadOffice
    };
  };
  const baseStages = routeStagesFor(configuredType, isSpecialCase);
  const steps = baseStages.map(describeStage);
  const addableSteps = addableStagesFor(configuredType, isSpecialCase).map(describeStage);
  const addedStages = routeStagesFor(workflowTypeOf(finding), isSpecialCase).filter((stage) => !baseStages.includes(stage));
  return { steps, addableSteps, addedStages };
}
function nextApproversFor(finding, user) {
  const forwardingRoles = {
    PENDING: "BRANCH_INPUT",
    REJECTED: "BRANCH_INPUT",
    SUBMITTED_BRANCH: "BRANCH_CONTROLLER",
    SUBMITTED_BRANCH_LEADER: "BRANCH_LEADER"
  };
  const forwardingRole = forwardingRoles[finding.workflowStatus];
  if (!forwardingRole || !user.roles.includes(forwardingRole)) return { options: [], allowSharedQueue: false };
  const nextStatus = workflowService.nextStatusAfterForward(finding, workflowTypeOf(finding));
  const stage = nextStatus && approvalStageForStatus(nextStatus);
  if (!stage) return { options: [], allowSharedQueue: false };
  const eligible = eligibleRecipientsForStage(finding, stage, user.id, finding.approvalRoute, appState.appUsers);
  const route = finding.approvalRoute;
  const pinnedUserId = stage === "BRANCH_CONTROLLER" ? route?.branchControllerUserId : stage === "BRANCH_LEADER" ? route?.branchLeaderUserId : route?.internalApproverUserId;
  const isHeadOffice = stage === "INTERNAL_APPROVER";
  const suggestedUserId = eligible.some((candidate) => candidate.id === pinnedUserId) ? pinnedUserId : isHeadOffice ? void 0 : eligible[0]?.id;
  return {
    stage,
    options: eligible.map((candidate) => ({ id: candidate.id, fullName: candidate.fullName, department: candidate.department })),
    suggestedUserId,
    allowSharedQueue: isHeadOffice
  };
}
function submittedFinding(finding, dto, user) {
  const configuredType = configuredWorkflowTypeOf(finding);
  const selections = dto.approverSelections ?? {};
  const workflowType = submitWorkflowType(configuredType, selections);
  let candidate = finding;
  if (workflowType !== "ONE_TIER") {
    const controllerUserId = selections.BRANCH_CONTROLLER ?? requireEligibleRecipient(
      dto.nextApproverUserId,
      eligibleRecipientsForStage(finding, "BRANCH_CONTROLLER", user.id, void 0, appState.appUsers)
    );
    const approvalRoute = resolveApprovalRoute(finding, workflowType, user, appState.appUsers, (/* @__PURE__ */ new Date()).toISOString(), {
      controllerUserId,
      leaderUserId: selections.BRANCH_LEADER,
      internalApproverUserId: selections.INTERNAL_APPROVER,
      previous: finding.approvalRoute
    });
    if (!approvalRoute) {
      throw new HttpProblem(409, "APPROVAL_ROUTE_UNRESOLVED", "Ch\u01B0a x\xE1c \u0111\u1ECBnh \u0111\u01B0\u1EE3c tuy\u1EBFn duy\u1EC7t", "Chi nh\xE1nh ch\u01B0a c\xF3 ng\u01B0\u1EDDi ki\u1EC3m so\xE1t ho\u1EB7c l\xE3nh \u0111\u1EA1o ph\xF9 h\u1EE3p \u0111\u1EC3 nh\u1EADn h\u1ED3 s\u01A1. H\xE3y b\u1ED5 sung ng\u01B0\u1EDDi ph\u1EE5 tr\xE1ch tr\u01B0\u1EDBc khi n\u1ED9p.");
    }
    candidate = { ...finding, approvalRoute };
  }
  const updated = workflowService.executeSubmitBranch(candidate, dto, user, workflowType);
  if (workflowType === "ONE_TIER") {
    const headOfficeUserId = selections.INTERNAL_APPROVER ?? requireEligibleRecipient(
      dto.nextApproverUserId,
      eligibleRecipientsForStage(finding, "INTERNAL_APPROVER", user.id, void 0, appState.appUsers)
    );
    if (headOfficeUserId) {
      updated.approvalRoute = {
        ...pinStageApprover(finding.approvalRoute, "INTERNAL_APPROVER", headOfficeUserId, (/* @__PURE__ */ new Date()).toISOString()),
        assignedByUserId: user.id
      };
    }
  }
  updated.routeWorkflowType = workflowType !== configuredType ? workflowType : void 0;
  return updated;
}
function writtenFinding(finding, history = appState.workflowEvents.filter((event) => event.findingId === finding.id)) {
  return {
    ...finding,
    evidenceCount: availableEvidencesForFinding(finding.id).length,
    evidences: visibleEvidencesForFinding(finding.id),
    history
  };
}
async function optionalIdempotency(request, user, body) {
  return request.headers["idempotency-key"] ? idempotencyContext(request, user, body) : void 0;
}
function registerFindingRoutes(app2) {
  app2.put("/api/v1/findings/:id/follow", async (req) => {
    const user = getCurrentUser(req);
    const finding = getScopedFindingOrThrow(req.params.id, user);
    if (!appState.findingFollows.some((item) => item.userId === user.id && item.findingId === finding.id)) {
      appState.findingFollows.push({ userId: user.id, findingId: finding.id, createdAt: (/* @__PURE__ */ new Date()).toISOString() });
      await persistLocalState();
    }
    return { findingId: finding.id, isFollowing: true };
  });
  app2.delete("/api/v1/findings/:id/follow", async (req) => {
    const user = getCurrentUser(req);
    const finding = getScopedFindingOrThrow(req.params.id, user);
    appState.findingFollows = appState.findingFollows.filter((item) => item.userId !== user.id || item.findingId !== finding.id);
    await persistLocalState();
    return { findingId: finding.id, isFollowing: false };
  });
  app2.get("/api/v1/findings", async (req) => {
    const user = getCurrentUser(req);
    const { page, limit, cursor: rawCursor } = PaginationQuerySchema.parse(req.query);
    const query = req.query ?? {};
    const offset = (page - 1) * limit;
    let cursor;
    if (rawCursor) {
      try {
        cursor = decodeFindingListCursor(rawCursor);
      } catch {
        throw new HttpProblem(400, "INVALID_FINDING_CURSOR", "Cursor kh\xF4ng h\u1EE3p l\u1EC7", "H\xE3y t\u1EA3i l\u1EA1i danh s\xE1ch r\u1ED3i th\u1EED l\u1EA1i.");
      }
    }
    if (findingsReadPath === "sql" && findingRecords) {
      const page1 = await findingRecords.list({ user, query, page, limit, cursor });
      return {
        items: page1.items.map((item) => withAllowedActions(withEvidenceProjection(item), user)),
        total: page1.total,
        page,
        limit,
        hasMore: page1.hasMore,
        ...page1.nextCursor ? { nextCursor: encodeFindingListCursor(page1.nextCursor) } : {}
      };
    }
    if (cursor) {
      throw new HttpProblem(409, "FINDING_CURSOR_REQUIRES_SQL_READ", "Cursor ch\u01B0a s\u1EB5n s\xE0ng", "Cursor ch\u1EC9 d\xF9ng khi \u0111\u01B0\u1EDDng \u0111\u1ECDc PostgreSQL \u0111\xE3 \u0111\u01B0\u1EE3c nghi\u1EC7m thu v\xE0 b\u1EADt FINDINGS_READ_PATH=sql.");
    }
    const result = applyFindingQueryFilters(findingStore.inScope(user), query);
    const total = result.length;
    const items = result.slice(offset, offset + limit).map((item) => withAllowedActions(withEvidenceProjection(item), user));
    return {
      items,
      total,
      page,
      limit,
      hasMore: offset + items.length < total
    };
  });
  app2.get("/api/v1/findings/:id", async (req, reply) => {
    const user = getCurrentUser(req);
    return findingDetailFor(getScopedFindingOrThrow(req.params.id, user), user);
  });
  app2.post("/api/v1/findings/:id/sub-items", async (req, reply) => {
    const user = getCurrentUser(req);
    requireRoles(user, SUB_ITEM_AUTHORS);
    const finding = getScopedFindingOrThrow(req.params.id, user);
    const dto = CreateFindingSubItemSchema.parse(req.body);
    const idempotency = await optionalIdempotency(req, user, dto);
    if (idempotency?.replay) return reply.code(201).send(idempotency.replay);
    if (finding.workflowStatus === "WAIVED_RESOLVED") {
      throw new HttpProblem(409, "FINDING_ALREADY_RESOLVED", "H\u1ED3 s\u01A1 \u0111\xE3 \u0111\xF3ng", "Kh\xF4ng th\u1EC3 b\u1ED5 sung \xFD sai s\xF3t v\xE0o h\u1ED3 s\u01A1 \u0111\xE3 \u0111\xF3ng.");
    }
    if (dto.expectedVersion !== finding.version) {
      throw new HttpProblem(409, "VERSION_CONFLICT", "Xung \u0111\u1ED9t phi\xEAn b\u1EA3n", `H\u1ED3 s\u01A1 \u0111\xE3 \u0111\u01B0\u1EE3c c\u1EADp nh\u1EADt (version hi\u1EC7n t\u1EA1i: ${finding.version}, expected: ${dto.expectedVersion}). H\xE3y t\u1EA3i l\u1EA1i r\u1ED3i th\xEAm \xFD sai s\xF3t.`);
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const subItems = finding.subItems ?? [];
    subItems.push({
      id: `sub-${crypto25.randomUUID()}`,
      findingId: finding.id,
      content: dto.content,
      order: subItems.length + 1,
      status: "OPEN",
      createdAt: now,
      updatedAt: now
    });
    finding.subItems = subItems;
    finding.quantity = subItems.length;
    finding.version += 1;
    finding.updatedAt = now;
    const response = writtenFinding(finding);
    await commitFindings(idempotency ? { completeIdempotency: { context: idempotency, response } } : {});
    return reply.code(201).send(response);
  });
  app2.post("/api/v1/findings/:id/sub-items/review", async (req) => {
    const user = getCurrentUser(req);
    const finding = getScopedFindingOrThrow(req.params.id, user);
    const dto = ReviewFindingSubItemsSchema.parse(req.body);
    const idempotency = await optionalIdempotency(req, user, dto);
    if (idempotency?.replay) return idempotency.replay;
    const denial = subItemReviewDenial(finding, user);
    if (denial) throw denial;
    const subItems = finding.subItems ?? [];
    const decisionIds = new Set(dto.decisions.map((item) => item.subItemId));
    if (decisionIds.size !== subItems.length || subItems.some((item) => !decisionIds.has(item.id))) {
      throw new HttpProblem(422, "SUB_ITEM_DECISIONS_INCOMPLETE", "Ch\u01B0a \u0111\xE1nh gi\xE1 \u0111\u1EE7 c\xE1c \xFD sai s\xF3t", "Ph\u1EA3i ch\u1ECDn ch\u1EA5p nh\u1EADn ho\u1EB7c chuy\u1EC3n tr\u1EA3 cho t\u1EEBng \xFD sai s\xF3t trong m\xE3 l\u1ED7i.");
    }
    if (dto.decisions.every((item) => item.decision === "ACCEPT")) requireAvailableEvidence(finding);
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const decisions = new Map(dto.decisions.map((item) => [item.subItemId, item.decision]));
    finding.subItems = subItems.map((item) => ({
      ...item,
      status: decisions.get(item.id) === "ACCEPT" ? "ACCEPTED" : "RETURNED",
      reviewerNote: dto.reviewNote,
      reviewedByUserId: user.id,
      reviewedByName: user.fullName,
      reviewedAt: now,
      updatedAt: now
    }));
    finding.version += 1;
    finding.updatedAt = now;
    const reviewEvent = {
      id: `evt-${crypto25.randomUUID()}`,
      findingId: finding.id,
      command: "REVIEW_SUB_ITEMS",
      fromStatus: finding.workflowStatus,
      toStatus: finding.workflowStatus,
      actorUserId: user.id,
      actorName: user.fullName,
      actorRole: user.primaryRole,
      notes: dto.reviewNote,
      createdAt: now
    };
    const response = writtenFinding(finding, [...appState.workflowEvents.filter((event) => event.findingId === finding.id), reviewEvent]);
    await commitFindings({ events: [reviewEvent], ...idempotency ? { completeIdempotency: { context: idempotency, response } } : {} });
    return response;
  });
  app2.post("/api/v1/findings", async (req) => {
    const user = getCurrentUser(req);
    requireAppCapability(user, "CREATE_FINDING");
    const b = WebFormFindingSchema.parse(req.body);
    const newFinding = createFindingFromDto(b, user, `find-${crypto25.randomUUID()}`);
    await ensureFindingDriveFolder(newFinding);
    findingStore.addNewest(newFinding);
    await commitFindings();
    return newFinding;
  });
  app2.get("/api/v1/findings/:id/submit-route-options", async (req) => {
    const user = getCurrentUser(req);
    return submitRouteOptionsFor(getScopedFindingOrThrow(req.params.id, user), user);
  });
  app2.get("/api/v1/findings/:id/next-approvers", async (req) => {
    const user = getCurrentUser(req);
    return nextApproversFor(getScopedFindingOrThrow(req.params.id, user), user);
  });
  app2.put("/api/v1/findings/:id/special-case", async (req) => {
    const user = getCurrentUser(req);
    const finding = getScopedFindingOrThrow(req.params.id, user);
    requireRoles(user, SPECIAL_CASE_ROLES);
    const dto = SetFindingSpecialCaseSchema.parse(req.body);
    const idempotency = await optionalIdempotency(req, user, dto);
    if (idempotency?.replay) return idempotency.replay;
    if (dto.expectedVersion !== finding.version) {
      throw new HttpProblem(409, "VERSION_CONFLICT", "Xung \u0111\u1ED9t phi\xEAn b\u1EA3n", `H\u1ED3 s\u01A1 \u0111\xE3 \u0111\u01B0\u1EE3c c\u1EADp nh\u1EADt (version hi\u1EC7n t\u1EA1i: ${finding.version}, expected: ${dto.expectedVersion}). H\xE3y t\u1EA3i l\u1EA1i r\u1ED3i \u0111\xE1nh d\u1EA5u.`);
    }
    const customerFindings = findingStore.byCustomer(finding.branchCode, finding.cif);
    if (customerFindings.some((item) => item.workflowStatus !== "PENDING" && item.workflowStatus !== "REJECTED")) {
      throw new HttpProblem(409, "SPECIAL_CASE_LOCKED_AFTER_SUBMISSION", "D\u1EA5u sao \u0111\xE3 kh\xF3a", "Ch\u1EC9 \u0111\xE1nh d\u1EA5u tr\u01B0\u1EDDng h\u1EE3p \u0111\u1EB7c bi\u1EC7t khi h\u1ED3 s\u01A1 \u0111ang ch\u1EDD kh\u1EAFc ph\u1EE5c ho\u1EB7c \u0111\xE3 b\u1ECB tr\u1EA3 v\u1EC1.");
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    for (const customerFinding of customerFindings) {
      customerFinding.isSpecialCase = dto.isSpecialCase;
      customerFinding.version += 1;
      customerFinding.updatedAt = now;
      recordWorkflowEvent({
        id: `evt-${crypto25.randomUUID()}`,
        findingId: customerFinding.id,
        command: "SET_SPECIAL_CASE",
        fromStatus: customerFinding.workflowStatus,
        toStatus: customerFinding.workflowStatus,
        actorUserId: user.id,
        actorName: user.fullName,
        actorRole: user.primaryRole,
        notes: dto.isSpecialCase ? "\u0110\xE1nh d\u1EA5u kh\xE1ch h\xE0ng l\xE0 tr\u01B0\u1EDDng h\u1EE3p \u0111\u1EB7c bi\u1EC7t: b\u1ED5 sung b\u01B0\u1EDBc L\xE3nh \u0111\u1EA1o chi nh\xE1nh ph\xEA duy\u1EC7t b\u1EAFt bu\u1ED9c tr\u01B0\u1EDBc khi l\xEAn H\u1ED9i s\u1EDF." : "B\u1ECF \u0111\xE1nh d\u1EA5u kh\xE1ch h\xE0ng l\xE0 tr\u01B0\u1EDDng h\u1EE3p \u0111\u1EB7c bi\u1EC7t: Ki\u1EC3m so\xE1t chi nh\xE1nh chuy\u1EC3n th\u1EB3ng l\xEAn H\u1ED9i s\u1EDF.",
        createdAt: now
      });
    }
    if (dto.isSpecialCase) {
      await addWorkspaceTarget(appState.workspaceWatchTargets, {
        targetType: "CUSTOMER",
        branchCode: finding.branchCode,
        cif: finding.cif
      }, user);
    }
    const response = writtenFinding(finding);
    await commitFindings(idempotency ? { completeIdempotency: { context: idempotency, response } } : {});
    return response;
  });
  app2.get("/api/v1/findings/:id/approval-route", async (req) => {
    const user = getCurrentUser(req);
    return buildFindingApprovalRoute(getScopedFindingOrThrow(req.params.id, user));
  });
  app2.post("/api/v1/findings/:id/approval-route/reassign", async (req) => {
    const actor = getCurrentUser(req);
    requireAdmin(actor);
    const dto = ReassignApprovalRouteSchema.parse(req.body);
    const finding = getScopedFindingOrThrow(req.params.id, actor);
    const route = finding.approvalRoute;
    if (!route) {
      throw new HttpProblem(409, "APPROVAL_ROUTE_NOT_ASSIGNED", "Ch\u01B0a c\xF3 tuy\u1EBFn duy\u1EC7t", "Ch\u1EC9 giao l\u1EA1i h\u1ED3 s\u01A1 \u0111\xE3 \u0111\u01B0\u1EE3c n\u1ED9p v\xE0 c\xF3 tuy\u1EBFn duy\u1EC7t c\u1ED1 \u0111\u1ECBnh.");
    }
    if (finding.workflowStatus === "WAIVED_RESOLVED") {
      throw new HttpProblem(409, "FINDING_IS_TERMINAL", "H\u1ED3 s\u01A1 \u0111\xE3 k\u1EBFt th\xFAc", "Kh\xF4ng th\u1EC3 giao l\u1EA1i tuy\u1EBFn duy\u1EC7t c\u1EE7a h\u1ED3 s\u01A1 \u0111\xE3 k\u1EBFt th\xFAc.");
    }
    if (finding.version !== dto.expectedVersion) {
      throw new HttpProblem(409, "VERSION_CONFLICT", "D\u1EEF li\u1EC7u \u0111\xE3 thay \u0111\u1ED5i", "H\u1ED3 s\u01A1 v\u1EEBa \u0111\u01B0\u1EE3c c\u1EADp nh\u1EADt. H\xE3y t\u1EA3i l\u1EA1i r\u1ED3i giao l\u1EA1i theo phi\xEAn b\u1EA3n m\u1EDBi.");
    }
    const activeStageByStatus = {
      SUBMITTED_BRANCH: "BRANCH_CONTROLLER",
      SUBMITTED_BRANCH_LEADER: "BRANCH_LEADER",
      SUBMITTED_INTERNAL: "INTERNAL_APPROVER"
    };
    const activeStage = activeStageByStatus[finding.workflowStatus];
    if (!activeStage || activeStage !== dto.stage) {
      throw new HttpProblem(409, "APPROVAL_REASSIGNMENT_STAGE_INVALID", "B\u01B0\u1EDBc giao l\u1EA1i kh\xF4ng h\u1EE3p l\u1EC7", "Ch\u1EC9 \u0111\u01B0\u1EE3c giao l\u1EA1i \u0111\xFAng b\u01B0\u1EDBc ph\xEA duy\u1EC7t \u0111ang ch\u1EDD x\u1EED l\xFD.");
    }
    if (dto.stage === "BRANCH_LEADER" && !route.requiresBranchLeaderApproval) {
      throw new HttpProblem(409, "APPROVAL_REASSIGNMENT_STAGE_INVALID", "B\u01B0\u1EDBc giao l\u1EA1i kh\xF4ng h\u1EE3p l\u1EC7", "H\u1ED3 s\u01A1 n\xE0y kh\xF4ng c\xF3 b\u01B0\u1EDBc L\xE3nh \u0111\u1EA1o chi nh\xE1nh.");
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    if (dto.validUntil && Date.parse(dto.validUntil) <= Date.parse(now)) {
      throw new HttpProblem(422, "APPROVAL_ASSIGNMENT_EXPIRY_INVALID", "Th\u1EDDi h\u1EA1n giao vi\u1EC7c kh\xF4ng h\u1EE3p l\u1EC7", "Th\u1EDDi h\u1EA1n giao vi\u1EC7c ph\u1EA3i n\u1EB1m sau th\u1EDDi \u0111i\u1EC3m giao l\u1EA1i tuy\u1EBFn duy\u1EC7t.");
    }
    const eligible = eligibleRecipientsForStage(finding, dto.stage, pinnedApproverForStage(route, dto.stage) ?? "", route, appState.appUsers);
    const assignee = eligible.find((candidate) => candidate.id === dto.assigneeUserId);
    if (!assignee) {
      throw new HttpProblem(422, "APPROVAL_ASSIGNEE_INELIGIBLE", "Ng\u01B0\u1EDDi nh\u1EADn kh\xF4ng ph\xF9 h\u1EE3p", "Ng\u01B0\u1EDDi nh\u1EADn ph\u1EA3i \u0111ang ho\u1EA1t \u0111\u1ED9ng, \u0111\xFAng vai tr\xF2 v\xE0 \u0111\xFAng ph\u1EA1m vi c\u1EE7a b\u01B0\u1EDBc ph\xEA duy\u1EC7t.");
    }
    if (assignee.id === route.assignedByUserId) {
      throw new HttpProblem(409, "APPROVAL_SELF_ASSIGNMENT_FORBIDDEN", "Kh\xF4ng th\u1EC3 t\u1EF1 duy\u1EC7t", "Kh\xF4ng th\u1EC3 giao b\u01B0\u1EDBc duy\u1EC7t cho ch\xEDnh ng\u01B0\u1EDDi \u0111\xE3 n\u1ED9p h\u1ED3 s\u01A1.");
    }
    finding.approvalRoute = reassignApprovalStage(route, dto.stage, assignee.id, {
      actorUserId: actor.id,
      reason: dto.reason,
      assignedAt: now,
      validUntil: dto.validUntil
    });
    finding.version += 1;
    finding.updatedAt = now;
    const assignmentEventId = `evt-${crypto25.randomUUID()}`;
    const assignment = finding.approvalRoute.assignmentHistory?.at(-1);
    if (!assignment) throw new Error("APPROVAL_ASSIGNMENT_HISTORY_MISSING");
    const assignmentEvent = {
      id: assignmentEventId,
      findingId: finding.id,
      command: "SET_APPROVAL_ROUTE",
      fromStatus: finding.workflowStatus,
      toStatus: finding.workflowStatus,
      actorUserId: actor.id,
      actorName: actor.fullName,
      actorRole: actor.primaryRole,
      notes: `Giao l\u1EA1i ${dto.stage} cho ${assignee.fullName}: ${dto.reason}`,
      createdAt: now
    };
    await commitFindings({
      events: [assignmentEvent],
      approvalAssignmentHistory: [{ eventId: assignmentEventId, findingId: finding.id, assignment }]
    });
    return finding;
  });
  app2.post("/api/v1/findings/:id/actions/submit-branch", async (req, reply) => {
    const user = getCurrentUser(req);
    const finding = getScopedFindingOrThrow(req.params.id, user);
    const dto = SubmitBranchCommandSchema.parse(req.body);
    const idempotency = await idempotencyContext(req, user, dto);
    if (idempotency.replay) return idempotency.replay;
    const fromStatus = finding.workflowStatus;
    try {
      if (dto.expectedVersion !== finding.version) {
        throw new HttpProblem(409, "VERSION_CONFLICT", "Xung \u0111\u1ED9t phi\xEAn b\u1EA3n", `H\u1ED3 s\u01A1 \u0111\xE3 \u0111\u01B0\u1EE3c c\u1EADp nh\u1EADt b\u1EDFi ng\u01B0\u1EDDi kh\xE1c (version hi\u1EC7n t\u1EA1i: ${finding.version}, expected: ${dto.expectedVersion}).`);
      }
      const configuredType = configuredWorkflowTypeOf(finding);
      const selections = dto.approverSelections ?? {};
      const workflowType = submitWorkflowType(configuredType, selections);
      requireAvailableEvidence(finding);
      validateApproverSelections(finding, workflowType, user, selections);
      const updated = submittedFinding(finding, dto, user);
      Object.assign(finding, updated);
      const workflowEvent = {
        id: `evt-${crypto25.randomUUID()}`,
        findingId: finding.id,
        command: "SUBMIT_BRANCH",
        fromStatus,
        toStatus: updated.workflowStatus,
        actorUserId: user.id,
        actorName: user.fullName,
        actorRole: user.primaryRole,
        notes: `${dto.resolutionNotes}${recipientNote(updated)}`,
        createdAt: (/* @__PURE__ */ new Date()).toISOString()
      };
      const response = withAllowedActions(finding, user);
      await commitFindings({ events: [workflowEvent], completeIdempotency: { context: idempotency, response } });
      return response;
    } catch (err) {
      throw workflowErrorToProblem(err);
    }
  });
  app2.post("/api/v1/findings/:id/actions/branch-control-approve", async (req, reply) => {
    const user = getCurrentUser(req);
    const finding = getScopedFindingOrThrow(req.params.id, user);
    const dto = BranchControlApproveCommandSchema.parse(req.body);
    const idempotency = await idempotencyContext(req, user, dto);
    if (idempotency.replay) return idempotency.replay;
    const fromStatus = finding.workflowStatus;
    try {
      const updated = workflowService.executeBranchControlApprove(finding, dto, user);
      requireAvailableEvidence(finding);
      requireAllSubItemsAccepted(finding);
      pinChosenRecipient(updated, dto.nextApproverUserId, user);
      Object.assign(finding, updated);
      const workflowEvent = {
        id: `evt-${crypto25.randomUUID()}`,
        findingId: finding.id,
        command: "BRANCH_CONTROL_APPROVE",
        fromStatus,
        toStatus: updated.workflowStatus,
        actorUserId: user.id,
        actorName: user.fullName,
        actorRole: user.primaryRole,
        notes: `${dto.notes || "Ki\u1EC3m so\xE1t chi nh\xE1nh \u0111\u1ED3ng \xFD h\u1ED3 s\u01A1 kh\u1EAFc ph\u1EE5c."}${recipientNote(updated)}`,
        createdAt: (/* @__PURE__ */ new Date()).toISOString()
      };
      const response = withAllowedActions(finding, user);
      await commitFindings({ events: [workflowEvent], completeIdempotency: { context: idempotency, response } });
      return response;
    } catch (err) {
      throw workflowErrorToProblem(err);
    }
  });
  app2.post("/api/v1/findings/:id/actions/branch-control-reject", async (req, reply) => {
    const user = getCurrentUser(req);
    const finding = getScopedFindingOrThrow(req.params.id, user);
    const dto = BranchControlRejectCommandSchema.parse(req.body);
    const idempotency = await idempotencyContext(req, user, dto);
    if (idempotency.replay) return idempotency.replay;
    const fromStatus = finding.workflowStatus;
    try {
      const updated = workflowService.executeBranchControlReject(finding, dto, user);
      Object.assign(finding, updated);
      const workflowEvent = {
        id: `evt-${crypto25.randomUUID()}`,
        findingId: finding.id,
        command: "BRANCH_CONTROL_REJECT",
        fromStatus,
        toStatus: "REJECTED",
        actorUserId: user.id,
        actorName: user.fullName,
        actorRole: user.primaryRole,
        rejectionReason: dto.reason,
        rejectedFromStage: "BRANCH_CONTROL_REVIEW",
        createdAt: (/* @__PURE__ */ new Date()).toISOString()
      };
      const response = withAllowedActions(finding, user);
      await commitFindings({ events: [workflowEvent], completeIdempotency: { context: idempotency, response } });
      return response;
    } catch (err) {
      throw workflowErrorToProblem(err);
    }
  });
  app2.post("/api/v1/findings/:id/actions/branch-leader-approve", async (req) => {
    const user = getCurrentUser(req);
    const finding = getScopedFindingOrThrow(req.params.id, user);
    const dto = BranchLeaderApproveCommandSchema.parse(req.body);
    const idempotency = await idempotencyContext(req, user, dto);
    if (idempotency.replay) return idempotency.replay;
    const fromStatus = finding.workflowStatus;
    try {
      const updated = workflowService.executeBranchLeaderApprove(finding, dto, user);
      requireAvailableEvidence(finding);
      requireAllSubItemsAccepted(finding);
      pinChosenRecipient(updated, dto.nextApproverUserId, user);
      Object.assign(finding, updated);
      const workflowEvent = {
        id: `evt-${crypto25.randomUUID()}`,
        findingId: finding.id,
        command: "BRANCH_LEADER_APPROVE",
        fromStatus,
        toStatus: updated.workflowStatus,
        actorUserId: user.id,
        actorName: user.fullName,
        actorRole: user.primaryRole,
        notes: `${dto.notes || "L\xE3nh \u0111\u1EA1o chi nh\xE1nh \u0111\u1ED3ng \xFD chuy\u1EC3n h\u1ED3 s\u01A1 l\xEAn Kh\u1ED1i N\u1ED9i B\u1ED9."}${recipientNote(updated)}`,
        createdAt: (/* @__PURE__ */ new Date()).toISOString()
      };
      const response = withAllowedActions(finding, user);
      await commitFindings({ events: [workflowEvent], completeIdempotency: { context: idempotency, response } });
      return response;
    } catch (err) {
      throw workflowErrorToProblem(err);
    }
  });
  app2.post("/api/v1/findings/:id/actions/branch-leader-reject", async (req) => {
    const user = getCurrentUser(req);
    const finding = getScopedFindingOrThrow(req.params.id, user);
    const dto = BranchLeaderRejectCommandSchema.parse(req.body);
    const idempotency = await idempotencyContext(req, user, dto);
    if (idempotency.replay) return idempotency.replay;
    const fromStatus = finding.workflowStatus;
    try {
      const updated = workflowService.executeBranchLeaderReject(finding, dto, user);
      Object.assign(finding, updated);
      const workflowEvent = {
        id: `evt-${crypto25.randomUUID()}`,
        findingId: finding.id,
        command: "BRANCH_LEADER_REJECT",
        fromStatus,
        toStatus: updated.workflowStatus,
        actorUserId: user.id,
        actorName: user.fullName,
        actorRole: user.primaryRole,
        rejectionReason: dto.reason,
        rejectedFromStage: "BRANCH_LEADER_REVIEW",
        createdAt: (/* @__PURE__ */ new Date()).toISOString()
      };
      const response = withAllowedActions(finding, user);
      await commitFindings({ events: [workflowEvent], completeIdempotency: { context: idempotency, response } });
      return response;
    } catch (err) {
      throw workflowErrorToProblem(err);
    }
  });
  app2.post("/api/v1/findings/:id/actions/internal-waive", async (req, reply) => {
    const user = getCurrentUser(req);
    const finding = getScopedFindingOrThrow(req.params.id, user);
    const dto = InternalWaiveCommandSchema.parse(req.body);
    const idempotency = await idempotencyContext(req, user, dto);
    if (idempotency.replay) return idempotency.replay;
    const fromStatus = finding.workflowStatus;
    try {
      const updated = workflowService.executeInternalWaive(finding, dto, user);
      requireAvailableEvidence(finding);
      requireAllSubItemsAccepted(finding);
      Object.assign(finding, updated);
      const workflowEvent = {
        id: `evt-${crypto25.randomUUID()}`,
        findingId: finding.id,
        command: "INTERNAL_WAIVE",
        fromStatus,
        toStatus: "WAIVED_RESOLVED",
        actorUserId: user.id,
        actorName: user.fullName,
        actorRole: user.primaryRole,
        notes: `S\u1ED1 c\xF4ng v\u0103n ch\u1EA5p thu\u1EADn b\u1ECF l\u1ED7i: ${dto.decisionNumber}. ${dto.notes || ""}`,
        createdAt: (/* @__PURE__ */ new Date()).toISOString()
      };
      const response = withAllowedActions(finding, user);
      await commitFindings({ events: [workflowEvent], completeIdempotency: { context: idempotency, response } });
      return response;
    } catch (err) {
      throw workflowErrorToProblem(err);
    }
  });
  app2.post("/api/v1/findings/:id/actions/internal-reject", async (req, reply) => {
    const user = getCurrentUser(req);
    const finding = getScopedFindingOrThrow(req.params.id, user);
    const dto = InternalRejectCommandSchema.parse(req.body);
    const idempotency = await idempotencyContext(req, user, dto);
    if (idempotency.replay) return idempotency.replay;
    const fromStatus = finding.workflowStatus;
    try {
      const updated = workflowService.executeInternalReject(finding, dto, user);
      Object.assign(finding, updated);
      const workflowEvent = {
        id: `evt-${crypto25.randomUUID()}`,
        findingId: finding.id,
        command: "INTERNAL_REJECT",
        fromStatus,
        toStatus: "REJECTED",
        actorUserId: user.id,
        actorName: user.fullName,
        actorRole: user.primaryRole,
        rejectionReason: dto.reason,
        rejectedFromStage: "INTERNAL_REVIEW",
        createdAt: (/* @__PURE__ */ new Date()).toISOString()
      };
      const response = withAllowedActions(finding, user);
      await commitFindings({ events: [workflowEvent], completeIdempotency: { context: idempotency, response } });
      return response;
    } catch (err) {
      throw workflowErrorToProblem(err);
    }
  });
  app2.post("/api/v1/findings/:id/evidence/upload-session", async (req) => {
    const { user, finding } = requireEvidenceUploadAccess(req, req.params.id);
    const dto = CreateEvidenceUploadSessionSchema.parse(req.body);
    const fileName = googleDriveService.validateUploadMetadata(dto.fileName, dto.mimeType, dto.fileSize);
    const storageStatus = await googleDriveService.getStorageStatus();
    if (storageStatus.mode !== "google-drive") return { uploadMode: "local" };
    const session = await googleDriveService.createResumableUploadSession({ ...dto, fileName, folderPath: evidenceFolderPath(finding), rootFolderId: requireProvisionedCampaignDriveRootFolderId(finding), findingId: finding.id });
    const createdAt = /* @__PURE__ */ new Date();
    const pendingUpload = {
      id: crypto25.randomUUID(),
      findingId: finding.id,
      driveFileId: session.driveFileId,
      fileName,
      mimeType: dto.mimeType,
      fileSize: dto.fileSize,
      sha256Checksum: dto.sha256Checksum,
      uploadedByUserId: user.id,
      createdAt: createdAt.toISOString(),
      expiresAt: new Date(createdAt.getTime() + evidenceOrphanRetentionMs()).toISOString()
    };
    appState.pendingEvidenceUploads.push(pendingUpload);
    try {
      await persistLocalState();
    } catch (error) {
      appState.pendingEvidenceUploads = appState.pendingEvidenceUploads.filter((upload) => upload.id !== pendingUpload.id);
      await googleDriveService.deleteEvidenceFile(session.driveFileId).catch(() => void 0);
      throw error;
    }
    return { ...session, expiresAt: pendingUpload.expiresAt };
  });
  app2.post("/api/v1/findings/:id/evidence/complete", async (req) => {
    const { user, finding } = requireEvidenceUploadAccess(req, req.params.id);
    const dto = CompleteEvidenceDirectUploadSchema.parse(req.body);
    const fileName = googleDriveService.validateUploadMetadata(dto.fileName, dto.mimeType, dto.fileSize);
    const pendingUpload = appState.pendingEvidenceUploads.find((upload) => upload.findingId === finding.id && upload.driveFileId === dto.driveFileId && upload.fileName === fileName && upload.mimeType === dto.mimeType && upload.fileSize === dto.fileSize && upload.sha256Checksum === dto.sha256Checksum && upload.uploadedByUserId === user.id);
    if (!pendingUpload) {
      throw new HttpProblem(409, "EVIDENCE_UPLOAD_SESSION_INVALID", "Phi\xEAn t\u1EA3i minh ch\u1EE9ng kh\xF4ng h\u1EE3p l\u1EC7", "T\u1EC7p ph\u1EA3i \u0111\u01B0\u1EE3c ho\xE0n t\u1EA5t b\u1EDFi \u0111\xFAng ng\u01B0\u1EDDi \u0111\xE3 t\u1EA1o phi\xEAn t\u1EA3i cho h\u1ED3 s\u01A1 n\xE0y.");
    }
    const expiresAt = Date.parse(pendingUpload.expiresAt);
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
      throw new HttpProblem(409, "EVIDENCE_UPLOAD_SESSION_EXPIRED", "Phi\xEAn t\u1EA3i minh ch\u1EE9ng \u0111\xE3 h\u1EBFt h\u1EA1n", "H\xE3y t\u1EA1o phi\xEAn t\u1EA3i m\u1EDBi; t\u1EC7p t\u1EA3i d\u1EDF s\u1EBD \u0111\u01B0\u1EE3c cron d\u1ECDn theo ch\xEDnh s\xE1ch l\u01B0u gi\u1EEF.");
    }
    const uploadResult = await googleDriveService.completeResumableUpload({ ...dto, fileName, folderPath: evidenceFolderPath(finding), rootFolderId: requireProvisionedCampaignDriveRootFolderId(finding), findingId: finding.id });
    await googleDriveService.verifyCompletedEvidenceContent({
      driveFileId: uploadResult.driveFileId,
      fileName,
      mimeType: dto.mimeType,
      sha256Checksum: dto.sha256Checksum
    });
    const evidence = registerEvidence(finding, user, uploadResult, fileName);
    appState.pendingEvidenceUploads = appState.pendingEvidenceUploads.filter((upload) => upload.id !== pendingUpload.id);
    const scanEvent = evidenceScanOutboxEvent(evidence);
    await persistLocalState({ ...scanEvent ? { outboxEvents: [scanEvent] } : {} });
    return evidence;
  });
  app2.post("/api/v1/findings/:id/evidence", async (req, reply) => {
    const { user, finding } = requireEvidenceUploadAccess(req, req.params.id);
    const data = await req.file();
    if (!data) {
      throw new HttpProblem(422, "EVIDENCE_REQUIRED", "Thi\u1EBFu t\u1EC7p minh ch\u1EE9ng", "Y\xEAu c\u1EA7u ph\u1EA3i ch\u1EE9a m\u1ED9t t\u1EC7p multipart.");
    }
    const buffer = await data.toBuffer();
    const safeFileName = googleDriveService.validateUploadMetadata(data.filename, data.mimetype, buffer.length);
    validateEvidenceContent(buffer, safeFileName, data.mimetype);
    const folderPath = evidenceFolderPath(finding);
    const uploadResult = await googleDriveService.uploadEvidenceFile({
      fileName: safeFileName,
      fileBuffer: buffer,
      mimeType: data.mimetype,
      folderPath,
      findingId: finding.id
    });
    const newEvidence = registerEvidence(finding, user, uploadResult, safeFileName);
    const scanEvent = evidenceScanOutboxEvent(newEvidence);
    await persistLocalState({ ...scanEvent ? { outboxEvents: [scanEvent] } : {} });
    return newEvidence;
  });
  app2.delete("/api/v1/findings/:findingId/evidence/:evidenceId", async (req, reply) => {
    const user = getCurrentUser(req);
    const finding = getScopedFindingOrThrow(req.params.findingId, user);
    requireRoles(user, ["BRANCH_INPUT"]);
    if (!canManageEvidenceAtBranch(finding.workflowStatus)) {
      throw new HttpProblem(409, "EVIDENCE_LOCKED_AFTER_SUBMISSION", "T\xE0i li\u1EC7u \u0111\xE3 kh\xF3a", "Ch\u1EC9 \u0111\u01B0\u1EE3c thay \u0111\u1ED5i t\xE0i li\u1EC7u khi h\u1ED3 s\u01A1 \u0111ang \u1EDF b\u01B0\u1EDBc chi nh\xE1nh x\u1EED l\xFD.");
    }
    const dto = RevokeEvidenceSchema.parse(req.body);
    const evidence = appState.evidences.find((item) => item.id === req.params.evidenceId && item.findingId === finding.id && item.status !== "REVOKED");
    if (!evidence) {
      throw new HttpProblem(404, "EVIDENCE_NOT_FOUND", "Kh\xF4ng t\xECm th\u1EA5y t\xE0i li\u1EC7u", "T\xE0i li\u1EC7u kh\xF4ng t\u1ED3n t\u1EA1i ho\u1EB7c \u0111\xE3 \u0111\u01B0\u1EE3c thu h\u1ED3i.");
    }
    const revokedAt = (/* @__PURE__ */ new Date()).toISOString();
    evidence.status = "REVOKED";
    evidence.revokedAt = revokedAt;
    evidence.revokedReason = dto.reason;
    evidence.revokedByUserId = user.id;
    evidence.updatedAt = revokedAt;
    finding.evidenceCount = availableEvidencesForFinding(finding.id).length;
    finding.updatedAt = revokedAt;
    await quarantineRevokedEvidenceFile(evidence);
    await persistLocalState();
    return reply.code(204).send();
  });
}
var SUB_ITEM_AUTHORS, SPECIAL_CASE_ROLES;
var init_findings2 = __esm({
  async "server/src/routes/findings.ts"() {
    "use strict";
    init_access();
    init_finding_support();
    init_state();
    init_contracts();
    init_finding_records();
    init_problem();
    init_finding_views();
    init_workflow_service();
    init_access_control();
    init_approval_assignment();
    init_capabilities();
    init_report_channels();
    init_handover2();
    init_google_drive();
    init_evidence_content();
    init_evidence_scan_policy();
    init_finding_query();
    await init_ledgers();
    await init_idempotency();
    await init_persistence();
    await init_finding_commit();
    await init_workspace_targets();
    await init_evidence_cleanup();
    init_finding_store();
    SUB_ITEM_AUTHORS = ["INTERNAL_OFFICER", "SUPERVISOR"];
    SPECIAL_CASE_ROLES = ["ADMIN", "SUPERVISOR", "INTERNAL_OFFICER", "INTERNAL_APPROVER", "BRANCH_INPUT"];
  }
});

// server/src/security/google-oidc.ts
import crypto26 from "node:crypto";
function base64Url2(value) {
  return Buffer.from(value).toString("base64url");
}
function decodeBase64Url2(value) {
  return Buffer.from(value, "base64url");
}
function requireSecret2(value) {
  if (!value || value.length < 16) throw new Error("Google OIDC state secret is not configured.");
}
function safeEqual(left, right) {
  return left.length === right.length && crypto26.timingSafeEqual(left, right);
}
function requireSafeReturnTo(value) {
  const invalid = () => new Error("Google OIDC return path is invalid.");
  if (!value.startsWith("/")) throw invalid();
  if (/[\\\u0000-\u001f\u007f]/.test(value)) throw invalid();
  if (/^\/[/\\]/.test(value)) throw invalid();
  let resolved;
  try {
    resolved = new URL(value, INTERNAL_ORIGIN);
  } catch {
    throw invalid();
  }
  if (resolved.origin !== INTERNAL_ORIGIN) throw invalid();
  return `${resolved.pathname}${resolved.search}${resolved.hash}`;
}
function createGoogleOidcState({ secret, returnTo, now = Date.now() }) {
  requireSecret2(secret);
  const payload = {
    version: 1,
    returnTo: requireSafeReturnTo(returnTo),
    expiresAt: now + STATE_TTL_MS2,
    nonce: crypto26.randomUUID()
  };
  const encodedPayload = base64Url2(JSON.stringify(payload));
  const signature = crypto26.createHmac("sha256", secret).update(encodedPayload, "utf8").digest();
  return `${encodedPayload}.${base64Url2(signature)}`;
}
function verifyGoogleOidcState({ state, secret, now = Date.now() }) {
  requireSecret2(secret);
  const [encodedPayload, encodedSignature, ...extra] = state.split(".");
  if (!encodedPayload || !encodedSignature || extra.length) throw new Error("Google OIDC state is invalid.");
  const expected = crypto26.createHmac("sha256", secret).update(encodedPayload, "utf8").digest();
  if (!safeEqual(expected, decodeBase64Url2(encodedSignature))) throw new Error("Google OIDC state signature is invalid.");
  let payload;
  try {
    payload = JSON.parse(decodeBase64Url2(encodedPayload).toString("utf8"));
  } catch {
    throw new Error("Google OIDC state is invalid.");
  }
  if (payload.version !== 1 || !Number.isSafeInteger(payload.expiresAt) || payload.expiresAt < now || typeof payload.nonce !== "string" || payload.nonce.length < 16) throw new Error("Google OIDC state is expired or invalid.");
  return { returnTo: requireSafeReturnTo(payload.returnTo), nonce: payload.nonce };
}
function validateGoogleOidcIdentity({
  payload,
  audience,
  issuer,
  expectedNonce
}) {
  const tokenAudience = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!payload.sub || !payload.email || payload.email_verified !== true) throw new Error("Google OIDC email is not verified.");
  const acceptedIssuers = issuer === "https://accounts.google.com" ? /* @__PURE__ */ new Set(["https://accounts.google.com", "accounts.google.com"]) : /* @__PURE__ */ new Set([issuer]);
  if (!acceptedIssuers.has(payload.iss ?? "")) throw new Error("Google OIDC issuer is invalid.");
  if (!tokenAudience.includes(audience)) throw new Error("Google OIDC audience is invalid.");
  if (expectedNonce !== void 0 && payload.nonce !== expectedNonce) throw new Error("Google OIDC nonce is invalid.");
  return {
    subject: payload.sub,
    email: payload.email.trim().toLocaleLowerCase("en-US"),
    fullName: payload.name?.trim() || payload.email
  };
}
var STATE_TTL_MS2, INTERNAL_ORIGIN;
var init_google_oidc = __esm({
  "server/src/security/google-oidc.ts"() {
    "use strict";
    STATE_TTL_MS2 = 10 * 60 * 1e3;
    INTERNAL_ORIGIN = "https://audit-bgs.invalid";
  }
});

// server/src/security/google-oidc-client.ts
import { OAuth2Client as OAuth2Client2 } from "google-auth-library";
function requireConfiguration() {
  const configuration = {
    clientId: process.env.GOOGLE_OIDC_CLIENT_ID ?? "",
    clientSecret: process.env.GOOGLE_OIDC_CLIENT_SECRET ?? "",
    redirectUri: process.env.GOOGLE_OIDC_REDIRECT_URI ?? "",
    stateSecret: process.env.GOOGLE_OIDC_STATE_SECRET ?? "",
    issuer: process.env.OIDC_ISSUER_URL ?? "",
    audience: process.env.OIDC_AUDIENCE ?? ""
  };
  if (Object.values(configuration).some((value) => !value)) throw new Error("Google OIDC is not configured.");
  return configuration;
}
function clientFor(configuration) {
  return new OAuth2Client2(configuration.clientId, configuration.clientSecret, configuration.redirectUri);
}
function createAuthorizationUrl({ returnTo }) {
  const configuration = requireConfiguration();
  const state = createGoogleOidcState({ secret: configuration.stateSecret, returnTo });
  return clientFor(configuration).generateAuthUrl({
    access_type: "online",
    prompt: "select_account",
    scope: ["openid", "email", "profile"],
    state
  });
}
async function exchangeCode({ code, state }) {
  const configuration = requireConfiguration();
  const { returnTo, nonce } = verifyGoogleOidcState({ state, secret: configuration.stateSecret });
  const client = clientFor(configuration);
  const { tokens } = await client.getToken(code);
  if (!tokens.id_token) throw new Error("Google OIDC did not return an ID token.");
  const ticket = await client.verifyIdToken({ idToken: tokens.id_token, audience: configuration.audience });
  const payload = ticket.getPayload() ?? {};
  return {
    identity: validateGoogleOidcIdentity({ payload, audience: configuration.audience, issuer: configuration.issuer, expectedNonce: nonce }),
    returnTo
  };
}
var init_google_oidc_client = __esm({
  "server/src/security/google-oidc-client.ts"() {
    "use strict";
    init_google_oidc();
  }
});

// server/src/runtime/session-lifecycle.ts
async function createAuthenticatedSession(user, reply) {
  const session = await appState.sessionBackend.create(user.id);
  await persistSessionChange();
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  const csrfToken = csrfCookieValue();
  reply.header("set-cookie", [
    `audit_bgs_session=${encodeURIComponent(session.token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=28800${secure}`,
    csrfCookie(csrfToken, CSRF_TOKEN_TTL_SECONDS)
  ]);
  return session.record.expiresAt;
}
function sessionIdleMs() {
  const minutes = Number(process.env.SESSION_IDLE_MINUTES ?? "30");
  return Number.isFinite(minutes) && minutes > 0 ? Math.floor(minutes) * 6e4 : 0;
}
async function persistSessionChange() {
  if (usesSessionTable) await flushSecurityEvents();
  else await persistLocalState();
}
var init_session_lifecycle = __esm({
  async "server/src/runtime/session-lifecycle.ts"() {
    "use strict";
    init_state();
    init_auth_cookies();
    await init_ledgers();
    await init_persistence();
  }
});

// server/src/runtime/unknown-user.ts
import crypto27 from "node:crypto";
var unknownUserPasswordHash;
var init_unknown_user = __esm({
  async "server/src/runtime/unknown-user.ts"() {
    "use strict";
    init_password();
    unknownUserPasswordHash = await hashPassword(crypto27.randomUUID());
  }
});

// server/src/routes/auth.ts
import { z as z16 } from "zod";
import crypto28 from "node:crypto";
function setOidcStateCookie(reply, state) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  reply.header("set-cookie", `${OIDC_STATE_COOKIE}=${encodeURIComponent(state)}; Path=/api/v1/auth/google; HttpOnly; SameSite=Lax; Max-Age=${OIDC_STATE_TTL_SECONDS}${secure}`);
}
function clearOidcStateCookie(reply) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  reply.header("set-cookie", `${OIDC_STATE_COOKIE}=; Path=/api/v1/auth/google; HttpOnly; SameSite=Lax; Max-Age=0${secure}`);
}
function assertOidcStateBound(request, state) {
  const cookie = cookieValue(request, OIDC_STATE_COOKIE);
  const expected = Buffer.from(cookie ?? "", "utf8");
  const received = Buffer.from(state, "utf8");
  if (!cookie || expected.length !== received.length || !crypto28.timingSafeEqual(expected, received)) {
    throw new HttpProblem(401, "GOOGLE_OIDC_STATE_MISMATCH", "Phi\xEAn \u0111\u0103ng nh\u1EADp Google kh\xF4ng h\u1EE3p l\u1EC7", "H\xE3y b\u1EAFt \u0111\u1EA7u l\u1EA1i \u0111\u0103ng nh\u1EADp Google trong c\xF9ng tr\xECnh duy\u1EC7t.");
  }
}
function setSupabaseSessionCookies(reply, accessToken, refreshToken, expiresIn) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  reply.header("set-cookie", [
    `audit_bgs_supabase_access=${encodeURIComponent(accessToken)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.max(60, Math.floor(expiresIn))}${secure}`,
    `audit_bgs_supabase_refresh=${encodeURIComponent(refreshToken)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${secure}`,
    csrfCookie(csrfCookieValue(), CSRF_TOKEN_TTL_SECONDS)
  ]);
}
function clearSupabaseSessionCookies(reply) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  reply.header("set-cookie", [
    `audit_bgs_supabase_access=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`,
    `audit_bgs_supabase_refresh=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`,
    csrfCookie("", 0)
  ]);
}
function mfaRequiredFor(user) {
  return mfaPolicyCovers(appState.securitySettings.mfaPolicy, user.portal);
}
function assertLoginBurstAllowed(now) {
  if (now - appState.loginBurstWindowStartedAt > LOGIN_BURST_WINDOW_MS) {
    appState.loginBurstWindowStartedAt = now;
    appState.loginBurstCount = 0;
  }
  appState.loginBurstCount += 1;
  if (appState.loginBurstCount > LOGIN_BURST_LIMIT) {
    throw new HttpProblem(429, "LOGIN_RATE_LIMITED", "Qu\xE1 nhi\u1EC1u y\xEAu c\u1EA7u \u0111\u0103ng nh\u1EADp", "M\xE1y ch\u1EE7 \u0111ang nh\u1EADn qu\xE1 nhi\u1EC1u l\u01B0\u1EE3t \u0111\u0103ng nh\u1EADp. H\xE3y th\u1EED l\u1EA1i sau m\u1ED9t ph\xFAt.");
  }
}
function pruneLoginAttempts(nowMs) {
  const before = appState.loginAttempts.length;
  appState.loginAttempts = appState.loginAttempts.filter((item) => (item.lockedUntil ? Date.parse(item.lockedUntil) > nowMs : false) || nowMs - Date.parse(item.lastFailedAt) <= LOGIN_FAILURE_WINDOW_MS);
  return appState.loginAttempts.length !== before;
}
function registerAuthRoutes(app2) {
  app2.get("/api/v1/auth/google", async (req, reply) => {
    if (process.env.AUTH_MODE !== "oidc") {
      throw new HttpProblem(404, "OIDC_NOT_ENABLED", "\u0110\u0103ng nh\u1EADp Google ch\u01B0a \u0111\u01B0\u1EE3c b\u1EADt", "M\xE1y ch\u1EE7 hi\u1EC7n kh\xF4ng d\xF9ng Google OIDC.");
    }
    try {
      const authorizationUrl = createAuthorizationUrl({ returnTo: req.query.returnTo ?? "/" });
      const state = new URL(authorizationUrl).searchParams.get("state");
      if (!state) throw new Error("Google OIDC state is missing.");
      setOidcStateCookie(reply, state);
      return reply.redirect(authorizationUrl);
    } catch {
      throw new HttpProblem(503, "OIDC_NOT_CONFIGURED", "\u0110\u0103ng nh\u1EADp Google ch\u01B0a s\u1EB5n s\xE0ng", "Qu\u1EA3n tr\u1ECB vi\xEAn c\u1EA7n ho\xE0n t\u1EA5t c\u1EA5u h\xECnh Google OIDC tr\xEAn m\xE1y ch\u1EE7.");
    }
  });
  app2.get("/api/v1/auth/google/callback", async (req, reply) => {
    if (process.env.AUTH_MODE !== "oidc") throw new HttpProblem(404, "OIDC_NOT_ENABLED", "\u0110\u0103ng nh\u1EADp Google ch\u01B0a \u0111\u01B0\u1EE3c b\u1EADt", "M\xE1y ch\u1EE7 hi\u1EC7n kh\xF4ng d\xF9ng Google OIDC.");
    if (req.query.error) throw new HttpProblem(401, "GOOGLE_OIDC_DENIED", "\u0110\u0103ng nh\u1EADp Google b\u1ECB t\u1EEB ch\u1ED1i", "T\xE0i kho\u1EA3n Google kh\xF4ng ch\u1EA5p thu\u1EADn y\xEAu c\u1EA7u \u0111\u0103ng nh\u1EADp.");
    if (!req.query.code || !req.query.state) throw new HttpProblem(422, "GOOGLE_OIDC_CALLBACK_INVALID", "Callback Google kh\xF4ng h\u1EE3p l\u1EC7", "Google kh\xF4ng tr\u1EA3 authorization code ho\u1EB7c state.");
    assertOidcStateBound(req, req.query.state);
    let oidc;
    try {
      oidc = await exchangeCode({ code: req.query.code, state: req.query.state });
    } catch {
      throw new HttpProblem(401, "GOOGLE_OIDC_INVALID", "Kh\xF4ng th\u1EC3 x\xE1c th\u1EF1c Google", "Phi\xEAn \u0111\u0103ng nh\u1EADp Google kh\xF4ng h\u1EE3p l\u1EC7 ho\u1EB7c \u0111\xE3 h\u1EBFt h\u1EA1n.");
    }
    const email = oidc.identity.email;
    const user = appState.appUsers.find((candidate) => candidate.isActive && [candidate.email, candidate.googleWorkspaceEmail].some((candidateEmail) => candidateEmail?.toLocaleLowerCase("en-US") === email));
    if (!user) {
      recordSecurityEvent({
        type: "AUTH_OIDC_LOGIN_REJECTED",
        outcome: "FAILURE",
        subject: email,
        detail: "Email Google \u0111\xE3 x\xE1c th\u1EF1c nh\u01B0ng ch\u01B0a \u0111\u01B0\u1EE3c c\u1EA5p t\xE0i kho\u1EA3n trong h\u1EC7 th\u1ED1ng.",
        ipAddress: req.ip
      });
      await persistLocalState();
      throw new HttpProblem(403, "GOOGLE_OIDC_USER_NOT_PROVISIONED", "T\xE0i kho\u1EA3n Google ch\u01B0a \u0111\u01B0\u1EE3c c\u1EA5p quy\u1EC1n", "Qu\u1EA3n tr\u1ECB vi\xEAn c\u1EA7n t\u1EA1o user v\xE0 g\xE1n role cho email Google n\xE0y tr\u01B0\u1EDBc.");
    }
    if (mfaRequiredFor(user)) {
      throw new HttpProblem(401, "MFA_REQUIRED", "C\u1EA7n m\xE3 Authenticator", "T\xE0i kho\u1EA3n n\xE0y y\xEAu c\u1EA7u Google Authenticator. H\xE3y d\xF9ng lu\u1ED3ng \u0111\u0103ng nh\u1EADp h\u1ED7 tr\u1EE3 MFA ho\u1EB7c t\u1EAFt y\xEAu c\u1EA7u MFA cho \u0111\u0103ng nh\u1EADp Google.");
    }
    recordUserSecurityEvent(req, user, {
      type: "AUTH_OIDC_LOGIN_SUCCEEDED",
      outcome: "SUCCESS",
      subject: email,
      detail: "\u0110\u0103ng nh\u1EADp b\u1EB1ng Google OIDC."
    });
    clearOidcStateCookie(reply);
    await createAuthenticatedSession(user, reply);
    return reply.redirect(oidc.returnTo);
  });
  app2.post("/api/v1/auth/login", async (req, reply) => {
    if (process.env.AUTH_MODE === "oidc") {
      throw new HttpProblem(405, "OIDC_LOGIN_REQUIRED", "H\xE3y \u0111\u0103ng nh\u1EADp b\u1EB1ng Google", "M\xF4i tr\u01B0\u1EDDng n\xE0y ch\u1EC9 ch\u1EA5p nh\u1EADn Google OIDC.");
    }
    if (process.env.AUTH_MODE === "supabase") {
      if (!supabaseAuthAdapter) throw new HttpProblem(503, "SUPABASE_AUTH_NOT_CONFIGURED", "Supabase Auth ch\u01B0a s\u1EB5n s\xE0ng", "Qu\u1EA3n tr\u1ECB vi\xEAn c\u1EA7n c\u1EA5u h\xECnh SUPABASE_URL v\xE0 SUPABASE_PUBLISHABLE_KEY.");
      const nowMs2 = Date.now();
      assertLoginBurstAllowed(nowMs2);
      const credentials2 = LoginSchema.parse(req.body);
      const email = credentials2.username.trim().toLocaleLowerCase("en-US");
      if (!postgresAuthSecurityState) pruneLoginAttempts(nowMs2);
      try {
        await assertLoginNotLocked(email, nowMs2);
      } catch (error) {
        recordSecurityEvent({
          type: "AUTH_LOGIN_THROTTLED",
          outcome: "FAILURE",
          subject: email,
          detail: "T\u1EEB ch\u1ED1i \u0111\u0103ng nh\u1EADp Supabase v\xEC t\xEAn \u0111\u0103ng nh\u1EADp \u0111ang b\u1ECB kho\xE1 t\u1EA1m th\u1EDDi.",
          ipAddress: req.ip
        });
        await persistLocalState();
        throw error;
      }
      const user2 = appState.appUsers.find((item) => item.isActive && item.email.toLocaleLowerCase("en-US") === email);
      if (!user2) {
        const { locked } = await recordLoginFailure(email, nowMs2);
        recordSecurityEvent({
          type: "AUTH_LOGIN_FAILED",
          outcome: "FAILURE",
          subject: email,
          detail: locked ? "Sai th\xF4ng tin \u0111\u0103ng nh\u1EADp; \u0111\xE3 kho\xE1 t\u1EA1m th\u1EDDi." : "T\xE0i kho\u1EA3n ho\u1EB7c m\u1EADt kh\u1EA9u kh\xF4ng \u0111\xFAng.",
          ipAddress: req.ip
        });
        await persistLocalState();
        throw new HttpProblem(401, "INVALID_CREDENTIALS", "\u0110\u0103ng nh\u1EADp kh\xF4ng th\xE0nh c\xF4ng", "T\xE0i kho\u1EA3n ho\u1EB7c m\u1EADt kh\u1EA9u kh\xF4ng \u0111\xFAng.");
      }
      if (mfaRequiredFor(user2)) {
        await assertAttemptsAllowed(req, mfaAttemptKey(user2), email, "T\u1EEB ch\u1ED1i \u0111\u0103ng nh\u1EADp Supabase v\xEC m\xE3 Authenticator sai qu\xE1 nhi\u1EC1u l\u1EA7n.");
      }
      let session;
      try {
        session = await supabaseAuthAdapter.signInWithPassword(email, credentials2.password);
      } catch {
        const { locked } = await recordLoginFailure(email, nowMs2);
        recordSecurityEvent({
          type: "AUTH_LOGIN_FAILED",
          outcome: "FAILURE",
          subject: email,
          detail: locked ? "Sai th\xF4ng tin \u0111\u0103ng nh\u1EADp; \u0111\xE3 kho\xE1 t\u1EA1m th\u1EDDi." : "T\xE0i kho\u1EA3n ho\u1EB7c m\u1EADt kh\u1EA9u kh\xF4ng \u0111\xFAng.",
          ipAddress: req.ip
        });
        await persistLocalState();
        throw new HttpProblem(401, "INVALID_CREDENTIALS", "\u0110\u0103ng nh\u1EADp kh\xF4ng th\xE0nh c\xF4ng", "T\xE0i kho\u1EA3n ho\u1EB7c m\u1EADt kh\u1EA9u kh\xF4ng \u0111\xFAng.");
      }
      if (session.user.id !== user2.authUserId) {
        user2.authUserId = session.user.id;
        await persistLocalState();
      }
      if (mfaRequiredFor(user2)) {
        const credential = appState.authenticatorCredentials.find((item) => item.userId === user2.id && isAuthenticatorConfirmed(item));
        let valid = false;
        if (credential && credentials2.mfaCode) {
          try {
            valid = await consumeMfaCode(user2.id, decryptTotpSecret(credential.encryptedSecret, authenticatorEncryptionKey()), credentials2.mfaCode, Date.now());
          } catch {
            valid = false;
          }
        }
        if (!valid) {
          await supabaseAuthAdapter.signOut(session.accessToken).catch(() => void 0);
          if (credentials2.mfaCode) {
            await recordAttemptFailure(req, mfaAttemptKey(user2), email, "AUTH_MFA_FAILED", "T\u1EEB ch\u1ED1i \u0111\u0103ng nh\u1EADp Supabase v\xEC m\xE3 Authenticator kh\xF4ng \u0111\xFAng.");
          }
          throw new HttpProblem(401, "MFA_REQUIRED", "C\u1EA7n m\xE3 Authenticator", "Nh\u1EADp m\xE3 6 ch\u1EEF s\u1ED1 \u0111ang hi\u1EC3n th\u1ECB trong Google Authenticator.");
        }
        await persistLocalState();
        await clearLoginFailures(mfaAttemptKey(user2));
      }
      await clearLoginFailures(email);
      recordUserSecurityEvent(req, user2, {
        type: "AUTH_LOGIN_SUCCEEDED",
        outcome: "SUCCESS",
        subject: email,
        detail: "\u0110\u0103ng nh\u1EADp b\u1EB1ng Supabase Auth."
      });
      setSupabaseSessionCookies(reply, session.accessToken, session.refreshToken, session.expiresIn);
      return { user: user2, expiresAt: new Date(Date.now() + session.expiresIn * 1e3).toISOString() };
    }
    const nowMs = Date.now();
    assertLoginBurstAllowed(nowMs);
    const credentials = LoginSchema.parse(req.body);
    const normalizedUsername = credentials.username.toLocaleLowerCase("vi-VN");
    if (!postgresAuthSecurityState) pruneLoginAttempts(nowMs);
    try {
      await assertLoginNotLocked(normalizedUsername, nowMs);
    } catch (error) {
      recordSecurityEvent({
        type: "AUTH_LOGIN_THROTTLED",
        outcome: "FAILURE",
        subject: normalizedUsername,
        detail: "T\u1EEB ch\u1ED1i \u0111\u0103ng nh\u1EADp v\xEC t\xEAn \u0111\u0103ng nh\u1EADp \u0111ang b\u1ECB kho\xE1 t\u1EA1m th\u1EDDi.",
        ipAddress: req.ip
      });
      await persistLocalState();
      throw error;
    }
    const emailOwner = appState.appUsers.find((item) => item.isActive && item.email.toLocaleLowerCase("vi-VN") === normalizedUsername);
    const directoryEntry = appState.credentialDirectory.find((item) => item.username === normalizedUsername || item.userId === emailOwner?.id);
    const candidate = directoryEntry ? appState.appUsers.find((item) => item.id === directoryEntry.userId && item.isActive) : void 0;
    if (candidate && mfaRequiredFor(candidate)) {
      await assertAttemptsAllowed(req, mfaAttemptKey(candidate), normalizedUsername, "T\u1EEB ch\u1ED1i \u0111\u0103ng nh\u1EADp v\xEC m\xE3 Authenticator sai qu\xE1 nhi\u1EC1u l\u1EA7n.");
    }
    const passwordValid = await verifyPassword(credentials.password, directoryEntry?.passwordHash ?? unknownUserPasswordHash);
    const user = candidate;
    if (!passwordValid || !user) {
      const { locked } = await recordLoginFailure(normalizedUsername, nowMs);
      recordSecurityEvent({
        type: "AUTH_LOGIN_FAILED",
        outcome: "FAILURE",
        subject: normalizedUsername,
        detail: locked ? `Sai m\u1EADt kh\u1EA9u; \u0111\xE3 kho\xE1 t\u1EA1m th\u1EDDi ${LOGIN_LOCKOUT_MS / 6e4} ph\xFAt sau ${LOGIN_FAILURE_LIMIT} l\u1EA7n sai.` : "T\xE0i kho\u1EA3n ho\u1EB7c m\u1EADt kh\u1EA9u kh\xF4ng \u0111\xFAng.",
        ipAddress: req.ip
      });
      await persistLocalState();
      throw new HttpProblem(401, "INVALID_CREDENTIALS", "\u0110\u0103ng nh\u1EADp kh\xF4ng th\xE0nh c\xF4ng", "T\xE0i kho\u1EA3n ho\u1EB7c m\u1EADt kh\u1EA9u kh\xF4ng \u0111\xFAng.");
    }
    if (mfaRequiredFor(user)) {
      const credential = appState.authenticatorCredentials.find((item) => item.userId === user.id && isAuthenticatorConfirmed(item));
      if (!credential) {
        throw new HttpProblem(503, "MFA_SETUP_REQUIRED", "Ch\u01B0a ho\xE0n t\u1EA5t Authenticator", "Qu\u1EA3n tr\u1ECB vi\xEAn c\u1EA7n c\u1EA5p m\xE3 thi\u1EBFt l\u1EADp Google Authenticator cho t\xE0i kho\u1EA3n n\xE0y.");
      }
      let secret;
      try {
        secret = decryptTotpSecret(credential.encryptedSecret, authenticatorEncryptionKey());
      } catch {
        throw new HttpProblem(503, "MFA_CREDENTIAL_INVALID", "Authenticator ch\u01B0a s\u1EB5n s\xE0ng", "Kh\xF4ng th\u1EC3 \u0111\u1ECDc c\u1EA5u h\xECnh Google Authenticator c\u1EE7a t\xE0i kho\u1EA3n.");
      }
      if (!credentials.mfaCode || !await consumeMfaCode(user.id, secret, credentials.mfaCode, nowMs)) {
        if (credentials.mfaCode) {
          await recordAttemptFailure(req, mfaAttemptKey(user), normalizedUsername, "AUTH_MFA_FAILED", "T\u1EEB ch\u1ED1i \u0111\u0103ng nh\u1EADp v\xEC m\xE3 Google Authenticator kh\xF4ng \u0111\xFAng ho\u1EB7c \u0111\xE3 h\u1EBFt h\u1EA1n.");
        } else {
          recordSecurityEvent({
            type: "AUTH_MFA_FAILED",
            outcome: "FAILURE",
            subject: normalizedUsername,
            detail: "T\u1EEB ch\u1ED1i \u0111\u0103ng nh\u1EADp v\xEC ch\u01B0a nh\u1EADp m\xE3 Google Authenticator.",
            ipAddress: req.ip
          });
          await persistLocalState();
        }
        throw new HttpProblem(401, "MFA_REQUIRED", "C\u1EA7n m\xE3 Authenticator", "Nh\u1EADp m\xE3 6 ch\u1EEF s\u1ED1 \u0111ang hi\u1EC3n th\u1ECB trong Google Authenticator.");
      }
      recordSecurityEvent({
        type: "AUTH_MFA_SUCCEEDED",
        outcome: "SUCCESS",
        actorUserId: user.id,
        actorName: user.fullName,
        actorRole: user.primaryRole,
        subject: normalizedUsername,
        detail: "X\xE1c th\u1EF1c Google Authenticator th\xE0nh c\xF4ng.",
        ipAddress: req.ip
      });
    }
    await clearLoginFailures(normalizedUsername);
    await clearLoginFailures(mfaAttemptKey(user));
    recordSecurityEvent({
      type: "AUTH_LOGIN_SUCCEEDED",
      outcome: "SUCCESS",
      actorUserId: user.id,
      actorName: user.fullName,
      actorRole: user.primaryRole,
      subject: normalizedUsername,
      detail: "\u0110\u0103ng nh\u1EADp b\u1EB1ng t\xEAn \u0111\u0103ng nh\u1EADp v\xE0 m\u1EADt kh\u1EA9u.",
      ipAddress: req.ip
    });
    const expiresAt = await createAuthenticatedSession(user, reply);
    return { user, expiresAt };
  });
  app2.post("/api/v1/auth/logout", async (req, reply) => {
    if (process.env.AUTH_MODE === "supabase") {
      const accessToken = supabaseAccessToken(req);
      if (accessToken && supabaseAuthAdapter) await supabaseAuthAdapter.signOut(accessToken).catch(() => void 0);
      clearSupabaseSessionCookies(reply);
      return reply.code(204).send();
    }
    const token = cookieValue(req, "audit_bgs_session");
    const endingSession = token ? await appState.sessionBackend.resolve(token) : void 0;
    if (token) await appState.sessionBackend.revoke(token);
    if (endingSession) {
      const owner = appState.appUsers.find((item) => item.id === endingSession.userId);
      recordSecurityEvent({
        type: "AUTH_LOGOUT",
        outcome: "SUCCESS",
        actorUserId: endingSession.userId,
        actorName: owner?.fullName,
        actorRole: owner?.primaryRole,
        detail: "K\u1EBFt th\xFAc phi\xEAn \u0111\u0103ng nh\u1EADp.",
        ipAddress: req.ip
      });
    }
    await persistLocalState();
    const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
    reply.header("set-cookie", [
      `audit_bgs_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`,
      csrfCookie("", 0)
    ]);
    return reply.code(204).send();
  });
  app2.post("/api/v1/auth/step-up", async (req, reply) => {
    const user = getCurrentUser(req);
    const body = StepUpSchema.parse(req.body);
    const token = cookieValue(req, "audit_bgs_session");
    const session = await resolveRequestSession(req);
    if (!session || session.userId !== user.id) throw new HttpProblem(401, "AUTH_REQUIRED", "Ch\u01B0a x\xE1c th\u1EF1c", "Vui l\xF2ng \u0111\u0103ng nh\u1EADp l\u1EA1i \u0111\u1EC3 x\xE1c th\u1EF1c l\u1EA1i.");
    if (process.env.AUTH_MODE === "supabase") throw new HttpProblem(501, "STEP_UP_NOT_SUPPORTED", "Ch\u01B0a h\u1ED7 tr\u1EE3 x\xE1c th\u1EF1c l\u1EA1i", "C\u1EA5u h\xECnh Supabase c\u1EA7n lu\u1ED3ng x\xE1c th\u1EF1c l\u1EA1i ri\xEAng tr\u01B0\u1EDBc khi cho ph\xE9p thay \u0111\u1ED5i b\u1EA3o m\u1EADt.");
    const attemptKey = reauthAttemptKey(user);
    await assertAttemptsAllowed(req, attemptKey, user.username, "T\u1EEB ch\u1ED1i x\xE1c th\u1EF1c l\u1EA1i v\xEC nh\u1EADp sai qu\xE1 nhi\u1EC1u l\u1EA7n.");
    const credential = appState.credentialDirectory.find((item) => item.userId === user.id);
    const passwordValid = await verifyPassword(body.password, credential?.passwordHash ?? unknownUserPasswordHash);
    if (!credential || !passwordValid) {
      await recordAttemptFailure(req, attemptKey, user.username, "AUTH_LOGIN_FAILED", "X\xE1c th\u1EF1c l\u1EA1i kh\xF4ng th\xE0nh c\xF4ng: m\u1EADt kh\u1EA9u hi\u1EC7n t\u1EA1i kh\xF4ng \u0111\xFAng.");
      throw new HttpProblem(401, "STEP_UP_INVALID", "X\xE1c th\u1EF1c l\u1EA1i kh\xF4ng th\xE0nh c\xF4ng", "M\u1EADt kh\u1EA9u hi\u1EC7n t\u1EA1i kh\xF4ng \u0111\xFAng.");
    }
    if (mfaRequiredFor(user)) {
      const authenticator = appState.authenticatorCredentials.find((item) => item.userId === user.id && isAuthenticatorConfirmed(item));
      const validMfa = authenticator && body.mfaCode ? await consumeTotpCode(user.id, decryptTotpSecret(authenticator.encryptedSecret, authenticatorEncryptionKey()), body.mfaCode, Date.now()) : false;
      if (!validMfa) {
        if (body.mfaCode) await recordAttemptFailure(req, attemptKey, user.username, "AUTH_MFA_FAILED", "X\xE1c th\u1EF1c l\u1EA1i kh\xF4ng th\xE0nh c\xF4ng: m\xE3 Authenticator kh\xF4ng \u0111\xFAng.");
        throw new HttpProblem(401, "MFA_REQUIRED", "C\u1EA7n m\xE3 Authenticator", "Nh\u1EADp m\xE3 6 ch\u1EEF s\u1ED1 \u0111ang hi\u1EC3n th\u1ECB trong Google Authenticator \u0111\u1EC3 x\xE1c th\u1EF1c l\u1EA1i.");
      }
    }
    await clearLoginFailures(attemptKey);
    if (!await appState.sessionBackend.markStepUp(token ?? "")) throw new HttpProblem(401, "AUTH_REQUIRED", "Ch\u01B0a x\xE1c th\u1EF1c", "Phi\xEAn \u0111\u0103ng nh\u1EADp \u0111\xE3 h\u1EBFt h\u1EA1n.");
    recordUserSecurityEvent(req, user, { type: "AUTH_STEP_UP_SUCCEEDED", outcome: "SUCCESS", detail: "X\xE1c th\u1EF1c l\u1EA1i phi\xEAn tr\u01B0\u1EDBc thao t\xE1c nh\u1EA1y c\u1EA3m." });
    await persistLocalState();
    return reply.code(204).send();
  });
  app2.post("/api/v1/auth/refresh", async (req, reply) => {
    if (process.env.AUTH_MODE !== "supabase" || !supabaseAuthAdapter) {
      throw new HttpProblem(404, "SUPABASE_AUTH_NOT_ENABLED", "L\xE0m m\u1EDBi phi\xEAn ch\u01B0a \u0111\u01B0\u1EE3c b\u1EADt", "M\xE1y ch\u1EE7 hi\u1EC7n kh\xF4ng d\xF9ng Supabase Auth.");
    }
    const refreshToken = cookieValue(req, "audit_bgs_supabase_refresh");
    if (!refreshToken) throw new HttpProblem(401, "AUTH_REQUIRED", "Phi\xEAn \u0111\u0103ng nh\u1EADp \u0111\xE3 h\u1EBFt h\u1EA1n", "Vui l\xF2ng \u0111\u0103ng nh\u1EADp l\u1EA1i.");
    let session;
    try {
      session = await supabaseAuthAdapter.refreshSession(refreshToken);
    } catch {
      clearSupabaseSessionCookies(reply);
      throw new HttpProblem(401, "AUTH_REQUIRED", "Phi\xEAn \u0111\u0103ng nh\u1EADp \u0111\xE3 h\u1EBFt h\u1EA1n", "Vui l\xF2ng \u0111\u0103ng nh\u1EADp l\u1EA1i.");
    }
    const user = appState.appUsers.find((item) => item.isActive && (item.authUserId === session.user.id || item.email.toLocaleLowerCase("en-US") === session.user.email?.toLocaleLowerCase("en-US")));
    if (!user) {
      await supabaseAuthAdapter.signOut(session.accessToken).catch(() => void 0);
      clearSupabaseSessionCookies(reply);
      throw new HttpProblem(401, "AUTH_REQUIRED", "T\xE0i kho\u1EA3n kh\xF4ng c\xF2n ho\u1EA1t \u0111\u1ED9ng", "Vui l\xF2ng li\xEAn h\u1EC7 qu\u1EA3n tr\u1ECB vi\xEAn.");
    }
    if (user.authUserId !== session.user.id) {
      user.authUserId = session.user.id;
      await persistLocalState();
    }
    setSupabaseSessionCookies(reply, session.accessToken, session.refreshToken, session.expiresIn);
    return { user, expiresAt: new Date(Date.now() + session.expiresIn * 1e3).toISOString() };
  });
  app2.post("/api/v1/auth/forgot-password", async (req, reply) => {
    const body = z16.object({ email: z16.string().email(), redirectTo: z16.string().url().optional() }).parse(req.body);
    assertLoginBurstAllowed(Date.now());
    if (process.env.AUTH_MODE !== "supabase" || !supabaseAuthAdapter) {
      return reply.code(204).send();
    }
    const baseUrl = process.env.APP_BASE_URL?.trim() || `${req.protocol}://${req.headers.host ?? "localhost"}`;
    const defaultRedirect = `${baseUrl.replace(/\/$/, "")}/reset-password`;
    let redirectTo = defaultRedirect;
    if (body.redirectTo) {
      try {
        const requested = new URL(body.redirectTo);
        const allowed = new URL(defaultRedirect);
        if (requested.origin !== allowed.origin || requested.pathname !== allowed.pathname) throw new Error("unsafe redirect");
        redirectTo = requested.toString();
      } catch {
        throw new HttpProblem(422, "PASSWORD_RESET_REDIRECT_INVALID", "\u0110\u1ECBa ch\u1EC9 kh\xF4i ph\u1EE5c kh\xF4ng h\u1EE3p l\u1EC7", "Li\xEAn k\u1EBFt kh\xF4i ph\u1EE5c ph\u1EA3i tr\u1ECF v\u1EC1 trang reset c\u1EE7a \u1EE9ng d\u1EE5ng.");
      }
    }
    const recipient = body.email.toLocaleLowerCase("en-US");
    const resetKey = `reset:${recipient}`;
    const nowMs = Date.now();
    try {
      await assertLoginNotLocked(resetKey, nowMs);
    } catch {
      return reply.code(204).send();
    }
    await recordLoginFailure(resetKey, nowMs);
    await supabaseAuthAdapter.sendPasswordReset(recipient, redirectTo);
    return reply.code(204).send();
  });
  app2.post("/api/v1/auth/password", async (req) => {
    const user = getCurrentUser(req);
    const body = ChangePasswordSchema.parse(req.body);
    if (process.env.AUTH_MODE === "supabase") {
      const accessToken = supabaseAccessToken(req);
      if (!accessToken || !supabaseAuthAdapter) throw new HttpProblem(401, "AUTH_REQUIRED", "Ch\u01B0a x\xE1c th\u1EF1c", "Vui l\xF2ng \u0111\u0103ng nh\u1EADp l\u1EA1i \u0111\u1EC3 \u0111\u1ED5i m\u1EADt kh\u1EA9u.");
      await supabaseAuthAdapter.changePassword(accessToken, body.password);
      recordUserSecurityEvent(req, user, { type: "AUTH_PASSWORD_CHANGED", outcome: "SUCCESS", detail: "Ng\u01B0\u1EDDi d\xF9ng t\u1EF1 \u0111\u1ED5i m\u1EADt kh\u1EA9u b\u1EB1ng Supabase Auth." });
      return { user };
    }
    const attemptKey = reauthAttemptKey(user);
    await assertAttemptsAllowed(req, attemptKey, user.username, "T\u1EEB ch\u1ED1i \u0111\u1ED5i m\u1EADt kh\u1EA9u v\xEC nh\u1EADp sai m\u1EADt kh\u1EA9u hi\u1EC7n t\u1EA1i qu\xE1 nhi\u1EC1u l\u1EA7n.");
    const credential = appState.credentialDirectory.find((item) => item.userId === user.id);
    if (!credential || !body.currentPassword || !await verifyPassword(body.currentPassword, credential.passwordHash)) {
      await recordAttemptFailure(req, attemptKey, user.username, "AUTH_LOGIN_FAILED", "\u0110\u1ED5i m\u1EADt kh\u1EA9u kh\xF4ng th\xE0nh c\xF4ng: m\u1EADt kh\u1EA9u hi\u1EC7n t\u1EA1i kh\xF4ng \u0111\xFAng.");
      throw new HttpProblem(422, "CURRENT_PASSWORD_INVALID", "M\u1EADt kh\u1EA9u hi\u1EC7n t\u1EA1i kh\xF4ng \u0111\xFAng", "Nh\u1EADp \u0111\xFAng m\u1EADt kh\u1EA9u hi\u1EC7n t\u1EA1i \u0111\u1EC3 ti\u1EBFp t\u1EE5c.");
    }
    await clearLoginFailures(attemptKey);
    credential.passwordHash = await hashPassword(body.password);
    const revokedSessions = await appState.sessionBackend.revokeAllForUser(user.id);
    recordUserSecurityEvent(req, user, { type: "AUTH_PASSWORD_CHANGED", outcome: "SUCCESS", detail: `Ng\u01B0\u1EDDi d\xF9ng t\u1EF1 \u0111\u1ED5i m\u1EADt kh\u1EA9u; thu h\u1ED3i ${revokedSessions} phi\xEAn.` });
    await persistLocalState();
    return { user };
  });
}
var OIDC_STATE_COOKIE, OIDC_STATE_TTL_SECONDS, LOGIN_BURST_LIMIT, LOGIN_BURST_WINDOW_MS, mfaAttemptKey, reauthAttemptKey;
var init_auth2 = __esm({
  async "server/src/routes/auth.ts"() {
    "use strict";
    init_problem();
    init_google_oidc_client();
    init_state();
    init_auth_session();
    init_contracts();
    init_credentials();
    init_totp();
    init_password();
    init_access();
    init_login_limits();
    init_auth_cookies();
    await init_login_security();
    await init_persistence();
    await init_ledgers();
    await init_session_lifecycle();
    await init_unknown_user();
    OIDC_STATE_COOKIE = "audit_bgs_oidc_state";
    OIDC_STATE_TTL_SECONDS = 10 * 60;
    LOGIN_BURST_LIMIT = 300;
    LOGIN_BURST_WINDOW_MS = 6e4;
    mfaAttemptKey = (user) => `mfa:${user.id}`;
    reauthAttemptKey = (user) => `reauth:${user.id}`;
  }
});

// server/src/routes/offline-preview.ts
function flags(finding, user) {
  return {
    addSubItem: canAddSubItem(finding, user),
    reviewSubItems: !subItemReviewDenial(finding, user),
    addEvidence: canAddEvidence(finding, user),
    setSpecialCase: canToggleSpecialCase(finding, user)
  };
}
function applied(finding, command, user, selections) {
  const base = { expectedVersion: finding.version };
  try {
    switch (command) {
      case "SUBMIT_BRANCH":
        return submittedFinding(finding, { ...base, resolutionNotes: "", approverSelections: selections }, user);
      case "BRANCH_CONTROL_APPROVE":
        return workflowService.executeBranchControlApprove(finding, base, user);
      case "BRANCH_CONTROL_REJECT":
        return workflowService.executeBranchControlReject(finding, { ...base, reason: "" }, user);
      case "BRANCH_LEADER_APPROVE":
        return workflowService.executeBranchLeaderApprove(finding, base, user);
      case "BRANCH_LEADER_REJECT":
        return workflowService.executeBranchLeaderReject(finding, { ...base, reason: "" }, user);
      case "INTERNAL_WAIVE":
        return workflowService.executeInternalWaive(finding, { ...base, decisionNumber: "" }, user);
      case "INTERNAL_REJECT":
        return workflowService.executeInternalReject(finding, { ...base, reason: "" }, user);
      default:
        return void 0;
    }
  } catch (error) {
    if (error instanceof HttpProblem || error instanceof WorkflowError) return void 0;
    throw error;
  }
}
function outcome(before, after, command, user, history) {
  const event = {
    id: "evt-preview",
    findingId: before.id,
    command,
    fromStatus: before.workflowStatus,
    toStatus: after.workflowStatus,
    actorUserId: user.id,
    actorName: user.fullName,
    actorRole: user.primaryRole,
    createdAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  const shown = withAllowedActions(after, user);
  return {
    finding: Object.fromEntries(OUTCOME_FIELDS.flatMap((field) => shown[field] === void 0 ? [] : [[field, shown[field]]])),
    route: buildFindingApprovalRoute(after, [...history, event]),
    can: flags(after, user)
  };
}
function blockFor(finding, user, history) {
  const submitOptions = submitRouteOptionsFor(finding, user);
  const nextApprovers = nextApproversFor(finding, user);
  const actions = {};
  const add = (key, command, selections) => {
    const after = applied(finding, command, user, selections);
    if (after) actions[key] = outcome(finding, after, command, user, history);
  };
  for (const command of workflowService.allowedCommands(finding, user)) {
    add(command, command);
    if (command !== "SUBMIT_BRANCH") continue;
    const configured = configuredWorkflowTypeOf(finding);
    const steps = [...submitOptions.steps, ...submitOptions.addableSteps];
    const pick = (stage, taken) => {
      const step = steps.find((entry) => entry.stage === stage);
      return step && [step.suggestedUserId, ...step.options.map((option) => option.id)].find((id) => id && id !== taken);
    };
    const controller = pick("BRANCH_CONTROLLER");
    const leader = pick("BRANCH_LEADER", controller);
    if (controller && configured === "ONE_TIER") add("SUBMIT_BRANCH+TWO_TIER", command, { BRANCH_CONTROLLER: controller });
    if (leader && configured !== "THREE_TIER") add("SUBMIT_BRANCH+THREE_TIER", command, { BRANCH_CONTROLLER: controller, BRANCH_LEADER: leader });
  }
  return {
    actions,
    can: flags(finding, user),
    ...submitOptions.steps.length || submitOptions.addableSteps.length ? { submitOptions } : {},
    ...nextApprovers.stage ? { nextApprovers } : {}
  };
}
function offlineBlockFor(finding, user) {
  const history = appState.workflowEvents.filter((event) => event.findingId === finding.id);
  const block = blockFor(finding, user, history);
  if (block.can.setSpecialCase) {
    const flipped = { ...finding, isSpecialCase: !finding.isSpecialCase };
    block.toggled = { ...blockFor(flipped, user, history), route: buildFindingApprovalRoute(flipped, history) };
  }
  return block;
}
var OUTCOME_FIELDS;
var init_offline_preview = __esm({
  async "server/src/routes/offline-preview.ts"() {
    "use strict";
    init_state();
    init_finding_support();
    init_problem();
    init_workflow_service();
    await init_findings2();
    OUTCOME_FIELDS = [
      "workflowStatus",
      "slaStatus",
      "allowedActions",
      "approvalRoute",
      "routeWorkflowType",
      "rejectedFromStage",
      "rejectionReason",
      "rejectedByUserName",
      "rejectedAt"
    ];
  }
});

// server/src/routes/offline-reports.ts
function offlineReportsBlock(user, scoped) {
  const used = new Set(scoped.map((finding) => finding.campaignId));
  return {
    configuration: normalizedReportCatalogConfiguration(),
    operators: REPORT_OPERATOR_CATALOG,
    labels: { workflowStatus: workflowStatusLabels, slaStatus: slaStatusLabels, businessLine: businessLineLabels, riskLevel: riskLevelLabels },
    // Chỉ chuyên đề có hồ sơ trong phạm vi: đủ để đặt nhãn, không lộ thêm chuyên đề khác.
    campaigns: appState.auditCampaigns.filter((campaign) => used.has(campaign.id)).map(({ id, code, name, decisionNo }) => ({ id, code, name, decisionNo })),
    definitions: appState.reportDefinitions.filter((definition) => canAccessReportDefinition(user, definition)),
    dashboards: dashboardsFor(user),
    maxExportRows: REPORT_EXPORT_MAX_ROWS,
    generatedBy: user.fullName,
    scope: describeUserScope(user)
  };
}
var init_offline_reports = __esm({
  "server/src/routes/offline-reports.ts"() {
    "use strict";
    init_contracts();
    init_report_channels();
    init_report_engine();
    init_state();
  }
});

// server/src/routes/sync.ts
function blankRoutes() {
  return Object.fromEntries(appState.reportChannels.filter((channel) => channel.isActive).map((channel) => [
    channel.id,
    buildFindingApprovalRoute({ id: "", channelId: channel.id, channelVersionId: channel.currentVersionId, workflowStatus: "PENDING" }, [])
  ]));
}
function registerSyncRoutes(app2) {
  app2.get("/api/v1/sync/snapshot", async (req) => {
    const user = getCurrentUser(req);
    const { after, limit } = SyncSnapshotQuerySchema.parse(req.query);
    const scoped = await readScopedFindingsForAnalytics(user);
    const ranked = scoped.map((finding, rank) => ({ finding, rank })).sort((left, right) => left.finding.id < right.finding.id ? -1 : 1);
    const head = after ? {} : {
      me: { user },
      bootstrap: await bootstrapFor(user),
      catalog: hasAppCapability(user.roles, "CONFIGURE_CATALOG") ? adminCatalog() : void 0,
      reports: offlineReportsBlock(user, scoped),
      blankRoutes: blankRoutes()
    };
    let bytes = Buffer.byteLength(JSON.stringify(head));
    const items = [];
    let last = "";
    let next = null;
    for (const { finding, rank } of ranked) {
      if (after && finding.id <= after) continue;
      const current = findingStore.get(finding.id) ?? finding;
      const item = { rank, detail: findingDetailFor(current, user), approvalRoute: buildFindingApprovalRoute(current), offline: offlineBlockFor(current, user) };
      const size = Buffer.byteLength(JSON.stringify(item));
      if (items.length && (items.length === limit || bytes + size > PAGE_BYTES)) {
        next = last;
        break;
      }
      items.push(item);
      bytes += size;
      last = finding.id;
    }
    return { schema: 1, takenAt: (/* @__PURE__ */ new Date()).toISOString(), total: scoped.length, items, next, ...head };
  });
}
var PAGE_BYTES;
var init_sync = __esm({
  async "server/src/routes/sync.ts"() {
    "use strict";
    init_contracts();
    init_access();
    await init_dashboard_summary();
    init_finding_store();
    init_finding_support();
    init_state();
    init_admin_catalog();
    await init_dashboards2();
    await init_findings2();
    await init_offline_preview();
    init_offline_reports();
    PAGE_BYTES = 3e6;
  }
});

// server/src/state/runtime-request-lock.ts
function shouldHydrateRuntimeStatePerRequest(env, requestPath, method = "GET", context = {}) {
  if (env.DATA_STORE_MODE !== "postgres") return false;
  if (!readMethods.has(method.toUpperCase())) return false;
  if (nonHydratedPaths.has(requestPath.split("?")[0])) return false;
  if (context.requiresAuth !== false && context.carriesCredentials === false) return false;
  return true;
}
function requestCarriesCredentials(env, headers) {
  if (env.NODE_ENV === "test" && env.ALLOW_TEST_USER_HEADER !== "false" && headerText(headers["x-user-id"])) {
    return true;
  }
  const cookie = headerText(headers.cookie);
  if (env.AUTH_MODE === "supabase") {
    return hasCookie(cookie, SUPABASE_ACCESS_COOKIE) || headerText(headers.authorization).startsWith("Bearer ");
  }
  return hasCookie(cookie, SESSION_COOKIE);
}
function withTimeout(task, timeoutMs, message) {
  let timer;
  const expiry = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    unrefTimer(timer);
  });
  task.catch(() => void 0);
  return Promise.race([task, expiry]).finally(() => clearTimeout(timer));
}
var livenessPaths, nonHydratedPaths, readMethods, SESSION_COOKIE, SUPABASE_ACCESS_COOKIE, headerText, hasCookie, DEFAULT_GATE_TIMEOUT_MS, HYDRATION_TIMEOUT_MESSAGE, unrefTimer, RuntimeStateGate;
var init_runtime_request_lock = __esm({
  "server/src/state/runtime-request-lock.ts"() {
    "use strict";
    livenessPaths = /* @__PURE__ */ new Set(["/api/v1/health", "/api/v1/ready"]);
    nonHydratedPaths = /* @__PURE__ */ new Set([
      ...livenessPaths,
      "/api/v1/internal/sla/run",
      "/api/v1/internal/outbox/run"
    ]);
    readMethods = /* @__PURE__ */ new Set(["GET", "HEAD"]);
    SESSION_COOKIE = "audit_bgs_session";
    SUPABASE_ACCESS_COOKIE = "audit_bgs_supabase_access";
    headerText = (value) => typeof value === "string" ? value : Array.isArray(value) ? value[0] ?? "" : "";
    hasCookie = (cookieHeader, name) => {
      for (const part of cookieHeader.split(";")) {
        const separator = part.indexOf("=");
        if (separator < 0) continue;
        if (part.slice(0, separator).trim() !== name) continue;
        if (part.slice(separator + 1).trim().length > 0) return true;
      }
      return false;
    };
    DEFAULT_GATE_TIMEOUT_MS = 3e4;
    HYDRATION_TIMEOUT_MESSAGE = "RUNTIME_STATE_HYDRATION_TIMEOUT: kh\xF4ng \u0111\u1ECDc \u0111\u01B0\u1EE3c snapshot trong th\u1EDDi gian cho ph\xE9p.";
    unrefTimer = (timer) => {
      timer.unref?.();
    };
    RuntimeStateGate = class {
      hydrate;
      timeoutMs;
      inFlight = 0;
      drained;
      resolveDrained;
      hydration;
      constructor(options) {
        this.hydrate = options.hydrate;
        this.timeoutMs = options.timeoutMs ?? DEFAULT_GATE_TIMEOUT_MS;
      }
      /** Số request đang chạy sau cổng. Dùng để khẳng định trong test rằng cổng không rò suất nào. */
      get activeRequests() {
        return this.inFlight;
      }
      /**
       * Chờ state được dựng lại (nối vào lần đang chạy nếu có), rồi ghi danh là một request đang chạy.
       * Trả về hàm nhả suất; gọi bao nhiêu lần cũng chỉ tính một.
       */
      async enter() {
        await (this.hydration ?? this.beginHydration());
        return this.beginRequest();
      }
      beginHydration() {
        const run = (async () => {
          await this.drain();
          await withTimeout(this.hydrate(), this.timeoutMs, HYDRATION_TIMEOUT_MESSAGE);
        })();
        this.hydration = run;
        void run.catch(() => void 0).then(() => {
          if (this.hydration === run) this.hydration = void 0;
        });
        return run;
      }
      drain() {
        if (this.inFlight === 0) return Promise.resolve();
        if (!this.drained) {
          this.drained = new Promise((resolve) => {
            this.resolveDrained = resolve;
          });
        }
        return this.drained;
      }
      beginRequest() {
        this.inFlight += 1;
        let released = false;
        const finish = () => {
          if (released) return;
          released = true;
          clearTimeout(watchdog);
          this.inFlight -= 1;
          if (this.inFlight > 0) return;
          const resolve = this.resolveDrained;
          this.drained = void 0;
          this.resolveDrained = void 0;
          resolve?.();
        };
        const watchdog = setTimeout(finish, this.timeoutMs);
        unrefTimer(watchdog);
        return finish;
      }
    };
  }
});

// server/src/runtime/hooks.ts
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
function registerRequestPipeline(app2, publicPaths2) {
  app2.register(cors, { origin: allowedOrigins, credentials: true });
  app2.addHook("onRequest", async (request) => {
    requestStartedAt.set(request.id, Date.now());
  });
  app2.addHook("onSend", async (request, reply) => {
    reply.header("X-Request-Id", request.id);
    reply.header("Content-Security-Policy", API_CONTENT_SECURITY_POLICY);
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("X-Frame-Options", "DENY");
    reply.header("Referrer-Policy", "no-referrer");
    reply.header("Cross-Origin-Opener-Policy", "same-origin");
    reply.header("Cross-Origin-Resource-Policy", "same-origin");
    reply.header("Permissions-Policy", "geolocation=(), microphone=(), camera=(), payment=()");
    reply.header("Cache-Control", "no-store");
    if (process.env.NODE_ENV === "production") {
      reply.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }
  });
  app2.register(multipart, { limits: { fileSize: 25 * 1024 * 1024 } });
  app2.addHook("preHandler", async (request) => {
    assertTrustedOriginForCookieWrite(request);
    const requestPath = request.url.split("?")[0];
    if (publicPaths2.has(requestPath) || isEvidenceScanCallbackPath(requestPath)) return;
    if (process.env.AUTH_MODE === "supabase") {
      const accessToken = supabaseAccessToken(request);
      const authUser = accessToken && supabaseAuthAdapter ? await supabaseAuthAdapter.verifyAccessToken(accessToken) : null;
      const sessionUser = authUser ? appState.appUsers.find((item) => item.isActive && (item.authUserId === authUser.id || item.email.toLocaleLowerCase("en-US") === authUser.email?.toLocaleLowerCase("en-US"))) : void 0;
      if (!sessionUser) throw new HttpProblem(401, "AUTH_REQUIRED", "Ch\u01B0a x\xE1c th\u1EF1c", "Vui l\xF2ng \u0111\u0103ng nh\u1EADp \u0111\u1EC3 ti\u1EBFp t\u1EE5c.");
      requestUsers.set(request, sessionUser);
      return;
    }
    const allowTestUserHeader = process.env.NODE_ENV === "test" && process.env.ALLOW_TEST_USER_HEADER !== "false";
    let user;
    if (allowTestUserHeader && request.headers["x-user-id"]) {
      user = resolveLocalUser(request.headers["x-user-id"], appState.appUsers);
    } else {
      const session = await resolveRequestSession(request);
      const sessionUser = session ? appState.appUsers.find((item) => item.id === session.userId && item.isActive) : void 0;
      if (!sessionUser) {
        throw new HttpProblem(401, "AUTH_REQUIRED", "Ch\u01B0a x\xE1c th\u1EF1c", "Vui l\xF2ng \u0111\u0103ng nh\u1EADp \u0111\u1EC3 ti\u1EBFp t\u1EE5c.");
      }
      user = sessionUser;
    }
    requestUsers.set(request, user);
  });
  app2.setErrorHandler((error, request, reply) => {
    const problem = normalizeProblem(error);
    if (problem.status >= 500) request.log.error(error);
    return sendProblem(reply, problem, request);
  });
}
function registerIdempotencyReleaseHook(app2) {
  app2.addHook("onError", async (request) => {
    const context = idempotencyRequests.get(request);
    if (!context?.claimed) return;
    context.claimed = false;
    try {
      await idempotencyStore.release(context.cacheKey, context.requestHash, context.claimToken);
    } catch (error) {
      request.log.error({ err: error }, "Kh\xF4ng th\u1EC3 gi\u1EA3i ph\xF3ng Idempotency-Key sau khi request l\u1ED7i.");
    }
  });
}
function registerRuntimeStateHooks(app2, publicPaths2) {
  const runtimeStateGate = new RuntimeStateGate({
    hydrate: async () => {
      const latest = stateRepository instanceof PostgresStateRepository ? await stateRepository.loadIfChanged() : await stateRepository.load(currentLocalState());
      if (!latest) return;
      restoreDurableLocalState(latest);
      if (findingsStorage === "records") {
        await refreshFindingsFromRecords(stateRepository instanceof PostgresStateRepository ? stateRepository.currentVersion() : void 0);
      }
      if (workflowEventLedger) appState.workflowEvents = await workflowEventLedger.loadAll();
      if (securityEventLedger) appState.securityEvents = await securityEventLedger.loadRecent(SECURITY_EVENT_RETENTION);
      durableState.hydrate(persistedLocalState());
    }
  });
  app2.addHook("onRequest", async (request) => {
    const hydrationNeeded = shouldHydrateRuntimeStatePerRequest(process.env, request.url, request.method, {
      requiresAuth: !publicPaths2.has(request.url.split("?")[0]),
      carriesCredentials: requestCarriesCredentials(process.env, request.headers)
    });
    if (!hydrationNeeded) return;
    const release = await runtimeStateGate.enter();
    runtimeRequestReleases.set(request, release);
    request.raw.on("close", () => releaseRuntimeRequest(request));
    if (request.raw.destroyed) releaseRuntimeRequest(request);
  });
  app2.addHook("onResponse", async (request, reply) => {
    recordRequestMeasurement(request, reply.statusCode);
    releaseRuntimeRequest(request);
  });
  app2.addHook("onError", async (request) => {
    requestStartedAt.delete(request.id);
    releaseRuntimeRequest(request);
  });
}
var isEvidenceScanCallbackPath;
var init_hooks = __esm({
  async "server/src/runtime/hooks.ts"() {
    "use strict";
    init_postgres_state();
    init_runtime_request_lock();
    init_problem();
    init_access_control();
    init_state();
    init_access();
    await init_repositories();
    init_auth_session();
    init_auth_cookies();
    await init_ledgers();
    await init_finding_storage();
    await init_persistence();
    await init_idempotency();
    init_request_security();
    isEvidenceScanCallbackPath = (path7) => /^\/api\/v1\/internal\/evidence-scans\/[^/]+\/complete$/.test(path7);
  }
});

// server/src/runtime/offline-action-log.ts
function registerOfflineActionLog(app2) {
  app2.addHook("onSend", async (request, reply, payload) => {
    const clickedAt = request.headers[HEADER];
    if (request.method === "GET" || reply.statusCode >= 300) return payload;
    if (typeof clickedAt !== "string" || !INSTANT.test(clickedAt) || Number.isNaN(Date.parse(clickedAt))) return payload;
    const user = requestUsers.get(request);
    if (!user) return payload;
    try {
      recordUserSecurityEvent(request, user, {
        type: "OFFLINE_ACTION_SYNCED",
        outcome: "SUCCESS",
        subject: request.url.split("?")[0],
        detail: `L\xE0m tr\xEAn m\xE1y l\xFAc ${formatDateTime(clickedAt)}, web nh\u1EADn l\xFAc ${formatDateTime(/* @__PURE__ */ new Date())}.`
      });
      await flushSecurityEvents();
    } catch (error) {
      request.log.error({ err: error }, "Kh\xF4ng ghi \u0111\u01B0\u1EE3c gi\u1EDD b\u1EA5m tr\xEAn m\xE1y v\xE0o nh\u1EADt k\xFD.");
    }
    return payload;
  });
}
var HEADER, INSTANT;
var init_offline_action_log = __esm({
  async "server/src/runtime/offline-action-log.ts"() {
    "use strict";
    init_date_format();
    init_access();
    await init_persistence();
    HEADER = "x-client-action-at";
    INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
  }
});

// server/src/security/session-backend.ts
import { randomBytes as randomBytes4 } from "node:crypto";
var SnapshotSessionBackend, DAY_MS2, TableSessionBackend;
var init_session_backend = __esm({
  "server/src/security/session-backend.ts"() {
    "use strict";
    init_session_store();
    SnapshotSessionBackend = class {
      constructor(store, onChange = () => void 0) {
        this.store = store;
        this.onChange = onChange;
      }
      async create(userId) {
        const created = this.store().create(userId);
        this.onChange(this.store().records());
        return created;
      }
      async resolve(token) {
        return this.store().resolve(token);
      }
      async revoke(token) {
        const revoked = this.store().revoke(token);
        this.onChange(this.store().records());
        return revoked;
      }
      async markStepUp(token) {
        const marked = this.store().markStepUp(token);
        this.onChange(this.store().records());
        return marked;
      }
      async revokeAllForUser(userId) {
        const revoked = this.store().revokeAllForUser(userId);
        this.onChange(this.store().records());
        return revoked;
      }
    };
    DAY_MS2 = 24 * 60 * 60 * 1e3;
    TableSessionBackend = class {
      constructor(sessions, options = {}) {
        this.sessions = sessions;
        this.now = options.now ?? (() => /* @__PURE__ */ new Date());
        this.ttlMs = options.ttlMs ?? 8 * 60 * 60 * 1e3;
        this.idleMs = options.idleMs ?? 0;
        this.touchAfterMs = options.touchAfterMs ?? 2 * 60 * 1e3;
      }
      now;
      ttlMs;
      idleMs;
      touchAfterMs;
      async create(userId) {
        const createdAt = this.now();
        await this.sessions.purge(new Date(createdAt.getTime() - DAY_MS2).toISOString());
        const token = randomBytes4(32).toString("hex");
        const record = {
          id: `session-${randomBytes4(16).toString("hex")}`,
          userId,
          tokenDigest: sessionTokenDigest(token),
          createdAt: createdAt.toISOString(),
          lastSeenAt: createdAt.toISOString(),
          expiresAt: new Date(createdAt.getTime() + this.ttlMs).toISOString()
        };
        await this.sessions.insert(record);
        return { token, record };
      }
      async resolve(token) {
        if (!token) return void 0;
        const record = await this.sessions.findActiveByDigest(sessionTokenDigest(token));
        if (!record) return void 0;
        const nowMs = this.now().getTime();
        if (Date.parse(record.expiresAt) <= nowMs) return void 0;
        const idleFor = nowMs - Date.parse(record.lastSeenAt);
        if (this.idleMs > 0 && idleFor > this.idleMs) {
          await this.sessions.revokeById(record.id, new Date(nowMs).toISOString());
          return void 0;
        }
        if (idleFor > this.touchAfterMs) {
          const seenAt = new Date(nowMs).toISOString();
          await this.sessions.touch(record.id, seenAt);
          return { ...record, lastSeenAt: seenAt };
        }
        return record;
      }
      revoke(token) {
        return token ? this.sessions.revokeByDigest(sessionTokenDigest(token), this.now().toISOString()) : Promise.resolve(false);
      }
      markStepUp(token) {
        return token ? this.sessions.markStepUp(sessionTokenDigest(token), this.now().toISOString()) : Promise.resolve(false);
      }
      revokeAllForUser(userId) {
        return this.sessions.revokeAllForUser(userId, this.now().toISOString());
      }
    };
  }
});

// server/src/runtime/startup-backfill.ts
import crypto29 from "node:crypto";
function ensureHeadOfficeOrgUnit(units) {
  return units.some((unit) => unit.type === "HEAD_OFFICE") ? units : [createHeadOfficeOrgUnit(), ...units];
}
function backfillUserCoPlusIdentity() {
  let changed = false;
  const seedById = new Map(seedUserDirectory.map((user) => [user.id, user]));
  appState.appUsers = appState.appUsers.map((user) => {
    const seed = seedById.get(user.id);
    const next = seed ? { ...user, username: seed.username, fullName: seed.fullName, email: seed.email, googleWorkspaceEmail: seed.googleWorkspaceEmail, coplusRole: seed.coplusRole } : { ...user, coplusRole: user.coplusRole ?? inferCoPlusRole(user.roles) };
    if (JSON.stringify(next) === JSON.stringify(user)) return user;
    changed = true;
    return next;
  });
  return changed;
}
function backfillChannelFormTemplates() {
  let changed = false;
  const starterChannelIds = /* @__PURE__ */ new Set();
  appState.reportChannels = appState.reportChannels.map((channel) => {
    const starter = STARTER_FORM_TEMPLATES[channel.code.toUpperCase()];
    if (!starter) return channel;
    starterChannelIds.add(channel.id);
    const hasTemplate = (channel.schemaConfig?.formTemplate?.blocks.length ?? 0) > 0 || (channel.schemaConfig?.fields.length ?? 0) > 0;
    if (hasTemplate) return channel;
    changed = true;
    return { ...channel, schemaConfig: structuredClone(starter) };
  });
  appState.reportChannelVersions = appState.reportChannelVersions.map((version) => {
    if (!starterChannelIds.has(version.channelId)) return version;
    if ((version.snapshot.schemaConfig?.formTemplate?.blocks.length ?? 0) > 0) return version;
    const channel = appState.reportChannels.find((item) => item.id === version.channelId);
    if (!channel?.schemaConfig?.formTemplate) return version;
    changed = true;
    return { ...version, snapshot: { ...version.snapshot, schemaConfig: structuredClone(channel.schemaConfig) } };
  });
  return changed;
}
function backfillFindingProvenance() {
  let changed = false;
  appState.findings = appState.findings.map((finding) => {
    const campaignId = finding.campaignId ?? "campaign-regular-2026";
    const inspectionTeamCode = finding.inspectionTeamCode ?? appState.auditCampaigns.find((campaign) => campaign.id === campaignId)?.code;
    const businessLine = finding.businessLine ?? (finding.errorCode.toUpperCase().startsWith("TD") ? "TIN_DUNG" : void 0);
    if (campaignId === finding.campaignId && inspectionTeamCode === finding.inspectionTeamCode && businessLine === finding.businessLine) return finding;
    changed = true;
    return { ...finding, campaignId, inspectionTeamCode, businessLine };
  });
  return changed;
}
function backfillFindingSpecialCase() {
  let changed = false;
  appState.findings = appState.findings.map((finding) => {
    const normalized = normalizeFindingSpecialCase(finding);
    if (normalized !== finding) changed = true;
    return normalized;
  });
  return changed;
}
function synchronizeUserDirectoryModel() {
  const now = (/* @__PURE__ */ new Date()).toISOString();
  let changed = false;
  const baselineTeams = [
    {
      id: "org-team-credit-audit",
      code: "TEAM_CREDIT_AUDIT_01",
      name: "Nh\xF3m Ki\u1EC3m to\xE1n T\xEDn d\u1EE5ng 01",
      type: "INTERNAL_TEAM",
      parentId: "org-ho",
      leaderUserId: "user-internal-supervisor",
      leaderName: "Tr\u1EA7n L\xE3nh \u0110\u1EA1o (Gi\xE1m \u0110\u1ED1c Ban Ki\u1EC3m To\xE1n)",
      isActive: true,
      createdAt: now,
      updatedAt: now
    },
    {
      id: "org-team-compliance",
      code: "TEAM_COMPLIANCE_01",
      name: "Nh\xF3m Gi\xE1m s\xE1t Tu\xE2n th\u1EE7 01",
      type: "INTERNAL_TEAM",
      parentId: "org-ho",
      isActive: true,
      createdAt: now,
      updatedAt: now
    }
  ];
  for (const team of baselineTeams) {
    if (!appState.orgUnits.some((unit) => unit.id === team.id || unit.code === team.code)) {
      appState.orgUnits.push(team);
      changed = true;
    }
  }
  const creditTeam = appState.orgUnits.find((unit) => unit.id === "org-team-credit-audit");
  for (const user of appState.appUsers) {
    const credential = appState.credentialDirectory.find((item) => item.userId === user.id);
    if (credential && user.username !== credential.username) {
      user.username = credential.username;
      changed = true;
    }
    if (!user.googleWorkspaceEmail && user.email) {
      user.googleWorkspaceEmail = user.email;
      changed = true;
    }
    if (creditTeam && user.id === "user-internal-supervisor" && !user.internalTeamId) {
      Object.assign(user, {
        orgUnitId: creditTeam.id,
        internalTeamId: creditTeam.id,
        internalTeamName: creditTeam.name,
        teamRole: "LEAD"
      });
      changed = true;
    }
    if (creditTeam && user.id === "user-internal-officer" && !user.internalTeamId) {
      Object.assign(user, {
        orgUnitId: creditTeam.id,
        internalTeamId: creditTeam.id,
        internalTeamName: creditTeam.name,
        teamRole: "MEMBER"
      });
      changed = true;
    }
    if (user.portal === "BRANCH" && user.branchCode) {
      const branch = appState.orgUnits.find((unit) => unit.type === "BRANCH" && unit.code === user.branchCode);
      const cluster = branch ? appState.orgUnits.find((unit) => unit.type === "CLUSTER" && unit.id === branch.parentId) : void 0;
      const department = branch ? appState.orgUnits.find((unit) => unit.type === "DEPARTMENT" && unit.parentId === branch.id && unit.name === user.department) : void 0;
      if (branch && cluster && (user.branchName !== branch.name || user.clusterName !== cluster.name || department && user.orgUnitId !== department.id)) {
        user.branchName = branch.name;
        user.clusterName = cluster.name;
        user.orgUnitId = department?.id ?? branch.id;
        user.scopes = [{
          scopeType: branchScopeTypeForRole(user.primaryRole),
          orgUnitId: branch.id,
          orgUnitCode: branch.code,
          clusterName: cluster.name,
          branchName: branch.name,
          departmentName: department?.name ?? user.department
        }];
        changed = true;
      }
    }
  }
  return changed;
}
async function bootstrapAdministratorFromEnvironment() {
  const username = process.env.BOOTSTRAP_ADMIN_USERNAME?.trim().toLocaleLowerCase("vi-VN");
  const passwordHash = process.env.BOOTSTRAP_ADMIN_PASSWORD_HASH?.trim();
  if (!username || !passwordHash) return false;
  const existing = appState.appUsers.find((user) => user.username.toLocaleLowerCase("vi-VN") === username);
  if (existing) {
    const registered = appState.credentialDirectory.find((item) => item.userId === existing.id);
    if (registered) registered.passwordHash = passwordHash;
    else appState.credentialDirectory.push({ userId: existing.id, username, passwordHash });
    return false;
  }
  const admin = {
    id: `user-${crypto29.randomUUID()}`,
    username,
    email: process.env.BOOTSTRAP_ADMIN_EMAIL?.trim() || `${username}@localhost`,
    fullName: process.env.BOOTSTRAP_ADMIN_FULLNAME?.trim() || "Qu\u1EA3n tr\u1ECB h\u1EC7 th\u1ED1ng",
    portal: "INTERNAL",
    roles: ["ADMIN"],
    primaryRole: "ADMIN",
    coplusRole: "ADMIN_HT",
    isActive: true,
    scopes: [{ scopeType: "ALL" }]
  };
  appState.appUsers.push(admin);
  appState.credentialDirectory.push({ userId: admin.id, username, passwordHash });
  app.log.info({ username }, "\u0110\xE3 t\u1EA1o t\xE0i kho\u1EA3n qu\u1EA3n tr\u1ECB kh\u1EDFi t\u1EA1o t\u1EEB bi\u1EBFn m\xF4i tr\u01B0\u1EDDng");
  return true;
}
var seedUserDirectory, DEMO_SEED_IDS, STARTER_FORM_TEMPLATES;
var init_startup_backfill = __esm({
  "server/src/runtime/startup-backfill.ts"() {
    "use strict";
    init_contracts();
    init_state();
    init_finding_support();
    init_access_control();
    init_app_instance();
    seedUserDirectory = appState.appUsers.map((user) => structuredClone(user));
    DEMO_SEED_IDS = {
      users: appState.appUsers.map((user) => user.id),
      orgUnits: appState.orgUnits.map((unit) => unit.id),
      campaigns: appState.auditCampaigns.map((campaign) => campaign.id),
      findings: appState.findings.map((finding) => finding.id)
    };
    STARTER_FORM_TEMPLATES = {
      COMPLIANCE_AML: {
        tableName: "compliance_aml",
        excelHeaderRowIndex: 1,
        dataStartRowIndex: 2,
        fields: [
          { fieldKey: "ma_giao_dich", label: "M\xE3 giao d\u1ECBch", dataType: "string", isRequired: true, excelHeaderAliases: ["M\xE3 giao d\u1ECBch"], displayOrder: 1, showInTableGrid: true },
          { fieldKey: "loai_canh_bao", label: "Lo\u1EA1i c\u1EA3nh b\xE1o", dataType: "select", isRequired: true, excelHeaderAliases: ["Lo\u1EA1i c\u1EA3nh b\xE1o"], displayOrder: 2, showInTableGrid: true, dropdownOptions: [
            { label: "Giao d\u1ECBch \u0111\xE1ng ng\u1EDD", value: "giao_dich_dang_ngo" },
            { label: "V\u01B0\u1EE3t ng\u01B0\u1EE1ng b\xE1o c\xE1o", value: "vuot_nguong_bao_cao" },
            { label: "Tr\xF9ng danh s\xE1ch c\u1EA5m v\u1EADn", value: "trung_danh_sach_cam_van" }
          ] },
          { fieldKey: "ngay_canh_bao", label: "Ng\xE0y c\u1EA3nh b\xE1o", dataType: "date", isRequired: false, excelHeaderAliases: ["Ng\xE0y c\u1EA3nh b\xE1o"], displayOrder: 3, showInTableGrid: true },
          { fieldKey: "gia_tri_giao_dich", label: "Gi\xE1 tr\u1ECB giao d\u1ECBch (tri\u1EC7u \u0111\u1ED3ng)", dataType: "currency", isRequired: false, excelHeaderAliases: ["Gi\xE1 tr\u1ECB giao d\u1ECBch"], displayOrder: 4, showInTableGrid: true },
          { fieldKey: "ket_luan_ra_soat", label: "K\u1EBFt lu\u1EADn r\xE0 so\xE1t", dataType: "textarea", isRequired: false, excelHeaderAliases: ["K\u1EBFt lu\u1EADn r\xE0 so\xE1t"], displayOrder: 5, showInTableGrid: false }
        ],
        formTemplate: {
          name: "M\u1EABu r\xE0 so\xE1t c\u1EA3nh b\xE1o AML",
          source: "MANUAL",
          presentationMode: "CASE_REVIEW",
          allowEvidenceAttachments: true,
          blocks: [
            { id: "aml_section_1", type: "SECTION", title: "N\u1ED8I DUNG R\xC0 SO\xC1T", width: "FULL" },
            { id: "aml_sub_1", type: "SUBSECTION", title: "Th\xF4ng tin c\u1EA3nh b\xE1o", width: "FULL" },
            { id: "aml_f_1", type: "FIELD", fieldKey: "ma_giao_dich", width: "THIRD" },
            { id: "aml_f_2", type: "FIELD", fieldKey: "loai_canh_bao", width: "THIRD" },
            { id: "aml_f_3", type: "FIELD", fieldKey: "ngay_canh_bao", width: "THIRD" },
            { id: "aml_f_4", type: "FIELD", fieldKey: "gia_tri_giao_dich", width: "THIRD" },
            { id: "aml_sub_2", type: "SUBSECTION", title: "K\u1EBFt lu\u1EADn", width: "FULL" },
            { id: "aml_f_5", type: "FIELD", fieldKey: "ket_luan_ra_soat", width: "FULL" }
          ]
        }
      },
      OPERATIONAL_RISK: {
        tableName: "operational_risk",
        excelHeaderRowIndex: 1,
        dataStartRowIndex: 2,
        fields: [
          { fieldKey: "su_kien_rui_ro", label: "S\u1EF1 ki\u1EC7n r\u1EE7i ro", dataType: "string", isRequired: true, excelHeaderAliases: ["S\u1EF1 ki\u1EC7n r\u1EE7i ro"], displayOrder: 1, showInTableGrid: true },
          { fieldKey: "bo_phan_phat_sinh", label: "B\u1ED9 ph\u1EADn ph\xE1t sinh", dataType: "string", isRequired: false, excelHeaderAliases: ["B\u1ED9 ph\u1EADn ph\xE1t sinh"], displayOrder: 2, showInTableGrid: true },
          { fieldKey: "ngay_phat_sinh", label: "Ng\xE0y ph\xE1t sinh", dataType: "date", isRequired: false, excelHeaderAliases: ["Ng\xE0y ph\xE1t sinh"], displayOrder: 3, showInTableGrid: true },
          { fieldKey: "ton_that_uoc_tinh", label: "T\u1ED5n th\u1EA5t \u01B0\u1EDBc t\xEDnh (tri\u1EC7u \u0111\u1ED3ng)", dataType: "currency", isRequired: false, excelHeaderAliases: ["T\u1ED5n th\u1EA5t \u01B0\u1EDBc t\xEDnh"], displayOrder: 4, showInTableGrid: true },
          { fieldKey: "bien_phap_xu_ly", label: "Bi\u1EC7n ph\xE1p x\u1EED l\xFD", dataType: "string", isRequired: false, excelHeaderAliases: ["Bi\u1EC7n ph\xE1p x\u1EED l\xFD"], displayOrder: 5, showInTableGrid: true }
        ],
        formTemplate: {
          name: "B\u1EA3ng ghi nh\u1EADn s\u1EF1 v\u1EE5 r\u1EE7i ro v\u1EADn h\xE0nh",
          source: "MANUAL",
          presentationMode: "EXCEL_GRID",
          allowEvidenceAttachments: false,
          blocks: [
            { id: "opr_section_1", type: "SECTION", title: "S\u1EF0 V\u1EE4 R\u1EE6I RO V\u1EACN H\xC0NH", width: "FULL" },
            { id: "opr_f_1", type: "FIELD", fieldKey: "su_kien_rui_ro", width: "THIRD" },
            { id: "opr_f_2", type: "FIELD", fieldKey: "bo_phan_phat_sinh", width: "THIRD" },
            { id: "opr_f_3", type: "FIELD", fieldKey: "ngay_phat_sinh", width: "THIRD" },
            { id: "opr_f_4", type: "FIELD", fieldKey: "ton_that_uoc_tinh", width: "THIRD" },
            { id: "opr_f_5", type: "FIELD", fieldKey: "bien_phap_xu_ly", width: "THIRD" }
          ]
        }
      }
    };
  }
});

// server/src/runtime/startup-state.ts
async function recoverStartupStateMergeConflict(error) {
  const latest = await stateRepository.load(currentLocalState());
  const latestWorkflowEvents = workflowEventLedger ? await workflowEventLedger.loadAll() : void 0;
  const latestSecurityEvents = securityEventLedger ? await securityEventLedger.loadRecent(SECURITY_EVENT_RETENTION) : void 0;
  restoreDurableLocalState(latest, latestWorkflowEvents);
  if (findingsStorage === "records") {
    await loadFindingsFromRecords(stateRepository instanceof PostgresStateRepository ? stateRepository.currentVersion() : void 0);
  }
  if (latestSecurityEvents) appState.securityEvents = latestSecurityEvents;
  appState.repositoryHydrationBaseline = void 0;
  durableState.hydrate(persistedLocalState());
  app.log.warn(
    { conflictPath: error.conflictPath },
    "B\u1ECF qua xung \u0111\u1ED9t state trong backfill cold start; \u0111\xE3 n\u1EA1p l\u1EA1i snapshot m\u1EDBi nh\u1EA5t."
  );
}
async function persistStartupCompatibilityState() {
  try {
    await persistLocalState();
  } catch (error) {
    if (!(error instanceof StateMergeConflictError)) throw error;
    await recoverStartupStateMergeConflict(error);
  }
}
var init_startup_state = __esm({
  async "server/src/runtime/startup-state.ts"() {
    "use strict";
    init_three_way_state_merge();
    await init_repositories();
    await init_persistence();
    await init_ledgers();
    await init_finding_storage();
    init_postgres_state();
    init_state();
    init_app_instance();
  }
});

// server/src/runtime/bootstrap.ts
function prepareRuntimeState() {
  if (!DEMO_SEED_ENABLED) {
    appState.appUsers = [];
    appState.orgUnits = [createHeadOfficeOrgUnit()];
    appState.auditCampaigns = [];
    appState.findings = [];
    appState.workflowEvents = [];
    appState.evidences = [];
    appState.credentialDirectory = [];
  }
  if (stateRepository instanceof PostgresStateRepository && !usesSessionTable) {
    app.log.warn("Ch\u01B0a c\xF3 b\u1EA3ng auth_sessions (migration 0132): phi\xEAn \u0111\u0103ng nh\u1EADp t\u1EA1m th\u1EDDi n\u1EB1m trong snapshot.");
  }
  appState.sessionBackend = postgresAuthSessions ? new TableSessionBackend(postgresAuthSessions, { idleMs: sessionIdleMs() }) : new SnapshotSessionBackend(() => appState.authSessionStore, (records) => {
    appState.authSessions = records;
  });
}
async function hydrateRuntimeState() {
  const hydratedState = await stateRepository.load({
    orgUnits: appState.orgUnits,
    appUsers: appState.appUsers,
    reportChannels: appState.reportChannels,
    reportChannelVersions: appState.reportChannelVersions,
    findings: appState.findings,
    workflowEvents: appState.workflowEvents,
    evidences: appState.evidences,
    importBatches: appState.importBatches,
    slaExtensions: appState.slaExtensions,
    reportDefinitions: appState.reportDefinitions,
    dashboardDefinitions: appState.dashboardDefinitions,
    reportCatalogConfiguration: appState.reportCatalogConfiguration,
    securitySettings: appState.securitySettings,
    idempotencyRecords: appState.idempotencyRecords,
    findingFollows: appState.findingFollows,
    workspaceAccepted: appState.workspaceAccepted,
    workspaceWatchTargets: appState.workspaceWatchTargets,
    authSessions: appState.authSessions,
    auditCampaigns: appState.auditCampaigns,
    credentials: appState.credentialDirectory,
    authenticatorCredentials: appState.authenticatorCredentials,
    googleDriveOAuthCredential: appState.googleDriveOAuthCredential,
    securityEvents: appState.securityEvents,
    loginAttempts: appState.loginAttempts,
    usedTotpCounters: appState.usedTotpCounters,
    recoveryCodeSets: appState.recoveryCodeSets
  });
  if (findingsStorage === "records") {
    const postgresRepository = stateRepository;
    hydratedState.findings = await bootstrapFindingsFromRecords(
      hydratedState,
      await postgresRepository.hasSnapshot(),
      postgresRepository.currentVersion()
    );
  }
  assertSnapshotCarriesFindings(hydratedState);
  if (!Array.isArray(hydratedState.workflowEvents)) hydratedState.workflowEvents = [];
  if (workflowEventLedger) {
    const snapshotEvents = hydratedState.workflowEvents;
    const ledgerEvents = await workflowEventLedger.loadAll();
    hydratedState.workflowEvents = ledgerEvents.length > 0 || snapshotEvents.length === 0 ? ledgerEvents : snapshotEvents;
    if (ledgerEvents.length === 0 && snapshotEvents.length > 0) {
      appState.pendingWorkflowEvents = structuredClone(snapshotEvents);
    }
  }
  if (securityEventLedger) {
    const snapshotEvents = hydratedState.securityEvents ?? [];
    const ledgerEvents = await securityEventLedger.loadRecent(SECURITY_EVENT_RETENTION);
    hydratedState.securityEvents = ledgerEvents.length > 0 || snapshotEvents.length === 0 ? ledgerEvents : snapshotEvents;
    if (ledgerEvents.length === 0 && snapshotEvents.length > 0) {
      appState.pendingSecurityEvents = structuredClone(snapshotEvents);
    }
  }
  appState.repositoryHydrationBaseline = withoutLedgerArrays(hydratedState);
  if (!DEMO_SEED_ENABLED) {
    const demoUserIds = new Set(DEMO_SEED_IDS.users);
    const demoOrgUnitIds = new Set(DEMO_SEED_IDS.orgUnits.filter((id) => id !== "org-ho"));
    const demoCampaignIds = new Set(DEMO_SEED_IDS.campaigns);
    const demoFindingIds = new Set(DEMO_SEED_IDS.findings);
    hydratedState.appUsers = hydratedState.appUsers.filter((user) => !demoUserIds.has(user.id));
    hydratedState.orgUnits = hydratedState.orgUnits.filter((unit) => !demoOrgUnitIds.has(unit.id));
    hydratedState.auditCampaigns = (hydratedState.auditCampaigns ?? []).filter((campaign) => !demoCampaignIds.has(campaign.id));
    hydratedState.findings = hydratedState.findings.filter((finding) => !demoFindingIds.has(finding.id));
    hydratedState.credentials = (hydratedState.credentials ?? []).filter((entry) => !demoUserIds.has(entry.userId));
    hydratedState.authenticatorCredentials = (hydratedState.authenticatorCredentials ?? []).filter((entry) => !demoUserIds.has(entry.userId));
    hydratedState.authSessions = (hydratedState.authSessions ?? []).filter((session) => !demoUserIds.has(session.userId));
    hydratedState.securityEvents = (hydratedState.securityEvents ?? []).filter((event) => !event.actorUserId || !demoUserIds.has(event.actorUserId));
    hydratedState.workflowEvents = hydratedState.workflowEvents.filter((event) => !demoFindingIds.has(event.findingId));
    hydratedState.evidences = hydratedState.evidences.filter((evidence) => !demoFindingIds.has(evidence.findingId));
  }
  appState.orgUnits = ensureHeadOfficeOrgUnit(hydratedState.orgUnits);
  appState.appUsers = hydratedState.appUsers;
  if (hydratedState.credentials?.length) appState.credentialDirectory = hydratedState.credentials;
  appState.reportChannels = hydratedState.reportChannels.map(normalizedReportChannel);
  appState.reportChannelVersions = hydratedState.reportChannelVersions ?? [];
  if (!appState.reportChannelVersions.length) {
    appState.reportChannelVersions = appState.reportChannels.map((channel) => ({
      id: channel.currentVersionId,
      channelId: channel.id,
      versionNumber: channel.configVersion,
      snapshot: structuredClone(channel),
      createdByUserId: "system",
      createdAt: channel.updatedAt
    }));
  }
  const channelSlaBackfilled2 = (() => {
    let changed = false;
    appState.reportChannels = appState.reportChannels.map((channel) => {
      const slaConfig = normalizedSlaConfig(channel.slaConfig);
      if (JSON.stringify(channel.slaConfig) === JSON.stringify(slaConfig)) return channel;
      changed = true;
      return { ...channel, slaConfig };
    });
    return changed;
  })();
  appState.findings = hydratedState.findings;
  appState.findings = appState.findings.map(ensureFindingSubItems);
  appState.workflowEvents = hydratedState.workflowEvents;
  appState.evidences = hydratedState.evidences;
  if (findingsReadPath === "sql" && findingRecords && findingsStorage !== "records") {
    const evidenceCountById = /* @__PURE__ */ new Map();
    for (const evidence of appState.evidences) {
      if (evidence.status !== "AVAILABLE") continue;
      evidenceCountById.set(evidence.findingId, (evidenceCountById.get(evidence.findingId) ?? 0) + 1);
    }
    await findingRecords.assertCoverage(appState.findings, evidenceCountById);
  }
  appState.importBatches = hydratedState.importBatches;
  appState.stagingRows = hydratedState.stagingRows ?? [];
  appState.pendingEvidenceUploads = hydratedState.pendingEvidenceUploads ?? [];
  appState.slaExtensions = hydratedState.slaExtensions;
  appState.reportDefinitions = hydratedState.reportDefinitions.map(normalizeReportDefinition);
  appState.dashboardDefinitions = (hydratedState.dashboardDefinitions ?? []).map(normalizeDashboardDefinition);
  appState.reportCatalogConfiguration = hydrateReportCatalogConfiguration(hydratedState.reportCatalogConfiguration);
  appState.securitySettings = hydratedState.securitySettings ?? createDefaultSecuritySettings();
  appState.idempotencyRecords = hydratedState.idempotencyRecords ?? {};
  appState.findingFollows = hydratedState.findingFollows ?? [];
  appState.workspaceAccepted = hydratedState.workspaceAccepted ?? [];
  appState.workspaceWatchTargets = hydratedState.workspaceWatchTargets ?? [];
  appState.authSessions = usesSessionTable ? [] : hydratedState.authSessions ?? [];
  appState.authenticatorCredentials = hydratedState.authenticatorCredentials ?? [];
  appState.securityEvents = hydratedState.securityEvents ?? [];
  appState.loginAttempts = hydratedState.loginAttempts ?? [];
  appState.usedTotpCounters = hydratedState.usedTotpCounters ?? [];
  appState.recoveryCodeSets = hydratedState.recoveryCodeSets ?? [];
  appState.authSessionStore = new AuthSessionStore({ records: appState.authSessions });
  appState.auditCampaigns = hydratedState.auditCampaigns?.length ? hydratedState.auditCampaigns : appState.auditCampaigns;
  appState.googleDriveOAuthCredential = hydratedState.googleDriveOAuthCredential;
  applyAuthenticatorProjection();
  applyBranchScopeProjection();
  hydrateGoogleDriveOAuthCredential(appState.googleDriveOAuthCredential);
  initializeDurableState();
  return { channelSlaBackfilled: channelSlaBackfilled2 };
}
async function runStartupBackfills(channelSlaBackfilled2) {
  if ([
    channelSlaBackfilled2,
    synchronizeUserDirectoryModel(),
    backfillUserCoPlusIdentity(),
    backfillChannelFormTemplates(),
    backfillFindingProvenance(),
    backfillFindingSpecialCase(),
    await bootstrapAdministratorFromEnvironment()
  ].some(Boolean)) await persistStartupCompatibilityState();
}
var init_bootstrap = __esm({
  async "server/src/runtime/bootstrap.ts"() {
    "use strict";
    init_postgres_state();
    init_session_store();
    init_session_backend();
    init_state();
    await init_repositories();
    init_config();
    init_report_channels();
    init_finding_support();
    init_credentials();
    init_app_instance();
    await init_ledgers();
    await init_persistence();
    await init_session_lifecycle();
    init_startup_backfill();
    await init_startup_state();
    await init_finding_storage();
  }
});

// server/src/app.ts
var app_exports = {};
__export(app_exports, {
  DEMO_SEED_IDS: () => DEMO_SEED_IDS,
  app: () => app,
  assertSafeRuntimeConfiguration: () => assertSafeRuntimeConfiguration,
  buildApp: () => buildApp,
  buildReadinessPayload: () => buildReadinessPayload,
  ensureHeadOfficeOrgUnit: () => ensureHeadOfficeOrgUnit,
  runStagedImportBackgroundCheckpoint: () => runStagedImportBackgroundCheckpoint,
  startServer: () => startServer
});
async function buildApp() {
  assertSafeRuntimeConfiguration();
  await app.ready();
  return app;
}
async function startServer() {
  try {
    assertSafeRuntimeConfiguration();
    const instance = await buildApp();
    await instance.listen({ port: PORT, host: "0.0.0.0" });
    console.log(`\u{1F680} Audit BGS Backend API Server running at http://localhost:${PORT}/api/v1/`);
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}
var publicPaths, channelSlaBackfilled, PORT;
var init_app = __esm({
  async "server/src/app.ts"() {
    "use strict";
    init_business_timezone();
    init_sla_scheduler();
    await init_me();
    await init_system();
    init_directory();
    init_admin_catalog();
    init_customers();
    await init_admin_campaigns();
    await init_admin_channels();
    await init_admin_audit();
    await init_internal();
    await init_workspace2();
    await init_admin_security();
    await init_integrations();
    await init_admin_org_units();
    await init_evidence2();
    await init_admin_handovers();
    await init_dashboards2();
    await init_imports();
    await init_reports();
    await init_admin_users();
    await init_findings2();
    await init_auth2();
    await init_sync();
    init_app_instance();
    await init_ledgers();
    init_request_security();
    await init_sla2();
    init_runtime_checks();
    await init_hooks();
    await init_offline_action_log();
    await init_bootstrap();
    init_startup_backfill();
    init_runtime_checks();
    await init_staged_import_commit();
    init_app_instance();
    publicPaths = /* @__PURE__ */ new Set([
      "/api/v1/health",
      "/api/v1/ready",
      "/api/v1/auth/login",
      "/api/v1/auth/logout",
      "/api/v1/auth/refresh",
      "/api/v1/auth/forgot-password",
      "/api/v1/auth/google",
      "/api/v1/auth/google/callback",
      internalSlaPath,
      internalOutboxPath
    ]);
    registerRequestPipeline(app, publicPaths);
    registerOfflineActionLog(app);
    prepareRuntimeState();
    if (findingsReadPath === "sql" && findingRecords) await findingRecords.assertReady();
    registerIdempotencyReleaseHook(app);
    ({ channelSlaBackfilled } = await hydrateRuntimeState());
    registerRuntimeStateHooks(app, publicPaths);
    await runStartupBackfills(channelSlaBackfilled);
    if (shouldStartEmbeddedSlaRuntime()) {
      const stopSlaRuntime = startDailySlaRuntime(async () => {
        await evaluateCurrentSlaState();
      });
      app.addHook("onClose", async () => {
        stopSlaRuntime();
      });
    }
    registerSystemRoutes(app);
    registerIntegrationRoutes(app);
    registerAuthRoutes(app);
    registerMeRoutes(app);
    registerDirectoryRoutes(app);
    registerAdminCampaignRoutes(app);
    registerAdminOrgUnitRoutes(app);
    registerAdminUserRoutes(app);
    registerAdminCatalogRoutes(app);
    registerAdminHandoverRoutes(app);
    registerAdminSecurityRoutes(app);
    registerAdminChannelRoutes(app);
    registerAdminAuditRoutes(app);
    registerWorkspaceRoutes(app);
    registerFindingRoutes(app);
    registerCustomerRoutes(app);
    registerImportRoutes(app);
    registerInternalRoutes(app);
    registerEvidenceRoutes(app);
    registerDashboardRoutes(app);
    registerSyncRoutes(app);
    registerReportRoutes(app);
    PORT = Number(process.env.PORT) || 3001;
    if (process.argv[1] && process.argv[1].includes("app.ts")) {
      startServer();
    }
  }
});

// server/src/vercel-handler.ts
await init_app();
var serverlessApp = buildApp();
function getServerlessApp() {
  return serverlessApp;
}
async function handler(request, response) {
  try {
    const app2 = await serverlessApp;
    app2.server.emit("request", request, response);
  } catch (error) {
    appInitializationFailure(response, error);
  }
}
function appInitializationFailure(response, error) {
  console.error("[Vercel] Fastify initialization failed.", error);
  if (response.headersSent) {
    response.destroy(error instanceof Error ? error : void 0);
    return;
  }
  response.statusCode = 500;
  response.setHeader("content-type", "application/problem+json; charset=utf-8");
  response.setHeader("x-content-type-options", "nosniff");
  response.setHeader("cache-control", "no-store");
  response.end(JSON.stringify({
    type: "about:blank",
    title: "Kh\xF4ng th\u1EC3 kh\u1EDFi t\u1EA1o API",
    status: 500,
    code: "API_INITIALIZATION_FAILED",
    detail: "M\xE1y ch\u1EE7 ch\u01B0a kh\u1EDFi t\u1EA1o \u0111\u01B0\u1EE3c. Qu\u1EA3n tr\u1ECB vi\xEAn h\xE3y ki\u1EC3m tra log tri\u1EC3n khai \u0111\u1EC3 bi\u1EBFt chi ti\u1EBFt."
  }));
}
export {
  handler as default,
  getServerlessApp
};
