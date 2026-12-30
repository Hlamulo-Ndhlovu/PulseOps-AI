/**
 * PulseOps AI — operations hub client
 * Vanilla ES6+ modules, localStorage persistence, n8n webhook Fetch wrapper,
 * mock engine, RBAC, hash routing, CSV export, and command palette.
 */

const STORAGE_KEY = "pulseops.v2";
const QUOTA_LIMIT = 5000;
const FETCH_TIMEOUT_MS = 60000;
const FETCH_RETRIES = 2;
const DEFAULT_WEBHOOK_PROD = "https://hlamzin.app.n8n.cloud/webhook/pulseops";
const DEFAULT_WEBHOOK_TEST = "https://hlamzin.app.n8n.cloud/webhook-test/pulseops";

const WORKFLOWS = {
  "lead-triage": {
    id: "lead-triage",
    name: "Incoming Lead Triage",
    sample: {
      name: "Amina Cole",
      email: "amina.cole@example.com",
      company: "Northline Logistics",
      message: "We need a quote for automating inbound freight leads this quarter.",
      source: "website-form"
    }
  },
  "ticket-classifier": {
    id: "ticket-classifier",
    name: "Support Ticket Classifier",
    sample: {
      ticketId: "TCK-20481",
      subject: "Cannot export invoices after the last release",
      body: "The export button spins and then returns a 500. Started this morning for finance users.",
      customerTier: "enterprise",
      channel: "email"
    }
  },
  "invoice-extractor": {
    id: "invoice-extractor",
    name: "Invoice Data Extractor",
    sample: {
      vendor: "Helios Cloud Ltd",
      invoiceText: "Invoice INV-8831 dated 2026-12-12. Subtotal 1840.00 USD. Tax 147.20. Total 1987.20. Line: GPU hours 160 x 11.50.",
      currency: "USD",
      receivedAt: "2026-12-13T09:14:00Z"
    }
  }
};

const ROUTES = {
  dashboard: { title: "Telemetry & Quota", kicker: "Live operations" },
  builder: { title: "Workflow Builder", kicker: "Trigger console" },
  runs: { title: "Run Inspector", kicker: "Audit log" },
  settings: { title: "Settings", kicker: "n8n connection" }
};

const RBAC = {
  admin: { run: true, operate: true, admin: true },
  operator: { run: true, operate: true, admin: false },
  viewer: { run: false, operate: false, admin: false }
};

/** In-memory app state, hydrated from localStorage on boot. */
const state = {
  route: "dashboard",
  role: "admin",
  mockMode: false,
  tenantName: "PulseOps Demo Tenant",
  webhookProd: DEFAULT_WEBHOOK_PROD,
  webhookTest: DEFAULT_WEBHOOK_TEST,
  webhookEnv: "production",
  apiSecret: "",
  quotaUsed: 1420,
  pipeline: defaultPipeline(),
  runs: [],
  selectedRunId: null,
  firing: false
};

const els = {};

/* -------------------------------------------------------------------------- */
/* Persistence                                                                */
/* -------------------------------------------------------------------------- */

function defaultPipeline() {
  return {
    trigger: "lead-triage",
    temperature: 0.2,
    strictness: "balanced",
    systemInstructions: "Return structured JSON only. Do not invent prices, dates, or promises. Flag anything that needs a human.",
    actions: { emailDraft: true, pushCrm: false, alertSlack: true }
  };
}

function seedRuns() {
  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;
  const seeds = [
    ["lead-triage", "completed", 842, 0.018, 6],
    ["ticket-classifier", "completed", 910, 0.021, 6],
    ["invoice-extractor", "failed", 1204, 0.0, 5],
    ["lead-triage", "completed", 776, 0.016, 5],
    ["ticket-classifier", "completed", 688, 0.014, 4],
    ["invoice-extractor", "completed", 1330, 0.027, 4],
    ["lead-triage", "completed", 801, 0.017, 3],
    ["ticket-classifier", "failed", 540, 0.0, 3],
    ["invoice-extractor", "completed", 1188, 0.024, 2],
    ["lead-triage", "completed", 734, 0.015, 2],
    ["ticket-classifier", "completed", 902, 0.019, 1],
    ["invoice-extractor", "completed", 1410, 0.029, 1],
    ["lead-triage", "completed", 690, 0.014, 0],
    ["ticket-classifier", "completed", 845, 0.018, 0]
  ];

  return seeds.map((row, index) => {
    const [workflow, status, latencyMs, costUsd, daysAgo] = row;
    const startedAt = new Date(now - daysAgo * day - index * 37 * 60 * 1000).toISOString();
    const request = buildRequestPayload(workflow, WORKFLOWS[workflow].sample, defaultPipeline(), `seed-${index + 1}`);
    const output = status === "completed" ? mockAiOutput(workflow, WORKFLOWS[workflow].sample, defaultPipeline()) : { error: "Upstream model timeout" };
    return {
      id: `run_seed_${index + 1}`,
      startedAt,
      workflow,
      status,
      latencyMs,
      costUsd,
      tokens: status === "completed" ? 180 + index * 7 : 40,
      mode: "mock",
      request,
      output,
      trace: buildTrace(workflow, status, latencyMs, defaultPipeline().actions)
    };
  });
}

function loadState() {
  try {
    const current = localStorage.getItem(STORAGE_KEY);
    const legacy = localStorage.getItem("pulseops.v1");
    const raw = current || legacy;
    if (!raw) {
      state.runs = seedRuns();
      persist();
      return;
    }
    const saved = JSON.parse(raw);
    state.role = saved.role || "admin";
    state.mockMode = current ? Boolean(saved.mockMode) : false;
    state.tenantName = saved.tenantName || state.tenantName;
    state.webhookProd = saved.webhookProd || DEFAULT_WEBHOOK_PROD;
    state.webhookTest = saved.webhookTest || DEFAULT_WEBHOOK_TEST;
    state.webhookEnv = saved.webhookEnv || "production";
    state.apiSecret = saved.apiSecret || "";
    state.quotaUsed = Number.isFinite(saved.quotaUsed) ? saved.quotaUsed : 1420;
    state.pipeline = { ...defaultPipeline(), ...(saved.pipeline || {}) };
    state.pipeline.actions = { ...defaultPipeline().actions, ...(saved.pipeline?.actions || {}) };
    state.runs = Array.isArray(saved.runs) ? saved.runs : seedRuns();
    persist();
  } catch (error) {
    console.warn("PulseOps: could not read localStorage, using seed data.", error);
    state.runs = seedRuns();
  }
}

function persist() {
  const snapshot = {
    role: state.role,
    mockMode: state.mockMode,
    tenantName: state.tenantName,
    webhookProd: state.webhookProd,
    webhookTest: state.webhookTest,
    webhookEnv: state.webhookEnv,
    apiSecret: state.apiSecret,
    quotaUsed: state.quotaUsed,
    pipeline: state.pipeline,
    runs: state.runs
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
}

function resetDemoData() {
  localStorage.removeItem(STORAGE_KEY);
  state.role = "admin";
  state.mockMode = false;
  state.tenantName = "PulseOps Demo Tenant";
  state.webhookProd = DEFAULT_WEBHOOK_PROD;
  state.webhookTest = DEFAULT_WEBHOOK_TEST;
  state.webhookEnv = "production";
  state.apiSecret = "";
  state.quotaUsed = 1420;
  state.pipeline = defaultPipeline();
  state.runs = seedRuns();
  persist();
}

/* -------------------------------------------------------------------------- */
/* RBAC                                                                       */
/* -------------------------------------------------------------------------- */

function can(action) {
  return Boolean(RBAC[state.role]?.[action]);
}

function applyRbac() {
  document.querySelectorAll("[data-rbac]").forEach((node) => {
    const needed = node.getAttribute("data-rbac");
    const allowed = can(needed);
    node.disabled = !allowed;
    node.setAttribute("aria-disabled", String(!allowed));
  });

  document.querySelectorAll("[data-rbac-field='admin']").forEach((node) => {
    node.disabled = !can("admin");
  });

  toggleNote("quota-rbac-note", !can("admin"));
  toggleNote("settings-rbac-note", !can("admin"));
  toggleNote("reset-rbac-note", !can("admin"));
  toggleNote("fire-rbac-note", !can("run"));

  els.roleLabel.textContent = capitalize(state.role);
  document.querySelectorAll("input[name='role']").forEach((input) => {
    input.checked = input.value === state.role;
  });
}

function toggleNote(id, show) {
  const node = document.getElementById(id);
  if (node) node.hidden = !show;
}

/* -------------------------------------------------------------------------- */
/* Routing                                                                    */
/* -------------------------------------------------------------------------- */

function parseRoute() {
  const hash = (location.hash || "#/dashboard").replace(/^#\/?/, "");
  const route = hash.split("?")[0] || "dashboard";
  return ROUTES[route] ? route : "dashboard";
}

function navigate(route) {
  location.hash = `#/${route}`;
}

function renderRoute() {
  state.route = parseRoute();
  const meta = ROUTES[state.route];
  els.viewTitle.textContent = meta.title;
  els.viewKicker.textContent = meta.kicker;

  document.querySelectorAll(".view").forEach((view) => {
    view.hidden = view.dataset.view !== state.route;
  });
  document.querySelectorAll(".nav-link").forEach((link) => {
    link.classList.toggle("is-active", link.dataset.route === state.route);
  });

  if (state.route === "dashboard") renderDashboard();
  if (state.route === "builder") renderBuilder();
  if (state.route === "runs") renderRuns();
  if (state.route === "settings") renderSettings();

  els.sidebar.classList.remove("is-open");
}

/* -------------------------------------------------------------------------- */
/* Dashboard                                                                  */
/* -------------------------------------------------------------------------- */

function completedRuns() {
  return state.runs.filter((run) => run.status === "completed");
}

function renderDashboard() {
  const runs = state.runs;
  const done = completedRuns();
  const failed = runs.filter((run) => run.status === "failed").length;
  const avg = done.length ? Math.round(done.reduce((sum, run) => sum + run.latencyMs, 0) / done.length) : 0;
  const success = runs.length ? Math.round((done.length / runs.length) * 1000) / 10 : 0;
  const used = Math.min(state.quotaUsed, QUOTA_LIMIT);
  const pct = Math.round((used / QUOTA_LIMIT) * 100);

  els.kpiRuns.textContent = String(runs.length);
  els.kpiLatency.textContent = String(avg);
  els.kpiTokens.textContent = used.toLocaleString();
  els.kpiSuccess.textContent = String(success);
  els.quotaBar.style.width = `${pct}%`;
  els.quotaProgress.setAttribute("aria-valuenow", String(used));
  els.kpiQuotaMeta.textContent = `${pct}% of the ${QUOTA_LIMIT.toLocaleString()} credit monthly cap`;
  els.kpiSuccessMeta.textContent = `${done.length} completed · ${failed} failed`;

  drawChart();
  renderMix();
}

function localDateKey(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function lastSevenDays() {
  const days = [];
  for (let i = 6; i >= 0; i -= 1) {
    const date = new Date();
    date.setHours(0, 0, 0, 0);
    date.setDate(date.getDate() - i);
    days.push(date);
  }
  return days;
}

function drawChart() {
  const svg = els.chart;
  const days = lastSevenDays();
  const width = 720;
  const height = 260;
  const pad = { top: 18, right: 16, bottom: 36, left: 36 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;

  const buckets = days.map((day) => {
    const key = localDateKey(day);
    const dayRuns = state.runs.filter((run) => localDateKey(new Date(run.startedAt)) === key);
    return {
      label: day.toLocaleDateString(undefined, { weekday: "short" }),
      completed: dayRuns.filter((run) => run.status === "completed").length,
      failed: dayRuns.filter((run) => run.status === "failed").length
    };
  });

  const max = Math.max(1, ...buckets.map((b) => b.completed + b.failed));
  const groupW = innerW / buckets.length;
  const barW = Math.min(28, groupW * 0.28);

  const bars = buckets.map((bucket, index) => {
    const x = pad.left + index * groupW + groupW / 2;
    const okH = (bucket.completed / max) * innerH;
    const failH = (bucket.failed / max) * innerH;
    const okY = pad.top + innerH - okH;
    const failY = okY - failH;
    return `
      <rect x="${x - barW - 2}" y="${okY}" width="${barW}" height="${okH}" rx="4" fill="#34d399"></rect>
      <rect x="${x + 2}" y="${failY}" width="${barW}" height="${failH}" rx="4" fill="#fb7185"></rect>
      <text x="${x}" y="${height - 12}" text-anchor="middle" fill="#93a0bb" font-size="12">${bucket.label}</text>
    `;
  }).join("");

  const ticks = [0, 0.5, 1].map((ratio) => {
    const y = pad.top + innerH - ratio * innerH;
    const value = Math.round(max * ratio);
    return `
      <line x1="${pad.left}" y1="${y}" x2="${width - pad.right}" y2="${y}" stroke="rgba(148,163,184,0.16)"></line>
      <text x="${pad.left - 8}" y="${y + 4}" text-anchor="end" fill="#93a0bb" font-size="11">${value}</text>
    `;
  }).join("");

  svg.innerHTML = `${ticks}${bars}`;
}

function renderMix() {
  const total = Math.max(1, state.runs.length);
  els.pipelineMix.innerHTML = Object.values(WORKFLOWS).map((workflow) => {
    const count = state.runs.filter((run) => run.workflow === workflow.id).length;
    const pct = Math.round((count / total) * 100);
    return `
      <li class="mix-item">
        <div class="mix-row"><span>${workflow.name}</span><span>${count} · ${pct}%</span></div>
        <div class="progress"><span class="progress-bar" style="width:${pct}%"></span></div>
      </li>
    `;
  }).join("");
}

/* -------------------------------------------------------------------------- */
/* Builder                                                                    */
/* -------------------------------------------------------------------------- */

function currentTrigger() {
  return document.querySelector("input[name='trigger']:checked")?.value || state.pipeline.trigger;
}

function readPipelineFromForm() {
  return {
    trigger: currentTrigger(),
    temperature: Number(els.temperature.value),
    strictness: els.strictness.value,
    systemInstructions: els.systemInstructions.value.trim(),
    actions: {
      emailDraft: els.actionEmail.checked,
      pushCrm: els.actionCrm.checked,
      alertSlack: els.actionSlack.checked
    }
  };
}

function renderBuilder() {
  const pipeline = state.pipeline;
  document.querySelectorAll("input[name='trigger']").forEach((input) => {
    input.checked = input.value === pipeline.trigger;
  });
  els.temperature.value = String(pipeline.temperature);
  els.tempReadout.textContent = Number(pipeline.temperature).toFixed(2);
  els.strictness.value = pipeline.strictness;
  els.systemInstructions.value = pipeline.systemInstructions;
  els.actionEmail.checked = pipeline.actions.emailDraft;
  els.actionCrm.checked = pipeline.actions.pushCrm;
  els.actionSlack.checked = pipeline.actions.alertSlack;
  if (!els.payloadEditor.value.trim()) {
    loadSamplePayload();
  }
}

function loadSamplePayload() {
  const trigger = currentTrigger();
  els.payloadEditor.value = JSON.stringify(WORKFLOWS[trigger].sample, null, 2);
  hidePayloadError();
}

function hidePayloadError() {
  els.payloadError.hidden = true;
  els.payloadError.textContent = "";
}

function parsePayloadEditor() {
  try {
    const parsed = JSON.parse(els.payloadEditor.value);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Payload must be a JSON object.");
    }
    hidePayloadError();
    return parsed;
  } catch (error) {
    els.payloadError.hidden = false;
    els.payloadError.textContent = error.message || "Invalid JSON.";
    return null;
  }
}

function setExecState(step, status) {
  const item = els.execSteps.querySelector(`[data-exec="${step}"]`);
  if (!item) return;
  item.dataset.state = status;
  item.querySelector("em").textContent = capitalize(status);
}

function resetExecStates() {
  ["trigger", "ai", "action"].forEach((step) => setExecState(step, "idle"));
  els.liveOutput.hidden = true;
  els.liveOutput.textContent = "";
}

async function fireWorkflow({ replayRequest } = {}) {
  if (!can("run")) {
    toast("Viewers cannot fire workflows.");
    return;
  }
  if (state.firing) return;

  const pipeline = replayRequest ? {
    trigger: replayRequest.workflow,
    temperature: replayRequest.ai?.temperature ?? state.pipeline.temperature,
    strictness: replayRequest.ai?.strictness ?? state.pipeline.strictness,
    systemInstructions: replayRequest.ai?.systemInstructions ?? state.pipeline.systemInstructions,
    actions: replayRequest.actions || state.pipeline.actions
  } : readPipelineFromForm();

  const payload = replayRequest ? replayRequest.payload : parsePayloadEditor();
  if (!payload) return;

  if (state.quotaUsed >= QUOTA_LIMIT) {
    toast("Quota exhausted. An Admin can reset the quota.");
    return;
  }

  state.firing = true;
  els.fireBtn.disabled = true;
  resetExecStates();
  setExecState("trigger", "pending");

  const runId = `run_${Date.now().toString(36)}`;
  const request = buildRequestPayload(pipeline.trigger, payload, pipeline, runId);
  const started = performance.now();

  const run = {
    id: runId,
    startedAt: new Date().toISOString(),
    workflow: pipeline.trigger,
    status: "running",
    latencyMs: 0,
    costUsd: 0,
    tokens: 0,
    mode: state.mockMode ? "mock" : "live",
    request,
    output: null,
    trace: []
  };
  state.runs.unshift(run);
  persist();
  renderRunsIfVisible();

  try {
    setExecState("trigger", "running");
    await wait(280);
    setExecState("trigger", "completed");
    setExecState("ai", "pending");
    await wait(180);
    setExecState("ai", "running");

    const result = state.mockMode
      ? await runMockEngine(pipeline, payload, runId)
      : await runLiveEngine(request);

    setExecState("ai", result.ok ? "completed" : "failed");
    setExecState("action", "pending");
    await wait(160);
    setExecState("action", result.ok ? "running" : "failed");
    await wait(220);
    setExecState("action", result.ok ? "completed" : "failed");

    const latencyMs = Math.round(performance.now() - started);
    run.status = result.ok ? "completed" : "failed";
    run.latencyMs = result.latencyMs || latencyMs;
    run.tokens = result.tokensUsed || estimateTokens(payload, result.output);
    run.costUsd = result.costUsd ?? Number((run.tokens * 0.00008).toFixed(4));
    run.output = result.output;
    run.trace = result.trace || buildTrace(pipeline.trigger, run.status, run.latencyMs, pipeline.actions);
    state.quotaUsed = Math.min(QUOTA_LIMIT, state.quotaUsed + run.tokens);
    persist();

    els.liveOutput.hidden = false;
    els.liveOutput.textContent = JSON.stringify(result.output, null, 2);
    toast(result.ok ? "Workflow completed." : "Workflow failed.");
  } catch (error) {
    run.status = "failed";
    run.latencyMs = Math.round(performance.now() - started);
    run.output = { error: error.message || "Request failed" };
    run.trace = buildTrace(pipeline.trigger, "failed", run.latencyMs, pipeline.actions);
    persist();
    setExecState("ai", "failed");
    setExecState("action", "failed");
    els.liveOutput.hidden = false;
    els.liveOutput.textContent = JSON.stringify(run.output, null, 2);
    toast(error.message || "Workflow failed.");
  } finally {
    state.firing = false;
    applyRbac();
    renderDashboard();
    renderRunsIfVisible();
  }
}

function buildRequestPayload(workflow, payload, pipeline, runId) {
  return {
    source: "pulseops-ai",
    action: "run",
    runId,
    tenant: state.tenantName,
    workflow,
    ai: {
      temperature: pipeline.temperature,
      strictness: pipeline.strictness,
      systemInstructions: pipeline.systemInstructions
    },
    actions: { ...pipeline.actions },
    payload
  };
}

/* -------------------------------------------------------------------------- */
/* Mock engine                                                                */
/* -------------------------------------------------------------------------- */

async function runMockEngine(pipeline, payload, runId) {
  const delay = 700 + Math.round(Math.random() * 900);
  await wait(delay);
  const output = mockAiOutput(pipeline.trigger, payload, pipeline);
  const tokensUsed = estimateTokens(payload, output);
  return {
    ok: true,
    runId,
    latencyMs: delay + 420,
    tokensUsed,
    costUsd: Number((tokensUsed * 0.00008).toFixed(4)),
    output,
    trace: buildTrace(pipeline.trigger, "completed", delay + 420, pipeline.actions)
  };
}

function mockAiOutput(workflow, payload, pipeline) {
  const actions = pipeline.actions;
  if (workflow === "lead-triage") {
    const text = `${payload.message || ""} ${payload.company || ""}`.toLowerCase();
    const intent = text.includes("quote") || text.includes("pricing") ? "quote" : text.includes("support") ? "support" : "needs-review";
    return {
      intent,
      urgency: intent === "quote" ? "high" : "medium",
      score: intent === "quote" ? 86 : 61,
      summary: `${payload.name || "A lead"} asked about ${intent} for ${payload.company || "their team"}.`,
      draftReply: actions.emailDraft
        ? `Hi ${payload.name || "there"}, thank you for the note. A specialist will confirm scope before any quote is written.`
        : null,
      crm: actions.pushCrm ? { upsert: true, stage: "qualified" } : { skipped: true },
      slack: actions.alertSlack ? { channel: "#ops-leads", text: `New ${intent} lead scored.` } : { skipped: true },
      reasoning: "Keyword and company context indicate commercial intent.",
      strictness: pipeline.strictness
    };
  }

  if (workflow === "ticket-classifier") {
    const text = `${payload.subject || ""} ${payload.body || ""}`.toLowerCase();
    const category = text.includes("invoice") || text.includes("export") ? "billing-ops" : "product-defect";
    const priority = payload.customerTier === "enterprise" ? "p1" : "p2";
    return {
      category,
      priority,
      slaHours: priority === "p1" ? 4 : 12,
      summary: payload.subject || "Support ticket classified.",
      draftReply: actions.emailDraft
        ? "Thanks for the report. We reproduced the export failure and are checking the finance role permissions."
        : null,
      crm: actions.pushCrm ? { upsert: true, queue: "support" } : { skipped: true },
      slack: actions.alertSlack ? { channel: "#ops-support", text: `${priority.toUpperCase()} ticket routed to ${category}.` } : { skipped: true },
      reasoning: "Enterprise tier plus a blocking export error raises priority.",
      strictness: pipeline.strictness
    };
  }

  const totalMatch = String(payload.invoiceText || "").match(/Total\s+([0-9]+(?:\.[0-9]+)?)/i);
  const invoiceMatch = String(payload.invoiceText || "").match(/INV-[0-9]+/i);
  return {
    vendor: payload.vendor || "Unknown vendor",
    invoiceNumber: invoiceMatch ? invoiceMatch[0] : "UNPARSED",
    currency: payload.currency || "USD",
    total: totalMatch ? Number(totalMatch[1]) : null,
    lineItems: [{ description: "Extracted from invoice text", amount: totalMatch ? Number(totalMatch[1]) : null }],
    draftReply: actions.emailDraft ? "Invoice received and queued for AP review." : null,
    crm: actions.pushCrm ? { upsert: true, object: "vendor-bill" } : { skipped: true },
    slack: actions.alertSlack ? { channel: "#ops-finance", text: "Invoice extracted and ready for review." } : { skipped: true },
    reasoning: "Totals and invoice identifiers were parsed from the supplied text.",
    strictness: pipeline.strictness
  };
}

function estimateTokens(payload, output) {
  const size = JSON.stringify(payload || {}).length + JSON.stringify(output || {}).length;
  return Math.max(80, Math.round(size / 3));
}

function buildTrace(workflow, status, latencyMs, actions) {
  const slice = Math.max(40, Math.round(latencyMs / 5));
  const actionStatus = status === "completed" ? "success" : "skipped";
  return [
    { node: "PulseOps Webhook", status: "success", durationMs: slice },
    { node: "Normalize Request", status: "success", durationMs: slice },
    { node: "PulseOps Agent", status: status === "completed" ? "success" : "error", durationMs: slice * 2 },
    { node: "Prepare Response JSON", status: status === "completed" ? "success" : "error", durationMs: slice },
    { node: "Send Email Draft", status: actions?.emailDraft ? actionStatus : "skipped", durationMs: actions?.emailDraft ? slice : 0 },
    { node: "Push to CRM", status: actions?.pushCrm ? actionStatus : "skipped", durationMs: actions?.pushCrm ? slice : 0 },
    { node: "Alert Slack", status: actions?.alertSlack ? actionStatus : "skipped", durationMs: actions?.alertSlack ? slice : 0 },
    { node: "Respond to Webhook", status: status === "completed" ? "success" : "error", durationMs: slice }
  ];
}

/* -------------------------------------------------------------------------- */
/* Live n8n Fetch wrapper                                                     */
/* -------------------------------------------------------------------------- */

function activeWebhookUrl() {
  return state.webhookEnv === "test" ? state.webhookTest : state.webhookProd;
}

async function fetchWithRetry(url, options, retries = FETCH_RETRIES) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const response = await fetch(url, { ...options, signal: controller.signal });
      clearTimeout(timer);
      if (!response.ok && attempt < retries && response.status >= 500) {
        await wait(300 * 2 ** attempt);
        continue;
      }
      return response;
    } catch (error) {
      clearTimeout(timer);
      lastError = error;
      if (attempt < retries) {
        await wait(300 * 2 ** attempt);
        continue;
      }
    }
  }
  throw lastError || new Error("Webhook request failed.");
}

function webhookHeaders() {
  const headers = { "Content-Type": "application/json", Accept: "application/json" };
  if (state.apiSecret) headers["X-API-Key"] = state.apiSecret;
  return headers;
}

async function runLiveEngine(request) {
  const url = activeWebhookUrl();
  if (!url) {
    throw new Error("Set an n8n webhook URL in Settings, or keep Demo / Mock Mode on.");
  }

  const started = performance.now();
  const response = await fetchWithRetry(url, {
    method: "POST",
    headers: webhookHeaders(),
    body: JSON.stringify(request)
  });

  const text = await response.text();
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }

  if (!response.ok) {
    throw new Error(data.message || data.error || `Webhook returned HTTP ${response.status}.`);
  }

  const output = data.output || data.record || data;
  const latencyMs = Math.round(performance.now() - started);
  return {
    ok: data.ok !== false,
    latencyMs: data.latencyMs || latencyMs,
    tokensUsed: data.tokensUsed || estimateTokens(request.payload, output),
    costUsd: data.costUsd,
    output,
    trace: Array.isArray(data.trace) ? data.trace : buildTrace(request.workflow, data.ok === false ? "failed" : "completed", latencyMs, request.actions)
  };
}

async function pingWebhook() {
  if (state.mockMode) {
    els.pingResult.textContent = "Mock Mode is on. Ping simulated: webhook healthy.";
    toast("Mock ping succeeded.");
    return;
  }
  const url = activeWebhookUrl();
  if (!url) {
    els.pingResult.textContent = "Add a webhook URL before pinging.";
    return;
  }
  els.pingResult.textContent = "Pinging…";
  try {
    const started = performance.now();
    const response = await fetchWithRetry(url, {
      method: "POST",
      headers: webhookHeaders(),
      body: JSON.stringify({ source: "pulseops-ai", action: "ping", tenant: state.tenantName })
    });
    const ms = Math.round(performance.now() - started);
    els.pingResult.textContent = response.ok
      ? `Healthy · HTTP ${response.status} · ${ms} ms`
      : `Unhealthy · HTTP ${response.status} · ${ms} ms`;
    setConnectionPill(response.ok ? "live" : "down");
  } catch (error) {
    els.pingResult.textContent = `Ping failed: ${error.message}. If the browser blocked the call, enable Mock Mode or check CORS on the n8n webhook.`;
    setConnectionPill("down");
  }
}

/* -------------------------------------------------------------------------- */
/* Runs table, drawer, CSV                                                    */
/* -------------------------------------------------------------------------- */

function filteredRuns() {
  const query = (els.runSearch.value || "").trim().toLowerCase();
  const status = els.runStatusFilter.value;
  const workflow = els.runWorkflowFilter.value;
  return state.runs.filter((run) => {
    const hay = `${run.id} ${run.workflow} ${run.status} ${WORKFLOWS[run.workflow]?.name || ""}`.toLowerCase();
    const matchesQuery = !query || hay.includes(query);
    const matchesStatus = status === "all" || run.status === status;
    const matchesWorkflow = workflow === "all" || run.workflow === workflow;
    return matchesQuery && matchesStatus && matchesWorkflow;
  });
}

function renderRuns() {
  const rows = filteredRuns();
  els.runsEmpty.hidden = rows.length > 0;
  els.runsTbody.innerHTML = rows.map((run) => `
    <tr tabindex="0" data-run-id="${run.id}">
      <td>${formatTime(run.startedAt)}</td>
      <td>${WORKFLOWS[run.workflow]?.name || run.workflow}</td>
      <td><span class="badge badge-${run.status}">${run.status}</span></td>
      <td>${run.latencyMs} ms</td>
      <td>$${Number(run.costUsd || 0).toFixed(4)}</td>
    </tr>
  `).join("");
}

function renderRunsIfVisible() {
  if (state.route === "runs") renderRuns();
}

function openDrawer(runId) {
  const run = state.runs.find((item) => item.id === runId);
  if (!run) return;
  state.selectedRunId = runId;
  els.drawerTitle.textContent = run.id;
  els.drawerMeta.innerHTML = `
    <div><dt>Workflow</dt><dd>${WORKFLOWS[run.workflow]?.name || run.workflow}</dd></div>
    <div><dt>Status</dt><dd>${run.status}</dd></div>
    <div><dt>Latency</dt><dd>${run.latencyMs} ms</dd></div>
    <div><dt>Cost</dt><dd>$${Number(run.costUsd || 0).toFixed(4)}</dd></div>
    <div><dt>Mode</dt><dd>${run.mode}</dd></div>
    <div><dt>Started</dt><dd>${formatTime(run.startedAt)}</dd></div>
  `;
  els.drawerRequest.textContent = JSON.stringify(run.request, null, 2);
  els.drawerOutput.textContent = JSON.stringify(run.output, null, 2);
  els.drawerTrace.innerHTML = (run.trace || []).map((step) => `
    <li><strong>${step.node}</strong> · ${step.status} · ${step.durationMs} ms</li>
  `).join("");
  els.drawer.hidden = false;
  els.drawerBackdrop.hidden = false;
  els.drawerClose.focus();
}

function closeDrawer() {
  els.drawer.hidden = true;
  els.drawerBackdrop.hidden = true;
  state.selectedRunId = null;
}

function exportCsv(runs = filteredRuns()) {
  const header = ["id", "timestamp", "workflow", "status", "latencyMs", "costUsd", "tokens", "mode"];
  const lines = [header.join(",")].concat(runs.map((run) => [
    run.id,
    run.startedAt,
    run.workflow,
    run.status,
    run.latencyMs,
    run.costUsd,
    run.tokens,
    run.mode
  ].map(csvEscape).join(",")));
  const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `pulseops-runs-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  URL.revokeObjectURL(url);
  toast("CSV exported.");
}

function csvEscape(value) {
  const text = String(value ?? "");
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/* -------------------------------------------------------------------------- */
/* Settings                                                                   */
/* -------------------------------------------------------------------------- */

function renderSettings() {
  els.webhookProd.value = state.webhookProd;
  els.webhookTest.value = state.webhookTest;
  els.webhookEnv.value = state.webhookEnv;
  els.apiSecret.value = state.apiSecret;
  els.tenantName.value = state.tenantName;
}

function saveConnection(event) {
  event.preventDefault();
  if (!can("admin")) {
    toast("Only Admin can edit webhook settings.");
    return;
  }
  state.webhookProd = els.webhookProd.value.trim();
  state.webhookTest = els.webhookTest.value.trim();
  state.webhookEnv = els.webhookEnv.value;
  state.apiSecret = els.apiSecret.value;
  state.tenantName = els.tenantName.value.trim() || "PulseOps Demo Tenant";
  persist();
  toast("Connection settings saved.");
}

function setConnectionPill(kind) {
  const pill = els.connectionPill;
  if (state.mockMode) {
    pill.dataset.state = "mock";
    pill.textContent = "Mock engine";
    return;
  }
  pill.dataset.state = kind || (activeWebhookUrl() ? "live" : "down");
  pill.textContent = pill.dataset.state === "live" ? "Live n8n" : "n8n offline";
}

/* -------------------------------------------------------------------------- */
/* Command palette                                                            */
/* -------------------------------------------------------------------------- */

const COMMANDS = [
  { id: "dash", label: "Go to Telemetry", run: () => navigate("dashboard") },
  { id: "builder", label: "Go to Workflow Builder", run: () => navigate("builder") },
  { id: "runs", label: "Go to Run Inspector", run: () => navigate("runs") },
  { id: "settings", label: "Go to Settings", run: () => navigate("settings") },
  { id: "mock", label: "Toggle Demo / Mock Mode", run: () => { els.mockToggle.checked = !els.mockToggle.checked; els.mockToggle.dispatchEvent(new Event("change")); } },
  { id: "fire", label: "Fire current workflow", run: () => { navigate("builder"); fireWorkflow(); } },
  { id: "csv", label: "Export runs as CSV", run: () => exportCsv() },
  { id: "ping", label: "Ping n8n webhook", run: () => { navigate("settings"); pingWebhook(); } },
  { id: "reset", label: "Reset demo data", run: () => requestReset() }
];

let paletteIndex = 0;

function openPalette() {
  els.palette.hidden = false;
  els.paletteBackdrop.hidden = false;
  els.paletteInput.value = "";
  paletteIndex = 0;
  renderPalette();
  els.paletteInput.focus();
}

function closePalette() {
  els.palette.hidden = true;
  els.paletteBackdrop.hidden = true;
}

function visibleCommands() {
  const query = els.paletteInput.value.trim().toLowerCase();
  return COMMANDS.filter((command) => command.label.toLowerCase().includes(query));
}

function renderPalette() {
  const commands = visibleCommands();
  if (!commands.length) {
    els.paletteList.innerHTML = `<li><button type="button" disabled>No matching commands</button></li>`;
    return;
  }
  paletteIndex = Math.max(0, Math.min(paletteIndex, commands.length - 1));
  els.paletteList.innerHTML = commands.map((command, index) => `
    <li>
      <button type="button" role="option" data-command="${command.id}" aria-selected="${index === paletteIndex}">
        ${command.label}
      </button>
    </li>
  `).join("");
}

function runPaletteCommand(id) {
  const command = COMMANDS.find((item) => item.id === id);
  closePalette();
  command?.run();
}

/* -------------------------------------------------------------------------- */
/* Confirm modal                                                              */
/* -------------------------------------------------------------------------- */

let confirmHandler = null;

function openConfirm(title, copy, onOk) {
  els.confirmTitle.textContent = title;
  els.confirmCopy.textContent = copy;
  confirmHandler = onOk;
  els.confirmModal.hidden = false;
  els.confirmBackdrop.hidden = false;
  els.confirmOk.focus();
}

function closeConfirm() {
  els.confirmModal.hidden = true;
  els.confirmBackdrop.hidden = true;
  confirmHandler = null;
}

function requestReset() {
  if (!can("admin")) {
    toast("Only Admin can reset demo data.");
    return;
  }
  openConfirm("Reset demo data?", "This restores seed telemetry, sample runs, and default settings in this browser.", () => {
    resetDemoData();
    syncChrome();
    renderRoute();
    toast("Demo data restored.");
  });
}

function requestQuotaReset() {
  if (!can("admin")) {
    toast("Only Admin can reset quotas.");
    return;
  }
  openConfirm("Reset quota usage?", "Token usage will return to 0 / 5,000 for this tenant.", () => {
    state.quotaUsed = 0;
    persist();
    renderDashboard();
    toast("Quota reset.");
  });
}

/* -------------------------------------------------------------------------- */
/* UI helpers                                                                 */
/* -------------------------------------------------------------------------- */

function toast(message) {
  const node = document.createElement("div");
  node.className = "toast";
  node.textContent = message;
  els.toastStack.appendChild(node);
  setTimeout(() => node.remove(), 2800);
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function capitalize(value) {
  return String(value || "").replace(/^\w/, (char) => char.toUpperCase());
}

function formatTime(iso) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}

function syncChrome() {
  els.mockToggle.checked = state.mockMode;
  setConnectionPill();
  applyRbac();
}

/* -------------------------------------------------------------------------- */
/* Boot                                                                       */
/* -------------------------------------------------------------------------- */

function cacheElements() {
  Object.assign(els, {
    sidebar: document.querySelector(".sidebar"),
    viewTitle: document.getElementById("view-title"),
    viewKicker: document.getElementById("view-kicker"),
    mockToggle: document.getElementById("mock-toggle"),
    roleLabel: document.getElementById("role-label"),
    connectionPill: document.getElementById("connection-pill"),
    kpiRuns: document.getElementById("kpi-runs"),
    kpiLatency: document.getElementById("kpi-latency"),
    kpiTokens: document.getElementById("kpi-tokens"),
    kpiSuccess: document.getElementById("kpi-success"),
    kpiQuotaMeta: document.getElementById("kpi-quota-meta"),
    kpiSuccessMeta: document.getElementById("kpi-success-meta"),
    quotaBar: document.getElementById("quota-bar"),
    quotaProgress: document.getElementById("quota-progress"),
    chart: document.getElementById("activity-chart"),
    pipelineMix: document.getElementById("pipeline-mix"),
    temperature: document.getElementById("temperature"),
    tempReadout: document.getElementById("temp-readout"),
    strictness: document.getElementById("strictness"),
    systemInstructions: document.getElementById("system-instructions"),
    actionEmail: document.getElementById("action-email"),
    actionCrm: document.getElementById("action-crm"),
    actionSlack: document.getElementById("action-slack"),
    payloadEditor: document.getElementById("payload-editor"),
    payloadError: document.getElementById("payload-error"),
    fireBtn: document.getElementById("fire-btn"),
    execSteps: document.getElementById("exec-steps"),
    liveOutput: document.getElementById("live-output"),
    runSearch: document.getElementById("run-search"),
    runStatusFilter: document.getElementById("run-status-filter"),
    runWorkflowFilter: document.getElementById("run-workflow-filter"),
    runsTbody: document.getElementById("runs-tbody"),
    runsEmpty: document.getElementById("runs-empty"),
    webhookProd: document.getElementById("webhook-prod"),
    webhookTest: document.getElementById("webhook-test"),
    webhookEnv: document.getElementById("webhook-env"),
    apiSecret: document.getElementById("api-secret"),
    tenantName: document.getElementById("tenant-name"),
    pingResult: document.getElementById("ping-result"),
    drawer: document.getElementById("run-drawer"),
    drawerBackdrop: document.getElementById("drawer-backdrop"),
    drawerTitle: document.getElementById("drawer-title"),
    drawerMeta: document.getElementById("drawer-meta"),
    drawerRequest: document.getElementById("drawer-request"),
    drawerOutput: document.getElementById("drawer-output"),
    drawerTrace: document.getElementById("drawer-trace"),
    drawerClose: document.getElementById("drawer-close"),
    palette: document.getElementById("command-palette"),
    paletteBackdrop: document.getElementById("palette-backdrop"),
    paletteInput: document.getElementById("palette-input"),
    paletteList: document.getElementById("palette-list"),
    confirmModal: document.getElementById("confirm-modal"),
    confirmBackdrop: document.getElementById("confirm-backdrop"),
    confirmTitle: document.getElementById("confirm-title"),
    confirmCopy: document.getElementById("confirm-copy"),
    confirmOk: document.getElementById("confirm-ok"),
    toastStack: document.getElementById("toast-stack")
  });
}

function bindEvents() {
  window.addEventListener("hashchange", renderRoute);

  const sidebarToggle = document.getElementById("sidebar-toggle");
  const sidebarBackdrop = document.getElementById("sidebar-backdrop");
  const compactNav = () => window.matchMedia("(max-width: 1100px)").matches;
  const setSidebarOpen = (open) => {
    els.sidebar.classList.toggle("is-open", open);
    if (sidebarBackdrop) sidebarBackdrop.hidden = !open || !compactNav();
    sidebarToggle.setAttribute("aria-expanded", String(compactNav() ? open : true));
  };
  sidebarToggle.addEventListener("click", () => {
    setSidebarOpen(!els.sidebar.classList.contains("is-open"));
  });
  sidebarBackdrop?.addEventListener("click", () => setSidebarOpen(false));
  document.querySelectorAll(".nav-link").forEach((link) => {
    link.addEventListener("click", () => {
      if (compactNav()) setSidebarOpen(false);
    });
  });
  window.addEventListener("resize", () => {
    if (!compactNav()) setSidebarOpen(false);
    else sidebarToggle.setAttribute("aria-expanded", String(els.sidebar.classList.contains("is-open")));
  });
  setSidebarOpen(false);

  els.mockToggle.addEventListener("change", () => {
    state.mockMode = els.mockToggle.checked;
    persist();
    setConnectionPill();
    toast(state.mockMode ? "Demo / Mock Mode enabled." : "Live n8n mode enabled.");
  });

  document.querySelectorAll("input[name='role']").forEach((input) => {
    input.addEventListener("change", () => {
      state.role = input.value;
      persist();
      applyRbac();
      toast(`Role switched to ${capitalize(state.role)}.`);
    });
  });

  document.querySelectorAll("input[name='trigger']").forEach((input) => {
    input.addEventListener("change", () => {
      state.pipeline.trigger = input.value;
      loadSamplePayload();
    });
  });

  els.temperature.addEventListener("input", () => {
    els.tempReadout.textContent = Number(els.temperature.value).toFixed(2);
  });

  document.getElementById("reset-payload-btn").addEventListener("click", loadSamplePayload);
  document.getElementById("save-config-btn").addEventListener("click", () => {
    if (!can("operate")) return;
    state.pipeline = readPipelineFromForm();
    persist();
    toast("Pipeline config saved.");
  });
  els.fireBtn.addEventListener("click", () => fireWorkflow());

  els.runSearch.addEventListener("input", renderRuns);
  els.runStatusFilter.addEventListener("change", renderRuns);
  els.runWorkflowFilter.addEventListener("change", renderRuns);
  document.getElementById("export-csv-btn").addEventListener("click", () => exportCsv());

  els.runsTbody.addEventListener("click", (event) => {
    const row = event.target.closest("tr[data-run-id]");
    if (row) openDrawer(row.dataset.runId);
  });
  els.runsTbody.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      const row = event.target.closest("tr[data-run-id]");
      if (row) {
        event.preventDefault();
        openDrawer(row.dataset.runId);
      }
    }
  });

  els.drawerClose.addEventListener("click", closeDrawer);
  els.drawerBackdrop.addEventListener("click", closeDrawer);
  document.getElementById("replay-btn").addEventListener("click", () => {
    const run = state.runs.find((item) => item.id === state.selectedRunId);
    if (!run) return;
    closeDrawer();
    navigate("builder");
    fireWorkflow({ replayRequest: run.request });
  });
  document.getElementById("drawer-export-btn").addEventListener("click", () => {
    const run = state.runs.find((item) => item.id === state.selectedRunId);
    exportCsv(run ? [run] : filteredRuns());
  });

  document.getElementById("connection-form").addEventListener("submit", saveConnection);
  document.getElementById("ping-btn").addEventListener("click", pingWebhook);
  document.getElementById("reset-demo-btn").addEventListener("click", requestReset);
  document.getElementById("reset-quota-btn").addEventListener("click", requestQuotaReset);

  document.getElementById("open-palette-btn").addEventListener("click", openPalette);
  els.paletteBackdrop.addEventListener("click", closePalette);
  els.paletteInput.addEventListener("input", () => {
    paletteIndex = 0;
    renderPalette();
  });
  els.paletteList.addEventListener("click", (event) => {
    const button = event.target.closest("[data-command]");
    if (button) runPaletteCommand(button.dataset.command);
  });

  document.getElementById("confirm-cancel").addEventListener("click", closeConfirm);
  els.confirmBackdrop.addEventListener("click", closeConfirm);
  els.confirmOk.addEventListener("click", () => {
    const handler = confirmHandler;
    closeConfirm();
    handler?.();
  });

  document.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      if (els.palette.hidden) openPalette();
      else closePalette();
    }
    if (event.key === "Escape") {
      closePalette();
      closeDrawer();
      closeConfirm();
    }
    if (!els.palette.hidden) {
      const commands = visibleCommands();
      if (event.key === "ArrowDown") {
        event.preventDefault();
        paletteIndex = (paletteIndex + 1) % Math.max(commands.length, 1);
        renderPalette();
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        paletteIndex = (paletteIndex - 1 + commands.length) % Math.max(commands.length, 1);
        renderPalette();
      }
      if (event.key === "Enter" && commands[paletteIndex]) {
        event.preventDefault();
        runPaletteCommand(commands[paletteIndex].id);
      }
    }
  });
}

async function checkLiveConnection() {
  if (state.mockMode || !activeWebhookUrl()) {
    setConnectionPill();
    return;
  }
  try {
    const response = await fetchWithRetry(activeWebhookUrl(), {
      method: "POST",
      headers: webhookHeaders(),
      body: JSON.stringify({ source: "pulseops-ai", action: "ping", tenant: state.tenantName })
    }, 1);
    setConnectionPill(response.ok ? "live" : "down");
  } catch {
    setConnectionPill("down");
  }
}

function boot() {
  cacheElements();
  loadState();
  bindEvents();
  syncChrome();
  if (!location.hash) location.hash = "#/dashboard";
  renderRoute();
  checkLiveConnection();
}

boot();
