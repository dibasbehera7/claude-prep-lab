/* Claude Certifications Exam Prep Lab — Offline Vanilla JS Studio */
(() => {
  "use strict";

  const LETTERS = ["A", "B", "C", "D", "E", "F"];
  const LS_KEY = "claude_prep_progress_fallback_v1";
  const LS_CONFIG_KEY = "claude_prep_config_fallback_v1";

  const state = {
    mode: "local", // local | cloudflare
    storage: "local", // local | browser | neon
    authEnabled: false,
    dbEnabled: false,
    publishableKey: "",
    frontendApiUrl: "",
    clerk: null,
    clerkInitialized: false,
    lastAuthUserId: null,
    user: null,
    certsMeta: null,
    config: null,
    bankIndex: null,
    studyPlan: null,
    progress: null,
    exports: null,
    activeCert: "CCAO-F",
    selectedPlanDate: null,
    planFilter: "cert", // cert | all
    roadmapOpen: false,
    launchMode: "exam", // exam | study
    muted: false,
    session: null,
    timerHandle: null,
    lastResult: null,
    resultFilter: "all",
    audioCtx: null,
    warnedSet: new Set(),
  };

  const $ = (id) => document.getElementById(id);

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function showToast(msg, kind = "") {
    const el = $("toast");
    el.textContent = msg;
    el.className = "toast" + (kind ? ` toast-${kind}` : "");
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.add("hidden"), 3800);
  }

  function playBeep(freq = 660, duration = 0.22) {
    if (state.muted) return;
    try {
      if (!state.audioCtx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (AC) state.audioCtx = new AC();
      }
      if (!state.audioCtx) return;
      const osc = state.audioCtx.createOscillator();
      const gain = state.audioCtx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.08, state.audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.0001, state.audioCtx.currentTime + duration);
      osc.connect(gain);
      gain.connect(state.audioCtx.destination);
      osc.start();
      osc.stop(state.audioCtx.currentTime + duration);
    } catch (_) {}
  }

  function formatMMSS(sec) {
    const s = Math.max(0, Math.floor(sec));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
    return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
  }

  function getCertMeta(certId) {
    return (state.certsMeta?.certs || []).find((c) => c.id === certId) || state.certsMeta?.certs?.[0];
  }

  function getCertState(certId) {
    if (!state.progress.certs[certId]) {
      state.progress.certs[certId] = {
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
    return state.progress.certs[certId];
  }

  function computeScaledScore(correct, total) {
    if (!total) return 100;
    return Math.round(100 + (correct / total) * 900);
  }

  function arraysEqualSorted(a, b) {
    const sa = [...(a || [])].sort((x, y) => x - y);
    const sb = [...(b || [])].sort((x, y) => x - y);
    return sa.length === sb.length && sa.every((v, i) => v === sb[i]);
  }

  function daysUntil(dateStr) {
    if (!dateStr) return null;
    const target = new Date(dateStr + "T00:00:00");
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return Math.ceil((target - today) / 86400000);
  }

  function todayStr() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  function updateStreaks(certId) {
    const t = todayStr();
    const cs = getCertState(certId);
    const bump = (last, cur) => {
      if (last === t) return cur || 1;
      if (!last) return 1;
      const diff = Math.round((new Date(t) - new Date(last)) / 86400000);
      return diff === 1 ? (cur || 0) + 1 : 1;
    };
    cs.streakDays = bump(cs.lastStudiedDate, cs.streakDays);
    cs.lastStudiedDate = t;
    state.progress.overallStreakDays = bump(state.progress.lastActiveDate, state.progress.overallStreakDays);
    state.progress.lastActiveDate = t;
  }

  function isCloudMode() {
    return state.mode === "cloudflare";
  }

  function isCloudSynced() {
    return isCloudMode() && state.storage === "neon" && Boolean(state.user);
  }

  async function getAuthHeaders(extra = {}) {
    const headers = { ...extra };
    try {
      if (state.clerk?.session) {
        const token = await state.clerk.session.getToken();
        if (token) headers.Authorization = `Bearer ${token}`;
      }
    } catch (_) {}
    return headers;
  }

  function loadExternalScript(src, attrName, attrs = {}) {
    return new Promise((resolve, reject) => {
      const existing = document.querySelector(`script[${attrName}]`);
      if (existing) {
        if (existing.dataset.loaded === "1") {
          resolve();
          return;
        }
        existing.addEventListener("load", () => resolve());
        existing.addEventListener("error", () => reject(new Error(`Failed to load ${src}`)));
        return;
      }
      const script = document.createElement("script");
      script.async = true;
      script.crossOrigin = "anonymous";
      script.src = src;
      script.setAttribute(attrName, "1");
      for (const [k, v] of Object.entries(attrs)) {
        script.setAttribute(k, v);
      }
      script.onload = () => {
        script.dataset.loaded = "1";
        resolve();
      };
      script.onerror = () => reject(new Error(`Failed to load ${src}`));
      document.head.appendChild(script);
    });
  }

  async function loadClerkScript(publishableKey, frontendApiUrl) {
    if (!frontendApiUrl) {
      throw new Error("Missing Clerk frontend API URL");
    }
    const base = frontendApiUrl.replace(/\/$/, "");
    await Promise.all([
      window.__internal_ClerkUICtor
        ? Promise.resolve()
        : loadExternalScript(`${base}/npm/@clerk/ui@1/dist/ui.browser.js`, "data-clerk-ui-script"),
      window.Clerk
        ? Promise.resolve()
        : loadExternalScript(`${base}/npm/@clerk/clerk-js@6/dist/clerk.browser.js`, "data-clerk-script", {
            "data-clerk-publishable-key": publishableKey,
          }),
    ]);
    return window.Clerk;
  }

  function showAuthGate() {
    $("authGateView")?.classList.remove("hidden");
    $("dashboardView")?.classList.add("hidden");
    $("examView")?.classList.add("hidden");
    $("resultsView")?.classList.add("hidden");
    const btn = $("btnGateSignIn");
    if (btn && !btn._bound) {
      btn._bound = true;
      btn.addEventListener("click", () => {
        if (state.clerk && typeof state.clerk.openSignIn === "function") {
          state.clerk.openSignIn();
        }
      });
    }
  }

  function showDashboard() {
    $("authGateView")?.classList.add("hidden");
    $("dashboardView")?.classList.remove("hidden");
  }

  function renderAuthControls() {
    const container = $("authControls");
    if (!container) return;
    if (!isCloudMode() || !state.authEnabled) {
      container.innerHTML = "";
      return;
    }
    if (state.clerk?.user) {
      container.innerHTML = `<div id="clerkUserButton" class="auth-user-slot"></div>`;
      const slot = $("clerkUserButton");
      if (slot && typeof state.clerk.mountUserButton === "function") {
        state.clerk.mountUserButton(slot, { afterSignOutUrl: window.location.href });
      }
    } else {
      container.innerHTML = `<button id="btnClerkSignIn" class="btn btn-ghost btn-auth" type="button">Sign In</button>`;
      const btn = $("btnClerkSignIn");
      if (btn) {
        btn.addEventListener("click", () => {
          if (state.clerk && typeof state.clerk.openSignIn === "function") {
            state.clerk.openSignIn();
          }
        });
      }
    }
  }

  async function initClerkAuth() {
    if (!isCloudMode() || !state.authEnabled || !state.publishableKey || state.clerkInitialized) {
      return false;
    }
    state.clerkInitialized = true;
    try {
      const clerk = await loadClerkScript(state.publishableKey, state.frontendApiUrl);
      const loadOpts = window.__internal_ClerkUICtor
        ? { ui: { ClerkUI: window.__internal_ClerkUICtor } }
        : {};
      await clerk.load(loadOpts);
      state.clerk = clerk;
      state.lastAuthUserId = clerk.user?.id || null;
      renderAuthControls();

      clerk.addListener(({ user }) => {
        const nextId = user?.id || null;
        if (nextId !== state.lastAuthUserId) {
          state.lastAuthUserId = nextId;
          renderAuthControls();
          bootstrap({ skipClerkInit: true });
        }
      });

      return Boolean(clerk.user);
    } catch (err) {
      showToast(`Auth unavailable (using browser storage): ${err.message}`, "err");
      return false;
    }
  }

  async function fetchJson(url, options) {
    const res = await fetch(url, options);
    const text = await res.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch (_) {
        throw new Error(`HTTP ${res.status}: unexpected non-JSON response`);
      }
    }
    if (!data) {
      throw new Error(`HTTP ${res.status}: empty response from server`);
    }
    return { res, data };
  }

  function csvCell(val) {
    const s = String(val ?? "");
    if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  }

  function triggerBrowserDownload(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function exportUserProgressCsv() {
    const lines = [];
    const userLabel = state.user?.email || state.user?.displayName || "Guest";
    const exportedAt = new Date().toISOString();
    lines.push(["Claude Certifications Exam Prep Lab — Live Progress Export"].map(csvCell).join(","));
    lines.push(["User", userLabel, "Exported At", exportedAt, "Overall Streak (days)", state.progress?.overallStreakDays || 0].map(csvCell).join(","));
    lines.push("");

    lines.push(["Certification Summary"].map(csvCell).join(","));
    lines.push(["Cert", "Best Scaled Score", "Attempts", "Wrong Pool", "Unsure Pool", "Flagged Pool", "Streak (days)"].map(csvCell).join(","));
    for (const c of state.certsMeta?.certs || []) {
      const cs = getCertState(c.id);
      lines.push([
        c.id,
        cs.bestScaledScore || 0,
        (cs.attempts || []).length,
        (cs.wrongIds || []).length,
        (cs.unsureIds || []).length,
        (cs.flaggedIds || []).length,
        cs.streakDays || 0,
      ].map(csvCell).join(","));
    }
    lines.push("");

    lines.push(["Attempt History"].map(csvCell).join(","));
    lines.push(["Cert", "Completed At", "Set Title", "Mode", "Correct", "Total", "Raw %", "Scaled Score", "Unsure", "Flagged"].map(csvCell).join(","));
    for (const c of state.certsMeta?.certs || []) {
      const cs = getCertState(c.id);
      for (const a of cs.attempts || []) {
        lines.push([
          c.id,
          a.completedAt || "",
          a.setTitle || a.setId || "",
          a.mode || "",
          a.correctCount ?? a.correct ?? 0,
          a.totalCount ?? a.total ?? 0,
          a.rawPct ?? "",
          a.scaledScore ?? 0,
          a.unsureCount ?? 0,
          a.flaggedCount ?? 0,
        ].map(csvCell).join(","));
      }
    }
    lines.push("");

    lines.push(["Mistake / Review Pool"].map(csvCell).join(","));
    lines.push(["Cert", "Question ID", "Reasons"].map(csvCell).join(","));
    for (const c of state.certsMeta?.certs || []) {
      const cs = getCertState(c.id);
      const ids = new Set([...(cs.wrongIds || []), ...(cs.unsureIds || []), ...(cs.flaggedIds || [])]);
      for (const qid of ids) {
        const reasons = [];
        if ((cs.wrongIds || []).includes(qid)) reasons.push("wrong");
        if ((cs.unsureIds || []).includes(qid)) reasons.push("unsure");
        if ((cs.flaggedIds || []).includes(qid)) reasons.push("flagged");
        lines.push([c.id, qid, reasons.join(" | ")].map(csvCell).join(","));
      }
    }

    const stamp = new Date().toISOString().slice(0, 10);
    triggerBrowserDownload(`Claude_Certs_Progress_${stamp}.csv`, "\uFEFF" + lines.join("\r\n"), "text/csv;charset=utf-8");
    showToast("Downloaded your live progress report (.csv — opens in Excel & Sheets).", "ok");
  }

  function exportUserSummaryHtml() {
    const userLabel = esc(state.user?.email || state.user?.displayName || "Guest");
    const exportedAt = esc(new Date().toLocaleString());
    const certRows = (state.certsMeta?.certs || []).map((c) => {
      const cs = getCertState(c.id);
      const pool = new Set([...(cs.wrongIds || []), ...(cs.unsureIds || []), ...(cs.flaggedIds || [])]).size;
      return `<tr><td>${esc(c.id)}</td><td>${cs.bestScaledScore || "—"}</td><td>${(cs.attempts || []).length}</td><td>${pool}</td><td>${cs.streakDays || 0}d</td></tr>`;
    }).join("");

    const attemptRows = (state.certsMeta?.certs || []).flatMap((c) =>
      (getCertState(c.id).attempts || []).map((a) =>
        `<tr><td>${esc(c.id)}</td><td>${esc(String(a.completedAt || "").slice(0, 16).replace("T", " "))}</td><td>${esc(a.setTitle || a.setId || "")}</td><td>${a.correctCount ?? a.correct ?? 0}/${a.totalCount ?? a.total ?? 0}</td><td><strong>${a.scaledScore ?? 0}</strong></td></tr>`
      )
    ).join("") || `<tr><td colspan="5">No attempts logged yet.</td></tr>`;

    const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><title>Claude Certs Progress Summary</title>
<style>body{font-family:Segoe UI,Arial,sans-serif;max-width:900px;margin:24px auto;padding:0 16px;color:#0f172a}
table{width:100%;border-collapse:collapse;margin:12px 0 24px}th,td{border:1px solid #cbd5e1;padding:8px 10px;text-align:left;font-size:13px}
th{background:#f1f5f9}.meta{color:#475569;font-size:13px;margin-bottom:16px}</style></head>
<body><h1>Claude Certifications Exam Prep Lab — Live Report</h1>
<div class="meta">User: ${userLabel} · Exported: ${exportedAt} · Overall Streak: ${state.progress?.overallStreakDays || 0} days</div>
<h2>Certification Summary</h2>
<table><thead><tr><th>Cert</th><th>Best Score</th><th>Attempts</th><th>Review Pool</th><th>Streak</th></tr></thead><tbody>${certRows}</tbody></table>
<h2>Attempt History</h2>
<table><thead><tr><th>Cert</th><th>Date</th><th>Set</th><th>Raw</th><th>Scaled Score</th></tr></thead><tbody>${attemptRows}</tbody></table>
</body></html>`;

    const stamp = new Date().toISOString().slice(0, 10);
    triggerBrowserDownload(`Claude_Certs_Report_${stamp}.html`, html, "text/html;charset=utf-8");
    showToast("Downloaded your live HTML report (print to PDF or open in Word).", "ok");
  }

  function applyCloudUiState() {
    const pill = $("saveStatus");
    if (pill) {
      if (isCloudSynced()) {
        pill.textContent = "Cloud Synced";
        pill.className = "status-pill status-ok";
        pill.title = `Synced to Neon Postgres for ${state.user?.email || state.user?.id || "your account"}.`;
      } else if (state.authEnabled && state.dbEnabled) {
        pill.textContent = "Browser Saved";
        pill.className = "status-pill status-warn";
        pill.title = "Saved in this browser only. Sign in to sync progress across devices.";
      } else {
        pill.textContent = "Browser Saved";
        pill.className = "status-pill status-ok";
        pill.title = "Progress is saved in this browser (localStorage).";
      }
    }

    const syncLabels = {
      btnSyncHeader: "Export CSV",
      btnSyncExam: "Export CSV",
      btnSyncResults: "Export CSV",
    };
    Object.entries(syncLabels).forEach(([id, label]) => {
      const btn = $(id);
      if (btn) {
        btn.textContent = label;
        btn.title = "Download your live progress & attempt history as CSV (opens in Excel & Sheets)";
      }
    });

    const dlXlsx = $("dlXlsx");
    if (dlXlsx && !dlXlsx._cloudBound) {
      dlXlsx._cloudBound = true;
      dlXlsx.textContent = "Progress (.csv)";
      dlXlsx.title = "Download your live scores & mistake pool as CSV (Excel compatible)";
      dlXlsx.addEventListener("click", (e) => {
        if (!isCloudMode()) return;
        e.preventDefault();
        exportUserProgressCsv();
      });
    }

    const dlDocx = $("dlDocx");
    if (dlDocx && !dlDocx._cloudBound) {
      dlDocx._cloudBound = true;
      dlDocx.textContent = "Report (.html)";
      dlDocx.title = "Download your live progress report as printable HTML";
      dlDocx.addEventListener("click", (e) => {
        if (!isCloudMode()) return;
        e.preventDefault();
        exportUserSummaryHtml();
      });
    }

    ["btnSendDailyEmail", "btnTestNotify"].forEach((id) => {
      const btn = $(id);
      if (btn) {
        btn.title = "Requires the local Python server (start.bat / server.py)";
      }
    });
  }

  function mergeSavedProgress(baseProgress, savedProgress) {
    if (!savedProgress || typeof savedProgress !== "object") return baseProgress;
    const merged = {
      ...baseProgress,
      ...savedProgress,
      dailyPlanProgress: savedProgress.dailyPlanProgress || baseProgress.dailyPlanProgress || {},
      certs: { ...(baseProgress.certs || {}) },
    };
    for (const [cid, cdata] of Object.entries(savedProgress.certs || {})) {
      if (cdata && typeof cdata === "object") {
        merged.certs[cid] = { ...(merged.certs[cid] || {}), ...cdata };
      }
    }
    return merged;
  }

  async function buildMistakePoolQuestions(certId) {
    const targetCert = String(certId || "").toUpperCase();
    const certKeys = targetCert === "ALL" ? Object.keys(state.progress?.certs || {}) : [targetCert];
    const neededByCert = new Map();
    const order = [];
    const seen = new Set();

    for (const cid of certKeys) {
      const cstate = state.progress?.certs?.[cid] || {};
      const ids = [];
      for (const key of ["wrongIds", "unsureIds", "flaggedIds"]) {
        for (const qid of cstate[key] || []) {
          if (!seen.has(qid)) {
            seen.add(qid);
            order.push({ cid, qid });
            ids.push(qid);
          }
        }
      }
      if (ids.length) neededByCert.set(cid, new Set(ids));
    }

    if (!order.length) return [];

    const qmap = new Map();
    const headers = await getAuthHeaders();
    await Promise.all(
      [...neededByCert.keys()].map(async (cid) => {
        const { res, data } = await fetchJson(`/api/questions/${encodeURIComponent(cid)}`, { headers });
        if (res.ok && data.ok && Array.isArray(data.questions)) {
          for (const q of data.questions) {
            qmap.set(q.id, q);
          }
        }
      })
    );

    const questions = [];
    for (const { cid, qid } of order) {
      const baseQ = qmap.get(qid);
      if (!baseQ) continue;
      const cstate = state.progress?.certs?.[cid] || {};
      const reasons = [];
      if ((cstate.wrongIds || []).includes(qid)) reasons.push("wrong");
      if ((cstate.unsureIds || []).includes(qid)) reasons.push("unsure");
      if ((cstate.flaggedIds || []).includes(qid)) reasons.push("flagged");
      questions.push({ ...baseQ, mistakeReasons: reasons });
    }
    return questions;
  }

  async function saveProgress() {
    state.progress.activeCert = state.activeCert;
    state.progress.updatedAt = new Date().toISOString();
    try {
      localStorage.setItem(LS_KEY, JSON.stringify(state.progress));
    } catch (_) {}
    const pill = $("saveStatus");
    if (isCloudMode()) {
      if (!isCloudSynced()) {
        applyCloudUiState();
        return;
      }
      try {
        const headers = await getAuthHeaders({ "Content-Type": "application/json" });
        const { res } = await fetchJson("/api/progress", {
          method: "POST",
          headers,
          body: JSON.stringify(state.progress),
        });
        if (!res.ok) throw new Error("Cloud save failed");
        pill.textContent = "Cloud Synced";
        pill.className = "status-pill status-ok";
      } catch (_) {
        pill.textContent = "Browser Saved";
        pill.className = "status-pill status-warn";
      }
      return;
    }
    try {
      const res = await fetch("/api/progress", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(state.progress),
      });
      if (!res.ok) throw new Error("Save failed");
      pill.textContent = "Disk Synced";
      pill.className = "status-pill status-ok";
    } catch (_) {
      pill.textContent = "Local Fallback";
      pill.className = "status-pill status-warn";
    }
  }

  async function syncExports() {
    if (isCloudMode()) {
      await saveProgress();
      exportUserProgressCsv();
      return;
    }
    const btnIds = ["btnSyncHeader", "btnSyncExam", "btnSyncResults"];
    btnIds.forEach((id) => {
      const b = $(id);
      if (b) { b.disabled = true; b._orig = b.textContent; b.textContent = "Syncing..."; }
    });
    try {
      await saveProgress();
      const { res, data } = await fetchJson("/api/sync", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      if (!res.ok || !data.ok) throw new Error(data.error || "Sync failed");
      state.exports = data.exports;
      const s = data.summary;
      showToast(
        `Synced! Excel: ${s.xlsx.sheetCount} tabs, ${s.xlsx.chartCount} charts | Word: ${s.docx.tableCount} tables, ${s.docx.mistakeEntries} review items.`,
        "ok"
      );
    } catch (err) {
      showToast(`Sync failed: ${err.message}`, "err");
    } finally {
      btnIds.forEach((id) => {
        const b = $(id);
        if (b) { b.disabled = false; b.textContent = b._orig || "Sync Excel & Word"; }
      });
    }
  }

  // ── Bootstrap ─────────────────────────────────────────────────────
  async function bootstrap(opts = {}) {
    try {
      const headers = await getAuthHeaders();
      const { res, data } = await fetchJson("/api/bootstrap", { headers });
      if (!res.ok || !data.ok) throw new Error(data.error || `Bootstrap failed (${res.status})`);
      state.mode = data.mode === "cloudflare" ? "cloudflare" : "local";
      state.storage = data.storage || (state.mode === "cloudflare" ? "browser" : "local");
      state.authEnabled = Boolean(data.authEnabled);
      state.dbEnabled = Boolean(data.dbEnabled);
      state.publishableKey = data.publishableKey || "";
      state.frontendApiUrl = data.frontendApiUrl || "";
      state.user = data.user || null;
      state.certsMeta = data.certs;
      state.config = data.config;
      state.bankIndex = data.bankIndex;
      state.studyPlan = data.studyPlan || { days: [], certWindows: [] };
      state.progress = data.progress;

      if (isCloudMode()) {
        if (!opts.skipClerkInit && state.authEnabled) {
          const signedInNow = await initClerkAuth();
          if (signedInNow && !data.authenticated) {
            await bootstrap({ skipClerkInit: true });
            return;
          }
        }
        if (state.authEnabled && !data.authenticated) {
          renderAuthControls();
          showAuthGate();
          return;
        }
        showDashboard();
        if (!isCloudSynced()) {
          try {
            const savedProg = localStorage.getItem(LS_KEY);
            if (savedProg) state.progress = mergeSavedProgress(state.progress, JSON.parse(savedProg));
          } catch (_) {}
          try {
            const savedCfg = localStorage.getItem(LS_CONFIG_KEY);
            if (savedCfg) state.config = { ...state.config, ...JSON.parse(savedCfg) };
          } catch (_) {}
        }
        renderAuthControls();
        applyCloudUiState();
      } else {
        showDashboard();
        const pill = $("saveStatus");
        if (pill) {
          pill.textContent = "Disk Synced";
          pill.className = "status-pill status-ok";
        }
      }

      state.progress.dailyPlanProgress = state.progress.dailyPlanProgress || {};
      state.exports = data.exports;
      state.activeCert = state.progress.activeCert || "CCAO-F";
      state.muted = state.config?.audioWarningsEnabled === false;
      $("muteToggle").checked = state.muted;
      renderDashboard();
    } catch (err) {
      const pill = $("saveStatus");
      if (pill) {
        pill.textContent = "Offline / Error";
        pill.className = "status-pill status-warn";
      }
      showToast(`Failed to connect to server: ${err.message}`, "err");
      const fallback = localStorage.getItem(LS_KEY);
      if (fallback) {
        state.progress = JSON.parse(fallback);
      }
    }
  }

  // ── 8-Week Depth + Mastery Daily Plan Tracker ─────────────────────
  function getActivePlanDay() {
    const days = state.studyPlan?.days || [];
    if (!days.length) return null;
    if (state.selectedPlanDate) {
      const found = days.find((d) => d.date === state.selectedPlanDate);
      if (found) return found;
    }
    const today = todayStr();
    const matchToday = days.find((d) => d.date === today);
    if (matchToday) return matchToday;
    const certDays = days.filter((d) => d.cert === state.activeCert);
    return certDays[0] || days[0];
  }

  function renderDailyPlan() {
    const days = state.studyPlan?.days || [];
    if (!days.length) {
      $("dailyPlanSection").classList.add("hidden");
      return;
    }
    $("dailyPlanSection").classList.remove("hidden");
    const dpMap = state.progress.dailyPlanProgress || {};

    let doneTotal = 0;
    const totalPhases = days.length * 4;
    days.forEach((d) => {
      const p = dpMap[d.date] || {};
      ["learn", "build", "drill", "lock"].forEach((k) => { if (p[k]) doneTotal += 1; });
    });
    const pct = totalPhases ? Math.round((doneTotal / totalPhases) * 100) : 0;
    $("planProgressBadge").textContent = `${doneTotal}/${totalPhases} Phases (${pct}%)`;

    const day = getActivePlanDay();
    if (!day) return;
    const curProg = dpMap[day.date] || {};
    const dayDone = ["learn", "build", "drill", "lock"].filter((k) => curProg[k]).length;

    $("todayPlanCard").innerHTML = `
      <div class="today-plan-top">
        <div>
          <span class="chip" style="background:${getCertMeta(day.cert)?.accent || "var(--accent)"};color:#fff">Week ${day.week} · Day ${day.dayNumber}/${days.length}</span>
          <span class="chip chip-soft">${esc(day.date)}</span>
          <span class="chip chip-type">${esc(day.cert)}</span>
          ${day.isExamDay ? `<span class="chip chip-warn">EXAM DAY</span>` : ""}
          <strong style="margin-left:0.35rem">${esc(day.topicFocus)}</strong>
        </div>
        <div class="plan-head-actions">
          <span class="muted"><strong>${dayDone}/4</strong> done</span>
          ${day.setHint ? `<button class="btn btn-sm btn-primary" id="btnLaunchPlanSet">Launch ${esc(day.setHint.replace(/_/g, " "))}</button>` : ""}
        </div>
      </div>
      <div class="phase-grid">
        ${["learn", "build", "drill", "lock"].map((pk) => {
          const pinfo = day.phases?.[pk] || {};
          const checked = Boolean(curProg[pk]);
          return `
            <div class="phase-card ${checked ? "done" : ""}" data-phase-card="${pk}">
              <div class="phase-card-head">
                <label><input type="checkbox" data-phase-check="${pk}" ${checked ? "checked" : ""} /> ${esc(pinfo.label || pk)}</label>
                <span>${checked ? "✓" : ""}</span>
              </div>
              <div class="phase-task">${esc(pinfo.task || "")}</div>
            </div>`;
        }).join("")}
      </div>`;

    const lp = $("btnLaunchPlanSet");
    if (lp) lp.addEventListener("click", () => launchSet(day.cert, day.setHint));

    $("todayPlanCard").querySelectorAll("[data-phase-check]").forEach((cb) => {
      cb.addEventListener("change", () => {
        const pk = cb.dataset.phaseCheck;
        state.progress.dailyPlanProgress = state.progress.dailyPlanProgress || {};
        state.progress.dailyPlanProgress[day.date] = state.progress.dailyPlanProgress[day.date] || {};
        state.progress.dailyPlanProgress[day.date][pk] = cb.checked;
        updateStreaks(day.cert);
        saveProgress();
        renderDailyPlan();
        renderOverallRibbon();
      });
    });
    $("todayPlanCard").querySelectorAll("[data-phase-card]").forEach((card) => {
      card.addEventListener("click", (e) => {
        if (e.target.tagName === "INPUT" || e.target.tagName === "LABEL") return;
        const cb = card.querySelector("input[type='checkbox']");
        if (cb) { cb.checked = !cb.checked; cb.dispatchEvent(new Event("change")); }
      });
    });

    // Roadmap toggle & filter
    $("planFilterCert").classList.toggle("active", state.planFilter === "cert");
    $("planFilterAll").classList.toggle("active", state.planFilter === "all");
    $("btnToggleRoadmap").textContent = state.roadmapOpen ? "Hide Roadmap" : "Show Roadmap";
    const rwrap = $("roadmapWrap");
    rwrap.classList.toggle("hidden", !state.roadmapOpen);
    if (state.roadmapOpen) {
      const filtered = state.planFilter === "cert" ? days.filter((d) => d.cert === state.activeCert) : days;
      rwrap.innerHTML = `
        <table class="data-table">
          <thead><tr><th>Day</th><th>Date</th><th>Cert</th><th>Topic Focus</th><th>L·B·D·K</th><th>Done</th></tr></thead>
          <tbody>
            ${filtered.map((d) => {
              const dp = dpMap[d.date] || {};
              const cnt = ["learn", "build", "drill", "lock"].filter((k) => dp[k]).length;
              const cls = ["roadmap-row"];
              if (d.date === day.date) cls.push("selected");
              if (d.isExamDay) cls.push("exam-day");
              const dots = ["learn", "build", "drill", "lock"].map((k) => `<i class="pdot ${dp[k] ? "on" : ""}" title="${k}"></i>`).join("");
              return `
                <tr class="${cls.join(" ")}" data-plan-date="${d.date}" data-plan-cert="${d.cert}">
                  <td><strong>D${d.dayNumber}</strong> <span class="muted">W${d.week}</span></td>
                  <td>${d.date}</td>
                  <td><strong>${d.cert}</strong>${d.isExamDay ? " ★" : ""}</td>
                  <td>${esc(d.topicFocus)}</td>
                  <td><span class="phase-dots">${dots}</span></td>
                  <td>${cnt}/4</td>
                </tr>`;
            }).join("")}
          </tbody>
        </table>`;
      rwrap.querySelectorAll("[data-plan-date]").forEach((row) => {
        row.addEventListener("click", () => {
          state.selectedPlanDate = row.dataset.planDate;
          state.activeCert = row.dataset.planCert;
          renderDashboard();
        });
      });
    }
  }

  async function previewDailyEmail() {
    if (isCloudMode()) {
      showToast("Daily email preview requires the local Python server (server.py).", "err");
      return;
    }
    try {
      await saveProgress();
      const day = getActivePlanDay();
      const { res, data } = await fetchJson("/api/daily-report/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date: day?.date || null }),
      });
      if (!res.ok || !data.ok) throw new Error(data.error || "Preview failed");
      const r = data.report;
      $("dailyEmailSubject").textContent = r.subject;
      $("dailyEmailMetaInfo").textContent = `Plan Day ${r.dayNumber}/${r.totalDays || 58} (${r.planDate}) · ${r.dayDoneCount}/4 phases done today · ${r.overallPct}% overall plan`;
      $("dailyEmailFrame").srcdoc = r.htmlBody;
      $("dailyEmailModal").classList.remove("hidden");
    } catch (err) {
      showToast(`Email preview failed: ${err.message}`, "err");
    }
  }

  async function sendDailyEmail() {
    if (isCloudMode()) {
      showToast("Sending email digests requires the local Python server (server.py).", "err");
      return;
    }
    try {
      await saveProgress();
      const day = getActivePlanDay();
      const wantEmail = Boolean(state.config?.notifications?.gmailSmtpEnabled);
      const { res, data } = await fetchJson("/api/daily-report/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date: day?.date || null, email: wantEmail }),
      });
      if (!res.ok || !data.ok) {
        showToast(`Daily report saved; check SMTP/desktop: ${data.stderr || data.stdout}`, "err");
      } else {
        showToast("Daily progress digest triggered & snapshot saved to output/!", "ok");
      }
    } catch (err) {
      showToast(`Send failed: ${err.message}`, "err");
    }
  }

  function renderScheduleOverview() {
    const wrap = $("examScheduleOverview");
    if (!wrap) return;
    const certs = state.certsMeta?.certs || [];
    const windows = state.studyPlan?.certWindows || [];
    const winMap = Object.fromEntries(windows.map((w) => [w.cert, w]));
    const rows = certs.map((c) => {
      const cid = c.id;
      const cs = getCertState(cid);
      const bs = getBookingStatus(cid);
      const examDate = state.config?.examDates?.[cid] || c.examDate;
      const dLeft = daysUntil(examDate);
      const leftTxt = dLeft === null ? "" : (dLeft > 0 ? `in ${dLeft}d` : (dLeft === 0 ? "Today!" : `${Math.abs(dLeft)}d ago`));
      const tslot = state.config?.examTimeSlots?.[cid] || {};
      const checkIn = tslot.checkIn || c.examCheckIn || "15:15 IST";
      const winStr = tslot.window || c.examTimeSlot || "15:45 - 18:00 IST";
      const w = winMap[cid];
      const prepTxt = w ? `${w.start.slice(5)} → ${w.end.slice(5)} (${w.days}d)` : `${c.studyStart || ""} → ${examDate}`;
      const best = cs.bestScaledScore || 0;
      const active = cid === state.activeCert ? "active-row" : "";
      return `
        <tr class="sched-row ${active}" data-sched-cert="${cid}">
          <td><strong>#${c.order || c.week}</strong></td>
          <td><strong style="color:${c.accent}">${cid}</strong></td>
          <td>${esc(c.name)}<div class="sched-sub">${esc(prepTxt)} · ${c.officialQuestionCount} Qs</div></td>
          <td><strong>${c.durationMinutes}m</strong> active<div class="sched-sub">${c.seatTimeMinutes || 135}m seat (NDA+intro)</div></td>
          <td><strong>${esc(examDate)}</strong> <span class="sched-sub">(Sat)</span><div class="sched-sub">${esc(leftTxt)}</div></td>
          <td class="sched-time">${esc(winStr)}<div class="sched-sub">Check-in: ${esc(checkIn)}</div></td>
          <td>${best ? `<strong>${best}</strong>/1000` : `<span class="muted">—</span>`}</td>
        </tr>`;
    }).join("");

    wrap.innerHTML = `
      <div class="sched-head">
        <h2>Exam Schedule Plan <span class="chip chip-soft">All 4 Exams Booked · Jan 1 → Feb 27, 2027 · 14-Day Saturday Cadence</span></h2>
        <span class="muted">Click any row to open its track · 120m active exam + ~15m NDA/tutorial = 135m seat</span>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>#</th>
              <th>Code</th>
              <th>Certificate &amp; Prep Window</th>
              <th>Exam Length</th>
              <th>Exam Date</th>
              <th>Time Slot (IST)</th>
              <th>Best</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>`;

    wrap.querySelectorAll("[data-sched-cert]").forEach((tr) => {
      tr.addEventListener("click", () => {
        state.activeCert = tr.dataset.schedCert;
        state.progress.activeCert = state.activeCert;
        state.selectedPlanDate = null;
        saveProgress();
        renderDashboard();
      });
    });
  }

  // ── Dashboard Rendering ───────────────────────────────────────────
  function renderDashboard() {
    renderOverallRibbon();
    renderCertSwitcher();
    renderScheduleOverview();
    renderCertHero();
    renderDailyPlan();
    renderSetsGrid();
    renderDomainBars();
    renderAttemptsTable();

    const cs = getCertState(state.activeCert);
    const poolSet = new Set([...(cs.wrongIds || []), ...(cs.unsureIds || []), ...(cs.flaggedIds || [])]);
    $("mistakePoolBadge").textContent = poolSet.size;
    $("btnResumePaused").classList.toggle("hidden", !cs.pausedSession);
  }

  function renderOverallRibbon() {
    const certs = state.certsMeta.certs;
    let passed = 0, attemptsTotal = 0, scoreSum = 0, scoredCerts = 0;
    certs.forEach((c) => {
      const cs = getCertState(c.id);
      attemptsTotal += (cs.attempts || []).length;
      if (cs.bestScaledScore > 0) {
        scoreSum += cs.bestScaledScore;
        scoredCerts += 1;
      }
      if (cs.bestScaledScore >= c.passingScore) passed += 1;
    });
    $("overallAvgScore").textContent = scoredCerts ? `${Math.round(scoreSum / scoredCerts)} / 1000` : "—";
    $("overallPassed").textContent = `${passed} / ${certs.length}`;
    $("overallBankCount").textContent = state.bankIndex?.totalQuestions || 0;
    $("overallAttempts").textContent = attemptsTotal;
    $("overallStreak").textContent = `${state.progress.overallStreakDays || 0} days`;
  }

  function getBookingStatus(certId) {
    const manual = state.config?.examBookingStatus?.[certId] || "unbooked";
    if (manual === "booked") return { key: "booked", label: "Booked", cls: "book-booked" };
    const gate = Number(state.config?.readyToBookScore || 800);
    const cs = getCertState(certId);
    const bestMock = (cs.attempts || [])
      .filter((a) => a.setId === "set_07_full_mock")
      .reduce((m, a) => Math.max(m, a.scaledScore || 0), 0);
    if (bestMock >= gate) return { key: "ready", label: `Ready to Book (≥${gate})`, cls: "book-ready" };
    return { key: "unbooked", label: "Unbooked (Book at ≥800)", cls: "book-unbooked" };
  }

  function renderCertSwitcher() {
    const wrap = $("certSwitcher");
    wrap.innerHTML = state.certsMeta.certs.map((c) => {
      const cs = getCertState(c.id);
      const best = cs.bestScaledScore || 0;
      const pct = Math.min(100, Math.round((best / 1000) * 100));
      const active = c.id === state.activeCert ? "active" : "";
      const bankQ = state.bankIndex?.certs?.[c.id]?.totalQuestions || 0;
      const bs = getBookingStatus(c.id);
      return `
        <button class="cert-tab ${active}" data-cert="${c.id}" style="--cert-accent:${c.accent}">
          <div class="cert-tab-top">
            <span class="cert-code">${c.id}</span>
            <span class="cert-week">Week ${c.week}</span>
          </div>
          <div class="cert-name-sm">${esc(c.shortName)}</div>
          <div class="cert-score-row">
            <span>${best ? `Best ${best}` : `${bankQ} Qs`}</span>
            <span>${esc(state.config?.examDates?.[c.id] || c.examDate)}</span>
          </div>
          <div class="mini-bar"><span style="width:${best ? pct : 0}%"></span></div>
        </button>`;
    }).join("");

    wrap.querySelectorAll(".cert-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.activeCert = btn.dataset.cert;
        state.progress.activeCert = state.activeCert;
        state.selectedPlanDate = null;
        saveProgress();
        renderDashboard();
      });
    });
  }

  function renderCertHero() {
    const c = getCertMeta(state.activeCert);
    const examDate = state.config?.examDates?.[c.id] || c.examDate;
    const dLeft = daysUntil(examDate);
    const countdown = dLeft === null ? "" : (dLeft > 0 ? `${dLeft} days away` : (dLeft === 0 ? "Exam Today!" : `${Math.abs(dLeft)}d past`));
    const cs = getCertState(c.id);
    const bs = getBookingStatus(c.id);
    const hero = $("certHero");
    hero.style.borderLeftColor = c.accent;
    hero.innerHTML = `
      <div class="hero-main">
        <div class="hero-meta">
          <span class="chip" style="background:${c.accent};color:#fff">Week ${c.week}</span>
          <span class="chip chip-soft">${esc(c.tier)}</span>
          <span class="chip chip-soft">${esc(c.blueprintVersion)}</span>
          <span class="chip chip-type">${c.officialQuestionCount} Qs (${c.scoredCount} scored${c.unscoredCount ? ` + ${c.unscoredCount} unscored` : ""})</span>
        </div>
        <h1 class="hero-title">${esc(c.id)} — ${esc(c.name)}</h1>
        <p class="hero-desc">${esc(c.description)}</p>
        <div class="hero-bullets">
          ${(c.focusHighlights || []).map((h) => `<span class="chip chip-soft">${esc(h)}</span>`).join("")}
        </div>
      </div>
      <div class="hero-side">
        <div><strong>Exam Date (Sat):</strong> ${esc(examDate)} <span class="muted">(${esc(countdown)})</span></div>
        <div><strong>Check-in / Exam:</strong> ${esc(state.config?.examTimeSlots?.[c.id]?.checkIn || c.examCheckIn || "15:15 IST")} · <strong>${esc(state.config?.examTimeSlots?.[c.id]?.window || c.examTimeSlot || "15:45 - 18:00 IST")}</strong></div>
        <div><strong>Exam Length:</strong> ${c.durationMinutes} min active <span class="muted">(${c.seatTimeMinutes || 135} min seat w/ NDA/tutorial)</span></div>
        <div><strong>Passing Score:</strong> ${c.passingScore} / 1,000 · Fee: $${c.feeUsd}</div>
        <div><strong>Best Scaled:</strong> ${cs.bestScaledScore ? `<strong>${cs.bestScaledScore}</strong> / 1,000` : "Not attempted yet"}</div>
        <div><strong>Streak:</strong> ${cs.streakDays || 0} days · Attempts: ${(cs.attempts || []).length}</div>
        <div style="margin-top:0.45rem"><a href="${esc(c.sourceUrl)}" target="_blank" rel="noopener">Official Skilljar Path &nearr;</a></div>
      </div>`;
  }

  function renderSetsGrid() {
    const c = getCertMeta(state.activeCert);
    const cs = getCertState(c.id);
    const sets = state.bankIndex?.certs?.[c.id]?.sets || [];
    const wrap = $("setsGrid");
    const slotLabels = {
      morning: "Morning · Beginner",
      afternoon: "Afternoon · Intermediate",
      evening: "Evening · Advanced",
    };

    const cards = sets.map((s) => {
      const attForSet = (cs.attempts || []).filter((a) => a.setId === s.setFile);
      const best = attForSet.length ? Math.max(...attForSet.map((a) => a.scaledScore || 0)) : 0;
      const isMock = s.slot === "full_mock";
      const mins = s.recommendedMinutes;
      const badgeLabel = isMock ? `Official Full Mock #${s.setNumber - 6}` : (slotLabels[s.slot] || s.slot);
      return `
        <article class="set-card ${isMock ? "set-mock" : ""}">
          <div>
            <div class="set-card-top">
              <span class="slot-badge slot-${s.slot}">${badgeLabel}</span>
              <span class="set-meta">${s.questionCount} Qs · ${mins}m</span>
            </div>
            <h3 class="set-title">${esc(s.title)}</h3>
            <div class="set-meta">Single: ${s.singleCount} · Multi: ${s.multiCount} · Diff: ${esc(s.difficulty)}</div>
          </div>
          <div class="set-card-top">
            <span class="set-score">${best ? `Best: ${best} ${best >= 720 ? "✓" : ""}` : "Unseen"}</span>
            <button class="btn btn-sm ${isMock ? "btn-accent" : "btn-primary"}" data-launch-set="${esc(s.setFile)}">
              ${attForSet.length ? "Retake" : "Start"}
            </button>
          </div>
        </article>`;
    });

    const poolCount = new Set([...(cs.wrongIds || []), ...(cs.unsureIds || []), ...(cs.flaggedIds || [])]).size;
    cards.push(`
      <article class="set-card set-night">
        <div>
          <div class="set-card-top">
            <span class="slot-badge slot-night">Night Revision · No Exam</span>
            <span class="set-meta">${state.config?.notifications?.slots?.night?.time || "21:30"} IST</span>
          </div>
          <h3 class="set-title">Mistake Drill + Cheat Sheet Review</h3>
          <div class="set-meta">Pulls wrong, unsure (lucky guesses!), and flagged items without touching unseen sets. Current pool: <strong>${poolCount}</strong>.</div>
        </div>
        <div class="set-actions">
          <button class="btn btn-sm btn-accent" id="cardStartDrill">Run Mistake Drill</button>
          <button class="btn btn-sm btn-ghost" id="cardOpenCheat">Open Cheat Sheet</button>
        </div>
      </article>`);

    wrap.innerHTML = cards.join("");

    wrap.querySelectorAll("[data-launch-set]").forEach((btn) => {
      btn.addEventListener("click", () => launchSet(c.id, btn.dataset.launchSet));
    });
    const cd = $("cardStartDrill");
    if (cd) cd.addEventListener("click", () => launchMistakeDrill(c.id));
    const cc = $("cardOpenCheat");
    if (cc) cc.addEventListener("click", openCheatSheet);
  }

  function renderDomainBars() {
    const c = getCertMeta(state.activeCert);
    const cs = getCertState(c.id);
    const qstats = cs.questionStats || {};
    const domCounts = state.bankIndex?.certs?.[c.id]?.domainCounts || {};
    $("domainMetaNote").textContent = `${c.domains.length} official domains`;

    const wrap = $("domainBars");
    wrap.innerHTML = c.domains.map((d) => {
      let ans = 0, cor = 0;
      Object.values(qstats).forEach((st) => {
        if (st.domain === d.name) {
          ans += st.attempts || 0;
          cor += st.correct || 0;
        }
      });
      const pct = ans ? Math.round((cor / ans) * 100) : 0;
      const color = !ans ? "#94a3b8" : (pct >= 80 ? "#16a34a" : (pct >= 72 ? "#d97706" : "#dc2626"));
      return `
        <div class="domain-row">
          <div class="domain-row-top">
            <span class="domain-name">${d.id}. ${esc(d.name)} <span class="muted">(${d.weight}%)</span></span>
            <span><strong>${ans ? `${pct}%` : "—"}</strong> <span class="muted">(${cor}/${ans} · bank ${domCounts[d.name] || 0})</span></span>
          </div>
          <div class="domain-bar"><span style="width:${ans ? pct : 0}%;background:${color}"></span></div>
        </div>`;
    }).join("");
  }

  function renderAttemptsTable() {
    const cs = getCertState(state.activeCert);
    const attempts = [...(cs.attempts || [])].reverse().slice(0, 12);
    const wrap = $("attemptsWrap");
    if (!attempts.length) {
      wrap.innerHTML = `<p class="muted">No attempts recorded yet for ${esc(state.activeCert)}. Launch any Morning, Afternoon, Evening, or Full Mock set to begin.</p>`;
      return;
    }
    wrap.innerHTML = `
      <table class="data-table">
        <thead>
          <tr><th>Set</th><th>Mode</th><th>Raw</th><th>Scaled</th><th>Status</th><th>U / F</th></tr>
        </thead>
        <tbody>
          ${attempts.map((a) => `
            <tr>
              <td><strong>${esc(a.setTitle || a.setId)}</strong><br/><span class="muted">${esc((a.completedAt || "").slice(0, 16).replace("T", " "))}</span></td>
              <td>${esc(a.mode)}</td>
              <td>${a.correctCount}/${a.totalCount} (${Math.round(a.rawPct)}%)</td>
              <td><strong>${a.scaledScore}</strong></td>
              <td><span class="${a.scaledScore >= 720 ? "pill-pass" : "pill-fail"}">${a.scaledScore >= 720 ? "PASS" : "FAIL"}</span></td>
              <td>${a.unsureCount || 0} / ${a.flaggedCount || 0}</td>
            </tr>`).join("")}
        </tbody>
      </table>`;
  }

  // ── Session Launchers ─────────────────────────────────────────────
  async function launchSet(certId, setFile) {
    try {
      const headers = await getAuthHeaders();
      const { res, data } = await fetchJson(`/api/questions/${encodeURIComponent(certId)}?set=${encodeURIComponent(setFile)}`, { headers });
      if (!res.ok || !data.ok || !data.questions.length) throw new Error(data.error || "No questions found");
      const setMeta = (state.bankIndex?.certs?.[certId]?.sets || []).find((s) => s.setFile === setFile) || {};
      const mins = setMeta.recommendedMinutes || 25;
      startSession({
        certId,
        setId: setFile,
        setTitle: setMeta.title || setFile,
        mode: state.launchMode,
        isDrill: false,
        questions: data.questions,
        durationSeconds: state.launchMode === "study" ? 0 : mins * 60,
        remainingSeconds: state.launchMode === "study" ? 0 : mins * 60,
      });
    } catch (err) {
      showToast(`Could not load set: ${err.message}`, "err");
    }
  }

  async function launchMistakeDrill(certId) {
    try {
      let questions = [];
      if (isCloudMode()) {
        questions = await buildMistakePoolQuestions(certId);
      } else {
        const { res, data } = await fetchJson(`/api/questions/mistake-pool/${encodeURIComponent(certId)}`);
        if (!res.ok || !data.ok) throw new Error(data.error || "Could not load mistake pool");
        questions = data.questions || [];
      }
      if (!questions.length) {
        showToast("Your mistake, unsure, and flagged pool is empty — nice! Tag tricky guesses with U during exams.", "ok");
        return;
      }
      const mins = Math.max(10, questions.length * 2);
      startSession({
        certId,
        setId: "mistake_drill",
        setTitle: `Mistake & Weak-Area Drill (${certId})`,
        mode: "study",
        isDrill: true,
        questions,
        durationSeconds: mins * 60,
        remainingSeconds: mins * 60,
      });
    } catch (err) {
      showToast(`Drill error: ${err.message}`, "err");
    }
  }

  function startSession(opts) {
    const cs = getCertState(opts.certId);
    state.warnedSet = new Set();
    state.session = {
      ...opts,
      startedAt: new Date().toISOString(),
      idx: opts.idx || 0,
      answers: opts.answers || {},
      eliminated: opts.eliminated || {},
      revealed: opts.revealed || {},
      flags: new Set(opts.flags || cs.flaggedIds || []),
      unsures: new Set(opts.unsures || []),
    };
    $("dashboardView").classList.add("hidden");
    $("examView").classList.remove("hidden");
    $("examCertBadge").textContent = opts.certId;
    $("examTitle").textContent = opts.setTitle;
    const modeTxt = opts.mode === "study" ? "Study Mode (Untimed Coach)" : `Exam Mode (${Math.round(opts.durationSeconds / 60)}m Standard)`;
    $("examSubtitle").textContent = modeTxt;
    $("btnExamMute").textContent = state.muted ? "Muted" : "Sound On";

    startTimer();
    renderQuestion();
  }

  function startTimer() {
    clearInterval(state.timerHandle);
    const box = $("timerBox");
    if (!state.session || state.session.mode === "study") {
      $("timerValue").textContent = "STUDY";
      box.className = "timer-box";
      return;
    }
    const tick = () => {
      if (!state.session) return;
      state.session.remainingSeconds = Math.max(0, state.session.remainingSeconds - 1);
      const rem = state.session.remainingSeconds;
      $("timerValue").textContent = formatMMSS(rem);
      box.className = "timer-box" + (rem <= 300 ? " timer-crit" : (rem <= 600 ? " timer-warn" : ""));

      [1800, 600, 300].forEach((mark) => {
        if (rem === mark && !state.warnedSet.has(mark) && state.session.durationSeconds > mark) {
          state.warnedSet.add(mark);
          const mins = mark / 60;
          playBeep(mins === 5 ? 880 : 660, 0.3);
          showToast(`Timer warning: ${mins} minutes remaining!`);
        }
      });
      if (rem === 0) {
        clearInterval(state.timerHandle);
        playBeep(440, 0.6);
        showToast("Time is up! Submitting exam...", "err");
        submitExam();
      }
    };
    $("timerValue").textContent = formatMMSS(state.session.remainingSeconds);
    state.timerHandle = setInterval(tick, 1000);
  }

  function renderQuestion() {
    const sess = state.session;
    if (!sess) return;
    const q = sess.questions[sess.idx];
    const sel = sess.answers[q.id] || [];
    const elim = sess.eliminated[q.id] || [];
    const isRevealed = Boolean(sess.revealed[q.id]);

    $("qCounter").textContent = `Question ${sess.idx + 1} of ${sess.questions.length}`;
    $("qDomainChip").textContent = q.domain;
    $("qDiffChip").textContent = q.difficulty;
    $("qTypeChip").textContent = q.type === "multi" ? `Select ${q.selectCount === 2 ? "TWO" : "THREE"}` : "Single Response";
    const mc = $("qMistakeChip");
    if (q.mistakeReasons && q.mistakeReasons.length) {
      mc.textContent = "Pool: " + q.mistakeReasons.join(", ");
      mc.classList.remove("hidden");
    } else {
      mc.classList.add("hidden");
    }

    $("btnToggleFlag").className = "tag-btn" + (sess.flags.has(q.id) ? " active-flag" : "");
    $("btnToggleUnsure").className = "tag-btn" + (sess.unsures.has(q.id) ? " active-unsure" : "");

    $("qPrompt").textContent = q.prompt;
    $("qSelectHint").textContent = q.type === "multi"
      ? `Select exactly ${q.selectCount} options (${sel.length}/${q.selectCount} selected).`
      : "Select the single best answer.";

    const optWrap = $("optionsList");
    optWrap.innerHTML = q.options.map((opt, i) => {
      const isSel = sel.includes(i);
      const isElim = elim.includes(i);
      let cls = "option-card";
      if (isRevealed) {
        if (q.correctIndices.includes(i)) cls += " reveal-correct";
        else if (isSel) cls += " reveal-wrong";
      } else {
        if (isSel) cls += " selected";
        if (isElim) cls += " eliminated";
      }
      return `
        <div class="option-row">
          <button class="${cls}" data-opt="${i}" ${isRevealed ? "disabled" : ""}>
            <span class="opt-letter">${LETTERS[i]}</span>
            <span>${esc(opt)}</span>
          </button>
          <button class="opt-elim-btn" data-elim="${i}" title="Strike-through / Eliminate option ${LETTERS[i]}" ${isRevealed ? "disabled" : ""}>&times;</button>
        </div>`;
    }).join("");

    optWrap.querySelectorAll("[data-opt]").forEach((btn) => {
      btn.addEventListener("click", () => toggleOption(Number(btn.dataset.opt)));
    });
    optWrap.querySelectorAll("[data-elim]").forEach((btn) => {
      btn.addEventListener("click", () => toggleEliminate(Number(btn.dataset.elim)));
    });

    // Study mode coaching
    const studyAct = $("studyActions");
    const coach = $("coachingPanel");
    if (sess.mode === "study") {
      studyAct.classList.toggle("hidden", isRevealed);
      if (isRevealed) {
        const ok = arraysEqualSorted(sel, q.correctIndices);
        const corrLetters = q.correctIndices.map((i) => LETTERS[i]).join(", ");
        coach.classList.remove("hidden");
        coach.innerHTML = `
          <div class="coach-verdict ${ok ? "pass" : "fail"}">
            ${ok ? "Correct!" : "Not quite."} Expected Answer: <strong>${corrLetters}</strong>
          </div>
          <div class="coach-block"><strong>Plain-English Concept:</strong> ${esc(q.concept)}</div>
          <div class="coach-block"><strong>Exam Trap / What Candidates Miss:</strong> ${esc(q.missingCheck)}</div>
          <div class="coach-block">
            <strong>Option Rationales:</strong>
            <ul class="coach-rats">
              ${q.optionRationales.map((r, ri) => `<li><strong>${LETTERS[ri]}.</strong> ${esc(r)}</li>`).join("")}
            </ul>
          </div>
          <div class="coach-block"><strong>Exam Clue Words:</strong>
            <div class="kp-wrap">${q.keyPoints.map((kp) => `<span class="kp-chip">${esc(kp)}</span>`).join("")}</div>
          </div>`;
      } else {
        coach.classList.add("hidden");
      }
    } else {
      studyAct.classList.add("hidden");
      coach.classList.add("hidden");
    }

    $("btnPrevQ").disabled = sess.idx === 0;
    $("btnNextQ").textContent = sess.idx === sess.questions.length - 1 ? "Review & Submit →" : "Next →";

    renderSideNav();
  }

  function toggleOption(idx) {
    const sess = state.session;
    if (!sess) return;
    const q = sess.questions[sess.idx];
    if (sess.revealed[q.id]) return;
    const cur = [...(sess.answers[q.id] || [])];
    if (q.type === "single") {
      sess.answers[q.id] = [idx];
    } else {
      const pos = cur.indexOf(idx);
      if (pos >= 0) cur.splice(pos, 1);
      else if (cur.length < q.selectCount) cur.push(idx);
      else {
        showToast(`This question allows ${q.selectCount} selections. Deselect one first.`);
        return;
      }
      sess.answers[q.id] = cur.sort((a, b) => a - b);
    }
    // Remove strike-through if user selects it
    if (sess.eliminated[q.id]) {
      sess.eliminated[q.id] = sess.eliminated[q.id].filter((x) => x !== idx);
    }
    renderQuestion();
  }

  function toggleEliminate(idx) {
    const sess = state.session;
    if (!sess) return;
    const q = sess.questions[sess.idx];
    const cur = new Set(sess.eliminated[q.id] || []);
    if (cur.has(idx)) cur.delete(idx);
    else cur.add(idx);
    sess.eliminated[q.id] = [...cur];
    renderQuestion();
  }

  function toggleFlag() {
    const sess = state.session;
    if (!sess) return;
    const qid = sess.questions[sess.idx].id;
    if (sess.flags.has(qid)) sess.flags.delete(qid);
    else sess.flags.add(qid);
    renderQuestion();
  }

  function toggleUnsure() {
    const sess = state.session;
    if (!sess) return;
    const qid = sess.questions[sess.idx].id;
    if (sess.unsures.has(qid)) sess.unsures.delete(qid);
    else sess.unsures.add(qid);
    renderQuestion();
  }

  function revealCurrentStudy() {
    const sess = state.session;
    if (!sess || sess.mode !== "study") return;
    const q = sess.questions[sess.idx];
    if (!sess.answers[q.id] || sess.answers[q.id].length === 0) {
      showToast("Pick an answer first (or click Next to skip).");
      return;
    }
    sess.revealed[q.id] = true;
    renderQuestion();
  }

  function renderSideNav() {
    const sess = state.session;
    const answeredCount = sess.questions.filter((q) => (sess.answers[q.id] || []).length > 0).length;
    $("navProgressText").textContent = `${answeredCount} / ${sess.questions.length}`;
    const grid = $("navGrid");
    grid.innerHTML = sess.questions.map((q, i) => {
      const cls = ["nav-btn"];
      if ((sess.answers[q.id] || []).length > 0) cls.push("answered");
      if (sess.flags.has(q.id)) cls.push("flagged");
      if (sess.unsures.has(q.id)) cls.push("unsure");
      if (i === sess.idx) cls.push("current");
      return `<button class="${cls.join(" ")}" data-jump="${i}">${i + 1}</button>`;
    }).join("");
    grid.querySelectorAll("[data-jump]").forEach((btn) => {
      btn.addEventListener("click", () => {
        sess.idx = Number(btn.dataset.jump);
        renderQuestion();
      });
    });
  }

  async function pauseAndExit() {
    const sess = state.session;
    if (!sess) return;
    clearInterval(state.timerHandle);
    const cs = getCertState(sess.certId);
    cs.pausedSession = {
      certId: sess.certId,
      setId: sess.setId,
      setTitle: sess.setTitle,
      mode: sess.mode,
      isDrill: sess.isDrill,
      durationSeconds: sess.durationSeconds,
      remainingSeconds: sess.remainingSeconds,
      idx: sess.idx,
      answers: sess.answers,
      eliminated: sess.eliminated,
      revealed: sess.revealed,
      flags: [...sess.flags],
      unsures: [...sess.unsures],
      questionIds: sess.questions.map((q) => q.id),
    };
    await saveProgress();
    state.session = null;
    $("examView").classList.add("hidden");
    $("dashboardView").classList.remove("hidden");
    renderDashboard();
    showToast("Exam paused and saved safely to disk.", "ok");
  }

  async function resumePaused() {
    const cs = getCertState(state.activeCert);
    const p = cs.pausedSession;
    if (!p) return;
    try {
      let questions = [];
      if (p.isDrill && isCloudMode()) {
        questions = await buildMistakePoolQuestions(p.certId);
      } else {
        const url = p.isDrill
          ? `/api/questions/mistake-pool/${encodeURIComponent(p.certId)}`
          : `/api/questions/${encodeURIComponent(p.certId)}?set=${encodeURIComponent(p.setId)}`;
        const headers = await getAuthHeaders();
        const { res, data } = await fetchJson(url, { headers });
        if (!res.ok || !data.ok || !data.questions.length) throw new Error("Could not restore paused questions");
        questions = data.questions;
      }
      if (!questions.length) throw new Error("Could not restore paused questions");
      const qmap = new Map(questions.map((q) => [q.id, q]));
      const restored = (p.questionIds || []).map((id) => qmap.get(id)).filter(Boolean);
      const finalQs = restored.length ? restored : questions;
      cs.pausedSession = null;
      startSession({
        ...p,
        questions: finalQs,
      });
    } catch (err) {
      showToast(`Resume failed: ${err.message}`, "err");
    }
  }

  function openReviewModal() {
    const sess = state.session;
    if (!sess) return;
    const total = sess.questions.length;
    const ans = sess.questions.filter((q) => (sess.answers[q.id] || []).length > 0).length;
    const unans = total - ans;
    const fl = sess.questions.filter((q) => sess.flags.has(q.id)).length;
    const un = sess.questions.filter((q) => sess.unsures.has(q.id)).length;
    $("reviewStats").innerHTML = `
      <div class="rstat"><strong>${ans}</strong>Answered</div>
      <div class="rstat"><strong style="color:${unans ? "var(--err)" : "inherit"}">${unans}</strong>Unanswered</div>
      <div class="rstat"><strong style="color:var(--warn)">${fl}</strong>Flagged</div>
      <div class="rstat"><strong style="color:#6d28d9">${un}</strong>Unsure / Guess</div>`;
    $("reviewGrid").innerHTML = sess.questions.map((q, i) => {
      const cls = ["nav-btn"];
      if ((sess.answers[q.id] || []).length > 0) cls.push("answered");
      if (sess.flags.has(q.id)) cls.push("flagged");
      if (sess.unsures.has(q.id)) cls.push("unsure");
      return `<button class="${cls.join(" ")}" data-rjump="${i}">${i + 1}</button>`;
    }).join("");
    $("reviewGrid").querySelectorAll("[data-rjump]").forEach((btn) => {
      btn.addEventListener("click", () => {
        sess.idx = Number(btn.dataset.rjump);
        $("reviewModal").classList.add("hidden");
        renderQuestion();
      });
    });
    $("reviewModal").classList.remove("hidden");
  }

  async function submitExam() {
    clearInterval(state.timerHandle);
    $("reviewModal").classList.add("hidden");
    const sess = state.session;
    if (!sess) return;

    const cs = getCertState(sess.certId);
    const wrongSet = new Set(cs.wrongIds || []);
    const unsureSet = new Set(cs.unsureIds || []);
    const flagSet = new Set(cs.flaggedIds || []);

    let correctCount = 0;
    let unsureCount = 0;
    let flaggedCount = 0;
    const domainStats = {};
    const items = sess.questions.map((q) => {
      const sel = sess.answers[q.id] || [];
      const isOk = arraysEqualSorted(sel, q.correctIndices);
      const isUnsure = sess.unsures.has(q.id);
      const isFlagged = sess.flags.has(q.id);
      if (isOk) correctCount += 1;
      if (isUnsure) unsureCount += 1;
      if (isFlagged) flaggedCount += 1;

      // Update per-question stats
      if (!cs.questionStats[q.id]) {
        cs.questionStats[q.id] = { domain: q.domain, attempts: 0, correct: 0, lastResult: null };
      }
      cs.questionStats[q.id].attempts += 1;
      if (isOk) cs.questionStats[q.id].correct += 1;
      cs.questionStats[q.id].lastResult = isOk ? "correct" : "wrong";

      // Update mistake/unsure/flagged review pools
      if (isOk) wrongSet.delete(q.id);
      else wrongSet.add(q.id);

      if (isUnsure) unsureSet.add(q.id);
      else if (sess.isDrill && isOk) unsureSet.delete(q.id);

      if (isFlagged) flagSet.add(q.id);
      else flagSet.delete(q.id);

      if (!domainStats[q.domain]) domainStats[q.domain] = { correct: 0, total: 0 };
      domainStats[q.domain].total += 1;
      if (isOk) domainStats[q.domain].correct += 1;

      return { q, sel, isOk, isUnsure, isFlagged };
    });

    const totalCount = sess.questions.length;
    const rawPct = totalCount ? (correctCount / totalCount) * 100 : 0;
    const scaledScore = computeScaledScore(correctCount, totalCount);

    cs.wrongIds = [...wrongSet];
    cs.unsureIds = [...unsureSet];
    cs.flaggedIds = [...flagSet];
    cs.pausedSession = null;
    if (!sess.isDrill && scaledScore > (cs.bestScaledScore || 0)) {
      cs.bestScaledScore = scaledScore;
    }
    cs.attempts.push({
      completedAt: new Date().toISOString(),
      setId: sess.setId,
      setTitle: sess.setTitle,
      mode: sess.mode,
      correctCount,
      totalCount,
      rawPct: Number(rawPct.toFixed(1)),
      scaledScore,
      unsureCount,
      flaggedCount,
    });
    updateStreaks(sess.certId);
    await saveProgress();

    state.lastResult = {
      certId: sess.certId,
      setTitle: sess.setTitle,
      correctCount,
      totalCount,
      rawPct,
      scaledScore,
      unsureCount,
      flaggedCount,
      domainStats,
      items,
    };
    state.resultFilter = "all";
    renderResultsModal();
    $("resultsModal").classList.remove("hidden");
  }

  function renderResultsModal() {
    const r = state.lastResult;
    if (!r) return;
    const pass = r.scaledScore >= 720;
    $("resultsHero").innerHTML = `
      <div>
        <div class="muted">${esc(r.certId)} · ${esc(r.setTitle)}</div>
        <div class="score-big ${pass ? "score-pass" : "score-fail"}">${r.scaledScore} <span style="font-size:1.1rem;color:var(--muted)">/ 1,000</span></div>
        <div><span class="${pass ? "pill-pass" : "pill-fail"}">${pass ? "PASS (≥ 720)" : "BELOW 720"}</span> &nbsp; Raw: <strong>${r.correctCount}/${r.totalCount} (${r.rawPct.toFixed(1)}%)</strong></div>
      </div>
      <div style="text-align:right;font-size:0.86rem">
        <div><strong>Unsure / Lucky Guesses Tagged:</strong> ${r.unsureCount}</div>
        <div><strong>Flagged Items:</strong> ${r.flaggedCount}</div>
        <div class="muted">Wrong + Unsure + Flagged items are automatically queued in Mistake Drill.</div>
      </div>`;

    document.querySelectorAll(".rtab").forEach((t) => {
      t.classList.toggle("active", t.dataset.rf === state.resultFilter);
    });

    const body = $("resultsBody");
    if (state.resultFilter === "domains") {
      body.innerHTML = Object.entries(r.domainStats).map(([dom, st]) => {
        const pct = Math.round((st.correct / st.total) * 100);
        const col = pct >= 80 ? "#16a34a" : (pct >= 72 ? "#d97706" : "#dc2626");
        return `
          <div class="domain-row">
            <div class="domain-row-top">
              <span class="domain-name">${esc(dom)}</span>
              <span><strong>${pct}%</strong> (${st.correct}/${st.total})</span>
            </div>
            <div class="domain-bar"><span style="width:${pct}%;background:${col}"></span></div>
          </div>`;
      }).join("");
      return;
    }

    const filtered = r.items.filter((it) => {
      if (state.resultFilter === "wrong") return !it.isOk;
      if (state.resultFilter === "unsure") return it.isUnsure;
      if (state.resultFilter === "flagged") return it.isFlagged;
      return true;
    });

    if (!filtered.length) {
      body.innerHTML = `<p class="muted">No questions match this filter.</p>`;
      return;
    }

    body.innerHTML = filtered.map((it) => {
      const q = it.q;
      const yourL = it.sel.length ? it.sel.map((i) => LETTERS[i]).join(", ") : "None";
      const corrL = q.correctIndices.map((i) => LETTERS[i]).join(", ");
      const tags = [];
      if (it.isUnsure) tags.push(`<span class="chip chip-warn">Unsure</span>`);
      if (it.isFlagged) tags.push(`<span class="chip chip-type">Flagged</span>`);
      return `
        <div class="res-item ${it.isOk ? "res-ok" : "res-wrong"}">
          <div style="display:flex;justify-content:space-between;gap:0.5rem;flex-wrap:wrap;margin-bottom:0.35rem">
            <strong>${esc(q.id)} · ${it.isOk ? "Correct" : "Incorrect"} (You: ${yourL} | Answer: ${corrL})</strong>
            <span>${tags.join(" ")}</span>
          </div>
          <div style="margin-bottom:0.45rem">${esc(q.prompt)}</div>
          <div class="coach-block"><strong>Concept:</strong> ${esc(q.concept)}</div>
          <div class="coach-block"><strong>Missing Check / Trap:</strong> ${esc(q.missingCheck)}</div>
          <ul class="coach-rats">
            ${q.optionRationales.map((rat, ri) => `<li><strong>${LETTERS[ri]}.</strong> ${esc(rat)}</li>`).join("")}
          </ul>
          <div class="kp-wrap">${q.keyPoints.map((kp) => `<span class="kp-chip">${esc(kp)}</span>`).join("")}</div>
        </div>`;
    }).join("");
  }

  function closeResultsToDashboard() {
    $("resultsModal").classList.add("hidden");
    $("examView").classList.add("hidden");
    $("dashboardView").classList.remove("hidden");
    state.session = null;
    renderDashboard();
  }

  // ── Settings Modal ────────────────────────────────────────────────
  function openSettings() {
    const cfg = state.config || {};
    const datesWrap = $("settingsExamDates");
    datesWrap.innerHTML = state.certsMeta.certs.map((c) => {
      const bval = cfg.examBookingStatus?.[c.id] || "unbooked";
      return `
      <div class="field-row">
        <label class="field">
          <span>Week ${c.week} — ${esc(c.id)} Target Saturday</span>
          <input type="date" data-exam-date="${c.id}" value="${esc(cfg.examDates?.[c.id] || c.examDate)}" />
        </label>
        <label class="field">
          <span>Status</span>
          <select data-booking-status="${c.id}">
            <option value="unbooked" ${bval === "unbooked" ? "selected" : ""}>Unbooked (Book at ≥800)</option>
            <option value="booked" ${bval === "booked" ? "selected" : ""}>Booked</option>
          </select>
        </label>
      </div>`;
    }).join("");

    const slots = cfg.notifications?.slots || {};
    $("settingsSlots").innerHTML = ["morning", "afternoon", "evening", "night", "daily_summary"].map((k) => {
      const s = slots[k] || {};
      return `
        <label class="field">
          <span>${esc(s.label || k)} (IST)</span>
          <input type="time" data-slot-time="${k}" value="${esc(s.time || "08:00")}" />
        </label>`;
    }).join("");

    $("setDailyHours").value = cfg.dailyStudyHours ?? 3.0;
    $("setRecipientEmail").value = cfg.notifications?.recipientEmail || "";
    $("setGmailSmtp").checked = Boolean(cfg.notifications?.gmailSmtpEnabled);
    $("notifyTestResult").textContent = "";
    $("settingsModal").classList.remove("hidden");
  }

  async function saveSettings() {
    const cfg = JSON.parse(JSON.stringify(state.config || {}));
    cfg.examDates = cfg.examDates || {};
    document.querySelectorAll("[data-exam-date]").forEach((inp) => {
      cfg.examDates[inp.dataset.examDate] = inp.value;
    });
    cfg.examBookingStatus = cfg.examBookingStatus || {};
    document.querySelectorAll("[data-booking-status]").forEach((sel) => {
      cfg.examBookingStatus[sel.dataset.bookingStatus] = sel.value;
    });
    cfg.notifications = cfg.notifications || { slots: {} };
    cfg.notifications.slots = cfg.notifications.slots || {};
    document.querySelectorAll("[data-slot-time]").forEach((inp) => {
      const k = inp.dataset.slotTime;
      cfg.notifications.slots[k] = cfg.notifications.slots[k] || {};
      cfg.notifications.slots[k].time = inp.value;
    });
    cfg.dailyStudyHours = Number($("setDailyHours").value || 3.0);
    cfg.notifications.recipientEmail = $("setRecipientEmail").value.trim();
    cfg.notifications.gmailSmtpEnabled = $("setGmailSmtp").checked;

    if (isCloudMode()) {
      try {
        localStorage.setItem(LS_CONFIG_KEY, JSON.stringify(cfg));
      } catch (_) {}
      if (isCloudSynced()) {
        try {
          const headers = await getAuthHeaders({ "Content-Type": "application/json" });
          const { res, data } = await fetchJson("/api/config", {
            method: "POST",
            headers,
            body: JSON.stringify(cfg),
          });
          if (!res.ok || !data.ok) throw new Error(data.error || "Failed to save");
          state.config = data.config || cfg;
          $("settingsModal").classList.add("hidden");
          renderDashboard();
          showToast("Settings saved to Neon cloud!", "ok");
          return;
        } catch (err) {
          showToast(`Cloud settings error (saved locally): ${err.message}`, "err");
        }
      }
      state.config = cfg;
      $("settingsModal").classList.add("hidden");
      renderDashboard();
      showToast("Settings saved in this browser.", "ok");
      return;
    }

    try {
      const { res, data } = await fetchJson("/api/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(cfg),
      });
      if (!res.ok || !data.ok) throw new Error(data.error || "Failed to save");
      state.config = data.config;
      $("settingsModal").classList.add("hidden");
      renderDashboard();
      showToast("Settings saved to data/config.json!", "ok");
    } catch (err) {
      showToast(`Settings error: ${err.message}`, "err");
    }
  }

  async function testNotification() {
    if (isCloudMode()) {
      $("notifyTestResult").textContent = "Requires the local Python server (server.py).";
      return;
    }
    $("notifyTestResult").textContent = "Sending...";
    try {
      const { data } = await fetchJson("/api/notify/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slot: "morning",
          title: "Claude Cert Prep Lab — Test Reminder",
          message: `Active track: ${state.activeCert}. Your local desktop reminder works!`,
        }),
      });
      $("notifyTestResult").textContent = data.ok ? "Sent! Check Windows notifications." : `Failed: ${data.stderr || data.stdout}`;
    } catch (err) {
      $("notifyTestResult").textContent = `Error: ${err.message}`;
    }
  }

  // ── Cheat Sheet Modal ─────────────────────────────────────────────
  function openCheatSheet() {
    const models = state.certsMeta?.models2026 || [];
    const clouds = state.certsMeta?.cloudDeploymentComparison || [];
    $("cheatSheetBody").innerHTML = `
      <h3>1. Late-2026 Claude Model Family (Tier + API IDs)</h3>
      <table class="data-table">
        <thead><tr><th>Family</th><th>API ID</th><th>In / Out (MTok)</th><th>Latency</th><th>Best Exam / Production Use Case</th></tr></thead>
        <tbody>
          ${models.map((m) => `<tr><td><strong>${esc(m.family)}</strong></td><td><code>${esc(m.apiId)}</code></td><td>${esc(m.inputPerMTok)} / ${esc(m.outputPerMTok)}</td><td>${esc(m.latency)}</td><td>${esc(m.bestFor)}</td></tr>`).join("")}
        </tbody>
      </table>

      <h3>2. Multi-Cloud Deployment Matrix</h3>
      <table class="data-table">
        <thead><tr><th>Platform</th><th>Auth</th><th>Strengths</th><th>Guardrails</th></tr></thead>
        <tbody>
          ${clouds.map((c) => `<tr><td><strong>${esc(c.platform)}</strong></td><td>${esc(c.auth)}</td><td>${esc(c.strengths)}</td><td>${esc(c.guardrails)}</td></tr>`).join("")}
        </tbody>
      </table>

      <h3>3. High-Yield Exam Clue-Word Triggers</h3>
      <table class="data-table">
        <thead><tr><th>Cert</th><th>Scenario Trigger</th><th>Best Answer Pattern</th></tr></thead>
        <tbody>
          <tr><td><strong>CCAO-F</strong></td><td>Hallucinations / high-stakes deliverable</td><td>Verify against source passages, ask Claude to flag uncertainty, add human sign-off.</td></tr>
          <tr><td><strong>CCAO-F</strong></td><td>Confidential / PII client data</td><td>Anonymize/redact PII first; verify enterprise zero-training workspace policy.</td></tr>
          <tr><td><strong>CCDV-F</strong></td><td>Large repeated system prompt / docs</td><td>Prompt Caching (<code>cache_control</code>) — put static prefix first, dynamic turn last.</td></tr>
          <tr><td><strong>CCDV-F</strong></td><td>Non-urgent bulk job (24h SLA)</td><td>Batch API for discounted asynchronous throughput rather than live concurrency.</td></tr>
          <tr><td><strong>CCDV-F</strong></td><td>Reasoning depth tuning</td><td>Adaptive Thinking <code>effort</code> (<code>low</code>/<code>medium</code>/<code>high</code>/<code>max</code>); legacy <code>budget_tokens</code>.</td></tr>
          <tr><td><strong>CCAR-P</strong></td><td>Cloud commit / compliance / RAG grounding</td><td>Bedrock / Vertex / Microsoft Foundry; separate retrieval recall vs faithfulness evals + Citations.</td></tr>
          <tr><td><strong>CCDV-P</strong></td><td>Hard policy gate before mutating tool</td><td>Agent SDK <code>PreToolUse</code> code hook + idempotency key + OpenTelemetry traces.</td></tr>
          <tr><td><strong>CCDV-P</strong></td><td>Cost spike / coding-agent fleet</td><td>Tier-route Haiku/Sonnet/Opus, sandbox git worktrees, enforce CI + human PR gates.</td></tr>
        </tbody>
      </table>
      <p class="small-note muted">Seat Time Note: ${esc(state.certsMeta?.seatTimeNote || "120 min active question timer + ~15 min Pearson VUE NDA, tutorial & survey (135 min total seat time).")}</p>`;
    $("cheatSheetModal").classList.remove("hidden");
  }

  // ── Event Wiring & Keyboard Shortcuts ─────────────────────────────
  function wireEvents() {
    $("btnSyncHeader").addEventListener("click", syncExports);
    $("btnSyncExam").addEventListener("click", syncExports);
    $("btnSyncResults").addEventListener("click", syncExports);
    $("btnOpenSettings").addEventListener("click", openSettings);
    $("btnSaveSettings").addEventListener("click", saveSettings);
    $("btnTestNotify").addEventListener("click", testNotification);
    $("btnOpenCheatSheet").addEventListener("click", openCheatSheet);
    $("btnPreviewDailyEmail").addEventListener("click", previewDailyEmail);
    $("btnSendDailyEmail").addEventListener("click", sendDailyEmail);
    $("btnDispatchEmailModal").addEventListener("click", sendDailyEmail);
    $("planFilterCert").addEventListener("click", () => { state.planFilter = "cert"; renderDailyPlan(); });
    $("planFilterAll").addEventListener("click", () => { state.planFilter = "all"; renderDailyPlan(); });
    $("btnToggleRoadmap").addEventListener("click", () => { state.roadmapOpen = !state.roadmapOpen; renderDailyPlan(); });

    $("modeExamBtn").addEventListener("click", () => {
      state.launchMode = "exam";
      $("modeExamBtn").classList.add("active");
      $("modeStudyBtn").classList.remove("active");
    });
    $("modeStudyBtn").addEventListener("click", () => {
      state.launchMode = "study";
      $("modeStudyBtn").classList.add("active");
      $("modeExamBtn").classList.remove("active");
    });

    $("muteToggle").addEventListener("change", (e) => {
      state.muted = e.target.checked;
    });
    $("btnExamMute").addEventListener("click", () => {
      state.muted = !state.muted;
      $("muteToggle").checked = state.muted;
      $("btnExamMute").textContent = state.muted ? "Muted" : "Sound On";
    });

    $("btnResumePaused").addEventListener("click", resumePaused);
    $("btnStartMistakeDrill").addEventListener("click", () => launchMistakeDrill(state.activeCert));
    $("btnToggleFlag").addEventListener("click", toggleFlag);
    $("btnToggleUnsure").addEventListener("click", toggleUnsure);
    $("btnCheckAnswer").addEventListener("click", revealCurrentStudy);
    $("btnPauseExam").addEventListener("click", pauseAndExit);
    $("btnOpenReview").addEventListener("click", openReviewModal);
    $("btnSubmitExam").addEventListener("click", submitExam);

    $("btnPrevQ").addEventListener("click", () => {
      if (state.session && state.session.idx > 0) {
        state.session.idx -= 1;
        renderQuestion();
      }
    });
    $("btnNextQ").addEventListener("click", () => {
      if (!state.session) return;
      if (state.session.idx < state.session.questions.length - 1) {
        state.session.idx += 1;
        renderQuestion();
      } else {
        openReviewModal();
      }
    });

    document.querySelectorAll("[data-close]").forEach((btn) => {
      btn.addEventListener("click", () => $(btn.dataset.close).classList.add("hidden"));
    });
    document.querySelectorAll(".rtab").forEach((tab) => {
      tab.addEventListener("click", () => {
        state.resultFilter = tab.dataset.rf;
        renderResultsModal();
      });
    });

    $("btnCloseResults").addEventListener("click", closeResultsToDashboard);
    $("btnBackDashboard").addEventListener("click", closeResultsToDashboard);
    $("btnDrillFromResults").addEventListener("click", () => {
      const cid = state.lastResult?.certId || state.activeCert;
      $("resultsModal").classList.add("hidden");
      launchMistakeDrill(cid);
    });

    // Keyboard shortcuts during exam view
    document.addEventListener("keydown", (e) => {
      if (!state.session) return;
      if (["INPUT", "TEXTAREA"].includes(document.activeElement?.tagName)) return;
      if (!$("reviewModal").classList.contains("hidden") || !$("resultsModal").classList.contains("hidden")) return;

      const key = e.key.toUpperCase();
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        if (state.session.idx > 0) { state.session.idx -= 1; renderQuestion(); }
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        if (state.session.idx < state.session.questions.length - 1) { state.session.idx += 1; renderQuestion(); }
        else openReviewModal();
      } else if (key === "F") {
        e.preventDefault();
        toggleFlag();
      } else if (key === "U") {
        e.preventDefault();
        toggleUnsure();
      } else if (e.key === "Enter" && state.session.mode === "study") {
        e.preventDefault();
        revealCurrentStudy();
      } else if (LETTERS.includes(key)) {
        const idx = LETTERS.indexOf(key);
        const q = state.session.questions[state.session.idx];
        if (idx < q.options.length) {
          e.preventDefault();
          toggleOption(idx);
        }
      }
    });
  }

  wireEvents();
  bootstrap();
})();
