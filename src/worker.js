/**
 * Cloudflare Worker backend for Claude Certifications Exam Prep Lab.
 *
 * Step 1: Read-only metadata & question banks from Static Assets (env.ASSETS)
 * Step 2: Neon Postgres + Drizzle ORM per-user state & attempt history
 * Step 3: Clerk JWT authentication (@clerk/backend)
 *
 * Supported env vars:
 *   - NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY (or CLERK_PUBLISHABLE_KEY)
 *   - CLERK_SECRET_KEY
 *   - DATABASE_URL
 */

import { createClerkClient, verifyToken } from "@clerk/backend";
import { desc, eq } from "drizzle-orm";
import { createDb } from "./db/client.js";
import { attemptHistory, users, userState } from "./db/schema.js";

const APP_VERSION = "1.1.0";

const ALLOWED_DOWNLOADS = {
  "Claude_Certs_Progress_Tracker.xlsx":
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "Claude_Certs_Cheat_Sheet.docx":
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "last_daily_progress_email.html": "text/html; charset=utf-8",
  "last_daily_progress_email.txt": "text/plain; charset=utf-8",
};

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function errorJson(message, status = 400) {
  return jsonResponse({ ok: false, error: message }, status);
}

function getRuntimeConfig(env) {
  const publishableKey =
    env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY || env.CLERK_PUBLISHABLE_KEY || "";
  const secretKey = env.CLERK_SECRET_KEY || "";
  const databaseUrl = env.DATABASE_URL || "";
  return {
    publishableKey,
    secretKey,
    databaseUrl,
    authEnabled: Boolean(publishableKey && secretKey),
    dbEnabled: Boolean(databaseUrl),
    frontendApiUrl: deriveClerkFrontendApiUrl(publishableKey),
  };
}

function deriveClerkFrontendApiUrl(publishableKey) {
  if (!publishableKey || !publishableKey.startsWith("pk_")) return null;
  const parts = publishableKey.split("_");
  if (parts.length < 3) return null;
  try {
    const encoded = parts.slice(2).join("_");
    const decoded = atob(encoded).replace(/\$$/, "");
    return decoded ? `https://${decoded}` : null;
  } catch {
    return null;
  }
}

async function authenticateRequest(request, cfg) {
  if (!cfg.authEnabled) return { user: null, error: null };
  const authHeader = request.headers.get("Authorization") || "";
  if (!authHeader.startsWith("Bearer ")) {
    return { user: null, error: null };
  }
  const token = authHeader.slice(7).trim();
  if (!token) return { user: null, error: null };
  try {
    const payload = await verifyToken(token, { secretKey: cfg.secretKey });
    if (!payload?.sub) return { user: null, error: "Invalid token subject" };
    return {
      user: {
        id: String(payload.sub),
        email: typeof payload.email === "string" ? payload.email : null,
        displayName: typeof payload.name === "string" ? payload.name : null,
      },
      error: null,
    };
  } catch (err) {
    return { user: null, error: err?.message || "Invalid session token" };
  }
}

async function fetchAssetJson(env, assetPath, fallback = null) {
  const url = new URL(assetPath, "https://assets.local");
  const res = await env.ASSETS.fetch(new Request(url.toString(), { method: "GET" }));
  if (!res.ok) return fallback;
  try {
    return await res.json();
  } catch {
    return fallback;
  }
}

async function assetExists(env, assetPath) {
  const url = new URL(assetPath, "https://assets.local");
  const res = await env.ASSETS.fetch(new Request(url.toString(), { method: "HEAD" }));
  return res.ok;
}

function defaultProgress(certsData) {
  const certsState = {};
  for (const c of certsData?.certs || []) {
    certsState[c.id] = {
      attempts: [],
      questionStats: {},
      flaggedIds: [],
      unsureIds: [],
      wrongIds: [],
      pausedSession: null,
      bestScaledScore: 0,
      streakDays: 0,
      lastStudiedDate: null,
      nightRevisionsCompleted: [],
    };
  }
  return {
    schemaVersion: 1,
    updatedAt: new Date().toISOString(),
    activeCert: certsData?.certs?.[0]?.id || "CCAO-F",
    overallStreakDays: 0,
    lastActiveDate: null,
    lastSyncAt: null,
    dailyPlanProgress: {},
    certs: certsState,
  };
}

function mergeProgressWithDefaults(base, saved) {
  if (!saved || typeof saved !== "object") return base;
  const merged = {
    ...base,
    ...saved,
    dailyPlanProgress: saved.dailyPlanProgress || base.dailyPlanProgress || {},
    certs: { ...(base.certs || {}) },
  };
  for (const [cid, cdata] of Object.entries(saved.certs || {})) {
    if (cdata && typeof cdata === "object") {
      merged.certs[cid] = { ...(merged.certs[cid] || {}), ...cdata };
    }
  }
  return merged;
}

async function fetchClerkUserProfile(cfg, userId) {
  if (!cfg.secretKey || !userId) return { email: null, displayName: null };
  try {
    const client = createClerkClient({ secretKey: cfg.secretKey });
    const clerkUser = await client.users.getUser(userId);
    const primaryEmail =
      clerkUser.emailAddresses?.find((e) => e.id === clerkUser.primaryEmailAddressId)
        ?.emailAddress ||
      clerkUser.emailAddresses?.[0]?.emailAddress ||
      null;
    const fullName = [clerkUser.firstName, clerkUser.lastName]
      .filter(Boolean)
      .join(" ")
      .trim();
    const displayName =
      fullName || clerkUser.username || (primaryEmail ? primaryEmail.split("@")[0] : null);
    return {
      email: primaryEmail || null,
      displayName: displayName || null,
    };
  } catch {
    return { email: null, displayName: null };
  }
}

async function ensureDbUser(db, cfg, user) {
  const now = new Date();
  let email = user.email || null;
  let displayName = user.displayName || null;

  // Check if row exists and whether email/display_name are missing
  const existing = await db
    .select()
    .from(users)
    .where(eq(users.id, user.id))
    .limit(1);

  const needsProfile =
    existing.length === 0 ||
    !existing[0].email ||
    !existing[0].displayName;

  if (needsProfile && (!email || !displayName)) {
    const profile = await fetchClerkUserProfile(cfg, user.id);
    if (!email && profile.email) email = profile.email;
    if (!displayName && profile.displayName) displayName = profile.displayName;
  }

  const finalEmail = email || existing[0]?.email || null;
  const finalName = displayName || existing[0]?.displayName || null;

  await db
    .insert(users)
    .values({
      id: user.id,
      email: finalEmail,
      displayName: finalName,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: users.id,
      set: {
        email: finalEmail,
        displayName: finalName,
        updatedAt: now,
      },
    });

  return { id: user.id, email: finalEmail, displayName: finalName };
}

async function syncAttemptsToHistory(db, userId, progress) {
  const certs = progress?.certs || {};
  const rows = [];

  for (const [certId, cstate] of Object.entries(certs)) {
    const attempts = Array.isArray(cstate?.attempts) ? cstate.attempts : [];
    for (const a of attempts) {
      if (!a || typeof a !== "object") continue;
      const completedRaw = a.completedAt || a.date || a.timestamp || new Date().toISOString();
      const parsedDate = new Date(completedRaw);
      const completedAt = Number.isNaN(parsedDate.getTime()) ? new Date() : parsedDate;
      const rawId = a.id || `${a.setId || "set"}_${completedAt.toISOString()}_${a.scaledScore ?? 0}`;
      const attemptId = `${userId}:${certId}:${String(rawId)}`;
      const rawCorrect = a.correctCount ?? a.correct;
      const rawTotal = a.totalCount ?? a.total;
      rows.push({
        id: attemptId,
        userId,
        certId: String(certId),
        setId: a.setId ? String(a.setId) : null,
        setTitle: a.setTitle ? String(a.setTitle) : null,
        mode: a.mode ? String(a.mode) : null,
        isDrill: Boolean(a.isDrill),
        correct: Number.isFinite(Number(rawCorrect)) ? Math.round(Number(rawCorrect)) : 0,
        total: Number.isFinite(Number(rawTotal)) ? Math.round(Number(rawTotal)) : 0,
        scaledScore: Number.isFinite(Number(a.scaledScore)) ? Math.round(Number(a.scaledScore)) : 100,
        durationSec:
          a.durationSeconds != null && Number.isFinite(Number(a.durationSeconds))
            ? Math.round(Number(a.durationSeconds))
            : a.durationSec != null && Number.isFinite(Number(a.durationSec))
              ? Math.round(Number(a.durationSec))
              : null,
        completedAt,
        summaryJson: a,
      });
    }
  }

  for (const row of rows) {
    await db
      .insert(attemptHistory)
      .values(row)
      .onConflictDoUpdate({
        target: attemptHistory.id,
        set: {
          setTitle: row.setTitle,
          correct: row.correct,
          total: row.total,
          scaledScore: row.scaledScore,
          durationSec: row.durationSec,
          completedAt: row.completedAt,
          summaryJson: row.summaryJson,
        },
      });
  }
}

async function getExportStatus(env) {
  const [hasXlsx, hasDocx] = await Promise.all([
    assetExists(env, "/output/Claude_Certs_Progress_Tracker.xlsx"),
    assetExists(env, "/output/Claude_Certs_Cheat_Sheet.docx"),
  ]);
  return {
    xlsx: { exists: hasXlsx, sizeBytes: 0, updatedAt: null },
    docx: { exists: hasDocx, sizeBytes: 0, updatedAt: null },
  };
}

async function loadCertQuestions(env, certId, setId = null) {
  const bankIndex = await fetchAssetJson(env, "/data/questions/index.json", { certs: {} });
  const certMeta = bankIndex?.certs?.[certId];
  if (!certMeta) return null;

  const sets = (certMeta.sets || []).filter((s) => !setId || s.setFile === setId);
  const questions = [];

  for (const setMeta of sets) {
    const data = await fetchAssetJson(
      env,
      `/data/questions/${encodeURIComponent(certId)}/${encodeURIComponent(setMeta.setFile)}.json`,
      null
    );
    if (data && Array.isArray(data.questions)) {
      for (const q of data.questions) {
        questions.push({
          ...q,
          setFile: q.setFile || setMeta.setFile,
          setTitle: q.setTitle || data.title || setMeta.setFile,
        });
      }
    } else if (Array.isArray(data)) {
      questions.push(...data);
    }
  }

  return questions;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const route = decodeURIComponent(url.pathname);
    const method = request.method.toUpperCase();

    if (!route.startsWith("/api/")) {
      return env.ASSETS.fetch(request);
    }

    const cfg = getRuntimeConfig(env);

    if (method === "GET") {
      if (route === "/api/auth/config") {
        return jsonResponse({
          ok: true,
          mode: "cloudflare",
          authEnabled: cfg.authEnabled,
          dbEnabled: cfg.dbEnabled,
          publishableKey: cfg.publishableKey,
          frontendApiUrl: cfg.frontendApiUrl,
        });
      }

      if (route === "/api/health") {
        const [idx, certs, exports] = await Promise.all([
          fetchAssetJson(env, "/data/questions/index.json", { totalQuestions: 0 }),
          fetchAssetJson(env, "/data/certs.json", { certs: [] }),
          getExportStatus(env),
        ]);
        return jsonResponse({
          ok: true,
          mode: "cloudflare",
          authEnabled: cfg.authEnabled,
          dbEnabled: cfg.dbEnabled,
          version: APP_VERSION,
          time: new Date().toISOString(),
          certs: (certs?.certs || []).length,
          totalQuestions: idx?.totalQuestions || 0,
          exports,
        });
      }

      if (route === "/api/bootstrap") {
        const auth = await authenticateRequest(request, cfg);

        if (cfg.authEnabled && !auth.user) {
          return jsonResponse({
            ok: true,
            mode: "cloudflare",
            storage: "clerk-required",
            authEnabled: cfg.authEnabled,
            dbEnabled: cfg.dbEnabled,
            publishableKey: cfg.publishableKey,
            frontendApiUrl: cfg.frontendApiUrl,
            authenticated: false,
            user: null,
            version: APP_VERSION,
          });
        }

        const [certs, baseConfig, bankIndex, studyPlan, exports] = await Promise.all([
          fetchAssetJson(env, "/data/certs.json", { certs: [] }),
          fetchAssetJson(env, "/data/config.json", {}),
          fetchAssetJson(env, "/data/questions/index.json", { certs: {}, totalQuestions: 0 }),
          fetchAssetJson(env, "/data/study_plan.json", { days: [], certWindows: [] }),
          getExportStatus(env),
        ]);

        if (!certs || !Array.isArray(certs.certs) || !certs.certs.length) {
          return errorJson("Static data assets missing. Ensure build script ran.", 500);
        }

        let progress = defaultProgress(certs);
        let config = baseConfig || {};
        let storage = "browser";
        let user = null;

        if (auth.user && cfg.dbEnabled) {
          try {
            const db = createDb(cfg.databaseUrl);
            const dbUser = await ensureDbUser(db, cfg, auth.user);
            const existing = await db
              .select()
              .from(userState)
              .where(eq(userState.userId, auth.user.id))
              .limit(1);

            if (existing.length > 0) {
              progress = mergeProgressWithDefaults(progress, existing[0].progressJson);
              if (existing[0].configJson && typeof existing[0].configJson === "object") {
                config = { ...config, ...existing[0].configJson };
              }
            }
            storage = "neon";
            user = dbUser;
          } catch (err) {
            return errorJson(`Database error during bootstrap: ${err.message}`, 500);
          }
        } else if (auth.user) {
          user = auth.user;
        }

        return jsonResponse({
          ok: true,
          mode: "cloudflare",
          storage,
          authEnabled: cfg.authEnabled,
          dbEnabled: cfg.dbEnabled,
          publishableKey: cfg.publishableKey,
          frontendApiUrl: cfg.frontendApiUrl,
          authenticated: Boolean(user),
          user,
          version: APP_VERSION,
          certs,
          config,
          bankIndex,
          studyPlan,
          progress,
          exports,
        });
      }

      if (route === "/api/history") {
        if (!cfg.dbEnabled) {
          return errorJson("Database is not configured.", 501);
        }
        const auth = await authenticateRequest(request, cfg);
        if (!auth.user) {
          return errorJson("Authentication required.", 401);
        }
        try {
          const db = createDb(cfg.databaseUrl);
          const rows = await db
            .select()
            .from(attemptHistory)
            .where(eq(attemptHistory.userId, auth.user.id))
            .orderBy(desc(attemptHistory.completedAt))
            .limit(200);
          return jsonResponse({ ok: true, attempts: rows });
        } catch (err) {
          return errorJson(`Failed to load attempt history: ${err.message}`, 500);
        }
      }

      if (route.startsWith("/api/questions/mistake-pool/")) {
        return errorJson(
          "Mistake pool is computed in the browser when running on Cloudflare.",
          501
        );
      }

      if (route.startsWith("/api/questions/")) {
        if (cfg.authEnabled) {
          const auth = await authenticateRequest(request, cfg);
          if (!auth.user) {
            return errorJson("Authentication required.", 401);
          }
        }
        const certId = route.split("/").pop().toUpperCase();
        const setId = url.searchParams.get("set") || null;
        if (setId && (setId.includes("/") || setId.includes("\\") || setId.includes(".."))) {
          return errorJson("Invalid set identifier", 400);
        }
        const questions = await loadCertQuestions(env, certId, setId);
        if (questions === null) {
          return errorJson(`Unknown certification: ${certId}`, 404);
        }
        return jsonResponse({ ok: true, cert: certId, set: setId, questions });
      }

      if (route.startsWith("/api/download/")) {
        if (cfg.authEnabled) {
          const auth = await authenticateRequest(request, cfg);
          if (!auth.user) {
            return errorJson("Authentication required.", 401);
          }
        }
        const filename = route.split("/").pop();
        const contentType = ALLOWED_DOWNLOADS[filename];
        if (!contentType) {
          return errorJson("Download not permitted", 404);
        }
        const assetUrl = new URL(`/output/${encodeURIComponent(filename)}`, "https://assets.local");
        const res = await env.ASSETS.fetch(new Request(assetUrl.toString(), { method: "GET" }));
        if (!res.ok) {
          return errorJson("File not bundled in this deployment.", 404);
        }
        return new Response(res.body, {
          status: 200,
          headers: {
            "Content-Type": contentType,
            "Content-Disposition": `attachment; filename="${filename}"`,
            "Cache-Control": "no-store",
          },
        });
      }

      return errorJson("API route not found", 404);
    }

    if (method === "POST") {
      if (route === "/api/progress") {
        let payload = null;
        try {
          payload = await request.json();
        } catch {
          return errorJson("Invalid JSON body", 400);
        }
        if (!payload || typeof payload !== "object" || !payload.certs) {
          return errorJson("Progress payload must include 'certs'", 400);
        }

        const updatedAt = new Date();
        payload.updatedAt = updatedAt.toISOString();

        if (cfg.authEnabled && cfg.dbEnabled) {
          const auth = await authenticateRequest(request, cfg);
          if (!auth.user) {
            return errorJson("Sign in required to save progress to cloud.", 401);
          }
          try {
            const db = createDb(cfg.databaseUrl);
            await ensureDbUser(db, cfg, auth.user);
            const existing = await db
              .select()
              .from(userState)
              .where(eq(userState.userId, auth.user.id))
              .limit(1);

            const defaultCfg = await fetchAssetJson(env, "/data/config.json", {});
            const currentConfig =
              existing.length > 0 && existing[0].configJson
                ? existing[0].configJson
                : defaultCfg || {};

            await db
              .insert(userState)
              .values({
                userId: auth.user.id,
                progressJson: payload,
                configJson: currentConfig,
                updatedAt,
              })
              .onConflictDoUpdate({
                target: userState.userId,
                set: {
                  progressJson: payload,
                  updatedAt,
                },
              });

            await syncAttemptsToHistory(db, auth.user.id, payload);

            return jsonResponse({
              ok: true,
              mode: "cloudflare",
              persisted: "neon",
              updatedAt: payload.updatedAt,
            });
          } catch (err) {
            return errorJson(`Database save failed: ${err.message}`, 500);
          }
        }

        return jsonResponse({
          ok: true,
          mode: "cloudflare",
          persisted: "browser",
          updatedAt: payload.updatedAt,
        });
      }

      if (route === "/api/config") {
        let payload = null;
        try {
          payload = await request.json();
        } catch {
          return errorJson("Invalid JSON body", 400);
        }
        if (!payload || typeof payload !== "object") {
          return errorJson("Config payload must be an object", 400);
        }

        if (cfg.authEnabled && cfg.dbEnabled) {
          const auth = await authenticateRequest(request, cfg);
          if (!auth.user) {
            return errorJson("Sign in required to save settings to cloud.", 401);
          }
          try {
            const db = createDb(cfg.databaseUrl);
            await ensureDbUser(db, cfg, auth.user);
            const existing = await db
              .select()
              .from(userState)
              .where(eq(userState.userId, auth.user.id))
              .limit(1);

            const certs = await fetchAssetJson(env, "/data/certs.json", { certs: [] });
            const baseConfig = await fetchAssetJson(env, "/data/config.json", {});
            const mergedConfig = {
              ...(existing[0]?.configJson || baseConfig || {}),
              ...payload,
            };
            const currentProgress = existing[0]?.progressJson || defaultProgress(certs);
            const updatedAt = new Date();

            await db
              .insert(userState)
              .values({
                userId: auth.user.id,
                progressJson: currentProgress,
                configJson: mergedConfig,
                updatedAt,
              })
              .onConflictDoUpdate({
                target: userState.userId,
                set: {
                  configJson: mergedConfig,
                  updatedAt,
                },
              });

            return jsonResponse({
              ok: true,
              mode: "cloudflare",
              persisted: "neon",
              config: mergedConfig,
            });
          } catch (err) {
            return errorJson(`Database config save failed: ${err.message}`, 500);
          }
        }

        return jsonResponse({
          ok: true,
          mode: "cloudflare",
          persisted: "browser",
          config: payload,
        });
      }

      if (
        route === "/api/sync" ||
        route === "/api/daily-report/preview" ||
        route === "/api/daily-report/send" ||
        route === "/api/notify/test"
      ) {
        return errorJson(
          "This feature requires the local Python server (server.py).",
          501
        );
      }

      return errorJson("API route not found", 404);
    }

    return errorJson("Method not allowed", 405);
  },
};
