/**
 * Cloudflare Worker backend for Claude Certifications Exam Prep Lab (Step 1).
 *
 * Serves:
 *   - Read-only metadata and question banks from Static Assets (env.ASSETS)
 *   - /api/health, /api/bootstrap, /api/questions/<cert>, /api/download/<file>
 *   - Clean JSON responses for local-only routes (progress/config saved in browser until D1/KV is added)
 */

const APP_VERSION = "1.0.0";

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

    if (method === "GET") {
      if (route === "/api/health") {
        const [idx, certs, exports] = await Promise.all([
          fetchAssetJson(env, "/data/questions/index.json", { totalQuestions: 0 }),
          fetchAssetJson(env, "/data/certs.json", { certs: [] }),
          getExportStatus(env),
        ]);
        return jsonResponse({
          ok: true,
          mode: "cloudflare",
          storage: "browser",
          version: APP_VERSION,
          time: new Date().toISOString(),
          certs: (certs?.certs || []).length,
          totalQuestions: idx?.totalQuestions || 0,
          progressExists: false,
          exports,
        });
      }

      if (route === "/api/bootstrap") {
        const [certs, config, bankIndex, studyPlan, exports] = await Promise.all([
          fetchAssetJson(env, "/data/certs.json", { certs: [] }),
          fetchAssetJson(env, "/data/config.json", {}),
          fetchAssetJson(env, "/data/questions/index.json", { certs: {}, totalQuestions: 0 }),
          fetchAssetJson(env, "/data/study_plan.json", { days: [], certWindows: [] }),
          getExportStatus(env),
        ]);

        if (!certs || !Array.isArray(certs.certs) || !certs.certs.length) {
          return errorJson("Static data assets missing. Ensure build script ran.", 500);
        }

        return jsonResponse({
          ok: true,
          mode: "cloudflare",
          storage: "browser",
          version: APP_VERSION,
          certs,
          config,
          bankIndex,
          studyPlan,
          progress: defaultProgress(certs),
          exports,
        });
      }

      if (route.startsWith("/api/questions/mistake-pool/")) {
        return errorJson(
          "Mistake pool is computed in the browser when running on Cloudflare.",
          501
        );
      }

      if (route.startsWith("/api/questions/")) {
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
        return jsonResponse({
          ok: true,
          mode: "cloudflare",
          persisted: "browser",
          updatedAt: new Date().toISOString(),
        });
      }

      if (route === "/api/config") {
        let body = {};
        try {
          body = await request.json();
        } catch {
          return errorJson("Invalid JSON body", 400);
        }
        return jsonResponse({
          ok: true,
          mode: "cloudflare",
          persisted: "browser",
          config: body,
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
